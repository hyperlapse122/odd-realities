import type { EmulatorMetadata } from '@hyperlapse122/odd-realities-protocol/transport';

import type { DeviceClock } from '@hyperlapse122/odd-realities-react-native/session';
import type { TransportBackend, TransportCapabilities } from '@hyperlapse122/odd-realities-react-native/transport';

export const EMULATOR_GATT_DEFAULT_CONFIG = Object.freeze({
  requestTimeoutMs: 5_000,
  openTimeoutMs: 5_000,
  disconnectTimeoutMs: 500,
  writeQueueLimit: 32,
  maxDiagnostics: 128,
});

export interface EmulatorGattTransportConfig {
  readonly requestTimeoutMs: number;
  readonly openTimeoutMs: number;
  readonly disconnectTimeoutMs: number;
  readonly writeQueueLimit: number;
  readonly maxDiagnostics: number;
}

export interface EmulatorGattWebSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: never) => void) | null;
  onmessage: ((event: never) => void) | null;
  onerror: ((event: never) => void) | null;
  onclose: ((event: never) => void) | null;
}

export type EmulatorGattWebSocketFactory = (url: string) => EmulatorGattWebSocket;

export type EmulatorGattDiagnosticKind =
  | 'malformed_message'
  | 'unmatched_message'
  | 'server_error'
  | 'socket_error'
  | 'socket_closed';

export interface EmulatorGattDiagnostic {
  readonly kind: EmulatorGattDiagnosticKind;
  readonly message: string;
  readonly requestId?: string | number | null;
}

export interface EmulatorGattTransportOptions {
  readonly url: string;
  readonly token: string;
  readonly config?: Partial<EmulatorGattTransportConfig>;
  readonly webSocketFactory?: EmulatorGattWebSocketFactory;
  readonly onDiagnostic?: (diagnostic: EmulatorGattDiagnostic) => void;
  /** The clock that follows the emulator's time while the bridge is connected. */
  readonly clock?: DeviceClock;
}

function readBoundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < min || resolved > max) {
    throw new RangeError(`${name} must be an integer in ${min}..${max}`);
  }
  return resolved;
}

export function resolveEmulatorGattConfig(
  partial: Partial<EmulatorGattTransportConfig> | undefined,
): EmulatorGattTransportConfig {
  const source = partial ?? {};
  return Object.freeze({
    requestTimeoutMs: readBoundedInteger(
      source.requestTimeoutMs,
      EMULATOR_GATT_DEFAULT_CONFIG.requestTimeoutMs,
      1,
      120_000,
      'requestTimeoutMs',
    ),
    openTimeoutMs: readBoundedInteger(
      source.openTimeoutMs,
      EMULATOR_GATT_DEFAULT_CONFIG.openTimeoutMs,
      1,
      120_000,
      'openTimeoutMs',
    ),
    disconnectTimeoutMs: readBoundedInteger(
      source.disconnectTimeoutMs,
      EMULATOR_GATT_DEFAULT_CONFIG.disconnectTimeoutMs,
      1,
      10_000,
      'disconnectTimeoutMs',
    ),
    writeQueueLimit: readBoundedInteger(
      source.writeQueueLimit,
      EMULATOR_GATT_DEFAULT_CONFIG.writeQueueLimit,
      1,
      1024,
      'writeQueueLimit',
    ),
    maxDiagnostics: readBoundedInteger(
      source.maxDiagnostics,
      EMULATOR_GATT_DEFAULT_CONFIG.maxDiagnostics,
      1,
      4096,
      'maxDiagnostics',
    ),
  });
}

/** What the app can do over any accepted bridge before its connect reply and service discovery. */
export const EMULATOR_CAPABILITIES: TransportCapabilities = Object.freeze({
  backend: 'renode',
  executesFirmware: true,
  bondControl: false,
  modeledRingBinding: true,
  macAddress: true,
  // The connect reply turns the left mic on, and service discovery turns OTA on.
  g2LeftMic: false,
  g2Ota: false,
  r1Dfu: true,
});

/** Why the app refuses this bridge, or null when the bridge runs the original firmware on Renode. */
export function bridgeRejection(metadata: EmulatorMetadata): string | null {
  if (metadata.backend === 'renode' && metadata.executesFirmware === true) return null;
  return `Rejected the bridge: it reports backend "${metadata.backend}" with executesFirmware=${String(metadata.executesFirmware)}. `
    + 'This app needs the original firmware on Renode.';
}
