// Disposable file database only: exercises the actual browser and backup files,
// including a committed mutation whose two HTTP responses are deliberately lost.
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,mkdirSync,readdirSync,existsSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server/server.mjs';
import {Store} from '../server/store.mjs';
import {inspectDatabase} from '../server/database-safety.mjs';
import {hashPassword} from '../server/auth.mjs';
import {apply} from '../lib/warehouse.mjs';
import {repairAction} from '../lib/repairs.mjs';
import {cashBalance,finance} from '../lib/finance.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const directory=mkdtempSync(join(tmpdir(),'alidjone-readiness-browser-'));
const database=join(directory,'database','working.sqlite'),backupDirectory=join(directory,'external-backups');
const origin='http://127.0.0.1:5184',password='Operations-readiness-test-999!';
const app=await createApp({database,backupDirectory,origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null,autoBackup:{changeDelayMs:100}});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0],run=body=>apply(state,body,admin);
const goods=run({action:'product',product:{name:'Камера проверочная',barcode:'READINESS-PART',kind:'other',sell:4000,buy:90000}});
const service=run({action:'product',product:{name:'Проверочный ремонт камеры',barcode:'READINESS-SERVICE',kind:'service',sell:10000,buy:null}});
const receipt=run({action:'create',type:'receipt',shop:0});run({action:'line',id:receipt,product:goods,quantity:3,buy:2000});run({action:'post',id:receipt});
const repair=repairAction(state,{action:'create',shop:0,customerName:'Тестовый клиент',device:'Проверочный iPhone 13',issue:'Замена проверочной камеры'},admin);
repairAction(state,{action:'update',id:repair,quote:10000,serviceProduct:service,parts:[{product:goods,quantity:1}],externalCost:500,laborCost:1000,approved:true},admin);
for(const status of ['diagnosing','in_progress','ready'])repairAction(state,{action:'status',id:repair,status},admin);
repairAction(state,{action:'deliver',id:repair,payment:'cash'},admin);
state.staff.push({id:'readiness-cashier',login:'cashier',name:'Проверочный кассир',role:'cashier',shop:0,active:1});
app.store.transaction(()=>app.store.save(before,state));app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword(password),'readiness-cashier');app.backups.markDirty();
await new Promise(resolve=>app.server.listen(5184,'127.0.0.1',resolve));const browser=await chromium.launch({headless:true});
const until=async(condition,message)=>{const end=Date.now()+10000;while(!condition()){if(Date.now()>end)throw Error(message);await new Promise(resolve=>setTimeout(resolve,25));}};
mkdirSync('outputs/browser',{recursive:true});

try {
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
 page.on('pageerror',error=>errors.push(error.message));
 const nav=async value=>page.locator(`aside button[onclick="go('${value}')"]`).click();
 const login=async(name,visit=true)=>{if(visit)await page.goto(origin);await page.locator('[name=login]').fill(name);await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →',exact:true}).click();await page.locator('#content').waitFor();};
 const logout=async()=>{await page.getByRole('button',{name:'Выйти из аккаунта',exact:true}).first().click();await page.locator('#login-form').waitFor();};
 const openRepair=async()=>{await nav('repairs');await page.locator('#repairs-status-filter').selectOption('delivered');await page.locator(`[data-repair-open="${repair}"]`).click();await page.getByRole('heading',{name:'Проверочный iPhone 13',exact:true}).waitFor();};
 const assertSafeCashier=value=>{if(!value||typeof value!=='object')return;for(const [key,item]of Object.entries(value)){assert(!['externalCost','laborCost','stockCost','totalCost','grossProfit','paidDirectCost','unpaidDirectCost','knownCost','profit'].includes(key),'Cost leaked to cashier: '+key);assertSafeCashier(item);}};

 await until(()=>app.backups.status().latest?.reason==='changes'&&!app.backups.status().running,'Seed changes were not automatically backed up');
 const automatic=app.backups.status().latest;assert.equal(automatic.verified,true);assert(existsSync(join(backupDirectory,automatic.filename)));assert.equal(inspectDatabase(join(backupDirectory,automatic.filename)).counts.repairs,1);
 await login('admin');await nav('admin');await page.locator('#data-safety-status .data-safety-state.is-good').waitFor();
 await page.locator('#data-safety-status').getByText('Отдельно от кода сайта',{exact:true}).waitFor();
 const manual=page.waitForResponse(response=>response.url().endsWith('/api/backups/run'));
 await page.getByRole('button',{name:'Создать копию сейчас',exact:true}).click();assert.equal((await manual).status(),200);
 await page.getByText('Полная копия создана и проверена',{exact:true}).waitFor();assert.equal(app.backups.status().latest.reason,'manual');
 assert(existsSync(join(backupDirectory,app.backups.status().latest.filename)));
 await page.screenshot({path:'outputs/browser/operations-data-safety-admin.png',fullPage:true});

 await openRepair();const summary=page.locator('.repair-payment-summary');await summary.getByText('Осталось выплатить:',{exact:false}).waitFor();
 const originalProfit=finance(app.store.read(),admin).shops[0].profit,originalCash=cashBalance(app.store.read(),0);assert.equal(originalProfit,6500);assert.equal(originalCash,10000);
 await page.getByRole('button',{name:'Оплатить затраты ремонта',exact:true}).click();await page.locator('#form [name=amount]').fill('5');
 const paymentRequests=[],lostResponses=[];
 await page.route('**/api/cash',async route=>{
  const body=route.request().postDataJSON();if(body.type!=='repair_payment'){await route.continue();return;}
  paymentRequests.push({key:route.request().headers()['idempotency-key'],body});
  if(paymentRequests.length<=2){const response=await route.fetch();lostResponses.push(response.status());await route.abort('failed');}
  else await route.continue();
 });
 await page.getByRole('button',{name:'Сохранить выплату',exact:true}).click();
 await until(()=>lostResponses.length===2,'The client did not retry the lost mutation response');await page.waitForFunction(()=>!repairsSaving&&!busy);
 assert.deepEqual(lostResponses,[200,200]);assert.equal(paymentRequests[0].key,paymentRequests[1].key);
 assert.equal(app.store.read().cash.filter(entry=>entry.type==='repair_payment').length,1);assert.equal(cashBalance(app.store.read(),0),9500);
 assert.equal(finance(app.store.read(),admin).shops[0].profit,originalProfit);
 // The UI has not received confirmation; clicking the same form again must
 // confirm the first commit rather than silently paying another five rubles.
 await page.getByRole('button',{name:'Сохранить выплату',exact:true}).click();await page.waitForFunction(()=>!document.querySelector('#dialog').open);
 await summary.waitFor();assert.equal(paymentRequests.length,3);assert.equal(new Set(paymentRequests.map(request=>request.key)).size,1,'Manual retry after a transport failure must reuse the pending operation key');
 assert.equal(app.store.read().cash.filter(entry=>entry.type==='repair_payment').length,1);assert.equal(cashBalance(app.store.read(),0),9500);assert.equal(finance(app.store.read(),admin).shops[0].profit,originalProfit);
 assert.match(await summary.innerText(),/Оплачено из кассы:\s*5\s*₽/);assert.match(await summary.innerText(),/Осталось выплатить:\s*10\s*₽/);
 await page.unroute('**/api/cash');await page.screenshot({path:'outputs/browser/operations-repair-settlement.png',fullPage:true});
 await logout();await login('cashier',false);await openRepair();
 assert.equal(await page.locator('.repair-payment-summary').count(),0);assert.equal(await page.getByRole('button',{name:'Оплатить затраты ремонта',exact:true}).count(),0);
 assertSafeCashier(await page.evaluate(()=>repairsReport));await nav('finance');await page.getByRole('heading',{name:'Касса · Магазин 1',exact:true}).waitFor();
 const cashierFinance=await page.evaluate(()=>api('/api/finance?shop=0'));assertSafeCashier(cashierFinance);assert(cashierFinance.entries.every(entry=>entry.type!=='repair_payment'));
 assert.equal(await page.getByText('Выплата затрат ремонта',{exact:false}).count(),0);

 await logout();await login('admin',false);await nav('admin');await page.locator('#data-safety-status .data-safety-state.is-good').waitFor();
 await until(()=>!app.backups.status().running,'A backup was still running before export');
 const saved=app.store.read(),downloadEvent=page.waitForEvent('download');await page.getByRole('link',{name:'Скачать полную копию',exact:true}).click();const download=await downloadEvent;
 const downloaded=join(directory,'downloaded.sqlite');await download.saveAs(downloaded);assert(statSync(downloaded).size>0);assert.equal(inspectDatabase(downloaded).counts.cash,1);
 await nav('products');await page.getByRole('button',{name:'＋ Создать позицию',exact:true}).click();
 await page.locator('#form [name=name]').fill('Временная карточка после копии');await page.locator('#form [name=barcode]').fill('READINESS-AFTER-SNAPSHOT');await page.locator('#form [name=sell]').fill('100');
 await page.getByRole('button',{name:'Сохранить позицию',exact:true}).click();await page.locator('#form').getByRole('heading',{name:'Временная карточка после копии',exact:true}).waitFor();await page.locator('#close-dialog').click();
 const beforeRestore=app.store.read();assert.equal(beforeRestore.products.length,saved.products.length+1);
 await until(()=>!app.backups.status().running&&inspectDatabase(join(backupDirectory,app.backups.status().latest.filename)).counts.products===beforeRestore.products.length,'The new dummy card was not included in an automatic snapshot');
 await nav('admin');await page.getByRole('button',{name:'Восстановить из копии',exact:true}).click();await page.locator('#form [name=backup]').setInputFiles(downloaded);
 const uploadRequest=page.waitForRequest(request=>request.url().endsWith('/api/backup/upload')),uploadResponse=page.waitForResponse(response=>response.url().endsWith('/api/backup/upload'));
 await page.getByRole('button',{name:'Проверить копию',exact:true}).click();assert.equal((await uploadResponse).status(),200);
 const uploaded=await uploadRequest;assert.equal(uploaded.method(),'POST');assert.equal(uploaded.headers()['content-type'],'application/vnd.sqlite3');
 await page.getByRole('heading',{name:'Копия проверена',exact:true}).waitFor();await page.locator('#form [name=password]').fill(password);await page.locator('#form [name=confirmation]').fill('ВОССТАНОВИТЬ');
 const restored=page.waitForResponse(response=>response.url().endsWith('/api/backup/restore'));await page.getByRole('button',{name:'Заменить базу данными копии',exact:true}).click();assert.equal((await restored).status(),200);
 await page.getByRole('heading',{name:'Вход в склад',exact:true}).waitFor();assert.deepEqual(app.store.read(),saved);
 const safetyFile=readdirSync(backupDirectory).find(name=>name.startsWith('before-restore-'));assert(safetyFile,'Restore must retain the newer data separately');
 const safety=new Store(join(backupDirectory,safetyFile));try{assert.deepEqual(safety.read(),beforeRestore);}finally{safety.close();}
 await login('admin',false);await nav('admin');await page.locator('#data-safety-status .data-safety-state.is-good').waitFor();
 await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'Data-safety administration overflows mobile');
 await page.screenshot({path:'outputs/browser/operations-data-safety-mobile.png',fullPage:true});
 assert.deepEqual(errors,[]);
 console.log('Operations readiness browser passed: verified automatic/manual backups, repair settlement with lost-response retry, private cashier view, binary upload restore, preserved safety snapshot and mobile.');
} finally {await browser.close();await app.backups.stop();await new Promise(resolve=>app.server.close(resolve));app.store.close();rmSync(directory,{recursive:true,force:true});}
