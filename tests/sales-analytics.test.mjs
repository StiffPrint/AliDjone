import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply} from '../lib/warehouse.mjs';
import {salesAnalytics} from '../lib/sales-analytics.mjs';

const admin={id:'owner',login:'admin',name:'Owner',role:'admin',active:1,shop:null};
const seller={id:'seller',login:'seller',name:'Seller',role:'cashier',active:1,shop:0};
const foreign={id:'foreign',login:'foreign',name:'Foreign seller',role:'cashier',active:1,shop:1};
function fixture() {
 let state=fresh();state.staff.push({...admin},{...seller},{...foreign});
 const run=(body,user=admin)=>{const copy=structuredClone(state);const result=apply(copy,body,user);state=copy;return result;};
 const product=(name,brand,kind,barcode,sell)=>run({action:'product',product:{name,brand,kind,barcode,sell,buy:999999}});
 const phone=product('A55','Samsung','phone','001',15000),accessory=product('Case','Baseus','other','002',500),service=product('Setup','','service','003',1000),unknown=product('Old stock','Unknown','other','004',1000);
 const receive=(shop,p,quantity,buy,serials=[],opening=false)=>{const id=run({action:'create',type:'receipt',shop,opening});run({action:'line',id,product:p,quantity,buy});const line=state.documents.find(d=>d.id===id).lines[0].id;for(const serial of serials)run({action:'scan',id,line,serial});run({action:'post',id});};
 receive(0,phone,3,10000,['SN-A','SN-B','SN-PREV']);receive(1,phone,1,10000,['SN-FOREIGN']);receive(0,accessory,3,200);receive(0,unknown,1,null,[],true);
 const sell=(user,payment,at,lines)=>{const id=run({action:'create',type:'sale',shop:user.shop,payment},user);for(const l of lines){if(l.serial_ids){for(const unitid of l.serial_ids)run({action:'serial_add',id,serial:state.units.find(u=>u.id===unitid).serial},user);}else run({action:'line',id,...l},user);}run({action:'post',id},user);state.documents.find(d=>d.id===id).posted=at;return id;};
 const ids=serials=>state.units.filter(u=>serials.includes(u.serial)).map(u=>u.id);
 const current=sell(seller,'card','2026-12-05T21:05:00Z',[{product:phone,serial_ids:ids(['SN-A','SN-B'])},{product:service,quantity:1}]);
 sell(seller,'cash','2026-12-05T10:00:00Z',[{product:phone,serial_ids:ids(['SN-PREV'])}]);
 sell(foreign,'cash','2026-12-06T10:00:00Z',[{product:phone,serial_ids:ids(['SN-FOREIGN'])}]);
 sell(seller,'cash','2026-12-06T11:00:00Z',[{product:unknown,quantity:1}]);
 const ret=run({action:'create',type:'customer_return',shop:0,sale:current});
 const soldLine=state.documents.find(d=>d.id===current).lines.find(l=>l.product===phone);
 run({action:'line',id:ret,product:phone,sale_line:soldLine.id});
 const retLine=state.documents.find(d=>d.id===ret).lines[0];
 run({action:'update_line',id:ret,line:retLine.id,serial_ids:ids(['SN-A'])});run({action:'post',id:ret});state.documents.find(d=>d.id===ret).posted='2026-12-06T12:00:00Z';
 return {get state(){return state;},phone,service,unknown,accessory};
}
const period={from:'2026-12-06',to:'2026-12-06'};

test('Deep conjunctive filters use original seller/payment for returns and historical cost; comparison and line receipt mean are correct',()=>{
 const x=fixture(),before=structuredClone(x.state);
 const report=salesAnalytics(x.state,admin,{...period,shop:'0',brand:'Samsung',kind:'phone',employee:'seller',payment:'card'});
 assert.equal(report.metrics.salesAmount,30000);assert.equal(report.metrics.refundAmount,15000);assert.equal(report.metrics.netRevenue,15000);
 assert.equal(report.metrics.salesCount,1);assert.equal(report.metrics.returnsCount,1);assert.equal(report.metrics.averageReceipt,30000);
 assert.equal(report.metrics.knownCost,10000);assert.equal(report.metrics.grossProfit,5000);assert.equal(report.metrics.unknownCostUnits,0);
 assert.equal(report.byBrand.length,1);assert.equal(report.byEmployee[0].id,'seller');assert.equal(report.documents.find(d=>d.type==='customer_return').payment,'card');
 assert.equal(report.previous.netRevenue,0);assert.equal(report.comparison.netRevenuePercent,null);
 const allSamsung=salesAnalytics(x.state,admin,{...period,brand:'Samsung'});
 assert.equal(allSamsung.previous.netRevenue,15000);assert.equal(allSamsung.metrics.netRevenue,30000);assert.equal(allSamsung.comparison.netRevenuePercent,100);
 assert.deepEqual(x.state,before);
});

test('Unknown costs are never cancelled, service has no stock cost and restricted roles expose no margin fields or foreign people',()=>{
 const x=fixture();
 const all=salesAnalytics(x.state,admin,period);assert.equal(all.metrics.grossProfit,null);assert.equal(all.metrics.marginPercent,null);assert.equal(all.metrics.unknownCostUnits,1);
 const service=salesAnalytics(x.state,admin,{...period,kind:'service',brand:'__none__'});assert.equal(service.metrics.salesAmount,1000);assert.equal(service.metrics.grossProfit,1000);
 const scoped=salesAnalytics(x.state,seller,period);assert.equal(scoped.filters.shop,0);assert.equal(scoped.options.shops.length,1);assert.ok(!scoped.options.employees.some(e=>e.id==='foreign'));
 for(const row of [scoped.metrics,scoped.previous,...scoped.timeline,...scoped.byBrand,...scoped.byShop,...scoped.byEmployee,...scoped.topProducts,...scoped.documents]) {
  for(const field of ['knownCost','unknownCostUnits','grossProfit','marginPercent'])assert.ok(!(field in row),field);
 }
 assert.throws(()=>salesAnalytics(x.state,seller,{...period,shop:'1'}),/вашей/);
 assert.throws(()=>salesAnalytics(x.state,seller,{...period,employee:'foreign'}),/недоступен/);
 assert.ok(!JSON.stringify(scoped.options).includes('login'));
});

test('Date bounds, empty days, modes, case-insensitive search and option metadata are explicit and validated',()=>{
 const x=fixture();
 const empty=salesAnalytics(x.state,admin,{from:'2026-12-07',to:'2026-12-08'});assert.equal(empty.timeline.length,2);assert.equal(empty.timeline[0].salesCount,0);assert.equal(empty.metrics.averageReceipt,0);
 const returns=salesAnalytics(x.state,admin,{...period,eventMode:'returns',brand:'samsung'});assert.equal(returns.metrics.salesAmount,0);assert.equal(returns.metrics.refundAmount,15000);assert.equal(returns.metrics.marginPercent,null);
 const query=salesAnalytics(x.state,admin,{...period,q:'sn-b'});assert.equal(query.metrics.salesAmount,30000);assert.ok(query.notes.some(n=>n.includes('всю строку')));
 assert.ok(query.options.products.find(p=>p.id===x.phone).name.includes('001'));
 for(const options of [{from:'2026-02-30'}, {from:'2025-01-01',to:'2026-12-06'}, {from:'2026-12-07',to:'2026-12-06'}, {shop:'3'}, {payment:'crypto'}, {kind:'bad'}, {eventMode:'bad'}, {q:'x'.repeat(201)}])assert.throws(()=>salesAnalytics(x.state,admin,{...period,...options}));
 assert.throws(()=>salesAnalytics(x.state,{role:'random'},period));
});
