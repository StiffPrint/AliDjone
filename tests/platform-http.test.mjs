import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {makeBackup,inspectDatabase,restoreDatabase} from '../server/database-safety.mjs';
import {randomUUID} from 'node:crypto';
import {createApp} from '../server/server.mjs';

// A fresh in-memory store only: this scenario never touches live or local user data.
test('Whole shop flow: actual receipt costs, cashier restrictions, services, transfer, inventory and period reports',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'platform-acceptance-'));
 const origin='http://127.0.0.1:5180';
 const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:'Acceptance-Password-999!',recoveryConfig:null});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
 const admin={},cashier={},other={};
 async function call(actor,path,body,key=randomUUID()) {
  const response=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json',Cookie:actor.cookie||'','X-CSRF-Token':actor.csrf||'','Idempotency-Key':key},body:body?JSON.stringify(body):undefined});
  const data=await response.json();
  return {status:response.status,data,cookie:response.headers.get('set-cookie')};
 }
 async function login(actor,login,password){const r=await call(actor,'/api/login',{login,password});assert.equal(r.status,200,JSON.stringify(r.data));actor.cookie=r.cookie.split(';')[0];actor.csrf=r.data.csrf;}
 async function action(actor,body,key){const r=await call(actor,'/api/action',body,key);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.result;}
 try {
  await login(admin,'admin','Acceptance-Password-999!');
  const phone=await action(admin,{action:'product',product:{name:'A55',brand:'Samsung',sku:'A55-256',barcode:'001',kind:'phone',ramGb:16,storageGb:256,color:'Синий',sell:200000,buy:900000}});
  const accessory=await action(admin,{action:'product',product:{name:'Чехол',brand:'Case',sku:'CASE',barcode:'002',kind:'other',sell:5000,buy:999999}});
  const service=await action(admin,{action:'product',product:{name:'Настройка',brand:'',sku:'SETUP',barcode:'003',kind:'service',sell:10000,buy:null}});
  const receipt=await action(admin,{action:'create',type:'receipt',shop:0});
  await action(admin,{action:'line',id:receipt,product:phone});
  let line=app.store.read().documents.find(d=>d.id===receipt).lines[0];assert.equal(line.buy,null);
  await action(admin,{action:'scan',id:receipt,line:line.id,serial:'ACCEPT-SN1'});
  await action(admin,{action:'scan',id:receipt,line:line.id,serial:'ACCEPT-SN2'});
  assert.equal((await call(admin,'/api/action',{action:'post',id:receipt})).status,400);
  await action(admin,{action:'update_line',id:receipt,line:line.id,buy:100000});
  await action(admin,{action:'line',id:receipt,product:accessory,quantity:4,buy:2000});
  await action(admin,{action:'post',id:receipt});
  // Changing a catalogue suggestion must never change existing receipt costs.
  await action(admin,{action:'product',product:{...app.store.read().products.find(p=>p.id===phone),buy:777777}});
  const staff=await call(admin,'/api/users',{name:'Кассир 1',login:'cashier',password:'Cashier-Password-999!',role:'cashier',shop:0,active:1});assert.equal(staff.status,200,JSON.stringify(staff.data));
  const second=await call(admin,'/api/users',{name:'Кассир 2',login:'cashier2',password:'Cashier-Password-999!',role:'cashier',shop:1,active:1});assert.equal(second.status,200,JSON.stringify(second.data));
  const foreignReceipt=await action(admin,{action:'create',type:'receipt',shop:2});
  await action(admin,{action:'line',id:foreignReceipt,product:phone,buy:80000});
  const foreignLine=app.store.read().documents.find(d=>d.id===foreignReceipt).lines[0];
  await action(admin,{action:'scan',id:foreignReceipt,line:foreignLine.id,serial:'FOREIGN-ONLY'});
  await action(admin,{action:'post',id:foreignReceipt});
  await login(cashier,'cashier','Cashier-Password-999!');await login(other,'cashier2','Cashier-Password-999!');
  for(const body of [{action:'create',type:'receipt',shop:0},{action:'create',type:'sale',shop:1},{action:'create',type:'customer_return',shop:0},{action:'create',type:'inventory',shop:0}])assert.equal((await call(cashier,'/api/action',body)).status,403);
  assert.equal((await call(cashier,'/api/users')).status,403);
  assert.equal((await call(cashier,'/api/history?serial=FOREIGN-ONLY')).status,403);
  assert.equal((await call(cashier,'/api/cash',{type:'withdrawal',shop:0,amount:1,reason:'Forbidden'})).status,403);
  const sale=await action(cashier,{action:'create',type:'sale',shop:0,payment:'card'});
  await action(cashier,{action:'serial_add',id:sale,serial:'ACCEPT-SN1'});
  await action(cashier,{action:'line',id:sale,product:service,quantity:1});
  await action(cashier,{action:'line',id:sale,product:accessory,quantity:1});
  line=app.store.read().documents.find(d=>d.id===sale).lines.find(l=>l.product===service);
  assert.equal((await call(cashier,'/api/action',{action:'update_line',id:sale,line:line.id,quantity:1,sell:1})).status,403);
  const postKey=randomUUID();await action(cashier,{action:'post',id:sale},postKey);await action(cashier,{action:'post',id:sale},postKey);
  const state=(await call(cashier,'/api/state')).data;
  assert.ok(state.products.every(p=>!('buy' in p)));assert.ok(state.documents.every(d=>d.lines.every(l=>!('cost' in l)&&!('buy' in l))));
  assert.deepEqual(app.store.read().balances[service],[0,0,0]);
  const transfer=await action(cashier,{action:'create',type:'transfer',shop:0,to:1});
  await action(cashier,{action:'serial_add',id:transfer,serial:'ACCEPT-SN2'});await action(cashier,{action:'post',id:transfer});
  const tline=app.store.read().documents.find(d=>d.id===transfer).lines[0];
  await action(other,{action:'accept',id:transfer,lines:[{line:tline.id,accepted:1,serial_ids:tline.serial_ids}]});
  const inv=await action(admin,{action:'create',type:'inventory',shop:0,reason:'Тестовый пересчёт'});
  await action(admin,{action:'inventory_count',id:inv,product:accessory,counted:2});await action(admin,{action:'post',id:inv});
  assert.equal(app.store.read().balances[accessory][0],2);
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date());
  const report=await call(admin,`/api/finance?shop=0&from=${today}&to=${today}`);assert.equal(report.status,200,JSON.stringify(report.data));
  assert.equal(report.data.shops[0].revenue,215000);assert.equal(report.data.shops[0].knownCost,102000);
  const limited=await call(cashier,`/api/finance?shop=0&from=${today}&to=${today}`);assert.equal(limited.status,200);assert.ok(!('profit' in limited.data.shops[0]));
  assert.equal((await call(cashier,'/api/finance?shop=1')).status,403);
  const history=await call(admin,'/api/history?serial=ACCEPT-SN2');assert.equal(history.status,200,JSON.stringify(history.data));
  assert.equal(app.store.read().units.find(u=>u.serial==='ACCEPT-SN2').buy,100000);
  const snapshot=join(directory,'complete.sqlite');await makeBackup(app.store.db,snapshot);
  assert.equal(inspectDatabase(snapshot).counts.products,3);
  assert.equal(inspectDatabase(snapshot).counts.staff,3);
  const cashierHistory=await call(cashier,'/api/history?serial=ACCEPT-SN1');assert.equal(cashierHistory.status,200);assert.ok(!('buy' in cashierHistory.data.unit));
  const saved=app.store.read(),modified=structuredClone(saved);modified.products[0].name='Changed after snapshot';app.store.save(saved,modified);
  restoreDatabase(app.store.db,snapshot);assert.deepEqual(app.store.read(),saved);
  assert.equal((await call(admin,'/api/state')).status,401);
 } finally {await new Promise(r=>app.server.close(r));app.store.close();rmSync(directory,{recursive:true,force:true});}
});

test('Catalogue HTTP import is previewed, atomic, scoped and idempotent',async()=>{
 const origin='http://127.0.0.1:5180';const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:'Acceptance-Password-999!',recoveryConfig:null});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
 try {
  const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login:'admin',password:'Acceptance-Password-999!'})});const {csrf}=await login.json(),cookie=login.headers.get('set-cookie').split(';')[0];
  const send=async(body,key=randomUUID())=>{const r=await fetch(base+'/api/catalog/import',{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','X-CSRF-Token':csrf,'Idempotency-Key':key},body:JSON.stringify(body)});return {status:r.status,data:await r.json()};};
  const csv='name;barcode;kind;sell;buy\nТест;0001;other;100;30';
  const preview=await send({csv,apply:false});assert.equal(preview.status,200,JSON.stringify(preview.data));assert.equal(preview.data.valid,true);assert.equal(app.store.read().products.length,0);
  const key=randomUUID();assert.equal((await send({csv,apply:true},key)).status,200);assert.equal((await send({csv,apply:true},key)).status,200);assert.equal(app.store.read().products.length,1);
  assert.equal((await send({csv,apply:true})).status,400);assert.equal(app.store.read().products.length,1);
 }finally{await new Promise(r=>app.server.close(r));app.store.close();}
});
