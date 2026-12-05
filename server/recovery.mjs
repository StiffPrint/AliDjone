import { digest, hashPassword, validatePassword } from './auth.mjs';

const denied = () => Object.assign(Error('Ссылка недействительна или уже использована'), {status: 403});
// The owner secret authorizes recovery of the original active administrator.
function validateSecret(config, secret, now) {
  if (!config || !/^[a-f0-9]{64}$/.test(config.tokenHash)
    || !Number.isFinite(config.expires) || now() >= config.expires
    || typeof secret !== 'string' || secret.length !== 43
    || digest(secret) !== config.tokenHash) throw denied();
}
function targetAdmin(store, config) {
  const rows = config.target === 'initial-admin'
    ? store.db.prepare('SELECT * FROM staff ORDER BY rowid').all()
    : [store.db.prepare('SELECT * FROM staff WHERE login=?').get(config.login)].filter(Boolean);
  return rows.find(row => {const user=JSON.parse(row.payload);return user.active && user.role === 'admin';});
}
export function recoveryStatus(store, config, secret, now = Date.now) {
  validateSecret(config, secret, now);
  const row=targetAdmin(store,config);
  if (!row) throw Object.assign(Error('Активный администратор не найден. Обратитесь к владельцу проекта.'),{status:409});
  const used=Boolean(store.db.prepare('SELECT 1 FROM operations WHERE user_id=? AND key=?').get(row.id,'admin-recovery:'+config.tokenHash));
  return {login:row.login,used};
}
export async function recoverAdmin(store, config, data, now = Date.now) {
  validateSecret(config, data.token, now);
  const valid = () => {validateSecret(config, data.token, now);return true;};
  validatePassword(data.password, 12);
  const key = 'admin-recovery:' + config.tokenHash;
  const row = targetAdmin(store, config);
  const user = row && JSON.parse(row.payload);
  if (!user?.active || user.role !== 'admin' || store.db.prepare('SELECT 1 FROM operations WHERE user_id=? AND key=?').get(row.id,key)) throw denied();
  const hashed = await hashPassword(data.password);
  store.transaction(() => {
    const latest = store.db.prepare('SELECT * FROM staff WHERE id=?').get(row.id);
    const current = latest && JSON.parse(latest.payload);
    if (!valid() || !current?.active || current.role !== 'admin' || latest.login !== row.login || latest.password_hash !== row.password_hash
      || store.db.prepare('SELECT 1 FROM operations WHERE user_id=? AND key=?').get(row.id,key)) throw denied();
    store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(hashed,row.id);
    store.db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.id);
    // Permanent receipt: survives restarts and release changes; no schema change.
    store.db.prepare('INSERT INTO operations(user_id,key,request_hash,result,created) VALUES(?,?,?,?,?)')
      .run(row.id,key,config.tokenHash,JSON.stringify({recovered:true}),now());
  });
  return {ok:true,login:row.login};
}
