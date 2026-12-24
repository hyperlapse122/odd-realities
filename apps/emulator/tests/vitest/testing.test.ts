import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEmulatorTestFixture, withEmulator } from '../../src/testing.ts';
import { R1_ONLY } from './renode.ts';

const fixture = createEmulatorTestFixture({ ...R1_ONLY, seed: 11 });

beforeEach(() => {
  fixture.setup();
});

afterEach(() => {
  fixture.teardown();
});

describe('emulator test fixture (Vitest)', () => {
  it('provides one live emulator per test and closes it after teardown', () => {
    expect(fixture.emulator.status().backend).toBe('renode');
    const booted = Number(fixture.emulator.status().time_ms);
    fixture.emulator.advance(100);
    expect(Number(fixture.emulator.status().time_ms) - booted).toBe(100);
  });

  it('supports scoped callbacks', () => {
    const time = withEmulator(R1_ONLY, (emulator) => {
      const booted = Number(emulator.status().time_ms);
      emulator.advance(250);
      return Number(emulator.status().time_ms) - booted;
    });
    expect(time).toBe(250);
  });
});
