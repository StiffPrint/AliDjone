// A focused synthetic UI regression: navigation, explicit next actions and selected-only parts.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {repairAction} from '../lib/repairs.mjs';
import {hashPassword} from '../server/auth.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5190',password='Repair-usability-Password-999!';
const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),s=structuredClone(before),admin=s.staff[0],run=body=>apply(s,body,admin);
const service=run({action:'product',product:{name:'Замена камеры',barcode:'US-SVC',kind:'service',sell:350000,buy:null}});
const camera=run({action:'product',product:{name:'Камера iPhone 13',barcode:'US-CAM',kind:'other',sell:100000,buy:null}});
const display=run({action:'product',product:{name:'Дисплей Samsung',barcode:'US-DISP',kind:'other',sell:500000,buy:null}});
const receipt=run({action:'create',type:'receipt',shop:1});run({action:'line',id:receipt,product:camera,quantity:2,buy:50000});run({action:'post',id:receipt});
const scarce=repairAction(s,{action:'create_request',intakeShop:0,customerName:'Тестовый клиент ожидание',device:'Samsung S21',serial:'US-SCARCE',issue:'Нет дисплея в мастерской'},admin);
repairAction(s,{action:'dispatch',id:scarce},admin);repairAction(s,{action:'accept_workshop',id:scarce},admin);
repairAction(s,{action:'update',id:scarce,serviceProduct:service,quote:500000,parts:[{product:display,quantity:1}],approved:true},admin);
for(const status of ['diagnosing','in_progress','ready'])repairAction(s,{action:'status',id:scarce,status},admin);
s.staff.push({id:'usability-cashier',login:'central-cashier',name:'Кассир Центрального',role:'cashier',shop:1,active:1});
app.store.transaction(()=>app.store.save(before,s));app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword(password),'usability-cashier');
await new Promise(r=>app.server.listen(5190,'127.0.0.1',r));const browser=await chromium.launch({headless:true});
try {
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(origin);await page.locator('[name=login]').fill('admin');await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →'}).click();
 const nav=()=>page.locator('button[onclick="go(\'repairs\')"]').first();
 await nav().click();await page.getByRole('heading',{name:'Ремонты телефонов',exact:true}).waitFor();
 await page.locator(`[data-repair-open="${scarce}"]`).first().click();await page.getByRole('heading',{name:'Samsung S21',exact:true}).waitFor();
 assert.equal(await page.getByRole('button',{name:'Выдать и принять оплату',exact:true}).count(),0);assert((await page.locator('.repairs-action-panel').innerText()).includes('не хватает'));
 await nav().click();await page.getByRole('heading',{name:'Ремонты телефонов',exact:true}).waitFor();assert.equal(await page.evaluate(()=>repairsSelected),null);
 await page.getByRole('button',{name:'＋ Принять телефон',exact:true}).click();
 for(const [name,value]of [['customerName','Тестовый клиент'],['device','iPhone 13'],['issue','Замена камеры']])await page.locator(`dialog [name=${name}]`).fill(value);
 await page.locator('dialog [name=shop]').selectOption('0');
 const createdResponse=page.waitForResponse(r=>r.url().endsWith('/api/repairs')&&r.request().method()==='POST');await page.getByRole('button',{name:'Создать заказ',exact:true}).click();const create=await createdResponse;assert.equal(create.status(),200);const id=(await create.json()).result;
 await page.getByRole('heading',{name:'iPhone 13',exact:true}).waitFor();assert.equal(await page.locator('.repairs-steps li').count(),4);
 assert.equal(app.store.read().repairs.find(job=>job.id===id).custody,'intake');
 for(const [action,custody]of [['dispatch','in_transit'],['accept_workshop','workshop']]){
  await page.locator(`[data-repair-action="${action}"]`).click();await page.waitForFunction(({id,custody})=>repairsReport?.repairs.find(job=>job.id===id)?.custody===custody,{id,custody});
 }
 const next=async(name,status)=>{const response=page.waitForResponse(r=>r.url().endsWith('/api/repairs')&&r.request().method()==='POST');await page.getByRole('button',{name,exact:true}).click();assert.equal((await response).status(),200);await page.locator(`.repairs-heading .repairs-status-${status}`).waitFor();};
 await next('Начать диагностику','diagnosing');
 await page.getByRole('button',{name:'Заполнить смету и запчасти',exact:true}).click();
 assert.equal(await page.locator('dialog [data-repair-part]').count(),0,'catalogue must not dump all parts into the form');
 await page.locator('#repair-part-search').fill('камера');await page.locator('#repair-part-search').press('Enter');
 assert.equal(await page.locator('dialog [data-repair-part]').count(),1);assert.equal(await page.locator(`dialog [data-repair-part="${camera}"]`).inputValue(),'1');assert.equal(await page.locator(`dialog [data-repair-part="${display}"]`).count(),0);
 await page.locator('dialog [name=serviceProduct]').selectOption(service);await page.locator('dialog [name=quote]').fill('3500');await page.locator('dialog [name=laborCost]').fill('300');await page.locator('dialog [name=approved]').check();
 const estimateResponse=page.waitForResponse(r=>r.url().endsWith('/api/repairs')&&r.request().method()==='POST');await page.getByRole('button',{name:'Сохранить смету',exact:true}).click();assert.equal((await estimateResponse).status(),200);await page.locator('.repairs-approved').waitFor();
 await next('Начать ремонт','in_progress');await next('Работа закончена · готов к выдаче','ready');
 assert.equal(app.store.read().balances[camera][1],2,'work stages never silently consume a part');assert.equal(app.store.read().balances[camera][0],0);
 mkdirSync('outputs/browser',{recursive:true});await page.screenshot({path:'outputs/browser/repair-usability-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'repair overflow');await page.screenshot({path:'outputs/browser/repair-usability-mobile.png',fullPage:true});
 await page.setViewportSize({width:1440,height:1000});await page.getByRole('button',{name:'Выйти из аккаунта',exact:true}).first().click();await page.locator('[name=login]').fill('central-cashier');await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →',exact:true}).click();await page.locator('#content').waitFor();await nav().click();await page.locator(`[data-repair-open="${id}"]`).first().click();
 assert.equal(await page.getByRole('button',{name:'Изменить смету и мастера',exact:true}).count(),0,'The central cashier delivers agreed work without editing its cost');
 await page.getByRole('button',{name:'Выдать и принять оплату',exact:true}).click();await page.locator('dialog [name=payment]').selectOption('card');const deliveredResponse=page.waitForResponse(r=>r.url().endsWith('/api/repairs')&&r.request().method()==='POST');await page.getByRole('button',{name:'Выдать телефон и сохранить оплату',exact:true}).click();assert.equal((await deliveredResponse).status(),200);await page.locator('.repairs-heading .repairs-status-delivered').waitFor();
 assert.equal(app.store.read().balances[camera][1],1);assert.equal(app.store.read().balances[camera][0],0);assert.equal(app.store.read().repairs.find(job=>job.id===id).shop,1);assert.equal(app.store.read().documents.filter(d=>d.repair===id).length,1);assert.equal(app.store.read().documents.find(d=>d.repair===id).shop,1);
 await page.setViewportSize({width:1440,height:1000});await nav().click();await page.getByRole('heading',{name:'Ремонты телефонов',exact:true}).waitFor();assert.equal(await page.evaluate(()=>repairsSelected),null);
 assert.deepEqual(errors,[]);console.log('Repair usability passed: sidebar reset, numbered steps, stock warning, searched selected-only parts, direct stage actions, mobile and exactly-once delivery.');
} finally {await browser.close();await new Promise(r=>app.server.close(r));app.store.close();}
