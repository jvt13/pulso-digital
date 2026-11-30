import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadLocalEnv} from '../newsroom/env.mjs';
import {loadStorageKey} from '../storage/env.mjs';
import {loadAdminConfig, adminDatabasePath, adminDerivedKey} from './config.mjs';
import {AdminStore} from './store.mjs';
import {AdminDataService} from './data-service.mjs';
import {createAdminServer} from './server.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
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
const dataService = new AdminDataService(root, {storageKey: storage.key});
const server = createAdminServer({
  root,
  config,
  store,
  dataService,
  logger: (entry) => console.log(JSON.stringify({at: new Date().toISOString(), component: 'admin-http', ...entry})),
});
server.listen(config.port, config.host, () => {
  console.log(`PulsoBit Admin local: http://${config.host}:${config.port}/`);
  console.log(store.userCount() === 0 ? 'Credencial inicial pendente: execute npm run admin:create-user -- USUARIO.' : 'Credencial administrativa configurada.');
});
const shutdown = () => {
  server.close(() => {
    store.close();
    process.exit(0);
  });
};
process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
