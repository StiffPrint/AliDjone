// Two employees, one live session: notification polling and receiving without a reload.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {cashBalance} from '../lib/finance.mjs';
import {hashPassword} from '../server/auth.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5186',password='Transfer-notice-test-999!';
const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),s=structuredClone(before),admin=s.staff[0],run=body=>apply(s,body,admin);
const phone=run({action:'product',product:{name:'Телефон',barcode:'NOTICE-PHONE',kind:'phone',sell:10000,buy:null}}),caseId=run({action:'product',product:{name:'Чехол',barcode:'NOTICE-CASE',kind:'other',sell:1000,buy:null}});
const service=run({action:'product',product:{name:'Наклейка стекла',barcode:'NOTICE-SERVICE',kind:'service',sell:1000,buy:null,posFavorite:true}});
const receipt=run({action:'create',type:'receipt',shop:0});run({action:'line',id:receipt,product:phone,buy:5000});run({action:'scan',id:receipt,line:s.documents.at(-1).lines[0].id,serial:'NOTICE-SERIAL'});run({action:'line',id:receipt,product:caseId,quantity:3,buy:300});run({action:'post',id:receipt});
s.staff.push({id:'receiver',login:'receiver',name:'Получатель',role:'cashier',shop:1,active:1});
app.store.transaction(()=>app.store.save(before,s));app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword(password),'receiver');
await new Promise(r=>app.server.listen(5186,'127.0.0.1',r));const browser=await chromium.launch({headless:true});
async function login(account){const response=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({login:account,password})});assert.equal(response.status,200);const data=await response.json();return{cookie:response.headers.get('set-cookie').split(';')[0],csrf:data.csrf};}
async function action(actor,body){const r=await fetch(origin+'/api/action',{method:'POST',headers:{Origin:origin,Cookie:actor.cookie,'X-CSRF-Token':actor.csrf,'Content-Type':'application/json','Idempotency-Key':randomUUID()},body:JSON.stringify(body)});return{status:r.status,data:await r.json()};}
async function delayNextResponse(page,path,status){
 let signal,release;const ready=new Promise(resolve=>{signal=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 await page.route(url=>url.pathname===path,async route=>{const response=status?null:await route.fetch();signal();await gate;if(response)await route.fulfill({response});else await route.fulfill({status,contentType:'application/json',body:JSON.stringify({error:'Сессия истекла'})});},{times:1});
 return{ready,release};
}
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],postedRequests=[];page.on('pageerror',e=>errors.push(e.message));page.on('request',request=>{if(new URL(request.url()).pathname==='/api/action'&&request.method()==='POST'&&request.postDataJSON().action==='post')postedRequests.push(request.postDataJSON());});await page.clock.install();
 // Deferred modules may load after bootstrap has already received {user:null}.
 const delayedSafety=await delayNextResponse(page,'/data-safety.js'),delayedServices=await delayNextResponse(page,'/services-ui.js');
 const navigation=page.goto(origin);await page.locator('#login-form').waitFor();await page.waitForFunction(()=>session&&session.user===null);
 await Promise.all([delayedSafety.ready,delayedServices.ready]);delayedSafety.release();delayedServices.release();await navigation;assert.deepEqual(errors,[],'Deferred modules must tolerate an unauthenticated bootstrap session');
 await page.locator('[name=login]').fill('receiver');await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →'}).click();await page.getByRole('button',{name:'Входящие перемещения: 0',exact:true}).waitFor();
 await page.evaluate(id=>posAddProduct(id),service);await page.locator('#pos-tender').fill('1234');await page.locator('#pos-search').fill('Телефон');
 const owner=await login('admin'),receiver=await login('receiver');
 const transfer=(await action(owner,{action:'create',type:'transfer',shop:0,to:1})).data.result;
 assert.equal((await action(owner,{action:'serial_add',id:transfer,serial:'NOTICE-SERIAL'})).status,200);assert.equal((await action(owner,{action:'line',id:transfer,product:caseId,quantity:3})).status,200);assert.equal((await action(owner,{action:'post',id:transfer})).status,200);
 const sale=(await action(receiver,{action:'create',type:'sale',shop:1})).data.result;
 assert.equal((await action(receiver,{action:'serial_add',id:sale,serial:'NOTICE-SERIAL'})).status,400);
 await page.clock.fastForward(15050);await page.getByRole('button',{name:'Входящие перемещения: 1',exact:true}).waitFor();
 assert.equal(await page.locator('#pos-search').inputValue(),'Телефон','polling changed the search');assert.equal(await page.locator('#pos-tender').inputValue(),'1234','polling changed cash tender');assert.equal(await page.evaluate(()=>document.activeElement?.id),'pos-search','polling stole input focus');assert.equal(await page.locator('.pos-line').count(),1,'polling replaced the cart');
 const banner=page.locator('#transfer-notification-banner');assert.match(await banner.innerText(),/Островок.*Центральный/s);assert.match(await banner.innerText(),/4 шт/);
 mkdirSync('outputs/browser',{recursive:true});await page.screenshot({path:'outputs/browser/transfer-notifications-desktop.png',fullPage:true});
 // A slow inbox request must not pull the cashier away after they close it.
 await page.getByRole('button',{name:'Проверить и принять',exact:true}).click();const delayedState=await delayNextResponse(page,'/api/state');await page.evaluate(id=>{window.pendingIncoming=openIncomingTransfer(id);},transfer);await delayedState.ready;
 await page.locator('#close-dialog').click();await page.locator('#pos-tender').fill('5678');await page.locator('#pos-search').fill('Продолжаю продажу');delayedState.release();await page.evaluate(()=>window.pendingIncoming);
 assert.equal(await page.evaluate(()=>tab),'home','late inbox response changed the active workspace');assert.equal(await page.locator('#pos-search').inputValue(),'Продолжаю продажу');assert.equal(await page.locator('#pos-tender').inputValue(),'5678');assert.equal(await page.evaluate(()=>document.activeElement?.id),'pos-search');assert.equal(await page.locator('.pos-line').count(),1);
 await page.getByRole('button',{name:'Проверить и принять',exact:true}).click();await page.getByRole('button',{name:'Открыть и проверить товар',exact:true}).click();
 await page.getByRole('button',{name:'Подтвердить получение',exact:true}).click();await page.locator('dialog input[name=units]').check();await page.locator('dialog input[name=accepted]').fill('1');const acceptResponse=page.waitForResponse(r=>r.url().endsWith('/api/action')&&r.request().method()==='POST');await page.getByRole('button',{name:'Подтвердить приёмку',exact:true}).click();assert.equal((await acceptResponse).status(),200);
 await page.waitForFunction(()=>transferNoticeReport?.remainingUnits===2);
 assert.equal(app.store.read().documents.find(d=>d.id===transfer).status,'partial');assert.equal(app.store.read().balances[caseId][1],1);
 assert.equal((await action(receiver,{action:'serial_add',id:sale,serial:'NOTICE-SERIAL'})).status,200);assert.equal((await action(receiver,{action:'post',id:sale})).status,200);
 const doc=app.store.read().documents.find(d=>d.id===transfer);
 assert.equal((await action(owner,{action:'accept',id:transfer,lines:doc.lines.map(l=>({line:l.id,accepted:l.quantity,serial_ids:l.serial_ids}))})).status,200);
 await page.clock.fastForward(15050);await page.getByRole('button',{name:'Входящие перемещения: 0',exact:true}).waitFor();assert.equal(await banner.innerText(),'');
 await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'notification mobile overflow');
 mkdirSync('outputs/browser',{recursive:true});await page.screenshot({path:'outputs/browser/transfer-notifications-mobile.png',fullPage:true});assert.deepEqual(errors,[]);
 // A response from the old authenticated session must not log out a new one.
 const delayed401=await delayNextResponse(page,'/api/transfers/incoming',401);await page.evaluate(()=>{window.oldNoticeRequest=transferNotificationsRefresh();});await delayed401.ready;await page.evaluate(()=>logout());await page.locator('[name=login]').fill('admin');await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →'}).click();await page.getByRole('button',{name:'Входящие перемещения: 0',exact:true}).waitFor();delayed401.release();await page.evaluate(()=>window.oldNoticeRequest);
 assert.equal(await page.evaluate(()=>session?.user.role),'admin','old 401 logged out the new account');assert.equal(await page.locator('#login-form').count(),0);assert.deepEqual(errors,[]);
 // An administrator's late successful refresh must never restore their private
 // projection after another employee has signed in on this same device.
 const adminRefresh=await delayNextResponse(page,'/api/state');await page.evaluate(()=>{window.oldAdminRefresh=refresh();});await adminRefresh.ready;
 await page.evaluate(()=>logout());await page.locator('[name=login]').fill('receiver');await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →'}).click();await page.locator('#pos-search').waitFor();
 await page.locator('#pos-tender').fill('9012');await page.locator('#pos-search').fill('Новая сессия кассира');
 const newSessionView=await page.evaluate(()=>({user:data.user.id,role:data.user.role,draft:posDraft()?.id,quantity:posDraft()?.lines[0]?.quantity}));
 adminRefresh.release();await page.evaluate(()=>window.oldAdminRefresh);
 assert.deepEqual(await page.evaluate(()=>({user:data.user.id,role:data.user.role,draft:posDraft()?.id,quantity:posDraft()?.lines[0]?.quantity})),newSessionView);
 assert.equal(await page.evaluate(()=>session.user.role),'cashier','A late admin 200 must not change the new role');assert.equal(await page.evaluate(()=>data.products.some(product=>Object.hasOwn(product,'buy'))),false,'A late admin 200 must not expose purchase costs');
 assert.equal(await page.locator('#pos-tender').inputValue(),'9012');assert.equal(await page.locator('#pos-search').inputValue(),'Новая сессия кассира');
 // A refresh snapshot fetched before a cart mutation must not overwrite the
 // mutation's newer state or the payment/tender chosen by the cashier.
 await page.locator('#pos-tender').fill('3456');await page.locator('#pos-payment').selectOption('card');
 const draftId=await page.evaluate(()=>posDraft().id),quantityBefore=await page.evaluate(()=>posDraft().lines[0].quantity),stockBeforeRefresh=structuredClone(app.store.read().balances);
 const cartRefresh=await delayNextResponse(page,'/api/state');await page.evaluate(()=>{window.oldCartRefresh=refresh();});await cartRefresh.ready;
 await page.evaluate(id=>posAddProduct(id),service);await page.waitForFunction(expected=>!busy&&posDraft()?.lines[0]?.quantity===expected,quantityBefore+1);
 cartRefresh.release();await page.evaluate(()=>window.oldCartRefresh);
 assert.equal(await page.evaluate(()=>posDraft().lines[0].quantity),quantityBefore+1,'A late refresh rolled the cart back');assert.equal(await page.locator('#pos-payment').inputValue(),'card');assert.equal(await page.locator('#pos-tender').inputValue(),'3456');
 assert.equal(app.store.read().documents.find(document=>document.id===draftId).lines[0].quantity,quantityBefore+1);assert.deepEqual(app.store.read().balances,stockBeforeRefresh);
 // The same protection is essential after checkout: an old draft response must
 // not resurrect a completed receipt or a previous customer's tender.
 await page.locator('#pos-payment').selectOption('cash');
 const beforeCheckout=app.store.read(),cashBefore=cashBalance(beforeCheckout,1),salesBefore=beforeCheckout.documents.filter(document=>document.type==='sale'&&document.status==='posted').length;
 const total=beforeCheckout.documents.find(document=>document.id===draftId).lines.reduce((sum,line)=>sum+line.sell*line.quantity,0),postRequestsBefore=postedRequests.length;
 const checkoutRefresh=await delayNextResponse(page,'/api/state');await page.evaluate(()=>{window.oldCheckoutRefresh=refresh();});await checkoutRefresh.ready;
 await page.evaluate(()=>posCheckout());await page.waitForFunction(()=>!busy&&!posDraft());checkoutRefresh.release();await page.evaluate(()=>window.oldCheckoutRefresh);
 assert.equal(await page.evaluate(()=>Boolean(posDraft())),false,'An old refresh resurrected a completed draft');assert.equal(await page.locator('.pos-line').count(),0);assert.equal(await page.locator('#pos-tender').inputValue(),'');assert.equal(await page.locator('#pos-payment').inputValue(),'cash');
 const afterCheckout=app.store.read();assert.equal(afterCheckout.documents.find(document=>document.id===draftId).status,'posted');assert.equal(afterCheckout.documents.filter(document=>document.type==='sale'&&document.status==='posted').length,salesBefore+1);
 assert.equal(postedRequests.length,postRequestsBefore+1);assert.equal(cashBalance(afterCheckout,1),cashBefore+total);assert.deepEqual(afterCheckout.balances,stockBeforeRefresh);assert.deepEqual(errors,[]);
 console.log('Transfer notification browser passed: polling and cancelled inboxes preserve POS state; old-session 401/admin 200 cannot alter a new account; stale refreshes cannot roll back cart edits or checkout; deferred modules tolerate user=null; partial receipt and exactly-once cash remain correct.');
}finally{await browser.close();await new Promise(r=>app.server.close(r));app.store.close();}
