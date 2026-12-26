import { EmulatorGattRequestFailure } from '../transport/emulator-gatt-errors';
import { EmulatorGattSocketClient } from '../transport/emulator-gatt-socket';
import {
  bridgeRejection,
  resolveEmulatorGattConfig,
  type EmulatorGattWebSocketFactory,
} from '../transport/emulator-gatt-types';

export type BridgeProbe =
  | { readonly ok: true }
  | { readonly ok: false; readonly message: string };

function failureMessage(error: unknown): string {
  if (error instanceof EmulatorGattRequestFailure && error.code === 'auth_failed') {
    return 'The bridge rejected the pairing code.';
  }
  // The bridge answers 429 for 60 s after 5 failed codes from one address.
  if (error instanceof EmulatorGattRequestFailure && /\b429\b/.test(error.message)) {
    return 'Too many wrong pairing codes. Wait a minute, then try again.';
  }
  return `Could not reach the bridge: ${error instanceof Error ? error.message : String(error)}`;
}

export interface ProbeOptions {
  /** Aborting closes the socket, and the probe settles as failed. */
  readonly signal?: AbortSignal;
  readonly webSocketFactory?: EmulatorGattWebSocketFactory;
}

/**
 * Opens the bridge once with the token and reads the emulator metadata from its scan advertisements,
 * so a wrong pairing code, address or backend fails here instead of inside a fresh session.
 */
export async function probeEmulatorBridge(
  url: string,
  token: string,
  { signal, webSocketFactory }: ProbeOptions = {},
): Promise<BridgeProbe> {
  const config = resolveEmulatorGattConfig({});
  const socket = new EmulatorGattSocketClient({
    url,
    token,
    config,
    ...(webSocketFactory !== undefined ? { webSocketFactory } : {}),
    callbacks: {
      onAdvertisement: () => {},
      onNotification: () => {},
      onDisconnected: () => {},
      onDiagnostic: () => {},
      onSocketDown: () => {},
    },
  });
  try {
    await socket.ensureOpen(signal);
    const response = await socket.request(
      { type: 'scan_start', requestId: socket.nextRequestId() },
      { timeoutMs: config.requestTimeoutMs, ...(signal !== undefined ? { signal } : {}) },
    );
    if (response.command !== 'scan_start') return { ok: false, message: 'The bridge sent an unexpected reply.' };
    await socket
      .request({ type: 'scan_stop', requestId: socket.nextRequestId() }, { timeoutMs: config.requestTimeoutMs })
      .catch(() => undefined);
    const metadata = response.result.advertisements[0]?.emulator;
    if (metadata === undefined) return { ok: false, message: 'The bridge advertised no devices.' };
    const rejection = bridgeRejection(metadata);
    return rejection === null ? { ok: true } : { ok: false, message: rejection };
  } catch (error) {
    return { ok: false, message: failureMessage(error) };
  } finally {
    await socket.close();
  }
}
