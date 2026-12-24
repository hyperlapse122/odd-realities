/**
 * Children that stop as a whole. A child started here leads its own process group, so one signal
 * reaches it and everything it started. A Node child blocked in `spawnSync` runs no signal handler
 * until its own child exits, so signalling only the Node process would wait out that command.
 */
import { spawn } from 'node:child_process';

const closedChildren = new WeakSet();

/** `spawn` with the child as the leader of a new process group. */
export function spawnGroup(command, args, options = {}) {
  const child = spawn(command, args, { ...options, shell: false, detached: true });
  child.once('close', () => closedChildren.add(child));
  return child;
}

/**
 * Sends `signal` to every process in the child's group, which can outlive the child itself until
 * its pipes close. A child that never started has no group. Once it has closed, its group id may
 * have been handed to another process, so both are skipped. A group that is gone is not an error.
 */
export function signalGroup(child, signal = 'SIGTERM') {
  if (child.pid === undefined || closedChildren.has(child)) return;
  try {
    process.kill(-child.pid, signal);
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}
