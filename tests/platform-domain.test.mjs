import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply,staffChange,view,qty,serialHistory} from '../lib/warehouse.mjs';
import {finance,cashChange} from '../lib/finance.mjs';
import {validateImport} from '../lib/import-state.mjs';
const owner={id:'owner',login:'admin',name:'Owner',role:'admin',active:1,shop:null};
function fixture(){let state=fresh();state.staff.push({...owner});return {get s(){return state;},run(body,user=owner){const next=structuredClone(state),result=apply(next,body,user);state=next;return result;}};}
const product=(x,extra={})=>x.run({action:'product',product:{name:'Model',barcode:crypto.randomUUID(),kind:'other',buy:9900,sell:20000,...extra}});
function receipt(x,p,quantity,buy,serials=[],opening=false){const id=x.run({action:'create',type:'receipt',shop:0,opening});x.run({action:'line',id,product:p,quantity,buy});const line=x.s.documents.find(d=>d.id===id).lines[0].id;for(const serial of serials)x.run({action:'scan',id,line,serial});x.run({action:'post',id});return id;}

test('Actual receipt prices are explicit, zero is valid, ordinary unknown rejects, template edits never rewrite FIFO or unit costs',()=>{
 const x=fixture(),p=product(x),phone=product(x,{kind:'phone'});
 const id=x.run({action:'create',type:'receipt',shop:0});
 x.run({action:'line',id,product:p,quantity:2});
 assert.equal(x.s.documents[0].lines[0].buy,null);
 assert.throws(()=>x.run({action:'post',id}),/фактическую/);
 x.run({action:'update_line',id,line:x.s.documents[0].lines[0].id,quantity:2,buy:1000});x.run({action:'post',id});
 receipt(x,p,2,2000);receipt(x,phone,1,0,['ZERO-COST']);
 x.run({action:'product',product:{...x.s.products.find(v=>v.id===p),buy:7777,sell:25000}});
 const sale=x.run({action:'create',type:'sale',shop:0,payment:'card'});
 x.run({action:'line',id:sale,product:p,quantity:3});x.run({action:'serial_add',id:sale,serial:'ZERO-COST'});x.run({action:'post',id:sale});
 const d=x.s.documents.find(d=>d.id===sale);assert.equal(d.lines[0].cost,4000);assert.equal(d.lines[1].cost,0);
 const opening=product(x);receipt(x,opening,1,null,[],true);
 assert.equal(x.s.lots.find(l=>l.product===opening).buy,null);
 assert.deepEqual(validateImport(x.s),x.s);
});

test('Services sell and return with zero stock movement; cashier is scoped and cannot change prices, refund, withdraw or edit other drafts',()=>{
 const x=fixture(),p=product(x,{kind:'service',brand:'Brand',sku:'SERV-1',sell:10000});
 const cashier={id:'cashier',login:'seller',name:'Seller',role:'cashier',shop:0,active:1};
 x.s.staff.push(cashier);
 assert.throws(()=>x.run({action:'create',type:'receipt',shop:0},cashier),/Кассиру/);
 assert.throws(()=>x.run({action:'create',type:'sale',shop:1},cashier),/магазина/);
 assert.throws(()=>cashChange(x.s,{shop:0,type:'withdrawal',amount:1,reason:'x'},cashier),/Кассир/);
 const other=x.run({action:'create',type:'sale',shop:0});
 assert.throws(()=>x.run({action:'line',id:other,product:p},cashier),/другому/);
 const sale=x.run({action:'create',type:'sale',shop:0},cashier);
 assert.throws(()=>x.run({action:'line',id:sale,product:p,sell:1},cashier),/цену/);
 x.run({action:'line',id:sale,product:p,quantity:2},cashier);x.run({action:'payment',id:sale,payment:'card'},cashier);x.run({action:'post',id:sale},cashier);
 const d=x.s.documents.find(d=>d.id===sale);assert.equal(d.payment,'card');assert.equal(d.lines[0].cost,0);assert.deepEqual(x.s.balances[p],[0,0,0]);
 assert.throws(()=>x.run({action:'create',type:'customer_return',shop:0,sale},cashier),/Кассиру/);
 const ret=x.run({action:'create',type:'customer_return',shop:0,sale});
 x.run({action:'line',id:ret,product:p,quantity:1,sale_line:d.lines[0].id});x.run({action:'post',id:ret});
 assert.deepEqual(x.s.balances[p],[0,0,0]);assert.equal(x.s.lots.length,0);
 assert.equal(finance(x.s,owner).shops[0].profit,10000);
 const report=finance(x.s,cashier);assert(!('profit' in report.shops[0]));assert.equal(report.topProducts[0].quantity,1);
 assert(!('buy' in view(x.s,cashier).products[0]));
 assert.deepEqual(validateImport(x.s),x.s);
 const employee=staffChange(x.s,{login:'C2',name:'Second',role:'cashier',shop:2},owner);assert.equal(x.s.staff.find(s=>s.id===employee).shop,2);
});

test('Inventory records zero counts, creates immutable linked corrections, preserves costs and rejects stale counts; serial history stays scoped',()=>{
 const x=fixture(),p=product(x),phone=product(x,{kind:'phone'});
 receipt(x,p,5,1000);receipt(x,phone,2,4000,['INV-A','INV-B']);
 const inv=x.run({action:'create',type:'inventory',shop:0,reason:'Monthly count'});
 x.run({action:'inventory_count',id:inv,product:p,counted:0});x.run({action:'inventory_count',id:inv,product:phone,serial_ids:[x.s.units[0].id]});x.run({action:'post',id:inv});
 assert.equal(qty(x.s,p,0),0);assert.equal(qty(x.s,phone,0),1);
 const d=x.s.documents.find(d=>d.id===inv);assert.equal(d.lines[0].variance,-5);assert.equal(d.correctedDocuments.length,2);
 assert.equal(finance(x.s,owner).shops[0].writeoffCost,9000);
 const count=x.s.documents.length;x.run({action:'post',id:inv});assert.equal(x.s.documents.length,count);
 assert.throws(()=>x.run({action:'inventory_count',id:inv,product:p,counted:5}),/проведён/);
 const surplus=x.run({action:'create',type:'inventory',shop:0,reason:'Found'});x.run({action:'inventory_count',id:surplus,product:p,counted:2});x.run({action:'post',id:surplus});
 assert.equal(qty(x.s,p,0),2);assert.equal(x.s.lots.at(-1).buy,null);
 const stale=x.run({action:'create',type:'inventory',shop:0,reason:'Stale'});x.run({action:'inventory_count',id:stale,product:p,counted:2});receipt(x,p,1,1000);assert.throws(()=>x.run({action:'post',id:stale}),/Склад изменился/);
 const history=serialHistory(x.s,owner,'inv-b');assert(history.events.some(d=>d.type==='writeoff'));
 assert.throws(()=>serialHistory(x.s,{role:'cashier',shop:2},'INV-B'),/недоступен/);
 assert.deepEqual(validateImport(x.s),x.s);
 const broken=structuredClone(x.s);broken.documents.find(d=>d.id===inv).correctedDocuments=[];
 assert.throws(()=>validateImport(broken),/inventory correction/);
});

test('Moscow inclusive date range, cash opening/closing and top products reflect returns without exposing margins',()=>{
 const x=fixture(),p=product(x,{kind:'service'});
 const sale=x.run({action:'create',type:'sale',shop:0});x.run({action:'line',id:sale,product:p});x.run({action:'post',id:sale});x.s.documents.find(d=>d.id===sale).posted='2026-12-01T22:00:00Z';
 cashChange(x.s,{shop:0,type:'deposit',amount:1234,reason:'Before'},owner);x.s.cash[0].at='2026-12-01T20:00:00Z';
 const range=finance(x.s,owner,{from:'2026-12-02',to:'2026-12-03'});
 assert.equal(range.shops[0].cashOpening,1234);assert.equal(range.shops[0].cashMovement,20000);assert.equal(range.shops[0].cashClosing,21234);assert.equal(range.topProducts[0].netRevenue,20000);
 assert.throws(()=>finance(x.s,owner,{from:'2026-12-03',to:'2026-12-02'}),/Начало/);
 assert.throws(()=>finance(x.s,owner,{from:'2026-02-30'}),/корректные/);
});
