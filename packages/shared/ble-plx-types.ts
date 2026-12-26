import type { Outcome } from './types.js';
import type { EvenBondApi } from './even-bond.js';

export type BlePlxOs = 'android' | 'ios';

export type BleState =
  | 'Unknown'
  | 'Resetting'
  | 'Unsupported'
  | 'Unauthorized'
  | 'PoweredOff'
  | 'PoweredOn';

export interface BleErrorLike {
  readonly message: string;
  readonly errorCode?: number | null;
  readonly reason?: string | null;
}

export interface BleSubscriptionLike {
  remove(): void;
}

export interface BleScanDeviceLike {
  readonly id: string;
  readonly name?: string | null;
  readonly localName?: string | null;
  readonly rssi?: number | null;
  readonly mtu?: number | null;
}

export interface BleServiceLike {
  readonly uuid: string;
}

export interface BleCharacteristicLike {
  readonly uuid: string;
  readonly serviceUUID?: string;
  readonly value?: string | null;
  readonly isWritableWithResponse?: boolean;
  readonly isWritableWithoutResponse?: boolean;
  readonly isNotifiable?: boolean;
}

export interface BleScanOptions {
  readonly allowDuplicates?: boolean;
  readonly scanMode?: 'lowPower' | 'balanced' | 'lowLatency';
  readonly legacyScan?: boolean;
}

export interface BleConnectionOptions {
  readonly autoConnect?: boolean;
  readonly timeout?: number;
}

export type BleScanListener = (
  error: BleErrorLike | null,
  device: BleScanDeviceLike | null,
) => void;

export type BleMonitorListener = (
  error: BleErrorLike | null,
  characteristic: BleCharacteristicLike | null,
) => void;

export type BleDisconnectListener = (
  error: BleErrorLike | null,
  device: BleScanDeviceLike | null,
) => void;

export interface BleManagerLike {
  state(): Promise<BleState | string>;
  onStateChange(
    listener: (state: BleState | string) => void,
    emitCurrentState?: boolean,
  ): BleSubscriptionLike;
  startDeviceScan(
    serviceUUIDs: readonly string[] | null,
    options: BleScanOptions | null,
    listener: BleScanListener,
  ): Promise<void>;
  stopDeviceScan(): Promise<void>;
  connectToDevice(deviceId: string, options?: BleConnectionOptions): Promise<BleScanDeviceLike>;
  cancelDeviceConnection(deviceId: string): Promise<unknown>;
  discoverAllServicesAndCharacteristicsForDevice(deviceId: string): Promise<BleScanDeviceLike>;
  servicesForDevice(deviceId: string): Promise<readonly BleServiceLike[]>;
  characteristicsForDevice(
    deviceId: string,
    serviceUUID: string,
  ): Promise<readonly BleCharacteristicLike[]>;
  onDeviceDisconnected(
    deviceId: string,
    listener: BleDisconnectListener,
  ): BleSubscriptionLike;
  writeCharacteristicWithResponseForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    base64Value: string,
    transactionId?: string,
  ): Promise<unknown>;
  writeCharacteristicWithoutResponseForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    base64Value: string,
    transactionId?: string,
  ): Promise<unknown>;
  monitorCharacteristicForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    listener: BleMonitorListener,
    transactionId?: string,
  ): BleSubscriptionLike;
  readCharacteristicForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    transactionId?: string,
  ): Promise<BleCharacteristicLike>;
  requestMTUForDevice(
    deviceId: string,
    mtu: number,
    transactionId?: string,
  ): Promise<BleScanDeviceLike>;
  cancelTransaction?(transactionId: string): Promise<void>;
  destroy(): Promise<void>;
}

export interface PermissionRequestContext {
  readonly signal: AbortSignal;
  readonly timeoutMs: number;
}

export interface BlePlxPlatform {
  readonly os: BlePlxOs;
  readonly androidApiLevel: number | null;
  readonly bond: EvenBondApi;
  requestPermissions(
    manager: BleManagerLike,
    context: PermissionRequestContext,
  ): Promise<Outcome<void>>;
}

export interface BlePlxTransportConfig {
  readonly permissionTimeoutMs: number;
  readonly stateTimeoutMs: number;
  readonly connectTimeoutMs: number;
  readonly discoverTimeoutMs: number;
  readonly mtuRequestBytes: number;
  readonly mtuTimeoutMs: number;
  readonly writeTimeoutMs: number;
  readonly readTimeoutMs: number;
  readonly writeQueueLimit: number;
  readonly disconnectTimeoutMs: number;
  readonly bondTimeoutMs: number;
}

export const DEFAULT_BLE_PLX_CONFIG: BlePlxTransportConfig = Object.freeze({
  permissionTimeoutMs: 30_000,
  stateTimeoutMs: 2_000,
  connectTimeoutMs: 12_000,
  discoverTimeoutMs: 12_000,
  mtuRequestBytes: 247,
  mtuTimeoutMs: 1_500,
  writeTimeoutMs: 800,
  readTimeoutMs: 2_000,
  writeQueueLimit: 32,
  disconnectTimeoutMs: 2_000,
  bondTimeoutMs: 25_000,
});
