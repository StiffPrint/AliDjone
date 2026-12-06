import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,readFileSync,copyFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createApp} from '../server/server.mjs';
import {Store} from '../server/store.mjs';
import {hashPassword} from '../server/auth.mjs';
import {makeBackup,inspectDatabase,restoreDatabase} from '../server/database-safety.mjs';

test('Repairs HTTP lifecycle persists costs, scopes jobs, charges once and survives full backup/restore',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'repair-http-')),origin='http://127.0.0.1:5180';const app=await createApp({database:join(dir,'live.sqlite'),origin,adminLogin:'admin',adminPassword:'Repair-Password-999!',recoveryConfig:null});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+app.server.address().port;
 const call=async(actor,path,body,key=randomUUID())=>{const r=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:origin,Cookie:actor.cookie||'','Content-Type':'application/json','X-CSRF-Token':actor.csrf||'','Idempotency-Key':key},body:body?JSON.stringify(body):undefined});return{status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')};};
 const login=async(name)=>{const r=await call({},'/api/login',{login:name,password:'Repair-Password-999!'});assert.equal(r.status,200);return{cookie:r.cookie.split(';')[0],csrf:r.data.csrf};};
 const action=async(actor,path,body,key)=>{const r=await call(actor,path,body,key);assert.equal(r.status,200,JSON.stringify(r.data));return r.data.result;};
 try{
  const admin=await login('admin');const service=await action(admin,'/api/action',{action:'product',product:{name:'Ремонт',barcode:'R',kind:'service',sell:9000,buy:0}});
  for(const [name,shop] of [['cashier',0],['foreign',1]])await action(admin,'/api/users',{login:name,name,role:'cashier',shop,active:1,password:'Repair-Password-999!'});
  const cashier=await login('cashier'),foreign=await login('foreign');
  assert.equal((await call({},'/api/repairs')).status,401);
  const id=await action(cashier,'/api/repairs',{action:'create',shop:0,customerName:'Клиент',device:'iPhone',contact:'Тестовый контакт',serial:'CLIENT-1',issue:'Камера'});
  assert.equal((await call(foreign,'/api/repairs?shop=0')).status,403);assert.equal((await call(foreign,'/api/repairs')).data.repairs.length,0);
  assert.equal((await call(cashier,'/api/repairs',{action:'update',id,quote:1})).status,403);
  await action(admin,'/api/repairs',{action:'update',id,quote:9000,serviceProduct:service,externalCost:2000,laborCost:1000,approved:true});
  for(const status of ['diagnosing','in_progress','ready'])await action(admin,'/api/repairs',{action:'status',id,status});
  const key=randomUUID();await action(cashier,'/api/repairs',{action:'deliver',id,payment:'cash'},key);await action(cashier,'/api/repairs',{action:'deliver',id,payment:'cash'},key);
  const report=await call(admin,'/api/repairs');assert.equal(report.data.repairs[0].grossProfit,6000);assert.equal(app.store.read().documents.filter(d=>d.repair===id).length,1);
  const hidden=await call(cashier,'/api/repairs');for(const field of ['externalCost','laborCost','stockCost','totalCost','grossProfit','deliveryGrossProfit'])assert.ok(!(field in hidden.data.repairs[0]));
  const state=(await call(cashier,'/api/state')).data;assert.ok(!('repairs' in state));assert.ok(state.documents.every(d=>d.lines.every(l=>!('repairExtraCost' in l))));
  const backup=join(dir,'complete.sqlite');await makeBackup(app.store.db,backup);assert.equal(inspectDatabase(backup).counts.repairs,1);
  const saved=app.store.read();app.store.db.exec('DELETE FROM repairs');restoreDatabase(app.store.db,backup);assert.deepEqual(app.store.read(),saved);
  assert.equal((await call(admin,'/api/repairs')).status,401);
 }finally{await new Promise(r=>app.server.close(r));app.store.close();rmSync(dir,{recursive:true,force:true});}
});

test('Version one databases migrate without losing data and version one backups restore without modifying source',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'repair-migration-'));
 let store=new Store(join(dir,'live.sqlite'));
 try {
  const before=store.read(),state=structuredClone(before);state.staff.push({id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1});store.save(before,state);store.db.prepare('UPDATE staff SET password_hash=?').run(await hashPassword('Repair-Password-999!'));
  const v1=join(dir,'v1.sqlite');await makeBackup(store.db,v1);const old=new DatabaseSync(v1);old.exec('DROP TABLE repairs; PRAGMA user_version=1');old.close();
  assert.equal(inspectDatabase(v1).version,1);const bytes=readFileSync(v1);restoreDatabase(store.db,v1);assert.deepEqual(store.read(),state);assert.equal(store.db.prepare('PRAGMA user_version').get().user_version,2);assert.deepEqual(readFileSync(v1),bytes);
  const migrated=new Store(v1);assert.deepEqual(migrated.read(),state);assert.equal(migrated.db.prepare('PRAGMA user_version').get().user_version,2);migrated.close();
  const bad=join(dir,'bad-v1.sqlite');copyFileSync(v1,bad);const badDb=new DatabaseSync(bad);badDb.exec('DROP TABLE repairs; PRAGMA user_version=1; ALTER TABLE products ADD COLUMN surprise TEXT');badDb.close();
  assert.throws(()=>new Store(bad),/структура/);const verify=new DatabaseSync(bad);assert.equal(verify.prepare('PRAGMA user_version').get().user_version,1);assert.equal(verify.prepare("SELECT count(*) n FROM sqlite_master WHERE name='repairs'").get().n,0);verify.close();
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});
