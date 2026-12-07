import { DatabaseSync } from "node:sqlite";
import { mkdirSync, chmodSync } from "node:fs";
import { dirname } from "node:path";
import { SCHEMA_VERSION, TABLES, COLUMNS } from "./database-safety.mjs";
import { fresh } from "../lib/warehouse.mjs";

// Each entity is a separate SQLite row; document lines have their own table.
// A mutation holds BEGIN IMMEDIATE from read through commit, including its
// idempotency record. A failed line never persists part of a document.
export class Store {
  constructor(path) {
    this.path = path;
    if (path !== ":memory:")
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    try {
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
      const version = this.db.prepare('PRAGMA user_version').get().user_version;
      if(version > SCHEMA_VERSION || version < 0)throw Error('Несовместимая версия базы: ' + version);
      if(version === 0) {
        // Version zero must be an empty file. Never assign a version to unknown tables.
        const existing=this.db.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
        if(existing.length)throw Error('База без версии содержит неизвестную схему');
      }
      if(version>0) {
        // Preflight old schema before any migration can change the file.
        const sourceTables=TABLES.filter(t=>version>=2||t!=='repairs');
        const objects=this.db.prepare("SELECT name,type,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all();
        if(objects.some(o=>o.type==='trigger'||o.type==='view'||/\bVIRTUAL\s+TABLE\b/i.test(o.sql||'')||(o.type==='table'&&!sourceTables.includes(o.name))))throw Error('Неизвестные объекты схемы');
        for(const table of sourceTables)if(JSON.stringify(this.db.prepare('PRAGMA table_info('+table+')').all().map(row=>row.name))!==JSON.stringify(COLUMNS[table]))throw Error('Несовместимая структура таблицы '+table);
      }
      this.db.exec('PRAGMA journal_mode=WAL;');
      for(let next=version+1;next<=SCHEMA_VERSION;next++) {
        this.db.exec('BEGIN IMMEDIATE');
        try {
          if(next===1) this.db.exec(`
      CREATE TABLE IF NOT EXISTS products(id TEXT PRIMARY KEY, barcode TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS units(id TEXT PRIMARY KEY, serial TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS documents(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lines(id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id), payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS lines_document ON lines(document_id);
      CREATE TABLE IF NOT EXISTS balances(product_id TEXT PRIMARY KEY REFERENCES products(id), payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS staff(id TEXT PRIMARY KEY, login TEXT NOT NULL UNIQUE, password_hash TEXT, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS audit(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS lots(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cash(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions(token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES staff(id), csrf TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS operations(user_id TEXT NOT NULL, key TEXT NOT NULL, request_hash TEXT NOT NULL, result TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(user_id,key));
          `);
          else if(next===2)this.db.exec('CREATE TABLE repairs(id TEXT PRIMARY KEY, payload TEXT NOT NULL)');
          else throw Error('Отсутствует миграция схемы: '+next);
          this.db.exec('PRAGMA user_version='+next);
          this.db.exec('COMMIT');
        } catch(error) {this.db.exec('ROLLBACK');throw error;}
      }
      const existing = new Set(this.db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(t=>t.name));
      if(TABLES.some(t=>!existing.has(t)))throw Error('Неполная схема базы');
      for(const table of TABLES) {
        const columns=this.db.prepare('PRAGMA table_info('+table+')').all().map(row=>row.name);
        if(JSON.stringify(columns)!==JSON.stringify(COLUMNS[table]))throw Error('Несовместимая структура таблицы '+table);
      }
      if(path!==':memory:')chmodSync(path,0o600);
    } catch(error) {this.db.close();throw error;}
  }
  read() {
    const state = fresh();
    for (const table of [
      "products",
      "units",
      "documents",
      "staff",
      "audit",
      "cash",
      "lots",
      "repairs",
    ]) {
      state[table] = this.db
        .prepare(`SELECT payload FROM ${table} ORDER BY rowid`)
        .all()
        .map((row) => JSON.parse(row.payload));
    }
    const docs = new Map(
      state.documents.map((document) => [document.id, document]),
    );
    for (const row of this.db
      .prepare("SELECT document_id,payload FROM lines ORDER BY rowid")
      .all()) {
      docs.get(row.document_id).lines.push(JSON.parse(row.payload));
    }
    for (const row of this.db
      .prepare("SELECT product_id,payload FROM balances")
      .all())
      state.balances[row.product_id] = JSON.parse(row.payload);
    return state;
  }
  save(before, state) {
    for (const table of [
      "products",
      "units",
      "documents",
      "staff",
      "audit",
      "cash",
      "lots",
      "repairs",
    ]) {
      const previous = new Map(before[table].map((item) => [item.id, item]));
      for (const item of state[table]) {
        const payload = table === "documents" ? { ...item, lines: [] } : item;
        const old = previous.get(item.id);
        const oldPayload =
          old && (table === "documents" ? { ...old, lines: [] } : old);
        if (JSON.stringify(oldPayload) === JSON.stringify(payload)) continue;
        const json = JSON.stringify(payload);
        if (table === "products" || table === "units" || table === "staff") {
          const column = {
            products: "barcode",
            units: "serial",
            staff: "login",
          }[table];
          this.db
            .prepare(
              `INSERT INTO ${table}(id,${column},payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET ${column}=excluded.${column},payload=excluded.payload`,
            )
            .run(item.id, item[column].trim().toLowerCase(), json);
        } else
          this.db
            .prepare(
              `INSERT INTO ${table}(id,payload) VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload`,
            )
            .run(item.id, json);
      }
    }
    const oldLines = new Map(
      before.documents
        .flatMap((document) => document.lines)
        .map((line) => [line.id, JSON.stringify(line)]),
    );
    const currentIds = new Set();
    for (const document of state.documents)
      for (const line of document.lines) {
        currentIds.add(line.id);
        const json = JSON.stringify(line);
        if (oldLines.get(line.id) !== json)
          this.db
            .prepare(
              "INSERT INTO lines(id,document_id,payload) VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
            )
            .run(line.id, document.id, json);
      }
    for (const id of oldLines.keys())
      if (!currentIds.has(id))
        this.db.prepare("DELETE FROM lines WHERE id=?").run(id);
    for (const [id, balance] of Object.entries(state.balances)) {
      if (JSON.stringify(before.balances[id]) !== JSON.stringify(balance))
        this.db
          .prepare(
            "INSERT INTO balances(product_id,payload) VALUES(?,?) ON CONFLICT(product_id) DO UPDATE SET payload=excluded.payload",
          )
          .run(id, JSON.stringify(balance));
    }
  }
  transaction(callback) {
    this.beforeWrite?.();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = callback();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  close() {
    this.db.close();
  }
}
