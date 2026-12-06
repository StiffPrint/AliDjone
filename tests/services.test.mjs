import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply,view} from '../lib/warehouse.mjs';
import {validateImport} from '../lib/import-state.mjs';
import {previewCatalogCSV,importCatalogCSV} from '../lib/catalog-csv.mjs';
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
  const exposed=await call(await login('cashier'),'/api/state');const service=exposed.data.products.find(p=>p.id===savedId);assert.equal(service.posFavorite,true);assert.ok(!('buy' in service));
  assert.equal((await call(admin,'/api/action',{action:'product',product:product({id:savedId,posFavorite:'true'})})).status,400);
 } finally {await new Promise(r=>app.server.close(r));app.store.close();}
 try {const reopened=new Store(database);try{assert.equal(reopened.read().products.find(p=>p.id===savedId).posFavorite,true);}finally{reopened.close();}}
 finally{rmSync(directory,{recursive:true,force:true});}
});
