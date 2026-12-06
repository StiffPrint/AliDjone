import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {randomUUID} from 'node:crypto';
import {receiveBackupUpload,MAX_BACKUP_BYTES} from '../server/backup-upload.mjs';
import {createApp} from '../server/server.mjs';
import {inspectDatabase} from '../server/database-safety.mjs';

test('Raw backup upload rejects unsupported content and oversize lengths before staging any file',async()=>{
 for(const headers of [{'content-type':'application/json'},{'content-type':'application/vnd.sqlite3','content-length':String(MAX_BACKUP_BYTES+1)}]) {
  const request=Readable.from([]);request.headers=headers;
  await assert.rejects(receiveBackupUpload(request),/SQLite|128 МБ/);
 }
 const request=Readable.from([Buffer.alloc(64)]);request.headers={'content-type':'application/vnd.sqlite3'};
 await assert.rejects(receiveBackupUpload(request,{maxBytes:32}),/128 МБ/);
});

test('A verified backup larger than legacy 16 MB streams into preview, restores through API and preserves a safety copy',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'alidjone-large-restore-')),origin='http://127.0.0.1:5180',password='Large-backup-test-999!';
 const app=await createApp({database:join(dir,'live.sqlite'),backupDirectory:join(dir,'backups'),origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+app.server.address().port;
 const call=(path,body,cookie='',csrf='')=>fetch(base+path,{method:'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json','X-CSRF-Token':csrf,'Idempotency-Key':randomUUID()},body:JSON.stringify(body)});
 try{
  const login=await call('/api/login',{login:'admin',password}),cookie=login.headers.get('set-cookie').split(';')[0],{csrf}=await login.json(),owner=app.store.read().staff[0];
  // Valid opaque idempotency results make a real large SQLite file without fake
  // stock, spare parts, customers, or malformed warehouse entities.
  app.store.db.prepare('INSERT INTO operations VALUES(?,?,?,?,?)').run(owner.id,'large-backup-test-record','hash',JSON.stringify({result:'x'.repeat(17*1024*1024)}),1);
  const download=await fetch(base+'/api/backup',{headers:{Cookie:cookie}});assert.equal(download.status,200);const file=Buffer.from(await download.arrayBuffer());assert(file.length>16*1024*1024);
  const upload=(actor=cookie,token=csrf,bytes=file)=>fetch(base+'/api/backup/upload',{method:'POST',headers:{Origin:origin,Cookie:actor,'X-CSRF-Token':token,'Content-Type':'application/vnd.sqlite3'},body:bytes});
  assert.equal((await upload('',csrf,Buffer.from('bad'))).status,401);assert.equal((await upload(cookie,'',Buffer.from('bad'))).status,403);
  assert.equal((await upload(cookie,csrf,Buffer.from('not a SQLite backup file'))).status,400);
  const preview=await upload();assert.equal(preview.status,200);const summary=await preview.json();assert.equal(summary.counts.products,0);
  assert.equal((await call('/api/action',{action:'product',product:{name:'Newer item must survive in safety copy',barcode:'AFTER-LARGE-COPY',kind:'other',sell:100,buy:0}},cookie,csrf)).status,200);
  const restored=await call('/api/backup/restore',{id:summary.id,confirm:'ВОССТАНОВИТЬ',password},cookie,csrf);assert.equal(restored.status,200);
  assert.equal(app.store.read().products.length,0);assert.equal((await fetch(base+'/api/state',{headers:{Cookie:cookie}})).status,401);
  const safety=readdirSync(join(dir,'backups')).find(name=>name.startsWith('before-restore-'));assert(safety);assert.equal(inspectDatabase(join(dir,'backups',safety)).counts.products,1);
 }finally{await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(dir,{recursive:true,force:true});}
});
