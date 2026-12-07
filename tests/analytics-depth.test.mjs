import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply} from '../lib/warehouse.mjs';
import {repairAction} from '../lib/repairs.mjs';
import {salesAnalytics} from '../lib/sales-analytics.mjs';

const admin={id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1};
const seller={id:'seller',login:'seller',name:'Seller',role:'cashier',shop:0,active:1};
const foreign={id:'foreign',login:'foreign',name:'Foreign',role:'cashier',shop:1,active:1};
const current='2026-12-06T21:00:00.000Z',prior='2026-12-06T20:59:59.999Z',older='2026-12-05T09:00:00Z';
const period={from:'2026-12-07',to:'2026-12-07'};
const privateKeys=new Set(['knownCost','unknownCostUnits','grossProfit','marginPercent','buy','cost','costs','lots','repairExtraCost']);
function publicOnly(value){if(value&&typeof value==='object')for(const [key,item] of Object.entries(value)){assert.equal(privateKeys.has(key),false,'Private field exposed: '+key);publicOnly(item);}}
function fixture(){
 let state=fresh(),sequence=0,serial=0;state.staff.push({...admin},{...seller},{...foreign});
 const run=(body,user=admin)=>{const next=structuredClone(state),result=apply(next,body,user);state=next;return result;};
 const product=(name,brand,kind='other',sell=1000)=>run({action:'product',product:{name,brand,kind,barcode:'DEPTH-'+(++sequence),sell,buy:999999}});
 const posted=(id,at)=>{state.documents.find(document=>document.id===id).posted=at;return id;};
 const receive=(product,quantity,buy,shop=0)=>{
  const id=run({action:'create',type:'receipt',shop,...(buy===null?{opening:true}:{})});run({action:'line',id,product,quantity,buy});
  if(state.products.find(p=>p.id===product).kind==='phone'){const line=state.documents.find(d=>d.id===id).lines[0].id;for(let i=0;i<quantity;i++)run({action:'scan',id,line,serial:'DEPTH-SERIAL-'+(++serial)});}
  run({action:'post',id});return id;
 };
 const sale=(lines,{shop=0,at=current,payment='card'}={})=>{
  const actor=shop===0?seller:foreign,id=run({action:'create',type:'sale',shop,payment},actor);
  for(const [product,quantity] of lines){
   if(state.products.find(p=>p.id===product).kind==='phone'){
    const units=state.units.filter(unit=>unit.product===product&&unit.shop===shop&&unit.status==='available').slice(0,quantity);
    assert.equal(units.length,quantity);for(const unit of units)run({action:'serial_add',id,serial:unit.serial},actor);
   }else run({action:'line',id,product,quantity},actor);
  }
  run({action:'post',id},actor);return posted(id,at);
 };
 const refund=(saleId,product,quantity,at=current)=>{
  const original=state.documents.find(d=>d.id===saleId),source=original.lines.find(line=>line.product===product),id=run({action:'create',type:'customer_return',shop:original.shop,sale:saleId});
  run({action:'line',id,product,quantity,sale_line:source.id});run({action:'post',id});return posted(id,at);
 };
 return {get state(){return state;},run,product,receive,sale,refund,posted};
}
function mixedFixture(){
 const x=fixture(),phone=x.product('Phone','Samsung','phone',10000),gone=x.product('Returned old goods','Gone','other',5000),vanished=x.product('Previous-only goods','Vanished','other',4000),service=x.product('Setup','','service',2000),newGoods=x.product('New arrival','New','other',3000);
 x.receive(phone,2,6000);x.receive(gone,2,1000);x.receive(vanished,1,1000);x.receive(newGoods,2,1000,1);
 const old=x.sale([[phone,1],[gone,2],[vanished,1]],{at:prior});x.sale([[service,1]],{shop:1,at:prior,payment:'cash'});
 x.sale([[phone,1],[service,1]]);x.sale([[newGoods,2]],{shop:1,payment:'cash'});x.refund(old,gone,1);
 return {...x,get state(){return x.state;},phone,gone,vanished,service,newGoods};
}
const comparison=(report,key,current,previous,delta,percent)=>assert.deepEqual(report.comparison.metrics[key],{current,previous,delta,percent});

test('Metric comparison and period drivers reconcile all Moscow-period amounts, including brands and shops that disappeared',()=>{
 const x=mixedFixture(),before=structuredClone(x.state),report=salesAnalytics(x.state,admin,period);
 assert.deepEqual(report.previousPeriod,{from:'2026-12-06',to:'2026-12-06'});
 comparison(report,'netRevenue',13000,26000,-13000,-50);comparison(report,'salesCount',2,2,0,0);
 comparison(report,'averageReceipt',9000,13000,-4000,-4000/13000*100);comparison(report,'soldUnits',4,5,-1,-20);
 comparison(report,'refundAmount',5000,0,5000,null);comparison(report,'returnsCount',1,0,1,null);comparison(report,'grossProfit',6000,17000,-11000,-11000/17000*100);
 const margin=report.comparison.metrics.marginPercent;assert.equal(margin.current,6000/13000*100);assert.equal(margin.previous,17000/26000*100);assert.equal(margin.delta,margin.current-margin.previous);assert.equal(margin.percent,null);
 assert.equal(report.comparison.netRevenueDelta,-13000);assert.equal(report.comparison.netRevenuePercent,-50,'The existing comparison contract must remain unchanged');
 for(const rows of [report.drivers.byShop,report.drivers.byBrand]){
  assert.equal(rows.reduce((sum,row)=>sum+row.current.netRevenue,0),report.metrics.netRevenue);
  assert.equal(rows.reduce((sum,row)=>sum+row.previous.netRevenue,0),report.previous.netRevenue);
  assert.equal(rows.reduce((sum,row)=>sum+row.delta,0),report.comparison.netRevenueDelta);
 }
 assert.deepEqual(report.drivers.byShop.map(row=>[row.id,row.delta]),[[0,-17000],[1,4000]]);
 const vanished=report.drivers.byBrand.find(row=>row.id==='Vanished');assert(vanished);assert.equal(vanished.current.netRevenue,0);assert.equal(vanished.current.salesCount,0);assert.equal(vanished.previous.netRevenue,4000);assert.equal(vanished.delta,-4000);assert.equal(vanished.percent,-100);
 assert(!report.byBrand.some(row=>row.id==='Vanished'),'Existing current-period grouping is not expanded by previous-only groups');
 assert.equal(report.drivers.byBrand[0].id,'Gone');assert.equal(report.drivers.byBrand[0].current.netRevenue,-5000);assert.equal(report.drivers.brandCount,5);assert.equal(report.drivers.brandsTruncated,false);assert.equal(report.drivers.brandLimit,20);
 assert.deepEqual(x.state,before);
});

test('Driver and mix filters use the original seller/payment of old returns, with no fabricated percent from a zero base',()=>{
 const x=mixedFixture(),report=salesAnalytics(x.state,admin,{...period,shop:'0',brand:'gone',employee:seller.id,payment:'card',eventMode:'returns'});
 assert.equal(report.metrics.netRevenue,-5000);assert.equal(report.previous.netRevenue,0);comparison(report,'netRevenue',-5000,0,-5000,null);
 assert.deepEqual(report.drivers.byShop.map(row=>row.id),[0]);assert.equal(report.drivers.byShop[0].percent,null);assert.equal(report.drivers.byBrand.length,1);assert.equal(report.drivers.byBrand[0].id,'Gone');assert.equal(report.drivers.byBrand[0].delta,-5000);
 assert(report.byKind.every(row=>row.salesSharePercent===null));assert.equal(report.byKind.find(row=>row.id==='other').refundAmount,5000);assert.equal(report.byKind.find(row=>row.id==='service').refundAmount,0);
 const wrongPayment=salesAnalytics(x.state,admin,{...period,shop:'0',brand:'Gone',payment:'cash'});assert.equal(wrongPayment.metrics.returnsCount,0);assert.equal(wrongPayment.drivers.byBrand.length,0);
 const query=salesAnalytics(x.state,admin,{...period,q:'DEPTH-SERIAL-2'});assert.equal(query.metrics.salesAmount,10000);assert.equal(query.previous.salesAmount,0);assert.equal(query.drivers.byBrand[0].id,'Samsung');
});

test('Sales mix has all three types, gross-sales shares and public metrics only, including zero-price repair parts',()=>{
 const x=mixedFixture(),report=salesAnalytics(x.state,admin,period);
 assert.deepEqual(report.byKind.map(row=>row.id),['phone','other','service']);
 for(const field of ['salesAmount','refundAmount','netRevenue','soldUnits','returnedUnits'])assert.equal(report.byKind.reduce((sum,row)=>sum+row[field],0),report.metrics[field],field);
 assert(Math.abs(report.byKind.reduce((sum,row)=>sum+row.salesSharePercent,0)-100)<1e-10);publicOnly(report.byKind);
 assert.equal(report.byKind.find(row=>row.id==='other').salesSharePercent,6000/18000*100);
 const y=fixture(),part=y.product('Camera','Parts','other',1000),work=y.product('Repair work','','service',10000);y.receive(part,2,1000);
 const repair=body=>repairAction(y.state,body,admin),id=repair({action:'create',shop:0,customerName:'Synthetic customer',device:'Synthetic phone',issue:'Synthetic repair'});
 repair({action:'update',id,quote:10000,serviceProduct:work,parts:[{product:part,quantity:2}],externalCost:500,laborCost:500,approved:true});for(const status of ['diagnosing','in_progress','ready'])repair({action:'status',id,status});repair({action:'deliver',id,payment:'card'});y.posted(y.state.repairs[0].saleId,current);
 const repaired=salesAnalytics(y.state,admin,period);assert.equal(repaired.metrics.grossProfit,7000);publicOnly(repaired.byKind);
 const parts=repaired.byKind.find(row=>row.id==='other'),services=repaired.byKind.find(row=>row.id==='service');assert.equal(parts.soldUnits,2);assert.equal(parts.salesCount,1);assert.equal(parts.salesAmount,0);assert.equal(parts.salesSharePercent,0);assert.equal(services.salesAmount,10000);assert.equal(services.salesSharePercent,100);
 assert(repaired.notes.some(note=>note.includes('запчасти ремонта')));
});

test('Unknown prices on either side keep comparison profit and margin unknown while known revenue drivers remain exact',()=>{
 const x=fixture(),unpriced=x.product('Unpriced','Unpriced','other',10000),known=x.product('Known','Known','other',10000);x.receive(unpriced,2,null);x.receive(known,1,6000);
 const old=x.sale([[unpriced,1]],{at:prior});x.sale([[known,1]]);
 let report=salesAnalytics(x.state,admin,period);comparison(report,'grossProfit',4000,null,null,null);comparison(report,'marginPercent',40,null,null,null);
 assert.equal(report.drivers.byBrand.find(row=>row.id==='Unpriced').previous.grossProfit,null);assert.equal(report.drivers.byBrand.find(row=>row.id==='Unpriced').delta,-10000);
 x.sale([[unpriced,1]]);x.refund(old,unpriced,1);report=salesAnalytics(x.state,admin,period);
 comparison(report,'grossProfit',null,null,null,null);comparison(report,'marginPercent',null,null,null,null);assert.equal(report.metrics.unknownCostUnits,2);assert.equal(report.metrics.netRevenue,10000);
});

test('Empty periods and a negative previous net revenue keep zero/percentage semantics explicit',()=>{
 const x=fixture(),empty=salesAnalytics(x.state,admin,period);assert.equal(empty.drivers.byBrand.length,0);assert.equal(empty.drivers.byShop.length,0);assert(empty.byKind.every(row=>row.salesSharePercent===null));
 for(const row of Object.values(empty.comparison.metrics))assert.equal(row.percent,null);comparison(empty,'marginPercent',null,null,null,null);
 const service=x.product('Refunded work','','service',1000),old=x.sale([[service,2]],{at:older});x.sale([[service,1]],{at:prior});x.refund(old,service,2,prior);x.sale([[service,1]]);
 const report=salesAnalytics(x.state,admin,period);comparison(report,'netRevenue',1000,-1000,2000,200);assert.equal(report.drivers.byBrand[0].percent,200);comparison(report,'marginPercent',100,null,null,null);
});

test('Restricted roles receive no private fields anywhere in new structures and cannot aggregate another shop or employee',()=>{
 const x=mixedFixture();
 for(const role of ['cashier','manager']){
  const user={...seller,role},report=salesAnalytics(x.state,user,period);assert.equal(report.filters.shop,0);publicOnly(report);
  assert.deepEqual(report.drivers.byShop.map(row=>row.id),[0]);assert.equal(report.comparison.metrics.netRevenue.current,7000);assert.equal(report.comparison.metrics.netRevenue.previous,24000);
  assert(!Object.hasOwn(report.comparison.metrics,'grossProfit'));assert(!Object.hasOwn(report.comparison.metrics,'marginPercent'));
  assert.throws(()=>salesAnalytics(x.state,user,{...period,shop:'1'}),/вашей/);assert.throws(()=>salesAnalytics(x.state,user,{...period,employee:foreign.id}),/недоступен/);
 }
 const leader=salesAnalytics(x.state,{...admin,role:'leader'},period);assert.equal(leader.comparison.metrics.grossProfit.current,6000);publicOnly(leader.byKind);
 assert.throws(()=>salesAnalytics(x.state,{id:'tech',role:'technician',shop:1},period),/недоступна/);
});

test('All operations are aggregated before document and brand display caps, without mutating state',()=>{
 const x=fixture(),products=Array.from({length:25},(_,index)=>x.product('Service '+index,'Brand '+String(index).padStart(2,'0'),'service',1000+index));
 for(const product of products)x.sale([[product,1]],{at:prior});
 const counts=Array(25).fill(0);let salesAmount=0;
 for(let index=0;index<211;index++){const productIndex=index%products.length;x.sale([[products[productIndex],1]]);counts[productIndex]++;salesAmount+=1000+productIndex;}
 const before=structuredClone(x.state),report=salesAnalytics(x.state,admin,period),previousAmount=products.reduce((sum,_,index)=>sum+1000+index,0);
 assert.equal(report.documents.length,200);assert.equal(report.documentCount,211);assert.equal(report.truncated,true);assert.equal(report.metrics.salesCount,211);assert.equal(report.metrics.salesAmount,salesAmount);
 comparison(report,'salesCount',211,25,186,186/25*100);assert.equal(report.drivers.byShop[0].current.salesCount,211);assert.equal(report.drivers.byShop[0].delta,salesAmount-previousAmount);
 assert.equal(report.drivers.byBrand.length,20);assert.equal(report.drivers.brandCount,25);assert.equal(report.drivers.brandsTruncated,true);assert.equal(report.drivers.brandLimit,20);
 const expected=counts.map((count,index)=>({id:'Brand '+String(index).padStart(2,'0'),delta:(count-1)*(1000+index),current:count*(1000+index)})).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta)||b.current-a.current||a.id.localeCompare(b.id,'ru')).slice(0,20);
 assert.deepEqual(report.drivers.byBrand.map(row=>({id:row.id,delta:row.delta,current:row.current.netRevenue})),expected);
 assert.equal(report.byKind.find(row=>row.id==='service').salesCount,211);assert.equal(report.byKind.find(row=>row.id==='service').salesAmount,salesAmount);assert.deepEqual(x.state,before);
});
