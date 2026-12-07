import {mkdtemp,open,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {inspectDatabase} from './database-safety.mjs';
export const MAX_BACKUP_BYTES=128*1024*1024;
export async function receiveBackupUpload(request,{maxBytes=MAX_BACKUP_BYTES}={}) {
 const type=String(request.headers['content-type']||'').split(';')[0];
 if(!['application/vnd.sqlite3','application/octet-stream'].includes(type))throw Object.assign(Error('Ожидается файл SQLite'),{status:400});
 const length=request.headers['content-length'];
 if(length!==undefined&&(!/^\d+$/.test(length)||Number(length)>maxBytes))throw Object.assign(Error('Копия превышает допустимый размер 128 МБ'),{status:413});
 const directory=await mkdtemp(join(tmpdir(),'alidjone-restore-')),file=join(directory,'restore.sqlite');let handle;
 try {
  handle=await open(file,'wx',0o600);let size=0;
  for await(const chunk of request){size+=chunk.length;if(size>maxBytes)throw Object.assign(Error('Копия превышает допустимый размер 128 МБ'),{status:413});await handle.writeFile(chunk);}
  await handle.close();handle=null;
  if(size<16)throw Error('Выберите полную SQLite-копию');
  const summary=inspectDatabase(file);return{directory,file,summary};
 }catch(error){await handle?.close().catch(()=>{});await rm(directory,{recursive:true,force:true}).catch(()=>{});if(error.code?.includes('SQLITE'))throw Error('Файл SQLite повреждён или не является полной копией',{cause:error});throw error;}
}
