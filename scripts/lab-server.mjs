// A local-only laboratory runner. It never uses the production DATABASE_PATH.
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname,join,resolve} from 'node:path';
import {createApp} from '../server/server.mjs';
import {seedLaboratory} from './lab-seed.mjs';
import {seedRepairLaboratory} from './lab-repair-seed.mjs';
const root=dirname(dirname(fileURLToPath(import.meta.url))),origin='http://127.0.0.1:5182';
mkdirSync(join(root,'outputs'),{recursive:true,mode:0o700});
mkdirSync(join(root,'data'),{recursive:true,mode:0o700});
const access=join(root,'outputs/lab-access.json');
if(!existsSync(access)) {
 const password=()=>randomBytes(15).toString('base64url');
 const credentials={admin:{login:'lab-admin',password:password()},employees:[
  {key:'cashier0',login:'lab-cash0',name:'Анна · касса Островок',role:'cashier',shop:0,password:password()},
  {key:'cashier1',login:'lab-cash1',name:'Михаил · касса Центральный',role:'cashier',shop:1,password:password()},
  {key:'technician',login:'lab-technician',name:'Мастер · Центральный',role:'technician',shop:1,password:password()},
  {key:'manager',login:'lab-manager',name:'Ирина · менеджер',role:'manager',shop:0,password:password()},
 ]};try{writeFileSync(access,JSON.stringify(credentials),{mode:0o600,flag:'wx'});}catch(error){if(error.code!=='EEXIST')throw error;}
}
const credentials=JSON.parse(readFileSync(access,'utf8'));
writeFileSync(join(root,'outputs/lab-access.txt'),['АлиДжон · Лаборатория (только тестовые данные)',origin,'',`Администратор: ${credentials.admin.login}\nПароль: ${credentials.admin.password}`,...credentials.employees.map(e=>`\n${e.name}\nЛогин: ${e.login}\nПароль: ${e.password}`),'\nЭти доступы не работают на основном сайте.'].join('\n'),{mode:0o600});
const database=join(root,'data/laboratory.sqlite');
const app=await createApp({database,origin,laboratory:true,adminLogin:credentials.admin.login,adminPassword:credentials.admin.password,requireExistingDatabase:existsSync(join(root,'data/.lab-seeded')),backupDirectory:resolve(root,'../_backups/automatic/laboratory'),autoBackup:true,recoveryConfig:null});
await new Promise((resolve,reject)=>{app.server.once('error',reject);app.server.listen(5182,'127.0.0.1',resolve);});
console.log('Лаборатория запущена: '+origin+' (отдельная демонстрационная база)');
if(!existsSync(join(root,'data/.lab-seeded'))) {
 try {
  const seeded=await seedLaboratory(origin,credentials);
  writeFileSync(join(root,'outputs/lab-products.json'),JSON.stringify({products:seeded.products,sale:seeded.sale,transfer:seeded.transfer,transit:seeded.transit,inventory:seeded.inventory},null,2),{mode:0o600});
  writeFileSync(join(root,'data/.lab-seeded'),new Date().toISOString(),{mode:0o600});
  console.log('Демо-сценарий выполнен: товары, услуги, три кассы, продажи, возврат, перемещения, деньги и пересчёт.');
 } catch(error) {console.error('Заполнение демо-базы остановлено:',error.message);console.error('Данные сохранены для проверки. Автоматического удаления нет.');}
}
if(!existsSync(join(root,'data/.lab-repairs-seeded')) && existsSync(join(root,'outputs/lab-products.json'))) {
 try {
  const {products}=JSON.parse(readFileSync(join(root,'outputs/lab-products.json'),'utf8'));
  const repairs=await seedRepairLaboratory(origin,credentials,products);
  writeFileSync(join(root,'outputs/lab-repairs.json'),JSON.stringify(repairs,null,2),{mode:0o600});
  writeFileSync(join(root,'data/.lab-repairs-seeded'),new Date().toISOString(),{mode:0o600});
  console.log(repairs.existing?'Демо-ремонты уже есть; данные сохранены.':'Демо-ремонты созданы; выдача, себестоимость и повторная оплата проверены.');
 } catch(error) {console.error('Демо-ремонты:',error.message);}
}
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>app.server.close(async()=>{await app.backups.stop();app.store.close();process.exit(0);}));
