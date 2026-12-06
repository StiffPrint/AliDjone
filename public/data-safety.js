'use strict';
let dataSafetyRequest=0,dataSafetyTimer=null;
function clearDataSafety(){dataSafetyRequest++;clearTimeout(dataSafetyTimer);dataSafetyTimer=null;}
function dataSafetyHTML(report) {
 const latest=report.latest,format=value=>new Date(value).toLocaleString('ru-RU'),size=bytes=>bytes>=1048576?(bytes/1048576).toFixed(1)+' МБ':Math.ceil(bytes/1024)+' КБ';
 const good=Boolean(latest?.verified)&&!report.lastError;
 return `<div class="data-safety-state ${good?'is-good':'needs-attention'}"><b>${good?'Последняя копия проверена':report.lastError?'Нужно проверить резервирование':report.enabled?'Первая копия ещё готовится':'Автоматические копии не включены'}</b><span>${latest?esc(format(latest.createdAt))+' · '+esc(size(latest.bytes)):'Создайте проверенную копию перед началом работы.'}</span></div><dl class="data-safety-facts"><div><dt>Автоматически</dt><dd>${report.enabled?'После изменений через '+report.afterChangeSeconds+' сек. и каждый '+report.intervalMinutes+' мин.':'Не включено'}</dd></div><div><dt>Сохранено копий</dt><dd>${report.retainedCopies} / ${report.retain}</dd></div><div><dt>Хранение</dt><dd>${report.storage.outsideCode?'Отдельно от кода сайта':'В рабочей папке приложения'}</dd></div><div><dt>Дополнительная копия</dt><dd>${report.storage.mirrorConfigured?(report.storage.mirror?.verified?'Проверена':'Требует проверки'):'Хранилище не подключено'}</dd></div></dl>${report.lastError?'<p class="error">Последнее копирование завершилось ошибкой. Предыдущие копии сохранены. Попробуйте создать копию сейчас.</p>':''}<p class="hint">Обновление сайта сохраняет рабочую базу. Полная копия восстанавливает товары, остатки, документы, деньги, сотрудников и ремонты. CSV каталога содержит только карточки.</p><div class="data-safety-actions"><button type="button" class="primary" id="data-safety-run" onclick="dataSafetyRun(this)" ${report.running||!report.enabled?'disabled':''}>${report.running?'Создаём копию…':'Создать копию сейчас'}</button><a class="secondary" href="/api/backup">Скачать полную копию</a><button type="button" class="secondary" onclick="restoreBackupDialog()">Восстановить из копии</button></div><p class="hint">Для защиты от потери компьютера или сервера храните скачанную копию на другом устройстве или подключите отдельное хранилище.</p>`;
}
async function dataSafetyMount(element=$('data-safety-status')) {
 if(!element||session?.user?.role!=='admin')return;
 const owner=session,request=++dataSafetyRequest;clearTimeout(dataSafetyTimer);
 try{const report=await api('/api/backups/status');if(request!==dataSafetyRequest||owner!==session||!element.isConnected)return;element.innerHTML=dataSafetyHTML(report);dataSafetyTimer=setTimeout(()=>{if(element.isConnected&&tab==='admin'&&owner===session)dataSafetyMount(element);},30000);}
 catch(error){if(owner===session&&element.isConnected)element.innerHTML='<p class="error">Не удалось проверить сохранность копий. '+esc(error.message)+'</p>';}
}
async function dataSafetyRun(button) {
 const element=$('data-safety-status'),owner=session;button.disabled=true;button.textContent='Создаём копию…';
 try{await api('/api/backups/run',{});if(owner===session&&element?.isConnected){await dataSafetyMount(element);toast('Полная копия создана и проверена');}}
 catch(error){if(owner===session){toast(error.message);if(element?.isConnected)await dataSafetyMount(element);}}
}
if(session?.user?.role==='admin'&&$('data-safety-status'))dataSafetyMount();
