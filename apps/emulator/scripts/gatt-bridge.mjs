#!/usr/bin/env node
// Runs `even-emu bridge` (the Rust raw-GATT bridge). Arguments pass through; signals are forwarded
// so the bridge shuts down cleanly.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cliPath } from './native-stamp.mjs';

if (!existsSync(cliPath)) {
  process.stderr.write(`even-emu binary missing at ${cliPath}. Run \`pnpm --filter @hyperlapse122/odd-realities-emulator build:native\` first.\n`);
  process.exit(1);
}

const child = spawn(cliPath, ['bridge', ...process.argv.slice(2)], {
  stdio: 'inherit',
});
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(signal, () => child.kill(signal));
}
child.on('exit', (code, signal) => {
  process.exit(code ?? (signal === null ? 1 : 128));
});
