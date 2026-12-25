/**
 * Children that stop as a whole. A child started here leads its own process group, so one signal
 * reaches it and everything it started. A Node child blocked in `spawnSync` runs no signal handler
 * until its own child exits, so signalling only the Node process would wait out that command.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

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
