import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {collectHealth} from '../src/ops/health.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
try {
  const health = collectHealth(root);
  console.log(JSON.stringify({ok: health.evaluation.status !== 'critical', result: health}, null, 2));
  process.exitCode = health.evaluation.status === 'critical' ? 4 : 0;
} catch (error) {
  console.error(JSON.stringify({ok: false, code: error.code || 'ERROR', message: error.message}, null, 2));
  process.exitCode = 2;
}
