/**
 * What one native run owns and what it shares. A run owns its id, its output directory and its
 * device; the generated `ios/` and `android/` trees are shared per checkout and the devices are
 * shared per machine, so each gets a lock (see `locks.mjs`).
 */
import { createHash, randomBytes } from 'node:crypto';
import { acquireLock } from './locks.mjs';

/** The devices a run targets when `IOS_SIM_UDID` or `ANDROID_SERIAL` is unset. */
export const DEFAULT_IOS_SIM_UDID = '98415AB3-603D-4E3D-82B1-5D5D2C8A3926';
export const DEFAULT_ANDROID_SERIAL = 'emulator-5554';

export function deviceTargets(env = process.env) {
  return {
    iosSimUdid: env.IOS_SIM_UDID ?? DEFAULT_IOS_SIM_UDID,
    androidSerial: env.ANDROID_SERIAL ?? DEFAULT_ANDROID_SERIAL,
  };
}

/** The id of this run: `MATRIX_RUN_ID` when a parent run fixed it, else 8 random hex digits. */
export function newRunId(env = process.env) {
  return env.MATRIX_RUN_ID ?? randomBytes(4).toString('hex');
}

/** The device a platform run targets: a simulator UDID, an adb serial, or null for `node`. */
export function deviceFor(platform, env = process.env) {
  const targets = deviceTargets(env);
  if (platform === 'ios') return targets.iosSimUdid;
  if (platform === 'android') return targets.androidSerial;
  return null;
}

/** A short file-name-safe tag for a device; empty for the platform's default device. */
export function deviceTag(platform, device) {
  if (device === null || device === (platform === 'ios' ? DEFAULT_IOS_SIM_UDID : DEFAULT_ANDROID_SERIAL)) return '';
  const slug = device.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  // A UDID's first 8 digits tell simulators apart; an adb serial is short and kept whole.
  return platform === 'ios' ? slug.slice(0, 8) : slug.slice(0, 32);
}

/**
 * The output directory name of a run: `<platform>` on the default device, `<platform>-<tag>` on
 * any other, with `-planted` for a planted-failure run. Runs on different devices never share one.
 */
export function outDirName(platform, device, planted = false) {
  const tag = deviceTag(platform, device);
  return `${platform}${tag === '' ? '' : `-${tag}`}${planted ? '-planted' : ''}`;
}

/** Claims a device for this process or throws `LockHeldError` naming the process that holds it. */
export function claimDevice(platform, device) {
  return acquireLock(`device-${platform}-${device.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')}`, { wait: false });
}

/**
 * Takes the lock on a platform's generated native tree (`ios/` or `android/` in this checkout),
 * waiting its turn unless `wait` is false. `expo prebuild --clean` rewrites that tree, so hold the lock from the
 * prebuild until the last read of the tree or of its build output.
 */
export function lockBuildTree(platform, appRoot, { wait = true } = {}) {
  const checkout = createHash('sha1').update(appRoot).digest('hex').slice(0, 8);
  return acquireLock(`build-${platform}-${checkout}`, {
    wait,
    log: (message) => process.stdout.write(`${message}\n`),
  });
}

/** Where a per-run file goes on an Android device, so two runs never share one. */
export function deviceFile(runId, name, dir = '/sdcard') {
  return `${dir}/odd-realities-${runId}-${name}`;
}
