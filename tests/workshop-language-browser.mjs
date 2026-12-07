import assert from 'node:assert/strict';
import {createApp} from '../server/server.mjs';
import {repairAction} from '../lib/repairs.mjs';
import {hashPassword} from '../server/auth.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5189',password='Workshop-language-test-999!';
let finishFirstTranslation;
let failNext=false;
const firstTranslation=new Promise(resolve=>{finishFirstTranslation=resolve;});
const calls=[];
const translations={
 'سکرین کار نه کوي':'Экран не работает',
 'Проверьте разъём USB-C':'د USB-C نښلونکی وګورئ',
 'بټرۍ وازمویئ':'Проверьте аккумулятор',
};
const app=await createApp({
 database:':memory:',origin,adminLogin:'language-admin',adminPassword:password,recoveryConfig:null,
 translateWorkshopComment:async comment=>{
  calls.push([comment.language,comment.text]);
  if(calls.length===1)await firstTranslation;
  if(failNext){failNext=false;throw Error('simulated outage');}
  return translations[comment.text];
 },
});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0];
const employee=(login,role,shop)=>({id:login,login,name:login,role,shop,active:1});
state.staff.push(employee('language-tech','technician',1),employee('language-other','manager',2));
const id=repairAction(state,{action:'create_request',intakeShop:1,customerName:'Тестовый клиент',device:'iPhone 13',serial:'AB-1234',issue:'В работе'},admin);
const otherId=repairAction(state,{action:'create',shop:2,customerName:'Клиент другой точки',device:'iPhone 14',issue:'Диагностика'},admin);
app.store.transaction(()=>app.store.save(before,state));
const encoded=await hashPassword(password);
for(const user of state.staff.slice(1))app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(encoded,user.id);
await new Promise(resolve=>app.server.listen(5189,'127.0.0.1',resolve));
const browser=await chromium.launch();
const errors=[];
const login=async name=>{
 const page=await browser.newPage({viewport:{width:390,height:900}});
 page.on('pageerror',error=>errors.push(error.message));
 await page.goto(origin);
 await page.locator('[name=login]').fill(name);
 await page.locator('[name=password]').fill(password);
 await page.getByRole('button',{name:'Войти →'}).click();
 await page.locator('#content').waitFor();
 return page;
};
const open=async(page,jobId=id)=>{
 await page.evaluate(()=>go('repairs'));
 await page.locator(`[data-repair-open="${jobId}"]`).click();
 await page.locator('.repair-comments').waitFor();
};
const add=async(page,text)=>{
 await page.locator('.repair-comment-form textarea').fill(text);
 await page.locator('.repair-comment-form button').click();
 await page.locator('.repair-comment-list p').filter({hasText:text}).first().waitFor();
};
const stored=()=>app.store.read().repairs.find(job=>job.id===id).comments;
try{
 const tech=await login('language-tech'),manager=await login('language-admin'),outsider=await login('language-other');
 await tech.locator('.workshop-language select').selectOption('ps');
 await tech.getByRole('heading',{name:'د موبایلونو ترمیم',exact:true}).waitFor();
 for(const width of [320,390,1440]){
  await tech.setViewportSize({width,height:900});
  assert.equal(await tech.locator('.workshop-shell').getAttribute('dir'),'rtl');
  assert(await tech.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`board overflow at ${width}px`);
  await open(tech);
  assert(await tech.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`detail overflow at ${width}px`);
  assert.equal(await tech.locator('.repairs-heading p').innerText(),'В работе','user data was localized as interface text');
  await tech.locator('.repairs-estimate-button').click();
  assert.equal(await tech.locator('#dialog').getAttribute('dir'),'rtl');
  await tech.getByRole('heading',{name:'د ترمیم اټکل',exact:true}).waitFor();
  await tech.locator('#close-dialog').click();
  await tech.locator('.repairs-back').click();
 }
 await tech.reload();
 await tech.getByRole('heading',{name:'د موبایلونو ترمیم',exact:true}).waitFor();
 await open(tech);
 await add(tech,'سکرین کار نه کوي');
 assert.equal(stored()[0].translation,undefined,'original must save before translation');
 assert.equal(stored()[0].text,'سکرین کار نه کوي');
 assert.equal(stored()[0].language,'ps');
 await open(manager);
 finishFirstTranslation();
 await manager.getByText('Экран не работает',{exact:true}).waitFor();
 await manager.getByText('Показать оригинал',{exact:true}).click();
 await manager.getByText('سکرین کار نه کوي',{exact:true}).waitFor();
 await add(manager,'Проверьте разъём USB-C');
 await open(tech);
 await tech.getByText('د USB-C نښلونکی وګورئ',{exact:true}).waitFor();
 assert.equal(await manager.locator('.workshop-language').count(),0);
 assert.equal(await manager.getByRole('heading',{name:'Комментарии к ремонту'}).count(),1);
 failNext=true;
 await add(tech,'بټرۍ وازمویئ');
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(stored()[2].translation,undefined);
 await open(manager);
 await manager.getByText('Проверьте аккумулятор',{exact:true}).waitFor();
 for(const [page,payload] of [[outsider,{action:'translate_comment',id,commentId:stored()[0].id}],[tech,{action:'comment',id:otherId,text:'Недоступная точка',language:'ru'}]]){
  assert.equal(await page.evaluate(async body=>(await fetch('/api/repairs',{
   method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':session.csrf,'Idempotency-Key':crypto.randomUUID()},body:JSON.stringify(body),
  })).status,payload),403);
 }
 assert.equal(calls.filter(([,text])=>text==='سکرین کار نه کوي').length,1,'duplicate translation request');
 assert.deepEqual(errors,[]);
 console.log('Workshop language browser passed: RTL, persistence, original, translation in both directions, retry, and access.');
}finally{
 finishFirstTranslation();
 await browser.close();
 await new Promise(resolve=>app.server.close(resolve));
 app.store.db.close();
}
