import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply} from '../lib/warehouse.mjs';
import {finance,cashChange} from '../lib/finance.mjs';
import {repairAction} from '../lib/repairs.mjs';

const admin={id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1};
const day='2026-12-06',today='2026-12-06T09:00:00Z',previous='2026-12-05T09:00:00Z';
function fixture(){
 let state=fresh();state.staff.push(admin);
 const run=body=>{const next=structuredClone(state),result=apply(next,body,admin);state=next;return result;};
 const product=(code,kind='other',sell=10000)=>run({action:'product',product:{name:code,barcode:code,kind,sell,buy:null}});
 const at=(id,time=today)=>{state.documents.find(d=>d.id===id).posted=time;return id;};
 const receipt=(product,quantity,buy,shop=0)=>{const id=run({action:'create',type:'receipt',shop,...(buy===null?{opening:true}:{})});run({action:'line',id,product,quantity,buy});run({action:'post',id});return at(id,previous);};
 const sale=(lines,{shop=0,time=today}={})=>{const id=run({action:'create',type:'sale',shop,payment:'card'});for(const [product,quantity] of lines)run({action:'line',id,product,quantity});run({action:'post',id});return at(id,time);};
 const refund=(sale,lines,time=today)=>{const original=state.documents.find(d=>d.id===sale),id=run({action:'create',type:'customer_return',shop:original.shop,sale});for(const [product,quantity] of lines)run({action:'line',id,product,quantity,sale_line:original.lines.find(l=>l.product===product).id});run({action:'post',id});return at(id,time);};
 return {get state(){return state;},run,product,receipt,sale,refund,at};
}
const row=(x,user=admin,options={})=>finance(x.state,user,{date:day,...options}).shops[0];

test('Service metrics use all posted lines even outside top 20 and count mixed sales as one receipt',()=>{
 const x=fixture(),goods=Array.from({length:21},(_,i)=>x.product('GOODS-'+i,'other',100000)),service=x.product('LOW-SERVICE','service',1000);
 for(const product of goods)x.receipt(product,1,40000);
 const sale=x.sale([...goods.map(product=>[product,1]),[service,7]]);x.refund(sale,[[service,2]]);
 const draft=x.run({action:'create',type:'sale',shop:0,payment:'card'});x.run({action:'line',id:draft,product:service,quantity:100});
 const cancelled=x.run({action:'create',type:'sale',shop:0,payment:'card'});x.run({action:'line',id:cancelled,product:service,quantity:100});x.run({action:'cancel',id:cancelled});
 const before=structuredClone(x.state),report=finance(x.state,admin,{date:day,shop:0}),shop=report.shops[0];
 assert.equal(report.topProducts.length,20);assert(!report.topProducts.some(p=>p.product===service));
 assert.equal(shop.salesCount,1);assert.equal(shop.returnsCount,1);assert.equal(shop.soldUnits,28);
 assert.equal(shop.serviceSoldUnits,7);assert.equal(shop.serviceReturnedUnits,2);assert.equal(shop.netServiceUnits,5);
 assert.equal(shop.serviceRevenue,7000);assert.equal(shop.serviceRefunds,2000);assert.equal(shop.netServiceRevenue,5000);
 assert.equal(shop.netRevenue,2105000);assert.equal(shop.knownCost,840000);assert.equal(shop.grossProfit,1265000);
 assert.equal(shop.grossMarginPercent,1265000/2105000*100);assert.equal(shop.inventoryUnits,0);assert.deepEqual(x.state,before);
});

test('An old service sale returned today counts only as a return in the current Moscow period',()=>{
 const x=fixture(),service=x.product('DATED-SERVICE','service',2000),sale=x.sale([[service,3]],{time:'2026-12-05T20:59:59.999Z'});
 x.refund(sale,[[service,2]],'2026-12-05T21:00:00.000Z');
 const current=row(x);assert.equal(current.salesCount,0);assert.equal(current.returnsCount,1);assert.equal(current.serviceSoldUnits,0);assert.equal(current.serviceReturnedUnits,2);assert.equal(current.netServiceUnits,-2);
 assert.equal(current.serviceRevenue,0);assert.equal(current.serviceRefunds,4000);assert.equal(current.netServiceRevenue,-4000);assert.equal(current.grossProfit,-4000);assert.equal(current.grossMarginPercent,null);
 const previous=row(x,admin,{date:'2026-12-05'});assert.equal(previous.serviceSoldUnits,3);assert.equal(previous.serviceReturnedUnits,0);
 const range=finance(x.state,admin,{from:'2026-12-05',to:day,shop:0}).shops[0];assert.equal(range.netServiceUnits,1);assert.equal(range.netServiceRevenue,2000);assert.equal(range.grossProfit,2000);
});

test('Gross profit and weighted margin exclude cash expenses and stock writeoffs while existing profit includes them',()=>{
 const x=fixture(),goods=x.product('KNOWN-GOODS'),service=x.product('WORK','service',5000);x.receipt(goods,5,4000);
 x.sale([[goods,2],[service,1]]);
 const writeoff=x.run({action:'create',type:'writeoff',shop:0,reason:'Synthetic breakage'});x.run({action:'line',id:writeoff,product:goods,quantity:1});x.run({action:'post',id:writeoff});x.at(writeoff);
 cashChange(x.state,{shop:0,type:'opening',amount:5000,reason:'Synthetic cash'},admin);x.state.cash.at(-1).at=today;
 cashChange(x.state,{shop:0,type:'expense',amount:3000,reason:'Synthetic expense'},admin);x.state.cash.at(-1).at=today;
 for(const user of [admin,{...admin,role:'leader'}]){
  const shop=row(x,user);assert.equal(shop.netRevenue,25000);assert.equal(shop.knownCost,8000);assert.equal(shop.grossProfit,17000);assert.equal(shop.grossMarginPercent,68);
  assert.equal(shop.expenses,3000);assert.equal(shop.writeoffCost,4000);assert.equal(shop.profit,10000);
 }
});

test('Full refunds have no invented margin and unknown purchase cost remains unknown even at zero signed unknown units',()=>{
 for(const buy of [4000,null]){
  const x=fixture(),goods=x.product('REFUND-'+buy);x.receipt(goods,1,buy);
  const sale=x.sale([[goods,1]]);x.refund(sale,[[goods,1]]);
  const shop=row(x);assert.equal(shop.netRevenue,0);assert.equal(shop.knownCost,0);assert.equal(shop.unknownCostUnits,0);assert.equal(shop.grossMarginPercent,null);
  assert.equal(shop.grossProfit,buy===null?null:0);assert.equal(shop.profit,buy===null?null:0);
 }
});

test('Unrelated unknown sale and old-sale return cannot cancel uncertainty into fictitious gross or net profit',()=>{
 const x=fixture(),goods=x.product('UNKNOWN-CANCELLATION');x.receipt(goods,2,null);
 const old=x.sale([[goods,1]],{time:previous});x.sale([[goods,1]]);x.refund(old,[[goods,1]]);
 const shop=row(x);assert.equal(shop.revenue,10000);assert.equal(shop.refunds,10000);assert.equal(shop.netRevenue,0);assert.equal(shop.knownCost,0);assert.equal(shop.unknownCostUnits,0);
 assert.equal(shop.grossProfit,null);assert.equal(shop.grossMarginPercent,null);assert.equal(shop.profit,null);
});

test('Repair service units exclude consumed stock parts and keep actual labor, external and part costs in gross profit',()=>{
 const x=fixture(),service=x.product('REPAIR-WORK','service',20000),part=x.product('REPAIR-PART');x.receipt(part,4,3000);
 const repair=body=>repairAction(x.state,body,admin),id=repair({action:'create',shop:0,customerName:'Synthetic customer',device:'Synthetic phone',issue:'Synthetic repair'});
 repair({action:'update',id,serviceProduct:service,quote:20000,parts:[{product:part,quantity:2}],externalCost:1000,laborCost:2000,approved:true});
 for(const status of ['diagnosing','in_progress','ready'])repair({action:'status',id,status});repair({action:'deliver',id,payment:'card'});
 x.at(x.state.repairs[0].saleId);
 const shop=row(x);assert.equal(shop.salesCount,1);assert.equal(shop.soldUnits,3);assert.equal(shop.serviceSoldUnits,1);assert.equal(shop.serviceReturnedUnits,0);assert.equal(shop.netServiceUnits,1);
 assert.equal(shop.serviceRevenue,20000);assert.equal(shop.netServiceRevenue,20000);assert.equal(shop.knownCost,9000);assert.equal(shop.grossProfit,11000);assert(Math.abs(shop.grossMarginPercent-55)<1e-10);
});

test('Unknown writeoff cost affects after-expense profit without changing known sales gross margin; shop roles see no private cost or margin fields',()=>{
 const x=fixture(),service=x.product('SCOPED-WORK','service',5000),unknown=x.product('UNKNOWN-WRITEOFF');x.receipt(unknown,1,null);
 x.sale([[service,2]]);x.sale([[service,7]],{shop:1});
 const writeoff=x.run({action:'create',type:'writeoff',shop:0,reason:'Unknown synthetic stock'});x.run({action:'line',id:writeoff,product:unknown,quantity:1});x.run({action:'post',id:writeoff});x.at(writeoff);
 const visible=row(x);assert.equal(visible.grossProfit,10000);assert.equal(visible.grossMarginPercent,100);assert.equal(visible.profit,null);assert.equal(visible.unknownWriteoffUnits,1);
 const privateFields=['grossProfit','grossMarginPercent','knownCost','unknownCostUnits','writeoffCost','unknownWriteoffUnits','profit'];
 for(const role of ['manager','cashier']){
  const user={id:role,name:role,role,shop:0},report=finance(x.state,user,{date:day});assert.deepEqual(report.shops.map(p=>p.shop),[0]);
  const shop=report.shops[0];assert.equal(shop.serviceSoldUnits,2);assert.equal(shop.serviceRevenue,10000);
  for(const field of privateFields)assert.equal(Object.hasOwn(shop,field),false,field);
  assert.throws(()=>finance(x.state,user,{date:day,shop:1}),/вашего магазина/);
 }
 const all=finance(x.state,admin,{date:day});assert.deepEqual(all.shops.map(shop=>shop.serviceSoldUnits),[2,7,0]);
});
