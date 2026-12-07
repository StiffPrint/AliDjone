import { AccessError, priv } from './warehouse.mjs';
import { businessDate } from './finance.mjs';

const DAY = 86400000;
const normalized = value => String(value ?? '').trim().toLowerCase();
const text = (value, label, max = 200) => {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw Error('Проверьте фильтр: ' + label);
  return value.trim();
};
function date(value) {
  if (typeof value !== 'string' || value < '1900-01-01' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) throw Error('Укажите корректные даты периода');
  return value;
}
const shifted = (value, days) => new Date(Date.parse(value) + days * DAY).toISOString().slice(0, 10);
function add(value, increment) {
  const result = value + increment;
  if (!Number.isSafeInteger(result)) throw Error('Сумма отчёта слишком велика для точного расчёта');
  return result;
}
function blank() {
  return {salesAmount:0,refundAmount:0,soldUnits:0,returnedUnits:0,knownCost:0,unknownCostUnits:0,sales:new Set(),returns:new Set()};
}
function historicalCost(line, product) {
  if (product.kind === 'service' && line.repairExtraCost===undefined) return {known:0,unknown:0};
  const parts = line.lots || (line.costs && Object.values(line.costs).map(buy => ({quantity:1,buy})));
  if (!parts?.length) return {known:line.cost ?? 0,unknown:line.cost == null ? line.quantity : 0};
  return parts.reduce((result, part) => {
    if (part.buy == null) result.unknown = add(result.unknown, part.quantity);
    else result.known = add(result.known, part.quantity * part.buy);
    return result;
  }, {known:0,unknown:0});
}
function accumulate(total, entry, line, product) {
  const amount = line.quantity * line.sell;
  if (!Number.isSafeInteger(amount)) throw Error('Сумма строки слишком велика');
  if (entry.returned) {
    total.refundAmount = add(total.refundAmount,amount);
    total.returnedUnits = add(total.returnedUnits,line.quantity);
    total.returns.add(entry.document.id);
  } else {
    total.salesAmount = add(total.salesAmount,amount);
    total.soldUnits = add(total.soldUnits,line.quantity);
    total.sales.add(entry.document.id);
  }
  const cost = historicalCost(line,product);
  total.knownCost = add(total.knownCost, (entry.returned ? -1 : 1) * cost.known);
  // Count every unresolved event, never cancel unknown costs across unrelated returns.
  total.unknownCostUnits = add(total.unknownCostUnits,cost.unknown);
}
function finished(total, privileged) {
  const netRevenue = add(total.salesAmount,-total.refundAmount);
  const metrics = {
    salesAmount:total.salesAmount,refundAmount:total.refundAmount,netRevenue,
    salesCount:total.sales.size,returnsCount:total.returns.size,
    soldUnits:total.soldUnits,returnedUnits:total.returnedUnits,
    averageReceipt:total.sales.size ? Math.round(total.salesAmount/total.sales.size) : 0,
  };
  if (privileged) {
    const grossProfit = total.unknownCostUnits ? null : add(netRevenue,-total.knownCost);
    Object.assign(metrics,{knownCost:total.knownCost,unknownCostUnits:total.unknownCostUnits,grossProfit,marginPercent:grossProfit === null || netRevenue <= 0 ? null : grossProfit/netRevenue*100});
  }
  return metrics;
}
function compared(current,previous,points=false) {
  const delta=current===null||previous===null ? null : points ? current-previous : add(current,-previous);
  return {current,previous,delta,percent:points||delta===null||previous===0?null:delta/Math.abs(previous)*100};
}
function productName(product) {
  return [product.brand,product.name,product.color,product.storageGb && product.storageGb+' ГБ',product.ramGb && product.ramGb+' ГБ ОЗУ',product.sku || product.barcode].filter(Boolean).join(' · ');
}

/** Read-only sales analysis. Monetary values are integer kopecks, dates are Moscow days. */
export function salesAnalytics(state,user,options = {}) {
  const privileged = priv(user);
  if (!privileged && !['manager','cashier'].includes(user.role)) throw new AccessError('Аналитика недоступна');
  const today = businessDate();
  const from = date(options.from || today), to = date(options.to || today);
  const days = Math.round((Date.parse(to)-Date.parse(from))/DAY)+1;
  if (days < 1 || days > 366) throw Error('Выберите период от 1 до 366 дней');
  let shop = null;
  if (options.shop !== undefined && options.shop !== null && options.shop !== '') {
    if (!/^[0-2]$/.test(String(options.shop)) || !['string','number'].includes(typeof options.shop)) throw Error('Выберите корректную точку');
    shop = Number(options.shop);
  }
  if (!privileged) {
    if (!Number.isInteger(user.shop) || user.shop < 0 || user.shop > 2 || (shop !== null && shop !== user.shop)) throw new AccessError('Доступна аналитика только вашей точки');
    shop = user.shop;
  }
  const filters = {
    from,to,shop,
    brand:text(options.brand,'бренд',100),kind:text(options.kind,'тип',20),
    product:text(options.product,'товар',100),employee:text(options.employee,'сотрудник',100),
    payment:text(options.payment,'оплата',20),q:text(options.q,'поиск'),
    eventMode:text(options.eventMode,'операции',20)||'all',
  };
  if (filters.kind && !['phone','other','service'].includes(filters.kind)) throw Error('Выберите корректный тип товара');
  if (filters.payment && !['cash','card'].includes(filters.payment)) throw Error('Выберите корректный способ оплаты');
  if (!['all','sales','returns'].includes(filters.eventMode)) throw Error('Выберите корректный вид операции');
  const products = new Map(state.products.map(product => [product.id,product]));
  const units = new Map(state.units.map(unit => [unit.id,unit]));
  const documents = new Map(state.documents.map(document => [document.id,document]));
  const employees = new Map(state.staff.map(employee => [employee.id,employee]));
  const visibleEmployeeIds = new Set(state.staff.filter(employee => privileged || employee.shop === shop).map(employee => employee.id));
  const entries = [];
  for (const document of state.documents) {
    if (document.status !== 'posted' || !['sale','customer_return'].includes(document.type) || (shop !== null && document.shop !== shop)) continue;
    const sale = document.type === 'sale' ? document : documents.get(document.sale);
    if (!sale || sale.type !== 'sale' || sale.status !== 'posted' || sale.shop !== document.shop) continue;
    const seller = sale.posted_by_id || sale.actor_id || '';
    visibleEmployeeIds.add(seller);
    let day;
    try {day = businessDate(document.posted || document.created);} catch {continue;}
    entries.push({document,sale,employee:seller,employeeName:employees.get(seller)?.name || sale.posted_by || sale.actor || 'Сотрудник',payment:sale.payment || 'cash',day,returned:document.type === 'customer_return'});
  }
  if (!privileged && filters.employee && !visibleEmployeeIds.has(filters.employee)) throw new AccessError('Сотрудник недоступен для вашей точки');
  const brandNames = new Map();
  for (const product of state.products) if (product.brand?.trim() && !brandNames.has(normalized(product.brand))) brandNames.set(normalized(product.brand),product.brand.trim());
  const brandLabel = product => product.brand?.trim() ? brandNames.get(normalized(product.brand)) : 'Без бренда';
  const brandId = product => product.brand?.trim() ? brandNames.get(normalized(product.brand)) : '__none__';
  const previousPeriod = {from:shifted(from,-days),to:shifted(from,-1)};
  const matches = (entry,line,product) => {
    if (filters.employee && filters.employee !== entry.employee) return false;
    if (filters.payment && filters.payment !== entry.payment) return false;
    if (filters.eventMode === 'sales' && entry.returned || filters.eventMode === 'returns' && !entry.returned) return false;
    if (filters.product && filters.product !== product.id) return false;
    if (filters.kind && filters.kind !== product.kind) return false;
    if (filters.brand && (filters.brand === '__none__' ? Boolean(product.brand?.trim()) : normalized(filters.brand) !== normalized(product.brand))) return false;
    if (filters.q) {
      const serials = (line.serial_ids || []).map(id=>units.get(id)?.serial || '').concat(line.serials || []);
      if (![product.brand,product.name,product.sku,product.barcode,line.name,...serials].filter(Boolean).join(' ').toLowerCase().includes(normalized(filters.q))) return false;
    }
    return true;
  };
  const total = blank(),previousTotal = blank(),timeline = new Map(),byShop = new Map(),byBrand = new Map(),byEmployee = new Map(),byProduct = new Map(),previousShops = new Map(),previousBrands = new Map(),details=[];
  const byKind=new Map([['phone','Телефоны'],['other','Аксессуары'],['service','Услуги']].map(([id,name])=>[id,{id,name,total:blank()}]));
  for(let offset=0;offset<days;offset++) timeline.set(shifted(from,offset),blank());
  const group = (map,id,metadata) => {
    if (!map.has(id)) map.set(id,{...metadata,total:blank()});
    return map.get(id).total;
  };
  for (const entry of entries) {
    const current = entry.day >= from && entry.day <= to;
    const prior = entry.day >= previousPeriod.from && entry.day <= previousPeriod.to;
    if (!current && !prior) continue;
    const documentTotal = blank();
    let matchedLines = 0;
    for (const line of entry.document.lines) {
      const product = products.get(line.product);
      if (!product || !matches(entry,line,product)) continue;
      if (prior) {
        for(const target of [previousTotal,
          group(previousShops,entry.document.shop,{id:entry.document.shop,name:state.shops[entry.document.shop]}),
          group(previousBrands,brandId(product),{id:brandId(product),name:brandLabel(product)})])accumulate(target,entry,line,product);
        continue;
      }
      matchedLines++;
      for(const target of [total,documentTotal,timeline.get(entry.day),
        group(byShop,entry.document.shop,{id:entry.document.shop,name:state.shops[entry.document.shop]}),
        group(byBrand,brandId(product),{id:brandId(product),name:brandLabel(product)}),
        group(byEmployee,entry.employee,{id:entry.employee,name:entry.employeeName}),
        group(byProduct,product.id,{id:product.id,name:productName(product),brand:product.brand||'',kind:product.kind,barcode:product.barcode,sku:product.sku||''})]) accumulate(target,entry,line,product);
      const kind=byKind.get(product.kind);if(kind)accumulate(kind.total,entry,line,product);
    }
    if (current && matchedLines) details.push({id:entry.document.id,number:entry.document.number,type:entry.document.type,date:entry.day,at:entry.document.posted||entry.document.created,shop:entry.document.shop,shopName:state.shops[entry.document.shop],employee:entry.employee,employeeName:entry.employeeName,payment:entry.payment,matchedLines,...finished(documentTotal,privileged)});
  }
  const metrics = finished(total,privileged),previous = finished(previousTotal,privileged);
  const netRevenueDelta = add(metrics.netRevenue,-previous.netRevenue);
  const comparisonMetrics=Object.fromEntries(['netRevenue','salesCount','averageReceipt','soldUnits','refundAmount','returnsCount',...(privileged?['grossProfit','marginPercent']:[])].map(key=>[key,compared(metrics[key],previous[key],key==='marginPercent')]));
  const periodDrivers=(currentMap,priorMap)=>[...new Set([...currentMap.keys(),...priorMap.keys()])].map(id=>{
    const currentGroup=currentMap.get(id),priorGroup=priorMap.get(id),current=finished(currentGroup?.total||blank(),privileged),previous=finished(priorGroup?.total||blank(),privileged);
    const {delta,percent}=compared(current.netRevenue,previous.netRevenue);
    return {id,name:(currentGroup||priorGroup).name,current,previous,delta,percent};
  }).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta)||b.current.netRevenue-a.current.netRevenue||a.name.localeCompare(b.name,'ru')||String(a.id).localeCompare(String(b.id),'ru'));
  const brandDrivers=periodDrivers(byBrand,previousBrands),brandLimit=20;
  const rows = map => [...map.values()].map(({total,...metadata})=>({...metadata,...finished(total,privileged)})).sort((a,b)=>b.netRevenue-a.netRevenue || a.name.localeCompare(b.name,'ru'));
  const employeeOptions = new Map();
  for (const id of visibleEmployeeIds) {
    if (!id) continue;
    const employee = employees.get(id),entry = entries.find(entry=>entry.employee===id);
    if (employee || entry) employeeOptions.set(id,{id,name:employee?.name || entry.employeeName});
  }
  details.sort((a,b)=>b.at.localeCompare(a.at) || String(b.number).localeCompare(String(a.number)));
  return {
    filters,period:{from,to,days},previousPeriod,metrics,previous,
    comparison:{netRevenueDelta,netRevenuePercent:previous.netRevenue===0?null:netRevenueDelta/Math.abs(previous.netRevenue)*100,metrics:comparisonMetrics},
    drivers:{byShop:periodDrivers(byShop,previousShops),byBrand:brandDrivers.slice(0,brandLimit),brandCount:brandDrivers.length,brandsTruncated:brandDrivers.length>brandLimit,brandLimit},
    byKind:[...byKind.values()].map(({total,...metadata})=>{const row=finished(total,false);return {...metadata,...row,salesSharePercent:metrics.salesAmount===0?null:row.salesAmount/metrics.salesAmount*100};}),
    timeline:[...timeline].map(([day,total])=>({date:day,...finished(total,privileged)})),
    byShop:rows(byShop),byBrand:rows(byBrand),byEmployee:rows(byEmployee),topProducts:rows(byProduct).slice(0,50),
    documents:details.slice(0,200),documentCount:details.length,truncated:details.length>200,
    options:{
      shops:state.shops.flatMap((name,id)=>privileged || id===shop ? [{id,name}] : []),
      brands:[{id:'__none__',name:'Без бренда'},...[...brandNames.values()].sort((a,b)=>a.localeCompare(b,'ru')).map(name=>({id:name,name}))],
      products:state.products.map(product=>({id:product.id,name:productName(product),brand:product.brand||'',kind:product.kind})),
      employees:[...employeeOptions.values()].sort((a,b)=>a.name.localeCompare(b.name,'ru')),
      kinds:['phone','other','service'],payments:['cash','card'],
    },
    canSeeProfit:privileged,
    notes:[
      'Периоды считаются по Москве; текущий день может быть неполным.',
      'Возврат относится к дате возврата, продавец и способ оплаты берутся из исходной продажи.',
      'Фильтры бренда и характеристик используют текущую карточку, цены и себестоимость — проведённые документы.',
      'Средний чек рассчитан по сумме отфильтрованных строк в подходящих продажах, а не по полным корзинам.',
      'Поиск по серийному номеру выбирает всю строку документа, не один экземпляр.',
      'Типы считаются по строкам документов, включая запчасти ремонта. Доля — по продажам до возвратов; прибыль ремонта между работой и деталями здесь не распределяется.',
      ...(privileged?['Валовая прибыль не включает общие расходы магазина. Если стоимость хотя бы одного движения неизвестна, прибыль и маржа не определяются.']:[]),
    ],
  };
}
