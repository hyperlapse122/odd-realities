import { describe, expect, it } from 'vitest';

import {
  createEvenBond,
  DEFAULT_BOND_TIMEOUT_MS,
  type EvenBondNativeModule,
  BlePlxTransport,
} from '@hyperlapse122/odd-realities-react-native/transport';
import { FakeBleManager, FakeBond, FakePlatform } from './fakes';

const MAC = 'AA:BB:CC:DD:EE:03';
const UUID = '6F1A2B3C-4D5E-4F60-9A8B-0C1D2E3F4A5B';

function fakeNative(overrides: Partial<EvenBondNativeModule> = {}): EvenBondNativeModule {
  return {
    async bondState() {
      return { supported: true, available: true, state: 'none', reason: null };
    },
    async ensureBond() {
      return {
        supported: true,
        available: true,
        state: 'bonded',
        reason: null,
        completed: true,
      };
    },
    async unbond() {
      return {
        supported: true,
        available: true,
        state: 'none',
        reason: null,
        removed: true,
      };
    },
    ...overrides,
  };
}

describe('even-bond portable wrapper', () => {
  it('returns explicit unsupported results on iOS and never calls the native module', async () => {
    const native = fakeNative({
      bondState: async () => {
        throw new Error('must not be called');
      },
      ensureBond: async () => {
        throw new Error('must not be called');
      },
      unbond: async () => {
        throw new Error('must not be called');
      },
    });
    const bond = createEvenBond(native, 'ios');
    expect(bond.isSupported()).toBe(false);
    expect(await bond.bondState(MAC)).toEqual({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'unsupported_platform',
    });
    expect(await bond.bondState(UUID)).toEqual({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'unsupported_platform',
    });
    expect(await bond.ensureBond(UUID)).toEqual({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'unsupported_platform',
      completed: false,
    });
    expect(await bond.unbond(UUID)).toEqual({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'unsupported_platform',
      removed: false,
    });
  });

  it('reports module_unavailable on Android when the native module is missing', async () => {
    const bond = createEvenBond(null, 'android');
    expect(bond.isSupported()).toBe(false);
    expect(await bond.bondState(MAC)).toEqual({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'module_unavailable',
    });
    expect(await bond.ensureBond(MAC)).toMatchObject({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'module_unavailable',
      completed: false,
    });
    expect(await bond.unbond(MAC)).toMatchObject({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'module_unavailable',
      removed: false,
    });
  });

  it('forwards only validated Android MAC addresses with trimmed input', async () => {
    const calls: string[] = [];
    const bond = createEvenBond(
      fakeNative({
        async bondState(address) {
          calls.push(`state:${address}`);
          return { supported: true, available: true, state: 'bonding', reason: null };
        },
        async ensureBond(address, timeoutMs) {
          calls.push(`ensure:${address}:${timeoutMs}`);
          return {
            supported: true,
            available: true,
            state: 'bonded',
            reason: null,
            completed: true,
          };
        },
        async unbond(address) {
          calls.push(`unbond:${address}`);
          return {
            supported: true,
            available: true,
            state: 'none',
            reason: null,
            removed: true,
          };
        },
      }),
      'android',
    );
    expect(bond.isSupported()).toBe(true);
    expect(await bond.bondState(` ${MAC} `)).toMatchObject({ state: 'bonding' });
    expect(await bond.ensureBond(` ${MAC} `)).toMatchObject({
      state: 'bonded',
      completed: true,
    });
    expect(await bond.ensureBond(MAC, 1234)).toMatchObject({ completed: true });
    expect(await bond.unbond(` ${MAC} `)).toMatchObject({ removed: true });
    expect(calls).toEqual([
      `state:${MAC}`,
      `ensure:${MAC}:${DEFAULT_BOND_TIMEOUT_MS}`,
      `ensure:${MAC}:1234`,
      `unbond:${MAC}`,
    ]);
  });

  it('rejects iOS UUIDs and invalid timeouts on Android before calling native', async () => {
    const calls: string[] = [];
    const bond = createEvenBond(
      fakeNative({
        async bondState(address) {
          calls.push(address);
          return { supported: true, available: true, state: 'none', reason: null };
        },
      }),
      'android',
    );
    expect(await bond.bondState(UUID)).toEqual({
      supported: true,
      available: true,
      state: 'unknown',
      reason: 'invalid_address',
    });
    expect(await bond.ensureBond(UUID)).toMatchObject({
      reason: 'invalid_address',
      completed: false,
    });
    expect(await bond.unbond(UUID)).toMatchObject({
      reason: 'invalid_address',
      removed: false,
    });
    expect(await bond.ensureBond(MAC, 0)).toMatchObject({
      reason: 'invalid_timeout',
      completed: false,
    });
    expect(await bond.ensureBond(MAC, Number.NaN)).toMatchObject({
      reason: 'invalid_timeout',
      completed: false,
    });
    expect(calls).toEqual([]);
  });

  it('normalizes native exceptions and malformed responses without throwing', async () => {
    const bond = createEvenBond(
      fakeNative({
        async bondState() {
          throw new Error('security exception');
        },
        async ensureBond() {
          return { wrong: true };
        },
        async unbond() {
          return {
            supported: true,
            available: true,
            state: 'none',
            reason: 'remove_failed',
            removed: false,
          };
        },
      }),
      'android',
    );
    expect(await bond.bondState(MAC)).toMatchObject({
      supported: true,
      available: false,
      state: 'unknown',
      reason: 'native_error',
    });
    expect(await bond.ensureBond(MAC)).toMatchObject({
      supported: false,
      available: false,
      state: 'unsupported',
      reason: 'native_error',
      completed: false,
    });
    expect(await bond.unbond(MAC)).toEqual({
      supported: true,
      available: true,
      state: 'none',
      reason: 'remove_failed',
      removed: false,
    });
  });
});

describe('BlePlxTransport bond API branches', () => {
  it('controls Android OS bond using only the MAC address', async () => {
    const manager = new FakeBleManager();
    const platform = new FakePlatform({ os: 'android' });
    const bond = platform.bond;
    bond.bondStateResult = { supported: true, available: true, state: 'bonded', reason: null };
    const transport = new BlePlxTransport({ manager, platform });
    const device = {
      id: 'AA:BB:CC:DD:EE:03',
      role: 'r1' as const,
      name: 'Even R1_DEMO',
      address: ' AA:BB:CC:DD:EE:03 ',
      rssi: -45,
    };
    const state = await transport.bondState(device);
    expect(state.ok).toBe(true);
    if (state.ok) expect(state.value.state).toBe('bonded');
    const ensure = await transport.ensureBond(device, 1234);
    expect(ensure.ok).toBe(true);
    const unbond = await transport.unbond(device);
    expect(unbond.ok).toBe(true);
    expect(bond.bondStateCalls).toEqual(['AA:BB:CC:DD:EE:03']);
    expect(bond.ensureBondCalls).toEqual([
      { address: 'AA:BB:CC:DD:EE:03', timeoutMs: 1234 },
    ]);
    expect(bond.unbondCalls).toEqual(['AA:BB:CC:DD:EE:03']);
    expect(manager.connectCalls).toEqual([]);
    expect(manager.discoverCalls).toEqual([]);
    expect(manager.cancelCalls).toEqual([]);
    expect(manager.startScanCalls).toEqual([]);
    expect(manager.stateCalls).toBe(0);
    await transport.dispose();
  });

  it('rejects bond operations explicitly on iOS without forwarding the CoreBluetooth UUID', async () => {
    const manager = new FakeBleManager();
    const platform = new FakePlatform({ os: 'ios' });
    const transport = new BlePlxTransport({ manager, platform });
    expect(transport.capabilities).toMatchObject({
      backend: 'hardware',
      executesFirmware: false,
      bondControl: false,
      macAddress: false,
    });
    const device = {
      id: UUID,
      role: 'r1' as const,
      name: 'Even R1_DEMO',
      address: UUID,
      rssi: -45,
    };
    const state = await transport.bondState(device);
    const ensure = await transport.ensureBond(device);
    const unbond = await transport.unbond(device);
    for (const outcome of [state, ensure, unbond]) {
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error.code).toBe('bond_unsupported');
    }
    expect(platform.bond.bondStateCalls).toEqual([]);
    expect(platform.bond.ensureBondCalls).toEqual([]);
    expect(platform.bond.unbondCalls).toEqual([]);
    await transport.dispose();
  });

  it('requires a valid Android MAC address and reports missing or invalid addresses', async () => {
    const manager = new FakeBleManager();
    const platform = new FakePlatform({ os: 'android' });
    const transport = new BlePlxTransport({ manager, platform });
    const base = { id: 'x', role: 'r1' as const, name: 'Even R1_DEMO', rssi: -40 };
    const missing = await transport.bondState({ ...base, address: null });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error.code).toBe('missing_address');
    const uuid = await transport.ensureBond({ ...base, address: UUID });
    expect(uuid.ok).toBe(false);
    if (!uuid.ok) expect(uuid.error.code).toBe('invalid_address');
    expect(platform.bond.bondStateCalls).toEqual([]);
    expect(platform.bond.ensureBondCalls).toEqual([]);
    await transport.dispose();
  });

  it('reports bond_unavailable when the Android native module is missing', async () => {
    const manager = new FakeBleManager();
    const platform = new FakePlatform({ os: 'android' });
    platform.bond.supported = false;
    const transport = new BlePlxTransport({ manager, platform });
    expect(transport.capabilities.bondControl).toBe(false);
    const device = {
      id: MAC,
      role: 'r1' as const,
      name: 'Even R1_DEMO',
      address: MAC,
      rssi: -40,
    };
    const outcome = await transport.bondState(device);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('bond_unavailable');
    expect(platform.bond.bondStateCalls).toEqual([]);
    await transport.dispose();
  });

  it('maps timeout, permission, and failure bond results to transport errors', async () => {
    const manager = new FakeBleManager();
    const platform = new FakePlatform({ os: 'android' });
    const transport = new BlePlxTransport({ manager, platform });
    const device = {
      id: MAC,
      role: 'r1' as const,
      name: 'Even R1_DEMO',
      address: MAC,
      rssi: -40,
    };

    platform.bond.ensureBondResult = {
      supported: true,
      available: true,
      state: 'bonding',
      reason: 'timeout',
      completed: false,
    };
    const timeout = await transport.ensureBond(device);
    expect(timeout.ok).toBe(false);
    if (!timeout.ok) expect(timeout.error.code).toBe('bond_timeout');

    platform.bond.ensureBondResult = {
      supported: true,
      available: false,
      state: 'none',
      reason: 'permission_denied',
      completed: false,
    };
    const denied = await transport.ensureBond(device);
    expect(denied.ok).toBe(false);
    if (!denied.ok) expect(denied.error.code).toBe('permission_denied');

    platform.bond.ensureBondResult = {
      supported: true,
      available: true,
      state: 'none',
      reason: 'request_failed',
      completed: false,
    };
    const failed = await transport.ensureBond(device);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe('bond_failed');

    platform.bond.unbondResult = {
      supported: true,
      available: true,
      state: 'bonded',
      reason: 'remove_failed',
      removed: false,
    };
    const unbondFailed = await transport.unbond(device);
    expect(unbondFailed.ok).toBe(false);
    if (!unbondFailed.ok) expect(unbondFailed.error.code).toBe('bond_failed');

    platform.bond.ensureBondError = new Error('native crash');
    const thrown = await transport.ensureBond(device);
    expect(thrown.ok).toBe(false);
    if (!thrown.ok) {
      expect(thrown.error.code).toBe('bond_failed');
      expect(thrown.error.cause).toBe('native crash');
    }
    await transport.dispose();
  });

  it('treats already bonded ensureBond and removed unbond as success', async () => {
    const manager = new FakeBleManager();
    const platform = new FakePlatform({ os: 'android' });
    const bond = new FakeBond();
    bond.ensureBondResult = {
      supported: true,
      available: true,
      state: 'bonded',
      reason: null,
      completed: true,
    };
    bond.unbondResult = {
      supported: true,
      available: true,
      state: 'none',
      reason: null,
      removed: true,
    };
    platform.bond = bond;
    const transport = new BlePlxTransport({ manager, platform });
    const device = {
      id: MAC,
      role: 'r1' as const,
      name: 'Even R1_DEMO',
      address: MAC,
      rssi: -40,
    };
    const ensured = await transport.ensureBond(device);
    expect(ensured.ok).toBe(true);
    const removed = await transport.unbond(device);
    expect(removed.ok).toBe(true);
    if (removed.ok) expect(removed.value.removed).toBe(true);
    await transport.dispose();
  });

  it('rejects bond methods after dispose', async () => {
    const manager = new FakeBleManager();
    const platform = new FakePlatform({ os: 'android' });
    const transport = new BlePlxTransport({ manager, platform });
    await transport.dispose();
    const device = {
      id: MAC,
      role: 'r1' as const,
      name: 'Even R1_DEMO',
      address: MAC,
      rssi: -40,
    };
    const outcome = await transport.bondState(device);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('transport_disposed');
    expect(platform.bond.bondStateCalls).toEqual([]);
  });
});
