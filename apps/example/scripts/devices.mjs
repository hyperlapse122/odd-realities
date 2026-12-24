#!/usr/bin/env node
/**
 * Throwaway iOS simulators and Android emulators for native runs. Each run gets its own devices, so
 * runs never share one. The native apps cannot run in containers (iOS needs macOS, the emulator needs
 * the host's hypervisor), so isolation here is one device per run, created and deleted by name.
 *
 * Usage: node scripts/devices.mjs create <ios|android> [--name <name>] [--port <console port>]
 *        node scripts/devices.mjs delete <ios|android> <name>
 *        node scripts/devices.mjs list
 *
 * `create` prints one JSON line `{ platform, id, name, ... }`; `id` is the simulator UDID or the
 * adb serial, which is what `IOS_SIM_UDID` and `ANDROID_SERIAL` take. Only devices named
 * `odd-par-*` are ever created, listed or deleted, so a hand-made device is safe from `delete`.
 *
 * Templates: a new simulator copies the device type and runtime of `IOS_SIM_TEMPLATE_UDID` (default:
 * the harness's default simulator); a new AVD copies the system image and device profile of
 * `ANDROID_AVD_TEMPLATE` (default: the first AVD). Both templates are only read.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireLock, stateRoot } from './locks.mjs';
import { DEFAULT_IOS_SIM_UDID } from './run-context.mjs';

export const DEVICE_PREFIX = 'odd-par-';
const BOOT_TIMEOUT_MS = 6 * 60_000;
const FIRST_EMULATOR_PORT = 5556;
const LAST_EMULATOR_PORT = 5680;

const stateDir = () => join(stateRoot(), 'devices');
const stateFile = (name) => join(stateDir(), `${name}.json`);
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function log(message) {
  process.stderr.write(`[devices] ${message}\n`);
}

/** A name for a throwaway device: `odd-par-<runId>-<platform><index>`. */
export function deviceName(runId, platform, index) {
  return `${DEVICE_PREFIX}${runId}-${platform}${index}`;
}

function exec(command, args, { input, timeoutMs = 120_000 } = {}) {
  return new Promise((resolveExec) => {
    const child = spawn(command, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      resolveExec({ status: -1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.once('close', (status) => {
      clearTimeout(timer);
      resolveExec({ status, stdout, stderr });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

async function execOk(command, args, options) {
  const result = await exec(command, args, options);
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit ${result.status}\n${result.stdout}${result.stderr}`.trim());
  return result.stdout;
}

// ---------------------------------------------------------------------------------------------
// iOS

async function simctlDevices() {
  const { devices } = JSON.parse(await execOk('xcrun', ['simctl', 'list', '-j', 'devices']));
  return Object.entries(devices).flatMap(([runtime, list]) => list.map((device) => ({ ...device, runtime })));
}

/** The device type and runtime a new simulator copies from the template simulator. */
async function iosTemplate() {
  const udid = process.env.IOS_SIM_TEMPLATE_UDID ?? DEFAULT_IOS_SIM_UDID;
  const template = (await simctlDevices()).find((device) => device.udid === udid);
  if (template === undefined) throw new Error(`template simulator ${udid} not found; set IOS_SIM_TEMPLATE_UDID to an installed simulator`);
  return { type: template.deviceTypeIdentifier, runtime: template.runtime };
}

export async function provisionIos({ name, track = () => {} }) {
  const { type, runtime } = await iosTemplate();
  const udid = (await execOk('xcrun', ['simctl', 'create', name, type, runtime])).trim();
  track({ platform: 'ios', id: udid, name });
  try {
    log(`ios ${name}: created ${udid}, booting`);
    await execOk('xcrun', ['simctl', 'bootstatus', udid, '-b'], { timeoutMs: BOOT_TIMEOUT_MS });
  } catch (error) {
    await teardown({ platform: 'ios', id: udid, name });
    throw error;
  }
  log(`ios ${name}: booted`);
  return { platform: 'ios', id: udid, name };
}

// ---------------------------------------------------------------------------------------------
// Android

function sdkRoot() {
  const root = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  if (root === undefined) throw new Error('set ANDROID_HOME to the Android SDK');
  return root;
}

const adbPath = () => join(sdkRoot(), 'platform-tools/adb');
const emulatorPath = () => join(sdkRoot(), 'emulator/emulator');

/** `avdmanager` from the SDK's newest `cmdline-tools` folder. */
function avdmanagerPath() {
  const tools = join(sdkRoot(), 'cmdline-tools');
  const versions = existsSync(tools) ? readdirSync(tools).sort().reverse() : [];
  const found = versions.map((version) => join(tools, version, 'bin/avdmanager')).find((path) => existsSync(path));
  if (found === undefined) throw new Error(`avdmanager not found under ${tools}`);
  return found;
}

const avdHome = () => process.env.ANDROID_AVD_HOME ?? join(process.env.ANDROID_USER_HOME ?? join(homedir(), '.android'), 'avd');

function readIni(path) {
  return Object.fromEntries(readFileSync(path, 'utf8').split('\n').filter((line) => line.includes('=')).map((line) => {
    const at = line.indexOf('=');
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
}

/** The system image package and device profile a new AVD copies from the template AVD. */
async function avdTemplate() {
  const listed = (await execOk(emulatorPath(), ['-list-avds'])).split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith(DEVICE_PREFIX));
  const name = process.env.ANDROID_AVD_TEMPLATE ?? listed[0];
  if (name === undefined) throw new Error('no template AVD; create one or set ANDROID_AVD_TEMPLATE');
  const config = readIni(join(avdHome(), `${name}.avd/config.ini`));
  const sysdir = config['image.sysdir.1'];
  if (sysdir === undefined) throw new Error(`AVD ${name} has no image.sysdir.1`);
  return { image: sysdir.replace(/\/$/, '').split('/').join(';'), device: config['hw.device.name'] };
}

function portFree(port) {
  return new Promise((resolvePort) => {
    const server = createServer();
    server.once('error', () => resolvePort(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolvePort(true)));
  });
}

/**
 * Reserves `count` console ports that are free with their adb ports, lowest first. The emulator takes
 * the even port N and N+1. A reservation is a lock, so two runs that look at once never pick the
 * same port; release it once the emulator shows in `adb devices`.
 */
export async function reserveEmulatorPorts(count, first = FIRST_EMULATOR_PORT) {
  const reservations = [];
  const known = (await execOk(adbPath(), ['devices'])).split('\n').map((line) => /^emulator-(\d+)/.exec(line)?.[1]).filter(Boolean).map(Number);
  for (let port = first - (first % 2); port <= LAST_EMULATOR_PORT && reservations.length < count; port += 2) {
    if (known.includes(port)) continue;
    let lock;
    try {
      lock = acquireLock(`emulator-port-${port}`);
    } catch {
      continue;
    }
    if ((await portFree(port)) && (await portFree(port + 1))) reservations.push({ port, lock });
    else lock.release();
  }
  if (reservations.length < count) {
    for (const { lock } of reservations) lock.release();
    throw new Error(`only ${reservations.length} of ${count} free emulator ports from ${first}`);
  }
  return reservations;
}

/** The AVD name an emulator reports on its console, or null when it does not answer. */
async function avdNameOf(serial) {
  const result = await exec(adbPath(), ['-s', serial, 'emu', 'avd', 'name'], { timeoutMs: 10_000 });
  return result.status === 0 ? (result.stdout.split('\n')[0]?.trim() ?? null) : null;
}

async function waitForBoot(serial, child, name) {
  const deadline = Date.now() + BOOT_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`emulator ${name} exited with code ${child.exitCode} before it booted`);
    const result = await exec(adbPath(), ['-s', serial, 'shell', 'getprop', 'sys.boot_completed'], { timeoutMs: 10_000 });
    // The serial is ours only while the emulator on it reports our AVD.
    if (result.status === 0 && result.stdout.trim() === '1' && (await avdNameOf(serial)) === name) return;
    await sleep(2_000);
  }
  throw new Error(`emulator ${name} (${serial}) did not boot within ${BOOT_TIMEOUT_MS / 1000} s`);
}

export async function provisionAndroid({ name, port, track = () => {} }) {
  const { image, device } = await avdTemplate();
  const args = ['create', 'avd', '--force', '--name', name, '--package', image];
  if (device !== undefined) args.push('--device', device);
  // avdmanager asks whether to create a custom hardware profile; no.
  await execOk(avdmanagerPath(), args, { input: 'no\n' });
  mkdirSync(stateDir(), { recursive: true });
  const logFile = join(stateDir(), `${name}.log`);
  const serial = `emulator-${port}`;
  const child = spawn(
    emulatorPath(),
    ['-avd', name, '-port', String(port), '-no-window', '-no-snapshot', '-no-audio', '-no-boot-anim', '-no-metrics', '-gpu', 'auto'],
    { detached: true, stdio: ['ignore', openSync(logFile, 'w'), openSync(logFile, 'a')] },
  );
  child.unref();
  const device_ = { platform: 'android', id: serial, name, port, pid: child.pid, logFile };
  writeFileSync(stateFile(name), `${JSON.stringify(device_)}\n`);
  track(device_);
  log(`android ${name}: emulator pid ${child.pid} on ${serial}, booting`);
  try {
    await waitForBoot(serial, child, name);
  } catch (error) {
    await teardown(device_);
    throw error;
  }
  log(`android ${name}: booted`);
  return device_;
}

// ---------------------------------------------------------------------------------------------
// Both

/**
 * Creates `counts.ios` simulators and `counts.android` emulators, all booted, in parallel. `track` hears
 * of each device as soon as it exists, before it has booted. The caller deletes the tracked devices,
 * including after a failure here; a device that fails its own boot is deleted by its own job.
 */
export async function provisionAll(counts, runId, track = () => {}) {
  const reservations = counts.android > 0 ? await reserveEmulatorPorts(counts.android) : [];
  try {
    const jobs = [
      ...Array.from({ length: counts.ios }, (_, index) => provisionIos({ name: deviceName(runId, 'ios', index + 1), track })),
      ...reservations.map(({ port }, index) => provisionAndroid({ name: deviceName(runId, 'android', index + 1), port, track })),
    ];
    const settled = await Promise.allSettled(jobs);
    const failed = settled.find((job) => job.status === 'rejected');
    if (failed !== undefined) throw failed.reason;
    return settled.map((job) => job.value);
  } finally {
    for (const { lock } of reservations) lock.release();
  }
}

function guardName(name) {
  if (!name.startsWith(DEVICE_PREFIX)) throw new Error(`refusing to touch ${name}: only ${DEVICE_PREFIX}* devices are managed here`);
}

/** Shuts a device down and deletes it. Safe to call twice. */
export async function teardown(device) {
  guardName(device.name);
  if (device.platform === 'ios') {
    await exec('xcrun', ['simctl', 'shutdown', device.id]);
    await exec('xcrun', ['simctl', 'delete', device.id]);
    log(`ios ${device.name}: deleted ${device.id}`);
    return;
  }
  // The state file records the emulator this tool started; without it there is no process to stop.
  const state = existsSync(stateFile(device.name)) ? JSON.parse(readFileSync(stateFile(device.name), 'utf8')) : null;
  if (state !== null) {
    if (state.id !== `emulator-${state.port}`) throw new Error(`refusing to kill ${state.id}: not the console port of ${device.name}`);
    // Stop only an emulator that reports this AVD, or a process whose command line is this AVD's;
    // the port and the pid may have been reused since.
    if ((await avdNameOf(state.id)) === device.name) await exec(adbPath(), ['-s', state.id, 'emu', 'kill'], { timeoutMs: 20_000 });
    for (let waited = 0; waited < 30_000 && runsAvd(state.pid, device.name); waited += 500) await sleep(500);
    if (runsAvd(state.pid, device.name)) process.kill(state.pid, 'SIGKILL');
  }
  await exec(avdmanagerPath(), ['delete', 'avd', '--name', device.name]);
  rmSync(stateFile(device.name), { force: true });
  rmSync(join(stateDir(), `${device.name}.log`), { force: true });
  log(`android ${device.name}: deleted`);
}

/** True while `pid` is an emulator started for the AVD `name`. */
function runsAvd(pid, name) {
  const result = spawnSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' });
  return result.status === 0 && result.stdout.includes(`-avd ${name} `);
}

/** Every managed device that still exists. */
export async function listDevices() {
  const sims = (process.platform === 'darwin' ? await simctlDevices() : []).filter((device) => device.name.startsWith(DEVICE_PREFIX)).map((device) => ({ platform: 'ios', id: device.udid, name: device.name, state: device.state }));
  const avds = (await execOk(emulatorPath(), ['-list-avds'])).split('\n').map((line) => line.trim()).filter((line) => line.startsWith(DEVICE_PREFIX));
  return [...sims, ...avds.map((name) => (existsSync(stateFile(name)) ? JSON.parse(readFileSync(stateFile(name), 'utf8')) : { platform: 'android', name }))];
}

async function main() {
  const [command, platform, ...rest] = process.argv.slice(2);
  const option = (flag) => (rest.includes(flag) ? rest[rest.indexOf(flag) + 1] : undefined);
  if (command === 'list') {
    for (const device of await listDevices()) process.stdout.write(`${JSON.stringify(device)}\n`);
    return;
  }
  if (!['ios', 'android'].includes(platform) || !['create', 'delete'].includes(command)) {
    throw new Error('usage: devices.mjs create <ios|android> [--name N] [--port P] | delete <ios|android> <name> | list');
  }
  if (command === 'create') {
    const name = option('--name') ?? deviceName(randomBytes(3).toString('hex'), platform, 1);
    guardName(name);
    if (platform === 'ios') {
      process.stdout.write(`${JSON.stringify(await provisionIos({ name }))}\n`);
      return;
    }
    const reservation = option('--port') === undefined ? (await reserveEmulatorPorts(1))[0] : { port: Number(option('--port')), lock: { release() {} } };
    let device;
    try {
      device = await provisionAndroid({ name, port: reservation.port });
    } finally {
      reservation.lock.release();
    }
    process.stdout.write(`${JSON.stringify(device)}\n`);
    return;
  }
  const name = rest[0];
  if (name === undefined) throw new Error('delete needs a device name');
  const found = (await listDevices()).find((device) => device.platform === platform && device.name === name);
  if (found === undefined) throw new Error(`no ${platform} device named ${name}`);
  await teardown(found);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[devices] FAIL: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
