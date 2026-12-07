'use strict';

let analyticsRequest = 0;
let analyticsReport = null;
let analyticsOwner = '';
let analyticsPreset = 'today';
const analyticsToday = () => new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Moscow'}).format(new Date());
const analyticsShift = (day, offset) => {
 const value = new Date(day+'T12:00:00Z'); value.setUTCDate(value.getUTCDate()+offset); return value.toISOString().slice(0,10);
};
let analyticsFilters = {from:analyticsToday(),to:analyticsToday(),brand:'',kind:'',product:'',employee:'',payment:'',eventMode:'',q:''};
function clearSalesAnalytics() {
 analyticsRequest++;analyticsReport=null;analyticsOwner='';analyticsPreset='today';
 analyticsFilters={from:analyticsToday(),to:analyticsToday(),brand:'',kind:'',product:'',employee:'',payment:'',eventMode:'',q:''};
}
const analyticsNumber = n => Number(n||0).toLocaleString('ru-RU');
const analyticsKind = kind => ({phone:'Телефоны',other:'Аксессуары',service:'Услуги'})[kind] || kind;
const analyticsDateLabel = day => day ? day.slice(8,10)+'.'+day.slice(5,7)+'.'+day.slice(0,4) : '—';
const analyticsFinite = value => typeof value==='number' && Number.isFinite(value) ? value : null;
const analyticsDecimal = value => Number(value).toLocaleString('ru-RU',{maximumFractionDigits:1});
const analyticsMoneyOrDash = value => analyticsFinite(value)===null ? '—' : money(value);
const analyticsSigned = (value,type='money') => {
 if(analyticsFinite(value)===null)return '—';
 const number=type==='money'?money(value):analyticsDecimal(value)+(type==='points'?' п.п.':'');
 return (value>0?'+':'')+number;
};
const analyticsPercentLabel = value => analyticsFinite(value)===null ? 'Нет базы для сравнения' : `${value>0?'+':''}${analyticsDecimal(value)}%`;
function analyticsComparison(report,key) {
 const entry=report.comparison?.metrics?.[key];
 const current=analyticsFinite(entry?entry.current:report.metrics?.[key]);
 const previous=analyticsFinite(entry?entry.previous:report.previous?.[key]);
 const delta=current===null||previous===null?null:entry?analyticsFinite(entry.delta):current-previous;
 const percent=key==='marginPercent'||delta===null||previous===0?null:entry?analyticsFinite(entry.percent):delta/Math.abs(previous)*100;
 return {current,previous,delta,percent};
}
function analyticsComparisonHTML(report,key,type='money',label='') {
 const value=analyticsComparison(report,key),delta=analyticsSigned(value.delta,type);
 const suffix=type==='points'&&value.delta!==null?'к предыдущему периоду':analyticsPercentLabel(value.percent);
 return `<small class="analytics-metric-comparison" data-analytics-comparison="${key}">${label?`<span>${esc(label)}:</span> `:''}${value.delta===null?'':`<b>${esc(delta)}</b> · `}<span>${esc(suffix)}</span></small>`;
}

function analyticsRangeForPreset(value,today=analyticsToday()) {
 const ranges={today:[today,today],yesterday:[analyticsShift(today,-1),analyticsShift(today,-1)],week:[analyticsShift(today,-6),today],month30:[analyticsShift(today,-29),today],month:[today.slice(0,8)+'01',today]};
 return ranges[value]||null;
}
function analyticsSetPreset(value) {
 analyticsPreset=value;
 if(value==='custom'){document.querySelectorAll('.analytics-presets button').forEach(button=>button.className=button.dataset.analyticsPreset==='custom'?'primary':'secondary');$('analytics-from')?.focus();return;}
 const range=analyticsRangeForPreset(value);
 if(!range)return;
 [analyticsFilters.from,analyticsFilters.to]=range;salesAnalyticsScreen();
}
function analyticsReset() {
 analyticsPreset='today';analyticsFilters={from:analyticsToday(),to:analyticsToday(),brand:'',kind:'',product:'',employee:'',payment:'',eventMode:'',q:''};
 selectShop(priv()?-1:session.user.shop,'analytics');
}
function analyticsApply(form) {
 const values=new FormData(form);
 const next=Object.fromEntries(['from','to','brand','kind','product','employee','payment','eventMode','q'].map(key=>[key,String(values.get(key)||'').trim()]));
 if(!next.from || !next.to)return toast('Укажите начало и конец периода');
 if(next.from>next.to)return toast('Начало периода позже окончания');
 analyticsPreset='custom';analyticsFilters=next;
 const shop=Number(values.get('shop'));
 if(shop!==scopeShop())selectShop(shop,'analytics');else salesAnalyticsScreen();
}
function analyticsSelect(name,label,options,selected) {
 return `<label>${label}<select name="${name}" id="analytics-${name}"><option value="">Все</option>${options.map(item=>`<option value="${esc(item.id)}" ${String(item.id)===String(selected)?'selected':''}>${esc(item.name)}</option>`).join('')}</select></label>`;
}
function analyticsFilterHTML(report) {
 const options=report?.options||{},activeShop=scopeShop();
 const shops=options.shops?.length?options.shops:data.shops.map((name,id)=>({id,name})).filter(s=>priv()||s.id===session.user.shop);
 const kinds=(options.kinds||['phone','other','service']).map(item=>typeof item==='string'?{id:item,name:analyticsKind(item)}:item);
 const payments=(options.payments||['cash','card']).map(item=>typeof item==='string'?{id:item,name:item==='cash'?'Наличные':'Карта / безналичные'}:item);
 return `<section class="panel analytics-filter-panel"><div class="analytics-presets" aria-label="Быстрый выбор периода">${[['today','Сегодня'],['yesterday','Вчера'],['week','7 дней'],['month30','30 дней'],['month','Этот месяц'],['custom','Свой период']].map(([value,label])=>`<button type="button" data-analytics-preset="${value}" class="${analyticsPreset===value?'primary':'secondary'}" onclick="analyticsSetPreset('${value}')">${label}</button>`).join('')}</div><form id="analytics-filter-form" class="analytics-filter-grid"><label>С даты<input type="date" name="from" id="analytics-from" value="${esc(analyticsFilters.from)}" required></label><label>По дату включительно<input type="date" name="to" id="analytics-to" value="${esc(analyticsFilters.to)}" required></label><label>Точка<select name="shop" id="analytics-shop">${priv()?`<option value="-1" ${activeShop<0?'selected':''}>Все точки</option>`:''}${shops.map(s=>`<option value="${s.id}" ${Number(s.id)===activeShop?'selected':''}>${esc(s.name)}</option>`).join('')}</select></label>${analyticsSelect('brand','Бренд',options.brands||[],analyticsFilters.brand)}${analyticsSelect('kind','Тип позиции',kinds,analyticsFilters.kind)}${analyticsSelect('product','Товар или услуга',options.products||[],analyticsFilters.product)}${analyticsSelect('employee','Сотрудник продажи',options.employees||[],analyticsFilters.employee)}${analyticsSelect('payment','Способ оплаты',payments,analyticsFilters.payment)}${analyticsSelect('eventMode','Операции',[{id:'sales',name:'Только продажи'},{id:'returns',name:'Только возвраты'}],analyticsFilters.eventMode)}<label class="analytics-search">Название, артикул, штрихкод или серийник<input type="search" name="q" id="analytics-q" value="${esc(analyticsFilters.q)}" placeholder="Например, Samsung или серийный номер" maxlength="200"></label><div class="analytics-filter-actions"><button type="submit" class="primary">Применить фильтры</button><button type="button" class="secondary" onclick="analyticsReset()">Сбросить</button></div></form><p class="hint">Даты считаются по Москве. Все выбранные фильтры применяются одновременно.</p></section>`;
}
function analyticsMetricsHTML(report) {
 const m=report.metrics;
 const cards=[
  ['Выручка после возвратов',money(m.netRevenue),'Продажи за вычетом возвратов','analytics-main-metric','netRevenue','money',''],
  ['Чеков продажи',analyticsNumber(m.salesCount),`${analyticsNumber(m.soldUnits)} ед. товаров и услуг`,'','salesCount','count',analyticsComparisonHTML(report,'soldUnits','count','Единиц')],
  ['Средний чек',money(m.averageReceipt),'По совпавшим с фильтрами строкам чеков','','averageReceipt','money',''],
  ['Возвраты',money(m.refundAmount),`${analyticsNumber(m.returnsCount)} документов · ${analyticsNumber(m.returnedUnits)} ед.`,'','refundAmount','money',analyticsComparisonHTML(report,'returnsCount','count','Документов')],
 ];
 if(report.canSeeProfit) {
  cards.push(['Валовая прибыль',m.grossProfit===null?'Не определена':money(m.grossProfit),m.unknownCostUnits?`${analyticsNumber(m.unknownCostUnits)} ед. с неизвестной закупкой`:'Выручка минус товарная себестоимость, до расходов','','grossProfit','money','']);
  cards.push(['Валовая маржа',m.marginPercent===null?'—':analyticsDecimal(m.marginPercent)+'%','Расходы магазина и зарплата здесь не вычитаются','','marginPercent','points','']);
 }
 return `<div class="analytics-kpis">${cards.map(([label,value,note,cls,key,type,extra])=>`<section class="panel analytics-metric ${cls}"><span>${label}</span><strong${key==='grossProfit'&&m.grossProfit===null?' class="is-unavailable"':''}>${value}</strong><small>${esc(note)}</small>${analyticsComparisonHTML(report,key,type)}${extra}</section>`).join('')}</div><p class="analytics-comparison-caption">Продажи до возвратов: <b>${money(m.salesAmount)}</b>. Сравнение с ${analyticsDateLabel(report.previousPeriod?.from)} — ${analyticsDateLabel(report.previousPeriod?.to)}: те же фильтры и столько же дней. Изменения ниже рассчитаны к этому периоду.</p>`;
}
function analyticsTimelineHTML(report) {
 const rows=report.timeline||[];
 const max=Math.max(1,...rows.map(row=>Number(row.netRevenue)||0)),min=Math.min(0,...rows.map(row=>Number(row.netRevenue)||0));
 const width=760,height=190,left=95,right=16,top=16,bottom=35,plotWidth=width-left-right,plotHeight=height-top-bottom;
 const y=value=>top+(max-value)/(max-min)*plotHeight,zero=y(0),step=plotWidth/Math.max(1,rows.length);
 const bars=rows.map((row,index)=>{const value=Number(row.netRevenue)||0,yy=y(value),barWidth=Math.max(1,Math.min(58,step*.65));return `<rect x="${left+index*step+(step-barWidth)/2}" y="${Math.min(zero,yy)}" width="${barWidth}" height="${Math.max(value?2:1,Math.abs(yy-zero))}" rx="${Math.min(3,barWidth/3)}" fill="${value<0?'#c16b58':'#168167'}"><title>${esc(analyticsDateLabel(row.date))}: ${esc(money(value))}</title></rect>`;}).join('');
 const axisIndices=[...new Set([0,...rows.map((_,i)=>i).filter(i=>i%Math.max(1,Math.ceil(rows.length/6))===0),rows.length-1])].filter(i=>i>=0);
 const labels=axisIndices.map(index=>`<text x="${left+index*step+step/2}" y="${height-10}" text-anchor="middle">${esc(rows[index].date?.slice(8,10)+'.'+rows[index].date?.slice(5,7))}</text>`).join('');
 return `<section class="panel analytics-chart-panel"><div class="section-head"><div><h2>Динамика продаж</h2><p>Выручка после возвратов по дням</p></div><span class="analytics-legend"><i></i> Чистая выручка</span></div><div class="analytics-chart"><svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Динамика выручки по дням. Числа доступны в таблице ниже."><line x1="${left}" x2="${width-right}" y1="${zero}" y2="${zero}" stroke="#d7e2dc"/><text x="${left-10}" y="${top+7}" text-anchor="end">${esc(money(max))}</text><text x="${left-10}" y="${min<0?height-bottom:zero+4}" text-anchor="end">${esc(money(min))}</text>${bars}${labels}</svg></div><details class="analytics-daily-table"><summary>Показать дневные значения таблицей</summary><div class="table-wrap"><table><thead><tr><th>Дата</th><th>Продажи</th><th>Возвраты</th><th>После возвратов</th><th>Чеков</th></tr></thead><tbody>${rows.map(row=>`<tr><td>${analyticsDateLabel(row.date)}</td><td>${money(row.salesAmount)}</td><td>${money(row.refundAmount)}</td><td>${money(row.netRevenue)}</td><td>${analyticsNumber(row.salesCount)}</td></tr>`).join('')}</tbody></table></div></details></section>`;
}
function analyticsGroupHTML(title,rows,label) {
 return `<section class="panel analytics-group"><h2>${title}</h2><div class="table-wrap"><table><thead><tr><th>${label}</th><th>Чеков</th><th>После возвратов</th></tr></thead><tbody>${rows.length?rows.map(row=>`<tr><td>${esc(row.name||'Без названия')}</td><td>${analyticsNumber(row.salesCount)}</td><td>${money(row.netRevenue)}</td></tr>`).join(''):'<tr><td colspan="3" class="analytics-no-rows">Нет совпавших продаж</td></tr>'}</tbody></table></div></section>`;
}
function analyticsDriversHTML(report,group,title,label) {
 const source=group==='shop'?'byShop':'byBrand',compared=Array.isArray(report.drivers?.[source]);
 const rows=compared?[...report.drivers[source]].sort((a,b)=>Math.abs(analyticsFinite(b.delta)??0)-Math.abs(analyticsFinite(a.delta)??0)||String(a.name).localeCompare(String(b.name),'ru')):(report[source]||[]).map(row=>({id:row.id,name:row.name,current:row,previous:null,delta:null,percent:null}));
 const capped=group==='brand'&&report.drivers?.brandsTruncated;
 const caption=compared?'Сначала — наибольшие изменения выручки после возвратов.':'Сравнение по этому разрезу недоступно в текущей версии отчёта.';
 const truncation=capped?` Показаны ${analyticsNumber(rows.length)} из ${analyticsNumber(report.drivers.brandCount)} брендов.`:'';
 return `<section class="panel analytics-group analytics-driver-group" data-analytics-driver-group="${group}"><h2>${title}</h2><p class="analytics-group-caption">${esc(caption+truncation)}</p><div class="table-wrap"><table><thead><tr><th>${label}</th><th>Период</th><th>Ранее</th><th>Изменение</th></tr></thead><tbody>${rows.length?rows.map(row=>`<tr data-analytics-driver="${esc(row.id)}"><td>${esc(row.name||'Без названия')}</td><td data-driver-value="current">${esc(analyticsMoneyOrDash(row.current?.netRevenue))}</td><td data-driver-value="previous">${esc(analyticsMoneyOrDash(row.previous?.netRevenue))}</td><td data-driver-value="delta" class="analytics-driver-delta ${row.delta>0?'is-increase':row.delta<0?'is-decrease':''}"><b>${esc(analyticsSigned(row.delta))}</b><span data-driver-value="percent">${esc(analyticsPercentLabel(row.percent))}</span></td></tr>`).join(''):'<tr><td colspan="4" class="analytics-no-rows">Нет совпавших продаж в обоих периодах</td></tr>'}</tbody></table></div></section>`;
}
function analyticsKindsHTML(report) {
 if(!Array.isArray(report.byKind))return '';
 const kinds=['phone','other','service'],rows=report.byKind.filter(row=>kinds.includes(row.id)).sort((a,b)=>kinds.indexOf(a.id)-kinds.indexOf(b.id));
 return `<section class="panel analytics-kind-panel"><div class="section-head"><div><h2>Структура продаж</h2><p>Телефоны, аксессуары и услуги за выбранный период</p></div></div><div class="table-wrap"><table><thead><tr><th>Тип позиции</th><th>Продажи до возвратов</th><th>Возвраты</th><th>После возвратов</th><th>Единиц в продажах</th><th>Доля продаж</th></tr></thead><tbody>${rows.map(row=>`<tr data-analytics-kind="${esc(row.id)}"><td>${esc(row.name||analyticsKind(row.id))}</td><td data-kind-value="salesAmount">${esc(analyticsMoneyOrDash(row.salesAmount))}</td><td data-kind-value="refundAmount">${esc(analyticsMoneyOrDash(row.refundAmount))}</td><td data-kind-value="netRevenue">${esc(analyticsMoneyOrDash(row.netRevenue))}</td><td data-kind-value="soldUnits">${analyticsFinite(row.soldUnits)===null?'—':analyticsNumber(row.soldUnits)}</td><td data-kind-value="salesSharePercent">${analyticsFinite(row.salesSharePercent)===null?'—':analyticsDecimal(row.salesSharePercent)+'%'}</td></tr>`).join('')}</tbody></table></div><p class="hint">Доля рассчитана по продажам до возвратов. В единицы продаж входят запчасти, списанные при выдаче ремонта.</p></section>`;
}
function analyticsProductsHTML(report) {
 const rows=report.topProducts||[];
 return `<section class="panel analytics-products"><div class="section-head"><div><h2>Товары и услуги</h2><p>Лидеры по выручке после возвратов</p></div></div><div class="table-wrap"><table><thead><tr><th>Позиция</th><th>Бренд</th><th>Продано</th><th>Возвращено</th><th>После возвратов</th>${report.canSeeProfit?'<th>Валовая прибыль</th>':''}</tr></thead><tbody>${rows.length?rows.map(row=>`<tr><td><b>${esc(row.name)}</b><small>${esc(analyticsKind(row.kind))}${row.sku?' · '+esc(row.sku):''}</small></td><td>${esc(row.brand||'Без бренда')}</td><td>${analyticsNumber(row.soldUnits)}</td><td>${analyticsNumber(row.returnedUnits)}</td><td>${money(row.netRevenue)}</td>${report.canSeeProfit?`<td>${row.grossProfit===null?'Не определена':money(row.grossProfit)}</td>`:''}</tr>`).join(''):`<tr><td colspan="${report.canSeeProfit?6:5}" class="analytics-no-rows">Товаров и услуг по этим фильтрам нет</td></tr>`}</tbody></table></div></section>`;
}
function analyticsDocumentsHTML(report) {
 const rows=report.documents||[];
 return `<section class="panel analytics-documents"><div class="section-head"><div><h2>Документы продаж и возвратов</h2><p>${report.truncated?`Первые ${rows.length} из ${report.documentCount}. Уточните фильтры для остальных.`:`Документов: ${analyticsNumber(report.documentCount)}`}</p></div><button type="button" class="secondary" onclick="analyticsExport()" ${rows.length?'':'disabled'}>↓ CSV показанных операций</button></div><div class="table-wrap"><table><thead><tr><th>Документ</th><th>Дата (Москва)</th><th>Точка</th><th>Сотрудник продажи</th><th>Оплата</th><th>По фильтрам</th></tr></thead><tbody>${rows.length?rows.map(row=>`<tr><td><button type="button" class="export analytics-doc-link" data-analytics-document="${esc(row.id)}">${row.type==='customer_return'?'Возврат':'Продажа'} №${esc(row.number)}</button></td><td>${analyticsDateLabel(String(row.date).slice(0,10))}</td><td>${esc(row.shopName)}</td><td>${esc(row.employeeName||'Не указан')}</td><td>${row.payment==='card'?'Карта':'Наличные'}</td><td>${money(row.netRevenue)}</td></tr>`).join(''):'<tr><td colspan="6" class="analytics-no-rows">Документов по выбранным условиям нет</td></tr>'}</tbody></table></div><p class="hint">При фильтре по товару или бренду показана только совпавшая часть документа. Открытие документа показывает его полностью в пределах ваших прав.</p></section>`;
}
function analyticsExport() {
 const report=analyticsReport;if(!report)return;
 const criteria=report.filters||analyticsFilters;
 const matchedFilters=[criteria.brand==='__none__'?'Без бренда':criteria.brand||'Все бренды',criteria.kind?analyticsKind(criteria.kind):'Все типы',criteria.product||'',criteria.employee||'',criteria.q||'',criteria.eventMode||'all'];
 const rows=[['Период с','Период по','Фильтр бренд','Фильтр тип','Фильтр позиция ID','Фильтр сотрудник ID','Поиск','Фильтр операции','Документ','Тип','Дата Москва','Точка','Сотрудник продажи','Оплата','Продажи ₽','Возвраты ₽','После возвратов ₽','Продано ед.','Возвращено ед.',...(report.canSeeProfit?['Валовая прибыль ₽']:[])],...report.documents.map(row=>[report.period.from,report.period.to,...matchedFilters,row.number,row.type==='customer_return'?'Возврат':'Продажа',row.date,row.shopName,row.employeeName,row.payment==='card'?'Карта':'Наличные',row.salesAmount/100,row.refundAmount/100,row.netRevenue/100,row.soldUnits,row.returnedUnits,...(report.canSeeProfit?[row.grossProfit===null?'Не определена':row.grossProfit/100]:[])])];
 downloadCSVFile('АлиДжон-аналитика-'+report.period.from+'-'+report.period.to+'.csv',rows);
}
async function salesAnalyticsScreen() {
 const owner=[session.user.id,session.user.role,session.user.shop].join(':');
 if(owner!==analyticsOwner){analyticsOwner=owner;analyticsReport=null;analyticsPreset='today';analyticsFilters={from:analyticsToday(),to:analyticsToday(),brand:'',kind:'',product:'',employee:'',payment:'',eventMode:'',q:''};}
 const relativeRange=analyticsRangeForPreset(analyticsPreset);
 if(relativeRange)[analyticsFilters.from,analyticsFilters.to]=relativeRange;
 const root=$('content'),request=++analyticsRequest;
 root.innerHTML=`<div class="sales-analytics-workspace"><div class="heading"><div><div class="eyebrow">ПРОДАЖИ И РЕЗУЛЬТАТ</div><h1>Аналитика продаж</h1><p>Что продаётся, на каких точках и с каким результатом.</p></div></div>${analyticsFilterHTML(analyticsReport)}<div class="small-empty" id="analytics-loading">Собираем аналитику…</div></div>`;
 const bind=()=>{const form=$('analytics-filter-form');if(form)form.onsubmit=event=>{event.preventDefault();analyticsApply(form);};};bind();
 root.querySelectorAll('#analytics-filter-form input,#analytics-filter-form select,#analytics-filter-form button').forEach(input=>input.disabled=true);
 const params=new URLSearchParams(Object.entries(analyticsFilters).filter(([,value])=>value!==''));
 if(scopeShop()>=0)params.set('shop',scopeShop());
 try {
  const report=await api('/api/sales-analytics?'+params);
  if(request!==analyticsRequest || tab!=='analytics' || root!==$('content'))return;
  analyticsReport=report;
  const empty=!report.metrics.salesCount&&!report.metrics.returnsCount;
  root.innerHTML=`<div class="sales-analytics-workspace"><div class="heading"><div><div class="eyebrow">ПРОДАЖИ И РЕЗУЛЬТАТ</div><h1>Аналитика продаж</h1><p>${analyticsDateLabel(report.period.from)} — ${analyticsDateLabel(report.period.to)} · Москва</p></div></div>${analyticsFilterHTML(report)}${analyticsMetricsHTML(report)}${empty?'<div class="analytics-empty"><b>За этот период по выбранным фильтрам продаж нет</b><p>Попробуйте другой период, точку или сбросьте фильтры. Данные не подменяются примерами.</p></div>':''}${analyticsTimelineHTML(report)}<div class="analytics-breakdowns">${analyticsDriversHTML(report,'shop','Точки','Точка')}${analyticsDriversHTML(report,'brand','Бренды','Бренд')}${analyticsGroupHTML('Сотрудники',report.byEmployee||[],'Сотрудник')}</div>${analyticsKindsHTML(report)}${analyticsProductsHTML(report)}${analyticsDocumentsHTML(report)}<p class="analytics-notes">${(report.notes||[]).map(esc).join(' · ')}</p></div>`;
  bind();
  root.querySelectorAll('[data-analytics-document]').forEach(button=>button.onclick=()=>{const id=button.dataset.analyticsDocument;tab='sale';currentDoc=id;render();});
 }catch(error){if(request===analyticsRequest && tab==='analytics' && root===$('content')){root.querySelectorAll('#analytics-filter-form input,#analytics-filter-form select,#analytics-filter-form button').forEach(input=>input.disabled=false);$('analytics-loading')?.remove();root.insertAdjacentHTML('beforeend',`<div class="error">${esc(error.message)}</div>`);}}
}
