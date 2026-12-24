import { spawnSync, type ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { signalGroup, spawnGroup } from '../../scripts/child-group.mjs';

/** A Node process that prints the pid of a 30 s `sleep` and then blocks in `spawnSync` on it. */
const BLOCKED = `
  const { spawnSync } = require('node:child_process');
  process.on('SIGTERM', () => process.exit(143));
  spawnSync('sh', ['-c', 'sleep 30 & echo $!; wait'], { stdio: ['ignore', 'inherit', 'ignore'] });
`;

function started(child: ChildProcess): Promise<number> {
  return new Promise((resolve) => child.stdout!.once('data', (chunk) => resolve(Number(String(chunk).trim()))));
}

function closed(child: ChildProcess): Promise<number> {
  const start = Date.now();
  return new Promise((resolve) => child.once('close', () => resolve(Date.now() - start)));
}

const alive = (pid: number) => spawnSync('kill', ['-0', String(pid)]).status === 0;

// Killed after each test, so a failed assertion leaves no `sleep 30` behind.
const leftovers: number[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const pid of leftovers.splice(0)) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
    try {
      process.kill(pid, 'SIGKILL');
    } catch {}
  }
});

describe('a child group', () => {
  it('rejects executable overrides before spawning', () => {
    expect(() => spawnGroup('/bin/sh', ['-c', 'exit 0'])).toThrow(/unsupported matrix executable/);
  });

  it.each(['node', 'bash'])('starts %s without searching the child PATH', async (command) => {
    const child = spawnGroup(command, ['--version'], { env: { ...process.env, PATH: '' }, stdio: 'ignore' });
    await expect(new Promise((resolve, reject) => child.once('error', reject).once('close', resolve))).resolves.toBe(0);
  });

  it('stops at once on a signal while its Node process waits in spawnSync', async () => {
    const child = spawnGroup(process.execPath, ['-e', BLOCKED], { stdio: ['ignore', 'pipe', 'ignore'] });
    leftovers.push(child.pid!);
    const sleeper = await started(child);
    leftovers.push(sleeper);
    const done = closed(child);
    signalGroup(child, 'SIGTERM');
    expect(await done).toBeLessThan(5_000);
    expect(alive(sleeper)).toBe(false);
  });

  it('still reaches what the child started after the child itself exited', async () => {
    const child = spawnGroup('sh', ['-c', 'sleep 30 & echo $!'], { stdio: ['ignore', 'pipe', 'ignore'] });
    leftovers.push(child.pid!);
    const sleeper = await started(child);
    leftovers.push(sleeper);
    // 'exit', not 'close': the sleeper keeps the stdout pipe open.
    await new Promise((resolve) => child.once('exit', resolve));
    expect(alive(sleeper)).toBe(true);
    signalGroup(child, 'SIGTERM');
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(alive(sleeper)).toBe(false);
  });

  it('sends nothing once the child has closed, since its group id may be reused by then', async () => {
    const child = spawnGroup(process.execPath, ['-e', ''], { stdio: 'ignore' });
    await closed(child);
    const kill = vi.spyOn(process, 'kill');
    expect(() => signalGroup(child)).not.toThrow();
    expect(kill).not.toHaveBeenCalled();
  });

  it('is not an error to signal a child that never started', async () => {
    const child = spawnGroup('node', [], { cwd: '/nonexistent/even-child', stdio: 'ignore' });
    const failed = new Promise((resolve) => child.once('error', resolve));
    expect(() => signalGroup(child)).not.toThrow();
    await failed;
    expect(() => signalGroup(child)).not.toThrow();
  });
});
