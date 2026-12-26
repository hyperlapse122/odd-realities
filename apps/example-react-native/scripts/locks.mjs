/**
 * Cross-process locks for the native harness, held as files under one machine-wide directory.
 *
 * A lock file holds its holder (`{ pid, startedAt, command, acquiredAt, token }`) and is created
 * with `link(2)`, so a reader never sees a half-written file. A lock never outlives its holder: a
 * holder whose pid is gone, or whose pid now belongs to a process that started later, is stale and
 * is taken over, one taker at a time. A held lock is released on exit, and SIGINT and SIGTERM exit.
 *
 * Everything here is synchronous, so a build script that blocks on `spawnSync` can take a lock too.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { constants, homedir } from 'node:os';
import { join } from 'node:path';

const POLL_MS = 500;
const WAIT_NOTICE_MS = 30_000;

/** Where the harness keeps state shared by every shell of this user, whatever its `TMPDIR`. */
export const stateRoot = () => join(homedir(), '.cache', 'odd-realities-native');

/** Where lock files live. Devices are machine-wide, so this is too. */
export function locksDir() {
  return process.env.MATRIX_LOCK_DIR ?? join(stateRoot(), 'locks');
}

/** A held lock named `name` with a live holder. `holder` is the holder's record. */
export class LockHeldError extends Error {
  constructor(name, holder) {
    super(`${name} is in use by pid ${holder.pid} (${holder.command}) since ${holder.acquiredAt}`);
    this.name = 'LockHeldError';
    this.lockName = name;
    this.holder = holder;
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** The start time `ps` reports for a pid, or null when the pid is gone or `ps` cannot tell. */
export function processStart(pid) {
  // `lstart` is local time, so fix the zone: a holder and a waiter in different zones must agree.
  const result = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, TZ: 'UTC', LC_ALL: 'C' } });
  const text = (result.stdout ?? '').trim();
  return result.status === 0 && text.length > 0 ? text : null;
}

/** True while the holder's process runs; a reused pid has a different start time. */
export function holderAlive(holder) {
  try {
    process.kill(holder.pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
  }
  const started = processStart(holder.pid);
  return started === null || holder.startedAt === null || holder.startedAt === started;
}

function readHolder(path) {
  try {
    const holder = JSON.parse(readFileSync(path, 'utf8'));
    return Number.isInteger(holder?.pid) ? holder : 'corrupt';
  } catch (error) {
    return error.code === 'ENOENT' ? null : 'corrupt';
  }
}

/** Creates `path` holding `record` in one step; false when it exists. */
function createExclusive(path, record) {
  const staging = `${path}.${record.token}.tmp`;
  writeFileSync(staging, `${JSON.stringify(record)}\n`);
  try {
    linkSync(staging, path);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    rmSync(staging, { force: true });
  }
}

/** A takeover that crashed leaves its guard behind; one this old is not running. */
const TAKEOVER_STALE_MS = 10_000;

/**
 * Removes the stale lock `seen`. One waiter at a time takes over: the guard is created like a
 * lock, and the holder is read again under it, so a lock another process just took is left alone.
 */
function evict(path, seen) {
  const guard = `${path}.takeover`;
  const mine = { pid: process.pid, token: randomBytes(6).toString('hex') };
  if (!createExclusive(guard, mine)) {
    try {
      if (Date.now() - statSync(guard).mtimeMs > TAKEOVER_STALE_MS) rmSync(guard, { force: true });
    } catch {
      // The guard went away between the two calls.
    }
    sleepSync(50);
    return;
  }
  try {
    const current = readHolder(path);
    const unchanged = current === 'corrupt' ? seen === 'corrupt' : current !== null && seen !== 'corrupt' && current.token === seen.token;
    if (unchanged) rmSync(path, { force: true });
  } finally {
    rmSync(guard, { force: true });
  }
}

const held = new Set();
let hooked = false;

function releaseAll() {
  for (const lock of [...held]) lock.release();
}

function installHooks() {
  if (hooked) return;
  hooked = true;
  process.on('exit', releaseAll);
  // A signal exits through the normal path, so every `exit` listener runs, this one last. A process
  // that handles the signal itself, as `matrix-parallel` does to delete its devices, decides when to exit.
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      if (process.listenerCount(signal) === 1) process.exit(128 + constants.signals[signal]);
    });
  }
}

/**
 * Takes the lock `name`. With `wait` false it throws `LockHeldError` when a live process holds
 * it; with `wait` true it polls, saying who holds it, until the lock is free. Returns
 * `{ name, path, release }`; `release` is safe to call twice.
 */
export function acquireLock(name, { wait = false, dir = locksDir(), log = (message) => process.stderr.write(`${message}\n`) } = {}) {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.lock`);
  const record = {
    pid: process.pid,
    startedAt: processStart(process.pid),
    command: process.argv.slice(1).map((part) => part.replace(/^.*\//, '')).join(' ').slice(0, 120),
    acquiredAt: new Date().toISOString(),
    token: randomBytes(6).toString('hex'),
  };
  const waitStart = Date.now();
  let lastNotice = 0;
  for (;;) {
    if (createExclusive(path, record)) break;
    const holder = readHolder(path);
    if (holder === null) continue;
    if (holder === 'corrupt' || !holderAlive(holder)) {
      evict(path, holder);
      continue;
    }
    if (!wait) throw new LockHeldError(name, holder);
    if (Date.now() - lastNotice >= WAIT_NOTICE_MS || lastNotice === 0) {
      lastNotice = Date.now();
      log(`[lock] waiting for ${name}: held by pid ${holder.pid} (${holder.command}) since ${holder.acquiredAt}; waited ${Math.round((Date.now() - waitStart) / 1000)} s`);
    }
    sleepSync(POLL_MS);
  }
  const lock = {
    name,
    path,
    release() {
      if (!held.delete(lock)) return;
      // Only remove the file while it is still ours.
      const current = readHolder(path);
      if (current !== null && current !== 'corrupt' && current.token === record.token) rmSync(path, { force: true });
    },
  };
  held.add(lock);
  installHooks();
  return lock;
}
