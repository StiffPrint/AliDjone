import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,writeFileSync,readdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createApp} from '../server/server.mjs';
import {Store} from '../server/store.mjs';
import {inspectDatabase} from '../server/database-safety.mjs';

// Every entity is created through HTTP in a disposable on-disk database. Reopening
// that same file is essential: an in-memory test cannot establish restart safety.
test('Operating cycle keeps FIFO, partial receipts, sales/returns, repair settlements and reports exact through restart and API backup restore',async()=>{
 const directory=mkdtempSync(join(tmpdir(),'alidjone-operating-cycle-'));
 const database=join(directory,'operating.sqlite'),backupDirectory=join(directory,'safety');
 const origin='http://127.0.0.1:5180',password='Operating-cycle-test-999!';
 let app,base;
 const start=async()=>{app=await createApp({database,backupDirectory,origin,adminLogin:'admin',adminPassword:password,recoveryConfig:null});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port;};
 const stop=async()=>{if(!app)return;await new Promise(r=>app.server.close(r));app.store.close();app=null;};
 const call=async(actor,path,body,key=randomUUID())=>{
  const response=await fetch(base+path,{method:body?'POST':'GET',headers:{Origin:origin,Cookie:actor?.cookie||'','Content-Type':'application/json','X-CSRF-Token':actor?.csrf||'','Idempotency-Key':key},body:body?JSON.stringify(body):undefined});
  return {status:response.status,data:await response.json(),cookie:response.headers.get('set-cookie')};
 };
 const ok=async(actor,path,body,key)=>{const response=await call(actor,path,body,key);assert.equal(response.status,200,JSON.stringify(response.data));return response.data;};
 const action=async(actor,body,key)=>(await ok(actor,'/api/action',body,key)).result;
 const repairAction=async(actor,body,key)=>(await ok(actor,'/api/repairs',body,key)).result;
 const login=async name=>{const response=await call({},'/api/login',{login:name,password});assert.equal(response.status,200,JSON.stringify(response.data));return {cookie:response.cookie.split(';')[0],csrf:response.data.csrf};};
 const expectRejected=async(actor,path,body,status)=>{const before=app.store.read(),response=await call(actor,path,body);assert.equal(response.status,status,JSON.stringify(response.data));assert.deepEqual(app.store.read(),before,'Rejected API request must be atomic');};
 const document=id=>app.store.read().documents.find(d=>d.id===id);
 const privateKeys=new Set(['buy','cost','costs','lots','knownCost','grossProfit','profit','repairExtraCost','externalCost','laborCost','stockCost','totalCost','paidDirectCost','unpaidDirectCost']);
 const assertPrivate=value=>{if(!value||typeof value!=='object')return;for(const [key,item]of Object.entries(value)){assert(!privateKeys.has(key),'Private cost field: '+key);assertPrivate(item);}};

 try {
  await start();let admin=await login('admin');
  for(const [name,role,shop]of [['sender','cashier',0],['recipient','cashier',1],['foreign','cashier',2],['manager','manager',1]])
   await ok(admin,'/api/users',{login:name,name,role,shop,active:1,password});
  let sender=await login('sender'),recipient=await login('recipient'),foreign=await login('foreign'),manager=await login('manager');
  const phone=await action(admin,{action:'product',product:{name:'Телефон полного цикла',brand:'Test',sku:'PHONE-CYCLE',barcode:'PHONE-CYCLE',kind:'phone',sell:200000,buy:900000}});
  const part=await action(admin,{action:'product',product:{name:'Запчасть полного цикла',brand:'Test',sku:'PART-CYCLE',barcode:'PART-CYCLE',kind:'other',sell:5000,buy:900000}});
  const service=await action(admin,{action:'product',product:{name:'Услуга полного цикла',barcode:'SERVICE-CYCLE',kind:'service',sell:10000,buy:null,posFavorite:true}});
  await ok(admin,'/api/cash',{type:'opening',shop:0,amount:50000,reason:'Synthetic opening cash'});
  const receipt=await action(admin,{action:'create',type:'receipt',shop:0});
  await action(admin,{action:'line',id:receipt,product:phone});const phoneLine=document(receipt).lines[0];
  for(const serial of ['OPERATING-1','OPERATING-2'])await action(admin,{action:'scan',id:receipt,line:phoneLine.id,serial});
  await expectRejected(admin,'/api/action',{action:'post',id:receipt},400);
  await action(admin,{action:'update_line',id:receipt,line:phoneLine.id,buy:100000});
  await action(admin,{action:'line',id:receipt,product:part,quantity:2,buy:2000});await action(admin,{action:'post',id:receipt});
  const later=await action(admin,{action:'create',type:'receipt',shop:0});await action(admin,{action:'line',id:later,product:part,quantity:3,buy:3000});await action(admin,{action:'post',id:later});
  await action(admin,{action:'product',product:{...app.store.read().products.find(p=>p.id===part),buy:777777}});
  const transfer=await action(sender,{action:'create',type:'transfer',shop:0,to:1});
  for(const serial of ['OPERATING-1','OPERATING-2'])await action(sender,{action:'serial_add',id:transfer,serial});
  await action(sender,{action:'line',id:transfer,product:part,quantity:4});
  const transferPostKey=randomUUID();await action(sender,{action:'post',id:transfer},transferPostKey);
  const sent=document(transfer),phones=sent.lines.find(l=>l.product===phone),parts=sent.lines.find(l=>l.product===part);
  assert.deepEqual(parts.lots.map(l=>[l.quantity,l.buy]),[[2,2000],[2,3000]]);
  assert.equal(app.store.read().balances[part][0],1);
  const sale=await action(recipient,{action:'create',type:'sale',shop:1,payment:'cash'});
  await expectRejected(recipient,'/api/action',{action:'serial_add',id:sale,serial:'OPERATING-1'},400);
  await action(recipient,{action:'line',id:sale,product:part,quantity:1});await expectRejected(recipient,'/api/action',{action:'post',id:sale},400);
  const partial={action:'accept',id:transfer,lines:[{line:phones.id,accepted:1,serial_ids:[phones.serial_ids[0]]},{line:parts.id,accepted:2}]};
  await expectRejected(sender,'/api/action',partial,403);await expectRejected(foreign,'/api/action',partial,403);
  const acceptKey=randomUUID();await action(recipient,partial,acceptKey);await action(recipient,partial,acceptKey);
  assert.equal(document(transfer).status,'partial');assert.equal(app.store.read().balances[part][1],2);
  assert.equal((await ok(recipient,'/api/transfers/incoming')).remainingUnits,3);

  const partialCheckpoint=app.store.read();await stop();await start();assert.deepEqual(app.store.read(),partialCheckpoint);
  admin=await login('admin');sender=await login('sender');recipient=await login('recipient');foreign=await login('foreign');manager=await login('manager');
  // Persisted operation receipts also survive the process restart.
  await action(sender,{action:'post',id:transfer},transferPostKey);await action(recipient,partial,acceptKey);assert.deepEqual(app.store.read(),partialCheckpoint);
  await action(recipient,{action:'serial_add',id:sale,serial:'OPERATING-1'});await action(recipient,{action:'line',id:sale,product:service,quantity:1});
  const postSaleKey=randomUUID();await Promise.all([action(recipient,{action:'post',id:sale},postSaleKey),action(recipient,{action:'post',id:sale},postSaleKey)]);
  assert.equal(document(sale).lines.find(l=>l.product===phone).cost,100000);assert.equal(document(sale).lines.find(l=>l.product===part).cost,2000);
  assert.equal((await ok(admin,'/api/finance?shop=1')).shops[0].cash,215000);
  const returnId=await action(manager,{action:'create',type:'customer_return',shop:1,sale});
  for(const product of [phone,part]) {
   const line=document(sale).lines.find(l=>l.product===product);await action(manager,{action:'line',id:returnId,product,quantity:1,sale_line:line.id});
   if(product===phone)await action(manager,{action:'update_line',id:returnId,line:document(returnId).lines.find(l=>l.product===phone).id,serial_ids:line.serial_ids});
  }
  await action(manager,{action:'post',id:returnId});assert.equal(app.store.read().balances[part][1],2);
  await expectRejected(recipient,'/api/action',{action:'create',type:'customer_return',shop:1,sale},403);
  const unavailable=await action(recipient,{action:'create',type:'sale',shop:1,payment:'card'});await expectRejected(recipient,'/api/action',{action:'serial_add',id:unavailable,serial:'OPERATING-2'},400);await action(recipient,{action:'cancel',id:unavailable});
  const repair=await repairAction(recipient,{action:'create_request',intakeShop:1,customerName:'Synthetic customer',device:'Synthetic phone',issue:'Synthetic camera repair'});
  await expectRejected(recipient,'/api/repairs',{action:'update',id:repair,quote:1},403);
  await expectRejected(foreign,'/api/repairs',{action:'status',id:repair,status:'diagnosing'},403);
  await repairAction(admin,{action:'update',id:repair,serviceProduct:service,quote:20000,parts:[{product:part,quantity:1}],externalCost:500,laborCost:1000,approved:true});
  for(const status of ['diagnosing','in_progress','ready'])await repairAction(admin,{action:'status',id:repair,status});
  const deliverKey=randomUUID();await Promise.all([repairAction(recipient,{action:'deliver',id:repair,payment:'cash'},deliverKey),repairAction(recipient,{action:'deliver',id:repair,payment:'cash'},deliverKey)]);
  await repairAction(recipient,{action:'deliver',id:repair,payment:'cash'});
  const delivered=app.store.read().repairs[0];assert.equal(delivered.stockCost,2000);assert.equal(delivered.totalCost,3500);assert.equal(delivered.grossProfit,16500);
  assert.equal(app.store.read().documents.filter(d=>d.repair===repair).length,1);assert.equal(app.store.read().balances[part][1],1);
  const payment={type:'repair_payment',repair,shop:1,amount:500,reason:'Synthetic direct repair cost payment'},paymentKey=randomUUID();
  await expectRejected(recipient,'/api/cash',payment,403);await expectRejected(manager,'/api/cash',payment,403);
  await Promise.all([ok(admin,'/api/cash',payment,paymentKey),ok(admin,'/api/cash',payment,paymentKey)]);
  const competing=await Promise.all([call(admin,'/api/cash',{...payment,amount:1000}),call(admin,'/api/cash',{...payment,amount:1000})]);
  assert.deepEqual(competing.map(response=>response.status).sort(),[200,400],'Distinct concurrent requests cannot overpay the remaining repair cost');
  await expectRejected(admin,'/api/cash',{...payment,amount:1},400);
  assert.equal((await ok(admin,'/api/repairs?shop=1')).repairs[0].unpaidDirectCost,0);
  const complete={action:'accept',id:transfer,lines:[{line:phones.id,accepted:2,serial_ids:phones.serial_ids},{line:parts.id,accepted:4}]};
  await action(admin,complete);await action(admin,complete);assert.equal(document(transfer).status,'received');assert.equal(app.store.read().balances[part][1],3);
  const cashTransferKey=randomUUID(),cashTransfer={type:'transfer',shop:0,to:1,amount:10000,reason:'Synthetic cash transfer'};
  await Promise.all([ok(admin,'/api/cash',cashTransfer,cashTransferKey),ok(admin,'/api/cash',cashTransfer,cashTransferKey)]);
  await ok(admin,'/api/cash',{type:'expense',shop:1,amount:5000,reason:'Synthetic rent, unrelated to repair costs'});
  const report=await ok(admin,'/api/finance'),global=key=>report.shops.reduce((sum,shop)=>sum+shop[key],0);
  assert.equal(global('netRevenue'),30000);assert.equal(global('knownCost'),3500);assert.equal(global('expenses'),5000);assert.equal(global('profit'),21500);assert.equal(global('cash'),73500);
  assert.equal(report.shops[0].cash,40000);assert.equal(report.shops[1].cash,33500);assert.equal(report.entries.filter(e=>e.type==='transfer').length,1);assert.equal(report.entries.filter(e=>e.type==='repair_payment').length,2);
  const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Moscow'}).format(new Date());
  const analytics=await ok(admin,`/api/sales-analytics?from=${today}&to=${today}`);assert.equal(analytics.metrics.netRevenue,30000);assert.equal(analytics.metrics.grossProfit,26500);
  for(const actor of [recipient,manager]) {
   assertPrivate(await ok(actor,'/api/state'));assertPrivate(await ok(actor,'/api/repairs'));
   const limited=await ok(actor,'/api/finance');assertPrivate(limited);assert(limited.entries.every(entry=>entry.type!=='repair_payment'));
   await expectRejected(actor,'/api/action',{action:'create',type:'sale',shop:0},403);
  }
  const saved=app.store.read();assert.deepEqual(saved.balances[service],[0,0,0]);assert.deepEqual(saved.balances[part],[1,3,0]);
  assert(saved.units.every(unit=>unit.shop===1&&unit.status==='available'&&unit.buy===100000));
  await stop();await start();assert.deepEqual(app.store.read(),saved);admin=await login('admin');
  await ok(admin,'/api/cash',payment,paymentKey);assert.deepEqual(app.store.read(),saved,'Settlement retries after restart must not pay again');
  const download=await fetch(base+'/api/backup',{headers:{Cookie:admin.cookie}});assert.equal(download.status,200);
  const bytes=Buffer.from(await download.arrayBuffer()),snapshot=join(directory,'complete.sqlite');writeFileSync(snapshot,bytes,{mode:0o600});
  const inspected=inspectDatabase(snapshot);assert.equal(inspected.counts.repairs,1);assert.equal(inspected.counts.cash,saved.cash.length);
  await ok(admin,'/api/cash',{type:'expense',shop:1,amount:123,reason:'Synthetic operation after snapshot'});
  const beforeRestore=app.store.read(),preview=await ok(admin,'/api/backup/preview',{file:bytes.toString('base64')});
  await ok(admin,'/api/backup/restore',{id:preview.id,confirm:'ВОССТАНОВИТЬ',password});assert.deepEqual(app.store.read(),saved);
  assert.equal((await call(admin,'/api/state')).status,401,'Full restore must revoke old sessions');
  const safetyPath=readdirSync(backupDirectory).find(name=>name.startsWith('before-restore-'));assert(safetyPath,'Restore must first retain the newer data in a safety backup');
  const safety=new Store(join(backupDirectory,safetyPath));try{assert.deepEqual(safety.read(),beforeRestore);}finally{safety.close();}
  await stop();await start();assert.deepEqual(app.store.read(),saved);admin=await login('admin');recipient=await login('recipient');
  await ok(admin,'/api/cash',payment,paymentKey);assert.deepEqual(app.store.read(),saved,'Restored idempotency receipts prevent paying the same repair again');
  assertPrivate(await ok(recipient,'/api/repairs'));const final=await ok(admin,'/api/finance');assert.equal(final.shops.reduce((sum,shop)=>sum+shop.cash,0),73500);
 } finally {await stop();rmSync(directory,{recursive:true,force:true});}
});
