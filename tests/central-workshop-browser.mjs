// Central workshop acceptance on synthetic in-memory stock and isolated sessions.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {cashBalance,cashChange} from '../lib/finance.mjs';
import {repairAction} from '../lib/repairs.mjs';
import {hashPassword} from '../server/auth.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5183',password='Central-workshop-browser-999!';
const app=await createApp({database:':memory:',origin,adminLogin:'workshop-admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0],run=body=>apply(state,body,admin);
const intake={id:'workshop-intake',login:'workshop-intake',name:'Сотрудник Островка',role:'manager',shop:0,active:1};
const technician={id:'workshop-technician',login:'workshop-technician',name:'Мастер Олег',role:'technician',shop:1,active:1};
const cashier={id:'workshop-cashier',login:'workshop-cashier',name:'Кассир Центрального',role:'cashier',shop:1,active:1};
state.staff.push(intake,technician,cashier);
const camera=run({action:'product',product:{brand:'FixParts',name:'Камера iPhone 13',barcode:'CENTRAL-CAMERA',kind:'other',sell:50000,buy:90000}});
const service=run({action:'product',product:{name:'Замена камеры',barcode:'CENTRAL-REPAIR-SERVICE',kind:'service',sell:90000,buy:null}});
for(const [shop,quantity,buy] of [[0,5,10000],[1,3,25000]]){
 const id=run({action:'create',type:'receipt',shop});run({action:'line',id,product:camera,quantity,buy});run({action:'post',id});
}
cashChange(state,{shop:1,type:'opening',amount:1000000,reason:'Синтетический размен Центрального'},admin);
const legacyId=repairAction(state,{action:'create',shop:0,customerName:'Старый клиент',device:'Прежний заказ Островка',issue:'Сохранить прежнюю область доступа'},admin);
app.store.transaction(()=>app.store.save(before,state));const encoded=await hashPassword(password);
for(const employee of [intake,technician,cashier])app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(encoded,employee.id);
await new Promise(resolve=>app.server.listen(5183,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true});mkdirSync('outputs/browser',{recursive:true});
try{
 const errors=[];
 const login=async account=>{const context=await browser.newContext({viewport:{width:1440,height:1050}}),page=await context.newPage();page.on('pageerror',error=>errors.push(error.message));await page.goto(origin);await page.locator('[name=login]').fill(account);await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →'}).click();await page.locator('#content').waitFor();return page;};
 const openBoard=async page=>{await page.evaluate(()=>go('repairs'));await page.locator('#repairs-search').waitFor();await page.waitForFunction(()=>window.scrollY===0,{},{timeout:3000});};
 const openJob=async(page,id)=>{await openBoard(page);const card=page.locator(`[data-repair-open="${id}"]`).first();await card.waitFor({state:'attached'});if(!await card.isVisible())await page.locator('.repairs-archive > summary').click();await card.click();await page.locator('.repairs-detail-layout').waitFor();await page.waitForFunction(()=>window.scrollY===0,{},{timeout:3000});};
 const repair=()=>app.store.read().repairs.find(job=>job.intakeShop===0);
 const status=async(page,value)=>page.locator(`.repairs-heading .repairs-status-${value}`).waitFor();
 const denied=async(page,path,body)=>page.evaluate(async({path,body})=>{
  const response=await fetch(path,{method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-CSRF-Token':session.csrf,'Idempotency-Key':crypto.randomUUID()}:{},body:body?JSON.stringify(body):undefined});return response.status;
 },{path,body});
 const originPage=await login(intake.login);await openBoard(originPage);
 assert.equal(await originPage.locator(`[data-repair-open="${legacyId}"]`).count(),1,'old point repair disappeared after enabling central routing');
 await originPage.locator('#content button[onclick="repairIntakeDialog()"] ').click();
 await originPage.locator('dialog [name=customerName]').fill('Клиент центральной мастерской');await originPage.locator('dialog [name=contact]').fill('79000000000');await originPage.locator('dialog [name=device]').fill('iPhone 13 · центральный маршрут');await originPage.locator('dialog [name=issue]').fill('Не работает основная камера');
 assert.equal(await originPage.locator('dialog select[name=shop]').inputValue(),'0');
 await originPage.locator('dialog [data-repair-create-request]').click();await originPage.locator('.repairs-detail-layout').waitFor();
 const id=repair().id;assert.equal(repair().shop,1);assert.equal(repair().workshopShop,1);assert.equal(repair().intakeShop,0);assert.equal(repair().approved,false);
 assert.equal(app.store.read().products.length,2,'customer phone became a catalog product');assert.equal(app.store.read().units.length,0,'customer phone became saleable stock');
 assert.equal(app.store.read().balances[camera][0],5);assert.equal(app.store.read().balances[camera][1],3);
 await originPage.locator('[data-repair-action=dispatch]').click();await originPage.waitForFunction(()=>repairsReport?.repairs.some(job=>job.custody==='in_transit'));
 assert.equal(repair().custody,'in_transit');
 const techPage=await login(technician.login);await openBoard(techPage);assert.equal(await techPage.locator(`[data-repair-open="${legacyId}"]`).count(),0,'old point repair was moved to the central queue');await openJob(techPage,id);
 // The technician receives a dedicated workspace without finance or staff controls.
 assert.equal(await techPage.locator('aside button[onclick="go(\'finance\')"]').count(),0);assert.equal(await techPage.locator('aside button[onclick="go(\'users\')"]').count(),0);assert.equal(await techPage.locator('aside button[onclick="go(\'admin\')"]').count(),0);
 for(const path of ['/api/users','/api/finance','/api/backup'])assert.equal(await denied(techPage,path),403,`technician access to ${path}`);
 assert.equal(await denied(techPage,'/api/action',{action:'create',type:'sale',shop:1}),403,'technician can create warehouse documents');
 assert.equal(await denied(techPage,'/api/cash',{shop:1,type:'deposit',amount:100,reason:'Forbidden synthetic operation'}),403,'technician can change cash');
 await techPage.locator('[data-repair-action=accept_workshop]').click();await techPage.waitForFunction(()=>repairsReport?.repairs.some(job=>job.custody==='workshop'));
 assert.equal(repair().custody,'workshop');
 await techPage.getByRole('button',{name:'Начать диагностику',exact:true}).click();await status(techPage,'diagnosing');
 await techPage.locator('button[onclick="repairEstimateDialog()"] ').first().click();
 await techPage.locator('dialog [name=serviceProduct]').selectOption(service);await techPage.locator('dialog [name=quote]').fill('1500');await techPage.locator('dialog [name=externalCost]').fill('200');await techPage.locator('dialog [name=laborCost]').fill('300');
 await techPage.locator('#repair-part-search').fill('Камера');await techPage.locator(`dialog [data-add-part="${camera}"]`).click();await techPage.locator(`dialog [data-repair-part="${camera}"]`).fill('1');
 assert.equal(await techPage.locator('dialog [name=approved]').count(),0,'technician can approve their own quote');
 await techPage.locator('dialog button[type=submit][data-repairs-save]').click();await techPage.locator('dialog[open]').waitFor({state:'hidden'});
 assert.equal(repair().quote,150000);assert.equal(repair().externalCost,20000);assert.equal(repair().laborCost,30000);assert.equal(repair().approved,false);
 const techView=await techPage.evaluate(id=>repairsReport.repairs.find(job=>job.id===id),id);assert.equal(techView.externalCost,20000);assert.equal(techView.laborCost,30000);for(const field of ['stockCost','totalCost','grossProfit','estimatedStockCost','estimatedTotalCost','estimatedGrossProfit'])assert(!Object.hasOwn(techView,field),`technician sees private ${field}`);
 assert.equal(await denied(techPage,'/api/repairs',{action:'update',id,approved:true}),403);assert.equal(await denied(techPage,'/api/repairs',{action:'deliver',id,payment:'cash'}),403);
 assert([400,403].includes(await denied(techPage,'/api/repairs',{action:'status',id,status:'in_progress'})),'technician bypassed quote approval');assert.equal(repair().status,'awaiting_approval');
 assert.equal(await techPage.getByRole('button',{name:'Начать ремонт',exact:true}).count(),0,'work starts without privileged approval');
 await openJob(originPage,id);assert.equal(await originPage.locator('button[onclick="repairEstimateDialog()"] ').count(),0);assert.equal(await originPage.locator('.repairs-costs').count(),0);assert.equal(await originPage.locator('[data-repair-action=approve]').count(),0);
 const intakeView=await originPage.evaluate(id=>repairsReport.repairs.find(job=>job.id===id),id);assert.equal(intakeView.quote,150000);assert.equal(intakeView.canEditEstimate,false);assert.equal(intakeView.canDeliver,false);assert.equal(intakeView.canEditIntake,false);assert.deepEqual(intakeView.allowedStatuses,[]);for(const field of ['externalCost','laborCost','stockCost','totalCost','grossProfit','estimatedStockCost','estimatedTotalCost','estimatedGrossProfit'])assert(!Object.hasOwn(intakeView,field),`origin sees private ${field}`);
 assert.match(await originPage.locator('#content').innerText(),/1\s*500\s*₽/);assert.equal(await denied(originPage,'/api/repairs',{action:'update',id,approved:true}),403);
 const adminPage=await login('workshop-admin');await openJob(adminPage,id);
 const estimate=await adminPage.evaluate(id=>repairsReport.repairs.find(job=>job.id===id),id);assert.equal(estimate.estimatedStockCost,25000,'estimate used the intake point cost');assert.equal(estimate.estimatedTotalCost,75000);assert.equal(estimate.estimatedGrossProfit,75000);
 await adminPage.locator('[data-repair-action=approve]').click();await adminPage.waitForFunction(()=>repairsReport?.repairs.some(job=>job.approved));assert.equal(repair().approved,true);
 await openJob(techPage,id);await techPage.getByRole('button',{name:'Начать ремонт',exact:true}).click();await status(techPage,'in_progress');await techPage.getByRole('button',{name:'Работа закончена · готов к выдаче',exact:true}).click();await status(techPage,'ready');
 assert.equal(app.store.read().balances[camera][0],5);assert.equal(app.store.read().balances[camera][1],3,'parts consumed before customer delivery');assert.equal(await techPage.getByRole('button',{name:'Выдать и принять оплату',exact:true}).count(),0);
 for(const width of [1440,768,390]){
  await techPage.setViewportSize({width,height:width===1440?1050:900});await openJob(techPage,id);assert(await techPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`workshop detail overflows ${width}px`);
  assert(await techPage.locator('.repair-route').evaluate(route=>{const badge=route.querySelector('.repair-route-status').getBoundingClientRect();return [...route.querySelectorAll('.repair-route-points > span')].every(point=>{const box=point.getBoundingClientRect();return box.right<=badge.left||box.left>=badge.right||box.bottom<=badge.top||box.top>=badge.bottom;});}),`custody badge overlaps route points at ${width}px`);
  assert(await techPage.locator('.repairs-costs dd').evaluateAll(values=>values.every(value=>{const range=document.createRange();range.selectNodeContents(value);return new Set([...range.getClientRects()].filter(rect=>rect.width>0).map(rect=>Math.round(rect.top))).size<=1;})),`currency wraps in the technician proposal at ${width}px`);
  await techPage.locator('#toast').evaluate(toast=>toast.classList.remove('show'));await techPage.screenshot({path:`outputs/browser/central-workshop-detail-${width}.png`,fullPage:true});
  await openBoard(techPage);assert(await techPage.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`workshop board overflows ${width}px`);await techPage.locator('#toast').evaluate(toast=>toast.classList.remove('show'));await techPage.screenshot({path:`outputs/browser/central-workshop-board-${width}.png`,fullPage:true});
 }
 const centralPage=await login(cashier.login);await openJob(centralPage,id);assert.equal(await centralPage.locator('.repairs-costs').count(),0);
 const cashBefore=cashBalance(app.store.read(),1);assert.equal(cashBefore,1000000,'proposing costs or forbidden technician actions changed cash');await centralPage.getByRole('button',{name:'Выдать и принять оплату',exact:true}).click();await centralPage.locator('dialog [name=payment]').selectOption('cash');await centralPage.locator('dialog button[type=submit][data-repairs-save]').click();await status(centralPage,'delivered');
 const completed=app.store.read(),sales=completed.documents.filter(document=>document.type==='sale'&&document.status==='posted');assert.equal(sales.length,1);assert.equal(sales[0].shop,1);assert.equal(sales[0].payment,'cash');assert.equal(completed.balances[camera][0],5);assert.equal(completed.balances[camera][1],2);assert.equal(repair().custody,'customer');assert.equal(repair().totalCost,75000);assert.equal(repair().grossProfit,75000);assert.equal(cashBalance(completed,0),0);assert.equal(cashBalance(completed,1),cashBefore+150000);
 await centralPage.evaluate(id=>api('/api/repairs',{action:'deliver',id,payment:'cash'}),id);assert.equal(app.store.read().documents.filter(document=>document.type==='sale').length,1);assert.equal(app.store.read().balances[camera][1],2);assert.equal(cashBalance(app.store.read(),1),cashBefore+150000,'repeat delivery duplicated payment');
 await openJob(originPage,id);await status(originPage,'delivered');assert.equal(await originPage.getByRole('button',{name:'Выдать и принять оплату',exact:true}).count(),0);assert.equal(await originPage.locator('.repairs-costs').count(),0);
 await openJob(techPage,id);await status(techPage,'delivered');assert.equal(await techPage.getByRole('button',{name:'Открыть продажу при выдаче →',exact:true}).count(),0,'technician can open the financial sale');
 assert.deepEqual(errors,[]);
 console.log('Central workshop browser passed: preserved legacy scope, origin request and dispatch, technician custody/estimate with restricted permissions, privileged approval, central stock/cost/cash delivery exactly once, origin privacy and 390/768/1440 layouts.');
}finally{await browser.close();await new Promise(resolve=>app.server.close(resolve));app.store.close();}
