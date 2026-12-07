// Runtime labels depend on an explicit server mode, never the active employee.
// Every app and business operation below belongs to an isolated in-memory fixture.
import assert from 'node:assert/strict';
import {createApp} from '../server/server.mjs';
import {hashPassword} from '../server/auth.mjs';
import {apply} from '../lib/warehouse.mjs';
import {cashChange} from '../lib/finance.mjs';
import {repairAction} from '../lib/repairs.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const port=5195,origin=`http://127.0.0.1:${port}`;
const password='Runtime-mode-fixture-999!';
const browser=await chromium.launch({headless:true});

async function checkMode(laboratory){
 const app=await createApp({
  database:':memory:',origin,adminLogin:'mode-admin',adminPassword:password,recoveryConfig:null,
  ...(laboratory?{laboratory:true}:{}),
 });
 const initial=app.store.read(),state=structuredClone(initial),admin=state.staff[0];
 const cashier={id:'mode-cashier',login:'mode-cashier',name:'Кассир Центрального',role:'cashier',shop:1,active:1};
 const technician={id:'mode-technician',login:'mode-technician',name:'Мастер Центрального',role:'technician',shop:1,active:1};
 state.staff.push(cashier,technician);
 const run=body=>apply(state,body,admin);
 const product=run({action:'product',product:{brand:'Fixture',name:'Защитное стекло',barcode:'MODE-GLASS',kind:'other',sell:10000,buy:5000}});
 const receipt=run({action:'create',type:'receipt',shop:1});
 run({action:'line',id:receipt,product,quantity:3,buy:5000});
 run({action:'post',id:receipt});
 cashChange(state,{shop:1,type:'opening',amount:20000,reason:'Синтетический размен'},admin);
 repairAction(state,{action:'create_request',intakeShop:1,customerName:'Тестовый клиент',device:'Телефон для проверки режима',issue:'Диагностика экрана'},admin);
 app.store.transaction(()=>app.store.save(initial,state));
 const encoded=await hashPassword(password);
 for(const employee of [cashier,technician])app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(encoded,employee.id);
 const businessBefore=app.store.read();
 const context=await browser.newContext({viewport:{width:1440,height:1000}});
 const page=await context.newPage(),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 await new Promise((resolve,reject)=>{
  app.server.once('error',reject);
  app.server.listen(port,'127.0.0.1',resolve);
 });
 const sessionReport=()=>page.evaluate(async()=>{
  const response=await fetch('/api/session');
  if(!response.ok)throw Error(`Session request failed: ${response.status}`);
  return response.json();
 });
 const checkLabels=async()=>{
  assert.equal(await page.locator('.lab-tag').count(),laboratory?1:0,'runtime badge differs from the server mode');
  assert.equal(await page.locator('.lab-notice').count(),laboratory?1:0,'runtime notice differs from the server mode');
  if(laboratory){
   // Compact POS deliberately hides the small badge; its warning remains visible.
   if(!await page.locator('.pos-shell').count())assert(await page.locator('.lab-tag').isVisible(),'laboratory badge is hidden');
   assert(await page.locator('.lab-notice').isVisible(),'laboratory warning is hidden');
  }else{
   assert.doesNotMatch(await page.locator('#app').innerText(),/\bLAB\b|Лаборатория · тестовые данные/,'normal workspace claims to use test data');
  }
  assert.equal(await page.evaluate(()=>laboratoryMode),laboratory,'client mode was replaced with an account session');
  const report=await sessionReport();
  assert.equal(typeof report.laboratory,'boolean');
  assert.equal(report.laboratory,laboratory);
  assert(report.user,'authenticated mode report lost the employee');
 };
 const login=async(login,shell)=>{
  await page.locator('#login-form [name=login]').fill(login);
  await page.locator('#login-form [name=password]').fill(password);
  await page.getByRole('button',{name:'Войти →',exact:true}).click();
  await page.locator(shell).waitFor();
  await checkLabels();
 };
 const logout=async()=>{
  await page.locator('aside button[onclick="logout()"]').click();
  await page.locator('#login-form').waitFor();
  assert.equal(await page.evaluate(()=>session),null,'logout retained an employee session');
  assert.equal(await page.evaluate(()=>laboratoryMode),laboratory,'logout cleared the server mode');
  const report=await sessionReport();
  assert.equal(report.user,null);
  assert.equal(report.laboratory,laboratory,'anonymous mode differs after logout');
 };
 try{
  await page.goto(origin);
  await page.locator('#login-form').waitFor();
  assert.deepEqual(await sessionReport(),{user:null,laboratory},'anonymous bootstrap exposes an incorrect mode');
  assert.equal(await page.evaluate(()=>laboratoryMode),laboratory);

  await login('mode-admin','.dashboard-shell');
  await page.evaluate(()=>go('pos'));
  await page.locator('.pos-shell').waitFor();
  await checkLabels();
  await logout();

  await login(cashier.login,'.pos-shell');
  await page.reload();
  await page.locator('.pos-shell').waitFor();
  await checkLabels();
  await logout();

  await login(technician.login,'.workshop-shell');
  await page.locator('#repairs-search').waitFor();
  await page.locator('.workshop-language select').selectOption('ps');
  await page.waitForFunction(()=>document.querySelector('.workshop-shell')?.getAttribute('dir')==='rtl');
  await page.getByRole('heading',{name:'د موبایلونو ترمیم',exact:true}).waitFor();
  await checkLabels();
  await page.reload();
  await page.locator('.workshop-shell[dir=rtl]').waitFor();
  assert.equal(await page.locator('.workshop-language select').inputValue(),'ps','language preference was lost on bootstrap');
  await checkLabels();
  await page.locator('.workshop-language select').selectOption('ru');
  await page.locator('.workshop-shell[dir=ltr]').waitFor();
  await checkLabels();
  await logout();

  // The login response is a fresh session object; the independent mode must survive it.
  await login('mode-admin','.dashboard-shell');
  assert.equal(await page.locator('.workshop-language').count(),0,'workshop language controls leaked to the administrator');
  await checkLabels();
  assert.deepEqual(app.store.read(),businessBefore,'runtime labels, authentication, or language switching changed warehouse data');
  assert.deepEqual(errors,[],'runtime mode or language switching caused a browser error');
 }finally{
  await context.close();
  await new Promise(resolve=>app.server.close(resolve));
  app.store.close();
 }
}

try{
 await checkMode(false);
 await checkMode(true);
 console.log('Runtime mode browser passed: ordinary/laboratory admin, POS, workshop; anonymous bootstrap, account changes, reload, language, and unchanged business data.');
}finally{
 await browser.close();
}
