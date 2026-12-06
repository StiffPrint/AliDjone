import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,rmSync,writeFileSync,existsSync,renameSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {Store} from '../server/store.mjs';
import {hashPassword} from '../server/auth.mjs';
import {createBackupManager} from '../server/backup-manager.mjs';
import {makeBackup,inspectDatabase} from '../server/database-safety.mjs';
import {createApp} from '../server/server.mjs';

const password='Backup-manager-fixture-934!',passwordHash=await hashPassword(password);
const automaticFiles=directory=>existsSync(directory)?readdirSync(directory).filter(name=>/^auto-.*\.sqlite$/.test(name)).sort():[];
async function until(predicate,message,timeout=2000){const end=Date.now()+timeout;while(!await predicate()){if(Date.now()>end)assert.fail(message);await delay(10);}}
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'alidjone-automatic-')),root=join(directory,'code'),database=join(directory,'warehouse.sqlite'),backups=join(directory,'backups');mkdirSync(root);
 const store=new Store(database),before=store.read(),state=structuredClone(before);
 state.staff.push({id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1});
 store.transaction(()=>{store.save(before,state);store.db.prepare('UPDATE staff SET password_hash=?').run(passwordHash);});
 const managers=[];
 return {directory,root,database,backups,store,
  manager(options={}){const manager=createBackupManager({database,directory:backups,root,enabled:true,changeDelayMs:25,retain:3,...options});managers.push(manager);return manager;},
  addCard(code){const before=store.read(),state=structuredClone(before);state.products.push({id:code,name:'Synthetic card '+code,barcode:code,kind:'other',sell:10000,buy:null});state.balances[code]=[0,0,0];store.transaction(()=>store.save(before,state));},
  async close(){for(const manager of managers)await manager.stop();store.close();rmSync(directory,{recursive:true,force:true});}};
}
function safeStatus(status,x){
 const json=JSON.stringify(status);
 for(const secret of [x.directory,x.database,x.backups,password,passwordHash])assert.equal(json.includes(secret),false,'Public backup status must not expose paths, passwords or protected hashes');
}

test('Disabled and in-memory development managers do not touch the backup directory or schedule copies',async()=>{
 const x=fixture();
 try {
  for(const options of [{enabled:false},{database:':memory:'}]){
   const manager=x.manager(options);assert.equal((await manager.start()).enabled,false);manager.markDirty();
   await assert.rejects(manager.run('manual'),/не включено/);assert.equal(existsSync(x.backups),false);
  }
 }finally{await x.close();}
});

test('Startup creates a verified full SQLite snapshot and dirty commits coalesce into one current copy',async()=>{
 const x=fixture();let calls=0;
 const manager=x.manager({backup:async(...args)=>{calls++;return makeBackup(...args);}});
 try {
  const start=await manager.start();assert.equal(calls,1);assert.equal(start.latest.reason,'startup');assert.equal(start.latest.verified,true);
  assert.equal(inspectDatabase(join(x.backups,start.latest.filename)).counts.staff,1);safeStatus(start,x);
  for(const code of ['one','two','three']){x.addCard(code);manager.markDirty();}
  await until(()=>calls===2&&!manager.status().running,'Committed changes were not copied');
  assert.equal(inspectDatabase(join(x.backups,manager.status().latest.filename)).counts.products,3);
  await delay(70);assert.equal(calls,2,'A burst of dirty commits should produce one copy');
 }finally{await x.close();}
});

test('Concurrent manual copies share a run, while a later dirty commit still receives its own snapshot',async()=>{
 const x=fixture();let calls=0,gate=null;
 const manager=x.manager({backup:async(...args)=>{calls++;if(gate)await gate;return makeBackup(...args);}});
 try {
  await manager.start();let release;gate=new Promise(resolve=>release=resolve);
  const first=manager.run('manual');await until(()=>calls===2,'Manual copy did not begin');
  const second=manager.run('manual'),third=manager.run('manual');
  x.addCard('during-copy');manager.markDirty();await delay(40);
  assert.equal(calls,2,'Concurrent requests must not create parallel snapshots');
  gate=null;release();await Promise.all([first,second,third]);
  await until(()=>calls===3&&!manager.status().running,'A dirty commit during an active copy was lost');
  assert.equal(inspectDatabase(join(x.backups,manager.status().latest.filename)).counts.products,1);
 }finally{await x.close();}
});

test('A successful manual copy consumes pending dirty work without a duplicate delayed copy',async()=>{
 const x=fixture();let calls=0;
 const manager=x.manager({changeDelayMs:80,backup:async(...args)=>{calls++;return makeBackup(...args);}});
 try {
  await manager.start();x.addCard('manual-captures-dirty');manager.markDirty();await manager.run('manual');
  assert.equal(calls,2);await delay(160);assert.equal(calls,2,'A stale dirty timer must not create a duplicate snapshot');
  assert.equal(inspectDatabase(join(x.backups,manager.status().latest.filename)).counts.products,1);
 }finally{await x.close();}
});

test('Retention removes only old automatic copies and preserves manual and before-restore snapshots',async()=>{
 const x=fixture(),manager=x.manager({retain:2});
 try {
  await manager.start();
  const manual=join(x.backups,'warehouse-manual-preserve.sqlite'),safety=join(x.backups,'before-restore-preserve.sqlite');
  await makeBackup(x.store.db,manual);await makeBackup(x.store.db,safety);
  const originalManual=readFileSync(manual),originalSafety=readFileSync(safety);
  for(let i=0;i<4;i++)await manager.run('manual');
  const files=automaticFiles(x.backups);assert.equal(files.length,2);assert(files.includes(manager.status().latest.filename));
  assert.deepEqual(readFileSync(manual),originalManual);assert.deepEqual(readFileSync(safety),originalSafety);
  for(const file of files)assert.equal(inspectDatabase(join(x.backups,file)).version,2);
 }finally{await x.close();}
});

test('Backup failure retains the old verified copy, reports a generic red status and recovers on retry',async()=>{
 const x=fixture();let fail=false,errors=0;
 const manager=x.manager({onError:()=>errors++,backup:async(...args)=>{if(fail)throw Error('Do not expose '+x.database+' '+password);return makeBackup(...args);}});
 try {
  await manager.start();const old=manager.status().latest,bytes=readFileSync(join(x.backups,old.filename));
  fail=true;await assert.rejects(manager.run('manual'),/проверенную резервную копию/);
  const red=manager.status();assert.equal(red.latest.filename,old.filename);assert.equal(red.latest.verified,true);assert(red.lastError);assert.equal(errors,1);safeStatus(red,x);
  assert.deepEqual(readFileSync(join(x.backups,old.filename)),bytes);assert.equal(automaticFiles(x.backups).length,1);
  fail=false;await manager.run('manual');assert.equal(manager.status().lastError,null);assert.notEqual(manager.status().latest.filename,old.filename);
 }finally{await x.close();}
});

test('An unavailable backup directory reports startup failure without crashing and permits a manual retry',async()=>{
 const x=fixture();writeFileSync(x.backups,'A file blocks this synthetic directory');const manager=x.manager();
 try {
  const stateBefore=structuredClone(x.store.read()),status=await manager.start();assert(status.lastError);assert.equal(status.latest,null);safeStatus(status,x);
  assert.deepEqual(x.store.read(),stateBefore);
  rmSync(x.backups);await manager.run('manual');assert.equal(manager.status().lastError,null);assert.equal(manager.status().latest.verified,true);
 }finally{await x.close();}
});

test('Restart discovers and verifies actual snapshots instead of trusting a stale green latest in metadata',async()=>{
 const x=fixture(),mirror=join(x.directory,'restart-mirror'),first=x.manager({mirrorDirectory:mirror});
 try {
  await first.start();const valid=first.status().latest.filename;await first.stop();
  const invalid='auto-2099-12-31T23-59-59-999Z-'+randomUUID()+'.sqlite';writeFileSync(join(x.backups,invalid),'Not a SQLite snapshot');
  rmSync(join(mirror,valid));
  writeFileSync(join(x.backups,'automatic-status.json'),JSON.stringify({latest:{filename:'auto-nonexistent.sqlite',verified:true},lastError:{at:'not-a-date',message:x.database+' '+password},mirror:{verified:true,path:x.database,password}}));
  const restarted=x.manager({canRun:()=>false,mirrorDirectory:mirror});const status=await restarted.start();
  assert.equal(status.latest.filename,valid);assert.equal(status.latest.verified,true);assert.equal(status.latest.reason,'existing');
  assert.equal(status.storage.mirror.verified,false,'A missing mirrored file must never inherit an old green flag');assert(status.lastError);
  assert.equal(inspectDatabase(join(x.backups,status.latest.filename)).version,2);safeStatus(status,x);
 }finally{await x.close();}
});

test('Optional mirrored copies are independently verified and mirror errors preserve local and earlier mirrored copies',async()=>{
 const x=fixture(),mirror=join(x.directory,'mirror'),manager=x.manager({mirrorDirectory:mirror});
 try {
  await manager.start();const first=manager.status().latest.filename,bytes=readFileSync(join(mirror,first));
  assert.equal(manager.status().storage.mirror.verified,true);assert.equal(inspectDatabase(join(mirror,first)).version,2);
  const blocked=join(x.directory,'mirror-held');renameSync(mirror,blocked);writeFileSync(mirror,'Mirror is unavailable');
  await manager.run('manual');const red=manager.status();assert.equal(red.latest.verified,true);assert.equal(red.storage.mirror.verified,false);assert(red.lastError);safeStatus(red,x);
  assert.deepEqual(readFileSync(join(blocked,first)),bytes);assert.equal(inspectDatabase(join(x.backups,red.latest.filename)).version,2);
  rmSync(mirror);await manager.run('manual');assert.equal(manager.status().storage.mirror.verified,true);assert.equal(manager.status().lastError,null);
 }finally{await x.close();}
});

test('A maintenance gate defers startup and stop cancels timers, rejects new runs and waits for an active snapshot',async()=>{
 const x=fixture();let allowed=false,calls=0,gate=null;
 const manager=x.manager({canRun:()=>allowed,backup:async(...args)=>{calls++;if(gate)await gate;return makeBackup(...args);}});
 try {
  const initial=await manager.start();assert.equal(initial.latest,null);assert.equal(calls,0);
  allowed=true;await until(()=>calls===1&&!manager.status().running,'A deferred startup never resumed');
  let release;gate=new Promise(resolve=>release=resolve);const running=manager.run('manual');await until(()=>calls===2,'Manual copy did not begin');
  let stopped=false;const stopping=manager.stop().then(()=>stopped=true);await delay(20);assert.equal(stopped,false,'Stop must wait for the active snapshot');
  gate=null;release();await running;await stopping;assert.equal(manager.status().running,false);
  manager.markDirty();await assert.rejects(manager.run('manual'),/остановлено/);await delay(70);assert.equal(calls,2,'Stopped timers must never start another snapshot');
 }finally{await x.close();}
});

async function httpFixture(options={}){
 const x=fixture(),before=x.store.read(),state=structuredClone(before);
 for(const [role,shop] of [['leader',null],['manager',0],['cashier',0]])state.staff.push({id:role,login:role,name:role,role,shop,active:1});
 x.store.transaction(()=>{x.store.save(before,state);x.store.db.prepare('UPDATE staff SET password_hash=?').run(passwordHash);});
 const origin='http://127.0.0.1:5180';
 const app=await createApp({database:x.database,backupDirectory:x.backups,origin,recoveryConfig:null,autoBackup:{changeDelayMs:25,retain:3},...options});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 const call=(actor,path,body,extra={})=>fetch(base+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:actor?.cookie||'','X-CSRF-Token':actor?.csrf||'','Idempotency-Key':randomUUID(),...extra},body:body===undefined?undefined:JSON.stringify(body)});
 const login=async login=>{const response=await call(null,'/api/login',{login,password});assert.equal(response.status,200);const data=await response.json();return {cookie:response.headers.get('set-cookie').split(';')[0],csrf:data.csrf};};
 return {...x,app,base,call,login,async close(){await app.backups.stop();await new Promise(resolve=>app.server.close(resolve));app.store.close();await x.close();}};
}

test('Backup HTTP status and manual run require an administrator and CSRF, hide private storage, and dirty only committed actions',async()=>{
 const x=await httpFixture();
 try {
  assert.equal((await x.call(null,'/api/backups/status')).status,401);assert.equal((await x.call(null,'/api/backups/run',{})).status,401);
  for(const role of ['leader','manager','cashier']){const actor=await x.login(role);assert.equal((await x.call(actor,'/api/backups/status')).status,403);assert.equal((await x.call(actor,'/api/backups/run',{})).status,403);}
  const admin=await x.login('admin'),status=await x.call(admin,'/api/backups/status');assert.equal(status.status,200);const initial=await status.json();assert.equal(initial.enabled,true);assert.equal(initial.latest.verified,true);safeStatus(initial,x);
  assert.equal((await x.call(admin,'/api/backups/run',{}, {'X-CSRF-Token':''})).status,403);
  assert.equal((await x.call(admin,'/api/backups/run',{}, {Origin:'https://invalid.example'})).status,403);
  const manual=await x.call(admin,'/api/backups/run',{});assert.equal(manual.status,200);const manualStatus=await manual.json();assert.equal(manualStatus.latest.reason,'manual');safeStatus(manualStatus,x);
  const action={action:'product',product:{name:'Committed synthetic card',barcode:'HTTP-DIRTY',kind:'other',sell:100,buy:null}},key=randomUUID();
  assert.equal((await x.call(admin,'/api/action',action,{'Idempotency-Key':key})).status,200);
  await until(()=>x.app.backups.status().latest.reason==='changes'&&!x.app.backups.status().running,'HTTP commit did not schedule an automatic copy');
  const afterCommit=x.app.backups.status().latest.filename;assert.equal(inspectDatabase(join(x.backups,afterCommit)).counts.products,1);
  assert.equal((await x.call(admin,'/api/action',action,{'Idempotency-Key':key})).status,200);await delay(80);
  assert.equal(x.app.backups.status().latest.filename,afterCommit,'Idempotent replay must not mark the database dirty again');
  assert.equal((await x.call(admin,'/api/action',{action:'product',product:{name:'Invalid',barcode:'BAD',kind:'other',sell:-1,buy:null}})).status,400);await delay(80);
  assert.equal(x.app.backups.status().latest.filename,afterCommit,'Rejected actions must not create a change snapshot');
 }finally{await x.close();}
});

test('Deployment guard exposes writeBlocked health, blocks all APIs and direct Store writes, and safely unblocks after removal',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'alidjone-deployment-gate-')),guard=join(directory,'deployment.guard');
 const x=await httpFixture({deploymentGuardFile:guard});
 try {
  const admin=await x.login('admin'),before=structuredClone(x.app.store.read());writeFileSync(guard,'deployment in progress');
  const health=await fetch(x.base+'/healthz');assert.equal(health.status,200);assert.equal((await health.json()).writeBlocked,true);
  for(const path of ['/api/session','/api/state','/api/finance','/api/backups/status','/api/backup'])assert.equal((await x.call(admin,path)).status,503);
  for(const [path,body] of [['/api/login',{login:'admin',password}],['/api/backups/run',{}],['/api/action',{action:'create',type:'sale',shop:0}]])assert.equal((await x.call(admin,path,body)).status,503);
  assert.throws(()=>x.app.store.beforeWrite(),error=>error.status===503);
  assert.throws(()=>x.app.store.transaction(()=>assert.fail('The write gate was bypassed')),error=>error.status===503);
  assert.deepEqual(x.app.store.read(),before);
  rmSync(guard);assert.equal((await (await fetch(x.base+'/healthz')).json()).writeBlocked,false);
  assert.equal((await x.call(admin,'/api/state')).status,200);assert.doesNotThrow(()=>x.app.store.transaction(()=>{}));
  assert.equal((await x.call(admin,'/api/action',{action:'product',product:{name:'After gate',barcode:'AFTER-GATE',kind:'other',sell:100,buy:null}})).status,200);
 }finally{await x.close();rmSync(directory,{recursive:true,force:true});}
});
