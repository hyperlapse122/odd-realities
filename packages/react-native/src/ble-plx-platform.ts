import type { Permission } from 'react-native';
import { PermissionsAndroid, Platform } from 'react-native';
import { BleManager, ScanMode } from 'react-native-ble-plx';
import type {
  BleError,
  Characteristic,
  ConnectionOptions,
  Device,
  ScanOptions,
} from 'react-native-ble-plx';
import { evenBond } from './even-bond-native.js';
import {
  requestAndroidBlePermissions,
  waitForIosBlePermission,
  type AndroidPermissionBridge,
} from './ble-plx-permissions.js';
import type {
  BleCharacteristicLike,
  BleConnectionOptions,
  BleErrorLike,
  BleManagerLike,
  BlePlxOs,
  BlePlxPlatform,
  BlePlxTransportConfig,
  BleScanDeviceLike,
  BleScanOptions,
  BleState,
  BleSubscriptionLike,
} from './ble-plx-types.js';
import { BlePlxTransport } from './ble-plx-transport.js';

function normalizeState(value: string): BleState {
  switch (value) {
    case 'Unknown':
    case 'Resetting':
    case 'Unsupported':
    case 'Unauthorized':
    case 'PoweredOff':
    case 'PoweredOn':
      return value;
    default:
      return 'Unknown';
  }
}

function toBleErrorLike(error: BleError): BleErrorLike {
  return {
    message: error.message,
    errorCode: error.errorCode,
    reason: error.reason,
  };
}

function toDeviceLike(device: Device): BleScanDeviceLike {
  return {
    id: device.id,
    name: device.name,
    localName: device.localName,
    rssi: device.rssi,
    mtu: device.mtu,
  };
}

function toCharacteristicLike(characteristic: Characteristic): BleCharacteristicLike {
  return {
    uuid: characteristic.uuid,
    serviceUUID: characteristic.serviceUUID,
    value: characteristic.value,
    isWritableWithResponse: characteristic.isWritableWithResponse,
    isWritableWithoutResponse: characteristic.isWritableWithoutResponse,
    isNotifiable: characteristic.isNotifiable,
  };
}

function mapScanMode(mode: NonNullable<BleScanOptions['scanMode']>): ScanMode {
  switch (mode) {
    case 'lowPower':
      return ScanMode.LowPower;
    case 'balanced':
      return ScanMode.Balanced;
    case 'lowLatency':
      return ScanMode.LowLatency;
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

function mapScanOptions(options: BleScanOptions | null): ScanOptions | null {
  if (options === null) return null;
  const mapped: ScanOptions = {};
  if (options.allowDuplicates !== undefined) mapped.allowDuplicates = options.allowDuplicates;
  if (options.legacyScan !== undefined) mapped.legacyScan = options.legacyScan;
  if (options.scanMode !== undefined) mapped.scanMode = mapScanMode(options.scanMode);
  return mapped;
}

function mapConnectionOptions(options?: BleConnectionOptions): ConnectionOptions | undefined {
  if (options === undefined) return undefined;
  const mapped: ConnectionOptions = {};
  if (options.autoConnect !== undefined) mapped.autoConnect = options.autoConnect;
  if (options.timeout !== undefined) mapped.timeout = options.timeout;
  return mapped;
}

export function createBleManagerAdapter(raw: BleManager): BleManagerLike {
  return {
    async state(): Promise<BleState> {
      return normalizeState(String(await raw.state()));
    },
    onStateChange(listener, emitCurrentState): BleSubscriptionLike {
      const subscription = raw.onStateChange(
        (state) => listener(normalizeState(String(state))),
        emitCurrentState,
      );
      return { remove: () => subscription.remove() };
    },
    async startDeviceScan(serviceUUIDs, options, listener): Promise<void> {
      const mappedUuids = serviceUUIDs === null ? null : [...serviceUUIDs];
      await raw.startDeviceScan(
        mappedUuids,
        mapScanOptions(options),
        (error, device) => {
          listener(
            error === null ? null : toBleErrorLike(error),
            device === null ? null : toDeviceLike(device),
          );
        },
      );
    },
    async stopDeviceScan(): Promise<void> {
      await raw.stopDeviceScan();
    },
    async connectToDevice(deviceId, options): Promise<BleScanDeviceLike> {
      return toDeviceLike(await raw.connectToDevice(deviceId, mapConnectionOptions(options)));
    },
    async cancelDeviceConnection(deviceId): Promise<void> {
      await raw.cancelDeviceConnection(deviceId);
    },
    async discoverAllServicesAndCharacteristicsForDevice(deviceId): Promise<BleScanDeviceLike> {
      return toDeviceLike(
        await raw.discoverAllServicesAndCharacteristicsForDevice(deviceId),
      );
    },
    async servicesForDevice(deviceId) {
      const services = await raw.servicesForDevice(deviceId);
      return services.map((service) => ({ uuid: service.uuid }));
    },
    async characteristicsForDevice(deviceId, serviceUUID) {
      const characteristics = await raw.characteristicsForDevice(
        deviceId,
        serviceUUID,
      );
      return characteristics.map(toCharacteristicLike);
    },
    onDeviceDisconnected(deviceId, listener): BleSubscriptionLike {
      const subscription = raw.onDeviceDisconnected(deviceId, (error, device) => {
        listener(
          error === null ? null : toBleErrorLike(error),
          device === null ? null : toDeviceLike(device),
        );
      });
      return { remove: () => subscription.remove() };
    },
    async writeCharacteristicWithResponseForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      base64Value,
      transactionId,
    ): Promise<void> {
      await raw.writeCharacteristicWithResponseForDevice(
        deviceId,
        serviceUUID,
        characteristicUUID,
        base64Value,
        transactionId,
      );
    },
    async writeCharacteristicWithoutResponseForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      base64Value,
      transactionId,
    ): Promise<void> {
      await raw.writeCharacteristicWithoutResponseForDevice(
        deviceId,
        serviceUUID,
        characteristicUUID,
        base64Value,
        transactionId,
      );
    },
    monitorCharacteristicForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      listener,
      transactionId,
    ): BleSubscriptionLike {
      const subscription = raw.monitorCharacteristicForDevice(
        deviceId,
        serviceUUID,
        characteristicUUID,
        (error, characteristic) => {
          listener(
            error === null ? null : toBleErrorLike(error),
            characteristic === null ? null : toCharacteristicLike(characteristic),
          );
        },
        transactionId,
      );
      return { remove: () => subscription.remove() };
    },
    async readCharacteristicForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      transactionId,
    ): Promise<BleCharacteristicLike> {
      return toCharacteristicLike(
        await raw.readCharacteristicForDevice(
          deviceId,
          serviceUUID,
          characteristicUUID,
          transactionId,
        ),
      );
    },
    async requestMTUForDevice(deviceId, mtu, transactionId): Promise<BleScanDeviceLike> {
      return toDeviceLike(await raw.requestMTUForDevice(deviceId, mtu, transactionId));
    },
    async cancelTransaction(transactionId): Promise<void> {
      await raw.cancelTransaction(transactionId);
    },
    async destroy(): Promise<void> {
      await raw.destroy();
    },
  };
}

function toAndroidPermission(permission: string): Permission | null {
  switch (permission) {
    case 'android.permission.BLUETOOTH_SCAN':
      return PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN;
    case 'android.permission.BLUETOOTH_CONNECT':
      return PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT;
    case 'android.permission.ACCESS_FINE_LOCATION':
      return PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION;
    default:
      return null;
  }
}

function createAndroidPermissionBridge(): AndroidPermissionBridge {
  return {
    async requestMultiple(permissions) {
      const mapped: Permission[] = [];
      for (const permission of permissions) {
        const androidPermission = toAndroidPermission(permission);
        if (androidPermission === null) {
          throw new Error(`Unsupported BLE permission: ${permission}`);
        }
        mapped.push(androidPermission);
      }
      const nativeResults = await PermissionsAndroid.requestMultiple(mapped);
      const results: Record<string, string> = {};
      for (const permission of permissions) {
        const androidPermission = toAndroidPermission(permission);
        if (androidPermission !== null) {
          results[permission] = nativeResults[androidPermission];
        }
      }
      return results;
    },
  };
}

export function createNativeBlePlatform(): BlePlxPlatform {
  const os: BlePlxOs = Platform.OS === 'ios' ? 'ios' : 'android';
  const androidApiLevel =
    os === 'android' && typeof Platform.Version === 'number' ? Platform.Version : null;
  const permissionBridge = createAndroidPermissionBridge();

  return {
    os,
    androidApiLevel,
    bond: evenBond,
    requestPermissions(manager, context) {
      if (os === 'ios') {
        return waitForIosBlePermission(manager, context.signal, context.timeoutMs);
      }
      return requestAndroidBlePermissions(
        androidApiLevel ?? 31,
        permissionBridge,
      );
    },
  };
}

export function createBlePlxTransport(
  config: Partial<BlePlxTransportConfig> = {},
): BlePlxTransport {
  const rawManager = new BleManager();
  return new BlePlxTransport({
    manager: createBleManagerAdapter(rawManager),
    platform: createNativeBlePlatform(),
    config,
  });
}
