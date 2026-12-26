/**
 * Children that stop as a whole. A child started here leads its own process group, so one signal
 * reaches it and everything it started. A Node child blocked in `spawnSync` runs no signal handler
 * until its own child exits, so signalling only the Node process would wait out that command.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { processStart } from './locks.mjs';

const closedChildren = new WeakSet();

/** `spawn` with the child as the leader of a new process group. */
export function spawnGroup(command, args, options = {}) {
  let executable;
  if (command === 'node' || command === process.execPath) executable = process.execPath;
  else if (command === 'bash') executable = existsSync('/bin/bash') ? '/bin/bash' : '/run/current-system/sw/bin/bash';
  else if (command === 'sh') executable = '/bin/sh';
  // The driver tools come from the user's PATH.
  else if (command === 'pnpm' || command === 'python3' || command === 'xcodebuild') executable = command;
  else throw new Error('unsupported matrix executable');
  const child = spawn(executable, args, { ...options, shell: false, detached: true });
  child.once('close', () => closedChildren.add(child));
  return child;
}

/**
 * Sends `signal` to every process in the child's group, which can outlive the child itself until
 * its pipes close. A child that never started has no group. Once it has closed, its group id may
 * have been handed to another process, so both are skipped. A group that is gone is not an error,
 * nor is one macOS refuses with EPERM because nothing left in it can be signalled.
 */
export function signalGroup(child, signal = 'SIGTERM') {
  if (child.pid === undefined || closedChildren.has(child)) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH' && error.code !== 'EPERM') throw error;
  }
}

/**
 * Stops a child together with helpers it started in groups of their own. Xcode does that with
 * DTServiceHub, which ignores SIGTERM and outlives a signalled xcodebuild.
 */
export function groupStopper(child) {
  const helpers = new Map();
  return {
    /** Signals the group, after noting the child's own children while it still has them. */
    signal(signal = 'SIGTERM') {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        const listed = spawnSync('pgrep', ['-P', String(child.pid)], { encoding: 'utf8' });
        for (const pid of (listed.stdout ?? '').split('\n').filter(Boolean).map(Number)) helpers.set(pid, processStart(pid));
      }
      signalGroup(child, signal);
    },
    /** Kills the noted children that still run. A reused pid has a different start time. */
    killHelpers() {
      for (const [pid, startedAt] of helpers) {
        if (startedAt === null || processStart(pid) !== startedAt) continue;
        try {
          process.kill(pid, 'SIGKILL');
        } catch (error) {
          if (error.code !== 'ESRCH') throw error;
        }
      }
      helpers.clear();
    },
  };
}
