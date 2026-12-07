// Isolated acceptance: synthetic goods and service sales in memory; no working data.
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync} from 'node:fs';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {cashBalance,finance} from '../lib/finance.mjs';
import {hashPassword} from '../server/auth.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5196',password='Service-stock-separation-984!';
const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0];
const run=body=>apply(state,body,admin);
const goodsName='Чехол проверочный',serviceName='Чистка разъёма проверочная',serviceCode='SERVICE-NO-STOCK';
const goods=run({action:'product',product:{brand:'Baseus',name:goodsName,sku:'GOODS-STOCK',barcode:'GOODS-STOCK',kind:'other',sell:10000,buy:null}});
const service=run({action:'product',product:{brand:'',name:serviceName,sku:serviceCode,barcode:serviceCode,kind:'service',sell:59000,buy:null,posFavorite:true}});
const receipt=run({action:'create',type:'receipt',shop:0});run({action:'line',id:receipt,product:goods,quantity:3,buy:5000});run({action:'post',id:receipt});
const cashier={id:'service-cashier',name:'Кассир услуг',login:'cashier',role:'cashier',shop:0,active:1};state.staff.push(cashier);
app.store.transaction(()=>app.store.save(before,state));app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword(password),cashier.id);
const initialGoods=structuredClone(app.store.read().balances[goods]),initialCash=cashBalance(app.store.read(),0);
await new Promise(r=>app.server.listen(5196,'127.0.0.1',r));const browser=await chromium.launch({headless:true});
mkdirSync('outputs/browser',{recursive:true});

try {
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>dialog.accept());
 const nav=async value=>page.locator(`aside button[onclick="go('${value}')"]`).click();
 const login=async name=>{await page.goto(origin);await page.locator('[name=login]').fill(name);await page.locator('[name=password]').fill(password);await page.getByRole('button',{name:'Войти →',exact:true}).click();await page.locator('#content').waitFor();};
 const logout=async()=>{await page.getByRole('button',{name:'Выйти из аккаунта',exact:true}).first().click();await page.locator('#login-form').waitFor();};
 const noServiceStock=async role=>{
  await nav('products');await page.locator('#product-rows').getByText(goodsName,{exact:false}).first().waitFor();
  assert.equal(await page.locator('#product-rows').getByText(serviceName,{exact:false}).count(),0,`${role}: services must not appear in stock rows`);
  assert.equal(await page.locator('.catalog-summary').innerText().then(text=>/1\s+позиций/.test(text)),true,`${role}: only goods count as warehouse positions`);
  const downloadEvent=page.waitForEvent('download');await page.getByRole('button',{name:'↓ Остатки CSV',exact:true}).click();const download=await downloadEvent;
  const csv=readFileSync(await download.path(),'utf8');assert(csv.includes(goodsName));assert(!csv.includes(serviceName));assert(!csv.includes(serviceCode));
  if(role==='cashier')assert(!csv.includes('Ориентировочная закупка'),'Cashier stock export must not expose purchase prices');
  await nav('availability');await page.locator('#availability-rows').getByText(goodsName,{exact:false}).waitFor();
  assert.equal(await page.locator('#availability-rows').getByText(serviceName,{exact:false}).count(),0,`${role}: other-point availability must show goods only`);
  await page.locator('#availability-search').fill(serviceName);assert.equal(await page.locator('#availability-rows tbody tr').count(),0);
  await page.locator('#availability-search').fill('');
 };
 const assertServiceDetails=async()=>{
  const dialog=page.locator('#form');await dialog.getByRole('heading',{name:serviceName,exact:true}).waitFor();
  assert.equal(await dialog.locator('.balance-cards').count(),0,'Service details must not show per-point warehouse balances');
  assert.equal(await dialog.getByText(/^0\s*шт\.?$/).count(),0,'Service details must not show fake zero-stock cards');
  assert.equal(await dialog.getByRole('button',{name:'Создать приёмку',exact:true}).count(),0,'Services cannot be received into a warehouse');
  assert.equal(await dialog.getByRole('heading',{name:'Экземпляры и серийные номера',exact:true}).count(),0);
 };
 const openServiceFromLauncher=async()=>{
  await page.locator('.command-trigger').click();await page.locator('#workspace-search').fill(serviceName);
  await page.locator('#workspace-results button').filter({hasText:serviceName}).click();await assertServiceDetails();
  assert.equal(await page.locator('#content h1').innerText(),'Услуги','A service search result must open the service catalog');
 };

 await login('admin');await noServiceStock('admin');
 await openServiceFromLauncher();await page.locator('#close-dialog').click();
 // The generic product-details entry point must also handle a service safely.
 await page.evaluate(id=>productDetails(id),service);await assertServiceDetails();
 await page.locator('#form').getByRole('button',{name:'Изменить услугу',exact:true}).click();
 assert.equal(await page.locator('#form [name=buy]').isVisible(),false,'Service editing must not ask for a warehouse purchase price');
 assert.equal(await page.locator('#form [name=sell]').isVisible(),true);await page.locator('#close-dialog').click();
 await nav('receipt');await page.getByRole('button',{name:'＋ Новая приёмка',exact:true}).click();await page.getByRole('button',{name:'Создать черновик',exact:true}).click();
 await page.getByRole('button',{name:'＋ Добавить позицию',exact:true}).click();await page.locator('#receipt-product-results').getByText(goodsName,{exact:false}).waitFor();
 assert.equal(await page.locator('#receipt-product-results').getByText(serviceName,{exact:false}).count(),0,'Receipt picker must exclude services');
 await page.locator('#receipt-product-search').fill(serviceCode);await page.locator('#receipt-product-search').press('Enter');
 assert.equal(await page.locator('#receipt-product-results [data-product]').count(),0,'Exact service code must not become a receipt line');
 await page.locator('#close-dialog').click();await page.getByRole('button',{name:'Отменить черновик',exact:true}).click();await page.waitForFunction(()=>!busy);
 await nav('transfer');await page.getByRole('button',{name:'＋ Переместить товар',exact:true}).click();await page.getByRole('button',{name:'Создать черновик',exact:true}).click();
 await page.getByRole('button',{name:'＋ Добавить позицию',exact:true}).click();
 assert.equal(await page.locator('#form [name=product] option').count(),1);assert.equal(await page.locator('#form [name=product]').inputValue(),goods);
 assert.equal(await page.locator('#form [name=product] option').filter({hasText:serviceName}).count(),0,'Transfer picker must exclude services');
 await page.locator('#close-dialog').click();await page.getByRole('button',{name:'Отменить черновик',exact:true}).click();await page.waitForFunction(()=>!busy);
 await logout();await login('cashier');await noServiceStock('cashier');
 await openServiceFromLauncher();await page.screenshot({path:'outputs/browser/service-details-no-stock-cashier.png',fullPage:true});await page.locator('#close-dialog').click();
 await nav('home');await page.locator('#pos-search').fill(serviceCode);await page.locator('#pos-search').press('Enter');
 await page.locator('.pos-line').filter({hasText:serviceName}).waitFor();await page.locator('#pos-tender').fill('600');
 await page.getByText('Сдача: 10 ₽',{exact:true}).waitFor();await page.getByRole('button',{name:'Завершить продажу',exact:true}).click();await page.getByText('Корзина пуста',{exact:true}).waitFor();
 const afterSale=app.store.read(),sale=afterSale.documents.find(d=>d.type==='sale'&&d.status==='posted');
 assert(sale,'Cashier must be able to post a service sale with no warehouse stock');assert.equal(sale.lines[0].product,service);assert.equal(sale.lines[0].quantity,1);assert.equal(sale.lines[0].sell,59000);
 assert.deepEqual(afterSale.balances[goods],initialGoods,'Selling a service must not change goods stock');assert.deepEqual(afterSale.balances[service],[0,0,0]);
 assert.equal(cashBalance(afterSale,0),initialCash+59000,'Service cash receipt must remain in financial history');
 const report=finance(afterSale,admin),serviceRow=report.topProducts.find(p=>p.product===service);
 assert(serviceRow,'Financial sales report must retain the service');assert.equal(serviceRow.quantity,1);assert.equal(serviceRow.netRevenue,59000);
 await nav('finance');await page.locator('.report-products tbody tr').filter({hasText:serviceName}).waitFor();
 assert.equal(await page.getByText('Себестоимость:',{exact:false}).count(),0,'Cashier report must hide costs');
 await noServiceStock('cashier');await logout();await login('admin');
 await page.evaluate(id=>productDetails(id),service);await assertServiceDetails();
 await page.locator('#form .doc-link').filter({hasText:`Продажа №${sale.number}`}).waitFor();
 await page.screenshot({path:'outputs/browser/service-details-history-admin.png',fullPage:true});
 await page.locator('#form .doc-link').filter({hasText:`Продажа №${sale.number}`}).click();await page.locator('.document-line').filter({hasText:serviceName}).waitFor();
 assert.deepEqual(errors,[]);
 console.log('Service stock separation browser passed: admin/cashier stock and availability, stock CSV, receipt and transfer pickers, launcher/details without fake balances, cashier service sale and preserved finance/history.');
} finally {await browser.close();await new Promise(r=>app.server.close(r));app.store.close();}
