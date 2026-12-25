import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/vitest/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['tests/vitest-global-setup.mjs'],
    setupFiles: ['tests/vitest/setup.ts'],
    // Every file boots the original firmware, up to four Renode machines' worth at a time.
    maxWorkers: 1,
    // Waits inside the tests count device time. These limits only end a run that hangs: a firmware
    // transfer takes minutes on an idle computer and many times that on a busy one.
    testTimeout: 7_200_000,
    hookTimeout: 1_800_000,
  },
});
