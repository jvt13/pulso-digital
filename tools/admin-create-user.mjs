import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadLocalEnv} from '../src/newsroom/env.mjs';
import {loadStorageKey} from '../src/storage/env.mjs';
import {check} from '../src/storage/common.mjs';
import {adminDatabasePath, adminDerivedKey, loadAdminConfig} from '../src/admin/config.mjs';
import {AdminStore} from '../src/admin/store.mjs';
import {readPassword} from '../src/admin/password-input.mjs';
import {validateUsername} from '../src/admin/security.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const usernameArg = process.argv[2];
check(usernameArg && !usernameArg.startsWith('--'), 'CLI', 'Uso: npm run admin:create-user -- USUARIO');
const username = validateUsername(usernameArg);
loadLocalEnv(root);
const config = loadAdminConfig(root);
const storage = loadStorageKey(root);
const store = new AdminStore({
  dbPath: adminDatabasePath(root),
  key: adminDerivedKey(storage.key),
  passwordParameters: config.password,
  loginWindowMs: config.loginWindowMs,
  loginMaxAttempts: config.loginMaxAttempts,
  sessionTtlMs: config.sessionTtlMs,
  sessionIdleMs: config.sessionIdleMs,
});
try {
  check(store.userCount() === 0, 'ADMIN_BOOTSTRAP_CLOSED', 'A credencial inicial já foi configurada.');
  const password = await readPassword('Senha administrativa (mínimo 12 caracteres): ');
  const confirmation = await readPassword('Confirme a senha: ');
  check(password === confirmation, 'PASSWORD_CONFIRMATION', 'As senhas não coincidem.');
  const result = await store.createUser(username, password);
  console.log(JSON.stringify({ok: true, username, userId: result.id, createdAt: result.createdAt, secretStoredInGit: false}, null, 2));
} finally {
  store.close();
}
