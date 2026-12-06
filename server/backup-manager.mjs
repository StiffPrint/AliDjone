import {DatabaseSync} from 'node:sqlite';
import {mkdirSync,readFileSync,readdirSync,lstatSync,statSync,writeFileSync,renameSync,unlinkSync,copyFileSync,linkSync,rmSync,constants} from 'node:fs';
import {join,relative,resolve,isAbsolute,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {makeBackup,inspectDatabase} from './database-safety.mjs';
const automatic=/^auto-\d{4}-\d{2}-\d{2}T[\d-]+Z-[a-f0-9-]+\.sqlite$/;
const outside=(path,root)=>{const part=relative(resolve(root),resolve(path));return isAbsolute(part)||part==='..'||part.startsWith('..'+sep);};
const bounded=(value,fallback,min,max,label)=>{const n=value===undefined?fallback:Number(value);if(!Number.isInteger(n)||n<min||n>max)throw Error('Некорректная настройка '+label);return n;};

// Verified backups are separate files. Failure never replaces a prior copy or
// modifies the source database. Timers coalesce committed changes, not requests.
export function createBackupManager({database,directory,root,enabled=false,intervalMinutes=60,retain=168,changeDelayMs=30000,mirrorDirectory,canRun=()=>true,onError=()=>{},backup=makeBackup,now=()=>Date.now()}={}) {
 const active=enabled&&database!==':memory:';
 const interval=bounded(intervalMinutes,60,1,10080,'интервала копирования')*60000;
 const keep=bounded(retain,168,2,10000,'числа копий');
 const delay=bounded(changeDelayMs,30000,10,3600000,'задержки копирования');
 let running=null,intervalTimer=null,changeTimer=null,stopped=false,version=0,savedVersion=0,latest=null,lastError=null,mirror=null,nextRunAt=null,lastTimestamp=0;
 const error=()=>{lastError={at:new Date(now()).toISOString(),message:'Копия не создана или не проверена. Предыдущие копии сохранены.'};try{onError();}catch{}};
 const files=()=>readdirSync(directory).filter(name=>automatic.test(name)&&lstatSync(join(directory,name)).isFile()).sort();
 function persist(){const target=join(directory,'automatic-status.json'),temp=target+'.'+randomUUID();try{writeFileSync(temp,JSON.stringify({latest,lastError,mirror}),{mode:0o600,flag:'wx'});renameSync(temp,target);}finally{rmSync(temp,{force:true});}}
 function status(){let copies=0;if(active)try{copies=files().length;}catch{}return{enabled:active,running:Boolean(running),intervalMinutes:interval/60000,afterChangeSeconds:delay/1000,retainedCopies:copies,retain:keep,latest,lastError,nextRunAt,storage:{outsideCode:outside(directory,root),mirrorConfigured:Boolean(mirrorDirectory),mirror},restoreMaxBytes:128*1024*1024};}
 function scheduleChange(){if(!active||stopped||changeTimer)return;changeTimer=setTimeout(()=>{changeTimer=null;if(version>savedVersion||!latest)run('changes').catch(()=>{});},delay);changeTimer.unref();}
 function markDirty(){if(!active||stopped)return;version++;scheduleChange();}
 async function run(reason='manual') {
  if(!active)throw Error('Автоматическое резервирование не включено');
  if(stopped)throw Error('Резервирование остановлено');
  if(running)return running;
  if(!canRun()){scheduleChange();throw Error('Копирование отложено до завершения обслуживания');}
  const capturedVersion=version;lastTimestamp=Math.max(now(),lastTimestamp+1);const started=new Date(lastTimestamp).toISOString();
  running=(async()=>{
   await Promise.resolve();
   let source;
   try {
    mkdirSync(directory,{recursive:true,mode:0o700});
    const filename='auto-'+started.replace(/[:.]/g,'-')+'-'+randomUUID()+'.sqlite',target=join(directory,filename);
    source=new DatabaseSync(database,{readOnly:true});await backup(source,target);
    const info=inspectDatabase(target);latest={createdAt:started,filename,bytes:statSync(target).size,verified:true,schemaVersion:info.version,reason};lastError=null;
    if(mirrorDirectory){
     try{
      mkdirSync(mirrorDirectory,{recursive:true,mode:0o700});
      const temporary=join(mirrorDirectory,'.copy-'+randomUUID()),destination=join(mirrorDirectory,filename);
      try{copyFileSync(target,temporary,constants.COPYFILE_EXCL);inspectDatabase(temporary);linkSync(temporary,destination);}finally{rmSync(temporary,{force:true});}
      mirror={verified:true,createdAt:started};
      const old=readdirSync(mirrorDirectory).filter(name=>automatic.test(name)&&lstatSync(join(mirrorDirectory,name)).isFile()).sort();for(const name of old.slice(0,-keep))unlinkSync(join(mirrorDirectory,name));
     }catch{mirror={verified:false,createdAt:started};error();}
    }
    const old=files();for(const name of old.slice(0,-keep))unlinkSync(join(directory,name));
    savedVersion=capturedVersion;persist();return status();
   }catch(cause){error();try{persist();}catch{}throw Error('Не удалось создать проверенную резервную копию',{cause});}
   finally{source?.close();running=null;if(version>savedVersion)scheduleChange();}
  })();
  return running;
 }
 async function start(){
  if(!active)return status();
  try{mkdirSync(directory,{recursive:true,mode:0o700});}catch{error();}
  try{const saved=JSON.parse(readFileSync(join(directory,'automatic-status.json'),'utf8'));if(saved.lastError){lastError={at:Number.isFinite(Date.parse(saved.lastError.at))?new Date(saved.lastError.at).toISOString():new Date(now()).toISOString(),message:'Предыдущее копирование завершилось ошибкой. Проверьте новую копию.'};}}catch{}
  // Recheck the newest existing copy instead of trusting an old green status.
  let existing=[];try{existing=files().reverse();}catch{}
  for(const name of existing){try{const info=inspectDatabase(join(directory,name));latest={filename:name,createdAt:statSync(join(directory,name)).mtime.toISOString(),bytes:statSync(join(directory,name)).size,verified:true,schemaVersion:info.version,reason:'existing'};break;}catch{}}
  if(mirrorDirectory&&latest){try{inspectDatabase(join(mirrorDirectory,latest.filename));mirror={verified:true,createdAt:latest.createdAt};}catch{mirror={verified:false,createdAt:latest.createdAt};}}
  if(canRun())await run('startup').catch(()=>{});else markDirty();
  nextRunAt=new Date(now()+interval).toISOString();
  intervalTimer=setInterval(()=>{nextRunAt=new Date(now()+interval).toISOString();run('scheduled').catch(()=>{});},interval);intervalTimer.unref();
  return status();
 }
 async function stop(){stopped=true;if(intervalTimer)clearInterval(intervalTimer);if(changeTimer)clearTimeout(changeTimer);await running?.catch(()=>{});}
 return {start,run,status,markDirty,stop};
}
