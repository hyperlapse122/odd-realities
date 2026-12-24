import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { acquireLock, LockHeldError, processStart } from '../../scripts/locks.mjs';

const locksModule = resolve(__dirname, '../../scripts/locks.mjs');
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'lock-test-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A pid that no process has: a child that already exited. */
function deadPid(): number {
  const child = spawnSync(process.execPath, ['-e', '']);
  return child.pid;
}

function plant(name: string, holder: object): void {
  writeFileSync(join(dir, `${name}.lock`), `${JSON.stringify({ command: 'planted', acquiredAt: 'then', token: 'planted', ...holder })}\n`);
}

/** A process that takes `name` with `script` and prints "held" once it has it. */
function holderProcess(name: string, after: string) {
  const code = `
    import { existsSync } from 'node:fs';
    import { acquireLock } from ${JSON.stringify(locksModule)};
    acquireLock(${JSON.stringify(name)}, { dir: ${JSON.stringify(dir)} });
    console.log('held');
    ${after}
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += String(chunk);
  });
  const held = new Promise<void>((resolveHeld) => child.stdout.once('data', () => resolveHeld()));
  const exited = new Promise<number | null>((resolveExit) => child.once('close', resolveExit));
  return { child, held, exited, output: () => output };
}

describe('lock', () => {
  it('fails fast naming the holder and its pid while a live process holds it', () => {
    const lock = acquireLock('device', { dir });
    expect(() => acquireLock('device', { dir })).toThrowError(LockHeldError);
    expect(() => acquireLock('device', { dir })).toThrowError(new RegExp(`pid ${process.pid}\\b`));
    lock.release();
  });

  it('can be taken again after release, and release twice is harmless', () => {
    const lock = acquireLock('device', { dir });
    lock.release();
    lock.release();
    expect(existsSync(join(dir, 'device.lock'))).toBe(false);
    acquireLock('device', { dir }).release();
  });

  it('keeps separate names apart', () => {
    const first = acquireLock('device-a', { dir });
    const second = acquireLock('device-b', { dir });
    first.release();
    second.release();
  });

  it('takes over a lock whose holder is dead', () => {
    plant('device', { pid: deadPid(), startedAt: null });
    const lock = acquireLock('device', { dir });
    expect(JSON.parse(readFileSync(lock.path, 'utf8')).pid).toBe(process.pid);
    lock.release();
  });

  it('takes over a lock whose pid now belongs to a process that started at another time', () => {
    plant('device', { pid: process.pid, startedAt: 'Mon Jan  1 00:00:00 2001' });
    expect(processStart(process.pid)).not.toBe('Mon Jan  1 00:00:00 2001');
    acquireLock('device', { dir }).release();
  });

  it('takes over a lock file it cannot read', () => {
    writeFileSync(join(dir, 'device.lock'), 'not json');
    acquireLock('device', { dir }).release();
  });

  it('releases on exit when the holder never did', async () => {
    const { held, exited } = holderProcess('device', '');
    await held;
    await exited;
    expect(existsSync(join(dir, 'device.lock'))).toBe(false);
  });

  it('is released, after exit listeners prepended by the holder, when the holder gets SIGTERM', async () => {
    const { child, held, exited, output } = holderProcess(
      'device',
      `process.prependListener('exit', () => console.log('cleanup saw lock', existsSync(${JSON.stringify(join(dir, 'device.lock'))})));
       setInterval(() => {}, 1000);`,
    );
    await held;
    child.kill('SIGTERM');
    expect(await exited).toBe(143);
    expect(output()).toContain('cleanup saw lock true');
    expect(existsSync(join(dir, 'device.lock'))).toBe(false);
  });

  it('is not left behind by a holder killed without cleanup', async () => {
    const { child, held, exited } = holderProcess('device', 'setInterval(() => {}, 1000);');
    await held;
    expect(() => acquireLock('device', { dir })).toThrowError(LockHeldError);
    child.kill('SIGKILL');
    await exited;
    acquireLock('device', { dir }).release();
  });

  it('waits for a live holder, says who holds it, and proceeds once it lets go', async () => {
    const { held, exited } = holderProcess('build', 'setTimeout(() => process.exit(0), 1200);');
    await held;
    const notices: string[] = [];
    const started = Date.now();
    const lock = acquireLock('build', { dir, wait: true, log: (message: string) => notices.push(message) });
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(notices[0]).toMatch(/waiting for build: held by pid \d+/);
    lock.release();
    await exited;
  });
});
