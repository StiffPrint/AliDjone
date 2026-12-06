import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../server/server.mjs';

// No real database or stock is used: all users and movements are temporary.
test('Destination is notified and can sell only accepted goods; sender cannot accept and administrator can finish partial transfer',async()=>{
 const origin='http://127.0.0.1:5180',password='Transfer-test-password-999!';
 const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 async function call(actor,path,body,key=randomUUID()) {
  const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json',Cookie:actor.cookie||'','X-CSRF-Token':actor.csrf||'','Idempotency-Key':key},body:body?JSON.stringify(body):undefined});
  return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')};
 }
 async function login(name){const r=await call({},'/api/login',{login:name,password});assert.equal(r.status,200);return {cookie:r.cookie.split(';')[0],csrf:r.data.csrf};}
 async function action(actor,body,key){const r=await call(actor,'/api/action',body,key);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.result;}
 try {
  const admin=await login('admin');
  for(const [login,shop] of [['sender',0],['recipient',1],['foreign',2]]) {
   const r=await call(admin,'/api/users',{login,name:login,shop,role:'cashier',active:1,password});assert.equal(r.status,200);
  }
  const sender=await login('sender'),recipient=await login('recipient'),foreign=await login('foreign');
  const phone=await action(admin,{action:'product',product:{name:'Телефон',barcode:'PHONE',kind:'phone',sell:10000,buy:null}});
  const accessory=await action(admin,{action:'product',product:{name:'Чехол',barcode:'CASE',kind:'other',sell:5000,buy:null}});
  const receipt=await action(admin,{action:'create',type:'receipt',shop:0});
  await action(admin,{action:'line',id:receipt,product:phone,buy:5000});
  const line=app.store.read().documents.find(d=>d.id===receipt).lines[0];
  for(const serial of ['TRANSFER-1','TRANSFER-2'])await action(admin,{action:'scan',id:receipt,line:line.id,serial});
  await action(admin,{action:'line',id:receipt,product:accessory,quantity:5,buy:1500});await action(admin,{action:'post',id:receipt});
  const transfer=await action(sender,{action:'create',type:'transfer',shop:0,to:1});
  for(const serial of ['TRANSFER-1','TRANSFER-2'])await action(sender,{action:'serial_add',id:transfer,serial});
  await action(sender,{action:'line',id:transfer,product:accessory,quantity:3});await action(sender,{action:'post',id:transfer});
  const doc=app.store.read().documents.find(d=>d.id===transfer),phones=doc.lines.find(l=>l.product===phone),cases=doc.lines.find(l=>l.product===accessory);
  const notified=await call(recipient,'/api/transfers/incoming');assert.equal(notified.status,200);assert.equal(notified.data.count,1);assert.equal(notified.data.pending[0].remainingUnits,5);
  assert.equal(notified.data.pending[0].sourceName,'Островок');assert.equal(notified.data.pending[0].destinationName,'Центральный');
  assert.equal((await call(sender,'/api/transfers/incoming')).data.count,0);assert.equal((await call(foreign,'/api/transfers/incoming')).data.count,0);
  assert.equal((await call(sender,'/api/transfers/incoming?shop=1')).status,403);
  assert.equal((await call(admin,'/api/transfers/incoming?shop=1&shop=2')).status,400);
  assert.equal((await call(admin,'/api/transfers/incoming?unexpected=true')).status,400);
  const forbidden=new Set(['buy','cost','costs','lots']);const inspect=value=>{if(!value||typeof value!=='object')return;for(const [key,item]of Object.entries(value)){assert.ok(!forbidden.has(key),'Incoming cost leak: '+key);inspect(item);}};inspect(notified.data);
  const sale=await action(recipient,{action:'create',type:'sale',shop:1,payment:'card'});
  assert.equal((await call(recipient,'/api/action',{action:'serial_add',id:sale,serial:'TRANSFER-1'})).status,400);
  await action(recipient,{action:'line',id:sale,product:accessory,quantity:1});
  assert.equal((await call(recipient,'/api/action',{action:'post',id:sale})).status,400);
  const partial={action:'accept',id:transfer,lines:[{line:phones.id,accepted:1,serial_ids:[phones.serial_ids[0]]},{line:cases.id,accepted:1}]};
  assert.equal((await call(sender,'/api/action',partial)).status,403);assert.equal((await call(foreign,'/api/action',partial)).status,403);
  await action(recipient,partial,'transfer-partial-accepted-once');
  await action(recipient,partial,'transfer-partial-accepted-once');
  await action(recipient,partial); // Same cumulative receipt, fresh key: still no duplicate stock.
  assert.equal(app.store.read().balances[accessory][1],1);
  const waiting=(await call(recipient,'/api/transfers/incoming')).data;assert.equal(waiting.count,1);assert.equal(waiting.remainingUnits,3);assert.equal(waiting.pending[0].status,'partial');
  assert.equal(app.store.read().documents.find(d=>d.id===transfer).status,'partial');
  await action(recipient,{action:'serial_add',id:sale,serial:'TRANSFER-1'});await action(recipient,{action:'post',id:sale});
  const second=await action(recipient,{action:'create',type:'sale',shop:1,payment:'cash'});
  assert.equal((await call(recipient,'/api/action',{action:'serial_add',id:second,serial:'TRANSFER-2'})).status,400);
  const full={action:'accept',id:transfer,lines:[{line:phones.id,accepted:2,serial_ids:phones.serial_ids},{line:cases.id,accepted:3}]};
  await action(admin,full);await action(admin,full);
  assert.equal(app.store.read().documents.find(d=>d.id===transfer).status,'received');assert.equal(app.store.read().balances[accessory][1],2);
  assert.equal((await call(recipient,'/api/transfers/incoming')).data.count,0);
  assert.equal((await call(admin,'/api/transfers/incoming?shop=1')).data.count,0);
  await action(recipient,{action:'serial_add',id:second,serial:'TRANSFER-2'});await action(recipient,{action:'post',id:second});
  assert.ok(app.store.read().units.every(u=>u.status==='sold'&&u.shop===1));
  assert.equal(app.store.read().balances[accessory][0],2);assert.equal(app.store.read().balances[accessory][1],2);
 } finally {await new Promise(r=>app.server.close(r));app.store.close();}
});
