export type DeviceRole = 'g2_r' | 'g2_l' | 'r1' | 'unknown';
export type TransportBackend = 'hardware' | 'renode';

export interface ScannedDevice {
  readonly id: string;
  readonly role: Exclude<DeviceRole, 'unknown'> | 'unknown';
  readonly name: string;
  readonly address: string | null;
  readonly rssi: number | null;
}

export interface GattNotification {
  readonly characteristic: string;
  readonly data: Uint8Array;
  readonly sequence?: number;
}

export interface TransportCapabilities {
  readonly backend: TransportBackend;
  readonly executesFirmware: boolean;
  readonly bondControl: boolean;
  readonly modeledRingBinding?: boolean;
  readonly macAddress: boolean;
  readonly g2LeftMic: boolean;
  readonly g2Ota: boolean;
  readonly r1Dfu: boolean;
}

export interface AppError {
  readonly code: string;
  readonly message: string;
  readonly retryable: boolean;
  readonly cause?: string;
}

export type Outcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: AppError };

export interface DiscoveredGattService {
  readonly uuid: string;
  readonly characteristics: readonly string[];
}

export interface GattConnection {
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly mtu: number;
  readonly capabilities: TransportCapabilities;
  readonly connected: boolean;
  /** Already discovered services, if the transport exposes them. */
  readonly discoveredGatt?: readonly DiscoveredGattService[] | null;
  write(characteristic: string, data: Uint8Array, withResponse?: boolean): Promise<Outcome<void>>;
  read(characteristic: string): Promise<Outcome<Uint8Array>>;
  subscribe(characteristic: string): Promise<Outcome<void>>;
  requestMtu(bytes: number): Promise<Outcome<number>>;
  onNotification(listener: (notification: GattNotification) => void): () => void;
  onDisconnected?(listener: (error: AppError) => void): () => void;
  disconnect(): Promise<void>;
}

/**
 * The GATT service set a firmware link must discover, as Kotlin
 * `FirmwareGatt.connectConfigured` names it. A ring in its DFU bootloader has
 * only the bootloader set, so a firmware link never requires the role's
 * application services.
 */
export type FirmwareLinkProfile = 'g2_ota' | 'r1_dfu_buttonless' | 'r1_dfu_bootloader';

export interface GattTransport {
  readonly capabilities: TransportCapabilities;
  /** Requests Bluetooth permission if needed and checks the adapter is on; absent when always ready. */
  checkAccess?(signal: AbortSignal): Promise<Outcome<void>>;
  scan(signal: AbortSignal): AsyncIterable<ScannedDevice>;
  connect(device: ScannedDevice, signal: AbortSignal): Promise<Outcome<GattConnection>>;
  /** Opens a fresh link to the same device, validated against `profile` instead of the role's app services. */
  connectFirmware(
    device: ScannedDevice,
    profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<GattConnection>>;
}
