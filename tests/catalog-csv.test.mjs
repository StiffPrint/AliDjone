import test from 'node:test';
import assert from 'node:assert/strict';
import {fresh} from '../lib/warehouse.mjs';
import {parseCSV,previewCatalogCSV,importCatalogCSV} from '../lib/catalog-csv.mjs';
const admin={id:'a',name:'Admin',role:'admin',shop:null};
const header='brand;name;sku;barcode;kind;color;storageGb;ramGb;sell;buy\r\n';
const csv=header+'Samsung;"Galaxy; A55";A55;001234;phone;Синий;256;16;12500,50;9000\r\n';
test('CSV preserves leading-zero codes and quoted names, decimal rubles; preview is read only',()=>{
 const s=fresh(),before=structuredClone(s);
 const preview=previewCatalogCSV(s,csv,admin);assert.equal(preview.valid,true,JSON.stringify(preview));assert.deepEqual(s,before);
 assert.equal(preview.rows[0].product.barcode,'001234');assert.equal(preview.rows[0].product.name,'Galaxy; A55');assert.equal(preview.rows[0].product.sell,1250050);
 const r=importCatalogCSV(s,csv,admin);assert.equal(r.created,1);assert.deepEqual(s.balances[s.products[0].id],[0,0,0]);assert.equal(s.documents.length,0);
 const again=previewCatalogCSV(s,csv,admin);assert.equal(again.valid,false);assert.equal(again.duplicates.length,1);
});
test('CSV import rejects invalid rows, duplicates, malformed headers, prices and restricted users atomically',()=>{
 const s=fresh(),before=structuredClone(s);
 const duplicate=csv+csv.split('\r\n')[1]+'\r\n';assert.equal(previewCatalogCSV(s,duplicate,admin).duplicates.length,1);
 const bad=csv+'Apple;iPhone;IP;002;phone;Black;128;16;-10;\r\n';
 assert.throws(()=>importCatalogCSV(s,bad,admin));assert.deepEqual(s,before);
 assert.equal(previewCatalogCSV(s,'name;name;barcode;kind;sell\nx;x;y;other;1',admin).valid,false);
 assert.equal(previewCatalogCSV(s,header+'Brand;Item;SKU;1;other;;;;NaN;0',admin).valid,false);
 assert.throws(()=>previewCatalogCSV(s,csv,{role:'cashier',shop:0}),/Каталог/);
 assert.equal(previewCatalogCSV(s,'__proto__;name;barcode;kind;sell\nx;x;y;other;1',admin).valid,false);
 assert.throws(()=>parseCSV('name;barcode\n"broken;x'),/кавычки/);
 assert.deepEqual(parseCSV('name,barcode\n"a\n""b""",001'),[['name','barcode'],['a\n"b"','001']]);
});
