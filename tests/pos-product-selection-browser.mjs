// Product-first POS selection on an isolated in-memory database, never live stock.
import assert from 'node:assert/strict';
import {mkdirSync} from 'node:fs';
import {createApp} from '../server/server.mjs';
import {apply} from '../lib/warehouse.mjs';
import {hashPassword} from '../server/auth.mjs';

const {chromium}=await import(process.env.PLAYWRIGHT_MODULE||'playwright');
const origin='http://127.0.0.1:5188',password='Product-first-POS-test-999!';
const app=await createApp({database:':memory:',origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});
const before=app.store.read(),state=structuredClone(before),admin=state.staff[0];
const run=body=>apply(state,body,admin);
const name='iPhone 13 '+('Длинноеназваниебезпробелов'.repeat(4))+' проверочный';
const phone=run({action:'product',product:{brand:'Apple',name,sku:'IPHONE13-128-MIDNIGHT',barcode:'PHONE13-128',kind:'phone',color:'Midnight',storageGb:128,ramGb:4,sell:5899000,buy:null}});
const variant=run({action:'product',product:{brand:'Apple',name,sku:'IPHONE13-256-BLUE',barcode:'PHONE13-256',kind:'phone',color:'Blue',storageGb:256,ramGb:4,sell:6499000,buy:null}});
const serials={
 nameMatch:'iPhone 13-STOCK-'+('A'.repeat(65)),
 picker:'PICKER-SECOND-'+('B'.repeat(65)),
 scan:'SCAN-DIRECT-THIRD',
 sold:'iPhone 13-SOLD',
 transit:'iPhone 13-TRANSIT',
 foreign:'iPhone 13-FOREIGN',
 variant:'iPhone 13-VARIANT-256',
};
function receive(product,shop,values){
 const id=run({action:'create',type:'receipt',shop});
 run({action:'line',id,product,buy:3000000});
 const line=state.documents.find(d=>d.id===id).lines[0].id;
 for(const serial of values)run({action:'scan',id,line,serial});
 run({action:'post',id});
}
receive(phone,0,[serials.nameMatch,serials.picker,serials.scan,serials.sold,serials.transit]);
receive(phone,1,[serials.foreign]);receive(variant,0,[serials.variant]);
const transfer=run({action:'create',type:'transfer',shop:0,to:2});
run({action:'serial_add',id:transfer,serial:serials.transit});run({action:'post',id:transfer});
const oldSale=run({action:'create',type:'sale',shop:0});
run({action:'serial_add',id:oldSale,serial:serials.sold});run({action:'post',id:oldSale});
const cashier={id:'pos-selection-cashier',login:'cashier',name:'Кассир проверки выбора',role:'cashier',shop:0,active:1};
state.staff.push(cashier);app.store.transaction(()=>app.store.save(before,state));
app.store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(await hashPassword(password),cashier.id);
const initial=app.store.read(),unitId=serial=>initial.units.find(u=>u.serial===serial).id;
const available=[serials.nameMatch,serials.picker,serials.scan].map(unitId);
const stockSnapshot=value=>({balances:value.balances,units:value.units,lots:value.lots});
const initialStock=structuredClone(stockSnapshot(initial));
assert.equal(initial.units.filter(u=>u.product===phone&&u.shop===0&&u.status==='available').length,3);

await new Promise(resolve=>app.server.listen(5188,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true});
mkdirSync('outputs/browser',{recursive:true});
try {
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],mutations=[],layoutProblems=[];
 page.on('pageerror',error=>errors.push(error.message));
 page.on('request',request=>{if(new URL(request.url()).pathname==='/api/action'&&request.method()==='POST')mutations.push(request.postDataJSON());});
 await page.goto(origin);await page.locator('[name=login]').fill('cashier');await page.locator('[name=password]').fill(password);
 await page.getByRole('button',{name:'Войти →',exact:true}).click();await page.getByRole('heading',{name:'Касса · Островок',exact:true}).waitFor();
 const suggestions=page.locator('#pos-suggestions [role=option]');
 const productRow=id=>page.locator(`#pos-suggestions [data-pos-product="${id}"]`);
 const picker=page.locator('#dialog');
 const pickerUnits=()=>picker.locator('[data-pos-unit]');
 const pickerSearch=()=>page.locator('#pos-unit-search');
 const pickerIds=async()=>pickerUnits().evaluateAll(nodes=>nodes.map(node=>node.dataset.posUnit).sort());
 const assertProductRows=async expected=>{
  assert.equal(await suggestions.count(),expected.length,'Search must contain one row per product, including distinct SKU variants');
  const ids=await suggestions.evaluateAll(nodes=>nodes.map(node=>node.dataset.posProduct));
  assert.deepEqual(ids.sort(),[...expected].sort());assert.equal(new Set(ids).size,ids.length,'Serial matches must not duplicate product rows');
  assert.equal(await page.locator('#pos-suggestions [data-pos-unit]').count(),0,'Initial results must never be unit rows');
 };
 const assertWarehouseUnchanged=()=>assert.deepEqual(stockSnapshot(app.store.read()),initialStock,'Opening, searching, selecting or cancelling a picker must never change warehouse stock');
 const assertLayout=async(selector,width)=>{
  const problems=await page.locator(selector).evaluateAll(nodes=>{
   const rgb=value=>{const numbers=value.match(/[\d.]+/g)||[];return numbers.slice(0,3).map(Number);};
   const luminance=color=>rgb(color).reduce((sum,value,index)=>{const channel=value/255,linear=channel<=.04045?channel/12.92:((channel+.055)/1.055)**2.4;return sum+linear*[.2126,.7152,.0722][index];},0);
   const background=element=>{for(let node=element;node;node=node.parentElement){const color=getComputedStyle(node).backgroundColor;if(color!=='transparent'&&!/rgba\([^)]*,\s*0\s*\)$/.test(color))return color;}return 'rgb(255,255,255)';};
   return nodes.flatMap(node=>{
    const box=node.getBoundingClientRect(),style=getComputedStyle(node);if(!box.width||!box.height)return [];
    const issues=[];
    if(box.left<-.5||box.right>innerWidth+.5)issues.push('outside viewport');
    if(node.clientWidth>0&&node.scrollWidth>node.clientWidth+1)issues.push('horizontal text overflow');
    if(parseFloat(style.fontSize)<12)issues.push('font smaller than 12px');
    const foreground=luminance(style.color),back=luminance(background(node)),contrast=(Math.max(foreground,back)+.05)/(Math.min(foreground,back)+.05);
    if(contrast<4.5)issues.push('contrast '+contrast.toFixed(2));
    return issues.length?[{element:node.tagName,className:node.className,text:node.textContent.slice(0,65),issues}]:[];
   });
  });
  if(problems.length)layoutProblems.push({width,selector,problems});
  if(!await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))layoutProblems.push({width,selector,problem:'Page horizontal overflow'});
 };

 // A serial containing the product name must still collapse into the same row.
 await page.locator('#pos-search').fill('iPhone 13');await assertProductRows([phone,variant]);
 assert.match(await productRow(phone).innerText(),/128\s*ГБ/);assert.match(await productRow(variant).innerText(),/256\s*ГБ/);
 for(const width of [1440,768,390]){
  await page.setViewportSize({width,height:width===390?844:1000});
  await page.locator('#pos-search').fill('iPhone 13');await assertProductRows([phone,variant]);
  await assertLayout('#pos-suggestions .pos-suggestion, #pos-suggestions b, #pos-suggestions small, #pos-suggestions strong',width);
  await page.screenshot({path:`outputs/browser/pos-product-search-${width}.png`,fullPage:true});
  await productRow(phone).click();await picker.getByRole('heading',{name:'Выберите экземпляр',exact:true}).waitFor();
  assert.deepEqual(await pickerIds(),[...available].sort(),'Picker must contain only available units of the chosen SKU on this point');
  assert.match(await picker.locator('.pos-unit-count').innerText(),/Доступно к выбору:\s*3/i);
  await assertLayout('#dialog [data-pos-unit], #dialog [data-pos-unit] code, #dialog [data-pos-unit] span, #dialog .pos-unit-product',width);
  assert.deepEqual(app.store.read(),initial,'Opening a picker must not create even an empty sale draft');
  assert.equal(mutations.length,0,'Opening/searching a picker must not send mutating requests');
  await page.screenshot({path:`outputs/browser/pos-product-selection-${width}.png`,fullPage:true});
  await page.locator('#close-dialog').click();assert.deepEqual(app.store.read(),initial,'Cancelling a picker must leave history and stock untouched');
 }
 await page.setViewportSize({width:1440,height:1000});
 await page.locator('#pos-search').fill('PICKER-SECOND');await assertProductRows([phone]);
 await productRow(phone).click();await pickerSearch().fill('SECOND');
 assert.deepEqual(await pickerIds(),[unitId(serials.picker)],'Picker search must narrow to the actual serial');
 await pickerSearch().press('Enter');assert.equal(await picker.isVisible(),true,'A partial serial filters the picker but must not silently choose a unit');
 assert.equal(mutations.length,0);assertWarehouseUnchanged();
 await picker.locator(`[data-pos-unit="${unitId(serials.picker)}"]`).click();
 await page.waitForFunction(()=>!busy&&Boolean(posDraft()?.lines.length));
 let draft=app.store.read().documents.find(d=>d.type==='sale'&&d.status==='draft'&&d.actor_id===cashier.id);
 assert(draft);assert.equal(draft.lines.length,1);assert.equal(draft.lines[0].product,phone);
 assert.deepEqual(draft.lines[0].serial_ids,[unitId(serials.picker)]);assertWarehouseUnchanged();

 // A later picker excludes units already in this cart; closing it has no effect.
 await page.locator('#pos-search').fill('iPhone 13');await productRow(phone).click();
 assert.deepEqual(await pickerIds(),[unitId(serials.nameMatch),unitId(serials.scan)].sort());
 assert.match(await picker.locator('.pos-unit-count').innerText(),/Доступно к выбору:\s*2/i);
 const beforeCancel=structuredClone(app.store.read()),requestsBeforeCancel=mutations.length;
 await pickerSearch().fill('SECOND');assert.equal(await pickerUnits().count(),0,'A unit already in the cart cannot be chosen twice');
 await page.locator('#close-dialog').click();assert.equal(mutations.length,requestsBeforeCancel);assert.deepEqual(app.store.read(),beforeCancel);

 // Exact scanner input bypasses the product picker and adds the correct unit.
 await page.locator('#pos-search').fill(serials.scan.toLowerCase());await page.locator('#pos-search').press('Enter');
 await page.waitForFunction(()=>!busy&&(posDraft()?.lines[0]?.serial_ids.length===2));
 assert.equal(await picker.isVisible(),false,'Exact serial + Enter must stay a direct scanner path');
 draft=app.store.read().documents.find(d=>d.id===draft.id);
 assert.deepEqual([...draft.lines[0].serial_ids].sort(),[unitId(serials.picker),unitId(serials.scan)].sort());assertWarehouseUnchanged();
 for(const serial of [serials.sold,serials.transit,serials.foreign]){
  await page.locator('#pos-search').fill(serial);await assertProductRows([]);
 }
 // Same-name variants must never pick units belonging to another product ID.
 await page.locator('#pos-search').fill('iPhone 13');await productRow(variant).click();
 assert.deepEqual(await pickerIds(),[unitId(serials.variant)]);
 await picker.locator(`[data-pos-unit="${unitId(serials.variant)}"]`).click();
 await page.waitForFunction(()=>!busy&&posDraft()?.lines.length===2);
 draft=app.store.read().documents.find(d=>d.id===draft.id);
 assert.deepEqual(draft.lines.find(line=>line.product===variant).serial_ids,[unitId(serials.variant)]);
 for(const width of [390,768,1440]){
  await page.setViewportSize({width,height:width===390?844:1000});
  await assertLayout('.pos-cart .pos-line, .pos-cart .pos-line b, .pos-cart .pos-line small, .pos-cart .pos-line strong',width);
 }
 assertWarehouseUnchanged();assert.deepEqual(errors,[]);assert.deepEqual(layoutProblems,[],'Product/unit text must remain readable and contained on every viewport');
 console.log('POS product selection browser passed: unique product rows, separate SKU variants, partial-serial grouping, available-only searchable picker, cart exclusion, direct exact scans, no picker mutations and readable 390/768/1440 layouts.');
} finally {await browser.close();await new Promise(resolve=>app.server.close(resolve));app.store.close();}
