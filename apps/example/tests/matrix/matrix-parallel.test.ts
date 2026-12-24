import { describe, expect, it } from 'vitest';

import { planJobs } from '../../scripts/matrix-parallel.mjs';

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
