import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { aggregate, createReport, firmwareOf, judge, processExitCode, reproCommand } from '../../scripts/matrix-report.mjs';

// The harness's half of the contract is `even-emulator-core/src/harness/report/contract.rs`.
const contract = JSON.parse(readFileSync(new URL('../../../emulator/tests/fixtures/report-contract.json', import.meta.url), 'utf8'));
const example = contract.report;

describe('the report shared with the emulator test harness', () => {
  let dir;
  let path;
  const written = () => JSON.parse(readFileSync(path, 'utf8'));
  const create = () => createReport(path, {
    scenario: example.scenario, steps: example.steps, repro: example.repro, matrix: { platform: 'node' },
  });
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'matrix-report-'));
    path = join(dir, 'report.json');
    vi.useFakeTimers({ toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('matches the example, apart from what it keeps under matrix', () => {
    const report = create();
    report.describe({ firmware: example.firmware });
    for (const step of example.steps) {
      if (step.outcome !== 'not_run') report.record(step.id, step.outcome, step.detail, { evidence: [] });
    }
    const unfinished = written();
    expect(unfinished).toMatchObject({ verdict: 'unfinished', exit_code: null, reason: null, steps: example.steps });
    report.finish(null);
    const { matrix, ...shared } = written();
    expect(shared).toStrictEqual(example);
    expect(matrix.platform).toBe('node');
  });

  it('lists every step as not_run before it starts and takes nothing after it finished', () => {
    const report = create();
    expect(written().steps.map((step) => step.outcome)).toEqual(example.steps.map(() => 'not_run'));
    report.finish({ interrupted: 2 });
    report.record('first', 'passed', null, {});
    expect(written()).toMatchObject({ verdict: 'interrupted', exit_code: 130, matrix: { entries: {} } });
    expect(written().steps[0].outcome).toBe('not_run');
  });

  it.each(contract.verdicts)('judges $outcomes stopped by $stop', ({ outcomes, stop, ...expected }) => {
    const steps = outcomes.map((outcome, index) => ({
      id: String(index), outcome, detail: outcome === 'failed' || outcome === 'unconfirmed' ? 'why' : null,
    }));
    expect(judge(steps, stop)).toStrictEqual(expected);
  });

  it.each(contract.aggregate)('ranks the exit codes $codes', ({ codes, exit_code }) => {
    expect(aggregate(codes)).toBe(exit_code);
  });
});

describe('the exit code of the process', () => {
  it.each([
    { why: 'a signal after a failed run was decided', codes: [1], planned: 1, signal: 15, exit: 1 },
    { why: 'a signal after a passed run was decided', codes: [0], planned: 1, signal: 2, exit: 0 },
    { why: 'a signal before there was a report', codes: [], planned: 1, signal: 15, exit: 143 },
    { why: 'a signal with soak runs missing', codes: [0], planned: 3, signal: 2, exit: 130 },
    { why: 'no signal', codes: [0, 1], planned: 2, signal: null, exit: 1 },
  ])('after $why is $exit', ({ codes, planned, signal, exit }) => {
    expect(processExitCode(codes, planned, signal)).toBe(exit);
  });
});

describe('the files a report names', () => {
  const inspect = (file) => ({ sha256: `sha of ${file}`, ...(file === 'bundle' ? { bundle: { version: '1.0' } } : {}) });

  it('takes the bundle version and says unknown where the file does not tell it', () => {
    expect(firmwareOf({ g2_bundle: 'bundle', g2_main: null, r1_app: 'app' }, inspect)).toEqual({
      g2: { version: '1.0', sha256: 'sha of bundle', file: 'bundle' },
      r1: { version: 'unknown', sha256: 'sha of app', file: 'app' },
    });
  });

  it('names a separate G2 main image, which runs instead of the bundle, and nothing for a missing one', () => {
    expect(firmwareOf({ g2_bundle: 'bundle', g2_main: 'main', r1_app: null }, inspect)).toEqual({
      g2: { version: 'unknown', sha256: 'sha of main', file: 'main' },
      r1: null,
    });
  });

  it('quotes a repro command for a shell', () => {
    expect(reproCommand({ EVEN_R1_APP: '/a b/app.bin', RENODE: undefined }, ['node', '--only', "^it's$"]))
      .toBe(`EVEN_R1_APP='/a b/app.bin' node apps/example-react-native/scripts/action-matrix.mjs node --only '^it'\\''s$'`);
  });
});
