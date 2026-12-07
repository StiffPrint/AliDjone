// Keep in sync with release_content_allowed() in deploy/receive-release.py.
const privateDirectories = new Set(['data', 'backups', 'outputs', 'secrets', '.secrets', 'node_modules', '.git', '.ssh', '.codex', '.agents', '__pycache__']);
const privateNames = new Set(['admin-access.txt', '.netrc', '.npmrc', 'credentials.json', 'credentials.txt', 'secrets.json']);
const privateSuffix = /(?:\.sqlite[^/]*|\.db(?:[-.][^/]*)?|\.(?:pem|key|p12|pfx|p8|ppk|jks|keystore|pyc|pyo))$/i;
const privateKeyName = /^id_(?:rsa|dsa|ecdsa|ed25519|xmss)(?:$|[_.])/i;
export function isReleaseContentPath(path) {
  if (typeof path !== 'string' || path.includes('\\') || path.includes('\0')) return false;
  return path.split('/').filter(Boolean).every(part => {
    const name=part.toLowerCase();
    return part!=='..' && !privateDirectories.has(name) && !privateNames.has(name) && !name.startsWith('.env') && !name.startsWith('.dev.vars') && !privateSuffix.test(name) && !privateKeyName.test(name);
  });
}
