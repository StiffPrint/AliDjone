import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {fresh,apply,qty} from '../lib/warehouse.mjs';
import {cashBalance,cashChange,finance} from '../lib/finance.mjs';
import {repairAction} from '../lib/repairs.mjs';
import {createApp} from '../server/server.mjs';

const owner={id:'owner',login:'admin',name:'Synthetic owner',role:'admin',active:1,shop:null};
function fixture(payment='cash',sell=true,user=owner) {
 const state=fresh();state.staff.push(user);const action=body=>apply(state,body,user);
 const phone=action({action:'product',product:{name:'Synthetic phone',barcode:'REFUND-PHONE',kind:'phone',sell:10000,buy:null}});
 const part=action({action:'product',product:{name:'Synthetic part',barcode:'REFUND-PART',kind:'other',sell:5000,buy:null}});
 const service=action({action:'product',product:{name:'Synthetic service',barcode:'REFUND-SERVICE',kind:'service',sell:2000,buy:null}});
 const receipt=action({action:'create',type:'receipt',shop:0});action({action:'line',id:receipt,product:phone,buy:5000});
 action({action:'scan',id:receipt,line:state.documents.at(-1).lines[0].id,serial:'REFUND-SERIAL'});action({action:'line',id:receipt,product:part,quantity:2,buy:1000});action({action:'post',id:receipt});
 let sale;
 if(sell){sale=action({action:'create',type:'sale',shop:0,payment});action({action:'serial_add',id:sale,serial:'REFUND-SERIAL'});for(const product of [part,service])action({action:'line',id:sale,product,quantity:1});action({action:'post',id:sale});}
 const returned=(products=[phone,part,service],saleId=sale)=>{
  const id=action({action:'create',type:'customer_return',shop:0,sale:saleId}),source=state.documents.find(d=>d.id===saleId);
  for(const product of products){const original=source.lines.find(l=>l.product===product);action({action:'line',id,product,quantity:1,sale_line:original.id});if(product===phone)action({action:'update_line',id,line:state.documents.find(d=>d.id===id).lines.at(-1).id,serial_ids:original.serial_ids});}
  return id;
 };
 return {state,action,phone,part,service,sale,returned};
}

test('A cash refund checks its whole payout before returning any stock, after cash transfer and earlier refunds; funded retries post once',()=>{
 const x=fixture();assert.equal(cashBalance(x.state,0),17000);
 cashChange(x.state,{type:'transfer',shop:0,to:1,amount:16000,reason:'Synthetic collection'},owner);
 const returned=x.returned([x.phone,x.part]),before=structuredClone(x.state);
 assert.throws(()=>x.action({action:'post',id:returned}),/Недостаточно наличных/);assert.deepEqual(x.state,before);
 assert.equal(qty(x.state,x.phone,0),0);assert.equal(x.state.balances[x.part][0],1);assert.equal(x.state.documents.find(d=>d.id===returned).status,'draft');
 cashChange(x.state,{type:'deposit',shop:0,amount:14000,reason:'Synthetic refund funding'},owner);x.action({action:'post',id:returned});
 assert.equal(cashBalance(x.state,0),0);assert.equal(qty(x.state,x.phone,0),1);assert.equal(x.state.balances[x.part][0],2);
 const posted=structuredClone(x.state);x.action({action:'post',id:returned});assert.deepEqual(x.state,posted,'A posted refund stays idempotent even when its cash is now empty');
 const remaining=x.returned([x.service]),beforeSecond=structuredClone(x.state);assert.throws(()=>x.action({action:'post',id:remaining}),/Недостаточно наличных/);assert.deepEqual(x.state,beforeSecond);
 cashChange(x.state,{type:'deposit',shop:0,amount:2000,reason:'Synthetic second refund funding'},owner);x.action({action:'post',id:remaining});
 assert.equal(cashBalance(x.state,0),0);assert.equal(finance(x.state,owner).shops[0].netRevenue,0);
});

test('A repair cash refund accounts for already-paid direct costs and cannot silently make its cash desk negative',()=>{
 const x=fixture('cash',false),id=repairAction(x.state,{action:'create',shop:0,customerName:'Synthetic customer',device:'Synthetic phone',issue:'Synthetic issue'},owner);
 repairAction(x.state,{action:'update',id,quote:10000,serviceProduct:x.service,parts:[{product:x.part,quantity:1}],externalCost:500,laborCost:1000,approved:true},owner);
 for(const status of ['diagnosing','in_progress','ready'])repairAction(x.state,{action:'status',id,status},owner);repairAction(x.state,{action:'deliver',id,payment:'cash'},owner);
 cashChange(x.state,{type:'repair_payment',repair:id,shop:0,amount:1500,reason:'Synthetic repair payment'},owner);assert.equal(cashBalance(x.state,0),8500);
 const returned=x.returned([x.service],x.state.repairs[0].saleId),before=structuredClone(x.state);
 assert.throws(()=>x.action({action:'post',id:returned}),/Недостаточно наличных/);assert.deepEqual(x.state,before);
 cashChange(x.state,{type:'deposit',shop:0,amount:1500,reason:'Synthetic refund funding'},owner);x.action({action:'post',id:returned});
 assert.equal(cashBalance(x.state,0),0);assert.equal(x.state.balances[x.part][0],1,'Already used repair parts are not restored when only work is refunded');assert.equal(finance(x.state,owner).shops[0].profit,-2500);
});

test('A card refund remains independent of available cash and preserves the original payment method',()=>{
 const x=fixture('card');assert.equal(cashBalance(x.state,0),0);const returned=x.returned();x.action({action:'post',id:returned});
 assert.equal(cashBalance(x.state,0),0);assert.equal(qty(x.state,x.phone,0),1);assert.equal(x.state.balances[x.part][0],2);assert.deepEqual(x.state.balances[x.service],[0,0,0]);
 const report=finance(x.state,owner).shops[0];assert.equal(report.cashSales,0);assert.equal(report.cardSales,0);assert.equal(report.netRevenue,0);
});

test('HTTP refund shortage rolls back all lines, leaves its idempotency key retryable, and concurrent funded posts restore stock and pay only once',async()=>{
 const origin='http://127.0.0.1:5180',password='Synthetic-refund-test-999!';
 const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
 const before=app.store.read(),user=before.staff[0],x=fixture('cash',true,user);cashChange(x.state,{type:'transfer',shop:0,to:1,amount:16000,reason:'Synthetic cash collection'},user);app.store.transaction(()=>app.store.save(before,x.state));
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 let cookie='',csrf='';
 const call=async(path,body,key=randomUUID())=>{const response=await fetch(base+path,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','X-CSRF-Token':csrf,'Idempotency-Key':key},body:JSON.stringify(body)});return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')};};
 const action=async body=>{const response=await call('/api/action',body);assert.equal(response.status,200,JSON.stringify(response.data));return response.data.result;};
 try {
  const login=await call('/api/login',{login:'admin',password});assert.equal(login.status,200);cookie=login.cookie.split(';')[0];csrf=login.data.csrf;
  const returned=await action({action:'create',type:'customer_return',shop:0,sale:x.sale});
  for(const product of [x.phone,x.part]) {
   const original=app.store.read().documents.find(d=>d.id===x.sale).lines.find(l=>l.product===product);await action({action:'line',id:returned,product,quantity:1,sale_line:original.id});
   if(product===x.phone)await action({action:'update_line',id:returned,line:app.store.read().documents.find(d=>d.id===returned).lines.at(-1).id,serial_ids:original.serial_ids});
  }
  const request={action:'post',id:returned},key=randomUUID(),unfunded=app.store.read(),rejected=await call('/api/action',request,key);
  assert.equal(rejected.status,400);assert.match(rejected.data.error,/Недостаточно наличных/);assert.deepEqual(app.store.read(),unfunded);
  assert.equal(app.store.db.prepare('SELECT count(*) n FROM operations WHERE key=?').get(key).n,0,'A rejected payout must not consume its retry key');
  const funded=await call('/api/cash',{type:'deposit',shop:0,amount:14000,reason:'Synthetic refund funding'});assert.equal(funded.status,200);
  const responses=await Promise.all([call('/api/action',request,key),call('/api/action',request,key)]);assert(responses.every(response=>response.status===200));
  const after=app.store.read();assert.equal(cashBalance(after,0),0);assert.equal(qty(after,x.phone,0),1);assert.equal(after.balances[x.part][0],2);assert.equal(after.documents.find(d=>d.id===returned).status,'posted');
  assert.equal((await call('/api/action',request)).status,200);assert.deepEqual(app.store.read(),after,'A fresh key on the same posted return cannot pay again');
 } finally {await new Promise(resolve=>app.server.close(resolve));app.store.close();}
});
