import {
  type BleCharacteristicLike,
  type BleConnectionOptions,
  type BleDisconnectListener,
  type BleErrorLike,
  type BleManagerLike,
  type BleMonitorListener,
  type BlePlxOs,
  type BlePlxPlatform,
  type BleScanDeviceLike,
  type BleScanListener,
  type BleScanOptions,
  type BleServiceLike,
  type BleState,
  type BleSubscriptionLike,
  type PermissionRequestContext,
  type Outcome,
  type ScannedDevice,
  type BondStatus,
  type EnsureBondResult,
  type EvenBondApi,
  type UnbondResult,
  BLE_PLX_UUIDS,
  okOutcome,
} from '@hyperlapse122/odd-realities-react-native/transport';

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

export function createDeferred<T>(): Deferred<T> {
  let resolveFn: (value: T) => void = () => {};
  let rejectFn: (error: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return {
    promise,
    resolve: (value: T) => resolveFn(value),
    reject: (error: unknown) => rejectFn(error),
  };
}

export async function flushAsync(rounds = 30): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

export class FakeSubscription implements BleSubscriptionLike {
  removed = 0;
  private readonly onRemove: (() => void) | undefined;

  constructor(onRemove?: () => void) {
    this.onRemove = onRemove;
  }

  remove(): void {
    this.removed += 1;
    this.onRemove?.();
  }
}

export interface FakeCharacteristicConfig {
  readonly uuid: string;
  readonly value?: string | null;
}

export interface FakeServiceConfig {
  readonly uuid: string;
  readonly characteristics: readonly FakeCharacteristicConfig[];
}

export interface FakeWriteCall {
  readonly deviceId: string;
  readonly serviceUuid: string;
  readonly characteristicUuid: string;
  readonly base64: string;
  readonly withResponse: boolean;
  readonly transactionId: string | undefined;
}

export interface FakeReadCall {
  readonly deviceId: string;
  readonly serviceUuid: string;
  readonly characteristicUuid: string;
  readonly transactionId: string | undefined;
}

export interface FakeMtuCall {
  readonly deviceId: string;
  readonly mtu: number;
  readonly transactionId: string | undefined;
}

export interface FakeMonitorRecord {
  readonly deviceId: string;
  readonly serviceUuid: string;
  readonly characteristicUuid: string;
  readonly listener: BleMonitorListener;
  readonly transactionId: string | undefined;
  readonly subscription: FakeSubscription;
}

export interface FakeDisconnectRecord {
  readonly deviceId: string;
  readonly listener: BleDisconnectListener;
  readonly subscription: FakeSubscription;
}

export class FakeBleManager implements BleManagerLike {
  stateValue: BleState | string = 'PoweredOn';
  stateCalls = 0;
  stateHandler: (() => Promise<BleState | string>) | undefined;
  stateListeners: Array<{ listener: (state: BleState | string) => void; subscription: FakeSubscription }> = [];
  startScanCalls: Array<{ uuids: readonly string[] | null; options: BleScanOptions | null }> = [];
  scanListener: BleScanListener | null = null;
  scanStartHandler: ((listener: BleScanListener) => Promise<void>) | undefined;
  stopScanCalls = 0;
  stopScanHandler: (() => Promise<void>) | undefined;
  connectCalls: Array<{ deviceId: string; options: BleConnectionOptions | undefined }> = [];
  connectHandler:
    | ((deviceId: string, options?: BleConnectionOptions) => Promise<BleScanDeviceLike>)
    | undefined;
  cancelCalls: string[] = [];
  cancelHandler: ((deviceId: string) => Promise<unknown>) | undefined;
  discoverCalls: string[] = [];
  discoverHandler: ((deviceId: string) => Promise<BleScanDeviceLike>) | undefined;
  servicesCalls: string[] = [];
  servicesByDevice = new Map<string, readonly FakeServiceConfig[]>();
  characteristicsCalls: Array<{ deviceId: string; serviceUuid: string }> = [];
  disconnectRecords: FakeDisconnectRecord[] = [];
  monitorRecords: FakeMonitorRecord[] = [];
  monitorHandler:
    | ((
        deviceId: string,
        serviceUuid: string,
        characteristicUuid: string,
        listener: BleMonitorListener,
        transactionId?: string,
      ) => BleSubscriptionLike)
    | undefined;
  writeCalls: FakeWriteCall[] = [];
  writeHandler: ((call: FakeWriteCall) => Promise<unknown>) | undefined;
  readCalls: FakeReadCall[] = [];
  readHandler: ((call: FakeReadCall) => Promise<BleCharacteristicLike>) | undefined;
  mtuCalls: FakeMtuCall[] = [];
  mtuHandler: ((call: FakeMtuCall) => Promise<BleScanDeviceLike>) | undefined;
  cancelTransactionCalls: string[] = [];
  destroyCalls = 0;
  destroyHandler: (() => Promise<void>) | undefined;

  async state(): Promise<BleState | string> {
    this.stateCalls += 1;
    if (this.stateHandler !== undefined) return await this.stateHandler();
    return this.stateValue;
  }

  onStateChange(
    listener: (state: BleState | string) => void,
    emitCurrentState?: boolean,
  ): BleSubscriptionLike {
    const subscription = new FakeSubscription();
    this.stateListeners.push({ listener, subscription });
    if (emitCurrentState === true) listener(this.stateValue);
    return subscription;
  }

  emitState(state: BleState | string): void {
    this.stateValue = state;
    for (const entry of [...this.stateListeners]) {
      if (entry.subscription.removed === 0) entry.listener(state);
    }
  }

  async startDeviceScan(
    serviceUUIDs: readonly string[] | null,
    options: BleScanOptions | null,
    listener: BleScanListener,
  ): Promise<void> {
    this.startScanCalls.push({ uuids: serviceUUIDs, options });
    this.scanListener = listener;
    if (this.scanStartHandler !== undefined) return await this.scanStartHandler(listener);
  }

  emitScan(device: BleScanDeviceLike): void {
    if (this.scanListener !== null) this.scanListener(null, device);
  }

  emitScanError(error: BleErrorLike): void {
    if (this.scanListener !== null) this.scanListener(error, null);
  }

  async stopDeviceScan(): Promise<void> {
    this.stopScanCalls += 1;
    if (this.stopScanHandler !== undefined) return await this.stopScanHandler();
  }

  async connectToDevice(
    deviceId: string,
    options?: BleConnectionOptions,
  ): Promise<BleScanDeviceLike> {
    this.connectCalls.push({ deviceId, options });
    if (this.connectHandler !== undefined) return await this.connectHandler(deviceId, options);
    return { id: deviceId, mtu: 23 };
  }

  async cancelDeviceConnection(deviceId: string): Promise<unknown> {
    this.cancelCalls.push(deviceId);
    if (this.cancelHandler !== undefined) return await this.cancelHandler(deviceId);
    return undefined;
  }

  async discoverAllServicesAndCharacteristicsForDevice(
    deviceId: string,
  ): Promise<BleScanDeviceLike> {
    this.discoverCalls.push(deviceId);
    if (this.discoverHandler !== undefined) return await this.discoverHandler(deviceId);
    return { id: deviceId, mtu: 23 };
  }

  setDevice(deviceId: string, services: readonly FakeServiceConfig[]): void {
    this.servicesByDevice.set(deviceId, services);
  }

  async servicesForDevice(deviceId: string): Promise<readonly BleServiceLike[]> {
    this.servicesCalls.push(deviceId);
    const services = this.servicesByDevice.get(deviceId) ?? [];
    return services.map((service) => ({ uuid: service.uuid }));
  }

  async characteristicsForDevice(
    deviceId: string,
    serviceUUID: string,
  ): Promise<readonly BleCharacteristicLike[]> {
    this.characteristicsCalls.push({ deviceId, serviceUuid: serviceUUID });
    const services = this.servicesByDevice.get(deviceId) ?? [];
    const service = services.find(
      (entry) => entry.uuid.toLowerCase() === serviceUUID.toLowerCase(),
    );
    if (service === undefined) return [];
    return service.characteristics.map((characteristic) => ({
      uuid: characteristic.uuid,
      serviceUUID: service.uuid,
      value: characteristic.value ?? null,
      isWritableWithResponse: true,
      isWritableWithoutResponse: true,
      isNotifiable: true,
    }));
  }

  onDeviceDisconnected(
    deviceId: string,
    listener: BleDisconnectListener,
  ): BleSubscriptionLike {
    const subscription = new FakeSubscription();
    this.disconnectRecords.push({ deviceId, listener, subscription });
    return subscription;
  }

  emitDisconnect(deviceId: string, error: BleErrorLike | null): void {
    for (const record of [...this.disconnectRecords]) {
      if (record.deviceId === deviceId && record.subscription.removed === 0) {
        record.listener(error, { id: deviceId });
      }
    }
  }

  monitorCharacteristicForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    listener: BleMonitorListener,
    transactionId?: string,
  ): BleSubscriptionLike {
    if (this.monitorHandler !== undefined) {
      return this.monitorHandler(deviceId, serviceUUID, characteristicUUID, listener, transactionId);
    }
    const subscription = new FakeSubscription();
    this.monitorRecords.push({
      deviceId,
      serviceUuid: serviceUUID,
      characteristicUuid: characteristicUUID,
      listener,
      transactionId,
      subscription,
    });
    return subscription;
  }

  emitMonitorNotification(
    deviceId: string,
    characteristicUUID: string,
    base64Value: string,
  ): void {
    for (const record of this.monitorRecords) {
      if (
        record.deviceId === deviceId &&
        record.characteristicUuid.toLowerCase() === characteristicUUID.toLowerCase() &&
        record.subscription.removed === 0
      ) {
        record.listener(null, {
          uuid: record.characteristicUuid,
          serviceUUID: record.serviceUuid,
          value: base64Value,
        });
      }
    }
  }

  emitMonitorError(
    deviceId: string,
    characteristicUUID: string,
    error: BleErrorLike,
  ): void {
    for (const record of this.monitorRecords) {
      if (
        record.deviceId === deviceId &&
        record.characteristicUuid.toLowerCase() === characteristicUUID.toLowerCase() &&
        record.subscription.removed === 0
      ) {
        record.listener(error, null);
      }
    }
  }

  async writeCharacteristicWithResponseForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    base64Value: string,
    transactionId?: string,
  ): Promise<unknown> {
    return await this.handleWrite({
      deviceId,
      serviceUuid: serviceUUID,
      characteristicUuid: characteristicUUID,
      base64: base64Value,
      withResponse: true,
      transactionId,
    });
  }

  async writeCharacteristicWithoutResponseForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    base64Value: string,
    transactionId?: string,
  ): Promise<unknown> {
    return await this.handleWrite({
      deviceId,
      serviceUuid: serviceUUID,
      characteristicUuid: characteristicUUID,
      base64: base64Value,
      withResponse: false,
      transactionId,
    });
  }

  private async handleWrite(call: FakeWriteCall): Promise<unknown> {
    this.writeCalls.push(call);
    if (this.writeHandler !== undefined) return await this.writeHandler(call);
    return undefined;
  }

  async readCharacteristicForDevice(
    deviceId: string,
    serviceUUID: string,
    characteristicUUID: string,
    transactionId?: string,
  ): Promise<BleCharacteristicLike> {
    const call: FakeReadCall = {
      deviceId,
      serviceUuid: serviceUUID,
      characteristicUuid: characteristicUUID,
      transactionId,
    };
    this.readCalls.push(call);
    if (this.readHandler !== undefined) return await this.readHandler(call);
    return { uuid: characteristicUUID, serviceUUID, value: '' };
  }

  async requestMTUForDevice(
    deviceId: string,
    mtu: number,
    transactionId?: string,
  ): Promise<BleScanDeviceLike> {
    const call: FakeMtuCall = { deviceId, mtu, transactionId };
    this.mtuCalls.push(call);
    if (this.mtuHandler !== undefined) return await this.mtuHandler(call);
    return { id: deviceId, mtu };
  }

  async cancelTransaction(transactionId: string): Promise<void> {
    this.cancelTransactionCalls.push(transactionId);
  }

  async destroy(): Promise<void> {
    this.destroyCalls += 1;
    if (this.destroyHandler !== undefined) return await this.destroyHandler();
  }
}

export class FakeBond implements EvenBondApi {
  supported = true;
  bondStateCalls: string[] = [];
  ensureBondCalls: Array<{ address: string; timeoutMs: number | undefined }> = [];
  unbondCalls: string[] = [];
  bondStateResult: BondStatus = {
    supported: true,
    available: true,
    state: 'none',
    reason: null,
  };
  ensureBondResult: EnsureBondResult = {
    supported: true,
    available: true,
    state: 'bonded',
    reason: null,
    completed: true,
  };
  unbondResult: UnbondResult = {
    supported: true,
    available: true,
    state: 'none',
    reason: null,
    removed: true,
  };
  bondStateError: unknown = null;
  ensureBondError: unknown = null;
  unbondError: unknown = null;

  isSupported(): boolean {
    return this.supported;
  }

  async bondState(address: string): Promise<BondStatus> {
    this.bondStateCalls.push(address);
    if (this.bondStateError !== null) throw this.bondStateError;
    return this.bondStateResult;
  }

  async ensureBond(address: string, timeoutMs?: number): Promise<EnsureBondResult> {
    this.ensureBondCalls.push({ address, timeoutMs });
    if (this.ensureBondError !== null) throw this.ensureBondError;
    return this.ensureBondResult;
  }

  async unbond(address: string): Promise<UnbondResult> {
    this.unbondCalls.push(address);
    if (this.unbondError !== null) throw this.unbondError;
    return this.unbondResult;
  }
}

export class FakePlatform implements BlePlxPlatform {
  os: BlePlxOs;
  androidApiLevel: number | null;
  bond: FakeBond;
  permissionCalls = 0;
  permissionHandler:
    | ((
        manager: BleManagerLike,
        context: PermissionRequestContext,
      ) => Promise<Outcome<void>>)
    | undefined;

  constructor(options: { os?: BlePlxOs; androidApiLevel?: number | null; bond?: FakeBond } = {}) {
    this.os = options.os ?? 'android';
    this.androidApiLevel = options.androidApiLevel ?? (this.os === 'android' ? 34 : null);
    this.bond = options.bond ?? new FakeBond();
  }

  async requestPermissions(
    manager: BleManagerLike,
    context: PermissionRequestContext,
  ): Promise<Outcome<void>> {
    this.permissionCalls += 1;
    if (this.permissionHandler !== undefined) {
      return await this.permissionHandler(manager, context);
    }
    return okOutcome(undefined);
  }
}

export function g2Device(id = 'AA:BB:CC:DD:EE:01', name = 'Even G2_DEMO_R'): ScannedDevice {
  return {
    id,
    role: name.toUpperCase().includes('_L') ? 'g2_l' : 'g2_r',
    name,
    address: id,
    rssi: -48,
  };
}

export function g2LeftDevice(id = 'AA:BB:CC:DD:EE:02', name = 'Even G2_DEMO_L'): ScannedDevice {
  return { id, role: 'g2_l', name, address: id, rssi: -52 };
}

export function r1Device(id = 'AA:BB:CC:DD:EE:03', name = 'Even R1_DEMO'): ScannedDevice {
  return { id, role: 'r1', name, address: id, rssi: -45 };
}

export interface G2ServiceOptions {
  readonly missingMainService?: boolean;
  readonly missingWrite?: boolean;
  readonly missingNotify?: boolean;
  readonly missingRawService?: boolean;
  readonly missingRawNotify?: boolean;
  readonly rawNotifyUuid?: string;
  readonly mainServiceUuid?: string;
  readonly writeUuid?: string;
  readonly notifyUuid?: string;
}

export function g2Services(options: G2ServiceOptions = {}): FakeServiceConfig[] {
  const mainServiceUuid = options.mainServiceUuid ?? BLE_PLX_UUIDS.g2Service;
  const writeUuid = options.writeUuid ?? BLE_PLX_UUIDS.g2Write;
  const notifyUuid = options.notifyUuid ?? BLE_PLX_UUIDS.g2Notify;
  const services: FakeServiceConfig[] = [];
  if (options.missingMainService !== true) {
    const characteristics: FakeCharacteristicConfig[] = [];
    if (options.missingWrite !== true) characteristics.push({ uuid: writeUuid });
    if (options.missingNotify !== true) characteristics.push({ uuid: notifyUuid });
    services.push({ uuid: mainServiceUuid, characteristics });
  }
  if (options.missingRawService !== true) {
    const rawCharacteristics: FakeCharacteristicConfig[] = [];
    if (options.missingRawNotify !== true) {
      rawCharacteristics.push({ uuid: options.rawNotifyUuid ?? BLE_PLX_UUIDS.g2RawNotify });
    }
    services.push({ uuid: BLE_PLX_UUIDS.g2RawService, characteristics: rawCharacteristics });
  }
  return services;
}

export function r1Services(options: { readonly missingService?: boolean } = {}): FakeServiceConfig[] {
  if (options.missingService === true) return [];
  return [
    {
      uuid: BLE_PLX_UUIDS.ringService,
      characteristics: [
        { uuid: BLE_PLX_UUIDS.ringWrite },
        { uuid: BLE_PLX_UUIDS.ringNotify },
      ],
    },
  ];
}
