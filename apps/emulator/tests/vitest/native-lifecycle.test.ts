import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';

const run = promisify(execFile);

it('keeps native bridge ownership safe across close and emulator collection', async () => {
  const script = fileURLToPath(new URL('../native/lifecycle.mjs', import.meta.url));
  const { stdout } = await run(process.execPath, ['--expose-gc', script], { timeout: 1_800_000 });
  expect(stdout).toContain('native lifecycle passed');
});
