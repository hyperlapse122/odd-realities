#!/usr/bin/env node
// Runs every test suite at once and reports each suite's exit status and wall time.
// Rust runs under cargo-nextest (.config/nextest.toml caps the Renode tests); the Vitest
// suites run their own worker pools. Usage: node scripts/test-parallel.mjs [suite...]
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SUITES = {
  rust: ['pnpm', ['--filter', '@hyperlapse122/odd-realities-emulator', 'test:rust:parallel']],
  emulator: ['pnpm', ['--filter', '@hyperlapse122/odd-realities-emulator', 'test']],
  example: ['pnpm', ['--filter', '@odd-realities/example', 'test']],
  protocol: ['pnpm', ['--filter', '@hyperlapse122/odd-realities-protocol', 'test']],
};

const names = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(SUITES);
const unknown = names.filter((name) => !Object.hasOwn(SUITES, name));
if (unknown.length > 0) {
  console.error(`unknown suite: ${unknown.join(', ')} (known: ${Object.keys(SUITES).join(', ')})`);
  process.exit(2);
}

// A stopped run exits with 128 plus the signal's number, as a shell reports a process it ended.
const STOP_CODES = { SIGHUP: 129, SIGINT: 130, SIGTERM: 143 };
const children = new Set();
let stoppedBy = null;
for (const signal of Object.keys(STOP_CODES)) {
  process.on(signal, () => {
    stoppedBy ??= signal;
    for (const child of children) {
      // A suite that never started has no group; a group can outlive its leader.
      if (child.pid === undefined) continue;
      try {
        process.kill(-child.pid, signal);
      } catch (error) {
        if (error.code !== 'ESRCH') throw error;
      }
    }
  });
}

function runSuite(name) {
  const [command, args] = SUITES[name];
  const started = Date.now();
  return new Promise((resolve) => {
    // Each suite leads its own process group, so a stop reaches cargo, Vitest and their workers.
    const child = spawn(command, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    children.add(child);
    const prefix = (stream, out) => {
      let pending = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop();
        for (const line of lines) out.write(`[${name}] ${line}\n`);
      });
      stream.on('end', () => pending && out.write(`[${name}] ${pending}\n`));
    };
    prefix(child.stdout, process.stdout);
    prefix(child.stderr, process.stderr);
    child.on('error', (error) => {
      children.delete(child);
      resolve({ name, code: 1, seconds: 0, error: error.message });
    });
    child.on('close', (code) => {
      children.delete(child);
      resolve({ name, code: code ?? 1, seconds: (Date.now() - started) / 1000 });
    });
  });
}

const results = await Promise.all(names.map(runSuite));
for (const { name, code, seconds, error } of results) {
  console.log(`${code === 0 ? 'PASS' : 'FAIL'} ${name} ${seconds.toFixed(1)}s${error ? ` (${error})` : ''}`);
}
process.exit(stoppedBy !== null ? STOP_CODES[stoppedBy] : results.some((result) => result.code !== 0) ? 1 : 0);
