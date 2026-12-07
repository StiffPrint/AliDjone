'use strict';
let servicesQuery='',servicesOnlyFavorites=false,servicesSaving=false,servicesGeneration=0;
function clearServicesWorkspace(){servicesQuery='';servicesOnlyFavorites=false;servicesSaving=false;servicesGeneration++;}
function servicesScreen() {
 const rows=data.products.filter(p=>p.kind==='service'&&(!servicesOnlyFavorites||p.posFavorite===true)&&[p.name,p.brand,p.sku,p.barcode].join(' ').toLowerCase().includes(servicesQuery.toLowerCase()));
 const count=data.products.filter(p=>p.kind==='service'&&p.posFavorite===true).length;
 $('content').innerHTML=`<div class="heading"><div><div class="eyebrow">РАБОТЫ И СЕРВИС</div><h1>Услуги</h1><p>Полный каталог услуг отдельно от складских товаров. Частые услуги можно закрепить в кассе.</p></div>${priv()?'<button type="button" class="primary" onclick="editProduct(undefined,undefined,\'service\')">＋ Создать услугу</button>':''}</div><section class="panel services-toolbar"><label>Найти услугу<input type="search" id="services-search" placeholder="Название, артикул или код" value="${esc(servicesQuery)}"></label><label class="services-filter-check"><input type="checkbox" id="services-only-favorites" ${servicesOnlyFavorites?'checked':''}> Только быстрые кнопки кассы</label><span class="services-pinned-count">Закреплено: <b>${count}</b></span></section><div class="services-catalog">${rows.map(p=>`<article class="panel service-card"><div class="service-card-heading"><span class="service-symbol">⌁</span><div><h2>${esc(positionLabel(p))}</h2><p>${esc(p.sku||p.barcode)}</p></div><strong>${money(p.sell)}</strong></div><p class="service-description">Услуга без складского остатка. Можно найти по названию или коду в кассе.</p><div class="service-card-actions"><button type="button" class="export" onclick="serviceDetails('${p.id}')">Открыть услугу</button>${priv()?`<label class="service-pin-toggle"><input type="checkbox" data-service-favorite="${p.id}" ${p.posFavorite===true?'checked':''}> Быстрая кнопка в кассе</label><button type="button" class="secondary" onclick="editProduct('${p.id}')">Изменить услугу</button>`:`<span class="service-pin-status">${p.posFavorite===true?'★ Быстрая кнопка кассы':'Доступна через поиск кассы'}</span><button type="button" class="secondary" onclick="serviceStartSale('${p.id}')">Добавить в продажу</button>`}</div></article>`).join('')||'<section class="panel quiet-empty"><b>Услуг по этим условиям нет</b><p>Измените поиск или добавьте новую услугу.</p></section>'}</div><p class="hint">${priv()?'Выбор быстрых кнопок сохраняется для всех касс. Не закрепляйте весь каталог — оставьте несколько частых операций.':'Быстрые кнопки выбирает руководитель. Остальные услуги всегда доступны через поиск.'}</p>`;
 const input=$('services-search');input.oninput=()=>{const position=input.selectionStart;servicesQuery=input.value;servicesScreen();const next=$('services-search');next.focus();next.setSelectionRange(position,position);};
 $('services-only-favorites').onchange=e=>{servicesOnlyFavorites=e.target.checked;servicesScreen();};
 $('content').querySelectorAll('[data-service-favorite]').forEach(input=>input.onchange=()=>serviceSetFavorite(input.dataset.serviceFavorite,input.checked,input));
}
async function serviceSetFavorite(id,value,input) {
 if(servicesSaving){input.checked=!value;return;}
 const p=prod(id);if(!p||!priv())return;
 const owner=session.user.id,role=session.user.role,generation=servicesGeneration;
 const isCurrent=()=>session?.user?.id===owner&&session?.user?.role===role&&servicesGeneration===generation;
 servicesSaving=true;input.disabled=true;
 try {
  const result=await api('/api/action',{action:'product',product:{...p,posFavorite:value}});
  if(!isCurrent())return;
  data=result.state;
  if(tab==='services')servicesScreen();toast(value?'Услуга закреплена в кассе':'Быстрая кнопка убрана из кассы');
 }catch(error){if(isCurrent()){input.checked=!value;toast(error.message);}}finally{if(isCurrent())servicesSaving=false;input.disabled=false;}
}
function serviceStartSale(id) {
 if(scopeShop()<0){selectedShop=0;filter=0;}
 go(cashier()?'home':'pos');posAddProduct(id);
}
function serviceDetails(id) {
 const p=prod(id);if(!p||p.kind!=='service')return;
 const docs=data.documents.filter(d=>['sale','customer_return'].includes(d.type)&&d.lines.some(l=>l.product===id));
 show(`<h2>${esc(positionLabel(p))}</h2><p>Услуга · ${esc(p.barcode)}${p.sku&&p.sku!==p.barcode?' · '+esc(p.sku):''}</p><div class="service-detail-price"><span>Цена услуги</span><strong>${money(p.sell)}</strong></div><p class="hint">Доступна для продажи в кассе. Приёмка, перемещения и пересчёт для услуги не нужны.</p><div class="card-actions">${priv()?button('Изменить услугу',`editProduct('${id}')`):''}${button('Добавить в продажу',`$('dialog').close();serviceStartSale('${id}')`,'primary')}</div><h3>Продажи и возвраты услуги</h3>${docs.length?docs.slice().reverse().map(d=>`<button type="button" class="doc-link" onclick="$('dialog').close();openDoc('${d.id}')">${types[d.type]} №${d.number}<span>${statuses[d.status]} · ${fmt(d.created)}</span></button>`).join(''):'<p>Операций пока нет.</p>'}`);
}
