import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh,apply,view,staffChange} from '../lib/warehouse.mjs';
import {repairAction,repairView} from '../lib/repairs.mjs';
import {validateImport} from '../lib/import-state.mjs';
import {finance,cashChange} from '../lib/finance.mjs';
import {Store} from '../server/store.mjs';
import {makeBackup,restoreDatabase,inspectDatabase} from '../server/database-safety.mjs';
import {hashPassword} from '../server/auth.mjs';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const admin={id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1};
const origin={id:'origin',login:'origin',name:'Origin',role:'cashier',shop:0,active:1};
const central={id:'central',login:'central',name:'Central',role:'cashier',shop:1,active:1};
const manager={...central,id:'manager',login:'manager',role:'manager'};
const foreign={...origin,id:'foreign',login:'foreign',shop:2};
const tech={id:'tech',login:'tech',name:'Technician',role:'technician',shop:1,active:1};
const intake={customerName:'Synthetic customer',device:'Synthetic phone',issue:'Synthetic camera repair',contact:'Test contact',serial:'CUSTOMER-DEVICE'};
function fixture(){
 const state=fresh();state.staff.push(admin,origin,central,manager,foreign,tech);
 const run=body=>apply(state,body,admin),repair=(body,user=admin)=>repairAction(state,body,user);
 const part=run({action:'product',product:{name:'Camera',barcode:'PART',kind:'other',sell:50000,buy:null}}),service=run({action:'product',product:{name:'Camera repair',barcode:'WORK',kind:'service',sell:150000,buy:null}});
 for(const [shop,quantity,buy] of [[0,5,10000],[1,3,25000]]){const id=run({action:'create',type:'receipt',shop});run({action:'line',id,product:part,quantity,buy});run({action:'post',id});}
 const request=(intakeShop=0,user=origin)=>repair({action:'create_request',intakeShop,...intake},user);
 const job=id=>state.repairs.find(job=>job.id===id);
 const estimate=id=>repair({action:'update',id,quote:150000,serviceProduct:service,parts:[{product:part,quantity:1}],externalCost:20000,laborCost:30000},tech);
 return {state,run,repair,part,service,request,job,estimate};
}
const operatingState=state=>({documents:state.documents,balances:state.balances,lots:state.lots,units:state.units,cash:state.cash});

test('New requests retain origin custody but all work, stock, revenue and payouts belong to Central',()=>{
 const x=fixture(),before=structuredClone(operatingState(x.state)),id=x.request();
 assert.deepEqual({shop:x.job(id).shop,intakeShop:x.job(id).intakeShop,workshopShop:x.job(id).workshopShop,custody:x.job(id).custody},{shop:1,intakeShop:0,workshopShop:1,custody:'intake'});
 assert.deepEqual(operatingState(x.state),before);assert.deepEqual(validateImport(x.state),x.state);
 assert.equal(repairView(x.state,origin).repairs[0].canDispatch,true);assert.equal(repairView(x.state,tech).repairs[0].canEditEstimate,false);
 assert.equal(repairView(x.state,foreign).repairs.length,0);assert.equal(repairView(x.state,admin,0).repairs[0].id,id);
 for(const user of [admin,tech])assert.throws(()=>x.repair({action:'update',id,quote:150000},user),/получения|получение/);
 assert.throws(()=>x.repair({action:'status',id,status:'diagnosing'},tech),/получение/);
 x.repair({action:'dispatch',id},origin);assert.equal(x.job(id).custody,'in_transit');
 const dispatched=structuredClone(x.job(id));x.repair({action:'dispatch',id},origin);assert.deepEqual(x.job(id),dispatched);
 assert.throws(()=>x.repair({action:'accept_workshop',id},origin),/Центральный/);
 assert.throws(()=>x.repair({action:'accept_workshop',id},foreign),/своей/);
 x.repair({action:'accept_workshop',id},tech);assert.equal(x.job(id).custody,'workshop');
 const accepted=structuredClone(x.job(id));x.repair({action:'accept_workshop',id},tech);assert.deepEqual(x.job(id),accepted);
 x.repair({action:'status',id,status:'diagnosing'},tech);x.estimate(id);
 assert.equal(x.job(id).status,'awaiting_approval');assert.equal(x.job(id).approved,false);
 assert.deepEqual(operatingState(x.state),before,'Dispatch, receiving and estimates must never reserve or move inventory or money');
 assert.throws(()=>x.repair({action:'status',id,status:'in_progress'},tech),/согласуйте/);
 assert.throws(()=>x.repair({action:'update',id,approved:true},tech),/утверждает/);
 assert.throws(()=>x.repair({action:'update',id,quote:1},manager),/Смету/);
 x.repair({action:'update',id,approved:true});x.repair({action:'status',id,status:'in_progress'},tech);
 x.repair({action:'status',id,status:'ready'},tech);
 assert.throws(()=>x.repair({action:'deliver',id,payment:'cash'},tech),/не выдаёт/);
 assert.throws(()=>x.repair({action:'deliver',id,payment:'cash'},origin),/Центральном/);
 x.repair({action:'deliver',id,payment:'cash'},central);assert.equal(x.job(id).custody,'customer');
 assert.deepEqual(x.state.balances[x.part],[5,2,0]);assert.deepEqual(x.state.balances[x.service],[0,0,0]);
 const sale=x.state.documents.find(d=>d.id===x.job(id).saleId);assert.equal(sale.shop,1);assert.equal(sale.lines.find(l=>l.product===x.part).cost,25000);
 const shops=finance(x.state,admin).shops;assert.equal(shops[0].revenue,0);assert.equal(shops[1].revenue,150000);assert.equal(shops[1].knownCost,75000);assert.equal(shops[1].cash,150000);
 assert.throws(()=>cashChange(x.state,{shop:0,type:'repair_payment',repair:id,amount:1,reason:'Wrong point'},admin),/точки/);
 assert.throws(()=>cashChange(x.state,{shop:1,type:'repair_payment',repair:id,amount:1,reason:'Forbidden'},tech));
 cashChange(x.state,{shop:1,type:'repair_payment',repair:id,amount:50000,reason:'Actual workshop costs'},admin);
 const delivered=structuredClone(x.state);x.repair({action:'deliver',id,payment:'cash'},central);assert.deepEqual(x.state,delivered);
 assert.deepEqual(validateImport(x.state),x.state);
});

test('Technician proposal edits revoke approval, stop work and cannot approve, cancel, receive other shops or edit intake identities',()=>{
 const x=fixture(),id=x.request(1,central);assert.equal(x.job(id).custody,'workshop');
 x.repair({action:'status',id,status:'diagnosing'},tech);x.estimate(id);x.repair({action:'update',id,approved:true});x.repair({action:'status',id,status:'in_progress'},tech);
 x.repair({action:'update',id,laborCost:30000},tech);assert.equal(x.job(id).approved,false);assert.equal(x.job(id).status,'awaiting_approval','Even an unchanged submitted amount requires approval again');
 for(const body of [{action:'update',id,approved:true},{action:'update',id,approved:false},{action:'update',id,device:'Other phone'},{action:'status',id,status:'cancelled'},{action:'status',id,status:'in_progress'},{action:'status',id,status:'ready'}]){
  const before=structuredClone(x.state);assert.throws(()=>x.repair(body,tech));assert.deepEqual(x.state,before);
 }
 x.repair({action:'update',id,approved:true});x.repair({action:'status',id,status:'in_progress'},tech);x.repair({action:'status',id,status:'ready'},tech);
 x.repair({action:'update',id,externalCost:21000});assert.equal(x.job(id).approved,false);assert.equal(x.job(id).status,'awaiting_approval');assert.deepEqual(validateImport(x.state),x.state);
});

test('Technician projections expose proposal fields and only Central stock choices, with no warehouse documents, profit or settlements',()=>{
 const x=fixture(),id=x.request(1,central);x.estimate(id);
 const before=structuredClone(x.state),report=repairView(x.state,tech),job=report.repairs[0];
 assert.equal(report.canProposeEstimate,true);assert.equal(report.canApproveEstimate,false);assert.equal(report.canSeeCosts,false);assert.equal(job.canEditEstimate,true);
 assert.equal(job.externalCost,20000);assert.equal(job.laborCost,30000);assert.equal(job.quote,150000);
 for(const key of ['stockCost','totalCost','grossProfit','estimatedStockCost','estimatedTotalCost','estimatedGrossProfit','paidDirectCost','unpaidDirectCost','refundAmount','netRevenue'])assert.equal(Object.hasOwn(job,key),false,key);
 assert.deepEqual(report.partProducts[0].quantities,[0,3,0]);assert.throws(()=>repairView(x.state,tech,0),/своей/);
 const minimal=view(x.state,tech);for(const key of ['documents','audit','units','products'])assert.deepEqual(minimal[key],[]);assert.deepEqual(minimal.balances,{});
 for(const key of ['cash','lots','repairs','staff'])assert.equal(Object.hasOwn(minimal,key),false,key);
 const projectedOrigin=repairView(x.state,origin);assert.equal(projectedOrigin.repairs.length,0,'A central-origin request does not belong to another point');
 assert.deepEqual(x.state,before);
});

test('Role provisioning and import fix technicians to Central and block direct warehouse mutations and malformed routing',()=>{
 const x=fixture();
 const id=staffChange(x.state,{login:'second-tech',name:'Second technician',role:'technician'},admin);assert.equal(x.state.staff.find(u=>u.id===id).shop,1);
 assert.throws(()=>staffChange(x.state,{login:'bad-tech',name:'Bad',role:'technician',shop:0},admin),/Центральном/);
 for(const action of [{action:'create',type:'sale',shop:1},{action:'product',product:{name:'Bad',barcode:'BAD',kind:'service',sell:1,buy:0}}])assert.throws(()=>apply(x.state,action,tech),/мастерской/);
 for(const user of [origin,central,tech])assert.throws(()=>x.repair({action:'create',shop:user.shop,...intake},user));
 assert.throws(()=>x.request(2,origin),/своей/);assert.throws(()=>x.request(1,tech),/сотрудники/);
 const request=x.request();
 for(const mutate of [state=>state.staff.find(u=>u.id===tech.id).shop=0,state=>state.repairs[0].shop=0,state=>delete state.repairs[0].custody,state=>state.repairs[0].workshopShop=2,state=>state.repairs[0].custody='customer',state=>{state.repairs[0].quote=1;state.repairs[0].serviceProduct=x.service;}]){
  const invalid=structuredClone(x.state);mutate(invalid);assert.throws(()=>validateImport(invalid));
 }
 assert.equal(x.job(request).custody,'intake');assert.deepEqual(validateImport(x.state),x.state);
});

test('Legacy repairs retain their original shop, posted financial history and compatibility behavior without routing migration',()=>{
 const x=fixture(),id=x.repair({action:'create',shop:0,...intake});
 x.repair({action:'update',id,quote:150000,serviceProduct:x.service,parts:[{product:x.part,quantity:1}],externalCost:20000,laborCost:30000,approved:true});
 for(const status of ['diagnosing','in_progress','ready'])x.repair({action:'status',id,status});x.repair({action:'deliver',id,payment:'card'},origin);
 const legacy=structuredClone(x.job(id)),history=structuredClone(operatingState(x.state));x.request(1,central);repairView(x.state,tech);
 assert.deepEqual(x.job(id),legacy);assert.equal(x.job(id).shop,0);for(const key of ['intakeShop','workshopShop','custody'])assert.equal(Object.hasOwn(x.job(id),key),false);
 assert.deepEqual(operatingState(x.state),history);assert.equal(repairView(x.state,tech).repairs.some(job=>job.id===id),false);assert.deepEqual(validateImport(x.state),x.state);
});

test('Full SQLite backup and restore preserve new routing, technician accounts and unapproved proposals without schema changes',async()=>{
 const x=fixture(),id=x.request(1,central);x.estimate(id);
 const directory=mkdtempSync(join(tmpdir(),'central-workshop-safety-')),store=new Store(join(directory,'live.sqlite'));
 try {
  store.transaction(()=>store.save(store.read(),x.state));store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword('Workshop-fixture-password-934!'),admin.id);
  const copy=join(directory,'copy.sqlite');await makeBackup(store.db,copy);assert.equal(inspectDatabase(copy).counts.repairs,1);
  const before=store.read(),changed=structuredClone(before);changed.repairs[0].customerName='Changed';store.transaction(()=>store.save(before,changed));restoreDatabase(store.db,copy);
  assert.deepEqual(store.read(),x.state);assert.equal(store.read().repairs[0].approved,false);assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,2);
 }finally{store.close();rmSync(directory,{recursive:true,force:true});}
});
