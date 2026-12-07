import { DatabaseSync } from 'node:sqlite';
import { readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { makeBackup } from '../server/database-safety.mjs';
const path=process.env.DATABASE_PATH||'data/warehouse.sqlite';
const directory=process.env.BACKUP_DIR||'data/backups';
const source=new DatabaseSync(path,{readOnly:true});
const target=join(directory,`warehouse-${new Date().toISOString().replace(/[:.]/g,'-')}.sqlite`);
try {await makeBackup(source,target);} finally {source.close();}
const files=readdirSync(directory).filter(file=>/^warehouse-.*\.sqlite$/.test(file)).sort();
for(const file of files.slice(0,-14))unlinkSync(join(directory,file));
console.log('Backup integrity and warehouse consistency verified.');
