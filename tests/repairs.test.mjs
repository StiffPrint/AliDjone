import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply,view} from '../lib/warehouse.mjs';
import {repairAction,repairView,validateRepairs} from '../lib/repairs.mjs';
import {finance,cashBalance} from '../lib/finance.mjs';
import {salesAnalytics} from '../lib/sales-analytics.mjs';
import {validateImport} from '../lib/import-state.mjs';
const owner={id:'owner',login:'admin',name:'Owner',role:'admin',active:1,shop:null};
function fixture(){const s=fresh();s.staff.push(owner);const run=body=>apply(s,body,owner);const service=run({action:'product',product:{name:'Замена камеры',barcode:'SERVICE',kind:'service',sell:10000,buy:0}}),part=run({action:'product',product:{name:'Камера',barcode:'PART',kind:'other',sell:6000,buy:999999}});const receipt=run({action:'create',type:'receipt',shop:0});run({action:'line',id:receipt,product:part,quantity:3,buy:2000});run({action:'post',id:receipt});return {s,run,service,part,repair:(body,user=owner)=>repairAction(s,body,user)};}
function intake(x){return x.repair({action:'create',shop:0,customerName:'Тестовый клиент',contact:'+7 000 000-00-00',device:'iPhone 13',serial:'CLIENT-DEVICE',issue:'Не работает камера'});}
function ready(x,id,extra={}){x.repair({action:'update',id,serviceProduct:x.service,quote:10000,parts:[{product:x.part,quantity:1}],externalCost:500,laborCost:1000,approved:true,...extra});for(const status of ['diagnosing','in_progress','ready'])x.repair({action:'status',id,status});}

test('Repair delivery posts exactly one sale, consumes real FIFO parts and actual direct cost without double counting',()=>{
 const x=fixture(),id=intake(x);ready(x,id);assert.equal(x.s.balances[x.part][0],3);
 x.repair({action:'deliver',id,payment:'cash'});const job=x.s.repairs[0];assert.equal(job.stockCost,2000);assert.equal(job.totalCost,3500);assert.equal(job.grossProfit,6500);assert.equal(x.s.balances[x.part][0],2);assert.equal(cashBalance(x.s,0),10000);
 const docs=x.s.documents.length;x.repair({action:'deliver',id,payment:'cash'});assert.equal(x.s.documents.length,docs);assert.equal(cashBalance(x.s,0),10000);
 const report=finance(x.s,owner).shops[0];assert.equal(report.revenue,10000);assert.equal(report.knownCost,3500);assert.equal(report.writeoffCost,0);assert.equal(report.profit,6500);assert.equal(x.s.cash.length,0);
 const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date());assert.equal(salesAnalytics(x.s,owner,{from:date,to:date}).metrics.grossProfit,6500);
 assert.deepEqual(validateImport(x.s),x.s);validateRepairs(x.s);
 const bad=structuredClone(x.s);bad.repairs[0].totalCost=1;assert.throws(()=>validateImport(bad),/Себестоимость/);
 // Refunding work does not un-spend already used labor/external materials.
 const sale=x.s.documents.find(d=>d.id===job.saleId),serviceLine=sale.lines.find(l=>l.product===x.service);const ret=x.run({action:'create',type:'customer_return',shop:0,sale:sale.id});x.run({action:'line',id:ret,product:x.service,quantity:1,sale_line:serviceLine.id});x.run({action:'post',id:ret});assert.equal(finance(x.s,owner).shops[0].profit,-3500);assert.equal(repairView(x.s,owner).repairs[0].grossProfit,-3500);assert.equal(x.s.balances[x.part][0],2);assert.deepEqual(validateImport(x.s),x.s);
});
test('Repair roles hide cost everywhere, transitions are explicit, stock failure is atomic and unknown costs stay unknown',()=>{
 const x=fixture(),cashier={id:'seller',name:'Seller',role:'cashier',shop:0};x.s.staff.push({...cashier,login:'seller',active:1});const id=x.repair({action:'create',shop:0,customerName:'Клиент',device:'Samsung',issue:'Стекло'},cashier);
 assert.throws(()=>x.repair({action:'status',id,status:'ready'},cashier),/Статус/);assert.throws(()=>x.repair({action:'update',id,quote:1},cashier),/Кассир/);assert.throws(()=>x.repair({action:'deliver',id,payment:'cash'},cashier),/готовый/);
 ready(x,id,{parts:[{product:x.part,quantity:4}]});const before=structuredClone(x.s);assert.throws(()=>x.repair({action:'deliver',id,payment:'cash'},cashier),/Недостаточ/);assert.deepEqual(x.s,before);
 x.repair({action:'update',id,parts:[],approved:true});x.repair({action:'deliver',id,payment:'card'},cashier);assert.equal(cashBalance(x.s,0),0);
 const projected=repairView(x.s,cashier).repairs[0];for(const k of ['externalCost','laborCost','stockCost','totalCost','grossProfit','deliveryGrossProfit'])assert.ok(!(k in projected));assert.ok(!('repairs' in view(x.s,cashier)));for(const d of view(x.s,cashier).documents)for(const l of d.lines)assert.ok(!('repairExtraCost' in l));
 assert.throws(()=>repairView(x.s,{role:'cashier',shop:1},0),/своей/);assert.throws(()=>x.repair({action:'update',id,quote:1}),/Завершённый/);
});

test('Unknown real part price keeps repair profitability unknown, not the catalogue guess',()=>{
 const x=fixture();
 const unknown=x.run({action:'product',product:{name:'Прежний модуль',barcode:'OLD-PART',kind:'other',sell:1000,buy:90000}});
 const receipt=x.run({action:'create',type:'receipt',shop:0,opening:true});x.run({action:'line',id:receipt,product:unknown,quantity:1,buy:null});x.run({action:'post',id:receipt});
 const id=intake(x);ready(x,id,{parts:[{product:unknown,quantity:1}]});x.repair({action:'deliver',id,payment:'card'});
 assert.equal(x.s.repairs[0].stockCost,null);assert.equal(x.s.repairs[0].totalCost,null);assert.equal(x.s.repairs[0].grossProfit,null);assert.equal(finance(x.s,owner).shops[0].profit,null);assert.deepEqual(validateImport(x.s),x.s);
});

test('Repair quote previews current FIFO without consuming/reserving parts and keeps estimates private',()=>{
 const x=fixture(),id=intake(x);ready(x,id);
 const before=structuredClone(x.s),preview=repairView(x.s,owner).repairs[0];
 assert.equal(preview.estimatedStockCost,2000);assert.equal(preview.estimatedTotalCost,3500);assert.equal(preview.estimatedGrossProfit,6500);assert.equal(preview.partsAvailable,true);assert.deepEqual(x.s,before);
 const hidden=repairView(x.s,{role:'cashier',shop:0}).repairs[0];for(const field of ['estimatedStockCost','estimatedTotalCost','estimatedGrossProfit'])assert.ok(!(field in hidden));
 x.repair({action:'update',id,parts:[{product:x.part,quantity:4}],approved:true});const short=repairView(x.s,owner).repairs[0];assert.equal(short.partsAvailable,false);assert.equal(short.estimatedTotalCost,null);
 x.s.lots[0].buy=null;x.repair({action:'update',id,parts:[{product:x.part,quantity:1}],approved:true});assert.equal(repairView(x.s,owner).repairs[0].estimatedGrossProfit,null);
});
