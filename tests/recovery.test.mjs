import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.mjs';
import { digest, token, hashPassword, verifyPassword } from '../server/auth.mjs';
import { recoverAdmin } from '../server/recovery.mjs';
import { createApp } from '../server/server.mjs';

test('Recovery is scoped, expiring, atomic, single use and durable across reopening SQLite', async () => {
 const dir=mkdtempSync(join(tmpdir(),'recovery-')),path=join(dir,'test.sqlite');
 let store=new Store(path);
 try {
  const before=store.read(),state=structuredClone(before);
  state.staff.push({id:'owner',login:'admin',name:'Owner',role:'admin',active:1,shop:null}, {id:'manager',login:'seller',name:'Seller',role:'manager',active:1,shop:1});
  store.save(before,state);
  const old=await hashPassword('Previous-password-934!');
  store.db.prepare('UPDATE staff SET password_hash=?').run(old);
  store.db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run('session','owner','csrf',9999999999999);
  const secret=token(),config={login:'admin',tokenHash:digest(secret),expires:Date.now()+60000};
  const request={token:secret,password:'Replacement-password-983!'};
  await assert.rejects(recoverAdmin(store,config,{...request,token:token()}),/недействительна/);
  await assert.rejects(recoverAdmin(store,{...config,expires:0},request));
  await assert.rejects(recoverAdmin(store,{...config,login:'seller'},request));
  await assert.rejects(recoverAdmin(store,config,{...request,password:'short'}),/12/);
  assert.equal(store.db.prepare('SELECT password_hash FROM staff WHERE id=?').get('owner').password_hash,old);
  const racing=await Promise.allSettled([recoverAdmin(store,config,request),recoverAdmin(store,config,request)]);
  assert.equal(racing.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(store.db.prepare('SELECT count(*) n FROM sessions').get().n,0);
  assert.equal(store.db.prepare('SELECT password_hash FROM staff WHERE id=?').get('manager').password_hash,old);
  assert.deepEqual(store.read(),state);
  assert(await verifyPassword(request.password,store.db.prepare('SELECT password_hash FROM staff WHERE id=?').get('owner').password_hash));
  store.close();store=new Store(path);
  await assert.rejects(recoverAdmin(store,config,request),/использована/);
 } finally {store.close();rmSync(dir,{recursive:true,force:true});}
});

test('Recovery HTTP requires owner secret and same origin; login works and normal APIs remain protected',async()=>{
 const secret=token(),config={login:'admin',tokenHash:digest(secret),expires:Date.now()+60000};
 const app=await createApp({database:':memory:',origin:'http://127.0.0.1:5180',adminLogin:'admin',adminPassword:'Old-password-999!',recoveryConfig:config});
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
 const base='http://127.0.0.1:'+app.server.address().port;
 const post=(path,data,origin=app.origin)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',Origin:origin},body:JSON.stringify(data)});
 try {
  assert.equal((await fetch(base+'/api/state')).status,401);
  assert.equal((await post('/api/admin-recovery',{token:secret,password:'New-password-999!'},'https://evil.example')).status,403);
  assert.equal((await post('/api/admin-recovery',{token:token(),password:'New-password-999!'})).status,403);
  const page=await fetch(base+'/recover-account');assert.equal(page.status,200);assert(!(await page.text()).includes(secret));
  assert.equal((await fetch(base+'/server/admin-recovery.json')).status,404);
  const result=await post('/api/admin-recovery',{token:secret,password:'New-password-999!'});assert.equal(result.status,200);
  assert.equal((await post('/api/login',{login:'admin',password:'Old-password-999!'})).status,401);
  assert.equal((await post('/api/login',{login:'admin',password:'New-password-999!'})).status,200);
  assert.equal((await post('/api/admin-recovery',{token:secret,password:'Another-password-999!'})).status,403);
  assert.equal((await fetch(base+'/api/state')).status,401);
 } finally {await new Promise(resolve=>app.server.close(resolve));app.store.close();}
});

test('Owner link discovers original administrator without guessing login and reports prior consumption',async()=>{
 const store=new Store(':memory:');
 const {recoveryStatus}=await import('../server/recovery.mjs');
 try {
  const before=store.read(),state=structuredClone(before);
  state.staff.push({id:'m',login:'seller',role:'manager',active:1,shop:0,name:'Seller'}, {id:'a',login:'original-owner@example.com',role:'admin',active:1,shop:null,name:'Owner'}, {id:'b',login:'admin',role:'admin',active:1,shop:null,name:'Other admin'});
  store.save(before,state);
  const secret=token(),config={target:'initial-admin',tokenHash:digest(secret),expires:Date.now()+60000};
  assert.throws(()=>recoveryStatus(store,config,token()),/недействительна/);
  assert.deepEqual(recoveryStatus(store,config,secret),{login:'original-owner@example.com',used:false});
  assert.deepEqual(await recoverAdmin(store,config,{token:secret,password:'Replacement-password-983!'}),{ok:true,login:'original-owner@example.com'});
  assert.deepEqual(recoveryStatus(store,config,secret),{login:'original-owner@example.com',used:true});
  await assert.rejects(recoverAdmin(store,config,{token:secret,password:'Replacement-password-984!'}));
  assert.equal(store.db.prepare('SELECT password_hash FROM staff WHERE id=?').get('b').password_hash,null);
 } finally {store.close();}
});

test('Consumed recovery secret cannot be reused when a restored snapshot has another administrator ID',async()=>{
 const store=new Store(':memory:');
 const {recoveryStatus}=await import('../server/recovery.mjs');
 try {
  const before=store.read(),state=structuredClone(before);
  state.staff.push({id:'restored-owner',login:'admin',name:'Owner',role:'admin',active:1,shop:null});store.save(before,state);
  const secret=token(),config={target:'initial-admin',tokenHash:digest(secret),expires:Date.now()+60000};
  store.db.prepare('INSERT INTO operations VALUES(?,?,?,?,?)').run('previous-owner','admin-recovery:'+config.tokenHash,config.tokenHash,'{}',Date.now());
  assert.equal(recoveryStatus(store,config,secret).used,true);
  await assert.rejects(recoverAdmin(store,config,{token:secret,password:'Replacement-password-983!'}),/использована/);
 } finally {store.close();}
});
