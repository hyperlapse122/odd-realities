import { describe, expect, it } from 'vitest';

import { DeviceTime } from '../../scripts/action-matrix.mjs';

/** Devices that run at most `stepMs` between two looks at them. */
function devices(stepMs: number) {
  let nowMs = 0;
  return (untilMs: number) => {
    nowMs = Math.min(untilMs, nowMs + stepMs);
    return nowMs;
  };
}

describe('the harness clock', () => {
  it('checks at the same device times however slowly the devices run', async () => {
    const checkedAt = async (stepMs: number) => {
      const time = new DeviceTime(devices(stepMs));
      const seen: number[] = [];
      const found = await time.until(3_000, () => {
        seen.push(time.nowMs);
        return time.nowMs >= 1_500 ? 'found' : null;
      });
      expect(found).toBe('found');
      return seen;
    };
    expect(await checkedAt(7)).toEqual(await checkedAt(100_000));
  });

  it('gives up only once the device time has passed, after one last look', async () => {
    const time = new DeviceTime(devices(100_000));
    const lasts: boolean[] = [];
    expect(await time.until(900, (last) => { lasts.push(last); return null; })).toBeNull();
    expect(time.nowMs).toBe(900);
    expect(lasts.at(-1)).toBe(true);
    expect(lasts.filter(Boolean)).toHaveLength(1);
  });

  it('reports devices that stand still', async () => {
    const time = new DeviceTime(() => 0, 20);
    await expect(time.run(100)).rejects.toThrow('stood still at 0 ms');
  });
});
