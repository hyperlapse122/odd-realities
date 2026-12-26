import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  parseEmulatorExtra,
  type EmulatorConfig,
} from '../../src/session/emulator-config';
import { selectConnection } from '../../src/connection/target';
import { createCompanionSession, type CompanionRuntimeDeps } from '../../src/session/runtime-core';
import { ANDROID_CAPABILITIES, FakeTransport } from './fake-transport';

interface ConfigModule {
  readonly buildConfig: (
    env: Record<string, string | undefined>,
    base?: Record<string, unknown>,
  ) => Record<string, unknown>;
}

/** The startup path for a build without a persisted pick: build extra, then selection, then session. */
function sessionFromExtra(extra: unknown, deps: CompanionRuntimeDeps) {
  return createCompanionSession(selectConnection(parseEmulatorExtra(extra), null).target, deps);
}

function loadConfigModule(): ConfigModule {
  const require = createRequire(import.meta.url);
  const candidate: unknown = require('../../app.config.cjs');
  if (
    typeof candidate !== 'function'
    || !('buildConfig' in candidate)
    || typeof candidate.buildConfig !== 'function'
  ) {
    throw new Error('app.config.cjs does not export buildConfig');
  }
  const buildConfig: unknown = candidate.buildConfig;
  if (typeof buildConfig !== 'function') throw new Error('buildConfig is not a function');
  return {
    buildConfig: (env, base) => {
      const result: unknown = Reflect.apply(buildConfig, undefined, [
        env,
        base ?? { name: 'Test', slug: 'test' },
      ]);
      if (typeof result !== 'object' || result === null || Array.isArray(result)) {
        throw new Error('buildConfig returned a non-object');
      }
      return { ...result };
    },
  };
}

const VALID_ENV = {
  EVEN_EMULATOR_WS_URL: 'ws://127.0.0.1:12345/',
  EVEN_EMULATOR_TOKEN: 'token-123',
};

describe('emulator config boundary', () => {
  it('defaults to hardware only when no emulator extra exists', () => {
    expect(parseEmulatorExtra(undefined)).toEqual({ kind: 'hardware' });
    expect(parseEmulatorExtra(null)).toEqual({ kind: 'hardware' });
    expect(parseEmulatorExtra({})).toEqual({ kind: 'hardware' });
  });

  it('accepts a URL and token as a complete emulator config', () => {
    expect(parseEmulatorExtra({
      evenEmulator: { url: 'ws://127.0.0.1:12345/', token: 'token-123' },
    })).toEqual({
      kind: 'emulator',
      config: { url: 'ws://127.0.0.1:12345/', token: 'token-123' },
    });
  });

  const invalidCases: ReadonlyArray<readonly [string, unknown]> = [
    ['missing token', { url: 'ws://127.0.0.1:1/', token: null }],
    ['missing url', { url: null, token: 'tok' }],
    ['bad scheme', { url: 'http://127.0.0.1:1/', token: 'tok' }],
    ['bad url', { url: 'not a url', token: 'tok' }],
    ['whitespace token', { url: 'ws://127.0.0.1:1/', token: 'tok en' }],
    ['not an object', 'oops'],
  ];

  it.each(invalidCases)('reports a visible error for partial or invalid config: %s', (_name, evenEmulator) => {
    const result = parseEmulatorExtra({ evenEmulator });
    expect(result.kind).toBe('error');
  });

  it('maps complete env vars into Expo Constants extra and keeps partial env explicit', () => {
    const { buildConfig } = loadConfigModule();
    const base = { name: 'Odd Realities', slug: 'odd-realities-example', extra: { keep: true } };
    const complete = buildConfig(VALID_ENV, base);
    expect(complete.extra).toEqual({
      keep: true,
      evenEmulator: {
        url: 'ws://127.0.0.1:12345/',
        token: 'token-123',
      },
    });

    const none = buildConfig({}, base);
    expect(none.extra).toEqual({ keep: true });
    const noExtra = buildConfig({ EVEN_FOO: 'bar' }, { name: 'X' });
    expect('extra' in noExtra).toBe(false);

    const partial = buildConfig({ EVEN_EMULATOR_WS_URL: 'ws://127.0.0.1:12345/' }, { name: 'X' });
    expect(partial.extra).toEqual({
      evenEmulator: {
        url: 'ws://127.0.0.1:12345/',
        token: null,
      },
    });
    const parsedPartial = parseEmulatorExtra(partial.extra);
    expect(parsedPartial.kind).toBe('error');
  });

  it('keeps app.json free of production emulator defaults', () => {
    const appJsonPath = resolve(__dirname, '../../app.json');
    const text = readFileSync(appJsonPath, 'utf8');
    expect(text).not.toContain('evenEmulator');
    expect(text).not.toContain('EVEN_EMULATOR');
  });

  it('never calls the hardware factory for an invalid or partial emulator extra', () => {
    const hardware = vi.fn(() => new FakeTransport());
    const emulator = vi.fn((_config: EmulatorConfig) => ({
      transport: new FakeTransport(),
      secrets: [],
    }));

    const partial = sessionFromExtra(
      { evenEmulator: { url: 'ws://127.0.0.1:1/', token: null } },
      { createHardwareTransport: hardware, createEmulatorTransport: emulator },
    );
    expect(hardware).not.toHaveBeenCalled();
    expect(emulator).not.toHaveBeenCalled();
    expect(partial.getSnapshot().configError).toContain('EVEN_EMULATOR_TOKEN');
    expect(partial.getSnapshot().backend).toBeNull();
  });

  it('creates hardware by default and emulator when explicitly configured', () => {
    const hardwareTransport = new FakeTransport({ capabilities: ANDROID_CAPABILITIES });
    const hardware = vi.fn(() => hardwareTransport);
    const emulator = vi.fn((_config: EmulatorConfig) => ({
      transport: new FakeTransport(),
      secrets: ['token-123'],
    }));

    const hardwareSession = createCompanionSession({ kind: 'hardware' }, {
      createHardwareTransport: hardware,
      createEmulatorTransport: emulator,
    });
    expect(hardware).toHaveBeenCalledTimes(1);
    expect(emulator).not.toHaveBeenCalled();
    expect(hardwareSession.getSnapshot().backend).toBe('hardware');
    void hardwareSession.dispose();

    const emulatorSession = sessionFromExtra(
      {
        evenEmulator: {
          url: 'ws://127.0.0.1:12345/',
          token: 'token-123',
        },
      },
      { createHardwareTransport: hardware, createEmulatorTransport: emulator },
    );
    expect(hardware).toHaveBeenCalledTimes(1);
    expect(emulator).toHaveBeenCalledTimes(1);
    expect(emulator).toHaveBeenCalledWith(expect.objectContaining({
      url: 'ws://127.0.0.1:12345/',
      token: 'token-123',
      source: 'build',
    }));
    expect(emulatorSession.getSnapshot().backend).toBe('renode');
    expect(emulatorSession.getSnapshot().executesFirmware).toBe(true);
    void emulatorSession.dispose();
  });

  it('turns factory construction failures into visible config errors without substitution', () => {
    const hardwareSession = createCompanionSession({ kind: 'hardware' }, {
      createHardwareTransport: () => {
        throw new Error('native BLE module unavailable');
      },
      createEmulatorTransport: () => {
        throw new Error('must not be called');
      },
    });
    expect(hardwareSession.getSnapshot().configError).toContain('native BLE module unavailable');
    const emulatorSession = sessionFromExtra(
      { evenEmulator: validExtra() },
      {
        createHardwareTransport: () => {
          throw new Error('must not be called');
        },
        createEmulatorTransport: () => {
          throw new Error('bridge unreachable');
        },
      },
    );
    expect(emulatorSession.getSnapshot().configError).toContain('bridge unreachable');
    expect(emulatorSession.getSnapshot().backend).toBeNull();
  });
});

function validExtra(): Record<string, unknown> {
  return {
    url: VALID_ENV.EVEN_EMULATOR_WS_URL,
    token: VALID_ENV.EVEN_EMULATOR_TOKEN,
  };
}
