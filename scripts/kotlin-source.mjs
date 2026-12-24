import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export function kotlinSourceSha256(root) {
  const base = 'examples/android/app/src';
  const hash = createHash('sha256');
  const names = readdirSync(join(root, base), {recursive: true})
    .filter(name => name.endsWith('.kt')).map(name => name.replaceAll('\\', '/')).sort();
  if (!names.length) throw new Error('No Kotlin sources found');
  for (const name of names) {
    hash.update(base + '/' + name).update('\0').update(readFileSync(join(root, base, name))).update('\0');
  }
  return hash.digest('hex');
}
