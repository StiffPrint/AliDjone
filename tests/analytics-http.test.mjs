import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {hashPassword} from '../server/auth.mjs';

async function fixture() {
 const origin='http://127.0.0.1:5180';
 const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:'Analytics-test-password-999!',recoveryConfig:null});
 const before=app.store.read(),s=structuredClone(before),admin=s.staff[0];
 const staff=[
  {id:'seller-a',name:'Кассир своей точки',login:'cashier',role:'cashier',shop:0,active:1},
  {id:'seller-b',name:'Менеджер своей точки',login:'manager',role:'manager',shop:0,active:1},
  {id:'foreign-employee',name:'Чужой сотрудник',login:'foreign',role:'manager',shop:1,active:1},
  {id:'leader',name:'Руководитель',login:'leader',role:'leader',shop:null,active:1},
 ];s.staff.push(...staff);
 const run=(body,user=admin)=>apply(s,body,user);
 const product=(name,barcode,kind,brand,sell)=>run({action:'product',product:{name,barcode,kind,brand,sku:'SKU-'+barcode,buy:900000,sell}});
 const phone=product('Galaxy','001','phone','Samsung',20000),accessory=product('Чехол','002','other','Baseus',1000),service=product('Настройка','003','service','',5000),unknown=product('Старый товар','004','other','Unknown',3000);
 const receive=(p,shop,quantity,buy,serials=[],opening=false)=>{
  const id=run({action:'create',type:'receipt',shop,opening});run({action:'line',id,product:p,quantity,buy});
  const line=s.documents.find(d=>d.id===id).lines[0];for(const serial of serials)run({action:'scan',id,line:line.id,serial});run({action:'post',id});
 };
 receive(phone,0,3,10000,['AN-S0','AN-S1','AN-S2']);receive(accessory,0,10,300);receive(accessory,1,1,400);receive(unknown,0,1,null,[],true);
 const sale=(user,shop,payment,at,lines)=>{
  const id=run({action:'create',type:'sale',shop,payment},user);
  for(const entry of lines)entry.serial?run({action:'serial_add',id,serial:entry.serial},user):run({action:'line',id,product:entry.product,quantity:entry.quantity||1},user);
  run({action:'post',id},user);const doc=s.documents.find(d=>d.id===id);doc.posted=at;return doc;
 };
 const previous=sale(admin,0,'cash','2026-12-04T10:00:00Z',[{serial:'AN-S0'},{product:accessory}]);
 sale(staff[0],0,'cash','2026-12-04T21:10:00Z',[{serial:'AN-S1'},{product:service}]);
 sale(staff[1],0,'card','2026-12-05T10:00:00Z',[{product:accessory,quantity:2}]);
 sale(staff[2],1,'card','2026-12-05T12:00:00Z',[{product:accessory}]);
 sale(staff[1],0,'cash','2026-12-05T13:00:00Z',[{product:unknown}]);
 const ret=run({action:'create',type:'customer_return',shop:0,sale:previous.id});const original=previous.lines.find(l=>l.product===phone);
 run({action:'line',id:ret,product:phone,sale_line:original.id});run({action:'update_line',id:ret,line:s.documents.find(d=>d.id===ret).lines[0].id,serial_ids:original.serial_ids});run({action:'post',id:ret});s.documents.find(d=>d.id===ret).posted='2026-12-05T14:00:00Z';
 const draft=run({action:'create',type:'sale',shop:0});run({action:'serial_add',id:draft,serial:'AN-S2'});
 const cancelled=run({action:'create',type:'sale',shop:0});run({action:'line',id:cancelled,product:accessory,quantity:1});run({action:'cancel',id:cancelled});
 app.store.transaction(()=>app.store.save(before,s));
 const password='Analytics-test-password-999!',hashed=await hashPassword(password);app.store.db.prepare('UPDATE staff SET password_hash=?').run(hashed);
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 const cookies={};
 const login=async name=>{
  const response=await fetch(base+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login:name,password})});assert.equal(response.status,200);cookies[name]=response.headers.get('set-cookie').split(';')[0];
 };
 for(const name of ['admin','cashier','manager','leader'])await login(name);
 const get=async(name,query='')=>{const response=await fetch(base+'/api/sales-analytics'+query,{headers:{Cookie:cookies[name]||''}});return{status:response.status,data:await response.json()};};
 return {app,get,phone,accessory,service,unknown,admin,close:async()=>{await new Promise(r=>app.server.close(r));app.store.close();}};
}
const period='from=2026-12-05&to=2026-12-05';

test('Sales analytics HTTP matches posted event dates, compares prior period, excludes drafts and preserves filtered receipt meaning',async()=>{
 const f=await fixture();
 try{
  const all=await f.get('admin','?'+period);assert.equal(all.status,200,JSON.stringify(all.data));
  const m=all.data.metrics;
  assert.equal(m.salesAmount,31000);assert.equal(m.refundAmount,20000);assert.equal(m.netRevenue,11000);assert.equal(m.salesCount,4);assert.equal(m.returnsCount,1);assert.equal(m.averageReceipt,7750);assert.equal(m.unknownCostUnits,1);assert.equal(m.grossProfit,null);
  assert.equal(all.data.previous.salesAmount,21000);assert.equal(all.data.previous.netRevenue,21000);assert.equal(all.data.previousPeriod.from,'2026-12-04');assert.equal(all.data.timeline.length,1);
  assert.equal(all.data.comparison.netRevenueDelta,-10000);
  const combined=await f.get('admin','?'+period+'&shop=0&brand=Samsung&employee=seller-a&payment=cash');assert.equal(combined.status,200,JSON.stringify(combined.data));
  assert.equal(combined.data.metrics.salesAmount,20000);assert.equal(combined.data.metrics.refundAmount,0);assert.equal(combined.data.metrics.averageReceipt,20000);assert.equal(combined.data.metrics.knownCost,10000);assert.equal(combined.data.metrics.grossProfit,10000);
  const service=await f.get('admin','?'+period+'&kind=service&brand=__none__');assert.equal(service.status,200);assert.equal(service.data.metrics.netRevenue,5000);assert.equal(service.data.metrics.grossProfit,5000);assert.equal(service.data.topProducts[0].id,f.service);
  const serial=await f.get('admin','?'+period+'&q=AN-S1');assert.equal(serial.status,200);assert.equal(serial.data.metrics.netRevenue,20000);
  const returns=await f.get('admin','?'+period+'&eventMode=returns&employee='+encodeURIComponent(f.admin.id));assert.equal(returns.status,200);assert.equal(returns.data.metrics.refundAmount,20000);assert.equal(returns.data.metrics.salesAmount,0);
 } finally {await f.close();}
});

test('Sales analytics HTTP enforces own-shop scope and removes cost fields from every nested result',async()=>{
 const f=await fixture();
 try{
  assert.equal((await f.get('', '?'+period)).status,401);
  for(const role of ['cashier','manager']){
   const report=await f.get(role,'?'+period);assert.equal(report.status,200,JSON.stringify(report.data));assert.equal(report.data.metrics.netRevenue,10000);assert.equal(report.data.canSeeProfit,false);
   const visit=value=>{if(!value||typeof value!=='object')return;for(const [key,item] of Object.entries(value)){assert.ok(!['knownCost','unknownCostUnits','grossProfit','marginPercent','buy','cost','costs','lots'].includes(key),'cost leak: '+key);visit(item);}};visit(report.data);
   assert.ok(report.data.byShop.every(row=>row.id===0||row.id==='0'));assert.ok(!JSON.stringify(report.data.options.employees).includes('foreign-employee'));assert.ok(!JSON.stringify(report.data.documents).includes('Чужой сотрудник'));
   assert.equal((await f.get(role,'?'+period+'&shop=1')).status,403);
  }
  assert.equal((await f.get('leader','?'+period+'&shop=1')).status,200);
  for(const query of ['from=2026-02-30','from=2026-12-06&to=2026-12-05','from=2020-01-01&to=2026-12-05','payment=bitcoin','kind=unknown','shop=3','eventMode=unknown','brand=x&brand=y'])assert.equal((await f.get('admin','?'+query)).status,400,query);
 } finally {await f.close();}
});

test('Unknown purchase costs stay unknown when unrelated sale and return cancel net units',async()=>{
 const f=await fixture();
 try{
  const before=f.app.store.read(),s=structuredClone(before),run=body=>apply(s,body,f.admin);
  const product=run({action:'product',product:{name:'Без себестоимости',brand:'Unpriced',sku:'UNPRICED',barcode:'999',kind:'other',buy:null,sell:5000}});
  const receipt=run({action:'create',type:'receipt',shop:0,opening:true});run({action:'line',id:receipt,product,quantity:2,buy:null});run({action:'post',id:receipt});
  const makeSale=at=>{const id=run({action:'create',type:'sale',shop:0,payment:'card'});run({action:'line',id,product,quantity:1});run({action:'post',id});s.documents.find(d=>d.id===id).posted=at;return s.documents.find(d=>d.id===id);};
  const previous=makeSale('2026-12-04T10:00:00Z');makeSale('2026-12-05T10:00:00Z');
  const returned=run({action:'create',type:'customer_return',shop:0,sale:previous.id});run({action:'line',id:returned,product,sale_line:previous.lines[0].id,quantity:1});run({action:'post',id:returned});s.documents.find(d=>d.id===returned).posted='2026-12-05T11:00:00Z';
  f.app.store.transaction(()=>f.app.store.save(before,s));
  const report=await f.get('admin','?'+period+'&brand=Unpriced');assert.equal(report.status,200,JSON.stringify(report.data));
  assert.equal(report.data.metrics.netRevenue,0);assert.equal(report.data.metrics.grossProfit,null);assert.equal(report.data.metrics.marginPercent,null);assert.ok(report.data.metrics.unknownCostUnits>0);
 } finally {await f.close();}
});

test('Serial search deliberately includes the entire matching document line and explains this meaning',async()=>{
 const f=await fixture();
 try{
  const before=f.app.store.read(),s=structuredClone(before),run=body=>apply(s,body,f.admin);
  const receipt=run({action:'create',type:'receipt',shop:0});run({action:'line',id:receipt,product:f.phone,buy:5000});
  const line=s.documents.find(d=>d.id===receipt).lines[0];for(const serial of ['GROUP-SERIAL-A','GROUP-SERIAL-B'])run({action:'scan',id:receipt,line:line.id,serial});run({action:'post',id:receipt});
  const sale=run({action:'create',type:'sale',shop:0,payment:'card'});for(const serial of ['GROUP-SERIAL-A','GROUP-SERIAL-B'])run({action:'serial_add',id:sale,serial});run({action:'post',id:sale});s.documents.find(d=>d.id===sale).posted='2026-12-05T10:00:00Z';
  f.app.store.transaction(()=>f.app.store.save(before,s));
  const report=await f.get('admin','?'+period+'&q=GROUP-SERIAL-A');assert.equal(report.status,200);assert.equal(report.data.metrics.salesAmount,40000);assert.equal(report.data.metrics.soldUnits,2);assert.equal(report.data.metrics.knownCost,10000);assert.ok(report.data.notes.some(note=>note.includes('всю строку')));
 } finally {await f.close();}
});
