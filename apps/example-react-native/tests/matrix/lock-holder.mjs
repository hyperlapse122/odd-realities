import { existsSync } from 'node:fs';
import { acquireLock } from '../../scripts/locks.mjs';

const [, , dir, name, mode] = process.argv;
const lock = acquireLock(name, { dir });
if (mode === 'hold') {
  process.prependListener('exit', () => console.log('cleanup saw lock', existsSync(lock.path)));
  setInterval(() => {}, 1000);
} else if (mode === 'wait') {
  setTimeout(() => process.exit(0), 1200);
}
console.log('held');
