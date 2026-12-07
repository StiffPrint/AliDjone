import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh} from '../lib/warehouse.mjs';
import {finance} from '../lib/finance.mjs';

test('Period report uses Moscow date bounds, separates present cash and historical cash, nets service returns',()=>{
 const s=fresh(),admin={role:'admin',shop:null},cashier={role:'cashier',shop:0};
 s.products=[{id:'service',name:'Setup',kind:'service',buy:0,sell:10000}];s.balances.service=[0,0,0];
 const sale={id:'sale',type:'sale',status:'posted',shop:0,payment:'cash',posted:'2026-12-01T21:05:00Z',lines:[{id:'line',product:'service',name:'Setup',quantity:1,sell:10000,cost:0}]};
 const returned={id:'return',type:'customer_return',sale:'sale',status:'posted',shop:0,posted:'2026-12-02T10:00:00Z',lines:[{id:'return-line',product:'service',name:'Setup',quantity:1,sell:10000,cost:0}]};
 s.documents=[sale,returned];
 s.cash=[{id:'opening',type:'opening',shop:0,amount:5000,at:'2026-12-01T10:00:00Z'},{id:'deposit',type:'deposit',shop:0,amount:2000,at:'2026-12-03T10:00:00Z'}];
 const report=finance(s,admin,{shop:0,from:'2026-12-02',to:'2026-12-02'}),shop=report.shops[0];
 assert.equal(shop.revenue,10000);assert.equal(shop.refunds,10000);assert.equal(shop.knownCost,0);assert.equal(shop.profit,0);
 assert.equal(shop.cashOpening,5000);assert.equal(shop.cashMovement,0);assert.equal(shop.cashClosing,5000);assert.equal(shop.cash,7000);
 assert.equal(report.topProducts[0].kind,'service');assert.equal(report.topProducts[0].quantity,0);assert.equal(report.topProducts[0].netRevenue,0);
 const scoped=finance(s,cashier,{from:'2026-12-02',to:'2026-12-02'});assert.equal(scoped.shops.length,1);assert.ok(!('knownCost' in scoped.shops[0]));assert.ok(!('profit' in scoped.shops[0]));
 assert.throws(()=>finance(s,cashier,{shop:1}),/вашего/);
 for(const options of [{from:'2026-02-30'},{to:'hello'},{from:'2026-12-03',to:'2026-12-02'}])assert.throws(()=>finance(s,admin,options));
});
