import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,mkdirSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../server/store.mjs';
import {hashPassword} from '../server/auth.mjs';
import {makeBackup,inspectDatabase,restoreDatabase} from '../server/database-safety.mjs';
import {createApp} from '../server/server.mjs';
import {randomUUID} from 'node:crypto';

async function httpSafetyFixture(options={}) {
 const directory=mkdtempSync(join(tmpdir(),'alidjone-restore-failure-'));
 const database=join(directory,'live.sqlite'),backupDirectory=join(directory,'backups');
 const password='Restore-failure-fixture-934!',origin='http://127.0.0.1:5180';
 const app=await createApp({database,backupDirectory,origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null,...options});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+app.server.address().port;
 const post=(path,body,actor={})=>fetch(base+path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:actor.cookie||'','X-CSRF-Token':actor.csrf||'','Idempotency-Key':randomUUID()},body:JSON.stringify(body)});
 const login=async()=>{const response=await post('/api/login',{login:'admin',password});assert.equal(response.status,200);const {csrf}=await response.json();return {cookie:response.headers.get('set-cookie').split(';')[0],csrf};};
 const admin=await login();
 const download=await fetch(base+'/api/backup',{headers:{Cookie:admin.cookie}});assert.equal(download.status,200);
 const file=Buffer.from(await download.arrayBuffer()).toString('base64');
 const preview=async()=>{const response=await post('/api/backup/preview',{file},admin);assert.equal(response.status,200);return (await response.json()).id;};
 return {app,base,directory,database,backupDirectory,password,admin,post,login,preview,restore:(id,actor=admin)=>post('/api/backup/restore',{id,confirm:'ВОССТАНОВИТЬ',password},actor),
  close:async()=>{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});}};
}

test('Full SQLite backup restores all entities, preserves recovery receipts and revokes sessions',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'alidjone-safety-'));const store=new Store(join(dir,'live.sqlite'));
 try {
  const before=store.read(),state=structuredClone(before);
  state.staff.push({id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1});
  state.products.push({id:'p',barcode:'123',name:'Phone',kind:'phone',buy:null,sell:10000});state.balances.p=[0,0,0];
  store.save(before,state);
  store.db.prepare('UPDATE staff SET password_hash=?').run(await hashPassword('Test-backup-Password-999!'));
  store.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run('session','owner','csrf',9999999999999);
  const file=join(dir,'copy.sqlite');await makeBackup(store.db,file);
  assert.equal(inspectDatabase(file).counts.products,1);
  const updated=structuredClone(state);updated.products[0].name='Changed';store.save(state,updated);
  store.db.prepare('INSERT INTO operations VALUES(?,?,?,?,?)').run('owner','admin-recovery:test','hash','{}',1);
  restoreDatabase(store.db,file);
  assert.deepEqual(store.read(),state);
  assert.equal(store.db.prepare('SELECT count(*) n FROM sessions').get().n,0);
  assert.equal(store.db.prepare('SELECT count(*) n FROM operations').get().n,1);
  const newer=new DatabaseSync(join(dir,'newer.sqlite'));newer.exec('PRAGMA user_version=999');newer.close();
  assert.throws(()=>restoreDatabase(store.db,join(dir,'newer.sqlite')),/версия/);
  assert.deepEqual(store.read(),state);
  assert.throws(()=>new Store(join(dir,'newer.sqlite')),/версия/);
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('Admin backup preview and restore require role, CSRF, password and explicit confirmation',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'alidjone-http-safety-'));
 const app=await createApp({database:join(dir,'live.sqlite'),origin:'http://127.0.0.1:5180',adminLogin:'admin',adminPassword:'Test-backup-Password-999!',backupDirectory:join(dir,'backups'),recoveryConfig:null});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+app.server.address().port;
 const post=(path,body,cookie='',csrf='')=>fetch(base+path,{method:'POST',headers:{Origin:app.origin,'Content-Type':'application/json',Cookie:cookie,'X-CSRF-Token':csrf},body:JSON.stringify(body)});
 try{
  assert.equal((await fetch(base+'/api/backup')).status,401);
  const login=await post('/api/login',{login:'admin',password:'Test-backup-Password-999!'});const cookie=login.headers.get('set-cookie').split(';')[0],{csrf}=await login.json();
  const before=app.store.read(),staff=structuredClone(before);
  staff.staff.push({id:'seller',login:'seller',name:'Seller',role:'manager',active:1,shop:0});
  app.store.save(before,staff);app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword('Test-backup-Password-999!'),'seller');
  const managerLogin=await post('/api/login',{login:'seller',password:'Test-backup-Password-999!'});
  const managerCookie=managerLogin.headers.get('set-cookie').split(';')[0],{csrf:managerCsrf}=await managerLogin.json();
  assert.equal((await fetch(base+'/api/backup',{headers:{Cookie:managerCookie}})).status,403);
  assert.equal((await post('/api/backup/preview',{file:'forbidden'},managerCookie,managerCsrf)).status,403);
  assert.equal((await post('/api/backup/restore',{id:'forbidden',confirm:'ВОССТАНОВИТЬ',password:'Test-backup-Password-999!'},managerCookie,managerCsrf)).status,403);
  const download=await fetch(base+'/api/backup',{headers:{Cookie:cookie}});assert.equal(download.status,200);
  const file=Buffer.from(await download.arrayBuffer()).toString('base64');
  assert.equal((await post('/api/backup/preview',{file},cookie)).status,403);
  const preview=await post('/api/backup/preview',{file},cookie,csrf);assert.equal(preview.status,200);const {id}=await preview.json();
  assert.equal((await post('/api/backup/restore',{id,confirm:'ВОССТАНОВИТЬ',password:'wrong'},cookie,csrf)).status,403);
  assert.equal((await post('/api/backup/restore',{id,confirm:'ВОССТАНОВИТЬ',password:'Test-backup-Password-999!'},cookie,csrf)).status,200);
  assert.equal((await fetch(base+'/api/backup',{headers:{Cookie:cookie}})).status,401);
 }finally{await new Promise(r=>app.server.close(r));app.store.close();rmSync(dir,{recursive:true,force:true});}
});

test('Malformed rows, unknown schemas and replacing existing backups fail without changing data',async()=>{
 const {copyFileSync,readFileSync}=await import('node:fs');
 const dir=mkdtempSync(join(tmpdir(),'alidjone-invalid-safety-'));
 const store=new Store(join(dir,'live.sqlite'));
 try {
  const before=store.read(),state=structuredClone(before);
  state.staff.push({id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1});
  state.products.push({id:'p',barcode:'123',name:'Phone',kind:'phone',buy:null,sell:10000});state.balances.p=[0,0,0];
  store.save(before,state);store.db.prepare('UPDATE staff SET password_hash=?').run(await hashPassword('Test-backup-Password-999!'));
  const file=join(dir,'copy.sqlite');await makeBackup(store.db,file);
  const bytes=readFileSync(file);
  await assert.rejects(makeBackup(store.db,file),error=>error.code==='EEXIST');
  assert.deepEqual(readFileSync(file),bytes);
  store.db.exec("CREATE TRIGGER reject_restore BEFORE INSERT ON products BEGIN SELECT RAISE(ABORT,'restore failed'); END");
  assert.throws(()=>restoreDatabase(store.db,file),/restore failed/);
  assert.deepEqual(store.read(),state);
  store.db.exec('DROP TRIGGER reject_restore');
  const invalid=join(dir,'invalid.sqlite');copyFileSync(file,invalid);
  const bad=new DatabaseSync(invalid);bad.prepare('UPDATE products SET payload=?').run(JSON.stringify({...state.products[0],id:'different-id'}));bad.close();
  assert.throws(()=>restoreDatabase(store.db,invalid),/ID строки/);
  assert.deepEqual(store.read(),state);
  const custom=join(dir,'custom.sqlite');copyFileSync(file,custom);
  const customDb=new DatabaseSync(custom);customDb.exec('CREATE VIEW secret_projection AS SELECT * FROM staff');customDb.close();
  assert.throws(()=>inspectDatabase(custom),/неизвестные объекты/);
  const unknown=join(dir,'unknown.sqlite');const unknownDb=new DatabaseSync(unknown);unknownDb.exec('CREATE TABLE unrelated(secret TEXT)');unknownDb.close();
  assert.throws(()=>new Store(unknown),/без версии/);
  const verify=new DatabaseSync(unknown);assert.equal(verify.prepare('PRAGMA user_version').get().user_version,0);verify.close();
 }finally{store.close();rmSync(dir,{recursive:true,force:true});}
});

test('A POST whose body began before restore cannot commit after restored data becomes active',async()=>{
 const {request}=await import('node:http');
 const dir=mkdtempSync(join(tmpdir(),'alidjone-restore-race-'));
 const app=await createApp({database:join(dir,'live.sqlite'),origin:'http://127.0.0.1:5180',adminLogin:'admin',adminPassword:'Test-backup-Password-999!',backupDirectory:join(dir,'backups'),recoveryConfig:null});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+app.server.address().port;
 const post=(path,body,cookie='',csrf='')=>fetch(base+path,{method:'POST',headers:{Origin:app.origin,'Content-Type':'application/json',Cookie:cookie,'X-CSRF-Token':csrf},body:JSON.stringify(body)});
 try {
  const login=await post('/api/login',{login:'admin',password:'Test-backup-Password-999!'});
  const cookie=login.headers.get('set-cookie').split(';')[0],{csrf}=await login.json();
  const download=await fetch(base+'/api/backup',{headers:{Cookie:cookie}});
  const file=Buffer.from(await download.arrayBuffer()).toString('base64');
  const preview=await post('/api/backup/preview',{file},cookie,csrf);const {id}=await preview.json();
  const body=JSON.stringify({action:'product',product:{name:'Should never arrive',kind:'other',barcode:'late',buy:null,sell:100}});
  const entered=new Promise(resolve=>app.server.once('request',resolve));
  let finishRequest;
  const response=new Promise((resolve,reject)=>{
   const pending=request(base+'/api/action',{method:'POST',headers:{Origin:app.origin,'Content-Type':'application/json',Cookie:cookie,'X-CSRF-Token':csrf,'Idempotency-Key':'late-request-before-restore','Content-Length':Buffer.byteLength(body)}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode));});
   pending.on('error',reject);pending.write(body.slice(0,10));finishRequest=()=>pending.end(body.slice(10));
  });
  await entered;
  const restored=await post('/api/backup/restore',{id,confirm:'ВОССТАНОВИТЬ',password:'Test-backup-Password-999!'},cookie,csrf);
  assert.equal(restored.status,200);
  finishRequest();
  assert.equal(await response,503);
  assert.equal(app.store.read().products.length,0);
 }finally{await new Promise(r=>app.server.close(r));app.store.close();rmSync(dir,{recursive:true,force:true});}
});

test('The write reservation keeps safety backup current and prevents another process from racing restore',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'alidjone-reservation-'));
 const path=join(dir,'live.sqlite'),store=new Store(path);
 let reader,other;
 try {
  const before=store.read(),state=structuredClone(before);
  state.staff.push({id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1});
  state.products.push({id:'p',barcode:'123',name:'Before change',kind:'phone',buy:null,sell:10000});state.balances.p=[0,0,0];
  store.save(before,state);store.db.prepare('UPDATE staff SET password_hash=?').run(await hashPassword('Test-backup-Password-999!'));
  const old=join(dir,'old.sqlite');await makeBackup(store.db,old);
  const current=structuredClone(state);current.products[0].name='Latest data to preserve';store.save(state,current);
  other=new DatabaseSync(path);other.exec('PRAGMA busy_timeout=1');
  store.db.exec('BEGIN IMMEDIATE');reader=new DatabaseSync(path,{readOnly:true});
  const safety=join(dir,'before-restore.sqlite');const snapshot=makeBackup(reader,safety);
  assert.throws(()=>other.prepare('UPDATE products SET barcode=?').run('racing-change'),/locked/);
  await snapshot;
  restoreDatabase(store.db,old,{lockHeld:true});
  assert.deepEqual(store.read(),state);
  const check=new Store(safety);assert.equal(check.read().products[0].name,'Latest data to preserve');check.close();
 }finally{reader?.close();other?.close();store.close();rmSync(dir,{recursive:true,force:true});}
});

test('A failed safety backup leaves live data and sessions unchanged, releases its write lock and allows a verified retry',async()=>{
 const x=await httpSafetyFixture();
 try {
  const id=await x.preview();
  assert.equal((await x.post('/api/action',{action:'product',product:{name:'Latest stock card',barcode:'LATEST',kind:'other',sell:10000,buy:null}},x.admin)).status,200);
  const latest=structuredClone(x.app.store.read());
  rmSync(x.backupDirectory,{recursive:true,force:true});writeFileSync(x.backupDirectory,'A file blocks the safety-backup directory');
  const failed=await x.restore(id);assert.equal(failed.ok,false);assert.equal(typeof (await failed.json()).error,'string');
  assert.deepEqual(x.app.store.read(),latest,'Restore must not begin when the safety backup cannot be created');
  assert.equal((await fetch(x.base+'/api/state',{headers:{Cookie:x.admin.cookie}})).status,200,'A failed restore must preserve the current session');
  const other=new DatabaseSync(x.database);try{other.exec('PRAGMA busy_timeout=1; BEGIN IMMEDIATE; ROLLBACK');}finally{other.close();}
  rmSync(x.backupDirectory);mkdirSync(x.backupDirectory);
  assert.equal((await x.restore(id)).status,200,'The same unconsumed preview must remain retryable after a backup failure');
  assert.equal(x.app.store.read().products.length,0);
  const safety=readdirSync(x.backupDirectory).filter(file=>file.startsWith('before-restore-'));
  assert.equal(safety.length,1);assert.equal(inspectDatabase(join(x.backupDirectory,safety[0])).counts.products,1,'The safety backup must contain the latest data being replaced');
  assert.equal((await fetch(x.base+'/api/state',{headers:{Cookie:x.admin.cookie}})).status,401,'Only the successful restore revokes sessions');
 }finally{await x.close();}
});

test('Concurrent and later repeated restore requests apply one snapshot once and create only one safety backup',async()=>{
 const x=await httpSafetyFixture();
 try {
  const original=structuredClone(x.app.store.read()),id=await x.preview();
  assert.equal((await x.post('/api/action',{action:'product',product:{name:'To replace',barcode:'REPLACE',kind:'other',sell:100,buy:null}},x.admin)).status,200);
  const responses=await Promise.all([x.restore(id),x.restore(id)]),statuses=responses.map(response=>response.status);
  assert.equal(statuses.filter(status=>status===200).length,1);
  assert(statuses.filter(status=>status!==200).every(status=>[401,503].includes(status)),'A racing request must observe maintenance, an old database epoch or a revoked session');
  assert.deepEqual(x.app.store.read(),original);
  assert.equal(readdirSync(x.backupDirectory).filter(file=>file.startsWith('before-restore-')).length,1);
  assert.equal((await x.restore(id)).status,401,'Replaying with the old session must not restore again');
  const freshAdmin=await x.login();assert.equal((await x.restore(id,freshAdmin)).status,400,'A used preview must remain unusable after signing in again');
  assert.deepEqual(x.app.store.read(),original);assert.equal(readdirSync(x.backupDirectory).filter(file=>file.startsWith('before-restore-')).length,1);
 }finally{await x.close();}
});

test('Temporary preview cleanup failures cannot turn a committed restore into an error or leave old previews reusable',async()=>{
 const directories=[],messages=[],originalError=console.error;
 const x=await httpSafetyFixture({removePreviewDirectory:directory=>{directories.push(directory);throw Error('Synthetic preview cleanup failure');}});
 try {
  const original=structuredClone(x.app.store.read()),id=await x.preview(),second=await x.preview();
  assert.equal((await x.post('/api/action',{action:'product',product:{name:'Replace before cleanup',barcode:'CLEANUP',kind:'other',sell:100,buy:null}},x.admin)).status,200);
  console.error=(...args)=>messages.push(args);
  const response=await x.restore(id);console.error=originalError;
  assert.equal(response.status,200);assert.equal((await response.json()).ok,true);assert.match(response.headers.get('set-cookie'),/Max-Age=0/);
  assert.deepEqual(x.app.store.read(),original);assert.equal(directories.length,2,'Cleanup should be attempted for every discarded preview');
  assert.deepEqual(messages,[['Backup preview cleanup failed'],['Backup preview cleanup failed']],'Cleanup logs must be generic and contain no uploaded paths or data');
  const freshAdmin=await x.login();
  for(const old of [id,second])assert.equal((await x.restore(old,freshAdmin)).status,400,'All old previews must be consumed immediately after the commit');
  assert.equal((await fetch(x.base+'/api/state',{headers:{Cookie:freshAdmin.cookie}})).status,200,'Maintenance must always end after a committed restore');
 }finally{console.error=originalError;await x.close();for(const directory of directories)rmSync(directory,{recursive:true,force:true});}
});
