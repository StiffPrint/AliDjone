'use strict';
let transferNoticeOwner='',transferNoticeRequest=0,transferNoticeTimer=null,transferNoticeReport=null,transferNoticeSeen=new Set(),transferNoticeData=null,transferInboxRequest=0;
const transferNoticeKey=()=>session?.user?[session.user.id,session.user.role,session.user.shop,scopeShop()].join(':'):'';
function clearTransferNotifications(){transferNoticeRequest++;transferInboxRequest++;transferNoticeOwner='';transferNoticeReport=null;transferNoticeSeen=new Set();transferNoticeData=null;if(transferNoticeTimer)clearInterval(transferNoticeTimer);transferNoticeTimer=null;}
function transferNoticeLocal(){
 const pending=incoming().map(d=>({id:d.id,number:d.number,shop:d.shop,to:d.to,sourceName:data.shops[d.shop],destinationName:data.shops[d.to],status:d.status,created:d.created,remainingUnits:d.lines.reduce((n,l)=>n+Math.max(0,l.quantity-(l.accepted||0)),0)})).filter(d=>d.remainingUnits>0);
 return {pending,count:pending.length,remainingUnits:pending.reduce((n,d)=>n+d.remainingUnits,0)};
}
function transferNoticeDraw(){
 const report=transferNoticeReport;if(!report)return;
 const bells=[$('transfer-notification-bell'),$('transfer-notification-sidebar')].filter(Boolean),banner=$('transfer-notification-banner');
 const signature=JSON.stringify(report.pending.map(d=>[d.id,d.number,d.sourceName,d.destinationName,d.status,d.remainingUnits]));
 for(const bell of bells)if(bell.dataset.signature!==signature){bell.dataset.signature=signature;bell.innerHTML=`<button type="button" class="transfer-bell ${report.count?'has-pending':''}" onclick="transferNotificationInbox()" aria-label="Входящие перемещения: ${report.count}" title="Входящие перемещения"><span aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></svg></span><span class="transfer-bell-label">Входящие</span>${report.count?`<b>${report.count}</b>`:''}</button>`;}
 if(banner && banner.dataset.signature!==signature){banner.dataset.signature=signature;banner.innerHTML=report.count?`<section class="transfer-alert" role="status"><div class="transfer-alert-icon" aria-hidden="true">⇢</div><div><strong>Нужно принять товар · ${report.count} перемещ.</strong><p>${report.count===1?`${esc(report.pending[0].sourceName)} <b>→</b> ${esc(report.pending[0].destinationName)}`:'Входящие поставки на выбранные точки'} · осталось принять ${report.remainingUnits} шт.</p><small>Пока товар в пути, получатель не может его продать.</small></div><button type="button" class="primary" onclick="transferNotificationInbox()">Проверить и принять</button></section>`:'';}
 document.querySelectorAll('button.nav[onclick="go(\'transfer\')"]').forEach(button=>{let badge=button.querySelector('.nav-count');if(report.count){if(!badge){badge=document.createElement('span');badge.className='nav-count';button.append(badge);}badge.textContent=report.count;}else badge?.remove();});
}
async function transferNotificationsRefresh(manual=false){
 if(!session?.user || document.visibilityState==='hidden')return;
 const owner=transferNoticeKey(),request=++transferNoticeRequest,params=new URLSearchParams();if(scopeShop()>=0)params.set('shop',scopeShop());
 try{
  const report=await api('/api/transfers/incoming'+(params.size?'?'+params:''));
  if(request!==transferNoticeRequest || owner!==transferNoticeKey())return;
  const fresh=report.pending.filter(d=>!transferNoticeSeen.has(d.id));
  transferNoticeSeen=new Set(report.pending.map(d=>d.id));transferNoticeReport=report;transferNoticeDraw();
  if(fresh.length && !manual)toast('Новое перемещение: '+fresh[0].sourceName+' → '+fresh[0].destinationName);
 }catch(error){if(manual && owner===transferNoticeKey())toast(error.message);}
}
function transferNotificationsMount(){
 const owner=transferNoticeKey();if(!owner)return;
 if(owner!==transferNoticeOwner){clearTransferNotifications();transferNoticeOwner=owner;}
 if(!transferNoticeReport || transferNoticeData!==data){transferNoticeReport=transferNoticeLocal();transferNoticeSeen=new Set([...transferNoticeSeen,...transferNoticeReport.pending.map(d=>d.id)]);transferNoticeData=data;}transferNoticeDraw();
 transferNotificationsRefresh();
 if(!transferNoticeTimer)transferNoticeTimer=setInterval(()=>transferNotificationsRefresh(),15000);
}
function transferNotificationInbox(){
 if(busy||scanPending)return toast('Дождитесь сохранения текущей операции');
 const report=transferNoticeReport;
 if(!report?.count)return show('<h2>Входящие перемещения</h2><p>Все отправленные на вашу точку товары приняты. Новые перемещения появятся здесь автоматически.</p>');
 show(`<h2>Входящие перемещения</h2><p>Проверьте фактическое количество и серийные номера. Приёмку можно провести частично.</p><div class="transfer-inbox">${report.pending.map(d=>`<article><div class="transfer-inbox-top"><b>Перемещение №${esc(d.number)}</b><span>${d.status==='partial'?'Принято частично':'В пути'}</span></div><div class="transfer-route"><span><small>Откуда</small><strong>${esc(d.sourceName)}</strong></span><i aria-hidden="true">→</i><span><small>Куда</small><strong>${esc(d.destinationName)}</strong></span></div><p>Осталось принять <b>${d.remainingUnits} шт.</b></p><button type="button" class="primary" data-open-incoming="${esc(d.id)}">Открыть и проверить товар</button></article>`).join('')}</div>`);
 $('form').querySelectorAll('[data-open-incoming]').forEach(button=>button.onclick=()=>openIncomingTransfer(button.dataset.openIncoming));
}
async function openIncomingTransfer(id){
 if(busy||scanPending)return toast('Дождитесь сохранения текущей операции');
 const owner=session,dialog=$('dialog'),form=$('form')?.firstElementChild,view=$('content'),selectedTab=tab,selectedDoc=currentDoc,request=++transferInboxRequest;
 const current=()=>request===transferInboxRequest&&owner===session&&dialog?.open&&$('form')?.firstElementChild===form&&view===$('content')&&selectedTab===tab&&selectedDoc===currentDoc;
 if(!current())return;
 try{
  const latest=await api('/api/state');if(!current())return;
  data=latest;
  const d=doc(id);if(!d || d.type!=='transfer')throw Error('Перемещение больше недоступно');
  if($('dialog').open)$('dialog').close();tab='transfer';currentDoc=id;render();
 }catch(error){if(current())toast(error.message);}
}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&session?.user)transferNotificationsRefresh();});

if(session?.user && data && $('transfer-notification-bell'))transferNotificationsMount();
