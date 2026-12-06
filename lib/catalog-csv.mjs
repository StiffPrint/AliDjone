import { apply, priv, AccessError } from './warehouse.mjs';

const columns = {
 brand:'brand', бренд:'brand', name:'name', наименование:'name', название:'name',
 sku:'sku', артикул:'sku', barcode:'barcode', 'штрих-код':'barcode', штрихкод:'barcode',
 kind:'kind', тип:'kind', color:'color', цвет:'color', storagegb:'storageGb', память:'storageGb',
 ramgb:'ramGb', озу:'ramGb', sell:'sell', 'цена продажи':'sell', 'продажа за штуку':'sell',
 posfavorite:'posFavorite', 'в кассе':'posFavorite', 'избранная услуга':'posFavorite',
 buy:'buy', 'ориентировочная закупка':'buy', 'ориентировочная закупочная цена':'buy',
};
const normalize = value => String(value??'').trim().toLowerCase();
const fail = message => {throw Error(message);};
// Small RFC-4180 parser, supports BOM, CRLF, quoted delimiters/newlines and escaped quotes.
export function parseCSV(csv) {
 if(typeof csv!=='string' || Buffer.byteLength(csv)>2*1024*1024)fail('CSV должен быть текстом размером до 2 МБ');
 csv=csv.replace(/^\uFEFF/,'');
 const first=csv.split(/\r?\n/,1)[0];
 const delimiter=first.includes(';')?';':',';
 const rows=[];let row=[],cell='',quoted=false,closed=false;
 const pushCell=()=>{row.push(cell);cell='';closed=false;};
 const pushRow=()=>{pushCell();if(row.some(v=>v.trim()))rows.push(row);row=[];if(rows.length>2001)fail('Не более 2000 позиций за один импорт');};
 for(let i=0;i<csv.length;i++) {
  const c=csv[i];
  if(quoted){if(c==='"'){if(csv[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}else cell+=c;}
  else if(c===delimiter)pushCell();
  else if(c==='\n' || c==='\r'){if(c==='\r'&&csv[i+1]==='\n')i++;pushRow();}
  else if(c==='"'){if(cell || closed)fail('Некорректные кавычки CSV');quoted=true;}
  else {if(closed && c.trim())fail('Лишние символы после кавычек');if(!closed)cell+=c;}
  if(cell.length>2000 || row.length>20)fail('Слишком длинная строка CSV');
 }
 if(quoted)fail('Незакрытые кавычки CSV');
 if(cell || row.length || closed)pushRow();
 if(rows.length<2)fail('CSV должен содержать заголовки и хотя бы одну позицию');
 return rows;
}
function price(value,nullable=false) {
 const text=value.trim();
 if(nullable && ['', '?'].includes(text))return null;
 if(!/^\d{1,10}([.,]\d{1,2})?$/.test(text))fail('Цена указывается в рублях, например 12500,50; без знаков валюты и разделителей тысяч');
 const [whole,fraction='']=text.replace(',','.').split('.');
 const result=Number(whole)*100+Number(fraction.padEnd(2,'0'));
 if(!Number.isSafeInteger(result) || result>1e12)fail('Цена слишком велика');
 return result;
}
const favorite=value=>{const normalizedValue=normalize(value);if(['','false','0'].includes(normalizedValue))return false;if(['true','1'].includes(normalizedValue))return true;fail('posFavorite: укажите true/false или1/0');};
const optionalNumber=value=>value.trim()===''?null:(/^\d+$/.test(value.trim())?Number(value):fail('Память должна быть целым числом ГБ'));
export function previewCatalogCSV(state,csv,user) {
 if(!priv(user))throw new AccessError('Каталог импортирует только администратор или руководитель');
 const result={rows:[],errors:[],duplicates:[],valid:false};
 let records;
 try {records=parseCSV(csv);}catch(error){result.errors.push({row:0,message:error.message});return result;}
 const headers=records.shift().map(h=>Object.hasOwn(columns,normalize(h))?columns[normalize(h)]:undefined);
 if(headers.some(h=>!h) || new Set(headers).size!==headers.length || !['name','barcode','kind','sell'].every(h=>headers.includes(h))) {
  result.errors.push({row:1,message:'Нужны уникальные заголовки name, barcode, kind, sell. Дополнительно: brand, sku, color, storageGb, ramGb, buy, posFavorite.'});return result;
 }
 const barcodes=new Set(state.products.map(p=>normalize(p.barcode)));
 const skus=new Set(state.products.filter(p=>p.sku).map(p=>normalize(p.sku)));
 const working=structuredClone(state);
 for(let index=0;index<records.length;index++) {
  const row=index+2,cells=records[index];
  try {
   if(cells.length!==headers.length)fail('Число столбцов не совпадает с заголовками');
   const values=Object.fromEntries(headers.map((h,i)=>[h,cells[i].trim()]));
   const product={name:values.name,brand:values.brand||'',sku:values.sku||'',barcode:values.barcode,kind:({'телефон':'phone','аксессуар':'other','услуга':'service'})[normalize(values.kind)]||normalize(values.kind),sell:price(values.sell),buy:price(values.buy||'',true),posFavorite:favorite(values.posFavorite||'')};
   if(product.kind==='phone')Object.assign(product,{color:values.color||'',storageGb:optionalNumber(values.storageGb||''),ramGb:optionalNumber(values.ramGb||'')});
   if(barcodes.has(normalize(product.barcode)) || (product.sku && skus.has(normalize(product.sku)))) {
    result.duplicates.push({row,barcode:product.barcode,message:'Штрихкод или артикул уже есть в каталоге либо повторяется в файле'});continue;
   }
   apply(working,{action:'product',product},user);
   barcodes.add(normalize(product.barcode));if(product.sku)skus.add(normalize(product.sku));
   result.rows.push({row,product});
  }catch(error){result.errors.push({row,message:error.message});}
 }
 result.valid=result.rows.length>0 && !result.errors.length && !result.duplicates.length;
 return result;
}
export function importCatalogCSV(state,csv,user) {
 const preview=previewCatalogCSV(state,csv,user);
 if(!preview.valid)throw Error('Импорт не применён: исправьте ошибки и дубли в предварительном просмотре');
 // Build a detached state: even direct callers cannot observe a partial import.
 const next=structuredClone(state);
 for(const row of preview.rows)apply(next,{action:'product',product:row.product},user);
 Object.assign(state,next);
 return {created:preview.rows.length,updated:0};
}
