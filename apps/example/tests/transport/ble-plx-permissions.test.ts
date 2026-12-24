import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  ANDROID_BLE_PERMISSION_BELOW_31,
  ANDROID_BLE_PERMISSIONS_31,
  androidBlePermissions,
  requestAndroidBlePermissions,
  waitForIosBlePermission,
} from '@hyperlapse122/odd-realities-react-native/transport';
import { FakeBleManager, flushAsync } from './fakes';

afterEach(() => {
  vi.useRealTimers();
});

describe('Android runtime permissions', () => {
  it('requests BLUETOOTH_SCAN and BLUETOOTH_CONNECT on Android 31+', async () => {
    expect(androidBlePermissions(31)).toEqual(ANDROID_BLE_PERMISSIONS_31);
    expect(androidBlePermissions(34)).toEqual([
      'android.permission.BLUETOOTH_SCAN',
      'android.permission.BLUETOOTH_CONNECT',
    ]);
    const requested: string[][] = [];
    const result = await requestAndroidBlePermissions(34, {
      async requestMultiple(permissions) {
        requested.push([...permissions]);
        return {
          'android.permission.BLUETOOTH_SCAN': 'granted',
          'android.permission.BLUETOOTH_CONNECT': 'granted',
        };
      },
    });
    expect(result).toEqual({ ok: true, value: undefined });
    expect(requested).toEqual([
      ['android.permission.BLUETOOTH_SCAN', 'android.permission.BLUETOOTH_CONNECT'],
    ]);
  });

  it('returns explicit permission_denied when either Android permission is denied', async () => {
    const result = await requestAndroidBlePermissions(33, {
      async requestMultiple() {
        return {
          'android.permission.BLUETOOTH_SCAN': 'granted',
          'android.permission.BLUETOOTH_CONNECT': 'denied',
        };
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('permission_denied');
      expect(result.error.retryable).toBe(true);
      expect(result.error.message).toContain('BLUETOOTH_CONNECT');
    }
  });

  it('maps permission bridge failures to permission_denied', async () => {
    const result = await requestAndroidBlePermissions(34, {
      async requestMultiple() {
        throw new Error('activity missing');
      },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('permission_denied');
      expect(result.error.cause).toBe('activity missing');
    }
  });

  it('requests fine location before Android 12', async () => {
    expect(androidBlePermissions(30)).toEqual([ANDROID_BLE_PERMISSION_BELOW_31]);
    const requested: string[][] = [];
    const result = await requestAndroidBlePermissions(30, {
      async requestMultiple(permissions) {
        requested.push([...permissions]);
        return { 'android.permission.ACCESS_FINE_LOCATION': 'granted' };
      },
    });
    expect(result).toEqual({ ok: true, value: undefined });
    expect(requested).toEqual([['android.permission.ACCESS_FINE_LOCATION']]);
  });
});

describe('iOS runtime permission waiting', () => {
  it('waits through Unknown until PoweredOn', async () => {
    const manager = new FakeBleManager();
    manager.stateValue = 'Unknown';
    const controller = new AbortController();
    const pending = waitForIosBlePermission(manager, controller.signal, 1000);
    await flushAsync();
    expect(manager.stateListeners).toHaveLength(1);
    manager.emitState('Resetting');
    await flushAsync();
    manager.emitState('PoweredOn');
    const result = await pending;
    expect(result).toEqual({ ok: true, value: undefined });
    expect(manager.stateListeners[0]?.subscription.removed).toBe(1);
  });

  it('returns permission_denied when iOS authorization is Unauthorized', async () => {
    const manager = new FakeBleManager();
    manager.stateValue = 'Unauthorized';
    const result = await waitForIosBlePermission(
      manager,
      new AbortController().signal,
      1000,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('permission_denied');
      expect(result.error.retryable).toBe(true);
    }
    expect(manager.stateListeners[0]?.subscription.removed).toBe(1);
  });

  it('returns bluetooth_unavailable for Unsupported', async () => {
    const manager = new FakeBleManager();
    manager.stateValue = 'Unsupported';
    const result = await waitForIosBlePermission(
      manager,
      new AbortController().signal,
      1000,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('bluetooth_unavailable');
  });

  it('times out when iOS never settles and removes the state subscription', async () => {
    vi.useFakeTimers();
    const manager = new FakeBleManager();
    manager.stateValue = 'Unknown';
    const pending = waitForIosBlePermission(
      manager,
      new AbortController().signal,
      100,
    );
    await vi.advanceTimersByTimeAsync(100);
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('permission_timeout');
      expect(result.error.retryable).toBe(true);
    }
    expect(manager.stateListeners[0]?.subscription.removed).toBe(1);
  });

  it('returns aborted and cleans up when the signal aborts', async () => {
    const manager = new FakeBleManager();
    manager.stateValue = 'Unknown';
    const controller = new AbortController();
    const pending = waitForIosBlePermission(manager, controller.signal, 1000);
    await flushAsync();
    controller.abort();
    const result = await pending;
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('aborted');
      expect(result.error.retryable).toBe(true);
    }
    expect(manager.stateListeners[0]?.subscription.removed).toBe(1);
  });

  it('returns aborted immediately for an already aborted signal', async () => {
    const manager = new FakeBleManager();
    const controller = new AbortController();
    controller.abort();
    const result = await waitForIosBlePermission(manager, controller.signal, 1000);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('aborted');
    expect(manager.stateListeners).toHaveLength(0);
  });
});
