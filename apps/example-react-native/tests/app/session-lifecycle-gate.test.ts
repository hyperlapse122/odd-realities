import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

it('opens the next session once a hung dispose passes the wait limit', async () => {
  vi.useFakeTimers();
  const { openAfterPreviousDisposal, DISPOSE_WAIT_LIMIT_MS } = await import('../../src/app-session-lifecycle');
  const hung = { dispose: () => new Promise<void>(() => {}) };
  const opened: string[] = [];

  const closeFirst = openAfterPreviousDisposal(() => hung, () => {});
  await vi.advanceTimersByTimeAsync(0);
  closeFirst();
  openAfterPreviousDisposal(
    () => ({ dispose: async () => {} }),
    (session) => {
      if (session !== null) opened.push('next');
    },
  );

  await vi.advanceTimersByTimeAsync(DISPOSE_WAIT_LIMIT_MS - 1);
  expect(opened).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(opened).toEqual(['next']);
});

it('opens the next session right after a rejected dispose', async () => {
  const { openAfterPreviousDisposal } = await import('../../src/app-session-lifecycle');
  const opened: string[] = [];
  const closeFirst = openAfterPreviousDisposal(() => ({ dispose: () => Promise.reject(new Error('boom')) }), () => {});
  await Promise.resolve();
  closeFirst();
  openAfterPreviousDisposal(
    () => ({ dispose: async () => {} }),
    (session) => {
      if (session !== null) opened.push('next');
    },
  );
  await vi.waitFor(() => expect(opened).toEqual(['next']), { timeout: 60_000 });
});
