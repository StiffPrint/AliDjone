import { digest, hashPassword, validatePassword } from './auth.mjs';

const denied = () => Object.assign(Error('Ссылка недействительна или уже использована'), {status: 403});
// Only the hash is deployed. The bearer secret stays with the owner.
export async function recoverAdmin(store, config, data, now = Date.now) {
  const valid = () => config && /^[a-f0-9]{64}$/.test(config.tokenHash)
    && Number.isFinite(config.expires) && now() < config.expires
    && typeof data.token === 'string' && data.token.length === 43
    && digest(data.token) === config.tokenHash;
  if (!valid()) throw denied();
  validatePassword(data.password, 12);
  const key = 'admin-recovery:' + config.tokenHash;
  const row = store.db.prepare('SELECT * FROM staff WHERE login=?').get(config.login);
  const user = row && JSON.parse(row.payload);
  if (!user?.active || user.role !== 'admin' || store.db.prepare('SELECT 1 FROM operations WHERE user_id=? AND key=?').get(row.id,key)) throw denied();
  const hashed = await hashPassword(data.password);
  store.transaction(() => {
    const latest = store.db.prepare('SELECT * FROM staff WHERE id=?').get(row.id);
    const current = latest && JSON.parse(latest.payload);
    if (!valid() || !current?.active || current.role !== 'admin' || latest.login !== config.login || latest.password_hash !== row.password_hash
      || store.db.prepare('SELECT 1 FROM operations WHERE user_id=? AND key=?').get(row.id,key)) throw denied();
    store.db.prepare('UPDATE staff SET password_hash=? WHERE id=?').run(hashed,row.id);
    store.db.prepare('DELETE FROM sessions WHERE user_id=?').run(row.id);
    // Permanent receipt: survives restarts and release changes; no schema change.
    store.db.prepare('INSERT INTO operations(user_id,key,request_hash,result,created) VALUES(?,?,?,?,?)')
      .run(row.id,key,config.tokenHash,JSON.stringify({recovered:true}),now());
  });
  return {ok:true,login:config.login};
}
