import { afterEach, describe, expect, it, vi } from 'vitest';
import { R1DfuProto } from '@hyperlapse122/odd-realities-protocol';
import { CompanionSession, sessionDiagnostics } from '@hyperlapse122/odd-realities-react-native/session';

import {
  BlePlxTransport,
  BleTransportError,
  BLE_PLX_UUIDS,
  decodeBase64,
  encodeBase64,
  failOutcome,
  okOutcome,
  type GattConnection,
  type GattNotification,
  type ScannedDevice,
} from '@hyperlapse122/odd-realities-react-native/transport';
import {
  FakeBleManager,
  FakeBond,
  FakePlatform,
  FakeSubscription,
  createDeferred,
  flushAsync,
  g2Device,
  g2LeftDevice,
  g2Services,
  r1Device,
  r1Services,
} from './fakes';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup !== undefined) await cleanup();
  }
});

function setup(options: {
  os?: 'android' | 'ios';
  androidApiLevel?: number | null;
  bond?: FakeBond;
  config?: ConstructorParameters<typeof BlePlxTransport>[0]['config'];
} = {}): { manager: FakeBleManager; platform: FakePlatform; transport: BlePlxTransport } {
  const manager = new FakeBleManager();
  const platform = new FakePlatform({
    os: options.os ?? 'android',
    androidApiLevel: options.androidApiLevel,
    bond: options.bond,
  });
  const transport = new BlePlxTransport({
    manager,
    platform,
    config: options.config,
  });
  cleanups.push(async () => {
    await transport.dispose();
  });
  return { manager, platform, transport };
}

async function connectOk(
  transport: BlePlxTransport,
  device: ScannedDevice,
  signal: AbortSignal = new AbortController().signal,
): Promise<GattConnection> {
  const result = await transport.connect(device, signal);
  if (!result.ok) {
    throw new Error(`connect failed: ${result.error.code} ${result.error.message}`);
  }
  return result.value;
}

describe('BlePlxTransport capabilities', () => {
  it('reports hardware capabilities on Android with bond control and MAC addresses', () => {
    const { transport } = setup();
    expect(transport.capabilities).toEqual({
      backend: 'hardware',
      executesFirmware: false,
      bondControl: true,
      macAddress: true,
      g2LeftMic: true,
      g2Ota: true,
      r1Dfu: true,
    });
  });

  it('reports no MAC or bond control on iOS', () => {
    const { transport } = setup({ os: 'ios' });
    expect(transport.capabilities).toEqual({
      backend: 'hardware',
      executesFirmware: false,
      bondControl: false,
      macAddress: false,
      g2LeftMic: true,
      g2Ota: true,
      r1Dfu: true,
    });
  });

  it('reports bondControl false when the Android bond module is missing', () => {
    const bond = new FakeBond();
    bond.supported = false;
    const { transport } = setup({ bond });
    expect(transport.capabilities.bondControl).toBe(false);
  });
});

describe('BlePlxTransport permission and adapter availability', () => {
  it('does not scan or connect when runtime permission is denied', async () => {
    const { manager, platform, transport } = setup();
    platform.permissionHandler = async () =>
      failOutcome('permission_denied', 'Bluetooth permission not granted', true);

    const scanError = await (async () => {
      const iterator = transport.scan(new AbortController().signal);
      try {
        await iterator.next();
        return null;
      } catch (error) {
        return error;
      }
    })();
    expect(scanError).toBeInstanceOf(BleTransportError);
    if (scanError instanceof BleTransportError) {
      expect(scanError.code).toBe('permission_denied');
    }
    expect(manager.startScanCalls).toEqual([]);

    const connect = await transport.connect(g2Device(), new AbortController().signal);
    expect(connect.ok).toBe(false);
    if (!connect.ok) expect(connect.error.code).toBe('permission_denied');
    expect(manager.connectCalls).toEqual([]);
    expect(platform.permissionCalls).toBe(2);
  });

  it.each([
    ['PoweredOff', 'bluetooth_off', true],
    ['Unsupported', 'bluetooth_unavailable', false],
    ['Unauthorized', 'permission_denied', true],
    ['Unknown', 'bluetooth_unavailable', true],
  ] as const)(
    'maps Bluetooth state %s to %s before scanning or connecting',
    async (state, expectedCode, retryable) => {
      const { manager, transport } = setup();
      manager.stateValue = state;
      const connect = await transport.connect(g2Device(), new AbortController().signal);
      expect(connect.ok).toBe(false);
      if (!connect.ok) {
        expect(connect.error.code).toBe(expectedCode);
        expect(connect.error.retryable).toBe(retryable);
      }
      expect(manager.connectCalls).toEqual([]);

      const iterator = transport.scan(new AbortController().signal);
      const scanError = await iterator.next().then(
        () => null,
        (error: unknown) => error,
      );
      expect(scanError).toBeInstanceOf(BleTransportError);
      if (scanError instanceof BleTransportError) {
        expect(scanError.code).toBe(expectedCode);
      }
      expect(manager.startScanCalls).toEqual([]);
    },
  );

  it('maps state check errors and timeouts to outcomes', async () => {
    const { manager, transport } = setup({ config: { stateTimeoutMs: 15 } });
    manager.stateHandler = async () => {
      throw Object.assign(new Error('powered off'), { errorCode: 102 });
    };
    const connect = await transport.connect(g2Device(), new AbortController().signal);
    expect(connect.ok).toBe(false);
    if (!connect.ok) expect(connect.error.code).toBe('bluetooth_off');

    manager.stateHandler = () => new Promise(() => {});
    const timedOut = await transport.connect(g2Device(), new AbortController().signal);
    expect(timedOut.ok).toBe(false);
    if (!timedOut.ok) expect(timedOut.error.code).toBe('bluetooth_unavailable');
  });
});

describe('BlePlxTransport scan classification', () => {
  it('keeps a single scan owner until native stop completes', async () => {
    const { manager, transport } = setup();
    const controller = new AbortController();
    const first = transport.scan(controller.signal);
    const result = first.next();
    await flushAsync();
    manager.emitScan({ id: 'one', name: 'Even G2_PAIR_R' });
    expect((await result).done).toBe(false);

    const second = transport.scan(new AbortController().signal);
    await expect(second.next()).rejects.toMatchObject({ code: 'scan_in_progress', retryable: true });

    const stop = createDeferred<void>();
    manager.stopScanHandler = () => stop.promise;
    controller.abort();
    const next = transport.scan(new AbortController().signal);
    const pending = next.next();
    await flushAsync();
    expect(manager.startScanCalls).toHaveLength(1);
    stop.resolve(undefined);
    await flushAsync();
    expect(manager.startScanCalls).toHaveLength(2);
    await first.return(undefined);
    expect(manager.stopScanCalls).toBe(1);
    manager.emitScan({ id: 'two', name: 'Even G2_PAIR_L' });
    expect(await pending).toMatchObject({ value: { id: 'two' } });
    await next.return(undefined);
  });

  it('cancels a queued restart and fences a late native stop after timeout', async () => {
    vi.useFakeTimers();
    const stop = createDeferred<void>();
    try {
      const { manager, transport } = setup({ config: { disconnectTimeoutMs: 100 } });
      manager.stopScanHandler = () => stop.promise;
      const first = new AbortController();
      const scanning = transport.scan(first.signal).next();
      await flushAsync();
      first.abort();
      const restart = new AbortController();
      let cancelled = false;
      const queued = transport.scan(restart.signal).next().then(({ done }) => { cancelled = !!done; });
      restart.abort();
      await flushAsync();
      expect(cancelled).toBe(true);
      await queued;
      await vi.advanceTimersByTimeAsync(100);
      expect((await scanning).done).toBe(true);
      const retry = transport.scan(new AbortController().signal).next();
      const failed = expect(retry).rejects.toMatchObject({ code: 'scan_stop_timeout', retryable: true });
      await vi.advanceTimersByTimeAsync(100);
      expect(manager.startScanCalls).toHaveLength(1);
      await failed;
      stop.resolve(undefined);
      await flushAsync();
      const resumed = new AbortController();
      const pending = transport.scan(resumed.signal).next();
      await flushAsync();
      expect(manager.startScanCalls).toHaveLength(2);
      resumed.abort();
      await pending;
    } finally {
      stop.resolve(undefined);
      vi.useRealTimers();
    }
  });

  it('classifies G2 right, G2 left, and R1, ignores unknown names and duplicates', async () => {
    const { manager, transport } = setup();
    const iterator = transport.scan(new AbortController().signal);
    const first = iterator.next();
    await flushAsync();
    expect(manager.startScanCalls).toHaveLength(1);
    expect(manager.startScanCalls[0]?.uuids).toBeNull();
    expect(manager.startScanCalls[0]?.options).toEqual({ scanMode: 'lowLatency' });

    manager.emitScan({ id: 'AA:BB:CC:DD:EE:01', name: 'Even G2_PAIR_R', rssi: -40 });
    const firstResult = await first;
    expect(firstResult.done).toBe(false);
    expect(firstResult.value).toEqual({
      id: 'AA:BB:CC:DD:EE:01',
      role: 'g2_r',
      name: 'Even G2_PAIR_R',
      address: 'AA:BB:CC:DD:EE:01',
      rssi: -40,
    });

    manager.emitScan({ id: 'ignored-empty-name', name: null, localName: '  ', rssi: -20 });
    manager.emitScan({ id: 'ignored-unknown', name: 'Random Speaker', rssi: -20 });
    manager.emitScan({ id: 'AA:BB:CC:DD:EE:01', name: 'Even G2_PAIR_R', rssi: -41 });
    manager.emitScan({ id: 'AA:BB:CC:DD:EE:02', name: null, localName: 'Even G2_PAIR_L', rssi: -45 });
    const second = await iterator.next();
    expect(second.done).toBe(false);
    expect(second.value).toEqual({
      id: 'AA:BB:CC:DD:EE:02',
      role: 'g2_l',
      name: 'Even G2_PAIR_L',
      address: 'AA:BB:CC:DD:EE:02',
      rssi: -45,
    });

    manager.emitScan({ id: 'AA:BB:CC:DD:EE:03', name: 'B210_RING_DEMO', rssi: -50 });
    const third = await iterator.next();
    expect(third.done).toBe(false);
    expect(third.value).toMatchObject({
      id: 'AA:BB:CC:DD:EE:03',
      role: 'r1',
      name: 'B210_RING_DEMO',
      address: 'AA:BB:CC:DD:EE:03',
      rssi: -50,
    });

    await iterator.return(undefined);
    expect(manager.stopScanCalls).toBe(1);
  });

  it('uses null address on iOS while preserving the CoreBluetooth identifier', async () => {
    const { manager, transport } = setup({ os: 'ios' });
    const iterator = transport.scan(new AbortController().signal);
    const next = iterator.next();
    await flushAsync();
    manager.emitScan({
      id: '6F1A2B3C-4D5E-4F60-9A8B-0C1D2E3F4A5B',
      name: 'Even G2_PAIR_R',
      rssi: -33,
    });
    const result = await next;
    expect(result.value).toEqual({
      id: '6F1A2B3C-4D5E-4F60-9A8B-0C1D2E3F4A5B',
      role: 'g2_r',
      name: 'Even G2_PAIR_R',
      address: null,
      rssi: -33,
    });
    await iterator.return(undefined);
  });

  it('stops scanning and ignores late results when aborted', async () => {
    const { manager, transport } = setup();
    const controller = new AbortController();
    const iterator = transport.scan(controller.signal);
    const next = iterator.next();
    await flushAsync();
    const pending = iterator.next();
    controller.abort();
    const done = await pending;
    expect(done.done).toBe(true);
    expect(manager.stopScanCalls).toBe(1);
    manager.emitScan({ id: 'late', name: 'Even G2_LATE_R', rssi: -1 });
    const after = await iterator.next();
    expect(after.done).toBe(true);
    expect(manager.stopScanCalls).toBe(1);
  });

  it('stops scanning when a consumer breaks out of the async iterable', async () => {
    const { manager, transport } = setup();
    const iterator = transport.scan(new AbortController().signal);
    const next = iterator.next();
    await flushAsync();
    manager.emitScan({ id: 'AA:BB:CC:DD:EE:01', name: 'Even G2_PAIR_R', rssi: -40 });
    const first = await next;
    expect(first.done).toBe(false);
    await iterator.return(undefined);
    expect(manager.stopScanCalls).toBe(1);
  });

  it('surfaces scan callback errors and always calls stopDeviceScan', async () => {
    const { manager, transport } = setup();
    const iterator = transport.scan(new AbortController().signal);
    const next = iterator.next();
    await flushAsync();
    manager.emitScanError({ message: 'adapter error', errorCode: 0 });
    const error = await next.then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(BleTransportError);
    if (error instanceof BleTransportError) {
      expect(error.code).toBe('scan_failed');
      expect(error.message).toContain('adapter error');
    }
    expect(manager.stopScanCalls).toBe(1);
  });

  it('surfaces startDeviceScan failures', async () => {
    const { manager, transport } = setup();
    manager.scanStartHandler = async () => {
      throw Object.assign(new Error('scan rejected'), { errorCode: 4 });
    };
    const iterator = transport.scan(new AbortController().signal);
    const error = await iterator.next().then(
      () => null,
      (failure: unknown) => failure,
    );
    expect(error).toBeInstanceOf(BleTransportError);
    if (error instanceof BleTransportError) expect(error.code).toBe('scan_failed');
    expect(manager.stopScanCalls).toBe(1);
  });
});

describe('BlePlxTransport connect, services, and notifications', () => {
  it('exposes the discovered GATT inventory in session diagnostics and clears it on disconnect', async () => {
    const { manager, transport } = setup();
    const device = g2LeftDevice();
    manager.setDevice(device.id, g2Services());
    const session = new CompanionSession({ transport });
    cleanups.push(() => session.dispose());
    await session.connectToDevice('g2_l', device);
    const link = sessionDiagnostics(session.getSnapshot()).links.find((entry) => entry.role === 'g2_l');
    expect(link?.ready).toBe(true);
    expect(link?.discoveredGatt).toContainEqual({
      uuid: BLE_PLX_UUIDS.g2Service,
      characteristics: expect.arrayContaining([BLE_PLX_UUIDS.g2Notify, BLE_PLX_UUIDS.g2Write]),
    });
    await session.disconnect('g2_l');
    expect(sessionDiagnostics(session.getSnapshot()).links.find((entry) => entry.role === 'g2_l')?.discoveredGatt).toBeNull();
  });

  it('connects G2 R, discovers full UUID services, enables CCCD monitor, and routes raw bytes', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const connection = await connectOk(transport, device);
    expect(connection.role).toBe('g2_r');
    expect(connection.generation).toBe(1);
    expect(connection.mtu).toBe(247);
    expect(connection.connected).toBe(true);
    expect(connection.discoveredGatt).toContainEqual({
      uuid: BLE_PLX_UUIDS.g2Service,
      characteristics: expect.arrayContaining([BLE_PLX_UUIDS.g2Notify, BLE_PLX_UUIDS.g2Write]),
    });
    expect(connection.capabilities.executesFirmware).toBe(false);
    expect(manager.connectCalls).toEqual([
      { deviceId: device.id, options: { autoConnect: false, timeout: 12_000 } },
    ]);
    expect(manager.discoverCalls).toEqual([device.id]);
    expect(manager.servicesCalls).toEqual([device.id]);
    expect(manager.monitorRecords).toHaveLength(1);
    expect(manager.monitorRecords[0]).toMatchObject({
      deviceId: device.id,
      serviceUuid: BLE_PLX_UUIDS.g2Service,
      characteristicUuid: BLE_PLX_UUIDS.g2Notify,
    });
    expect(manager.mtuCalls).toHaveLength(1);
    expect(manager.mtuCalls[0]).toMatchObject({ deviceId: device.id, mtu: 247 });

    const notifications: GattNotification[] = [];
    const unsubscribe = connection.onNotification((notification) => {
      notifications.push(notification);
    });
    const rawBytes = Uint8Array.from([0xaa, 0x21, 0x00, 0xff, 0x7f, 0x80]);
    manager.emitMonitorNotification(
      device.id,
      BLE_PLX_UUIDS.g2Notify,
      encodeBase64(rawBytes),
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.characteristic).toBe(BLE_PLX_UUIDS.g2Notify);
    expect(Array.from(notifications[0]?.data ?? [])).toEqual([...rawBytes]);
    unsubscribe();
    manager.emitMonitorNotification(
      device.id,
      BLE_PLX_UUIDS.g2Notify,
      encodeBase64(Uint8Array.of(1)),
    );
    expect(notifications).toHaveLength(1);

    const writeCharSubscribe = await connection.subscribe(BLE_PLX_UUIDS.g2Write);
    expect(writeCharSubscribe.ok).toBe(true);
    const again = await connection.subscribe(BLE_PLX_UUIDS.g2Write);
    expect(again.ok).toBe(true);
    expect(
      manager.monitorRecords.filter((record) => record.characteristicUuid === BLE_PLX_UUIDS.g2Write),
    ).toHaveLength(1);
    const unknown = await connection.subscribe('5402');
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('unknown_characteristic');

    const read = await connection.read(BLE_PLX_UUIDS.g2Write);
    expect(read.ok).toBe(true);
    if (read.ok) expect(Array.from(read.value)).toEqual([]);
    expect(manager.readCalls[0]).toMatchObject({
      deviceId: device.id,
      serviceUuid: BLE_PLX_UUIDS.g2Service,
      characteristicUuid: BLE_PLX_UUIDS.g2Write,
    });

    await connection.disconnect();
    expect(manager.monitorRecords.every((record) => record.subscription.removed === 1)).toBe(
      true,
    );
    expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    expect(connection.connected).toBe(false);
  });

  it('connects G2 L with main and raw notification monitors and routes each by full UUID', async () => {
    const { manager, transport } = setup();
    const device = g2LeftDevice();
    manager.setDevice(device.id, g2Services());
    const connection = await connectOk(transport, device);
    expect(connection.role).toBe('g2_l');
    expect(manager.monitorRecords.map((record) => record.characteristicUuid)).toEqual([
      BLE_PLX_UUIDS.g2Notify,
      BLE_PLX_UUIDS.g2RawNotify,
    ]);
    expect(manager.monitorRecords.map((record) => record.serviceUuid)).toEqual([
      BLE_PLX_UUIDS.g2Service,
      BLE_PLX_UUIDS.g2RawService,
    ]);
    const notifications: GattNotification[] = [];
    connection.onNotification((notification) => notifications.push(notification));
    manager.emitMonitorNotification(
      device.id,
      BLE_PLX_UUIDS.g2Notify,
      encodeBase64(Uint8Array.of(0x10, 0x20)),
    );
    manager.emitMonitorNotification(
      device.id,
      BLE_PLX_UUIDS.g2RawNotify,
      encodeBase64(Uint8Array.of(0x30, 0x40, 0x50)),
    );
    expect(notifications).toHaveLength(2);
    expect(notifications[0]?.characteristic).toBe(BLE_PLX_UUIDS.g2Notify);
    expect(Array.from(notifications[0]?.data ?? [])).toEqual([0x10, 0x20]);
    expect(notifications[1]?.characteristic).toBe(BLE_PLX_UUIDS.g2RawNotify);
    expect(Array.from(notifications[1]?.data ?? [])).toEqual([0x30, 0x40, 0x50]);
    await connection.disconnect();
    expect(manager.monitorRecords.every((record) => record.subscription.removed === 1)).toBe(
      true,
    );
  });

  it('connects R1 using full ring service UUIDs and keeps G2 and R1 links independent', async () => {
    const { manager, transport } = setup({ config: { writeQueueLimit: 8 } });
    const g2 = g2Device();
    const r1 = r1Device();
    manager.setDevice(g2.id, g2Services());
    manager.setDevice(r1.id, r1Services());

    const g2Conn = await connectOk(transport, g2);
    const r1Conn = await connectOk(transport, r1);
    expect(g2Conn.generation).toBe(1);
    expect(r1Conn.generation).toBe(2);
    expect(manager.monitorRecords.map((record) => record.characteristicUuid)).toEqual([
      BLE_PLX_UUIDS.g2Notify,
      BLE_PLX_UUIDS.ringNotify,
    ]);
    expect(manager.monitorRecords[1]?.serviceUuid).toBe(BLE_PLX_UUIDS.ringService);

    const g2Pending = createDeferred<unknown>();
    const g2Settled: Array<boolean> = [];
    manager.writeHandler = async (call) => {
      if (call.deviceId === g2.id) {
        const result = await g2Pending.promise;
        g2Settled.push(true);
        return result;
      }
      return undefined;
    };

    const g2Write = g2Conn.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(1, 2, 3));
    const g2WriteTracked = g2Write.then((outcome) => {
      g2Settled.push(true);
      return outcome;
    });
    await flushAsync();
    expect(g2Settled).toEqual([]);
    const r1Write = await r1Conn.write(BLE_PLX_UUIDS.ringWrite, Uint8Array.of(9, 8, 7));
    expect(r1Write.ok).toBe(true);
    expect(g2Settled).toEqual([]);
    expect(manager.writeCalls).toHaveLength(2);
    expect(manager.writeCalls[0]).toMatchObject({
      deviceId: g2.id,
      serviceUuid: BLE_PLX_UUIDS.g2Service,
      characteristicUuid: BLE_PLX_UUIDS.g2Write,
      base64: encodeBase64(Uint8Array.of(1, 2, 3)),
      withResponse: false,
    });
    expect(manager.writeCalls[1]).toMatchObject({
      deviceId: r1.id,
      serviceUuid: BLE_PLX_UUIDS.ringService,
      characteristicUuid: BLE_PLX_UUIDS.ringWrite,
      base64: encodeBase64(Uint8Array.of(9, 8, 7)),
    });

    const g2Notifications: GattNotification[] = [];
    const r1Notifications: GattNotification[] = [];
    g2Conn.onNotification((notification) => g2Notifications.push(notification));
    r1Conn.onNotification((notification) => r1Notifications.push(notification));
    manager.emitMonitorNotification(
      g2.id,
      BLE_PLX_UUIDS.g2Notify,
      encodeBase64(Uint8Array.of(0xaa)),
    );
    manager.emitMonitorNotification(
      r1.id,
      BLE_PLX_UUIDS.ringNotify,
      encodeBase64(Uint8Array.of(0xbb)),
    );
    expect(g2Notifications).toHaveLength(1);
    expect(g2Notifications[0]?.characteristic).toBe(BLE_PLX_UUIDS.g2Notify);
    expect(r1Notifications).toHaveLength(1);
    expect(r1Notifications[0]?.characteristic).toBe(BLE_PLX_UUIDS.ringNotify);

    await g2Conn.disconnect();
    expect(g2Conn.connected).toBe(false);
    expect(r1Conn.connected).toBe(true);
    const afterG2Disconnect = await r1Conn.write(
      BLE_PLX_UUIDS.ringWrite,
      Uint8Array.of(4),
    );
    expect(afterG2Disconnect.ok).toBe(true);
    expect(manager.cancelCalls).toEqual([g2.id]);

    g2Pending.resolve(undefined);
    const g2Outcome = await g2WriteTracked;
    expect(g2Outcome.ok).toBe(false);
    if (!g2Outcome.ok) expect(g2Outcome.error.code).toBe('disconnected');

    await r1Conn.disconnect();
    expect(manager.cancelCalls).toEqual([g2.id, r1.id]);
    expect(r1Notifications).toHaveLength(1);
    g2Conn.onNotification(() => g2Notifications.push({ characteristic: 'late', data: new Uint8Array() }));
    manager.emitMonitorNotification(
      g2.id,
      BLE_PLX_UUIDS.g2Notify,
      encodeBase64(Uint8Array.of(0xcc)),
    );
    expect(g2Notifications).toHaveLength(1);
  });

  it.each([
    ['missing main service', { missingMainService: true }, 'service_not_found'],
    ['missing write characteristic', { missingWrite: true }, 'characteristic_not_found'],
    ['missing notify characteristic', { missingNotify: true }, 'characteristic_not_found'],
    ['wrong full service UUID', { mainServiceUuid: '1234' }, 'service_not_found'],
    ['abbreviated characteristic UUID', { writeUuid: '5401' }, 'characteristic_not_found'],
  ] as const)(
    'rejects G2 R connect on %s and cleans up without monitors',
    async (_label, serviceOptions, expectedCode) => {
      const { manager, transport } = setup();
      const device = g2Device();
      manager.setDevice(device.id, g2Services(serviceOptions));
      const outcome = await transport.connect(device, new AbortController().signal);
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error.code).toBe(expectedCode);
      expect(manager.monitorRecords).toEqual([]);
      expect(manager.cancelCalls).toContain(device.id);
      expect(manager.disconnectRecords).toHaveLength(1);
      expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    },
  );

  it('requires the raw microphone service and characteristic for G2 L', async () => {
    const missingService = setup();
    const left = g2LeftDevice();
    missingService.manager.setDevice(
      left.id,
      g2Services({ missingRawService: true }),
    );
    const first = await missingService.transport.connect(
      left,
      new AbortController().signal,
    );
    expect(first.ok).toBe(false);
    if (!first.ok) expect(first.error.code).toBe('service_not_found');
    expect(missingService.manager.monitorRecords).toEqual([]);

    const missingCharacteristic = setup();
    missingCharacteristic.manager.setDevice(
      left.id,
      g2Services({ missingRawNotify: true }),
    );
    const second = await missingCharacteristic.transport.connect(
      left,
      new AbortController().signal,
    );
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.error.code).toBe('characteristic_not_found');
    expect(missingCharacteristic.manager.monitorRecords).toEqual([]);
  });

  it('requires full R1 service and characteristics', async () => {
    const { manager, transport } = setup();
    const r1 = r1Device();
    manager.setDevice(r1.id, r1Services({ missingService: true }));
    const outcome = await transport.connect(r1, new AbortController().signal);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('service_not_found');
    expect(manager.monitorRecords).toEqual([]);
  });

  it('connects firmware links by profile, not by the role app services', async () => {
    const { manager, transport } = setup();
    const ring = r1Device();
    const bootloader = [{
      uuid: R1DfuProto.DFU_SERVICE,
      characteristics: [{ uuid: R1DfuProto.DFU_CONTROL }, { uuid: R1DfuProto.DFU_PACKET }],
    }];
    manager.setDevice(ring.id, bootloader);

    const app = await transport.connect(ring, new AbortController().signal);
    expect(app.ok).toBe(false);
    if (!app.ok) expect(app.error.code).toBe('service_not_found');

    const buttonless = await transport.connectFirmware(ring, 'r1_dfu_buttonless', new AbortController().signal);
    expect(buttonless.ok).toBe(false);
    if (!buttonless.ok) expect(buttonless.error.code).toBe('characteristic_not_found');

    const dfu = await transport.connectFirmware(ring, 'r1_dfu_bootloader', new AbortController().signal);
    expect(dfu.ok).toBe(true);
    if (!dfu.ok) throw new Error(dfu.error.message);
    expect(dfu.value.role).toBe('r1');
    expect(manager.monitorRecords).toEqual([]);
    expect((await dfu.value.subscribe(R1DfuProto.DFU_CONTROL)).ok).toBe(true);
    expect((await dfu.value.subscribe(BLE_PLX_UUIDS.ringNotify)).ok).toBe(false);

    const g2 = await transport.connectFirmware(ring, 'g2_ota', new AbortController().signal);
    expect(g2.ok).toBe(false);
    if (!g2.ok) expect(g2.error.code).toBe('unsupported_device');
  });

  it('rejects unknown roles before touching the manager and maps connect/discovery failures', async () => {
    const { manager, transport } = setup();
    const unknown = await transport.connect(
      { id: 'x', role: 'unknown', name: 'other', address: null, rssi: null },
      new AbortController().signal,
    );
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.error.code).toBe('unsupported_device');
    expect(manager.connectCalls).toEqual([]);

    manager.connectHandler = async () => {
      throw Object.assign(new Error('connection failed'), { errorCode: 10 });
    };
    const connectFailed = await transport.connect(
      g2Device(),
      new AbortController().signal,
    );
    expect(connectFailed.ok).toBe(false);
    if (!connectFailed.ok) expect(connectFailed.error.code).toBe('connect_failed');
    expect(manager.cancelCalls).toEqual([g2Device().id]);

    const discoveryManager = new FakeBleManager();
    discoveryManager.setDevice(g2Device().id, g2Services());
    discoveryManager.discoverHandler = async () => {
      throw new Error('discovery rejected');
    };
    const discoveryTransport = new BlePlxTransport({
      manager: discoveryManager,
      platform: new FakePlatform(),
    });
    cleanups.push(async () => {
      await discoveryTransport.dispose();
    });
    const discoverFailed = await discoveryTransport.connect(
      g2Device(),
      new AbortController().signal,
    );
    expect(discoverFailed.ok).toBe(false);
    if (!discoverFailed.ok) expect(discoverFailed.error.code).toBe('discovery_failed');
    expect(discoveryManager.cancelCalls).toEqual([g2Device().id]);
    expect(discoveryManager.disconnectRecords[0]?.subscription.removed).toBe(1);
  });

  it('cleans up monitors and listeners when a monitor error occurs after ready', async () => {
    const { manager, transport } = setup();
    const device = g2LeftDevice();
    manager.setDevice(device.id, g2Services());
    const connection = await connectOk(transport, device);
    const notifications: GattNotification[] = [];
    connection.onNotification((notification) => notifications.push(notification));
    const record = manager.monitorRecords[0];
    expect(record).toBeDefined();
    record?.listener({ message: 'CCCD write failed' }, null);
    await flushAsync();
    expect(connection.connected).toBe(false);
    expect(manager.monitorRecords.every((item) => item.subscription.removed === 1)).toBe(
      true,
    );
    expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    expect(manager.cancelCalls).toEqual([device.id]);
    manager.emitMonitorNotification(
      device.id,
      BLE_PLX_UUIDS.g2Notify,
      encodeBase64(Uint8Array.of(1)),
    );
    record?.listener(null, {
      uuid: BLE_PLX_UUIDS.g2RawNotify,
      serviceUUID: BLE_PLX_UUIDS.g2RawService,
      value: encodeBase64(Uint8Array.of(2)),
    });
    expect(notifications).toEqual([]);
    const write = await connection.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(1));
    expect(write.ok).toBe(false);
    if (!write.ok) expect(write.error.code).toBe('disconnected');
  });

  it('cleans up a monitor subscription when monitor setup fails synchronously during connect', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const subscriptions: FakeSubscription[] = [];
    manager.monitorHandler = (_deviceId, _serviceUuid, _characteristicUuid, listener) => {
      const subscription = new FakeSubscription();
      subscriptions.push(subscription);
      listener({ message: 'CCCD enable failed' }, null);
      return subscription;
    };
    const outcome = await transport.connect(device, new AbortController().signal);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('monitor_failed');
    expect(subscriptions).toHaveLength(1);
    expect(subscriptions[0]?.removed).toBe(1);
    expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    expect(manager.cancelCalls).toContain(device.id);
  });

  it('fences late connect results after abort and does not create a connection', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const connectDeferred = createDeferred<{ id: string; mtu: number }>();
    manager.connectHandler = () => connectDeferred.promise;
    const controller = new AbortController();
    const pending = transport.connect(device, controller.signal);
    await flushAsync();
    expect(manager.connectCalls).toHaveLength(1);
    controller.abort();
    const outcome = await pending;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('aborted');
    expect(manager.cancelCalls.length).toBeGreaterThanOrEqual(1);
    const cancelsAfterAbort = manager.cancelCalls.length;

    connectDeferred.resolve({ id: device.id, mtu: 23 });
    await flushAsync();
    expect(manager.cancelCalls.length).toBeGreaterThanOrEqual(cancelsAfterAbort);
    expect(manager.discoverCalls).toEqual([]);
    expect(manager.monitorRecords).toEqual([]);
    expect(manager.disconnectRecords).toEqual([]);
  });

  it('fences disconnect callbacks and late monitor callbacks from older generations', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const first = await connectOk(transport, device);
    const oldDisconnect = manager.disconnectRecords[0];
    const oldMonitor = manager.monitorRecords[0];
    expect(oldDisconnect).toBeDefined();
    expect(oldMonitor).toBeDefined();
    await first.disconnect();
    expect(manager.cancelCalls).toEqual([device.id]);
    await first.disconnect();
    expect(manager.cancelCalls).toEqual([device.id]);

    const second = await connectOk(transport, device);
    expect(second.generation).toBe(2);
    const notifications: GattNotification[] = [];
    second.onNotification((notification) => notifications.push(notification));
    oldDisconnect?.listener({ message: 'late disconnect' }, { id: device.id });
    oldMonitor?.listener(null, {
      uuid: BLE_PLX_UUIDS.g2Notify,
      serviceUUID: BLE_PLX_UUIDS.g2Service,
      value: encodeBase64(Uint8Array.of(0xff)),
    });
    await flushAsync();
    expect(second.connected).toBe(true);
    expect(notifications).toEqual([]);
    const write = await second.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(5));
    expect(write.ok).toBe(true);

    const newDisconnect = manager.disconnectRecords[1];
    await second.disconnect();
    expect(manager.cancelCalls).toEqual([device.id, device.id]);
    newDisconnect?.listener({ message: 'late after disconnect' }, { id: device.id });
    await flushAsync();
    expect(manager.cancelCalls).toEqual([device.id, device.id]);
  });

  it('aborts permission waits on dispose and performs no work after dispose', async () => {
    const { manager, platform, transport } = setup();
    const permissionDeferred = createDeferred<ReturnType<typeof okOutcome<void>>>();
    platform.permissionHandler = async () => await permissionDeferred.promise;
    const pendingConnect = transport.connect(g2Device(), new AbortController().signal);
    await flushAsync();
    expect(platform.permissionCalls).toBe(1);
    await transport.dispose();
    const outcome = await pendingConnect;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('transport_disposed');
    permissionDeferred.resolve(okOutcome(undefined));
    await flushAsync();
    expect(manager.connectCalls).toEqual([]);
    expect(manager.destroyCalls).toBe(1);

    const afterDispose = await transport.connect(g2Device(), new AbortController().signal);
    expect(afterDispose.ok).toBe(false);
    if (!afterDispose.ok) expect(afterDispose.error.code).toBe('transport_disposed');

    const iterator = transport.scan(new AbortController().signal);
    const scanError = await iterator.next().then(
      () => null,
      (error: unknown) => error,
    );
    expect(scanError).toBeInstanceOf(BleTransportError);
    if (scanError instanceof BleTransportError) {
      expect(scanError.code).toBe('transport_disposed');
    }
    expect(manager.startScanCalls).toEqual([]);
  });

  it('disposes active connections, scans, and manager with bounded cleanup', async () => {
    const { manager, transport } = setup();
    const device = g2LeftDevice();
    manager.setDevice(device.id, g2Services());
    const connection = await connectOk(transport, device);
    const iterator = transport.scan(new AbortController().signal);
    const next = iterator.next();
    await flushAsync();
    expect(manager.startScanCalls).toHaveLength(1);
    await transport.dispose();
    expect(connection.connected).toBe(false);
    expect(manager.cancelCalls).toEqual([device.id]);
    expect(manager.stopScanCalls).toBe(1);
    expect(manager.monitorRecords.every((record) => record.subscription.removed === 1)).toBe(
      true,
    );
    expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    expect(manager.destroyCalls).toBe(1);
    const done = await next;
    expect(done.done).toBe(true);
  });

  it('aborts in-flight discovery on abort and removes the disconnect listener', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const discoverDeferred = createDeferred<{ id: string; mtu: number }>();
    manager.discoverHandler = () => discoverDeferred.promise;
    const controller = new AbortController();
    const pending = transport.connect(device, controller.signal);
    await flushAsync();
    expect(manager.discoverCalls).toEqual([device.id]);
    expect(manager.disconnectRecords).toHaveLength(1);
    controller.abort();
    const outcome = await pending;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('aborted');
    expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    expect(manager.monitorRecords).toEqual([]);
    expect(manager.cancelCalls).toContain(device.id);
  });

  it('fails connect on remote disconnect during setup and cleans up', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const discoverDeferred = createDeferred<{ id: string; mtu: number }>();
    manager.discoverHandler = () => discoverDeferred.promise;
    const pending = transport.connect(device, new AbortController().signal);
    await flushAsync();
    expect(manager.disconnectRecords).toHaveLength(1);
    manager.disconnectRecords[0]?.listener({ message: 'remote disconnect' }, { id: device.id });
    const outcome = await pending;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('disconnected');
    expect(manager.disconnectRecords[0]?.subscription.removed).toBe(1);
    expect(manager.monitorRecords).toEqual([]);
  });

  it('reports a dropped ready link once and allows it to reconnect', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const first = await connectOk(transport, device);
    const onDisconnected = vi.fn();
    first.onDisconnected?.(onDisconnected);

    const nativeDisconnect = manager.disconnectRecords[0];
    nativeDisconnect?.listener({ message: 'remote disconnect' }, { id: device.id });
    nativeDisconnect?.listener({ message: 'duplicate disconnect' }, { id: device.id });
    expect(first.connected).toBe(false);
    expect(onDisconnected).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ code: 'disconnected', message: 'remote disconnect' }),
    );

    const second = await connectOk(transport, device);
    expect(second.connected).toBe(true);
    expect(second.generation).toBeGreaterThan(first.generation);
  });

  it('ignores a late disconnect result from an older generation', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const first = await connectOk(transport, device);
    const cancelDeferred = createDeferred<unknown>();
    manager.cancelHandler = () => cancelDeferred.promise;
    const disconnecting = first.disconnect();
    await flushAsync();
    const second = await connectOk(transport, device);
    expect(second.generation).toBeGreaterThan(first.generation);
    expect(second.connected).toBe(true);
    cancelDeferred.resolve(undefined);
    await disconnecting;
    await flushAsync();
    expect(second.connected).toBe(true);
    const write = await second.write(BLE_PLX_UUIDS.g2Write, Uint8Array.of(6));
    expect(write.ok).toBe(true);
    await second.disconnect();
  });

  it('maps monitor notification errors to ble error codes and ignores malformed base64', async () => {
    const { manager, transport } = setup();
    const device = g2Device();
    manager.setDevice(device.id, g2Services());
    const connection = await connectOk(transport, device);
    const record = manager.monitorRecords[0];
    const notifications: GattNotification[] = [];
    connection.onNotification((notification) => notifications.push(notification));
    record?.listener(null, {
      uuid: BLE_PLX_UUIDS.g2Notify,
      serviceUUID: BLE_PLX_UUIDS.g2Service,
      value: 'not-valid-base64!!!',
    });
    expect(notifications).toEqual([]);
    record?.listener(null, {
      uuid: BLE_PLX_UUIDS.g2Notify,
      serviceUUID: BLE_PLX_UUIDS.g2Service,
      value: null,
    });
    expect(notifications).toEqual([]);
    await connection.disconnect();
  });
});

describe('BlePlx base64 helpers', () => {
  it('round-trips binary data and matches standard base64 vectors', async () => {
    expect(encodeBase64(Uint8Array.of())).toBe('');
    expect(encodeBase64(Uint8Array.of(0, 1, 2, 3, 4))).toBe('AAECAwQ=');
    expect(encodeBase64(Uint8Array.from([104, 101, 108, 108, 111]))).toBe('aGVsbG8=');
    const allBytes = Uint8Array.from({ length: 256 }, (_, index) => index);
    expect(Array.from(decodeBase64(encodeBase64(allBytes)))).toEqual(Array.from(allBytes));
    expect(() => decodeBase64('!!!')).toThrow();
    expect(() => decodeBase64('A===')).toThrow();
  });
});
