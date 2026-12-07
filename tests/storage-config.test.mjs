import test from 'node:test';
import assert from 'node:assert/strict';
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {Store} from '../server/store.mjs';
import {hashPassword} from '../server/auth.mjs';
import {resolveStorageConfig} from '../server/storage-config.mjs';
import {createApp} from '../server/server.mjs';

const passwordHash=await hashPassword('Storage-config-fixture-934!');
function fixture(){
 const directory=mkdtempSync(join(tmpdir(),'alidjone-storage-')),root=join(directory,'code'),durable=join(directory,'durable');
 mkdirSync(root);mkdirSync(durable);
 const database=join(durable,'warehouse.sqlite'),backupDirectory=join(durable,'backups');
 const store=new Store(database);
 try {
  const before=store.read(),state=structuredClone(before);
  state.staff.push({id:'owner',login:'admin',name:'Admin',role:'admin',shop:null,active:1});
  store.transaction(()=>{store.save(before,state);store.db.prepare('UPDATE staff SET password_hash=?').run(passwordHash);});
 }finally{store.close();}
 return {directory,root,durable,database,backupDirectory,close:()=>rmSync(directory,{recursive:true,force:true})};
}
const production={NODE_ENV:'production'};

test('Development defaults, explicit relative paths and isolated memory remain available without filesystem writes',()=>{
 const directory=mkdtempSync(join(tmpdir(),'alidjone-storage-dev-')),root=join(directory,'code');mkdirSync(root);
 try {
  assert.deepEqual(resolveStorageConfig({}, {root,env:{}}),{database:join(root,'data/warehouse.sqlite'),backupDirectory:join(root,'data/backups'),requireExistingDatabase:false,production:false});
  assert.equal(existsSync(join(root,'data')),false);
  assert.equal(resolveStorageConfig({database:':memory:'},{root,env:{}}).database,':memory:');
  const relative=resolveStorageConfig({database:'relative.sqlite',backupDirectory:'relative-backups'},{root,env:{}});
  assert.equal(relative.database,'relative.sqlite');assert.equal(relative.backupDirectory,'relative-backups');
  assert.equal(existsSync(join(root,'data')),false);
 }finally{rmSync(directory,{recursive:true,force:true});}
});

test('Production requires explicit absolute external paths and preserves a verified database without creating backup folders',()=>{
 const x=fixture();
 try {
  const bytes=readFileSync(x.database);
  const config=resolveStorageConfig({database:x.database,backupDirectory:x.backupDirectory},{root:x.root,env:production});
  assert.deepEqual(config,{database:x.database,backupDirectory:x.backupDirectory,requireExistingDatabase:true,production:true});
  assert.deepEqual(readFileSync(x.database),bytes);assert.equal(existsSync(x.backupDirectory),false);
  assert.throws(()=>resolveStorageConfig({}, {root:x.root,env:production}),/абсолютный DATABASE_PATH/);
  assert.throws(()=>resolveStorageConfig({database:'relative.sqlite',backupDirectory:x.backupDirectory},{root:x.root,env:production}),/абсолютный DATABASE_PATH/);
  assert.throws(()=>resolveStorageConfig({database:x.database},{root:x.root,env:production}),/абсолютный BACKUP_DIR/);
  assert.throws(()=>resolveStorageConfig({database:x.database,backupDirectory:'relative-backups'},{root:x.root,env:production}),/абсолютный BACKUP_DIR/);
  assert.throws(()=>resolveStorageConfig({database:':memory:',backupDirectory:x.backupDirectory},{root:x.root,env:production}),/абсолютный DATABASE_PATH/);
  assert.equal(existsSync(join(x.root,'data')),false);
 }finally{x.close();}
});

test('Environment paths and explicit production option enforce the same guard, with options taking precedence',()=>{
 const x=fixture();
 try {
  const env={...production,DATABASE_PATH:x.database,BACKUP_DIR:x.backupDirectory};
  assert.equal(resolveStorageConfig({}, {root:x.root,env}).database,x.database);
  assert.equal(resolveStorageConfig({production:true,database:x.database,backupDirectory:x.backupDirectory},{root:x.root,env:{}}).production,true);
  assert.equal(resolveStorageConfig({production:false,database:x.database,backupDirectory:x.backupDirectory},{root:x.root,env}).production,true,'Options cannot disable NODE_ENV production safety');
  assert.equal(resolveStorageConfig({database:x.database,backupDirectory:x.backupDirectory},{root:x.root,env:{...production,DATABASE_PATH:'wrong-relative.sqlite',BACKUP_DIR:'wrong-relative'}}).database,x.database);
 }finally{x.close();}
});

test('Wrong paths, empty files, directories, invalid headers and future schemas fail closed without initializing anything',()=>{
 const x=fixture(),resolveFile=database=>resolveStorageConfig({database,backupDirectory:x.backupDirectory},{root:x.root,env:production});
 try {
  const missing=join(x.durable,'missing','warehouse.sqlite');
  assert.throws(()=>resolveFile(missing),/не найдена/);assert.equal(existsSync(join(x.durable,'missing')),false);
  const empty=join(x.durable,'empty.sqlite');writeFileSync(empty,'');
  assert.throws(()=>resolveFile(empty),/непустым/);assert.equal(statSync(empty).size,0);
  assert.throws(()=>resolveFile(x.durable),/SQLite-файлом/);
  const invalid=join(x.durable,'invalid.sqlite');writeFileSync(invalid,'not-a-sqlite-file-and-must-not-be-replaced');const bytes=readFileSync(invalid);
  assert.throws(()=>resolveFile(invalid),/не является SQLite/);assert.deepEqual(readFileSync(invalid),bytes);
  const future=join(x.durable,'future.sqlite'),db=new DatabaseSync(future);db.exec('PRAGMA user_version=999');db.close();
  const original=readFileSync(future);assert.throws(()=>resolveFile(future),/версия/);assert.deepEqual(readFileSync(future),original);
 }finally{x.close();}
});

test('Existing-only laboratory mode permits an internal database but never silently creates or bootstraps one',()=>{
 const x=fixture();
 try {
  const internal=join(x.root,'laboratory.sqlite');copyFileSync(x.database,internal);
  const config=resolveStorageConfig({database:internal,requireExistingDatabase:true},{root:x.root,env:{}});
  assert.equal(config.database,internal);assert.equal(config.requireExistingDatabase,true);assert.equal(config.production,false);
  const missing=join(x.root,'wrong.sqlite');
  assert.throws(()=>resolveStorageConfig({database:missing,requireExistingDatabase:true},{root:x.root,env:{}}),/не найдена/);assert.equal(existsSync(missing),false);
  assert.throws(()=>resolveStorageConfig({database:':memory:',requireExistingDatabase:true},{root:x.root,env:{}}),/путь к SQLite/);
  const noAdmin=join(x.root,'no-admin.sqlite'),empty=new Store(noAdmin);empty.close();
  assert.throws(()=>resolveStorageConfig({database:noAdmin,requireExistingDatabase:true},{root:x.root,env:{}}),/активного администратора/);
 }finally{x.close();}
});

test('Production rejects storage under the real code directory, including existing and future symlink paths',()=>{
 const x=fixture();
 try {
  const internal=join(x.root,'internal.sqlite');copyFileSync(x.database,internal);
  const check=(database,backupDirectory=x.backupDirectory)=>resolveStorageConfig({database,backupDirectory},{root:x.root,env:production});
  assert.throws(()=>check(internal),/вне каталога кода/);
  assert.throws(()=>check(x.database,join(x.root,'backups')),/вне каталога кода/);
  const linkedDatabase=join(x.durable,'linked.sqlite');symlinkSync(internal,linkedDatabase);
  assert.throws(()=>check(linkedDatabase),/вне каталога кода/);
  const linkedDirectory=join(x.durable,'linked-code');symlinkSync(x.root,linkedDirectory,'dir');
  assert.throws(()=>check(x.database,join(linkedDirectory,'not-yet-created','backups')),/вне каталога кода/);
  const child=join(x.root,'child');mkdirSync(child);
  const bridge=join(x.durable,'bridge');symlinkSync(child,bridge,'dir');
  assert.throws(()=>check(bridge+'/../internal.sqlite'),/вне каталога кода/,'Resolve symlinks before parent traversal, as SQLite does');
  assert.throws(()=>check(x.database,bridge+'/../not-yet-created'),/вне каталога кода/);
  const linkedRoot=join(x.directory,'code-link');symlinkSync(x.root,linkedRoot,'dir');
  assert.throws(()=>resolveStorageConfig({database:internal,backupDirectory:x.backupDirectory},{root:linkedRoot,env:production}),/вне каталога кода/);
  const sibling=join(x.directory,'code-sibling');mkdirSync(sibling);
  assert.equal(check(x.database,join(sibling,'backups')).backupDirectory,join(sibling,'backups'),'A sibling whose name shares the code prefix is outside the code directory');
 }finally{x.close();}
});

test('Known legacy schemas are validated read-only, while semantically invalid rows fail before Store can migrate',()=>{
 const x=fixture(),check=()=>resolveStorageConfig({database:x.database,backupDirectory:x.backupDirectory},{root:x.root,env:production});
 try {
  const legacy=new DatabaseSync(x.database);legacy.exec('DROP TABLE repairs; PRAGMA user_version=1');legacy.close();
  const before=readFileSync(x.database);assert.equal(check().database,x.database);assert.deepEqual(readFileSync(x.database),before);
  const verify=new DatabaseSync(x.database);assert.equal(verify.prepare('PRAGMA user_version').get().user_version,1);assert.equal(verify.prepare("SELECT count(*) n FROM sqlite_master WHERE name='repairs'").get().n,0);
  const row=verify.prepare('SELECT payload FROM staff').get();verify.prepare('UPDATE staff SET payload=?').run(JSON.stringify({...JSON.parse(row.payload),shop:0}));verify.close();
  const invalid=readFileSync(x.database);assert.throws(check,/staff shop/);assert.deepEqual(readFileSync(x.database),invalid);
 }finally{x.close();}
});

test('createApp rejects production wrong paths before Store can create or migrate a database',async()=>{
 const x=fixture();
 try {
  const missing=join(x.durable,'missing-parent','warehouse.sqlite');
  await assert.rejects(createApp({production:true,database:missing,backupDirectory:x.backupDirectory,origin:'http://127.0.0.1:5180',adminPassword:'Must-not-bootstrap-934!',recoveryConfig:null}),/не найдена/);
  assert.equal(existsSync(join(x.durable,'missing-parent')),false);
  const legacy=new DatabaseSync(x.database);legacy.exec('DROP TABLE repairs; PRAGMA user_version=1');legacy.close();
  const original=readFileSync(x.database);
  for(const options of [{production:true,origin:'http://127.0.0.1:5180'},{origin:'https://example.test'}]){
   await assert.rejects(createApp({database:x.database,backupDirectory:x.backupDirectory,recoveryConfig:null,...options}),/Production использует только/);
   assert.deepEqual(readFileSync(x.database),original);
   const verify=new DatabaseSync(x.database);try{assert.equal(verify.prepare('PRAGMA user_version').get().user_version,1);assert.equal(verify.prepare("SELECT count(*) n FROM sqlite_master WHERE name='repairs'").get().n,0);}finally{verify.close();}
  }
 }finally{x.close();}
});

test('createApp existing-only laboratory mode refuses an empty file without schema or administrator bootstrap',async()=>{
 const x=fixture();
 try {
  const empty=join(x.durable,'empty-laboratory.sqlite');writeFileSync(empty,'');
  await assert.rejects(createApp({database:empty,requireExistingDatabase:true,origin:'http://127.0.0.1:5180',adminPassword:'Must-not-bootstrap-934!',recoveryConfig:null}),/непустым/);
  assert.equal(statSync(empty).size,0);
 }finally{x.close();}
});
