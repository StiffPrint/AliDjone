import {AccessError,priv} from './warehouse.mjs';

// A projection only: no read markers or stock movements. Pending until fully accepted.
export function transferNotifications(state,user,options={}) {
 const privileged=priv(user);
 if(!privileged&&!['manager','cashier'].includes(user.role))throw new AccessError('Входящие перемещения недоступны');
 let shop=null;
 if(options.shop!==undefined && options.shop!==null && options.shop!=='') {
  if(!['number','string'].includes(typeof options.shop)||!/^[0-2]$/.test(String(options.shop)))throw Error('Выберите точку');
  shop=Number(options.shop);
 }
 if(!privileged){if(!Number.isInteger(user.shop)||user.shop<0||user.shop>2||(shop!==null&&shop!==user.shop))throw new AccessError('Входящие доступны только для вашей точки');shop=user.shop;}
 const units=new Map(state.units.map(unit=>[unit.id,unit]));
 const pending=state.documents.filter(d=>d.type==='transfer'&&['in_transit','partial'].includes(d.status)&&(shop===null||d.to===shop)).map(d=>{
  const lines=d.lines.map(line=>{
   const accepted=line.accepted||0,acceptedIds=new Set(line.accepted_ids||[]);
   return {id:line.id,product:line.product,name:line.name,barcode:line.barcode,quantity:line.quantity,accepted,remaining:Math.max(0,line.quantity-accepted),serials:(line.serial_ids||[]).filter(id=>!acceptedIds.has(id)).map(id=>units.get(id)?.serial).filter(Boolean)};
  }).filter(line=>line.remaining>0);
  return {id:d.id,number:d.number,shop:d.shop,to:d.to,sourceName:state.shops[d.shop],destinationName:state.shops[d.to],status:d.status,created:d.created,lines,remainingUnits:lines.reduce((n,line)=>n+line.remaining,0)};
 }).filter(d=>d.remainingUnits>0).reverse();
 return {shop,pending,count:pending.length,remainingUnits:pending.reduce((n,d)=>n+d.remainingUnits,0)};
}
