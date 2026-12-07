// Adds repairs only to the loopback laboratory and never touches an existing job list.
export async function seedRepairLaboratory(origin,credentials,products) {
 if(origin!=='http://127.0.0.1:5182')throw Error('Ремонты заполняются только в локальной лаборатории');
 const login=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(credentials.admin)});
 if(!login.ok)throw Error('Не удалось войти в лабораторию');
 const auth=await login.json(),cookie=login.headers.get('set-cookie').split(';')[0];let step=0;
 async function get(path){const r=await fetch(origin+path,{headers:{Cookie:cookie}});const data=await r.json();if(!r.ok)throw Error(data.error||'Ошибка чтения лаборатории');return data;}
 async function act(body,key){const r=await fetch(origin+'/api/repairs',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie,'X-CSRF-Token':auth.csrf,'Idempotency-Key':key||'lab-repair-seed-'+String(++step).padStart(6,'0')},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw Error(data.error||'Ошибка ремонта');return data.result;}
 const start=await get('/api/repairs');if(start.repairs.length)return {existing:true};
 async function create(customerName,device,issue,serial,shop=0){return act({action:'create',shop,customerName,contact:'Демо-контакт · не реальный клиент',device,serial,issue});}
 async function estimate(id,serviceProduct,quote,parts=[],externalCost=0,laborCost=0){return act({action:'update',id,technician:'Алексей · демо-мастер',serviceProduct,quote,parts,externalCost,laborCost,approved:true});}
 async function stage(id,status){return act({action:'status',id,status});}
 const intake=await create('Демо · клиент01','Xiaomi Redmi Note13','Быстро разряжается. Проверить аккумулятор.','DEMO-REPAIR-001');
 const diagnosis=await create('Демо · клиент02','iPhone13','Не включается задняя камера, нужна диагностика.','DEMO-REPAIR-002');await stage(diagnosis,'diagnosing');
 const waiting=await create('Демо · клиент03','iPhone12','Разбит дисплей. Ожидается поставка детали.','DEMO-REPAIR-003',1);await stage(waiting,'diagnosing');await estimate(waiting,products.repair,790000,[],440000,180000);await stage(waiting,'awaiting_parts');
 const progress=await create('Демо · клиент04','Samsung Galaxy A55','Замена дисплея после падения.','DEMO-REPAIR-004');await stage(progress,'diagnosing');await estimate(progress,products.repair,790000,[{product:products.screen,quantity:1}],20000,180000);await stage(progress,'in_progress');
 const ready=await create('Демо · клиент05','iPhone13','Замена задней камеры. Готов к выдаче.','DEMO-REPAIR-005');await stage(ready,'diagnosing');await estimate(ready,products.cameraService,550000,[{product:products.camera,quantity:1}],15000,140000);await stage(ready,'in_progress');await stage(ready,'ready');
 const delivered=await create('Демо · клиент06','iPhone13','Камера заменена, тестовая выдача и оплата картой.','DEMO-REPAIR-006');await stage(delivered,'diagnosing');await estimate(delivered,products.cameraService,550000,[{product:products.camera,quantity:1}],15000,140000);await stage(delivered,'in_progress');await stage(delivered,'ready');
 const before=(await get('/api/state')).products.find(p=>p.id===products.camera).quantities[0];
 await act({action:'deliver',id:delivered,payment:'card'},'lab-repair-delivery-once');
 await act({action:'deliver',id:delivered,payment:'card'},'lab-repair-delivery-once');
 await act({action:'deliver',id:delivered,payment:'card'},'lab-repair-delivery-again');
 const after=(await get('/api/state')).products.find(p=>p.id===products.camera).quantities[0];if(after!==before-1)throw Error('Запчасть списалась неверное число раз');
 const result=await get('/api/repairs');const closed=result.repairs.find(j=>j.id===delivered);
 if(closed.totalCost!==340000||closed.grossProfit!==210000)throw Error('Не совпала фактическая себестоимость ремонта');
 const cancelled=await create('Демо · клиент07','Samsung Galaxy S21','Клиент отказался после осмотра, списания нет.','DEMO-REPAIR-007');await stage(cancelled,'cancelled');
 return {intake,diagnosis,waiting,progress,ready,delivered,cancelled};
}
