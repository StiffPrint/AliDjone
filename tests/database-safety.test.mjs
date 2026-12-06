import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../server/store.mjs';
import {hashPassword} from '../server/auth.mjs';
import {makeBackup,inspectDatabase,restoreDatabase} from '../server/database-safety.mjs';
import {createApp} from '../server/server.mjs';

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
