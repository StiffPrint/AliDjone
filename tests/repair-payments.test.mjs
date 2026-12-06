import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fresh,apply} from '../lib/warehouse.mjs';
import {repairAction,repairView,validateRepairs} from '../lib/repairs.mjs';
import {cashBalance,cashChange,finance} from '../lib/finance.mjs';
import {validateImport} from '../lib/import-state.mjs';
import {Store} from '../server/store.mjs';
import {makeBackup,inspectDatabase} from '../server/database-safety.mjs';
import {hashPassword} from '../server/auth.mjs';

const owner={id:'owner',login:'admin',name:'Owner',role:'admin',active:1,shop:null};
const cashier={id:'cashier',login:'cashier',name:'Cashier',role:'cashier',active:1,shop:0};
const manager={id:'manager',login:'manager',name:'Manager',role:'manager',active:1,shop:0};
const leader={id:'leader',login:'leader',name:'Leader',role:'leader',active:1,shop:null};

function fixture(payment='cash',deliver=true) {
 const state=fresh();state.staff.push(owner,cashier,manager,leader);
 const action=body=>apply(state,body,owner);
 const service=action({action:'product',product:{name:'Ремонт',barcode:'SERVICE',kind:'service',sell:10000,buy:null}});
 const part=action({action:'product',product:{name:'Запчасть',barcode:'PART',kind:'other',sell:5000,buy:90000}});
 const receipt=action({action:'create',type:'receipt',shop:0});action({action:'line',id:receipt,product:part,quantity:3,buy:2000});action({action:'post',id:receipt});
 // Keep this historical repair fixture on its original point; new intake routing is covered separately.
 const repair=repairAction(state,{action:'create',shop:0,customerName:'Synthetic customer',device:'Synthetic phone',issue:'Synthetic issue'},owner);
 repairAction(state,{action:'update',id:repair,quote:10000,serviceProduct:service,parts:[{product:part,quantity:1}],externalCost:500,laborCost:1000,approved:true},owner);
 for(const status of ['diagnosing','in_progress','ready'])repairAction(state,{action:'status',id:repair,status},owner);
 if(deliver)repairAction(state,{action:'deliver',id:repair,payment},cashier);
 const pay=(amount,user=owner,extra={})=>cashChange(state,{type:'repair_payment',repair,shop:0,amount,reason:'Выплата фактических затрат ремонта',...extra},user);
 return {state,action,repair,service,part,pay};
}

test('Linked repair payments settle cash in parts without subtracting delivered costs from profit twice',()=>{
 const x=fixture(),before=finance(x.state,owner).shops[0];assert.equal(before.profit,6500);assert.equal(before.knownCost,3500);assert.equal(before.cash,10000);
 assert.equal(repairView(x.state,owner).repairs[0].canSettle,true);
 x.pay(500);let job=repairView(x.state,owner).repairs[0];assert.equal(job.paidDirectCost,500);assert.equal(job.unpaidDirectCost,1000);
 x.pay(1000,leader);job=repairView(x.state,owner).repairs[0];assert.equal(job.paidDirectCost,1500);assert.equal(job.unpaidDirectCost,0);assert.equal(job.canSettle,false);
 const after=finance(x.state,owner).shops[0];assert.equal(after.cash,8500);assert.equal(cashBalance(x.state,0),8500);assert.equal(after.knownCost,3500);assert.equal(after.expenses,0);assert.equal(after.profit,6500);
 assert.equal(x.state.balances[x.part][0],2);assert.equal(x.state.cash.length,2);assert(x.state.cash.every(entry=>entry.repair===x.repair));
 assert.throws(()=>x.pay(1),/неоплаченные/);assert.deepEqual(validateImport(x.state),x.state);
 // A work refund reverses revenue, while actual costs and their payments remain.
 const sale=x.state.documents.find(d=>d.repair===x.repair),line=sale.lines.find(l=>l.product===x.service),returned=x.action({action:'create',type:'customer_return',shop:0,sale:sale.id});
 x.action({action:'line',id:returned,product:x.service,quantity:1,sale_line:line.id});
 assert.throws(()=>x.action({action:'post',id:returned}),/Недостаточно наличных/);
 cashChange(x.state,{type:'deposit',shop:0,amount:1500,reason:'Synthetic cash funding for refund'},owner);x.action({action:'post',id:returned});
 job=repairView(x.state,owner).repairs[0];assert.equal(job.paidDirectCost,1500);assert.equal(job.unpaidDirectCost,0);assert.equal(job.grossProfit,-3500);assert.throws(()=>x.pay(1),/неоплаченные/);
 assert.equal(finance(x.state,owner).shops[0].profit,-3500);assert.deepEqual(validateImport(x.state),x.state);
});

test('Repair settlement requires a delivered linked job, leadership, correct cash desk, remaining cost and available cash',()=>{
 const x=fixture('card'),unchanged=structuredClone(x.state);
 for(const user of [cashier,manager])assert.throws(()=>x.pay(100,user),/Кассир|руководитель/);
 assert.throws(()=>x.pay(100,owner,{shop:1}),/точки ремонта/);assert.throws(()=>x.pay(100,owner,{repair:'missing'}),/выданный ремонт/);
 assert.throws(()=>x.pay(1501),/неоплаченные/);assert.throws(()=>x.pay(0),/положительную/);assert.throws(()=>x.pay(100),/Недостаточно/);
 assert.deepEqual(x.state,unchanged,'Rejected payments must not create cash or audit records');
 const ready=fixture('cash',false);assert.throws(()=>ready.pay(100),/выданный ремонт/);assert.equal(repairView(ready.state,owner).repairs[0].canSettle,false);
 cashChange(x.state,{type:'deposit',shop:0,amount:1500,reason:'Synthetic cash deposit'},cashier);x.pay(1500);
 assert.throws(()=>cashChange(x.state,{type:'expense',repair:x.repair,shop:0,amount:1,reason:'Not a settlement'},owner),/только для выплаты/);
 for(const user of [manager,cashier]) {
  const hidden=repairView(x.state,user).repairs[0];assert.equal(hidden.canSettle,false);
  for(const key of ['externalCost','laborCost','paidDirectCost','unpaidDirectCost','stockCost','totalCost','grossProfit'])assert(!Object.hasOwn(hidden,key),key);
  assert(finance(x.state,user).entries.every(entry=>entry.type!=='repair_payment'),'Settlement lines reveal private direct costs');
 }
});

test('Import and full-backup repair validation reject broken, premature, wrong-shop and overpaid settlement links',()=>{
 const x=fixture();x.pay(500);assert.deepEqual(validateImport(x.state),x.state);validateRepairs(x.state);
 for(const change of [
  state=>{state.cash[0].repair='missing';},
  state=>{state.cash[0].shop=1;},
  state=>{state.cash[0].amount=1501;},
  state=>{state.cash[0].at=new Date(Date.parse(state.repairs[0].delivered)-1).toISOString();},
  state=>{state.cash.push({...state.cash[0],id:'second-payment',amount:1001});},
  state=>{state.cash[0].type='expense';},
 ]) {
  const bad=structuredClone(x.state);change(bad);assert.throws(()=>validateImport(bad),/выплат|Выплат|затрат|Ссылка/);assert.throws(()=>validateRepairs(bad));
 }
 const noJobs=structuredClone(x.state);delete noJobs.repairs;assert.throws(()=>validateRepairs(noJobs),/отсутствующий ремонт/);
});

test('SQLite backup inspection validates repair-payment links and caps before any restore can touch the current database',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'repair-payment-backup-')),store=new Store(join(directory,'source.sqlite'));
 try {
  const x=fixture();x.pay(500);store.transaction(()=>store.save(store.read(),x.state));
  store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword('Synthetic-backup-password-999!'),owner.id);
  const valid=join(directory,'valid.sqlite');await makeBackup(store.db,valid);assert.equal(inspectDatabase(valid).counts.cash,1);
  for(const [name,change]of [['missing',entry=>({...entry,repair:'missing'})],['cap',entry=>({...entry,amount:1501})]]) {
   const path=join(directory,name+'.sqlite');copyFileSync(valid,path);const copy=new DatabaseSync(path);
   try {const row=copy.prepare('SELECT id,payload FROM cash').get();copy.prepare('UPDATE cash SET payload=? WHERE id=?').run(JSON.stringify(change(JSON.parse(row.payload))),row.id);}finally{copy.close();}
   assert.throws(()=>inspectDatabase(path),/выплаты|Выплаты/);assert.deepEqual(store.read(),x.state);
  }
  assert.equal(inspectDatabase(valid).counts.repairs,1,'Rejecting another copy must not damage the valid source snapshot');
 } finally {store.close();rmSync(directory,{recursive:true,force:true});}
});
