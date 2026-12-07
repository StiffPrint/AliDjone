'use strict';

let repairsRequest=0,repairsOwner='',repairsReport=null,repairsSelected=null,repairsView='board',repairsQuery='',repairsStatus='',repairsSaving=false,repairsMutation=0,repairsIntakeRequested=false;
const repairTranslationAttempts=new Set();
const repairsLabels={received:'Принят',diagnosing:'Диагностика',awaiting_approval:'Согласование',awaiting_parts:'Ждём запчасть',in_progress:'В работе',ready:'Готов к выдаче',delivered:'Выдан',cancelled:'Отменён'};
const repairsTerminal=job=>['delivered','cancelled'].includes(job.status);
const repairBdi=value=>`<bdi>${esc(value)}</bdi>`;
const repairsCashier=()=>session?.user?.role==='cashier';
const repairsDate=value=>value?new Date(value).toLocaleString('ru-RU',{timeZone:'Europe/Moscow',day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}):'—';
const repairsRubles=(value,label='Сумма',empty=false)=>{const s=String(value??'').trim();if(empty&&!s)return 0;if(!/^\d{1,10}([.,]\d{1,2})?$/.test(s))throw Error(label+': укажите рубли и до двух знаков после запятой');const [whole,fraction='']=s.replace(',','.').split('.');const n=Number(whole)*100+Number(fraction.padEnd(2,'0'));if(!Number.isSafeInteger(n)||n>1e12)throw Error('Сумма слишком велика');return n;};
function clearRepairsWorkspace(){repairTranslationAttempts.clear();repairsRequest++;repairsMutation++;repairsIntakeRequested=false;repairsOwner='';repairsReport=null;repairsSelected=null;repairsView='board';repairsQuery='';repairsStatus='';repairsSaving=false;}
function repairsGoHome(){repairsRequest++;repairsSelected=null;repairsQuery='';repairsStatus='';repairsView='board';window.scrollTo({top:0,behavior:'instant'});}
function repairsEventLabel(event){const names={create:'Телефон принят',created:'Телефон принят',update:'Данные и смета обновлены',updated:'Данные и смета обновлены',deliver:'Телефон выдан',delivered:'Телефон выдан',status:'Изменён этап ремонта'};return (event.message?.includes('этап')?event.message+' · '+(repairsLabels[event.status]||event.status):event.message)||names[event.action]||(/[А-Яа-яЁё]/.test(event.action||'')?event.action:repairsLabels[event.status]||'Заказ обновлён');}
function repairsBadge(status){return `<span class="repairs-status repairs-status-${esc(status)}">${esc(repairsLabels[status]||status)}</span>`;}
function repairsFiltered(){const q=repairsQuery.trim().toLowerCase();return(repairsReport?.repairs||[]).filter(job=>(!repairsStatus||job.status===repairsStatus)&&(!q||[job.number,job.customerName,job.contact,job.device,job.serial,job.issue,job.technician].join(' ').toLowerCase().includes(q)));}
function repairsShopName(shop){return data?.shops?.[shop]||('Точка '+(shop+1));}
function repairsStatusOptions(selected){return `<option value="">Все статусы</option>${Object.entries(repairsLabels).map(([id,label])=>`<option value="${id}" ${id===selected?'selected':''}>${label}</option>`).join('')}`;}
function repairsCard(job){return `<button type="button" class="repairs-card" data-repair-open="${esc(job.id)}"><div class="repairs-card-top"><span>Ремонт №${esc(job.number)}</span>${repairsBadge(job.status)}</div><h3>${repairBdi(job.device)}</h3><p class="repairs-card-issue">${repairBdi(job.issue)}</p>${job.custody?`<p class="repair-card-custody" data-state="${esc(job.custody)}">${esc({intake:'Нужно отправить в Центральный',in_transit:'В пути в Центральный',workshop:'В мастерской · Центральный',customer:'Выдан клиенту'}[job.custody]||job.custody)}</p>`:''}<div class="repairs-card-person"><strong>${repairBdi(job.customerName)}</strong><span>${job.technician?repairBdi(job.technician):'Мастер не назначен'}</span></div><div class="repairs-card-footer"><small>${esc(repairsShopName(job.shop))} · ${repairsDate(job.created)}</small><b>${job.quote===null||job.quote===undefined?'Оценка не задана':money(job.quote)}</b></div></button>`;}
function repairsBoardHTML(rows){const groups=[{name:'Принято',hint:'Входящие и диагностика',statuses:['received','diagnosing']},{name:'Ожидание',hint:'Согласование и запчасти',statuses:['awaiting_approval','awaiting_parts']},{name:'В работе',hint:'У мастера',statuses:['in_progress']},{name:'Можно выдавать',hint:'Работа завершена',statuses:['ready']}];return `<div class="repairs-board">${groups.map(group=>{const jobs=rows.filter(job=>group.statuses.includes(job.status));return `<section class="repairs-column"><header><div><h2>${group.name}</h2><p>${group.hint}</p></div><span>${jobs.length}</span></header><div class="repairs-column-cards">${jobs.map(repairsCard).join('')||'<div class="repairs-column-empty">Здесь пока нет заказов</div>'}</div></section>`;}).join('')}</div>`;}
function repairsTableHTML(rows){return `<section class="panel repairs-table-panel"><div class="table-wrap"><table><thead><tr><th>Заказ</th><th>Телефон и задача</th><th>Клиент</th><th>Точка / мастер</th><th>Статус</th><th>К оплате</th></tr></thead><tbody>${rows.length?rows.map(job=>`<tr><td><button type="button" class="export" data-repair-open="${esc(job.id)}">№${esc(job.number)}</button><small>${repairsDate(job.created)}</small></td><td><b>${repairBdi(job.device)}</b><small>${repairBdi(job.issue)}</small></td><td>${repairBdi(job.customerName)}<small>${job.contact?repairBdi(job.contact):'Контакт не указан'}</small></td><td>${esc(repairsShopName(job.shop))}<small>${job.technician?repairBdi(job.technician):'Не назначен'}</small></td><td>${repairsBadge(job.status)}</td><td>${job.quote===null||job.quote===undefined?'Не согласовано':money(job.quote)}</td></tr>`).join(''):'<tr><td colspan="6"><div class="repairs-column-empty">Заказов по этим условиям нет</div></td></tr>'}</tbody></table></div></section>`;}
function repairsBindOpen(root){root.querySelectorAll('[data-repair-open]').forEach(button=>button.onclick=()=>{repairsSelected=button.dataset.repairOpen;repairsRender();window.scrollTo({top:0,behavior:'instant'});});}
function repairsRender(){const root=$('content');if(tab!=='repairs'||!repairsReport||!root)return;if(repairsSelected){const job=repairsReport.repairs.find(job=>job.id===repairsSelected);if(job)return repairsDetail(job);repairsSelected=null;}
 const report=repairsReport,rows=repairsFiltered(),archived=rows.filter(repairsTerminal),active=rows.filter(job=>!repairsTerminal(job));
 root.innerHTML=`<div class="heading repairs-heading"><div><div class="eyebrow">СЕРВИСНАЯ МАСТЕРСКАЯ</div><h1>Ремонты телефонов</h1><p>От приёмки до выдачи. Понятно, кто делает, чего ждём и сколько стоит работа.</p></div>${!technician()?'<button type="button" class="primary" onclick="repairIntakeDialog()">＋ Принять телефон</button>':''}</div><div class="repairs-summary"><section><span>Активных заказов</span><strong>${report.summary?.active??report.repairs.filter(j=>!repairsTerminal(j)).length}</strong><small>В работе и ожидании</small></section><section><span>Готовы к выдаче</span><strong>${report.summary?.ready??report.repairs.filter(j=>j.status==='ready').length}</strong><small>Можно связаться с клиентом</small></section><section><span>Ожидают решения</span><strong>${report.repairs.filter(j=>['awaiting_approval','awaiting_parts'].includes(j.status)).length}</strong><small>Согласование или запчасть</small></section><section><span>Выдано</span><strong>${report.summary?.delivered??report.repairs.filter(j=>j.status==='delivered').length}</strong><small>За всё время, в выбранной точке</small></section></div><section class="panel repairs-toolbar"><label class="repairs-search-label">Найти ремонт<input type="search" id="repairs-search" value="${esc(repairsQuery)}" maxlength="200" placeholder="Заказ, клиент, телефон, серийник"></label><label>Статус<select id="repairs-status-filter">${repairsStatusOptions(repairsStatus)}</select></label><div class="repairs-view-switch"><button type="button" class="${repairsView==='board'?'primary':'secondary'}" onclick="repairsView='board';repairsRender()">Доска</button><button type="button" class="${repairsView==='list'?'primary':'secondary'}" onclick="repairsView='list';repairsRender()">Список</button></div></section><div id="repairs-results">${repairsView==='list'||['delivered','cancelled'].includes(repairsStatus)?repairsTableHTML(rows):repairsBoardHTML(active)+(archived.length?`<details class="repairs-archive"><summary>Завершённые и отменённые · ${archived.length}</summary>${repairsTableHTML(archived)}</details>`:'')}</div><p class="repairs-footnote">Запчасти списываются при выдаче — до этого они не зарезервированы. Перед выдачей система повторно проверит наличие и зафиксирует продажу один раз.</p>`;
 const input=$('repairs-search');input.oninput=()=>{repairsQuery=input.value;const filtered=repairsFiltered();$('repairs-results').innerHTML=repairsView==='list'||['delivered','cancelled'].includes(repairsStatus)?repairsTableHTML(filtered):repairsBoardHTML(filtered.filter(job=>!repairsTerminal(job)))+(filtered.some(repairsTerminal)?`<details class="repairs-archive"><summary>Завершённые и отменённые</summary>${repairsTableHTML(filtered.filter(repairsTerminal))}</details>`:'');repairsBindOpen($('repairs-results'));};$('repairs-status-filter').onchange=event=>{repairsStatus=event.target.value;repairsRender();};repairsBindOpen(root);
}
function repairsStartIntake(){repairsIntakeRequested=true;repairsSelected=null;go('repairs');}
async function repairsScreen(){const startIntake=repairsIntakeRequested;repairsIntakeRequested=false;const owner=[session.user.id,session.user.role,session.user.shop].join(':');if(owner!==repairsOwner){clearRepairsWorkspace();repairsOwner=owner;}const root=$('content'),request=++repairsRequest;root.innerHTML='<div class="small-empty">Загружаем заказы мастерской…</div>';const params=new URLSearchParams();if(scopeShop()>=0)params.set('shop',scopeShop());try{const report=await api('/api/repairs'+(params.size?'?'+params:''));if(request!==repairsRequest||tab!=='repairs'||root!==$('content'))return;repairsReport=report;repairsRender();if(startIntake)repairIntakeDialog();}catch(error){if(request===repairsRequest&&tab==='repairs'&&root===$('content'))root.innerHTML=`<div class="panel repairs-empty"><h2>Заказы не загружены</h2><p>${esc(error.message)}</p><button class="secondary" onclick="repairsScreen()">Повторить</button></div>`;}}
async function repairsMutate(body){
 if(repairsSaving)return;repairsSaving=true;
 const mutation=++repairsMutation,owner=session?.user.id,host=$('content'),form=$('form')?.firstElementChild;
 document.querySelectorAll('[data-repairs-save]').forEach(button=>button.disabled=true);
 try{
  const response=await api('/api/repairs',body);
  if(session?.user.id!==owner)return response;
  const state=await api('/api/state');
  if(session?.user.id!==owner)return response;
  data=state;
  if(tab==='repairs'&&host===$('content')) {
    if($('dialog').open&&$('form')?.firstElementChild===form)$('dialog').close();
    await repairsScreen();toast('Заказ сохранён');
  }
  return response;
 }catch(error){if(session?.user.id===owner)toast(error.message);return null;}
 finally{if(mutation===repairsMutation){repairsSaving=false;document.querySelectorAll('[data-repairs-save]').forEach(button=>button.disabled=false);}}
}
function repairContactDigits(value){
 const text=String(value||'').trim(),digits=text.replace(/\D/g,'');
 const national=text.startsWith('+7')?digits.slice(1):digits;
 return national.length===11&&/^[78]/.test(national)?national.slice(1):national;
}
function repairContactFormat(digits){
 if(!digits)return '+7 ';
 return '+7 ('+digits.slice(0,3)+(digits.length>3?') '+digits.slice(3,6):'')+(digits.length>6?'-'+digits.slice(6,8):'')+(digits.length>8?'-'+digits.slice(8):'');
}
function repairContactValidate(input){
 const digits=repairContactDigits(input.value);
 input.setCustomValidity(digits.length===0||digits.length===10?'':'Введите номер полностью: +7 и ещё 10 цифр');
 return input.validity.valid;
}
function repairContactBind(input){
 if(!input)return;
 const keepPrefix=()=>{if(input.selectionStart===input.selectionEnd&&input.selectionStart<3)input.setSelectionRange(3,3);};
 input.onfocus=keepPrefix;input.onclick=keepPrefix;
 input.onkeydown=event=>{
  if(event.key==='End'&&!event.shiftKey){event.preventDefault();input.setSelectionRange(input.value.length,input.value.length);}
  else if(event.key==='Home'&&!event.shiftKey){event.preventDefault();input.setSelectionRange(3,3);}
  else if(['Backspace','ArrowLeft'].includes(event.key)&&input.selectionStart===input.selectionEnd&&input.selectionStart<=3)event.preventDefault();
 };
 input.oninput=()=>{
  const original=input.value,caret=input.selectionStart??original.length,atEnd=caret===original.length;
  const digits=repairContactDigits(original),prefix=original.trim().startsWith('+7')||(original.replace(/\D/g,'').length===11&&/^[78]/.test(original.replace(/\D/g,'')));
  const before=Math.max(0,original.slice(0,caret).replace(/\D/g,'').length-(prefix?1:0));
  input.value=repairContactFormat(digits);repairContactValidate(input);
  let position=3;
  if(atEnd)position=input.value.length;
  else if(before){let seen=0;for(let index=3;index<input.value.length;index++)if(/\d/.test(input.value[index])&&++seen===before){position=index+1;break;}}
  input.setSelectionRange(position,position);
 };
 repairContactValidate(input);
}
function repairIntakeDialog(){
 if(technician())return;
 const shops=data.shops.map((name,id)=>({name,id})).filter(shop=>priv()||shop.id===session.user.shop),shop=scopeShop()>=0?scopeShop():shops[0]?.id;
 show(`<div class="repairs-dialog-heading"><span class="eyebrow">ЗАЯВКА В ЦЕНТРАЛЬНУЮ МАСТЕРСКУЮ</span><h2>Принять телефон</h2><p>Точка принимает заявку. Ремонт, выдача и оплата выполняются в Центральном.</p></div><form class="repairs-form"><div class="grid2"><label>Клиент<input type="text" name="customerName" required maxlength="100" placeholder="Имя клиента" autocomplete="name"></label><label>Телефон для связи<input type="tel" name="contact" inputmode="tel" maxlength="24" value="+7 " placeholder="+7 (900) 000-00-00" autocomplete="tel"></label></div><div class="grid2"><label>Телефон / модель<input type="text" name="device" required maxlength="150" placeholder="Например, iPhone 13"></label><label>Серийный номер / IMEI<input type="text" name="serial" maxlength="100" placeholder="Если известен"></label></div><label>Что нужно сделать<textarea name="issue" required maxlength="1000" rows="3" placeholder="Опишите неисправность"></textarea></label><label>Точка приёма заявки<select name="shop">${shops.map(s=>`<option value="${s.id}" ${s.id===shop?'selected':''}>${esc(s.name)}</option>`).join('')}</select></label><p class="notice">Мастерская и касса ремонта: <b>Центральный</b>. На другой точке деньги за ремонт не принимаются.</p><p class="hint">Пароль телефона и код разблокировки здесь не сохраняются.</p><div class="repairs-intake-actions"><button type="button" class="secondary" data-repairs-save data-repair-cancel onclick="$('close-dialog').click()">Отмена</button><button type="submit" class="primary" data-repairs-save data-repair-create-request>Создать заказ</button></div></form>`,async(values,form)=>{if(!repairContactValidate(form.elements.contact)){form.elements.contact.reportValidity();return;}const contact=repairContactDigits(values.get('contact'));const response=await repairsMutate({action:'create_request',intakeShop:Number(values.get('shop')),customerName:values.get('customerName'),contact:contact?'+7'+contact:'',device:values.get('device'),serial:values.get('serial'),issue:values.get('issue')});if(response){repairsSelected=response.result||response.repair?.id;repairsRender();}});
 repairContactBind($('form').querySelector('[name=contact]'));
}
function repairsAllowedStatuses(job){if(Array.isArray(job.allowedStatuses))return job.allowedStatuses;return [];}
function repairsProgressHTML(job){
 const steps=[['Телефон и задача',true],['Цена и запчасти',Boolean(job.approved)],['Работа завершена',['ready','delivered'].includes(job.status)],['Выдан клиенту',job.status==='delivered']];
 const active=steps.findIndex(([,done])=>!done);
 return `<ol class="repairs-steps" aria-label="Шаги ремонта">${steps.map(([name,done],index)=>`<li class="${done?'done':index===active?'current':''}"><span>${done?'✓':index+1}</span><div><b>${name}</b><small>${done?'Готово':index===active?'Следующий шаг':'Дальше'}</small></div></li>`).join('')}</ol>`;
}
function repairsPartShortages(job){return (job.parts||[]).filter(part=>{const product=repairsReport?.partProducts.find(p=>p.id===part.product);return !product||(product.quantities?.[job.shop]??0)<part.quantity;});}
function repairsQuickActionHTML(job){
 const allowed=repairsAllowedStatuses(job),canEdit=Boolean(job.canEditEstimate??job.canEdit);
 if(repairsTerminal(job))return `<p>${job.status==='delivered'?'Оплата сохранена, запчасти списаны один раз.':'Заказ закрыт без выдачи и оплаты.'}</p>`;
 if(job.canDispatch)return '<div class="repair-routing-actions"><p>Передайте телефон в Центральную мастерскую. Там подтвердят получение.</p><button type="button" class="primary full" data-repair-action="dispatch" onclick="repairRouting(\'dispatch\')">Отправить в Центральный</button></div>';
 if(job.canAcceptWorkshop)return '<div class="repair-routing-actions"><p>Проверьте телефон, комплектность и номер, затем подтвердите фактическое получение.</p><button type="button" class="primary full" data-repair-action="accept_workshop" onclick="repairRouting(\'accept_workshop\')">Принять в мастерскую</button></div>';
 if(job.custody&&job.custody!=='workshop')return '<p>Заявка передана в Центральный. Работа начнётся после подтверждения получения телефона.</p>';
 if(job.canDeliver&&repairsPartShortages(job).length)return '<div class="repairs-stock-warning">Для выдачи не хватает запчастей на этой точке. Получите товар или передайте заказ руководителю, затем обновите данные.</div>';
 if(job.canDeliver)return `<p>Проверьте телефон вместе с клиентом, затем выберите способ оплаты.</p><div class="repairs-delivery-total"><span>К оплате</span><strong>${money(job.quote)}</strong></div><button type="button" class="primary full" onclick="repairDeliveryDialog()">Выдать и принять оплату</button>`;
 if(technician()&&job.status==='ready')return '<p>Работа завершена. Выдаёт телефон и принимает оплату кассир Центрального.</p>';
 if(repairsCashier())return '<p>Телефон принят. Ответственный сотрудник согласует смету и завершит работу. Здесь появится кнопка выдачи, когда заказ будет готов.</p>';
 if(job.status==='received'&&allowed.includes('diagnosing'))return `<p>Осмотрите телефон и уточните причину неисправности.</p><button type="button" class="primary full" data-repairs-save onclick="repairQuickStatus('diagnosing')">Начать диагностику</button>`;
 if(!job.approved&&(job.canApproveEstimate??repairsReport.canApproveEstimate)&&job.quote!==null&&job.serviceProduct)return '<div class="repair-approval-note"><p>Смета подготовлена. Проверьте стоимость и запчасти, подтвердите цену с клиентом.</p><button type="button" class="primary full" data-repair-action="approve" onclick="repairApproveEstimate()">Утвердить смету</button></div>';
 if(!job.approved)return canEdit?`<p>Выберите услугу, добавьте только нужные запчасти и согласуйте цену с клиентом.</p><button type="button" class="primary full" onclick="repairEstimateDialog()">Заполнить смету и запчасти</button>`:'<p>Дождитесь согласования сметы руководителем. Цена и запчасти пока не утверждены.</p>';
 if(['diagnosing','awaiting_approval','awaiting_parts'].includes(job.status)&&allowed.includes('in_progress'))return `<p>${job.partsAvailable===false?'Запчастей на точке недостаточно. Получите их перед выполнением работы.':'Смета согласована. Можно переходить к работе.'}</p><button type="button" class="primary full" data-repairs-save onclick="repairQuickStatus('in_progress')">${job.status==='awaiting_parts'?'Детали получены · начать ремонт':'Начать ремонт'}</button>`;
 if(job.status==='in_progress'&&allowed.includes('ready'))return `<p>Проверьте выполненную работу. После этого кассир сможет выдать телефон клиенту.</p><button type="button" class="primary full" data-repairs-save onclick="repairQuickStatus('ready')">Работа закончена · готов к выдаче</button>`;
 return '<p>Выберите следующий доступный этап ниже.</p>';
}
function repairsDetail(job){
 const root=$('content'),canCosts=repairsReport.canSeeCosts,terminal=repairsTerminal(job),canEdit=Boolean(job.canEditEstimate??job.canEdit),allowed=repairsAllowedStatuses(job),parts=job.parts||[],service=repairsReport.serviceProducts.find(p=>p.id===job.serviceProduct);
 const costs=canCosts?`<dl class="repairs-costs"><div><dt>Внешние запчасти / материалы</dt><dd>${money(job.externalCost??0)}</dd></div><div><dt>Работа / прочая себестоимость</dt><dd>${money(job.laborCost??0)}</dd></div>${job.status==='delivered'?`<div><dt>Себестоимость складских запчастей</dt><dd>${job.stockCost===null?'Неизвестна':money(job.stockCost??0)}</dd></div><div class="repairs-cost-total"><dt>Полная себестоимость</dt><dd>${job.totalCost===null?'Неизвестна':money(job.totalCost??0)}</dd></div><div><dt>Результат ремонта</dt><dd>${job.grossProfit===null?'Не определён':money(job.grossProfit??0)}</dd></div>`:`<div><dt>Оценка запчастей по текущему FIFO</dt><dd>${job.estimatedStockCost===null?'Неизвестна':money(job.estimatedStockCost??0)}</dd></div><div class="repairs-cost-total"><dt>Оценка полной себестоимости</dt><dd>${job.estimatedTotalCost===null?'Неизвестна':money(job.estimatedTotalCost??0)}</dd></div><div><dt>Ожидаемый результат</dt><dd>${job.estimatedGrossProfit===null?'Не определён':money(job.estimatedGrossProfit??0)}</dd></div>`}</dl>`:technician()?`<dl class="repairs-costs"><div><dt>Предложенные внешние материалы</dt><dd>${money(job.externalCost||0)}</dd></div><div><dt>Предложенная стоимость работы</dt><dd>${money(job.laborCost||0)}</dd></div></dl><p class="repair-proposal-note">Закупка партий, прибыль и расчёты доступны руководителю. Вашу смету утверждает администратор.</p>`:'<p class="hint">Закупка и себестоимость доступны руководителю.</p>';
 root.innerHTML=`<button type="button" class="export repairs-back" onclick="repairsGoHome();repairsRender()">← Все ремонты</button><div class="heading repairs-heading"><div><div class="eyebrow">ЗАКАЗ №${esc(job.number)} · ${esc(repairsShopName(job.shop))}</div><h1>${repairBdi(job.device)}</h1><p>${repairBdi(job.issue)}</p></div>${repairsBadge(job.status)}</div>${repairRouteHTML(job)}${!terminal?repairsProgressHTML(job):''}<div class="repairs-detail-layout"><div class="repairs-detail-main"><section class="panel repairs-detail-card"><div class="section-head"><h2>1. Телефон и клиент</h2><span class="repairs-created">Принят ${repairsDate(job.created)}</span></div><dl class="repairs-facts"><div><dt>Клиент</dt><dd>${repairBdi(job.customerName)}</dd></div><div><dt>Связь</dt><dd>${job.contact?repairBdi(job.contact):'Не указан'}</dd></div><div><dt>Серийный номер</dt><dd>${job.serial?repairBdi(job.serial):'Не указан'}</dd></div><div><dt>Мастер</dt><dd>${job.technician?repairBdi(job.technician):'Не назначен'}</dd></div></dl><div class="repairs-problem"><span>Что нужно сделать</span><p>${repairBdi(job.issue)}</p></div>${job.canEditIntake?'<button type="button" class="secondary" onclick="repairIntakeEditDialog()">Контакты и данные заказа</button>':''}</section><section class="panel repairs-detail-card"><div class="section-head"><h2>2. Цена и запчасти</h2><span class="${job.approved?'repairs-approved':'repairs-unapproved'}">${job.approved?'Согласовано':'Нужно согласовать'}</span></div><div class="repairs-work-line"><div><b>${service?.name?repairBdi(service.name):'Услуга ещё не выбрана'}</b><p>Полная цена для клиента — работа вместе с запчастями</p></div><strong>${job.quote===null?'—':money(job.quote)}</strong></div>${canEdit?`<button type="button" class="secondary repairs-estimate-button" onclick="repairEstimateDialog()">${technician()?'Изменить смету':'Изменить смету и мастера'}</button>`:''}${job.refundAmount?`<p class="repairs-refund-note">Возвращено клиенту: <b>${money(job.refundAmount)}</b>. После возвратов: <b>${money(job.netRevenue)}</b>.</p>`:''}${parts.length?`<div class="repairs-parts-list">${parts.map(part=>`<div><span>${part.name?repairBdi(part.name):'Запчасть'}</span><b>${part.quantity} шт.</b></div>`).join('')}</div>`:'<p class="hint">Запчасти со склада не выбраны. Если они не нужны, смету можно согласовать без них.</p>'}${job.partsAvailable===false||(!terminal&&(canEdit||job.canDeliver)&&repairsPartShortages(job).length)?'<div class="repairs-stock-warning">Запчастей на точке недостаточно. Получите товар или измените состав сметы до выдачи.</div>':''}<p class="repairs-part-note">${job.status==='delivered'?'Использованные запчасти списаны при выдаче.':'Запчасти пока не зарезервированы. Наличие проверяется при выдаче.'}</p>${costs}${repairPaymentHTML(job)}${job.saleId&&!technician()&&canStore(job.shop)?`<button type="button" class="secondary" onclick="repairOpenSale('${esc(job.saleId)}')">Открыть продажу при выдаче →</button>`:''}</section><div id="repair-comments">${repairCommentsHTML(job)}</div><details class="panel repairs-detail-card repairs-history-section"><summary>История заказа · ${(job.history||[]).length} событий</summary><div class="repairs-history">${(job.history||[]).slice().reverse().map(event=>`<div><span class="repairs-history-dot"></span><div><b>${esc(repairsEventLabel(event))}</b><p>${event.actor?repairBdi(event.actor):'Сотрудник'}</p></div><time>${repairsDate(event.at)}</time></div>`).join('')}</div></details></div><section class="repairs-action-panel panel"><span class="eyebrow">${terminal?'РЕЗУЛЬТАТ':'СЛЕДУЮЩИЙ ШАГ'}</span><h2>${job.status==='ready'?(technician()?'Готово к выдаче':'4. Выдать клиенту'):job.status==='delivered'?'Заказ завершён':job.status==='cancelled'?'Заказ отменён':job.status==='received'?'Диагностика':!job.approved&&job.status!=='received'?'2. Согласовать смету':'3. Выполнить работу'}</h2>${repairsQuickActionHTML(job)}${allowed.length?`<div class="repairs-other-actions"><label>Другой этап<select id="repair-next-status">${allowed.map(status=>`<option value="${status}">${esc(repairsLabels[status]||status)}</option>`).join('')}</select></label><button type="button" class="secondary full" data-repairs-save onclick="repairSetStatus()">Обновить статус</button></div>`:''}<div class="repairs-action-footnote"><b>${job.technician?repairBdi(job.technician):'Мастер не назначен'}</b><span>${esc(repairsShopName(job.shop))}</span></div></section></div>`;
 const pending=[...root.querySelectorAll('[data-comment-retry]')]
   .filter(button=>!repairTranslationAttempts.has(button.dataset.commentRetry)).slice(-4);
 for(const button of pending){
  const id=button.dataset.commentRetry;
  repairTranslationAttempts.add(id);
  if(repairTranslationAttempts.size>1000)repairTranslationAttempts.delete(repairTranslationAttempts.values().next().value);
  void repairRetryComment(button,true);
 }
}
function repairQuickStatus(status){const job=repairsReport?.repairs.find(job=>job.id===repairsSelected);if(!job||!repairsAllowedStatuses(job).includes(status))return toast('Этот этап недоступен');repairsMutate({action:'status',id:job.id,status});}
function repairOpenSale(id){tab='sale';currentDoc=id;render();}
function repairSetStatus(){const job=repairsReport.repairs.find(job=>job.id===repairsSelected),status=$('repair-next-status')?.value;if(!job||!status)return;if(status==='cancelled'&&!confirm('Отменить заказ? Склад и касса не изменятся.'))return;repairsMutate({action:'status',id:job.id,status});}
function repairEstimateDialog(){
 const job=repairsReport.repairs.find(job=>job.id===repairsSelected);if(!job||!(repairsReport.canProposeEstimate??repairsReport.canSeeCosts)||!(job.canEditEstimate??job.canEdit)||repairsTerminal(job))return;
 const products=repairsReport.partProducts||[],services=repairsReport.serviceProducts||[],canApprove=repairsReport.canApproveEstimate??priv();
 const row=product=>`<label class="repairs-part-input" data-part-row="${esc(product.id)}"><span>${repairBdi(product.name)}<small>На этой точке: ${product.quantities?.[job.shop]??0} шт.</small></span><input type="number" min="0" step="1" max="1000000" data-repair-part="${esc(product.id)}" value="${job.parts?.find(part=>part.product===product.id)?.quantity||0}" aria-label="Количество ${esc(product.name)}"><button type="button" class="export" data-remove-part="${esc(product.id)}" aria-label="Убрать ${esc(product.name)}">×</button></label>`;
 show(`<div class="repairs-dialog-heading"><span class="eyebrow">ШАГ 2 · ЗАКАЗ №${esc(job.number)}</span><h2>Смета ремонта</h2><p>Выберите услугу, добавьте нужные запчасти и задайте одну полную цену для клиента.</p></div><form class="repairs-form"><div class="repairs-estimate-block"><h3>Что делаем и сколько берём</h3><label>Услуга в продаже<select name="serviceProduct" required><option value="">Выберите услугу</option>${services.map(product=>`<option value="${esc(product.id)}" ${job.serviceProduct===product.id?'selected':''}>${esc(product.name)} · ${money(product.sell)}</option>`).join('')}</select></label>${!services.length?'<p class="error">Сначала создайте услугу в разделе «Услуги».</p>':''}<label>Полная цена для клиента, ₽<input type="text" inputmode="decimal" name="quote" value="${job.quote===null?'':job.quote/100}" required placeholder="Например, 3500"></label><p class="hint">Это вся сумма к оплате, включая выбранные запчасти. Себестоимость ниже не прибавляется к ней.</p></div><fieldset class="repairs-parts-editor"><legend>Какие запчасти нужны</legend><label>Найти запчасть<input type="search" id="repair-part-search" placeholder="Название детали" autocomplete="off"></label><div id="repair-part-results" class="repair-part-results" aria-live="polite"></div><h3>Выбрано в смету</h3><div id="repair-selected-parts">${products.filter(product=>job.parts?.some(part=>part.product===product.id)).map(row).join('')}</div><p id="repair-parts-empty" class="hint" ${job.parts?.length?'hidden':''}>Пока ничего не выбрано. Для ремонта без складских деталей оставьте список пустым.</p><p class="hint">Укажите количество. Списание произойдёт при выдаче, до неё это не резерв.</p></fieldset><details class="repairs-direct-costs" open><summary>Себестоимость и ответственный</summary>${!technician()?`<label>Мастер<input type="text" name="technician" value="${esc(job.technician||'')}" maxlength="100" placeholder="Имя ответственного мастера"></label>`:''}<div class="grid2"><label>Внешние запчасти / материалы, ₽<input type="text" inputmode="decimal" name="externalCost" value="${(job.externalCost||0)/100}"></label><label>Работа / прочая себестоимость, ₽<input type="text" inputmode="decimal" name="laborCost" value="${(job.laborCost||0)/100}"></label></div><p class="hint">Стоимость складских деталей считается по их фактической закупке. Эти поля — дополнительные прямые затраты, их не нужно включать повторно.</p></details>${canApprove?`<label class="check"><input type="checkbox" name="approved" ${job.approved?'checked':''}>Клиент согласовал полную цену и работы</label>`:'<p class="repair-proposal-note">Отправьте смету администратору. До утверждения начинать ремонт и выдавать телефон нельзя.</p>'}<button type="submit" class="primary full" data-repairs-save>${canApprove?'Сохранить смету':'Отправить смету'}</button></form>`,(values,form)=>{
  try{const parts=[...form.querySelectorAll('[data-repair-part]')].map(input=>({product:input.dataset.repairPart,quantity:Number(input.value)})).filter(part=>part.quantity>0);if(parts.some(part=>!Number.isSafeInteger(part.quantity)))throw Error('Количество запчастей должно быть целым');repairsMutate({action:'update',id:job.id,...(technician()?{}:{technician:values.get('technician')}),quote:repairsRubles(values.get('quote'),'Цена'),serviceProduct:values.get('serviceProduct'),externalCost:repairsRubles(values.get('externalCost'),'Материалы',true),laborCost:repairsRubles(values.get('laborCost'),'Работа',true),parts,...(canApprove?{approved:values.get('approved')==='on'}:{})});}catch(error){toast(error.message);}
 });
 const selected=$('repair-selected-parts'),input=$('repair-part-search'),results=$('repair-part-results');
 const bindRemove=()=>selected.querySelectorAll('[data-remove-part]').forEach(button=>button.onclick=()=>{button.closest('[data-part-row]').remove();$('repair-parts-empty').hidden=Boolean(selected.children.length);renderResults();});
 const renderResults=()=>{const q=input.value.trim().toLowerCase();const candidates=products.filter(p=>p.name.toLowerCase().includes(q)&&!selected.querySelector(`[data-part-row="${p.id}"]`)).slice(0,8);results.innerHTML=q?(candidates.map(p=>`<button type="button" class="repair-part-option" data-add-part="${esc(p.id)}"><b>${repairBdi(p.name)}</b><small>${p.quantities?.[job.shop]??0} шт. на точке</small><span>＋ Добавить</span></button>`).join('')||'<p class="hint">Запчасть не найдена или уже добавлена.</p>'):'<p class="hint">Введите название, затем нажмите «Добавить».</p>';results.querySelectorAll('[data-add-part]').forEach(button=>button.onclick=()=>{const product=products.find(p=>p.id===button.dataset.addPart);selected.insertAdjacentHTML('beforeend',row(product));selected.querySelector(`[data-repair-part="${product.id}"]`).value=1;$('repair-parts-empty').hidden=true;input.value='';bindRemove();renderResults();input.focus();});};
 input.oninput=renderResults;input.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();results.querySelector('[data-add-part]')?.click();}};bindRemove();renderResults();
}
function repairDeliveryDialog(){const job=repairsReport.repairs.find(job=>job.id===repairsSelected);if(!job)return;show(`<div class="repairs-dialog-heading"><span class="eyebrow">ВЫДАЧА ЗАКАЗА №${esc(job.number)}</span><h2>Телефон готов</h2><p>${esc(job.device)} · ${esc(job.customerName)}</p></div><div class="repairs-delivery-total"><span>Оплата ремонта</span><strong>${money(job.quote)}</strong></div><form class="repairs-form"><label>Способ оплаты<select name="payment"><option value="cash">Наличные</option><option value="card">Карта / безналичные</option></select></label><p class="hint">Продажа, списание запчастей и завершение заказа сохраняются вместе. При недостатке запчастей выдача не пройдёт.</p><button type="submit" class="primary full" data-repairs-save>Выдать телефон и сохранить оплату</button></form>`,values=>repairsMutate({action:'deliver',id:job.id,payment:values.get('payment')}));}

function repairIntakeEditDialog(){
 const job=repairsReport.repairs.find(job=>job.id===repairsSelected);if(!job?.canEditIntake)return;
 show(`<div class="repairs-dialog-heading"><h2>Данные заказа №${esc(job.number)}</h2><p>Контакты клиента, описание телефона и ответственный мастер.</p></div><form class="repairs-form"><label>Клиент<input type="text" name="customerName" required maxlength="100" value="${esc(job.customerName)}"></label><label>Контакт<input type="text" name="contact" maxlength="100" value="${esc(job.contact||'')}"></label><label>Телефон / модель<input type="text" name="device" required maxlength="150" value="${esc(job.device)}"></label><label>Серийный номер / IMEI<input type="text" name="serial" maxlength="100" value="${esc(job.serial||'')}"></label><label>Задача<textarea name="issue" required maxlength="1000" rows="3">${esc(job.issue)}</textarea></label><label>Мастер<input type="text" name="technician" maxlength="100" value="${esc(job.technician||'')}"></label><button type="submit" class="primary full" data-repairs-save>Сохранить данные</button></form>`,values=>repairsMutate({action:'update',id:job.id,customerName:values.get('customerName'),contact:values.get('contact'),device:values.get('device'),serial:values.get('serial'),issue:values.get('issue'),technician:values.get('technician')}));
}

function repairPaymentHTML(job){
 if(!repairsReport?.canSeeCosts||job.status!=='delivered'||!(job.externalCost+job.laborCost))return '';
 return `<section class="repair-payment-summary"><b>Расчёты по затратам ремонта</b><p>Оплачено из кассы: <strong>${money(job.paidDirectCost||0)}</strong><br>Осталось выплатить: <strong>${money(job.unpaidDirectCost||0)}</strong></p><p>Эти затраты уже учтены в прибыли при выдаче. Выплата меняет только наличные — отдельный расход на ту же сумму не нужен.</p>${job.canSettle?'<button type="button" class="primary" onclick="repairPaymentDialog()">Оплатить затраты ремонта</button>':'<p>Прямые затраты оплачены.</p>'}</section>`;
}
function repairPaymentDialog(){
 const job=repairsReport?.repairs.find(job=>job.id===repairsSelected);if(!job?.canSettle||!priv())return;
 show(`<h2>Оплатить затраты ремонта</h2><p>Заказ №${esc(job.number)} · ${esc(job.device)}<br>Касса: ${esc(repairsShopName(job.shop))}</p><p>Осталось выплатить: <b>${money(job.unpaidDirectCost)}</b>. Можно оплатить часть суммы.</p><form class="repairs-form"><label>Сумма выплаты, ₽<input name="amount" inputmode="decimal" required value="${job.unpaidDirectCost/100}"></label><label>Назначение<textarea name="reason" required maxlength="500">Оплата работы и внешних материалов по ремонту №${esc(job.number)}</textarea></label><p class="hint">Выплата уменьшит наличные. Себестоимость и прибыль повторно не изменятся.</p><button type="submit" class="primary full" data-repairs-save>Сохранить выплату</button></form>`,async(values,form)=>{
  if(repairsSaving||busy)return;
  let body;try{body={type:'repair_payment',repair:job.id,shop:job.shop,amount:repairsRubles(values.get('amount')),reason:values.get('reason')};}catch(error){return toast(error.message);}
  const owner=session,button=form.querySelector('button');repairsSaving=true;busy=true;button.disabled=true;
  try{await api('/api/cash',body);if(owner!==session)return;$('dialog').close();repairsReport=null;await repairsScreen();toast('Выплата сохранена. Прибыль повторно не уменьшалась.');}
  catch(error){if(owner===session){toast(error.message);button.disabled=false;}}
  finally{if(owner===session){repairsSaving=false;busy=false;}}
 });
}

function workshopShell(){
 tab='repairs';selectedShop=1;filter=1;currentDoc=null;
 const locale=workshopLanguage();
 $('app').innerHTML=`<div class="shell lab-shell workshop-shell" lang="${locale}" dir="${locale==='ps'?'rtl':'ltr'}"><aside><div class="brand"><span class="brand-icon">А</span><div>АлиДжон<span>МАСТЕРСКАЯ</span></div></div><div class="workspace-caption">Центральный · кабинет мастера</div><div class="nav-scroll"><button class="nav active" onclick="go('repairs')"><span class="nav-icon">⌁</span><span class="nav-text">Заказы мастерской</span></button></div><div class="aside-bottom"><span class="user-avatar">${repairBdi(session.user.name[0])}</span><div class="user-identity"><div class="user-name">${repairBdi(session.user.name)}</div><small>Мастер ремонта</small></div><button class="user-settings" onclick="accountMenu()" aria-label="Настройки аккаунта">⋯</button><button class="user-settings" onclick="logout()" aria-label="Выйти из аккаунта">⤴</button></div></aside><main><header><div class="workspace-breadcrumb">${laboratoryMode?'<span class="lab-tag">LAB</span>':''}<b>Центральная мастерская</b></div><div class="workshop-header-actions"><label class="workshop-language"><select aria-label="Язык кабинета" onchange="workshopSetLanguage(this.value)"><option value="ru" lang="ru" ${locale==='ru'?'selected':''}>Русский</option><option value="ps" lang="ps" ${locale==='ps'?'selected':''}>پښتو</option></select></label><button class="secondary" onclick="refresh()">Обновить заказы</button></div></header>${laboratoryMode?'<div class="lab-notice"><span>Лаборатория · тестовые данные</span><small>Смету утверждает администратор. Выдача и оплата — в Центральном.</small></div>':''}<div class="mobile-nav"><button class="primary" onclick="go('repairs')">Все заказы</button><button class="secondary" onclick="accountMenu()">Аккаунт</button></div><section class="content" id="content"></section></main></div>`;
 return repairsScreen();
}
if(session?.user?.role==='technician'&&data)workshopShell();
function repairRouteHTML(job){
 if(job.intakeShop===undefined)return '';
 const states={intake:'На точке приёма · ждёт отправки',in_transit:'В пути в Центральный',workshop:'В Центральной мастерской',customer:'Выдан клиенту'};
 return `<section class="repair-route"><div class="repair-route-points"><span><small>Заявка принята</small><strong>${esc(repairsShopName(job.intakeShop))}</strong></span><i aria-hidden="true">→</i><span><small>Ремонт, выдача и оплата</small><strong>Центральный</strong></span></div><b class="repair-route-status" data-state="${esc(job.custody)}">${esc(states[job.custody]||'Уточните местонахождение')}</b><p>Телефон клиента учитывается в заявке и не является товаром на продажу.</p></section>`;
}
function repairRouting(action){const job=repairsReport?.repairs.find(job=>job.id===repairsSelected);if(!job)return;repairsMutate({action,id:job.id});}
function repairApproveEstimate(){const job=repairsReport?.repairs.find(job=>job.id===repairsSelected);if(!job||!repairsReport.canApproveEstimate)return;repairsMutate({action:'update',id:job.id,approved:true});}

function repairCommentListHTML(job){
 const locale=workshopLanguage();
 return (job.comments||[]).map(comment=>{
  const foreign=comment.language!==locale;
  const original=`<p dir="auto" lang="${comment.language}" data-workshop-original>${esc(comment.text)}</p>`;
  const content=foreign&&comment.translation
   ? `<small>Машинный перевод</small><p dir="auto" lang="${locale}" data-workshop-original>${esc(comment.translation)}</p><details><summary>Показать оригинал</summary>${original}</details>`
   : original+(foreign?`<small>${repairsReport.translationEnabled?'Перевод недоступен':'Перевод не подключён'}</small>${repairsReport.translationEnabled?` <button type="button" class="export" data-comment-retry="${esc(comment.id)}" onclick="repairRetryComment(this)">Повторить перевод</button>`:''}`:'');
  return `<article><header><b>${repairBdi(comment.actor)}</b><time dir="ltr">${repairsDate(comment.at)}</time></header>${content}</article>`;
 }).join('')||'<p class="hint">Пока нет комментариев</p>';
}
function repairCommentsHTML(job){
 const locale=workshopLanguage();
 const form=job.canComment?`<form class="repair-comment-form" onsubmit="repairSendComment(event)"><label>Комментарий или результат диагностики<textarea name="text" dir="auto" maxlength="1000" rows="3" required></textarea></label><div><label>Язык комментария<select name="language"><option value="ru" lang="ru" ${locale==='ru'?'selected':''}>Русский</option><option value="ps" lang="ps" ${locale==='ps'?'selected':''}>پښتو</option></select></label><button class="primary" type="submit" data-repairs-save>Добавить комментарий</button></div></form>`:'';
 return `<section class="panel repairs-detail-card repair-comments"><h2>Комментарии к ремонту</h2><div class="repair-comment-list">${repairCommentListHTML(job)}</div>${form}</section>`;
}
async function repairSendComment(event){
 event.preventDefault();
 const form=event.currentTarget,jobId=repairsSelected;
 const values=new FormData(form);
 // Pashto and Russian use distinct scripts. A mixed text keeps the selected language.
 const text=values.get('text');
 const pashto=/[\u0600-\u06ff]/u.test(text),russian=/[А-Яа-яЁё]/u.test(text);
 const language=pashto===russian?values.get('language'):pashto?'ps':'ru';
 await repairsMutate({action:'comment',id:jobId,text,language});
}
async function repairRetryComment(button,automatic=false){
 const owner=session,jobId=repairsSelected,commentId=button.dataset.commentRetry;
 button.disabled=true;
 button.textContent='Ожидаем перевод';
 try{
  const result=await api('/api/repairs',{action:'translate_comment',id:jobId,commentId});
  if(owner!==session||jobId!==repairsSelected||!$('repair-comments'))return;
  if(result.status==='ready'){
   const report=await api('/api/repairs');
   if(owner!==session||jobId!==repairsSelected||!$('repair-comments'))return;
   const source=report.repairs.find(job=>job.id===jobId),job=repairsReport?.repairs.find(job=>job.id===jobId);
   if(source&&job){
    const translated=source.comments?.find(comment=>comment.id===commentId);
    const comment=job.comments?.find(item=>item.id===commentId);
    if(!translated?.translation||!comment)return;
    comment.translation=translated.translation;
    $('repair-comments').querySelector('.repair-comment-list').innerHTML=repairCommentListHTML(job);
   }
   return;
  }
  if(!automatic)toast(workshopText(result.status==='unconfigured'?'Перевод не подключён':'Перевод недоступен'));
 }catch(error){if(!automatic&&owner===session)toast(error.message);}
 finally{button.disabled=false;button.textContent='Повторить перевод';}
}
