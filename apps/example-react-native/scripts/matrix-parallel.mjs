#!/usr/bin/env node
/**
 * Runs the native action matrix on fresh devices at the same time and aggregates the results.
 *
 * Usage: node scripts/matrix-parallel.mjs [--ios <n>] [--android <n>] [--only <regex>]
 *        [--keep-devices]
 *
 * It creates `n` simulators and `n` emulators (default one of each), runs the whole matrix once per
 * device at the same time, then deletes the devices. The matrix cannot be split across devices: its
 * entries rely on the links earlier entries connect. Each process has its own device, run id, output
 * directory and bridge port; the first to reach the build takes the build lock and builds the
 * Release app, and the rest reuse it.
 *
 * Output goes under `$MATRIX_OUT` (default `artifacts/matrix-parallel/<run id>`): one directory per
 * device with its `report.json`, a log per device, and `summary.json` for the whole run. The exit
 * code is the worst of the runs', as `matrix-report.mjs` ranks them.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { constants, loadavg } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { signalGroup, spawnGroup } from './child-group.mjs';
import { provisionAll, teardown } from './devices.mjs';
import { aggregate } from './matrix-report.mjs';
import { newRunId, outDirName } from './run-context.mjs';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUN_EXIT_CODES = new Set([0, 1, 2, 3, 128 + constants.signals.SIGINT, 128 + constants.signals.SIGTERM]);

function log(message) {
  process.stdout.write(`[matrix-parallel] ${message}\n`);
}

function parseArgs(argv) {
  const options = { ios: 1, android: 1, only: null, keepDevices: false };
  const value = (index) => {
    if (argv[index + 1] === undefined) throw new Error(`${argv[index]} needs a value`);
    return argv[index + 1];
  };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === '--keep-devices') options.keepDevices = true;
    else if (flag === '--only') options.only = value(index++);
    else if (flag === '--ios' || flag === '--android') {
      options[flag.slice(2)] = Number(value(index++));
      if (!Number.isInteger(options[flag.slice(2)]) || options[flag.slice(2)] < 0) throw new Error(`${flag} needs a count`);
    } else throw new Error(`unknown argument ${flag}`);
  }
  if (options.ios + options.android === 0) throw new Error('nothing to run: --ios and --android are both 0');
  return options;
}

/** One matrix process per device; each runs the whole matrix, which depends on its own entry order. */
export function planJobs(devices, only) {
  return devices.map((device) => ({
    platform: device.platform,
    device,
    args: [device.platform, '--reuse-build', ...(only === null ? [] : ['--only', only])],
  }));
}

function runJob(job, root, runId) {
  const env = {
    ...process.env,
    MATRIX_OUT: root,
    MATRIX_ANDROID_REVERSE: '1',
    // One build serves every run of this checkout, so a fresh output directory does not rebuild.
    MATRIX_BUILD_DIR: process.env.MATRIX_BUILD_DIR ?? join(appRoot, 'artifacts/action-matrix'),
    MATRIX_RUN_ID: `${runId}-${job.device.name.split('-').pop()}`,
    ...(job.platform === 'ios' ? { IOS_SIM_UDID: job.device.id } : { ANDROID_SERIAL: job.device.id }),
  };
  const logPath = join(root, `${job.device.name}.log`);
  const started = Date.now();
  // Its own process group, so a stop reaches the build or install it is blocked on as well.
  const child = spawnGroup('node', [join(appRoot, 'scripts/action-matrix.mjs'), ...job.args], { env, cwd: appRoot });
  let output = '';
  const forward = (chunk) => {
    output += chunk;
    for (const line of String(chunk).split('\n').filter(Boolean)) process.stdout.write(`[${job.device.name}] ${line}\n`);
  };
  child.stdout.on('data', forward);
  child.stderr.on('data', forward);
  const done = new Promise((resolveJob) => child.once('close', (code) => {
    writeFileSync(logPath, output);
    resolveJob({ ...job, code, seconds: Math.round((Date.now() - started) / 1000), outDir: join(root, outDirName(job.platform, job.device.id)), logPath });
  }));
  return { child, done };
}

function readReport(path) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return null;
  }
}

/** One device's line of the summary. A run that crashed, or that left no finished report, failed. */
export function deviceResult(code, report) {
  const finished = report !== null && report.verdict !== 'unfinished';
  const exitCode = RUN_EXIT_CODES.has(code) && (code !== 0 || report?.verdict === 'passed') ? code : 1;
  const counts = {};
  for (const step of report?.steps ?? []) counts[step.outcome] = (counts[step.outcome] ?? 0) + 1;
  return {
    exitCode,
    verdict: finished ? report.verdict : null,
    reason: report?.reason ?? null,
    actions: report?.steps.length ?? 0,
    counts,
    notPassed: (report?.steps ?? []).filter((step) => step.outcome !== 'passed').map((step) => step.id),
  };
}

function summarize(results, root, wallSeconds, loadStart, loadEnd) {
  const devices = results.map((result) => {
    const report = join(result.outDir, 'report.json');
    return {
      platform: result.platform,
      device: result.device.id,
      name: result.device.name,
      seconds: result.seconds,
      ...deviceResult(result.code, readReport(report)),
      report,
    };
  });
  const exitCode = aggregate(devices.map((entry) => entry.exitCode));
  const summary = { exitCode, wallSeconds, loadAverage: { start: loadStart, end: loadEnd }, devices };
  writeFileSync(join(root, 'summary.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const runId = newRunId();
  const root = resolve(process.env.MATRIX_OUT ?? join(appRoot, 'artifacts/matrix-parallel', runId));
  mkdirSync(root, { recursive: true });
  const loadStart = loadavg();
  const started = Date.now();
  log(`run ${runId}: ${options.ios} iOS and ${options.android} Android device(s), output ${root}`);

  // Devices are tracked as they are created, so a signal during provisioning still deletes them.
  const devices = [];
  let running = [];
  let shutdown = null;
  const cleanup = async (signal = 'SIGTERM') => {
    for (const { child } of running) signalGroup(child, signal);
    await Promise.all(running.map((job) => job.done));
    if (!options.keepDevices) await Promise.all(devices.map((device) => teardown(device).catch((error) => log(`could not delete ${device.name}: ${error.message}`))));
  };
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      shutdown ??= cleanup(signal).finally(() => process.exit(128 + constants.signals[signal]));
    });
  }

  let results = [];
  try {
    await provisionAll({ ios: options.ios, android: options.android }, runId, (device) => devices.push(device));
    for (const device of devices) log(`${device.platform} ${device.name}: ${device.id}`);
    running = planJobs(devices, options.only).map((job) => runJob(job, root, runId));
    results = await Promise.all(running.map((job) => job.done));
  } finally {
    // A signal exits once its cleanup is done; this is the normal path.
    if (shutdown === null) await cleanup();
    else await shutdown;
  }

  const wallSeconds = Math.round((Date.now() - started) / 1000);
  const summary = summarize(results, root, wallSeconds, loadStart, loadavg());
  for (const entry of summary.devices) {
    log(`${entry.name} (${entry.platform} ${entry.device}): ${entry.verdict ?? 'no finished report'} ${JSON.stringify(entry.counts)} of ${entry.actions} actions in ${entry.seconds} s, exit ${entry.exitCode}`);
    if (entry.notPassed.length > 0) log(`  not passed: ${entry.notPassed.join(', ')}`);
  }
  log(`wall ${wallSeconds} s, load average ${summary.loadAverage.start.map((value) => value.toFixed(1)).join('/')} -> ${summary.loadAverage.end.map((value) => value.toFixed(1)).join('/')}; summary ${join(root, 'summary.json')}`);
  process.exit(summary.exitCode);
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    process.stderr.write(`[matrix-parallel] FAIL: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(2);
  });
}
