// Real UI repair lifecycle, entirely synthetic in-memory stock and accounts.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {hashPassword} from '../server/auth.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const password='Repair-Browser-Password-934!',origin='http://127.0.0.1:5192';
const app=await createApp({database:':memory:',origin,adminLogin:'repair-admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0],run=body=>apply(state,body,admin);
const service=run({action:'product',product:{name:'Замена камеры',brand:'',sku:'REPAIR-CAMERA',barcode:'SERVICE-CAMERA',kind:'service',sell:350000,buy:null}});
const camera=run({action:'product',product:{name:'Камера iPhone 13',brand:'Apple',sku:'CAMERA-13',barcode:'CAMERA-13',kind:'other',sell:100000,buy:90000}});
const receipt=run({action:'create',type:'receipt',shop:1});run({action:'line',id:receipt,product:camera,quantity:2,buy:50000});run({action:'post',id:receipt});
state.staff.push({id:'repair-cashier',login:'repair-cashier',name:'Кассир Центрального',role:'cashier',shop:1,active:1});
app.store.transaction(()=>app.store.save(before,state));app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword(password),'repair-cashier');
await new Promise(r=>app.server.listen(5192,'127.0.0.1',r));const browser=await chromium.launch({headless:true});
try {
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 const login=async name=>{await page.goto(origin);await page.locator('[name=login]').fill(name);await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →'}).click();await page.locator('button[onclick="go(\'repairs\')"]').first().click();await page.getByRole('heading',{name:'Ремонты телефонов',exact:true}).waitFor();};
 await login('repair-admin');
 await page.getByRole('button',{name:'＋ Принять телефон',exact:true}).click();
 await page.locator('dialog [name=customerName]').fill('Тестовый клиент');await page.locator('dialog [name=contact]').fill('+7 900 000-00-00');await page.locator('dialog [name=device]').fill('iPhone 13');await page.locator('dialog [name=serial]').fill('REPAIR-CAMERA-001');await page.locator('dialog [name=issue]').fill('Не работает основная камера, заменить модуль');
 await page.locator('dialog [name=shop]').selectOption('0');
 const intakeValidity=await page.locator('dialog form').evaluate(form=>({valid:form.checkValidity(),invalid:[...form.elements].filter(e=>e.validity&&!e.validity.valid).map(e=>({name:e.name,value:e.value,message:e.validationMessage})),phone:form.elements.contact.value}));assert.equal(intakeValidity.valid,true,JSON.stringify({intakeValidity,errors}));
 const createdResponse=page.waitForResponse(r=>r.url().endsWith('/api/repairs')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'Создать заказ',exact:true}).click();const created=await createdResponse;assert.equal(created.status(),200,await created.text());
 await page.getByRole('heading',{name:'iPhone 13',exact:true}).waitFor({timeout:10000}).catch(async error=>{console.log('Repair create diagnostic:',await page.locator('#toast').innerText(),await page.locator('#content').innerText());throw error;});
 const routedId=app.store.read().repairs[0].id;
 assert.deepEqual({intake:app.store.read().repairs[0].intakeShop,workshop:app.store.read().repairs[0].shop,custody:app.store.read().repairs[0].custody},{intake:0,workshop:1,custody:'intake'});
 assert.equal(await page.getByRole('button',{name:'Изменить смету и мастера',exact:true}).count(),0,'An intake desk must not start work before the workshop receives the phone');
 for(const [action,custody]of [['dispatch','in_transit'],['accept_workshop','workshop']]){
  await page.locator(`[data-repair-action="${action}"]`).click();await page.waitForFunction(({id,custody})=>repairsReport?.repairs.find(job=>job.id===id)?.custody===custody,{id:routedId,custody});
 }
 await page.getByRole('button',{name:'Изменить смету и мастера',exact:true}).click();
 await page.locator('dialog [name=technician]').fill('Мастер Сергей');await page.locator('dialog [name=serviceProduct]').selectOption(service);await page.locator('dialog [name=quote]').fill('3500');await page.locator('dialog [name=externalCost]').fill('200');await page.locator('dialog [name=laborCost]').fill('300');await page.locator('#repair-part-search').fill('Камера');await page.locator(`dialog [data-add-part="${camera}"]`).click();await page.locator(`dialog [data-repair-part="${camera}"]`).fill('1');await page.locator('dialog [name=approved]').check();
 const validity=await page.locator('dialog form').evaluate(form=>({valid:form.checkValidity(),invalid:[...form.elements].filter(e=>e.validity&&!e.validity.valid).map(e=>({name:e.name,message:e.validationMessage})),quote:new FormData(form).get('quote')}));assert.equal(validity.valid,true,JSON.stringify(validity));assert.equal(validity.quote,'3500');
 const estimateResponse=page.waitForResponse(r=>r.url().endsWith('/api/repairs')&&r.request().method()==='POST');
 await page.getByRole('button',{name:'Сохранить смету',exact:true}).click();const estimate=await estimateResponse;assert.equal(estimate.status(),200,await estimate.text());await page.locator('.repairs-approved').waitFor();
 const setStatus=async status=>{await page.locator('#repair-next-status').selectOption(status);const response=page.waitForResponse(r=>r.url().endsWith('/api/repairs')&&r.request().method()==='POST');await page.getByRole('button',{name:'Обновить статус',exact:true}).click();assert.equal((await response).status(),200);await page.locator(`.repairs-heading .repairs-status-${status}`).waitFor();};
 await setStatus('diagnosing');await setStatus('in_progress');await setStatus('ready');
 mkdirSync('outputs/browser',{recursive:true});await page.screenshot({path:'outputs/browser/repair-detail-desktop.png',fullPage:true});
 await page.setViewportSize({width:390,height:844});await page.screenshot({path:'outputs/browser/repair-detail-mobile.png',fullPage:true});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'repair mobile overflow');
 const job=app.store.read().repairs[0];assert.equal(job.quote,350000);assert.equal(app.store.read().balances[camera][1],2,'parts are not consumed before delivery');assert.equal(app.store.read().balances[camera][0],0);
 await page.setViewportSize({width:1440,height:1000});
 await page.getByRole('button',{name:'Изменить смету и мастера',exact:true}).click();
 await page.evaluate(async()=>{await api('/api/logout',{});try{await api('/api/repairs');}catch{}});
 await page.getByRole('heading',{name:'Вход в склад'}).waitFor();assert.equal(await page.evaluate(()=>repairsReport),null);
 assert.equal(await page.locator('dialog').evaluate(dialog=>dialog.open),false);assert.equal(await page.locator('#form').innerHTML(),'');
 await page.setViewportSize({width:1440,height:1000});await login('repair-cashier');
 await page.locator(`[data-repair-open="${job.id}"]`).first().click();assert.equal(await page.locator('.repairs-costs').count(),0);assert.equal(await page.getByRole('button',{name:'Изменить смету и мастера',exact:true}).count(),0);
 await page.getByRole('button',{name:'Выдать и принять оплату',exact:true}).click();await page.locator('dialog [name=payment]').selectOption('card');await page.getByRole('button',{name:'Выдать телефон и сохранить оплату',exact:true}).click();await page.locator('.repairs-heading .repairs-status-delivered').waitFor();
 const completed=app.store.read(),done=completed.repairs.find(r=>r.id===job.id);assert.equal(completed.balances[camera][1],1);assert.equal(completed.balances[camera][0],0);assert.equal(done.shop,1);assert.equal(done.intakeShop,0);assert.equal(done.custody,'customer');assert.equal(done.status,'delivered');assert.equal(done.totalCost,100000);assert.equal(done.grossProfit,250000);assert.equal(completed.documents.filter(d=>d.type==='sale').length,1);assert.equal(completed.documents.find(d=>d.type==='sale').shop,1);
 await page.evaluate(id=>api('/api/repairs',{action:'deliver',id,payment:'card'}),job.id);assert.equal(app.store.read().documents.filter(d=>d.type==='sale').length,1,'repeat delivery created a duplicate charge');assert.equal(app.store.read().balances[camera][1],1);
 const response=await page.evaluate(()=>api('/api/repairs'));const exposed=response.repairs.find(r=>r.id===job.id)||response.repairs[0];for(const key of ['externalCost','laborCost','stockCost','totalCost','grossProfit','deliveryGrossProfit','estimatedStockCost','estimatedTotalCost','estimatedGrossProfit','paidDirectCost','unpaidDirectCost'])assert.ok(!(key in exposed),'cashier cost leak '+key);
 assert.deepEqual(errors,[]);console.log('Repair browser passed: intake, agreed quote, stock/external/labor costs, stages, cashier privacy, mobile layout, card delivery and exactly-once stock/revenue.');
} finally {await browser.close();await new Promise(r=>app.server.close(r));app.store.close();}
