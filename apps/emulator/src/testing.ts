import { Emulator, openEmulator } from './emulator.ts';
import type { EmulatorOptions } from './types.ts';

/** Lifecycle helper for Vitest/Bun suites that share one emulator per test. */
export interface EmulatorTestFixture {
  readonly emulator: Emulator;
  setup(options?: EmulatorOptions): Emulator;
  open(options?: EmulatorOptions): Emulator;
  teardown(): void;
}

export function createEmulatorTestFixture(defaults: EmulatorOptions = {}): EmulatorTestFixture {
  let current: Emulator | undefined;
  const open = (options: EmulatorOptions = {}): Emulator => {
    current?.close();
    current = openEmulator({ ...defaults, ...options });
    return current;
  };
  return {
    get emulator(): Emulator {
      if (!current) throw new Error('emulator fixture is not open; call setup() in beforeEach');
      return current;
    },
    setup(options: EmulatorOptions = {}): Emulator {
      return open(options);
    },
    open,
    teardown(): void {
      current?.close();
      current = undefined;
    },
  };
}

/** Run a callback with an opened emulator and always close it afterwards. */
export function withEmulator<T>(options: EmulatorOptions, callback: (emulator: Emulator) => T): T {
  const emulator = openEmulator(options);
  try {
    return callback(emulator);
  } finally {
    emulator.close();
  }
}
