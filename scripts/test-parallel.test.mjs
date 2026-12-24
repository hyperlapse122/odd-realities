// Run with: node --test scripts/*.test.mjs
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), 'test-parallel.mjs');

/** Starts a run of the protocol suite, signals it once the suite prints, and resolves its exit code. */
function stopWith(signal) {
  const run = spawn(process.execPath, [script, 'protocol'], { stdio: ['ignore', 'pipe', 'ignore'] });
  run.stdout.once('data', () => run.kill(signal));
  return new Promise((resolve) => run.once('exit', (code, killedBy) => resolve({ code, killedBy })));
}

for (const [signal, code] of [
  ['SIGHUP', 129],
  ['SIGINT', 130],
  ['SIGTERM', 143],
]) {
  test(`a run stopped by ${signal} exits with ${code}`, { timeout: 60_000 }, async () => {
    assert.deepEqual(await stopWith(signal), { code, killedBy: null });
  });
}

test('rejects inherited property names before launching suites', () => {
  const run = spawnSync(process.execPath, [script, 'constructor'], { encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /unknown suite: constructor/);
});
