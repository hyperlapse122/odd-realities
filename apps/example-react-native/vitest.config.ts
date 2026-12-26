import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Only a hang takes this long: a test must not fail because the host is busy.
    testTimeout: 90_000,
    hookTimeout: 90_000,
  },
});
