import {fresh} from '../lib/warehouse.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import {repairAction, repairView, validateRepairs} from '../lib/repairs.mjs';
import {createApp} from '../server/server.mjs';
import {hashPassword} from '../server/auth.mjs';

test('Repair notes persist before translation, survive failure and enforce repair access', async t=>{
 const origin='http://127.0.0.1:5189',password='Workshop-comment-test-999!';
 let release;
 const first=new Promise(resolve=>{release=resolve;});
 const calls=[];
 const app=await createApp({
  database:':memory:',origin,adminLogin:'note-admin',adminPassword:password,recoveryConfig:null,
  translateWorkshopComment:async comment=>{
   calls.push([comment.language,comment.text]);
   if(calls.length===1)return first;
   if(calls.length===2)throw Error('Temporary outage');
   return 'د USB-C نښلونکی وګورئ';
  },
 });
 t.after(()=>{release('Экран не работает');app.store.db.close();});
 const before=app.store.read(),state=structuredClone(before),admin=state.staff[0];
 for(const [login,role,shop] of [['note-tech','technician',1],['note-other','manager',2]])
  state.staff.push({id:login,login,name:login,role,shop,active:1});
 const fields={customerName:'Тестовый клиент',device:'iPhone 13',issue:'Нет изображения'};
 const id=repairAction(state,{action:'create_request',intakeShop:1,...fields},admin);
 const otherId=repairAction(state,{action:'create',shop:2,...fields},admin);
 app.store.transaction(()=>app.store.save(before,state));
 const encoded=await hashPassword(password);
 for(const user of state.staff.slice(1))app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(encoded,user.id);

 function request(url,body,session,key=randomUUID()){
  return new Promise(resolve=>{
   const request=Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]);
   Object.assign(request,{url,method:body?'POST':'GET',socket:{remoteAddress:'127.0.0.1'},
    headers:{origin,'content-type':'application/json','idempotency-key':key,
     cookie:session?.cookie||'','x-csrf-token':session?.csrf||''}});
   const headers={};
   let status;
   app.server.emit('request',request,{
    setHeader(name,value){headers[name.toLowerCase()]=value;},
    writeHead(code){status=code;this.headersSent=true;},
    end(value){resolve({status,headers,data:JSON.parse(value)});},
   });
  });
 }
 async function login(name){
  const result=await request('/api/login',{login:name,password});
  assert.equal(result.status,200);
  return {cookie:result.headers['set-cookie'].split(';')[0],csrf:result.data.csrf};
 }
 const technician=await login('note-tech'),manager=await login('note-admin'),outsider=await login('note-other');
 const stored=()=>app.store.read().repairs.find(job=>job.id===id).comments;
 const save={action:'comment',id,language:'ps',text:'سکرین کار نه کوي\nUSB-C'};
 const key=randomUUID();
 const saved=await request('/api/repairs',save,technician,key);
 assert.equal(saved.status,200);
 assert.equal(stored()[0].text,save.text);
 assert.equal(stored()[0].translation,undefined);
 const retry=await request('/api/repairs',save,technician,key);
 assert.equal(retry.data.commentId,saved.data.commentId);
 assert.equal(stored().length,1);
 const translation={action:'translate_comment',id,commentId:saved.data.commentId};
 assert.equal((await request('/api/repairs',translation,outsider)).status,403);
 assert.equal((await request('/api/repairs',{...save,id:otherId},technician)).status,403);
 assert.equal((await request('/api/repairs',{...save,language:'en'},technician)).status,400);
 const reading=request('/api/repairs',translation,manager);
 release('Экран не работает\nUSB-C');
 assert.equal((await reading).data.status,'ready');
 assert.deepEqual(calls,[['ps',save.text]]);
 const report=await request('/api/repairs',null,manager);
 assert.equal(report.data.translationEnabled,true);
 assert.equal(report.data.repairs.find(job=>job.id===id).comments[0].translation,'Экран не работает\nUSB-C');

 const response=await request('/api/repairs',{action:'comment',id,language:'ru',text:'Проверьте разъём USB-C'},manager);
 assert.equal(response.status,200);
 assert.equal(stored()[1].translation,undefined);
 assert.equal((await request('/api/repairs',{...translation,commentId:response.data.commentId},technician)).data.status,'ready');
 assert.equal(stored()[1].translation,'د USB-C نښلونکی وګورئ');
 assert.deepEqual(calls.slice(1),[['ru','Проверьте разъём USB-C'],['ru','Проверьте разъём USB-C']]);
 assert.doesNotThrow(()=>validateRepairs(app.store.read()));
});


test('Leadership can comment on an active request before the intake point dispatches it',()=>{
 const state=fresh(),admin={id:'owner',login:'owner',name:'Administrator',role:'admin',shop:null,active:1},leader={id:'leader',login:'leader',name:'Leader',role:'leader',shop:null,active:1};
 state.staff.push(admin,leader);
 const id=repairAction(state,{action:'create_request',intakeShop:2,customerName:'Synthetic customer',device:'Synthetic phone',issue:'Synthetic issue'},admin);
 for(const actor of [admin,leader]){
  assert.equal(repairView(state,actor).repairs.find(job=>job.id===id).canComment,true);
  repairAction(state,{action:'comment',id,language:'ru',text:'Проверьте комплектность при получении'},actor);
 }
 assert.equal(state.repairs[0].comments.length,2);
 const foreign={id:'foreign',name:'Foreign point',role:'manager',shop:0};
 assert.throws(()=>repairAction(state,{action:'comment',id,language:'ru',text:'Forbidden'},foreign),/своей точки/);
 repairAction(state,{action:'status',id,status:'cancelled'},admin);
 assert.equal(repairView(state,admin).repairs.find(job=>job.id===id).canComment,false);
 assert.throws(()=>repairAction(state,{action:'comment',id,language:'ru',text:'Closed'},admin));
});
