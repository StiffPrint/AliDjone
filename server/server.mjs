import { DatabaseSync } from "node:sqlite";
import { AsyncLocalStorage } from "node:async_hooks";
import { createServer } from "node:http";
import { readFile, mkdtemp, writeFile, rm } from "node:fs/promises";
import { statSync, realpathSync, createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { inspectDatabase, makeBackup, restoreDatabase } from "./database-safety.mjs";
import { Store } from "./store.mjs";
import { digest, token, hashPassword, verifyPassword } from "./auth.mjs";
import {
  apply,
  staffChange,
  serialHistory,
  publicUser,
  view,
  uid,
  AccessError,
  priv,
} from "../lib/warehouse.mjs";
import { recoverAdmin, recoveryStatus } from "./recovery.mjs";
import { previewCatalogCSV, importCatalogCSV } from "../lib/catalog-csv.mjs";
import { salesAnalytics } from "../lib/sales-analytics.mjs";
import { translateWorkshopComment } from "./workshop-translation.mjs";
import { repairAction, repairView, repairCommentForTranslation, saveRepairCommentTranslation } from "../lib/repairs.mjs";
import { transferNotifications } from "../lib/transfer-notifications.mjs";
import { finance, cashChange } from "../lib/finance.mjs";
import { resolveStorageConfig } from "./storage-config.mjs";
import { createBackupManager } from "./backup-manager.mjs";
import { receiveBackupUpload } from "./backup-upload.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const errorResponse = (status, message) =>
  Object.assign(Error(message), { status });
const cookies = (request) =>
  Object.fromEntries(
    (request.headers.cookie || "")
      .split(";")
      .map((part) => part.trim().split("=")),
  );

export async function createApp(options = {}) {
  const origin =
    options.origin || process.env.PUBLIC_ORIGIN || "http://127.0.0.1:5180";
  const secure = new URL(origin).protocol === "https:";
  const storage = resolveStorageConfig({...options,production:options.production===true||secure},{root});
  const laboratory = options.laboratory === true && !storage.production;
  if(storage.production && realpathSync(storage.database)!=='/var/lib/alidjone/warehouse.sqlite')throw Error('Production использует только /var/lib/alidjone/warehouse.sqlite; обновление базы не выполнялось');
  const store = new Store(storage.database);
  const deploymentGuardFile = storage.production ? '/var/lib/alidjone/deployment.guard' : options.deploymentGuardFile || null;
  function deploymentBlocked() {
    if(!deploymentGuardFile)return false;
    try {statSync(deploymentGuardFile);return true;}catch(error){if(error.code==='ENOENT')return false;throw error;}
  }
  const revision = await readFile(join(root, "REVISION"), "utf8").then(
    (value) => value.trim(),
    (error) => {
      if (error.code === "ENOENT") return "development";
      throw error;
    },
  );
  const recoveryConfig = options.recoveryConfig === undefined
    ? await readFile(join(root, 'server/admin-recovery.json'), 'utf8').then(JSON.parse, error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    }) : options.recoveryConfig;
  const cookieName = secure ? "__Host-alidjone" : "alidjone";
  const sessionCookie = (value, age = 43200) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? "; Secure" : ""}`;
  const dummyHash = await hashPassword(token());
  const adminLogin = (
    options.adminLogin ||
    process.env.ADMIN_LOGIN ||
    "admin@alidjone.local"
  )
    .trim()
    .toLowerCase();
  const adminPassword = options.adminPassword || process.env.ADMIN_PASSWORD;
  if (!store.db.prepare("SELECT id FROM staff LIMIT 1").get()) {
    if (!adminPassword)
      throw Error(
        "Для первого запуска задайте ADMIN_PASSWORD (минимум 6 символов)",
      );
    const passwordHash = await hashPassword(adminPassword);
    store.transaction(() => {
      if (store.db.prepare("SELECT id FROM staff LIMIT 1").get()) return;
      const before = store.read(),
        state = structuredClone(before);
      state.staff.push({
        id: uid(),
        login: adminLogin,
        name: "Администратор",
        role: "admin",
        shop: null,
        active: 1,
      });
      store.save(before, state);
      store.db
        .prepare("UPDATE staff SET password_hash=? WHERE login=?")
        .run(passwordHash, adminLogin);
    });
  }
  // Bounded process-local throttling; no credentials or session tokens are logged.
  const attempts = new Map();
  let loginsInFlight = 0;
  function throttle(request, login) {
    const remote = request.socket.remoteAddress;
    const address = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(remote)
      ? request.headers["x-real-ip"] || remote
      : remote;
    const keys = [`ip:${address}`, `account:${login}`],
      time = Date.now();
    for (const [key, item] of attempts)
      if (item.until < time) attempts.delete(key);
    if (attempts.size > 10000 || loginsInFlight >= 4)
      throw errorResponse(429, "Слишком много попыток. Повторите позже.");
    for (const key of keys) {
      const item = attempts.get(key) || {
        count: 0,
        until: time + 15 * 60 * 1000,
      };
      if (item.count >= (key.startsWith("ip:") ? 30 : 12))
        throw errorResponse(
          429,
          "Слишком много попыток. Повторите через 15 минут.",
        );
      item.count++;
      attempts.set(key, item);
    }
  }
  function authenticated(request) {
    const raw = cookies(request)[cookieName];
    if (!raw || raw.length > 100) throw errorResponse(401, "Войдите в аккаунт");
    const session = store.db
      .prepare("SELECT * FROM sessions WHERE token_hash=? AND expires>?")
      .get(digest(raw), Date.now());
    if (!session) throw errorResponse(401, "Сессия истекла. Войдите снова");
    const row = store.db
      .prepare("SELECT payload FROM staff WHERE id=?")
      .get(session.user_id);
    const user = row && JSON.parse(row.payload);
    if (!user?.active) throw errorResponse(401, "Доступ отключён");
    return { session, user };
  }
  async function body(request) {
    if (!request.headers["content-type"]?.startsWith("application/json"))
      throw errorResponse(400, "Ожидается JSON");
    let size = 0;
    const chunks = [];
    for await (const chunk of request) {
      size += chunk.length;
      if (size > (new URL(request.url,origin).pathname === "/api/backup/preview" ? 24 * 1024 * 1024 : new URL(request.url,origin).pathname === "/api/catalog/import" ? 3 * 1024 * 1024 : 128 * 1024)) throw errorResponse(413, "Слишком большой запрос");
      chunks.push(chunk);
    }
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch {
      throw errorResponse(400, "Некорректный JSON");
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
      throw errorResponse(400, "Некорректный запрос");
    return value;
  }
  const backupDirectory = storage.backupDirectory;
  let maintenance = false;
  let databaseEpoch = 0;
  let pendingPreviews = 0;
  let pendingDownloads = 0;
  const writeContext = new AsyncLocalStorage();
  function ensureWritable() {
    if(maintenance || deploymentBlocked() || (writeContext.getStore() !== undefined && writeContext.getStore() !== databaseEpoch))
      throw errorResponse(503,'База обновлена или восстанавливается. Обновите страницу и войдите снова');
  }
  store.beforeWrite = ensureWritable;
  const backupOptions=typeof options.autoBackup==='object'?options.autoBackup:{};
  const backups=createBackupManager({database:store.path,directory:backupDirectory,root,enabled:storage.production||Boolean(options.autoBackup),intervalMinutes:backupOptions.intervalMinutes??process.env.BACKUP_INTERVAL_MINUTES??60,retain:backupOptions.retain??process.env.BACKUP_RETAIN??168,changeDelayMs:backupOptions.changeDelayMs??30000,mirrorDirectory:backupOptions.mirrorDirectory??process.env.BACKUP_MIRROR_DIR,canRun:()=>!maintenance&&!deploymentBlocked(),onError:()=>console.error('Automatic backup failed; prior verified copies retained.')});
  await backups.start();
  const previews = new Map();
  const workshopTranslationKey=process.env.WORKSHOP_TRANSLATION_API_KEY;
  const translateComment=options.translateWorkshopComment||(workshopTranslationKey
    ? comment=>translateWorkshopComment(workshopTranslationKey,comment)
    : null);
  const translationsInFlight=new Map();
  async function translateRepairNote(request,repairId,commentId){
    const {user}=authenticated(request);
    const comment=repairCommentForTranslation(store.read(),user,repairId,commentId);
    if(comment.translation)return 'ready';
    if(!translateComment)return 'unconfigured';
    const key=repairId+':'+commentId;
    if(translationsInFlight.has(key))return translationsInFlight.get(key);
    if(translationsInFlight.size>=6)return 'unavailable';
    const pending=Promise.resolve().then(async()=>{
      try{
        const translation=await translateComment(comment);
        const changed=store.transaction(()=>{
          const before=store.read(),state=structuredClone(before);
          const {user}=authenticated(request);
          if(!saveRepairCommentTranslation(state,user,repairId,commentId,translation))return false;
          store.save(before,state);
          return true;
        });
        if(changed)backups.markDirty();
        return 'ready';
      }catch{return 'unavailable';}
      finally{translationsInFlight.delete(key);}
    });
    translationsInFlight.set(key,pending);
    return pending;
  }
  const server = createServer((request, response) => writeContext.run(databaseEpoch, async () => {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    response.setHeader("X-Frame-Options", "DENY");
    // The existing UI uses inline event handlers. No remote script sources.
    response.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    const json = (data, status = 200) => {
      response.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
      });
      response.end(JSON.stringify(data));
    };
    try {
      if (maintenance) throw errorResponse(503, 'Восстановление базы. Повторите вход через минуту');
      const path = new URL(request.url, origin).pathname;
      if (request.method === "GET" && path === "/healthz") {
        const ok =
          store.db.prepare("PRAGMA quick_check").get().quick_check === "ok";
        return json({ ok, revision, writeBlocked:deploymentBlocked() }, ok ? 200 : 503);
      }
      if(deploymentBlocked())throw errorResponse(503,'Обновление платформы. Данные сохранены, повторите действие после завершения обновления');
      if (request.method === "GET" && path === "/api/session") {
        try {
          const { user, session } = authenticated(request);
          return json({ user: publicUser(user), csrf: session.csrf, laboratory });
        } catch {
          return json({ user: null, laboratory });
        }
      }
      if (request.method === "POST") {
        if (request.headers.origin !== origin)
          throw errorResponse(403, "Недопустимый источник запроса");
        if(path==='/api/backup/upload') {
          const permission=authenticated(request);
          if(permission.user.role!=='admin')throw new AccessError('Только администратор управляет копиями');
          if(request.headers['x-csrf-token']!==permission.session.csrf)throw errorResponse(403,'Обновите страницу и повторите действие');
          if(previews.size+pendingPreviews>=3)throw errorResponse(429,'Слишком много подготовленных копий. Повторите через 10 минут');
          pendingPreviews++;let uploaded;
          try {
            uploaded=await receiveBackupUpload(request);ensureWritable();
            if(authenticated(request).user.role!=='admin')throw new AccessError('Доступ изменён');
            const id=token();previews.set(id,{directory:uploaded.directory,file:uploaded.file,user:permission.user.id,expires:Date.now()+600000});
            return json({id,...uploaded.summary});
          }catch(error){if(uploaded)await rm(uploaded.directory,{recursive:true,force:true}).catch(()=>{});throw error;}
          finally{pendingPreviews--;}
        }
        // Authorize large uploads before buffering their contents.
        if(path === '/api/backup/preview' || path === '/api/catalog/import') {
          const permission=authenticated(request);
          if(request.headers['x-csrf-token'] !== permission.session.csrf)throw errorResponse(403,'Обновите страницу и повторите действие');
          if(path === '/api/backup/preview' ? permission.user.role!=='admin' : !priv(permission.user))throw new AccessError('Недостаточно прав');
        }
        const data = await body(request);
        ensureWritable();
        if (path === "/api/admin-recovery/status") {
          throttle(request, "admin-recovery-status");
          return json(recoveryStatus(store, recoveryConfig, data.token));
        }
        if (path === "/api/admin-recovery") {
          throttle(request, "admin-recovery");
          loginsInFlight++;
          try { const result=await recoverAdmin(store, recoveryConfig, data);backups.markDirty();return json(result); }
          finally { loginsInFlight--; }
        }
        if (path === "/api/login") {
          const login = String(data.login || "")
            .trim()
            .toLowerCase();
          if (login.length > 200) throw errorResponse(400, "Проверьте логин");
          throttle(request, login);
          const row = store.db
            .prepare("SELECT * FROM staff WHERE login=?")
            .get(login);
          loginsInFlight++;
          let valid;
          try {
            valid = await verifyPassword(
              data.password,
              row?.password_hash || dummyHash,
            );
          } finally {
            loginsInFlight--;
          }
          ensureWritable();
          // Re-read after asynchronous password work to observe revocations.
          const latest =
            row &&
            store.db.prepare("SELECT * FROM staff WHERE id=?").get(row.id);
          const user = latest && JSON.parse(latest.payload);
          if (
            !valid ||
            !user?.active ||
            latest.password_hash !== row.password_hash
          )
            throw errorResponse(401, "Неверный логин или пароль");
          const raw = token(),
            csrf = token();
          store.db
            .prepare("DELETE FROM sessions WHERE expires<?")
            .run(Date.now());
          store.db
            .prepare(
              "INSERT INTO sessions(token_hash,user_id,csrf,expires) VALUES(?,?,?,?)",
            )
            .run(digest(raw), user.id, csrf, Date.now() + 43200_000);
          response.setHeader("Set-Cookie", sessionCookie(raw));
          return json({ user: publicUser(user), csrf });
        }
        const auth = authenticated(request);
        if(auth.user.role==='technician'&&!['/api/repairs','/api/logout','/api/password'].includes(path))throw new AccessError('Мастеру доступны только заказы мастерской');
        if (request.headers["x-csrf-token"] !== auth.session.csrf)
          throw errorResponse(403, "Обновите страницу и повторите действие");
        if(path==='/api/backups/run') {
          if(auth.user.role!=='admin')throw new AccessError('Только администратор управляет копиями');
          await backups.run('manual');return json(backups.status());
        }
        if (path === '/api/backup/preview' || path === '/api/backup/restore') {
          if(auth.user.role !== 'admin')throw new AccessError('Только администратор управляет копиями');
          for(const [key,item] of previews)if(item.expires<Date.now()) {previews.delete(key);await rm(item.directory,{recursive:true,force:true});}
          if(path.endsWith('/preview')) {
            if(previews.size+pendingPreviews>=3)throw errorResponse(429,'Слишком много подготовленных копий. Повторите через 10 минут');
            if(typeof data.file!=='string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.file))throw Error('Выберите SQLite-копию');
            const bytes=Buffer.from(data.file,'base64');
            if(bytes.length>16*1024*1024 || bytes.subarray(0,16).toString()!=='SQLite format 3\0')throw Error('Некорректная SQLite-копия или размер больше 16 МБ');
            pendingPreviews++;
            let directory;
            try {
              directory=await mkdtemp(join(tmpdir(),'alidjone-restore-'));
              const file=join(directory,'restore.sqlite');
              await writeFile(file,bytes,{mode:0o600});
              const summary=inspectDatabase(file),id=token();
              ensureWritable();
              if(authenticated(request).user.role!=='admin')throw new AccessError('Доступ изменён');
              previews.set(id,{directory,file,user:auth.user.id,expires:Date.now()+600000});
              return json({id,...summary});
            } catch(error) {if(directory)await rm(directory,{recursive:true,force:true});throw error;}
            finally {pendingPreviews--;}
          }
          const preview=previews.get(data.id);
          if(!preview || preview.expires<Date.now() || preview.user!==auth.user.id || data.confirm!=='ВОССТАНОВИТЬ')throw Error('Сначала проверьте копию и подтвердите восстановление');
          throttle(request,'backup-restore');
          const row=store.db.prepare('SELECT password_hash FROM staff WHERE id=?').get(auth.user.id);
          loginsInFlight++;
          let validPassword;
          try {validPassword=await verifyPassword(data.password,row.password_hash);} finally {loginsInFlight--;}
          ensureWritable();
          if(!validPassword || store.db.prepare('SELECT password_hash FROM staff WHERE id=?').get(auth.user.id)?.password_hash!==row.password_hash)throw errorResponse(403,'Неверный текущий пароль или доступ изменён');
          const current=authenticated(request);
          if(current.user.role!=='admin' || maintenance)throw errorResponse(403,'Доступ изменён');
          maintenance=true;
          databaseEpoch++;
          let restoreLock=false,backupSource;
          try {
            if(store.path!==':memory:') {
              // Reserve SQLite's write lock before the safety snapshot so even
              // another process cannot write data omitted from that snapshot.
              store.db.exec('BEGIN IMMEDIATE');restoreLock=true;
              backupSource=new DatabaseSync(store.path,{readOnly:true});
            }
            const safety=join(backupDirectory,'before-restore-'+Date.now()+'-'+token()+'.sqlite');
            await makeBackup(backupSource||store.db,safety);
            const latest=authenticated(request);
            if(latest.user.role!=='admin' || previews.get(data.id)!==preview || preview.expires<Date.now())throw errorResponse(403,'Подтвердите копию заново');
            restoreDatabase(store.db,preview.file,{lockHeld:restoreLock});
            restoreLock=false;
            backups.markDirty();
            // The restore is committed. A failed temporary-file cleanup must
            // not report a failed restore or leave its previews reusable.
            const completedPreviews=[...previews.values()];
            previews.clear();
            response.setHeader('Set-Cookie',sessionCookie('',0));
            const removeDirectory=options.removePreviewDirectory || (directory=>rm(directory,{recursive:true,force:true}));
            for(const item of completedPreviews)
              await Promise.resolve().then(()=>removeDirectory(item.directory)).catch(()=>console.error('Backup preview cleanup failed'));
            return json({ok:true,message:'База восстановлена. Войдите с доступом из резервной копии.'});
          } finally {
            if(restoreLock)try{store.db.exec('ROLLBACK');}catch{}
            backupSource?.close();maintenance=false;
          }
        }
        if (path === "/api/logout") {
          store.db
            .prepare("DELETE FROM sessions WHERE token_hash=?")
            .run(auth.session.token_hash);
          response.setHeader("Set-Cookie", sessionCookie("", 0));
          return json({ ok: true });
        }
        if (path === "/api/password") {
          const row = store.db
            .prepare("SELECT password_hash FROM staff WHERE id=?")
            .get(auth.user.id);
          if (!(await verifyPassword(data.current, row.password_hash)))
            throw errorResponse(400, "Текущий пароль неверен");
          const hashed = await hashPassword(data.password);
          store.transaction(() => {
            authenticated(request);
            // Guard against a concurrent administrator password reset.
            const result = store.db
              .prepare(
                "UPDATE staff SET password_hash=? WHERE id=? AND password_hash=?",
              )
              .run(hashed, auth.user.id, row.password_hash);
            if (!result.changes)
              throw errorResponse(409, "Пароль уже изменён. Войдите заново");
            store.db
              .prepare("DELETE FROM sessions WHERE user_id=?")
              .run(auth.user.id);
          });
          response.setHeader("Set-Cookie", sessionCookie("", 0));
          backups.markDirty();
          return json({ ok: true });
        }
        if(path === '/api/catalog/import' && data.apply !== true) {
          if(!priv(auth.user))throw new AccessError('Каталог изменяет только руководитель или администратор');
          return json(previewCatalogCSV(store.read(),data.csv,auth.user));
        }
        if(path==='/api/repairs'&&data.action==='translate_comment'){
          return json({status:await translateRepairNote(request,data.id,data.commentId)});
        }
        if (!["/api/action", "/api/users", "/api/cash", "/api/catalog/import", "/api/repairs"].includes(path))
          throw errorResponse(404, "Маршрут не найден");
        const key = request.headers["idempotency-key"];
        if (typeof key !== "string" || !/^[\w-]{16,100}$/.test(key))
          throw errorResponse(
            400,
            "Отсутствует ключ операции. Обновите страницу",
          );
        let hashed;
        if (path === "/api/users") {
          if (auth.user.role !== "admin")
            throw new AccessError(
              "Только администратор управляет сотрудниками",
            );
          if (!data.id || data.password)
            hashed = await hashPassword(data.password);
        }
        const requestHash = digest(path + JSON.stringify(data));
        let committed=false;
        const result = store.transaction(() => {
          const { user } = authenticated(request);
          if(path==='/api/catalog/import' && !priv(user))throw new AccessError('Недостаточно прав');
          const previous = store.db
            .prepare(
              "SELECT request_hash,result FROM operations WHERE user_id=? AND key=?",
            )
            .get(user.id, key);
          if (previous) {
            if (previous.request_hash !== requestHash)
              throw errorResponse(
                409,
                "Ключ операции уже использован для другого запроса",
              );
            return JSON.parse(previous.result);
          }
          const before = store.read(),
            state = structuredClone(before);
          let value,commentId;
          if (path === "/api/users") value = staffChange(state, data, user);
          else if (path === "/api/cash") value = cashChange(state, data, user);
          else if (path === "/api/catalog/import") value = importCatalogCSV(state,data.csv,user);
          else if (path === "/api/repairs") {
            if(data.action==='comment')commentId=token();
            value=repairAction(state,data,user,commentId);
          }
          else {
            if (
              state.documents.length >= 100000 ||
              state.products.length >= 100000
            )
              throw Error(
                "Достигнут предел активных данных. Обратитесь к администратору",
              );
            value = apply(state, data, user);
          }
          store.save(before, state);
          if (path === "/api/users") {
            if (hashed)
              store.db
                .prepare("UPDATE staff SET password_hash=? WHERE id=?")
                .run(hashed, value);
            if (data.id)
              store.db
                .prepare("DELETE FROM sessions WHERE user_id=?")
                .run(value);
          }
          const record = { result: value, ...(commentId?{commentId}:{}) };
          store.db
            .prepare(
              "INSERT INTO operations(user_id,key,request_hash,result,created) VALUES(?,?,?,?,?)",
            )
            .run(user.id, key, requestHash, JSON.stringify(record), Date.now());
          committed=true;
          return record;
        });
        if(committed)backups.markDirty();
        if(path === "/api/repairs") {
          const user=authenticated(request).user;
          if(result.commentId&&translateComment)void translateRepairNote(request,result.result,result.commentId).catch(()=>{});
          const report=repairView(store.read(),user);
          return json({ok:true,...result,repair:report.repairs.find(job=>job.id===result.result)});
        }
        if (path === "/api/users" || path === "/api/cash" || path === "/api/catalog/import")
          return json({ ok: true, ...result });
        return json({
          ...result,
          state: view(store.read(), authenticated(request).user),
        });
      }
      if (request.method === "GET" && path.startsWith("/api/")) {
        const { user } = authenticated(request);
        if(user.role==='technician'&&!['/api/state','/api/repairs'].includes(path))throw new AccessError('Мастеру доступны только заказы мастерской');
        if(path==='/api/backups/status') {
          if(user.role!=='admin')throw new AccessError('Сведения о копиях доступны администратору');
          return json(backups.status());
        }
        if(path === '/api/backup') {
          if(user.role!=='admin')throw new AccessError('Только администратор скачивает полную копию');
          if(pendingDownloads>=2)throw errorResponse(429,'Копия уже подготавливается. Повторите позже');
          pendingDownloads++;
          let directory;
          try {
            directory=await mkdtemp(join(tmpdir(),'alidjone-backup-'));
            const file=join(directory,'warehouse.sqlite');
            await makeBackup(store.db,file);
            const latest=authenticated(request);
            if(latest.user.role!=='admin')throw new AccessError('Доступ изменён');
            response.writeHead(200,{'Content-Type':'application/vnd.sqlite3','Content-Disposition':'attachment; filename="warehouse-'+new Date().toISOString().slice(0,10)+'.sqlite"'});
            await pipeline(createReadStream(file),response);return;
          } finally {pendingDownloads--;if(directory)await rm(directory,{recursive:true,force:true}).catch(()=>{});}
        }
        const state = store.read();
        if(path === '/api/transfers/incoming') {
          const params=new URL(request.url,origin).searchParams;
          for(const key of params.keys())if(key!=='shop'||params.getAll(key).length!==1)throw errorResponse(400,'Неизвестный или повторяющийся фильтр входящих');
          return json(transferNotifications(state,user,Object.fromEntries(params)));
        }
        if(path === '/api/repairs')return json({...repairView(state,user,new URL(request.url,origin).searchParams.get('shop')),translationEnabled:Boolean(translateComment)});
        if (path === "/api/state") return json(view(state, user));
        if(path === '/api/history') {
          return json(serialHistory(state,user,new URL(request.url,origin).searchParams.get('serial')));
        }
        if(path === '/api/sales-analytics') {
          const params=new URL(request.url,origin).searchParams;
          const allowed=new Set(['from','to','shop','brand','kind','product','employee','payment','q','eventMode']);
          for(const key of params.keys())if(!allowed.has(key) || params.getAll(key).length!==1)throw errorResponse(400,'Неизвестный или повторяющийся фильтр аналитики');
          return json(salesAnalytics(state,user,Object.fromEntries(params)));
        }
        if (path === "/api/finance") {
          const params = new URL(request.url, origin).searchParams;
          const rawShop = params.get("shop");
          if (rawShop !== null && !/^[0-2]$/.test(rawShop))
            throw errorResponse(400, "Выберите магазин");
          return json(
            finance(state, user, {
              shop: rawShop === null ? undefined : Number(rawShop),
              date: params.get("date") || undefined,
              from: params.get("from") || undefined,
              to: params.get("to") || undefined,
            }),
          );
        }
        if (path === "/api/users") {
          if (user.role !== "admin")
            throw new AccessError(
              "Только администратор управляет сотрудниками",
            );
          return json(state.staff.map(publicUser));
        }
        throw errorResponse(404, "Маршрут не найден");
      }
      if (request.method !== "GET" && request.method !== "HEAD")
        throw errorResponse(405, "Метод не разрешён");
      const assets = {
        "/": ["index.html", "text/html"],
        "/recover-account": ["recover.html", "text/html"],
        "/recover.js": ["recover.js", "text/javascript"],
        "/sales-analytics.js": ["sales-analytics.js", "text/javascript"],
        "/analytics-depth.css": ["analytics-depth.css", "text/css"],
        "/workshop-language.js": ["workshop-language.js", "text/javascript"],
        "/repair-ui.js": ["repair-ui.js", "text/javascript"],
        "/repairs.css": ["repairs.css", "text/css"],
        "/services-ui.js": ["services-ui.js", "text/javascript"],
        "/pos-improvements.css": ["pos-improvements.css", "text/css"],
        "/transfer-notifications.js": ["transfer-notifications.js", "text/javascript"],
        "/workspace-readability.css": ["workspace-readability.css", "text/css"],
        "/transfer-notifications.css": ["transfer-notifications.css", "text/css"],
        "/data-safety.js": ["data-safety.js", "text/javascript"],
        "/data-safety.css": ["data-safety.css", "text/css"],
        "/dashboard.css": ["dashboard.css", "text/css"],
        "/workshop.css": ["workshop.css", "text/css"],
        "/app.js": ["app.js", "text/javascript"],
        "/style.css": ["style.css", "text/css"],
        "/favicon.svg": ["favicon.svg", "image/svg+xml"],
      };
      const asset = assets[path];
      if (!asset) throw errorResponse(404, "Страница не найдена");
      const content = await readFile(join(root, "public", asset[0]));
      response.writeHead(200, { "Content-Type": asset[1] + "; charset=utf-8" });
      response.end(request.method === "HEAD" ? undefined : content);
    } catch (error) {
      if(response.headersSent){response.destroy();return;}
      const status = error.status || (error instanceof AccessError ? 403 : 400);
      if (
        error.code?.startsWith("SQLITE") ||
        error.code === "ERR_SQLITE_ERROR"
      ) {
        console.error("SQLite request failure:", error.code);
        return json(
          {
            error:
              "Не удалось сохранить данные. Повторите операцию с тем же ключом.",
          },
          503,
        );
      }
      json(
        { error: status >= 500 ? "Внутренняя ошибка сервера" : error.message },
        status,
      );
    }
  }));
  const cleanup = setInterval(() => {
    if(maintenance)return;
    for(const [key,item] of previews)if(item.expires<Date.now()) {
      previews.delete(key);rm(item.directory,{recursive:true,force:true}).catch(()=>{});
    }
  },60000);
  cleanup.unref();
  server.once('close',()=>{clearInterval(cleanup);backups.stop().catch(()=>{});for(const item of previews.values())rm(item.directory,{recursive:true,force:true}).catch(()=>{});previews.clear();});
  server.requestTimeout = 120000;
  server.headersTimeout = 10000;
  server.maxHeadersCount = 40;
  return { server, store, origin, backups };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const app = await createApp({production:process.argv.includes('--production')});
  const port = Number(process.env.PORT || 5180);
  app.server.listen(port, process.env.HOST || "127.0.0.1", () =>
    console.log(`AliDjone listening on ${port}`),
  );
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      app.server.close(async () => {
        await app.backups.stop();
        app.store.close();
        process.exit(0);
      });
      setTimeout(() => process.exit(1), 10000).unref();
    });
}
