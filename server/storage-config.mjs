import {openSync,readSync,closeSync,realpathSync,statSync} from 'node:fs';
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {inspectDatabase} from './database-safety.mjs';

// Resolve existing ancestors as well: a not-yet-created backup directory can
// otherwise escape this check through a symlink in one of its parent folders.
function realLocation(path) {
 let current=isAbsolute(path)?path:resolve(path),suffix=[];
 for(;;) {
  try {return join(realpathSync.native(current),...suffix);}
  catch(error) {
   if(error.code!=='ENOENT')throw error;
   const parent=dirname(current);
   if(parent===current)throw error;
   suffix.unshift(basename(current));
   current=parent;
  }
 }
}
function outsideCode(path,root,label) {
 const child=relative(realLocation(root),realLocation(path));
 if(child==='' || (!isAbsolute(child) && child!=='..' && !child.startsWith('..'+sep)))
  throw Error(label+' должен находиться вне каталога кода');
}
function requireExisting(path) {
 if(path===':memory:')throw Error('Для существующей базы нужен путь к SQLite-файлу');
 let info;
 try {info=statSync(path);}
 catch(error) {
  if(error.code==='ENOENT')throw Error('Рабочая база не найдена. Новая база не создана');
  throw error;
 }
 if(!info.isFile() || info.size<16)throw Error('Рабочая база должна быть непустым SQLite-файлом');
 const header=Buffer.alloc(16),file=openSync(path,'r');
 try {readSync(file,header,0,header.length,0);}finally{closeSync(file);}
 if(header.toString('utf8')!=='SQLite format 3\0')throw Error('Рабочая база не является SQLite-файлом');
 inspectDatabase(path);
}

// Configuration validation never creates directories, initializes SQLite or
// migrates a schema. Production must explicitly name durable external storage;
// development and isolated in-memory tests retain their existing defaults.
export function resolveStorageConfig(options={}, {root,env=process.env}={}) {
 if(typeof root!=='string' || !root)throw Error('Не указан каталог кода');
 const production=env.NODE_ENV==='production' || options.production===true;
 const explicitDatabase=options.database || env.DATABASE_PATH;
 const explicitBackup=options.backupDirectory || env.BACKUP_DIR;
 const database=explicitDatabase || join(root,'data/warehouse.sqlite');
 const backupDirectory=explicitBackup || join(root,'data/backups');
 if(typeof database!=='string' || typeof backupDirectory!=='string')throw Error('Проверьте пути хранения базы и копий');
 if(production) {
  if(!explicitDatabase || !isAbsolute(database))throw Error('В production задайте явный абсолютный DATABASE_PATH');
  if(!explicitBackup || !isAbsolute(backupDirectory))throw Error('В production задайте явный абсолютный BACKUP_DIR');
  outsideCode(database,root,'Рабочая база');
  outsideCode(backupDirectory,root,'Каталог резервных копий');
 }
 const requireExistingDatabase=production || options.requireExistingDatabase===true;
 if(requireExistingDatabase)requireExisting(database);
 return {database,backupDirectory,requireExistingDatabase,production};
}
