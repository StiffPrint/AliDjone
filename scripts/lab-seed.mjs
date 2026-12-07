// Only synthetic data in the isolated lab instance. Never target a public origin.
export async function seedLaboratory(origin, credentials) {
 const url=new URL(origin);
 if(url.hostname!=='127.0.0.1' || url.port!=='5182')throw Error('Демо-сценарий разрешён только на127.0.0.1:5182');
 const actors={};let step=0;
 async function request(actor,path,body,key) {
  const response=await fetch(origin+path,{method:body?'POST':'GET',headers:{Origin:origin,'Content-Type':'application/json',Cookie:actor.cookie||'','X-CSRF-Token':actor.csrf||'','Idempotency-Key':key||('lab-seed-operation-'+String(++step).padStart(6,'0'))},body:body?JSON.stringify(body):undefined});
  const value=await response.json();if(!response.ok)throw Error('Демо-сценарий '+path+': '+(value.error||response.status));return {value,cookie:response.headers.get('set-cookie')};
 }
 async function login(key,login,password){const r=await request({},'/api/login',{login,password});actors[key]={cookie:r.cookie.split(';')[0],csrf:r.value.csrf};}
 await login('owner',credentials.admin.login,credentials.admin.password);
 const owner=actors.owner;
 const state=(await request(owner,'/api/state')).value;
 if(state.products.length || state.documents.length)throw Error('Демо-база уже содержит данные. Автоматическое заполнение отменено, существующие данные сохранены.');
 const action=async(body,actor=owner)=>(await request(actor,'/api/action',body)).value.result;
 const cash=async(body)=>(await request(owner,'/api/cash',body)).value.result;
 for(const employee of credentials.employees)await request(owner,'/api/users',{name:employee.name,login:employee.login,password:employee.password,role:employee.role,shop:employee.shop,active:1});
 for(const employee of credentials.employees)await login(employee.key,employee.login,employee.password);
 const definitions=[
  ['a55',{brand:'Samsung',name:'Galaxy A55',sku:'A55-256-GRAPHITE',barcode:'880609001001',kind:'phone',color:'Графит',storageGb:256,ramGb:8,sell:3299000,buy:null}],
  ['iphone',{brand:'Apple',name:'iPhone13',sku:'IP13-128-MIDNIGHT',barcode:'194253001002',kind:'phone',color:'Тёмная ночь',storageGb:128,ramGb:4,sell:4599000,buy:null}],
  ['redmi',{brand:'Xiaomi',name:'Redmi Note13',sku:'RN13-256-BLUE',barcode:'694181001003',kind:'phone',color:'Голубой',storageGb:256,ramGb:8,sell:2199000,buy:null}],
  ['glass',{brand:'Baseus',name:'Защитное стекло',sku:'GLASS-UNIVERSAL',barcode:'695315001004',kind:'other',sell:129000,buy:null}],
  ['case',{brand:'Nillkin',name:'Чехол SoftTouch',sku:'CASE-SOFT',barcode:'690204001005',kind:'other',sell:89900,buy:null}],
  ['camera',{brand:'Apple',name:'Камера iPhone13 · запчасть',sku:'PART-IP13-CAMERA',barcode:'LAB-PART-CAMERA',kind:'other',sell:450000,buy:null}],
  ['screen',{brand:'Samsung',name:'Дисплей Galaxy A55 · запчасть',sku:'PART-A55-SCREEN',barcode:'LAB-PART-SCREEN',kind:'other',sell:590000,buy:null}],
  ['glue',{brand:'',name:'Наклейка стекла',sku:'SERVICE-GLASS',barcode:'LAB-SERVICE-GLASS',kind:'service',posFavorite:true,sell:99000,buy:null}],
  ['repair',{brand:'',name:'Ремонт телефона',sku:'SERVICE-REPAIR',barcode:'LAB-SERVICE-REPAIR',kind:'service',sell:150000,buy:null}],
  ['cameraService',{brand:'',name:'Замена камеры',sku:'SERVICE-CAMERA',barcode:'LAB-SERVICE-CAMERA',kind:'service',sell:350000,buy:null}],
  ['diagnostic',{brand:'',name:'Диагностика телефона',sku:'SERVICE-DIAG',barcode:'LAB-SERVICE-DIAG',kind:'service',posFavorite:true,sell:50000,buy:null}],
 ];
 const products={};for(const [key,product]of definitions)products[key]=await action({action:'product',product});
 async function receive(shop,entries){const id=await action({action:'create',type:'receipt',shop});for(const [key,quantity,buy,serials=[]]of entries){await action({action:'line',id,product:products[key],quantity,buy});const current=(await request(owner,'/api/state')).value;const line=current.documents.find(d=>d.id===id).lines.find(l=>l.product===products[key]);for(const serial of serials)await action({action:'scan',id,line:line.id,serial});}await action({action:'post',id});return id;}
 await receive(0,[['a55',3,2320000,['LAB-A55-001','LAB-A55-002','LAB-A55-003']],['iphone',2,3190000,['LAB-IP13-001','LAB-IP13-002']],['redmi',2,1480000,['LAB-RN13-001','LAB-RN13-002']],['glass',12,39000],['case',10,18000],['camera',4,185000],['screen',3,245000]]);
 await receive(1,[['a55',1,2380000,['LAB-A55-004']],['glass',5,41000],['case',6,19500]]);
 await receive(2,[['redmi',1,1510000,['LAB-RN13-003']],['glass',4,42000]]);
 await cash({type:'opening',shop:0,amount:1500000,reason:'Демо: размен перед открытием'});
 await cash({type:'opening',shop:1,amount:1000000,reason:'Демо: размен перед открытием'});
 await cash({type:'opening',shop:2,amount:800000,reason:'Демо: размен перед открытием'});
 async function sell(actor,shop,payment,entries){const id=await action({action:'create',type:'sale',shop,payment},actor);for(const entry of entries){if(entry.serial)await action({action:'serial_add',id,serial:entry.serial},actor);else await action({action:'line',id,product:products[entry.key],quantity:entry.quantity||1},actor);}await action({action:'post',id},actor);return id;}
 const sale=await sell(actors.cashier0,0,'card',[{serial:'LAB-A55-001'},{key:'glass'},{key:'glue'}]);
 await sell(actors.cashier0,0,'cash',[{key:'case',quantity:2},{key:'diagnostic'}]);
 await sell(actors.cashier1,1,'card',[{serial:'LAB-A55-004'},{key:'case'}]);
 // A related accessory return verifies the refund uses the original payment and lot.
 const original=(await request(owner,'/api/state')).value.documents.find(d=>d.id===sale).lines.find(l=>l.product===products.glass);
 const returned=await action({action:'create',type:'customer_return',shop:0,sale});
 await action({action:'line',id:returned,product:products.glass,quantity:1,sale_line:original.id});await action({action:'post',id:returned});
 const transfer=await action({action:'create',type:'transfer',shop:0,to:1});await action({action:'serial_add',id:transfer,serial:'LAB-A55-002'});await action({action:'line',id:transfer,product:products.glass,quantity:3});await action({action:'post',id:transfer});
 let document=(await request(owner,'/api/state')).value.documents.find(d=>d.id===transfer);
 await action({action:'accept',id:transfer,lines:document.lines.map(l=>({line:l.id,accepted:l.product===products.glass?2:l.quantity,serial_ids:l.serial_ids}))},actors.cashier1);
 const transit=await action({action:'create',type:'transfer',shop:0,to:2});await action({action:'serial_add',id:transit,serial:'LAB-RN13-002'});await action({action:'post',id:transit});
 await cash({type:'transfer',shop:0,to:1,amount:200000,reason:'Демо: размен в Центральный'});
 await cash({type:'expense',shop:0,amount:35000,reason:'Демо: расходные материалы для торговой точки'});
 const inventory=await action({action:'create',type:'inventory',shop:0,reason:'Демо: контрольный пересчёт чехлов'});
 const before=(await request(owner,'/api/state')).value.products.find(p=>p.id===products.case).quantities[0];
 await action({action:'inventory_count',id:inventory,product:products.case,counted:before-1});await action({action:'post',id:inventory});
 // Reuse a completed request key to ensure stock cannot be charged twice.
 const repeatKey='lab-explicit-idempotency-check';await request(owner,'/api/action',{action:'post',id:inventory},repeatKey);await request(owner,'/api/action',{action:'post',id:inventory},repeatKey);
 const report=(await request(owner,'/api/sales-analytics')).value;
 if(report.metrics.salesCount!==3)throw Error('Демо-проверка числа продаж не прошла');
 return {products,sale,transfer,transit,inventory,operations:step,actors,request,action};
}
