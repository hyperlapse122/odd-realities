import { spawnSync } from 'node:child_process';
import { entries } from '../action-matrix.mjs';
import { resolve } from 'node:path';
const [out, ...ranges] = process.argv.slice(2);
if (!process.env.MATRIX_MOUNTED || !out || !ranges.length) throw Error('Specify an output directory and inclusive index ranges');
let failed = false;
for (const range of ranges) {
  const [first, last = first] = range.split('-').map(Number);
  if (!entries[first] || !entries[last] || first > last) throw Error('Invalid range: ' + range);
  const only = '^(' + entries.slice(first, last + 1).map(entry => entry.action).join('|') + ')$';
  const child = spawnSync(process.execPath, ['scripts/action-matrix.mjs', 'android', '--only', only], {
    env: {...process.env, MATRIX_OUT: resolve(out, range)}, stdio: 'inherit',
  });
  if (child.status !== 0) failed = true;
  if (child.status !== 0 && child.status !== 1) process.exit(child.status ?? 2);
}
process.exitCode = Number(failed);
