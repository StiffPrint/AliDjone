// Read-only acceptance audit of the seeded laboratory, not production.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=dirname(dirname(fileURLToPath(import.meta.url))),origin='http://127.0.0.1:5182';
const credentials=JSON.parse(readFileSync(join(root,'outputs/lab-access.json'),'utf8'));
async function login(account){const response=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(account)});assert.equal(response.status,200);return response.headers.get('set-cookie').split(';')[0];}
async function get(path,cookie){const response=await fetch(origin+path,{headers:{Cookie:cookie}});const data=await response.json();assert.equal(response.status,200,JSON.stringify(data));return data;}
const cookie=await login(credentials.admin),state=await get('/api/state',cookie),repairs=await get('/api/repairs',cookie),finance=await get('/api/finance',cookie),analytics=await get('/api/sales-analytics',cookie);
const {products}=JSON.parse(readFileSync(join(root,'outputs/lab-products.json'),'utf8'));
assert.equal(state.products.length,11);
assert.equal(analytics.metrics.salesCount,4);assert.equal(analytics.metrics.returnsCount,1);
assert.equal(analytics.metrics.netRevenue,7566700);assert.equal(analytics.metrics.knownCost,5095500);assert.equal(analytics.metrics.grossProfit,2471200);
assert.equal(finance.shops.reduce((n,s)=>n+s.cash,0),3494800);
assert.equal(finance.shops.reduce((n,s)=>n+s.profit,0),2418200);
assert.equal(state.products.find(p=>p.id===products.camera).quantities[0],3);
assert.equal(state.products.find(p=>p.id===products.screen).quantities[0],3);
assert.equal(state.products.find(p=>p.id===products.case).quantities[0],7);
assert.equal(repairs.repairs.length,7);assert.equal(repairs.summary.delivered,1);assert.equal(repairs.summary.ready,1);
assert.ok(state.documents.some(d=>d.type==='transfer'&&d.status==='partial'));
assert.ok(state.documents.some(d=>d.type==='transfer'&&d.status==='in_transit'));
const closed=repairs.repairs.find(j=>j.status==='delivered');assert.equal(closed.totalCost,340000);assert.equal(closed.grossProfit,210000);
assert.equal(state.documents.filter(d=>d.repair===closed.id).length,1);
const cashier=credentials.employees.find(e=>e.key==='cashier0'),cashCookie=await login(cashier),cashView=await get('/api/repairs',cashCookie);
assert.ok(cashView.repairs.every(j=>j.shop===0));
const banned=new Set(['externalCost','laborCost','stockCost','totalCost','grossProfit','deliveryGrossProfit','estimatedStockCost','estimatedTotalCost','estimatedGrossProfit','repairExtraCost','knownCost','unknownCostUnits','marginPercent','buy','cost','lots','costs']);
const inspect=value=>{if(!value||typeof value!=='object')return;for(const [key,item]of Object.entries(value)){assert.ok(!banned.has(key),'Скрытое поле в кассе: '+key);inspect(item);}};
inspect(cashView);inspect(await get('/api/state',cashCookie));inspect(await get('/api/sales-analytics',cashCookie));
const summary={checkedAt:new Date().toISOString(),origin,products:11,sales:4,returns:1,repairs:7,issuedRepairs:1,netRevenue:7566700,knownCost:5095500,cashTotal:3494800,profitAfterExpenses:2418200,passed:true};
writeFileSync(join(root,'outputs/lab-audit.json'),JSON.stringify(summary,null,2),{mode:0o600});
console.log('Лабораторный аудит пройден: склад, деньги, услуги, ремонт, повторная выдача и ограничения кассира.');
