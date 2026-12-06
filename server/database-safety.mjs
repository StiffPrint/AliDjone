import { DatabaseSync, backup } from 'node:sqlite';
import { mkdirSync, chmodSync, mkdtempSync, linkSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fresh } from '../lib/warehouse.mjs';
import { validateImport } from '../lib/import-state.mjs';

export const SCHEMA_VERSION = 2;
export const COLUMNS = {
  products: ['id','barcode','payload'], units: ['id','serial','payload'],
  documents: ['id','payload'], lines: ['id','document_id','payload'],
  balances: ['product_id','payload'], staff: ['id','login','password_hash','payload'],
  audit: ['id','payload'], lots: ['id','payload'], cash: ['id','payload'],
  sessions: ['token_hash','user_id','csrf','expires'],
  operations: ['user_id','key','request_hash','result','created'],
  repairs: ['id','payload'],
};
export const TABLES = Object.keys(COLUMNS);
const normalized = value => String(value).trim().toLowerCase();
const passwordEncoding = value => typeof value==='string' && /^[a-f0-9]{32}:[a-f0-9]{128}$/.test(value);

export function inspectDatabase(path) {
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    db.exec('PRAGMA trusted_schema=OFF');
    const version=db.prepare('PRAGMA user_version').get().user_version;
    if(![1,SCHEMA_VERSION].includes(version))throw Error('Несовместимая версия базы: '+version);
    if(db.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw Error('Повреждённая база');
    if(db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Нарушены связи базы');
    const sourceTables=TABLES.filter(table=>version>=2 || table!=='repairs');
    const names=db.prepare("SELECT name,type,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
    if(names.some(row=>row.type==='trigger' || row.type==='view' || /\bVIRTUAL\s+TABLE\b/i.test(row.sql||'') || (row.type==='table' && !sourceTables.includes(row.name))))throw Error('Копия содержит неизвестные объекты схемы');
    const counts={},state=fresh();
    for(const table of sourceTables) {
      const columns=db.prepare(`PRAGMA table_info(${table})`).all().map(row=>row.name);
      if(JSON.stringify(columns)!==JSON.stringify(COLUMNS[table]))throw Error('Несовместимая структура таблицы '+table);
      counts[table]=db.prepare(`SELECT count(*) n FROM ${table}`).get().n;
    }
    let activeAdministrator=false;
    counts.repairs??=0;
    for(const table of ['products','units','documents','staff','audit','lots','cash',...(version>=2?['repairs']:[])]) {
      const rows=db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
      state[table]=rows.map(row=>{
        const item=JSON.parse(row.payload);
        if(!item || typeof item!=='object' || item.id!==row.id)throw Error('ID строки не совпадает с данными '+table);
        const key={products:'barcode',units:'serial',staff:'login'}[table];
        if(key && row[key]!==normalized(item[key]))throw Error('Индекс строки не совпадает с данными '+table);
        if(table==='documents' && (!Array.isArray(item.lines) || item.lines.length))throw Error('Строки документа должны храниться отдельно');
        if(table==='staff') {
          if(row.password_hash!==null && !passwordEncoding(row.password_hash))throw Error('Некорректный защищённый пароль сотрудника');
          if(item.role==='admin' && item.active && passwordEncoding(row.password_hash))activeAdministrator=true;
        }
        return item;
      });
    }
    if(!activeAdministrator)throw Error('В копии нет активного администратора с паролем');
    const documents=new Map(state.documents.map(d=>[d.id,d]));
    for(const row of db.prepare('SELECT * FROM lines ORDER BY rowid').all()) {
      const document=documents.get(row.document_id),line=JSON.parse(row.payload);
      if(!document || line?.id!==row.id)throw Error('Нарушены связи строк документа');
      document.lines.push(line);
    }
    for(const row of db.prepare('SELECT product_id,payload FROM balances').all())state.balances[row.product_id]=JSON.parse(row.payload);
    // Older persisted databases can contain implicit opening stock. Unlike JSON
    // imports, full backups must preserve it; infer only nonnegative legacy counts.
    const net=new Map(state.products.filter(p=>p.kind==='other').map(p=>[p.id,[0,0,0]]));
    for(const d of state.documents) {
      if(['draft','cancelled'].includes(d.status) || d.type==='inventory')continue;
      for(const line of d.lines) {
        const delta=net.get(line.product);if(!delta)continue;
        const sign=['receipt','customer_return'].includes(d.type)?1:-1;
        delta[d.shop]+=sign*line.quantity;
        if(d.type==='transfer')delta[d.to]+=line.accepted||0;
      }
    }
    state.openingBalances={};
    for(const [id,delta] of net) {
      const values=state.balances[id]?.map((count,index)=>count-delta[index]);
      if(!values || values.some(n=>!Number.isSafeInteger(n)||n<0))throw Error('История движения не согласована с остатками');
      if(values.some(Boolean))state.openingBalances[id]=values;
    }
    validateImport(state);
    return {version,counts};
  } finally {db.close();}
}

export async function makeBackup(db,path) {
  const parent=dirname(path);
  mkdirSync(parent,{recursive:true,mode:0o700});
  const directory=mkdtempSync(join(parent,'.backup-'));
  const temporary=join(directory,'warehouse.sqlite');
  try {
    await backup(db,temporary);
    chmodSync(temporary,0o600);
    const copy=new DatabaseSync(temporary);
    try {copy.exec('PRAGMA journal_mode=DELETE');} finally {copy.close();}
    inspectDatabase(temporary);
    // Publish only a complete verified snapshot. Existing backups are never replaced.
    linkSync(temporary,path);
    return path;
  } finally {rmSync(directory,{recursive:true,force:true});}
}

// The caller holds its maintenance gate for both the safety backup and this commit.
export function restoreDatabase(db,path,{lockHeld=false}={}) {
  const sourceVersion=inspectDatabase(path).version;
  db.prepare('ATTACH DATABASE ? AS recovery_source').run(path);
  try {
    if(!lockHeld)db.exec('BEGIN IMMEDIATE');
    try {
      const recoveryReceipts=db.prepare("SELECT * FROM operations WHERE key LIKE 'admin-recovery:%'").all();
      db.exec('PRAGMA defer_foreign_keys=ON');
      for(const table of [...TABLES].reverse())db.exec(`DELETE FROM main.${table}`);
      for(const table of TABLES) {
        if(table==='sessions' || (sourceVersion===1 && table==='repairs'))continue;
        const columns=COLUMNS[table].join(',');
        db.exec(`INSERT INTO main.${table} (${columns}) SELECT ${columns} FROM recovery_source.${table}`);
      }
      for(const r of recoveryReceipts)db.prepare('INSERT OR IGNORE INTO operations VALUES(?,?,?,?,?)').run(r.user_id,r.key,r.request_hash,r.result,r.created);
      if(db.prepare('PRAGMA main.foreign_key_check').all().length)throw Error('Нарушены связи восстановленной базы');
      db.exec('COMMIT');
    } catch(error) {db.exec('ROLLBACK');throw error;}
  } finally {db.exec('DETACH DATABASE recovery_source');}
}
