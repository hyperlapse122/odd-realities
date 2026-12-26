import type {
  AppError,
  DeviceRole,
  FirmwareLinkProfile,
  GattNotification,
  Outcome,
  ScannedDevice,
  TransportCapabilities,
} from '@hyperlapse122/odd-realities-react-native/transport';

/**
 * Narrow structural subset of GattConnection needed by the firmware transfer
 * state machines. A real GattConnection satisfies it; fake harness connections
 * can implement it without the session coordinator.
 */
export interface FirmwareConnection {
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly mtu: number;
  readonly connected: boolean;
  readonly capabilities?: TransportCapabilities;
  write(characteristic: string, data: Uint8Array, withResponse?: boolean): Promise<Outcome<void>>;
  writeOtaBlock?(characteristic: string, frames: readonly Uint8Array[]): Promise<Outcome<void>>;
  subscribe(characteristic: string): Promise<Outcome<void>>;
  requestMtu(bytes: number): Promise<Outcome<number>>;
  onNotification(listener: (notification: GattNotification) => void): () => void;
  onDisconnected?(listener: () => void): () => void;
  disconnect(): Promise<void>;
}

export interface FirmwareTransportPort {
  connectFirmware(
    device: ScannedDevice,
    profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<FirmwareConnection>>;
}

export function outcomeError(error: AppError): { readonly code: string; readonly message: string } {
  return { code: error.code, message: error.message };
}
