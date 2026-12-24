import { describe, expect, it, vi } from 'vitest';

import { DeviceClock } from '@hyperlapse122/odd-realities-react-native/session';

describe('DeviceClock', () => {
  it('runs due timers in order and skips one that an earlier one cleared', () => {
    const clock = new DeviceClock();
    clock.follow(0);
    const ran: string[] = [];
    const later = clock.setTimeout(() => ran.push('later'), 30);
    clock.setTimeout(() => { ran.push('sooner'); clock.clearTimeout(later); }, 10);
    clock.setTimeout(() => ran.push('last'), 40);
    clock.follow(9);
    expect(ran).toEqual([]);
    clock.follow(40);
    expect(ran).toEqual(['sooner', 'last']);
    expect(clock.untilNextMs()).toBeNull();
  });

  it('keeps the time a timer had left when the source changes', () => {
    vi.useFakeTimers();
    try {
      const clock = new DeviceClock();
      const done = vi.fn();
      clock.setTimeout(done, 100);
      vi.advanceTimersByTime(40);
      const before = clock.now();
      clock.follow(7_000);
      expect(clock.now()).toBe(before);
      vi.advanceTimersByTime(10_000);
      clock.follow(7_050);
      expect(clock.untilNextMs()).toBe(10);
      clock.unfollow();
      vi.advanceTimersByTime(9);
      expect(done).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(done).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
