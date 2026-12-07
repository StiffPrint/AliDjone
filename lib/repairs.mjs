import { apply, priv, AccessError, uid, now, audit, integer } from './warehouse.mjs';

export const REPAIR_STATUSES=['received','diagnosing','awaiting_approval','awaiting_parts','in_progress','ready','delivered','cancelled'];
const graph={received:['diagnosing','cancelled'],diagnosing:['awaiting_approval','awaiting_parts','in_progress','cancelled'],awaiting_approval:['diagnosing','awaiting_parts','in_progress','cancelled'],awaiting_parts:['in_progress','cancelled'],in_progress:['awaiting_parts','ready','cancelled'],ready:['in_progress'],delivered:[],cancelled:[]};
const terminal=job=>['delivered','cancelled'].includes(job.status);
const text=(value,label,max=200,required=false)=>{if(typeof value!=='string'||value.length>max||/[\u0000-\u001f\u007f]/.test(value))throw Error('Проверьте поле: '+label);const result=value.trim();if(required&&!result)throw Error('Заполните поле: '+label);return result;};
const sum=(a,b)=>{const value=a+b;if(!Number.isSafeInteger(value)||value<0||value>1e12)throw Error('Стоимость ремонта слишком велика');return value;};
const technician=user=>user.role==='technician';
const routed=job=>Object.hasOwn(job,'intakeShop');
const access=(user,shop)=>{if(!['admin','leader','manager','cashier','technician'].includes(user.role))throw new AccessError('Ремонты недоступны');if(!Number.isInteger(shop)||shop<0||shop>2)throw Error('Выберите точку');if(technician(user)&&user.shop!==1)throw new AccessError('Мастер работает только в Центральном');if(!priv(user)&&user.shop!==shop)throw new AccessError('Доступны ремонты только своей точки');};
const matchesShop=(job,shop)=>job.shop===shop||(routed(job)&&job.intakeShop===shop);
const canWork=(user,job)=>(priv(user)||user.shop===job.shop)&&(!routed(job)||job.custody==='workshop');
const canPropose=user=>priv(user)||technician(user);
function jobAccess(user,job){access(user,priv(user)?job.shop:user.shop);if(!priv(user)&&!(technician(user)?job.shop===1:matchesShop(job,user.shop)))throw new AccessError('Доступны ремонты только своей точки');}
const canComment=(user,job)=>!terminal(job)&&(priv(user)||canWork(user,job)||(!technician(user)&&matchesShop(job,user.shop)));
const commentLanguage=value=>{
 if(!['ru','ps'].includes(value))throw Error('Выберите язык комментария');
 return value;
};
function commentText(value,max=1000){
 if(typeof value!=='string')throw Error('Проверьте поле: Комментарий');
 const original=value.replace(/\r\n?/g,'\n').trim();
 text(original.replace(/[\n\t]/g,' '),'Комментарий',max,true);
 return original;
}
export function repairCommentForTranslation(state,user,repairId,commentId){
 const job=state.repairs.find(item=>item.id===repairId);
 if(!job)throw Error('Ремонт не найден');
 jobAccess(user,job);
 const comment=job.comments?.find(item=>item.id===commentId);
 if(!comment)throw Error('Комментарий не найден');
 return comment;
}
export function saveRepairCommentTranslation(state,user,repairId,commentId,translation){
 const comment=repairCommentForTranslation(state,user,repairId,commentId);
 if(comment.translation)return false;
 comment.translation=commentText(translation,4000);
 return true;
}
const canDispatch=(user,job)=>routed(job)&&job.custody==='intake'&&!terminal(job)&&!technician(user)&&(priv(user)||user.shop===job.intakeShop);
const canAccept=(user,job)=>routed(job)&&job.custody==='in_transit'&&!terminal(job)&&(priv(user)||user.shop===1);
const event=(job,user,message)=>{job.updated=now();job.history.push({at:job.updated,actor:user.name,actorId:user.id,status:job.status,message});if(job.history.length>1000)throw Error('Превышено число изменений ремонта');};
const service=(state,id)=>{const p=state.products.find(p=>p.id===id);if(!p||p.kind!=='service')throw Error('Выберите услугу ремонта из каталога');return p;};
// A read-only quote aid. Parts remain unreserved; final cost is checked at delivery.
function estimateParts(state,job) {
 let stockCost=0,available=true,known=true;
 for(const part of job.parts) {
  const balance=state.balances[part.product]?.[job.shop]??0;
  if(part.quantity>balance){available=false;known=false;continue;}
  const lots=state.lots.filter(l=>l.product===part.product&&l.shop===job.shop&&l.quantity>0);
  const tracked=lots.reduce((n,l)=>n+l.quantity,0),legacy=Math.max(0,balance-tracked);
  let remaining=part.quantity;
  const unknownOpening=Math.min(remaining,legacy);remaining-=unknownOpening;if(unknownOpening)known=false;
  for(const lot of lots) {
   const quantity=Math.min(remaining,lot.quantity);remaining-=quantity;
   if(quantity&&lot.buy===null)known=false;
   else if(quantity){const next=stockCost+quantity*lot.buy;if(!Number.isSafeInteger(next)||next>1e12)known=false;else stockCost=next;}
   if(!remaining)break;
  }
  if(remaining)known=false;
 }
 const total=known?stockCost+job.externalCost+job.laborCost:null;
 const safeTotal=total!==null&&Number.isSafeInteger(total)&&total<=1e12?total:null;
 return {partsAvailable:available,estimatedStockCost:known?stockCost:null,estimatedTotalCost:safeTotal,estimatedGrossProfit:job.quote!==null&&safeTotal!==null?job.quote-safeTotal:null};
}
function viewJob(job,user,state) {
 const out=structuredClone(job),visible=priv(user);
 out.canSettle=false;
 if(visible) {
  out.paidDirectCost=state.cash.filter(entry=>entry.type==='repair_payment'&&entry.repair===job.id).reduce((total,entry)=>sum(total,entry.amount),0);
  // These are the fixed delivered costs, even if the customer later receives a
  // service refund. Refunding revenue does not undo work or an actual payment.
  out.unpaidDirectCost=job.externalCost+job.laborCost-out.paidDirectCost;
  out.canSettle=job.status==='delivered'&&out.unpaidDirectCost>0;
 }
 if(visible && !terminal(job))Object.assign(out,estimateParts(state,job));
 if(job.saleId) {
  const returns=state.documents.filter(d=>d.type==='customer_return'&&d.status==='posted'&&d.sale===job.saleId);
  out.refundAmount=returns.reduce((n,d)=>n+d.lines.reduce((a,l)=>a+l.quantity*l.sell,0),0);
  out.netRevenue=job.quote-out.refundAmount;
  if(visible) {
   const stockReturns=returns.flatMap(d=>d.lines).filter(l=>l.product!==job.serviceProduct);
   const returnedCost=stockReturns.some(l=>l.cost===null)?null:stockReturns.reduce((n,l)=>n+l.cost,0);
   out.deliveryGrossProfit=job.grossProfit;
   out.grossProfit=job.totalCost===null||returnedCost===null?null:out.netRevenue-job.totalCost+returnedCost;
  }
 }
 if(!visible){for(const key of ['stockCost','totalCost','grossProfit','deliveryGrossProfit','estimatedStockCost','estimatedTotalCost','estimatedGrossProfit','paidDirectCost','unpaidDirectCost'])delete out[key];if(!technician(user)){delete out.externalCost;delete out.laborCost;}}
 if(technician(user))for(const key of ['refundAmount','netRevenue','payment','saleId'])delete out[key];
 out.canComment=canComment(user,job);
 out.canEditEstimate=canPropose(user)&&canWork(user,job)&&!terminal(job);
 out.canApproveEstimate=priv(user)&&canWork(user,job)&&!terminal(job)&&!job.approved&&job.quote!==null&&Boolean(job.serviceProduct);
 out.canEdit=out.canEditEstimate;
 out.canEditIntake=!terminal(job)&&(priv(user)||(!technician(user)&&user.role!=='cashier'&&canWork(user,job)));
 out.canDispatch=canDispatch(user,job);out.canAcceptWorkshop=canAccept(user,job);
 out.canDeliver=!technician(user)&&canWork(user,job)&&job.status==='ready'&&job.approved&&job.quote!==null&&Boolean(job.serviceProduct);
 out.allowedStatuses=user.role==='cashier'||!canWork(user,job)?[]:(graph[job.status]||[]).filter(status=>(status!=='ready'||job.approved)&&(!routed(job)||status!=='in_progress'||job.approved)&&(!technician(user)||status!=='cancelled'));
 return out;
}
export function repairView(state,user,rawShop) {
 let shop=rawShop===undefined||rawShop===null||rawShop===''?null:Number(rawShop);
 if(shop!==null&&(!/^[0-2]$/.test(String(rawShop))||!Number.isInteger(shop)))throw Error('Выберите точку');
 if(!priv(user)){access(user,user.shop);if(shop!==null&&shop!==user.shop)throw new AccessError('Доступны ремонты только своей точки');shop=user.shop;}
 const jobs=(state.repairs||[]).filter(job=>shop===null||(technician(user)?job.shop===shop:matchesShop(job,shop)));
 return {repairs:jobs.slice().reverse().map(job=>viewJob(job,user,state)),summary:{active:jobs.filter(job=>!terminal(job)).length,ready:jobs.filter(job=>job.status==='ready').length,delivered:jobs.filter(job=>job.status==='delivered').length},canSeeCosts:priv(user),canProposeEstimate:canPropose(user),canApproveEstimate:priv(user),statuses:REPAIR_STATUSES,serviceProducts:state.products.filter(p=>p.kind==='service').map(p=>({id:p.id,name:[p.brand,p.name].filter(Boolean).join(' · '),sell:p.sell})),partProducts:state.products.filter(p=>p.kind==='other').map(p=>({id:p.id,name:[p.brand,p.name].filter(Boolean).join(' · '),quantities:state.balances[p.id].map((n,i)=>priv(user)||i===shop?n:0)}))};
}
export function repairAction(state,body,user,commentId) {
 const next=structuredClone(state);next.repairs??=[];
 const result=mutate(next,body,user,commentId);Object.assign(state,next);return result;
}
function mutate(state,body,user,commentId) {
 if(body.action==='create'||body.action==='create_request') {
  if(technician(user))throw new AccessError('Новые обращения принимают сотрудники точек');
  if(body.action==='create'&&!priv(user))throw new AccessError('Исторический ремонт создаёт только руководитель');
  const intakeShop=body.action==='create_request'?body.intakeShop:body.shop;
  access(user,intakeShop);
  if(state.repairs.length>=10000)throw Error('Достигнут предел заказов ремонта');
  const job={id:uid(),number:Math.max(0,...state.repairs.map(j=>j.number))+1,shop:body.action==='create_request'?1:intakeShop,status:'received',customerName:text(body.customerName,'Клиент',100,true),contact:text(body.contact||'','Контакт',200),device:text(body.device,'Телефон',200,true),serial:text(body.serial||'','Серийный номер',100),issue:text(body.issue,'Неисправность',1000,true),technician:'',quote:null,serviceProduct:null,approved:false,parts:[],externalCost:0,laborCost:0,created:now(),updated:now(),createdBy:user.id,history:[]};
  if(body.action==='create_request')Object.assign(job,{intakeShop,workshopShop:1,custody:intakeShop===1?'workshop':'intake'});
  event(job,user,'Телефон принят');state.repairs.push(job);audit(state,user,'Принят ремонт №'+job.number,{shop:job.shop});return job.id;
 }
 const job=state.repairs.find(j=>j.id===body.id);if(!job)throw Error('Ремонт не найден');jobAccess(user,job);
 if(body.action==='comment'){
  if(!canComment(user,job))throw new AccessError('Комментарий можно добавить в активный заказ после получения в мастерской');
  job.comments??=[];
  if(job.comments.length>=200)throw Error('Достигнут предел комментариев');
  job.comments.push({id:commentId||uid(),actor:user.name,at:now(),language:commentLanguage(body.language),text:commentText(body.text)});
  return job.id;
 }
 if(body.action==='dispatch'||body.action==='accept_workshop') {
  if(body.action==='dispatch') {if(routed(job)&&job.custody==='in_transit'&&!technician(user)&&(priv(user)||user.shop===job.intakeShop))return job.id;if(!canDispatch(user,job))throw new AccessError('Отправить может сотрудник точки приёма');job.custody='in_transit';event(job,user,'Телефон отправлен в Центральный');}
  else {if(routed(job)&&job.custody==='workshop'&&(priv(user)||user.shop===1))return job.id;if(!canAccept(user,job))throw new AccessError('Получение подтверждает Центральный после отправки');job.custody='workshop';if(technician(user)&&!job.technician)job.technician=user.name;event(job,user,'Телефон получен в Центральном');}
  audit(state,user,'Передача ремонта №'+job.number,{shop:job.shop});return job.id;
 }
 if(technician(user)&&body.action==='deliver')throw new AccessError('Мастер не выдаёт и не оплачивает ремонты');
 if(body.action==='deliver'&&job.status==='delivered'){if(!priv(user)&&user.shop!==job.shop)throw new AccessError('Выдаёт только Центральный');return job.id;}
 if(!canWork(user,job)&&!((body.action==='update'||body.action==='status')&&priv(user)))throw new AccessError('Сначала подтвердите получение в Центральном');
 if(terminal(job))throw Error('Завершённый ремонт не редактируется');
 if(body.action==='update') {
  if(user.role==='cashier')throw new AccessError('Кассир может принять и выдать согласованный ремонт');
  const costKeys=['quote','serviceProduct','parts','externalCost','laborCost'];
  if(Object.hasOwn(body,'approved')&&!priv(user))throw new AccessError('Смету утверждает только руководитель');
  if(body.approved===true&&!canWork(user,job))throw new AccessError('Сначала подтвердите получение в Центральном');
  if(costKeys.some(key=>Object.hasOwn(body,key))&&(!canPropose(user)||!canWork(user,job)))throw new AccessError('Смету составляют после получения в Центральном');
  const intakeKeys=['customerName','contact','device','serial','issue','technician'];
  if(intakeKeys.some(key=>Object.hasOwn(body,key))&&!priv(user)&&(technician(user)||!canWork(user,job)))throw new AccessError('Данные приёма изменяет сотрудник Центрального');
  for(const [key,label,max,required] of [['customerName','Клиент',100,true],['contact','Контакт',200,false],['device','Телефон',200,true],['serial','Серийный номер',100,false],['issue','Неисправность',1000,true],['technician','Мастер',100,false]])if(Object.hasOwn(body,key))job[key]=text(body[key],label,max,required);
  let estimateChanged=costKeys.some(key=>Object.hasOwn(body,key));
  for(const key of ['quote','externalCost','laborCost'])if(Object.hasOwn(body,key)){integer(body[key],'Укажите стоимость целыми копейками');if(job[key]!==body[key])estimateChanged=true;job[key]=body[key];}
  if(Object.hasOwn(body,'serviceProduct')){service(state,body.serviceProduct);if(job.serviceProduct!==body.serviceProduct)estimateChanged=true;job.serviceProduct=body.serviceProduct;}
  if(Object.hasOwn(body,'parts')) {
   if(!Array.isArray(body.parts)||body.parts.length>50)throw Error('Не более 50 видов запчастей');
   const seen=new Set();job.parts=body.parts.map(part=>{const p=state.products.find(p=>p.id===part.product);if(!p||p.kind!=='other'||seen.has(p.id))throw Error('Выберите уникальные количественные запчасти');seen.add(p.id);integer(part.quantity,'Укажите количество запчастей',1);return {product:p.id,name:p.name,quantity:part.quantity};});estimateChanged=true;
  }
  sum(job.externalCost,job.laborCost);
  if(estimateChanged)job.approved=false;
  if(Object.hasOwn(body,'approved')){if(typeof body.approved!=='boolean')throw Error('Подтвердите согласование сметы');if(body.approved){if(job.quote===null)throw Error('Укажите цену ремонта');service(state,job.serviceProduct);}job.approved=body.approved;}
  if(!job.approved&&(job.status==='ready'||(routed(job)&&(estimateChanged||Object.hasOwn(body,'approved'))&&((job.quote!==null&&job.serviceProduct)||job.status==='in_progress'))))job.status='awaiting_approval';
  event(job,user,'Данные ремонта обновлены');audit(state,user,'Изменён ремонт №'+job.number,{shop:job.shop});return job.id;
 }
 if(body.action==='status') {
  if(user.role==='cashier')throw new AccessError('Статус ремонта меняет мастер или руководитель');
  if(!canWork(user,job)&&body.status!=='cancelled')throw new AccessError('Сначала подтвердите получение в Центральном');
  if(technician(user)&&body.status==='cancelled')throw new AccessError('Мастер не отменяет заявки');
  if(!(graph[job.status]||[]).includes(body.status))throw Error('Недопустимый переход статуса');
  if(routed(job)&&body.status==='in_progress'&&(!job.approved||job.quote===null||!job.serviceProduct))throw Error('Сначала согласуйте цену и услугу ремонта');
  if(body.status==='ready'&&(!job.approved||job.quote===null||!job.serviceProduct))throw Error('Сначала согласуйте цену и услугу ремонта');
  job.status=body.status;event(job,user,body.status==='cancelled'?'Заказ отменён':'Изменён этап ремонта');audit(state,user,'Этап ремонта №'+job.number,{shop:job.shop});return job.id;
 }
 if(body.action!=='deliver')throw Error('Неизвестное действие ремонта');
 if(job.status!=='ready'||!job.approved||job.quote===null)throw Error('Выдаётся только готовый ремонт с согласованной ценой');
 if(!['cash','card'].includes(body.payment))throw Error('Выберите способ оплаты');
 service(state,job.serviceProduct);
 // Trusted internal sale: parts charged at zero, actual work charged at agreed quote.
 // Stock is checked and consumed at this final step, not reserved before delivery.
 const actor={...user,role:'admin'},saleId=apply(state,{action:'create',type:'sale',shop:job.shop,payment:body.payment,reason:'Ремонт №'+job.number},actor);
 apply(state,{action:'line',id:saleId,product:job.serviceProduct,quantity:1,sell:job.quote},actor);
 for(const part of job.parts)apply(state,{action:'line',id:saleId,product:part.product,quantity:part.quantity,sell:0},actor);
 apply(state,{action:'post',id:saleId},actor);
 const sale=state.documents.find(d=>d.id===saleId);sale.repair=job.id;
 const serviceLine=sale.lines.find(l=>l.product===job.serviceProduct),direct=sum(job.externalCost,job.laborCost);
 serviceLine.repairExtraCost=direct;serviceLine.cost=direct;serviceLine.lots=[{quantity:1,buy:direct}];
 const stockLines=sale.lines.filter(l=>l.product!==job.serviceProduct);let stock=0;
 for(const line of stockLines)if(line.cost===null){stock=null;break;}else stock=sum(stock,line.cost);
 job.stockCost=stock;job.totalCost=stock===null?null:sum(stock,direct);job.grossProfit=job.totalCost===null?null:job.quote-job.totalCost;
 job.saleId=sale.id;job.payment=body.payment;job.status='delivered';if(routed(job))job.custody='customer';job.delivered=now();event(job,user,'Телефон выдан, оплата проведена');audit(state,user,'Выдан ремонт №'+job.number,{shop:job.shop});return job.id;
}

export function validateRepairs(state) {
 if(state.repairs===undefined){if(state.cash?.some(entry=>entry.type==='repair_payment'||Object.hasOwn(entry,'repair')))throw Error('Выплата ссылается на отсутствующий ремонт');return;}
 if(!Array.isArray(state.repairs)||state.repairs.length>10000)throw Error('Некорректный список ремонтов');
 const ids=new Set(),numbers=new Set(),sales=new Set();
 for(const job of state.repairs) {
  if(!job||typeof job.id!=='string'||!job.id||job.id.length>100||/[\u0000-\u001f\u007f\"'<>]/.test(job.id)||ids.has(job.id)||!Number.isSafeInteger(job.number)||job.number<1||job.number>1e12||numbers.has(job.number)||!REPAIR_STATUSES.includes(job.status))throw Error('Некорректный ремонт');
  ids.add(job.id);numbers.add(job.number);access({role:'admin'},job.shop);
  text(job.customerName,'Клиент',100,true);text(job.device,'Телефон',200,true);text(job.contact,'Контакт',200);text(job.issue,'Неисправность',1000,true);text(job.serial,'Номер',100);text(job.technician,'Мастер',100);
  if(job.quote!==null)integer(job.quote);integer(job.externalCost);integer(job.laborCost);sum(job.externalCost,job.laborCost);
  if(typeof job.approved!=='boolean'||!Array.isArray(job.history)||job.history.length>1000||!Array.isArray(job.parts)||job.parts.length>50)throw Error('Некорректная смета ремонта');
  if(['intakeShop','workshopShop','custody'].some(key=>Object.hasOwn(job,key))) {
   if(!Number.isInteger(job.intakeShop)||job.intakeShop<0||job.intakeShop>2||job.workshopShop!==1||job.shop!==1||!['intake','in_transit','workshop','customer'].includes(job.custody))throw Error('Некорректная передача в Центральный');
   if((job.status==='delivered')!==(job.custody==='customer'))throw Error('Передача клиенту не совпадает с выдачей ремонта');
   if(['in_progress','ready'].includes(job.status)&&!job.approved)throw Error('Работа начата без согласования сметы');
   if(['intake','in_transit'].includes(job.custody)&&(job.intakeShop===1||!['received','cancelled'].includes(job.status)||job.approved||job.quote!==null||job.serviceProduct!==null||job.parts.length||job.externalCost||job.laborCost))throw Error('Ремонт начат до получения в Центральном');
  }
  if(!['created','updated'].every(key=>typeof job[key]==='string'&&Number.isFinite(Date.parse(job[key]))))throw Error('Некорректная дата ремонта');
  for(const item of job.history){if(!item||!REPAIR_STATUSES.includes(item.status)||typeof item.at!=='string'||!Number.isFinite(Date.parse(item.at)))throw Error('Некорректная история ремонта');text(item.actor,'Сотрудник',100,true);text(item.message,'Событие',200,true);}
  if(job.comments!==undefined){
   if(!Array.isArray(job.comments)||job.comments.length>200)throw Error('Некорректные комментарии ремонта');
   const commentIds=new Set();
   for(const comment of job.comments){
    if(!comment||typeof comment.id!=='string'||!/^[-\w]{1,100}$/.test(comment.id)||commentIds.has(comment.id)||typeof comment.at!=='string'||!Number.isFinite(Date.parse(comment.at)))throw Error('Некорректный комментарий');
    commentIds.add(comment.id);text(comment.actor,'Сотрудник',100,true);commentLanguage(comment.language);commentText(comment.text);
    if(comment.translation!==undefined)commentText(comment.translation,4000);
   }
  }
  const seen=new Set();for(const part of job.parts){const p=state.products.find(p=>p.id===part.product);if(!p||p.kind!=='other'||seen.has(p.id))throw Error('Некорректная запчасть');seen.add(p.id);integer(part.quantity,'Количество запчастей',1);}
  if(job.serviceProduct!==null)service(state,job.serviceProduct);
  if(job.approved&&(job.quote===null||!job.serviceProduct))throw Error('Неполное согласование ремонта');
  if(job.status==='delivered') {
   const sale=state.documents.find(d=>d.id===job.saleId);if(!sale||sale.type!=='sale'||sale.status!=='posted'||sale.repair!==job.id||sale.shop!==job.shop||sales.has(sale.id)||sale.payment!==job.payment||!job.approved)throw Error('Нарушена связь ремонта и оплаты');sales.add(sale.id);
   const line=sale.lines.find(l=>l.product===job.serviceProduct),direct=sum(job.externalCost,job.laborCost);
   if(!line||line.quantity!==1||line.sell!==job.quote||line.repairExtraCost!==direct||line.cost!==direct||sale.lines.length!==job.parts.length+1)throw Error('Суммы ремонта не совпадают с продажей');
   let stock=0;for(const part of job.parts){const row=sale.lines.find(l=>l.product===part.product);if(!row||row.quantity!==part.quantity||row.sell!==0)throw Error('Запчасти ремонта не совпадают с продажей');if(row.cost===null)stock=null;else if(stock!==null)stock=sum(stock,row.cost);}
   const total=stock===null?null:sum(stock,direct),profit=total===null?null:job.quote-total;
   if(job.stockCost!==stock||job.totalCost!==total||job.grossProfit!==profit)throw Error('Себестоимость ремонта не совпадает с документом');
  } else if(job.saleId!==undefined)throw Error('Незавершённый ремонт содержит оплату');
 }
 for(const d of state.documents)if(d.repair&&!state.repairs.some(job=>job.id===d.repair&&job.saleId===d.id))throw Error('Продажа ссылается на отсутствующий ремонт');
 const paid=new Map();
 for(const entry of state.cash||[]) {
  if(entry.type!=='repair_payment') {
   if(Object.hasOwn(entry,'repair'))throw Error('Ссылка на ремонт допустима только для выплаты его затрат');
   continue;
  }
  const job=typeof entry.repair==='string'&&state.repairs.find(item=>item.id===entry.repair);
  if(!job||job.status!=='delivered'||entry.shop!==job.shop)throw Error('Нарушена связь выплаты и выданного ремонта');
  integer(entry.amount,'Некорректная выплата ремонта',1);
  if(typeof entry.at!=='string'||!Number.isFinite(Date.parse(entry.at))||!Number.isFinite(Date.parse(job.delivered))||Date.parse(entry.at)<Date.parse(job.delivered))throw Error('Выплата предшествует выдаче ремонта');
  const total=sum(paid.get(job.id)||0,entry.amount);
  if(total>sum(job.externalCost,job.laborCost))throw Error('Выплаты превышают прямые затраты ремонта');
  paid.set(job.id,total);
 }
}
