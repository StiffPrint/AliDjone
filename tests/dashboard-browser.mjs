// Fresh synthetic warehouse only. This scenario never opens a local or live database.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {cashChange,finance} from '../lib/finance.mjs';
import {hashPassword} from '../server/auth.mjs';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5185',password='Dashboard-browser-password-999!';
const app=await createApp({database:':memory:',origin,adminLogin:'dashboard-admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0],run=body=>apply(state,body,admin);
const manager={id:'dashboard-manager',login:'dashboard-manager',name:'Менеджер Центрального',role:'manager',shop:1,active:1};
const cashier={id:'dashboard-cashier',login:'dashboard-cashier',name:'Кассир Островка',role:'cashier',shop:0,active:1};
state.staff.push(manager,cashier);
const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date());
const yesterdayDate=new Date(today+'T12:00:00Z');yesterdayDate.setUTCDate(yesterdayDate.getUTCDate()-1);const yesterday=yesterdayDate.toISOString().slice(0,10);
const at=day=>day+'T10:00:00Z';
const phone=run({action:'product',product:{brand:'Samsung',name:'Телефон рабочего стола',barcode:'DASH-PHONE',kind:'phone',sell:100000,buy:null}});
const goods=run({action:'product',product:{brand:'Baseus',name:'Чехол рабочего стола',barcode:'DASH-GOODS',kind:'other',sell:2000,buy:null}});
const service=run({action:'product',product:{name:'Наклейка стекла',barcode:'DASH-SERVICE',kind:'service',sell:3000,buy:null,posFavorite:true}});
for(const [shop,quantity,serials] of [[0,10,['DASH-0-A','DASH-0-B']],[1,6,['DASH-1-A']],[2,4,[]]]){
 const id=run({action:'create',type:'receipt',shop});
 if(serials.length){run({action:'line',id,product:phone,buy:60000});const line=state.documents.at(-1).lines[0].id;for(const serial of serials)run({action:'scan',id,line,serial});}
 run({action:'line',id,product:goods,quantity,buy:500});run({action:'post',id});
}
for(const [shop,amount] of [[0,100000],[1,50000],[2,30000]]){
 cashChange(state,{shop,type:'opening',amount,reason:'Синтетический размен'},admin);state.cash.at(-1).at=at(yesterday);
}
function sell(shop,payment,lines,day=today){
 const id=run({action:'create',type:'sale',shop,payment});
 for(const line of lines)run(line.serial?{action:'serial_add',id,serial:line.serial}:{action:'line',id,product:line.product,quantity:line.quantity??1});
 run({action:'post',id});state.documents.find(d=>d.id===id).posted=at(day);return id;
}
sell(0,'card',[{serial:'DASH-0-A'}]);
const goodsSale=sell(0,'cash',[{product:goods,quantity:2}]);
const serviceSale=sell(0,'cash',[{product:service,quantity:2}]);
sell(1,'cash',[{product:goods},{product:service}]);
sell(2,'cash',[{product:goods}],yesterday);
for(const [sale,product] of [[goodsSale,goods],[serviceSale,service]]){
 const id=run({action:'create',type:'customer_return',shop:0,sale});
 run({action:'line',id,product,quantity:1,sale_line:state.documents.find(d=>d.id===sale).lines.find(l=>l.product===product).id});
 run({action:'post',id});state.documents.find(d=>d.id===id).posted=at(today);
}
cashChange(state,{shop:0,type:'expense',amount:1000,reason:'Синтетический расход'},admin);state.cash.at(-1).at=at(today);
cashChange(state,{shop:0,to:1,type:'transfer',amount:5000,reason:'Синтетическая передача размена'},admin);state.cash.at(-1).at=at(today);
const transfer=run({action:'create',type:'transfer',shop:0,to:2});run({action:'line',id:transfer,product:goods,quantity:2});run({action:'post',id:transfer});
const expected=finance(state,admin,{date:today});
assert.equal(expected.shops.reduce((n,s)=>n+s.netRevenue,0),110000);
assert.equal(expected.shops.reduce((n,s)=>n+s.cash,0),191000);
assert.equal(expected.shops.reduce((n,s)=>n+s.inventoryUnits,0),17);
assert.equal(expected.shops.reduce((n,s)=>n+s.salesCount,0),4);
assert.equal(expected.shops.reduce((n,s)=>n+s.netServiceRevenue,0),6000);
assert.equal(expected.shops.reduce((n,s)=>n+s.netServiceUnits,0),2);
app.store.transaction(()=>app.store.save(before,state));
const encoded=await hashPassword(password);for(const employee of [manager,cashier])app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(encoded,employee.id);
await new Promise(resolve=>app.server.listen(5185,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true});mkdirSync('outputs/browser',{recursive:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[];page.on('pageerror',error=>errors.push(error.message));
 const login=async name=>{await page.goto(origin);await page.locator('[name=login]').fill(name);await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →'}).click();await page.locator('#content').waitFor();};
 const home=async(shop=-1,range=false)=>{await page.evaluate(({shop,range,today,yesterday})=>{selectedShop=shop;filter=shop;selectedDate=range?'':today;selectedFrom=range?yesterday:'';selectedTo=range?today:'';go('home');},{shop,range,today,yesterday});await page.locator('[data-dashboard-metric=cash] [data-dashboard-value]').waitFor();};
 const number=async locator=>Number((await locator.innerText()).replace(/[^\d,.-]/g,'').replace(',','.'));
 const metricValue=key=>page.locator(`[data-dashboard-metric="${key}"] [data-dashboard-value]`);
 const shopMetric=(shop,key)=>page.locator(`[data-dashboard-shop="${shop}"] [data-shop-metric="${key}"]`);
 const assertContext=async({tab:active,shop=-1,range=false,kind=''})=>{
  await page.waitForFunction(active=>tab===active,active);
  assert.equal(await page.evaluate(()=>scopeShop()),shop);
  const selected=await page.evaluate(()=>({date:selectedDate,from:selectedFrom,to:selectedTo}));
  assert.deepEqual(selected,{date:range?'':today,from:range?yesterday:'',to:range?today:''});
  if(active==='analytics'){
   await page.getByRole('heading',{name:'Документы продаж и возвратов',exact:true}).waitFor();
   assert.equal(await page.locator('#analytics-shop').inputValue(),String(shop));
   assert.equal(await page.locator('#analytics-from').inputValue(),range?yesterday:today);
   assert.equal(await page.locator('#analytics-to').inputValue(),today);
   assert.equal(await page.locator('#analytics-kind').inputValue(),kind);
  }else if(active==='finance')await page.getByRole('heading',{name:/Касса ·|Деньги по точкам/}).waitFor();
 };
 await login('dashboard-admin');await home();
 const mainCards=page.locator('.dashboard-metrics [data-dashboard-metric]');assert.equal(await mainCards.count(),4,'administrator dashboard should have four primary cards');assert.deepEqual((await mainCards.evaluateAll(cards=>cards.map(card=>card.dataset.dashboardMetric))).sort(),['cash','profit','revenue','services']);
 for(const [key,value] of Object.entries({cash:1910,revenue:1100,services:60,profit:480}))assert.equal(await number(metricValue(key)),value,key);
 assert.equal(await page.locator('[data-dashboard-metric=profit] .metric-label').innerText(),'Доход');
 const report=await page.evaluate(()=>api(reportURL()));assert.equal(await number(page.locator('[data-dashboard-metric=revenue] [data-metric-count=sales]')),report.shops.reduce((n,shop)=>n+shop.salesCount,0));assert.equal(await number(page.locator('[data-dashboard-metric=services] [data-metric-count=services]')),report.shops.reduce((n,shop)=>n+shop.serviceSoldUnits,0));assert.match(await page.locator('[data-dashboard-metric=services]').innerText(),/после возвратов/i);
 for(const key of ['stock','sales','gross-profit','margin'])assert.equal(await page.locator(`[data-dashboard-metric="${key}"]`).count(),0,`obsolete ${key} primary card remains in the DOM`);
 assert.equal(await page.locator('article[data-dashboard-shop]').count(),3);
 assert.equal(await page.locator('#content button button').count(),0,'dashboard contains nested buttons');
 const shopExpected=[{cash:990,revenue:1050,services:30,profit:435},{cash:600,revenue:50,services:30,profit:45},{cash:320,revenue:0,services:0,profit:0}];
 for(const [shop,values] of shopExpected.entries()){
  const stats=page.locator(`[data-dashboard-shop="${shop}"] .dashboard-shop-metrics [data-shop-metric]`);assert.equal(await stats.count(),4,`shop ${shop} should have four primary statistics`);assert.deepEqual((await stats.evaluateAll(cards=>cards.map(card=>card.dataset.shopMetric))).sort(),['cash','profit','revenue','services']);
  for(const [key,value] of Object.entries(values))assert.equal(await number(shopMetric(shop,key).locator('[data-shop-value]')),value,`shop ${shop} ${key}`);
  const row=report.shops.find(row=>row.shop===shop);assert.equal(await number(shopMetric(shop,'revenue').locator('[data-metric-count=sales]')),row.salesCount);assert.equal(await number(shopMetric(shop,'services').locator('[data-metric-count=services]')),row.serviceSoldUnits);
  assert.equal(await number(shopMetric(shop,'stock')),row.inventoryUnits,`shop ${shop} physical stock footer`);assert.equal(await shopMetric(shop,'stock').locator('[data-shop-value]').count(),0,'stock footer must not reintroduce a primary statistic');
 }
 const secondaryStyles=await page.locator('.dashboard-home .metric-detail').evaluateAll(details=>details.map(detail=>({display:getComputedStyle(detail).display,gap:parseFloat(getComputedStyle(detail).columnGap),rectGap:detail.querySelector('b').getBoundingClientRect().left-detail.querySelector('span').getBoundingClientRect().right,label:parseFloat(getComputedStyle(detail.querySelector('span')).fontSize),count:parseFloat(getComputedStyle(detail.querySelector('b')).fontSize),weight:Number(getComputedStyle(detail.querySelector('b')).fontWeight)})));
 assert.equal(secondaryStyles.length,8);assert(secondaryStyles.every(style=>['flex','inline-flex'].includes(style.display)&&style.gap>=8&&style.rectGap>=7.5&&style.label>=14&&style.count>=16&&style.weight>=700),'secondary counts lost their spacing, size or emphasis: '+JSON.stringify(secondaryStyles));
 // Top-level cards retain the selected period and open their matching workspace.
 for(const [key,active,kind] of [['cash','finance',''],['profit','finance',''],['revenue','analytics',''],['services','analytics','service']]){
  await home();await page.locator(`[data-dashboard-metric="${key}"]`).click();await assertContext({tab:active,kind});
 }
 // Every shop statistic opens the same destination scoped to that shop.
 for(const [key,active,kind] of [['stock','products',''],['cash','finance',''],['profit','finance',''],['revenue','analytics',''],['services','analytics','service']]){
  await home();await shopMetric(1,key).click();await assertContext({tab:active,shop:1,kind});
 }
 await home();await shopMetric(2,'transfers').click();await assertContext({tab:'transfer',shop:2});assert.equal(await page.evaluate(()=>docFilter),'pending');await page.locator(`.doc-link[onclick="openDoc('${transfer}')"]`).waitFor();
 await home(2);assert.match(await page.locator('[data-dashboard-metric=transfers]').innerText(),/1/);await page.locator('[data-dashboard-metric=transfers]').click();await assertContext({tab:'transfer',shop:2});assert.equal(await page.evaluate(()=>docFilter),'pending');
 await home(-1,true);await shopMetric(1,'services').click();await assertContext({tab:'analytics',shop:1,range:true,kind:'service'});
 await home();await page.evaluate(()=>{selectedDate=selectedFrom=selectedTo='';go('home');});await metricValue('cash').waitFor();await page.locator('[data-dashboard-metric=revenue]').click();await page.getByRole('heading',{name:'Документы продаж и возвратов',exact:true}).waitFor();assert.equal(await page.locator('#analytics-from').inputValue(),yesterday,'all-time drilldown lost the earliest financial day');assert.equal(await page.locator('#analytics-to').inputValue(),today);
 // Native button activation works with Enter, including the shop header.
 await home();await shopMetric(0,'stock').focus();await page.keyboard.press('Enter');await assertContext({tab:'products',shop:0});
 await home();await page.getByRole('button',{name:'Открыть магазин 2',exact:true}).focus();await page.keyboard.press('Enter');await page.getByRole('heading',{name:'Магазин 2 · Центральный',exact:true}).waitFor();assert.equal(await page.evaluate(()=>scopeShop()),1);
 const beforeQuick={documents:app.store.read().documents.length,repairs:app.store.read().repairs.length,cash:app.store.read().cash.length};
 for(const [action,title] of [['receipt','Приёмка'],['transfer','Перемещение']]){
  await home(1);const button=page.locator(`[data-dashboard-action="${action}"]`);await button.first().click();await page.locator('dialog[open]').getByRole('heading',{name:title,exact:true}).waitFor();assert.equal(await page.locator('dialog select[name=shop]').inputValue(),'1');await page.locator('#close-dialog').click();
 }
 await home(1);await page.locator('[data-dashboard-action=repair]').click();await page.getByRole('heading',{name:'Ремонты телефонов',exact:true}).waitFor();assert.equal(await page.locator('dialog[open]').count(),0,'opening the repair workspace should not create an intake');
 await home(1);await page.locator('.hero-actions button[onclick="repairsStartIntake()"] ').click();await page.locator('dialog[open]').getByRole('heading',{name:'Принять телефон',exact:true}).waitFor();assert.equal(await page.locator('dialog select[name=shop]').inputValue(),'1');await page.locator('#close-dialog').click();
 assert.deepEqual({documents:app.store.read().documents.length,repairs:app.store.read().repairs.length,cash:app.store.read().cash.length},beforeQuick,'opening a quick action changed data');
 for(const width of [1440,768,390]){
  await page.setViewportSize({width,height:width===1440?1100:900});await home();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),`dashboard overflows ${width}px`);
  await page.screenshot({path:`outputs/browser/dashboard-${width}.png`,fullPage:true});
 }
 await page.evaluate(()=>logout());await login('dashboard-manager');await page.locator('[data-dashboard-metric=cash]').waitFor();assert.equal(await mainCards.count(),3,'manager dashboard should have three primary cards');assert.deepEqual((await mainCards.evaluateAll(cards=>cards.map(card=>card.dataset.dashboardMetric))).sort(),['cash','revenue','services']);
 assert.equal(await page.evaluate(()=>scopeShop()),1);assert.equal(await number(metricValue('cash')),600);assert.equal(await number(metricValue('revenue')),50);assert.equal(await number(metricValue('services')),30);assert.equal(await number(page.locator('[data-dashboard-metric=revenue] [data-metric-count=sales]')),1);assert.equal(await number(page.locator('[data-dashboard-metric=services] [data-metric-count=services]')),1);
 for(const key of ['gross-profit','margin','profit']){
  assert.equal(await page.locator(`[data-dashboard-metric="${key}"]`).count(),0,`manager sees ${key}`);
  assert.equal(await page.locator(`[data-shop-metric="${key}"]`).count(),0,`manager sees shop ${key}`);
 }
 assert.equal(await page.locator('article[data-dashboard-shop]').count(),0,'manager dashboard should remain scoped to its point');
 const managerReport=await page.evaluate(()=>api(reportURL()));assert.equal(managerReport.shops.length,1);for(const key of ['grossProfit','grossMarginPercent','profit','knownCost'])assert(!Object.hasOwn(managerReport.shops[0],key),`manager finance response contains ${key}`);
 await page.locator('[data-dashboard-metric=services]').click();await assertContext({tab:'analytics',shop:1,kind:'service'});assert.equal(await page.locator('#analytics-shop option').count(),1);
 assert.deepEqual(errors,[]);
 console.log('Dashboard secondary readability:',JSON.stringify(secondaryStyles[0]));
 console.log('Dashboard browser passed: four admin/three manager primary cards, net service revenue and secondary counts, four statistics per shop with stock footers, scoped period-preserving drilldowns, incoming transfers, safe quick actions, keyboard, privacy and 390/768/1440 layouts.');
}finally{await browser.close();await new Promise(resolve=>app.server.close(resolve));app.store.close();}
