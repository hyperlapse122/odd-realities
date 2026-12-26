import { describe, expect, it } from 'vitest';

import { deviceResult, planJobs } from '../../scripts/matrix-parallel.mjs';

describe('parallel plan', () => {
  const android = (n: number) => ({ platform: 'android' as const, id: `emulator-${5554 + 2 * n}`, name: `odd-par-x-android${n}` });
  const ios = { platform: 'ios' as const, id: 'UDID', name: 'odd-par-x-ios1' };

  it('runs the whole matrix once per device and passes the filter on', () => {
    const jobs = planJobs([ios, android(1), android(2)], 'settings');
    expect(jobs.map((job) => job.device.id)).toEqual(['UDID', 'emulator-5556', 'emulator-5558']);
    for (const job of jobs) expect(job.args).toEqual([job.platform, '--reuse-build', '--only', 'settings']);
  });

  it('runs every action on every native device when there is no filter', () => {
    const jobs = planJobs([ios, android(1)], null);
    expect(jobs.map((job) => job.device.id)).toEqual(['UDID', 'emulator-5556']);
    for (const job of jobs) expect(job.args).toEqual([job.platform, '--reuse-build']);
  });
});

describe('parallel results', () => {
  const report = (verdict: string, ...outcomes: string[]) => ({
    verdict, reason: null, steps: outcomes.map((outcome, index) => ({ id: `action-${index}`, outcome })),
  });

  it('keeps the exit code of a finished run and lists what did not pass', () => {
    expect(deviceResult(0, report('passed', 'passed'))).toMatchObject({ exitCode: 0, notPassed: [] });
    expect(deviceResult(143, report('interrupted', 'passed', 'not_run'))).toMatchObject({ exitCode: 143, notPassed: ['action-1'] });
  });

  it('fails a run that died, or that claims success without a passed report', () => {
    expect(deviceResult(null, report('unfinished', 'passed', 'not_run'))).toMatchObject({ exitCode: 1, verdict: null });
    expect(deviceResult(0, null)).toMatchObject({ exitCode: 1, actions: 0 });
    expect(deviceResult(0, report('unfinished', 'passed'))).toMatchObject({ exitCode: 1 });
  });
});
