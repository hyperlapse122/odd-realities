import type { Outcome } from './types.js';
import type { BleManagerLike, BleState, BleSubscriptionLike } from './ble-plx-types.js';
import { failOutcome, messageOf, okOutcome } from './ble-plx-errors.js';

export const ANDROID_BLE_PERMISSIONS_31 = [
  'android.permission.BLUETOOTH_SCAN',
  'android.permission.BLUETOOTH_CONNECT',
] as const;

export const ANDROID_BLE_PERMISSION_BELOW_31 = 'android.permission.ACCESS_FINE_LOCATION';

export function androidBlePermissions(apiLevel: number): readonly string[] {
  return apiLevel >= 31
    ? ANDROID_BLE_PERMISSIONS_31
    : [ANDROID_BLE_PERMISSION_BELOW_31];
}

export interface AndroidPermissionBridge {
  requestMultiple(permissions: readonly string[]): Promise<Readonly<Record<string, string>>>;
}

export async function requestAndroidBlePermissions(
  apiLevel: number,
  bridge: AndroidPermissionBridge,
): Promise<Outcome<void>> {
  const permissions = androidBlePermissions(apiLevel);
  let results: Readonly<Record<string, string>>;
  try {
    results = await bridge.requestMultiple(permissions);
  } catch (error) {
    return failOutcome(
      'permission_denied',
      'Failed to request Bluetooth permissions',
      true,
      messageOf(error),
    );
  }
  const denied = permissions.filter((permission) => results[permission] !== 'granted');
  if (denied.length > 0) {
    return failOutcome(
      'permission_denied',
      `Bluetooth permission not granted: ${denied.join(', ')}`,
      true,
    );
  }
  return okOutcome(undefined);
}

function classifyIosState(raw: BleState | string): 'ready' | 'permission_denied' | 'unsupported' | 'pending' {
  switch (raw) {
    case 'PoweredOn':
    case 'PoweredOff':
      return 'ready';
    case 'Unauthorized':
      return 'permission_denied';
    case 'Unsupported':
      return 'unsupported';
    default:
      return 'pending';
  }
}

/**
 * CoreBluetooth prompts for authorization when the central manager is created.
 * Waiting for the first settled state is the iOS runtime permission request.
 */
export async function waitForIosBlePermission(
  manager: BleManagerLike,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<Outcome<void>> {
  if (signal.aborted) {
    return failOutcome('aborted', 'Bluetooth permission request aborted', true);
  }
  return await new Promise<Outcome<void>>((resolve) => {
    let settled = false;
    let subscription: BleSubscriptionLike | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (outcome: Outcome<void>): void => {
      if (settled) return;
      settled = true;
      if (timer !== null) clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (subscription !== null) {
        try {
          subscription.remove();
        } catch {
          // A failed native unsubscribe must not hide the authorization outcome.
        }
      }
      resolve(outcome);
    };

    const handleState = (raw: BleState | string): void => {
      if (settled) return;
      const classified = classifyIosState(raw);
      if (classified === 'ready') {
        finish(okOutcome(undefined));
      } else if (classified === 'permission_denied') {
        finish(failOutcome('permission_denied', 'Bluetooth permission was denied', true));
      } else if (classified === 'unsupported') {
        finish(
          failOutcome(
            'bluetooth_unavailable',
            'Bluetooth LE is not supported on this device',
            false,
          ),
        );
      }
    };

    const onAbort = (): void => {
      finish(failOutcome('aborted', 'Bluetooth permission request aborted', true));
    };

    timer = setTimeout(() => {
      finish(
        failOutcome(
          'permission_timeout',
          'Timed out waiting for Bluetooth authorization',
          true,
        ),
      );
    }, timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });

    try {
      const created = manager.onStateChange(handleState, true);
      subscription = created;
      if (settled) {
        try {
          created.remove();
        } catch {
          // Ignore cleanup failures after a synchronous state emission.
        }
      }
    } catch (error) {
      finish(
        failOutcome(
          'permission_denied',
          'Failed to observe Bluetooth authorization state',
          true,
          messageOf(error),
        ),
      );
    }
    if (signal.aborted) onAbort();
  });
}
