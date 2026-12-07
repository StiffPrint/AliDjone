// Twenty real synthetic cart positions, never the demo or production warehouse.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {cashBalance} from '../lib/finance.mjs';
import {hashPassword} from '../server/auth.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5193',password='Compact-POS-browser-999!';
const app=await createApp({database:':memory:',origin,adminLogin:'compact-admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0];
const cashier={id:'compact-cashier',login:'compact-cashier',name:'Кассир компактной кассы',role:'cashier',shop:0,active:1};state.staff.push(cashier);
const run=(body,actor=admin)=>apply(state,body,actor),products=[];
for(let index=0;index<20;index++){
 const name=(index<18?'Товар ':'Услуга ')+String(index+1).padStart(2,'0'),barcode='COMPACT-'+String(index+1).padStart(2,'0'),sell=1000+index*100;
 const id=run({action:'product',product:{name,barcode,kind:index<18?'other':'service',sell,buy:null,posFavorite:false}});products.push({id,name,barcode,sell});
}
const receipt=run({action:'create',type:'receipt',shop:0});for(const product of products.slice(0,18))run({action:'line',id:receipt,product:product.id,quantity:3,buy:200});run({action:'post',id:receipt});
const otherReceipt=run({action:'create',type:'receipt',shop:1});run({action:'line',id:otherReceipt,product:products[0].id,quantity:2,buy:300});run({action:'post',id:otherReceipt});
const transfer=run({action:'create',type:'transfer',shop:1,to:0});run({action:'line',id:transfer,product:products[0].id,quantity:2});run({action:'post',id:transfer});
const drafts={};for(const actor of [admin,cashier]){
 const id=run({action:'create',type:'sale',shop:0,payment:'cash'},actor);for(const product of products)run({action:'line',id,product:product.id,quantity:1},actor);drafts[actor.id]=id;
}
const total=products.reduce((sum,product)=>sum+product.sell,0);assert.equal(total,39000);
app.store.transaction(()=>app.store.save(before,state));app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword(password),cashier.id);
const initialStock=structuredClone(app.store.read().balances);
await new Promise(resolve=>app.server.listen(5193,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true});mkdirSync('outputs/browser',{recursive:true});
try{
 const errors=[],postedRequests=[];
 const page=await browser.newPage({viewport:{width:1440,height:900}});await page.emulateMedia({reducedMotion:'reduce'});page.on('pageerror',error=>errors.push(error.message));page.on('request',request=>{if(new URL(request.url()).pathname==='/api/action'&&request.method()==='POST'&&request.postDataJSON()?.action==='post')postedRequests.push(request.postDataJSON());});
 const login=async account=>{await page.goto(origin);await page.locator('[name=login]').fill(account);await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →',exact:true}).click();await page.locator('#content').waitFor();await page.evaluate(()=>go('pos'));await page.locator('.pos-shell .pos-cart-lines .pos-line').nth(19).waitFor({state:'attached'});};
 const numeric=async locator=>Number((await locator.innerText()).replace(/[^\d,.-]/g,'').replace(',','.'));
 const cart=()=>page.locator('.pos-cart-lines'),rows=()=>cart().locator('.pos-line'),checkout=()=>page.locator('#pos-checkout');
 const assertCart=async expected=>{
  assert.equal(await rows().count(),expected.length);assert.equal(await numeric(page.locator('.pos-checkout-panel .sale-total b')),expected.reduce((sum,product)=>sum+product.sell,0)/100);
  assert.match(await page.locator('.pos-cart-head').innerText(),new RegExp('\\b'+expected.length+'\\b'),'cart position count');
 };
 const assertInnerLastVisible=async()=>{
  await cart().focus();assert.equal(await page.evaluate(()=>document.activeElement?.classList.contains('pos-cart-lines')),true,'cart list is not keyboard focusable');await page.keyboard.press('End');await page.waitForFunction(()=>{const list=document.querySelector('.pos-cart-lines'),last=list.querySelector('.pos-line:last-child').getBoundingClientRect(),box=list.getBoundingClientRect();return list.scrollTop+list.clientHeight>=list.scrollHeight-1&&last.top>=box.top-1&&last.bottom<=box.bottom+1;});
  assert(await rows().last().evaluate(row=>{const box=row.getBoundingClientRect(),list=row.closest('.pos-cart-lines').getBoundingClientRect();return box.top>=list.top-1&&box.bottom<=list.bottom+1;}),'last cart position cannot be reached inside its list');
 };
 const assertDesktop=async(width,height)=>{
  await page.setViewportSize({width,height});
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  const layout=await page.evaluate(()=>{const list=document.querySelector('.pos-cart-lines'),footer=document.querySelector('.pos-checkout-panel'),button=document.querySelector('#pos-checkout'),total=document.querySelector('.pos-checkout-panel .sale-total');return {windowY:scrollY,viewport:innerHeight,list:list.getBoundingClientRect().toJSON(),footer:footer.getBoundingClientRect().toJSON(),button:button.getBoundingClientRect().toJSON(),total:total.getBoundingClientRect().toJSON(),client:list.clientHeight,scroll:list.scrollHeight,overflow:getComputedStyle(list).overflowY};});
  assert.equal(layout.windowY,0,`desktop page scrolled at ${width}×${height}`);assert(layout.scroll>layout.client+100,'twenty positions do not use inner scrolling');assert(['auto','scroll'].includes(layout.overflow),'cart list must scroll');
  assert(layout.list.height>80,'cart list lost its usable area');assert(layout.footer.top>=layout.list.bottom-1,'checkout footer covers the cart list');assert(layout.button.top>=0&&layout.button.bottom<=height+1,`checkout is outside ${width}×${height}: `+JSON.stringify(layout));assert(layout.total.top>=0&&layout.total.bottom<=height+1,'total is outside the viewport');
  const rowSizes=await rows().evaluateAll(nodes=>nodes.map(row=>({height:row.getBoundingClientRect().height,font:parseFloat(getComputedStyle(row.querySelector('b')).fontSize)})));
  assert(rowSizes.every(row=>row.height>=44&&row.height<=75),'short cart rows are not compact touch-sized rows');assert(rowSizes.every(row=>row.font>=16),'cart names became smaller than 16px');
  await assertInnerLastVisible();assert.equal(await page.evaluate(()=>scrollY),0,'keyboard cart scrolling moved the page');
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`desktop POS overflows ${width}px`);
 };
 const assertState=async(payment,tender)=>{assert.equal(await page.locator('#pos-payment').inputValue(),payment);assert.equal(await page.locator('#pos-tender').inputValue(),tender);await assertCart(products);};
 for(const [role,actor,account] of [['admin',admin,'compact-admin'],['cashier',cashier,'compact-cashier']]){
  await login(account);await assertCart(products);assert.equal(await page.locator('#pos-tender').inputValue(),'','another sale/account leaked cash tender');
  for(const [width,height] of [[1440,900],[1366,768]]){
   await assertDesktop(width,height);await page.locator('#toast').evaluate(toast=>toast.classList.remove('show'));await page.screenshot({path:`outputs/browser/pos-compact-${role}-${width}.png`,fullPage:false});
  }
  await page.setViewportSize({width:1440,height:900});await page.locator('#pos-tender').fill('1000');await page.locator('#pos-payment').selectOption('card');
  // Remove a visible middle position and re-add it by barcode without jumping to top.
  await cart().evaluate(list=>{list.scrollTop=300;});const scrollBefore=await cart().evaluate(list=>list.scrollTop),removed=products[8];
  await rows().filter({hasText:removed.name}).getByRole('button',{name:'Убрать '+removed.name,exact:true}).click();await page.waitForFunction(()=>!busy&&posDraft()?.lines.length===19);
  let scrollAfter=await cart().evaluate(list=>list.scrollTop);assert(scrollAfter>100&&Math.abs(scrollAfter-scrollBefore)<=75,'removing a position reset the cart scroll');assert.equal(await page.locator('#pos-payment').inputValue(),'card');assert.equal(await page.locator('#pos-tender').inputValue(),'1000');await assertCart(products.filter(product=>product.id!==removed.id));
  await page.locator('#pos-search').fill(removed.barcode);await page.locator('#pos-search').press('Enter');await page.waitForFunction(()=>!busy&&posDraft()?.lines.length===20);scrollAfter=await cart().evaluate(list=>list.scrollTop);assert(scrollAfter>100&&Math.abs(scrollAfter-scrollBefore)<=75,'adding a position reset the cart scroll');await assertState('card','1000');
  await page.locator('#pos-payment').selectOption('cash');await page.locator('#pos-search').fill('Не потерять поиск');await page.evaluate(()=>transferNotificationsRefresh());await assertState('cash','1000');assert.equal(await page.locator('#pos-search').inputValue(),'Не потерять поиск');assert.equal(await page.evaluate(()=>document.activeElement?.id),'pos-search','notification polling stole focus');
  const stockBefore=structuredClone(app.store.read().balances);
  const notice=page.locator('#transfer-notification-sidebar');await notice.waitFor({state:'visible'});assert.match(await notice.innerText(),/1/);await notice.getByRole('button').first().click();await page.locator('dialog[open]').getByRole('heading',{name:'Входящие перемещения',exact:true}).waitFor();await page.locator('#close-dialog').click();await assertState('cash','1000');assert.deepEqual(app.store.read().balances,stockBefore,'opening transfer notices accepted stock');assert.equal(app.store.read().documents.find(document=>document.id===transfer).status,'in_transit');
  await page.locator('#pos-search').fill('');await page.locator('#pos-search').press('Escape');
  for(const width of [768,390]){
   await page.setViewportSize({width,height:width===768?1024:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`POS overflows ${width}px`);await assertCart(products);await page.locator('#transfer-notification-bell button').click();await page.locator('dialog[open]').getByRole('heading',{name:'Входящие перемещения',exact:true}).waitFor();await page.locator('#close-dialog').click();await assertState('cash','1000');assert.deepEqual(app.store.read().balances,stockBefore,'mobile bell accepted incoming stock');
   await page.locator('#toast').evaluate(toast=>toast.classList.remove('show'));await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:`outputs/browser/pos-compact-${role}-${width}.png`,fullPage:false});await checkout().scrollIntoViewIfNeeded();
   const safe=await checkout().evaluate(button=>{const box=button.getBoundingClientRect(),list=document.querySelector('.pos-cart-lines').getBoundingClientRect(),footer=document.querySelector('.pos-checkout-panel').getBoundingClientRect();return box.top>=0&&box.bottom<=innerHeight+1&&footer.top>=list.bottom-1;});assert(safe,`checkout is covered or unreachable at ${width}px`);await page.screenshot({path:`outputs/browser/pos-compact-${role}-${width}-checkout.png`,fullPage:false});
  }
  await page.setViewportSize({width:1440,height:900});await page.evaluate(()=>window.scrollTo(0,0));await page.locator('#pos-payment').selectOption(role==='admin'?'cash':'card');await assertState(role==='admin'?'cash':'card','1000');
  const postCount=postedRequests.length;await checkout().dblclick();await page.waitForFunction(()=>!busy&&!posDraft()?.lines.length);assert.equal(postedRequests.length,postCount+1,'double click posted a sale more than once');
  const saved=app.store.read(),sale=saved.documents.find(document=>document.id===drafts[actor.id]);assert.equal(sale.status,'posted');assert.equal(sale.payment,role==='admin'?'cash':'card');assert.equal(sale.lines.length,20);assert.equal(sale.lines.reduce((sum,line)=>sum+line.sell*line.quantity,0),total);assert.equal(saved.documents.filter(document=>document.type==='sale'&&document.actor_id===actor.id&&document.status==='posted').length,1);assert.equal(await rows().count(),0);assert.equal(await page.locator('#pos-tender').inputValue(),'','completed sale leaked tender to the next customer');
  for(const product of products.slice(0,18))assert.equal(saved.balances[product.id][0],role==='admin'?2:1);assert.equal(cashBalance(saved,0),total,'card sale changed cash or cash checkout charged twice');
  await page.evaluate(()=>logout());await page.getByRole('heading',{name:'Вход в склад',exact:true}).waitFor();
 }
 assert.deepEqual(initialStock[products[0].id],[3,0,0]);assert.deepEqual(errors,[]);
 console.log('Compact POS browser passed: 20 readable rows, inner keyboard scrolling, visible desktop checkout, preserved scroll/payment/tender during mutations and polling, safe transfer notices, mobile/tablet layouts and exactly-once cash/card sales.');
}finally{await browser.close();await new Promise(resolve=>app.server.close(resolve));app.store.close();}
