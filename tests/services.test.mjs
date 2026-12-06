import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply,view} from '../lib/warehouse.mjs';
import {validateImport} from '../lib/import-state.mjs';
import {previewCatalogCSV,importCatalogCSV} from '../lib/catalog-csv.mjs';
import {finance} from '../lib/finance.mjs';
import {repairView} from '../lib/repairs.mjs';
const owner={id:'owner',login:'admin',name:'Owner',role:'admin',shop:null,active:1};
const product=(extra={})=>({name:'Наклейка стекла',barcode:'SERVICE',kind:'service',sell:90000,buy:null,...extra});
function fixture(){let state=fresh();state.staff.push({...owner});return {get state(){return state;},run(body,user=owner){const next=structuredClone(state),result=apply(next,body,user);state=next;return result;}};}

test('Only chosen services are POS favorites; updates preserve the choice and cashier cannot change it',()=>{
 const x=fixture(),id=x.run({action:'product',product:product()});
 assert.equal(x.state.products[0].posFavorite,false);
 x.run({action:'product',product:product({id,posFavorite:true})});assert.equal(x.state.products[0].posFavorite,true);
 x.run({action:'product',product:product({id,name:'Установка стекла'})});assert.equal(x.state.products[0].posFavorite,true);
 const cashier={id:'c',name:'Cashier',role:'cashier',shop:0};
 assert.equal(view(x.state,cashier).products[0].posFavorite,true);assert.ok(!('buy' in view(x.state,cashier).products[0]));
 assert.throws(()=>x.run({action:'product',product:product({id,posFavorite:false})},cashier),/руководитель|Кассиру/);
 for(const value of ['true',1,null,{},[]])assert.throws(()=>x.run({action:'product',product:product({id,posFavorite:value})}),/услугу/);
 x.run({action:'product',product:product({id,posFavorite:false})});assert.equal(x.state.products[0].posFavorite,false);
 assert.deepEqual(validateImport(x.state),x.state);
 const legacy=structuredClone(x.state);delete legacy.products[0].posFavorite;assert.deepEqual(validateImport(legacy),legacy);
});

test('Goods cannot become service favorites; optional favorite flag is validated in import and CSV',()=>{
 const x=fixture();assert.throws(()=>x.run({action:'product',product:product({kind:'other',posFavorite:true})}),/только услуга/);
 const csv='name;barcode;kind;sell;buy;posFavorite\nКамера;CAM;service;3500;;true\nДиагностика;DIAG;service;500;;0';
 assert.equal(previewCatalogCSV(x.state,csv,owner).valid,true);importCatalogCSV(x.state,csv,owner);
 assert.equal(x.state.products[0].posFavorite,true);assert.equal(x.state.products[1].posFavorite,false);
 assert.equal(previewCatalogCSV(x.state,'name;barcode;kind;sell;posFavorite\nЧехол;CASE;other;100;true',owner).valid,false);
 assert.equal(previewCatalogCSV(x.state,'name;barcode;kind;sell;posFavorite\nУслуга;NEW;service;100;yes',owner).valid,false);
 const invalid=structuredClone(x.state);invalid.products[0].posFavorite='true';assert.throws(()=>validateImport(invalid),/favorite/);
 const goods=structuredClone(x.state);goods.products[0].kind='other';goods.products[0].buy=0;assert.throws(()=>validateImport(goods),/favorite/);
});

test('Services remain sellable catalog entries without warehouse fields for any role or changes to stored history',()=>{
 const x=fixture(),service=x.run({action:'product',product:product({posFavorite:true})});
 const goods=x.run({action:'product',product:{name:'Стекло',barcode:'GLASS',kind:'other',sell:20000,buy:5000}});
 const cashier={id:'cashier',login:'cashier',name:'Cashier',role:'cashier',shop:0,active:1};
 const manager={...cashier,id:'manager',login:'manager',name:'Manager',role:'manager'};
 x.state.staff.push(cashier,manager);
 const receipt=x.run({action:'create',type:'receipt',shop:0});
 x.run({action:'line',id:receipt,product:goods,quantity:5,buy:5000});x.run({action:'post',id:receipt});
 const stockBefore=structuredClone(x.state.balances),lotsBefore=structuredClone(x.state.lots);
 const sale=x.run({action:'create',type:'sale',shop:0},cashier);
 x.run({action:'line',id:sale,product:service,quantity:2},cashier);x.run({action:'post',id:sale},cashier);
 const original=x.state.documents.find(d=>d.id===sale).lines[0];
 const refund=x.run({action:'create',type:'customer_return',shop:0,sale},manager);
 x.run({action:'line',id:refund,product:service,quantity:1,sale_line:original.id},manager);x.run({action:'post',id:refund},manager);
 assert.deepEqual(x.state.balances,stockBefore);assert.deepEqual(x.state.lots,lotsBefore);assert.deepEqual(x.state.balances[service],[0,0,0]);
 const stored=structuredClone(x.state);
 for(const user of [owner,{...owner,id:'leader',role:'leader'},manager,cashier]){
  const exposed=view(x.state,user),entry=exposed.products.find(p=>p.id===service);
  assert.equal(entry.kind,'service');assert.equal(entry.sell,90000);assert.equal(entry.posFavorite,true);
  for(const key of ['quantities','availability'])assert.ok(!Object.hasOwn(entry,key));
  assert.ok(!Object.hasOwn(exposed.balances,service));
  assert.deepEqual(exposed.products.find(p=>p.id===goods).quantities,[5,0,0]);
  assert.deepEqual(exposed.products.find(p=>p.id===goods).availability,{shops:[5,0,0],transit:0});
  assert.equal(exposed.documents.find(d=>d.id===sale).lines[0].quantity,2);
  assert.equal(exposed.documents.find(d=>d.id===refund).lines[0].sale_line,original.id);
  assert.deepEqual(repairView(x.state,user).serviceProducts,[{id:service,name:'Наклейка стекла',sell:90000}]);
  const report=finance(x.state,user).shops.find(s=>s.shop===0);
  assert.equal(report.inventoryUnits,5);assert.equal(report.revenue,180000);assert.equal(report.refunds,90000);assert.equal(report.netRevenue,90000);
 }
 assert.deepEqual(x.state,stored);assert.deepEqual(validateImport(x.state),stored);
});

test('Service favorites persist in SQLite and only catalog administrators can change them through HTTP',async()=>{
 const {createApp}=await import('../server/server.mjs'),{Store}=await import('../server/store.mjs');
 const {mkdtempSync,rmSync}=await import('node:fs'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const directory=mkdtempSync(join(tmpdir(),'favorite-service-')),database=join(directory,'test.sqlite');
 const origin='http://127.0.0.1:5180',password='Favorite-service-password-999!';
 const app=await createApp({database,origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 const {randomUUID}=await import('node:crypto');
 const call=async(actor,path,body)=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:origin,Cookie:actor.cookie||'','Content-Type':'application/json','X-CSRF-Token':actor.csrf||'','Idempotency-Key':randomUUID()},body:body?JSON.stringify(body):undefined});return{status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')};};
 const login=async name=>{const r=await call({},'/api/login',{login:name,password});assert.equal(r.status,200);return{cookie:r.cookie.split(';')[0],csrf:r.data.csrf};};
 let savedId;
 try {
  const admin=await login('admin');
  for(const [login,role,shop] of [['cashier','cashier',0],['manager','manager',0],['leader','leader',null]])assert.equal((await call(admin,'/api/users',{login,name:login,role,shop,active:1,password})).status,200);
  const created=await call(admin,'/api/action',{action:'product',product:product()});assert.equal(created.status,200);savedId=created.data.result;
  const update={action:'product',product:product({id:savedId,posFavorite:true})};
  for(const role of ['cashier','manager'])assert.equal((await call(await login(role),'/api/action',update)).status,403);
  assert.equal((await call(await login('leader'),'/api/action',update)).status,200);
  for(const role of ['admin','leader','manager','cashier']){
   const exposed=await call(await login(role),'/api/state');assert.equal(exposed.status,200);
   const service=exposed.data.products.find(p=>p.id===savedId);assert.equal(service.posFavorite,true);
   for(const key of ['quantities','availability'])assert.ok(!Object.hasOwn(service,key));
   assert.ok(!Object.hasOwn(exposed.data.balances,savedId));
   if(['manager','cashier'].includes(role))assert.ok(!('buy' in service));
  }
  assert.equal((await call(admin,'/api/action',{action:'product',product:product({id:savedId,posFavorite:'true'})})).status,400);
 } finally {await new Promise(r=>app.server.close(r));app.store.close();}
 try {const reopened=new Store(database);try{const stored=reopened.read();assert.equal(stored.products.find(p=>p.id===savedId).posFavorite,true);assert.deepEqual(stored.balances[savedId],[0,0,0]);}finally{reopened.close();}}
 finally{rmSync(directory,{recursive:true,force:true});}
});
