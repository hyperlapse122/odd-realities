/**
 * The result of a matrix run: `report.json` in the format of the emulator test harness
 * (`even-emulator-core/src/harness/report.rs`), with what only the matrix knows under `matrix`.
 * The verdict and exit code are computed here and nowhere else.
 * `apps/emulator/tests/fixtures/report-contract.json` holds both implementations to one example.
 */
import { renameSync, writeFileSync } from 'node:fs';
import { constants } from 'node:os';

/**
 * The verdict of `steps`. `stop` says why the run did not end on its own: null,
 * `{ couldNotRun: why }` or `{ interrupted: signalNumber }`.
 */
export function judge(steps, stop) {
  if (stop?.couldNotRun !== undefined) return { verdict: 'could_not_run', exit_code: 2, reason: stop.couldNotRun };
  const signal = stop?.interrupted;
  const open = steps.find((step) => ['failed', 'skipped', 'unconfirmed'].includes(step.outcome));
  let reason = null;
  if (signal !== undefined) reason = `interrupted by ${signal === constants.signals.SIGINT ? 'SIGINT' : 'SIGTERM'}`;
  else if (open !== undefined) reason = open.outcome === 'skipped' ? `step ${open.id} was skipped` : `step ${open.id}: ${open.detail}`;
  if (steps.some((step) => step.outcome === 'failed')) return { verdict: 'failed', exit_code: 1, reason };
  if (signal !== undefined) return { verdict: 'interrupted', exit_code: 128 + signal, reason };
  if (steps.length > 0 && steps.every((step) => step.outcome === 'passed')) return { verdict: 'passed', exit_code: 0, reason };
  return { verdict: 'incomplete', exit_code: 3, reason };
}

/**
 * The exit code of several runs: an interrupt wins, then a failure, then could not run, then
 * incomplete. The last of equals counts.
 */
export function aggregate(codes) {
  const rank = (code) => (code === 0 ? 0 : code === 3 ? 1 : code === 2 ? 2 : code >= 128 ? 4 : 3);
  return codes.length === 0 ? 2 : codes.reduce((worst, code) => (rank(code) >= rank(worst) ? code : worst));
}

/**
 * The process's exit code after `planned` runs, from the `codes` of those that ended and the signal
 * received, if any. A single run exits as its report says, even when a signal came after it was
 * decided; with runs still missing, the signal counts.
 */
export function processExitCode(codes, planned, signal) {
  if (signal === null || (planned === 1 && codes.length === 1)) return aggregate(codes);
  return aggregate([...codes, 128 + signal]);
}

/**
 * Writes `path` at once, then after every change, so a run that is killed leaves what it knew.
 * Every step is `not_run` until recorded, and nothing changes once the report is finished.
 */
export function createReport(path, { scenario, steps, repro, matrix }) {
  const started = Date.now();
  const report = {
    schema_version: 1,
    scenario,
    mode: 'unattended',
    verdict: 'unfinished',
    exit_code: null,
    reason: null,
    steps: steps.map(({ id, op }) => ({ id, op, outcome: 'not_run', detail: null })),
    firmware: { g2: null, r1: null },
    repro,
    elapsed_ms: 0,
    matrix: { ...matrix, entries: {} },
  };
  let finished = false;
  const write = () => {
    report.elapsed_ms = Date.now() - started;
    writeFileSync(`${path}.tmp`, `${JSON.stringify(report, null, 2)}\n`);
    renameSync(`${path}.tmp`, path);
  };
  const change = (apply) => {
    if (finished) return;
    apply();
    write();
  };
  write();
  return {
    describe: (facts) => change(() => Object.assign(report, facts)),
    record: (id, outcome, detail, entry) => change(() => {
      Object.assign(report.steps.find((step) => step.id === id), { outcome, detail });
      report.matrix.entries[id] = entry;
    }),
    finish(stop) {
      change(() => Object.assign(report, judge(report.steps, stop)));
      finished = true;
      return report;
    },
  };
}

/**
 * The `firmware` field for the files `paths` names (`g2_bundle`, `g2_main`, `r1_app`), as
 * `even-emu firmware inspect` reads them. A separate G2 main image runs instead of the bundle.
 */
export function firmwareOf(paths, inspect) {
  const image = (file, version) => {
    if (!file) return null;
    const read = inspect(file);
    return { version: version(read) ?? 'unknown', sha256: read.sha256, file };
  };
  return {
    g2: paths.g2_main ? image(paths.g2_main, () => null) : image(paths.g2_bundle, (read) => read.bundle?.version),
    r1: image(paths.r1_app, (read) => read.version),
  };
}

function quote(word) {
  return /^[A-Za-z0-9_./\-=:+]+$/.test(word) ? word : `'${word.replaceAll("'", "'\\''")}'`;
}

/** A command that runs the same matrix on the same firmware again, pasted at the repository root. */
export function reproCommand(env, args) {
  const settings = Object.entries(env).filter(([, value]) => value).map(([name, value]) => `${name}=${quote(value)}`);
  return [...settings, 'node', 'apps/example-react-native/scripts/action-matrix.mjs', ...args.map(quote)].join(' ');
}
