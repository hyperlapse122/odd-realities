import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DevCfgCmd,
  DevCfgProto,
  DeviceKind,
  G2FrameCodec,
  G2Reassembler,
  G2Sid,
  G2SettingProto,
  RingProtocol,
  type G2Message,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';
import {
  CompanionSession,
  createFixedClock,
  g2AuthText,
  g2BindingState,
  g2SettingsText,
  g2TimeSyncText,
  r1BindingText,
  r1OsBondText,
  r1PairText,
  r1TimeSyncText,
  errorStateText,
  backendText,
  executesFirmwareText,
  linkStateText,
  lastLogText,
  type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { AppError, GattConnection, Outcome, ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  ANDROID_CAPABILITIES,
  DEFAULT_DEVICES,
  FakeConnection,
  FakeTransport,
  IOS_CAPABILITIES,
  RENODE_CAPABILITIES,
  EMULATOR_CAPABILITIES,
  flushMicrotasks,
} from './fake-transport';
import { waitFor } from '../support/wait';

const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);
const FIXED_UNIX_SEC = Math.floor(FIXED_EPOCH_MS / 1000);
const INDIA_OFFSET_MINUTES = 330;

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function createSession(
  transport: FakeTransport | null,
  options: { readonly timeoutMs?: number; readonly withFixedClock?: boolean } = {},
): CompanionSession {
  const session = new CompanionSession({
    ...(transport !== null ? { transport } : {}),
    ...(transport === null ? { configError: 'Invalid emulator configuration' } : {}),
    clock: createFixedClock(FIXED_EPOCH_MS, INDIA_OFFSET_MINUTES),
    secrets: ['super-secret-token'],
    ...(options.timeoutMs !== undefined ? { notificationTimeoutMs: options.timeoutMs } : {}),
  });
  cleanups.push(() => session.dispose());
  return session;
}

function createTransport(options: ConstructorParameters<typeof FakeTransport>[0] = {}): FakeTransport {
  const transport = new FakeTransport(options);
  cleanups.push(() => transport.dispose());
  return transport;
}

function logLabels(snapshot: CompanionSnapshot): string[] {
  return snapshot.logs.map((entry) => entry.label);
}

function deviceFor(role: 'g2_r' | 'g2_l' | 'r1', overrides: Partial<ScannedDevice> = {}): ScannedDevice {
  const base = DEFAULT_DEVICES.find((device) => device.role === role);
  if (base === undefined) throw new Error(`missing device ${role}`);
  return { ...base, ...overrides };
}

function decodeG2Writes(connection: FakeConnection): G2Message[] {
  const reassembler = new G2Reassembler();
  const messages: G2Message[] = [];
  for (const write of connection.writes) {
    if (write.characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) continue;
    const decoded = G2FrameCodec.decode(write.data);
    if (decoded === null) continue;
    const message = reassembler.feed(write.data);
    if (message !== null) messages.push(message);
  }
  return messages;
}

describe('companion session with fake transport', () => {
  it('clears discovered services after subscription failure and records the retry', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    transport.connectionMutator = (connection) => {
      Object.assign(connection, { discoveredGatt: [{ uuid: '180f', characteristics: ['2a19'] }] });
      connection.subscribe = async () => ({ ok: false, error: { code: 'subscribe_failed', message: 'failed', retryable: true } });
    };
    await session.connectToDevice('g2_l', deviceFor('g2_l'));
    expect(session.getSnapshot().g2.left).toMatchObject({ phase: 'error', connected: false, generation: null, mtu: null, discoveredGatt: null });
    transport.connectionMutator = (connection) => {
      Object.assign(connection, { discoveredGatt: [{ uuid: '180a', characteristics: ['2a29'] }] });
    };
    await session.retry('g2_l');
    expect(session.getSnapshot().g2.left).toMatchObject({
      phase: 'ready', generation: 2, discoveredGatt: [{ uuid: '180a', characteristics: ['2a29'] }],
    });
    await session.disconnect('g2_l');
    expect(session.getSnapshot().g2.left.discoveredGatt).toBeNull();
  });

  it('ignores a late subscription failure after a newer connection is requested', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    let completeOld!: (result: Outcome<void>) => void;
    const oldSubscription = new Promise<Outcome<void>>((resolve) => { completeOld = resolve; });
    let first = true;
    transport.connectionMutator = (connection) => {
      if (first) {
        first = false;
        Object.assign(connection, { discoveredGatt: [{ uuid: '180f', characteristics: ['2a19'] }] });
        connection.subscribe = () => oldSubscription;
      } else {
        Object.assign(connection, { discoveredGatt: [{ uuid: '180a', characteristics: ['2a29'] }] });
      }
    };
    const oldAttempt = session.connectToDevice('g2_l', deviceFor('g2_l'));
    await waitFor(() => session.getSnapshot().g2.left.phase === 'subscribing');
    const newAttempt = session.connectToDevice('g2_l', deviceFor('g2_l'));
    completeOld({ ok: false, error: { code: 'subscribe_failed', message: 'late', retryable: true } });
    await oldAttempt;
    await newAttempt;
    expect(session.getSnapshot().g2.left).toMatchObject({
      phase: 'ready', generation: 2, discoveredGatt: [{ uuid: '180a', characteristics: ['2a29'] }],
    });
  });

  it('scans deterministically, connects G2 right/left, authenticates, pairs R1 and syncs time from the injected clock', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    let listenerCalls = 0;
    const unsubscribe = session.subscribe(() => {
      listenerCalls += 1;
    });
    cleanups.push(unsubscribe);

    expect(session.getSnapshot().backend).toBe('renode');
    expect(session.getSnapshot().executesFirmware).toBe(true);
    expect(backendText(session.getSnapshot())).toBe('Backend: renode');
    expect(executesFirmwareText(session.getSnapshot())).toBe('Executes firmware: true');

    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    expect(session.getSnapshot().scan.status).toBe('scanning');
    session.stopScan();
    await waitFor(() => session.getSnapshot().scan.status === 'idle');
    expect(session.getSnapshot().scan.devices.map((device) => device.role)).toEqual(['g2_r', 'g2_l', 'r1']);

    const g2Right = session.connectToDevice('g2_r');
    await g2Right;
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.right.connected).toBe(true);
    expect(snapshot.g2.right.generation).toBe(1);
    expect(snapshot.g2.right.mtu).toBe(247);
    expect(g2AuthText(snapshot)).toBe('G2 auth: authenticated');
    expect(g2TimeSyncText(snapshot)).toContain('G2 time sync: synced');
    expect(snapshot.g2.timeSync.unixSec).toBe(FIXED_UNIX_SEC);
    expect(snapshot.g2.timeSync.timezoneQuarterHours).toBe(INDIA_OFFSET_MINUTES / 15);
    expect(snapshot.g2.settings.brightness).toBe(60);
    expect(snapshot.g2.settings.silentMode).toBe(false);
    expect(snapshot.g2.settings.wearDetection).toBe(true);
    expect(snapshot.g2.settings.battery).toBe(82);
    expect(snapshot.g2.settings.firmwareLeft).toBe('2.5.0.14');
    expect(g2SettingsText(snapshot.g2.settings)).toBe('Brightness: 60 · Silent: off · Wear: on');
    expect(errorStateText(snapshot)).toBe('Error state: none');
    expect(lastLogText(snapshot)).toContain('Last log: G2_');

    const rightConnection = transport.connections[0];
    if (rightConnection === undefined) throw new Error('missing G2 right connection');
    expect(rightConnection.subscribed).toEqual([GATT_UUIDS.G2_CONTROL_NOTIFY, GATT_UUIDS.G2_FILE_NOTIFY]);
    expect(rightConnection.g2TimeSync).toEqual({
      unixSec: FIXED_UNIX_SEC,
      timezone: INDIA_OFFSET_MINUTES / 15,
    });

    const messages = decodeG2Writes(rightConnection);
    const devCfg = messages
      .filter((message) => message.serviceId === G2Sid.UX_DEVICE_SETTINGS)
      .map((message) => DevCfgProto.parse(message.payload));
    const auth = devCfg.find((event) => event.commandId === DevCfgCmd.AUTH);
    expect(auth?.authMgr).toEqual({
      secAuth: true,
      phoneType: DeviceKind.PHONE_ANDROID,
      result: 0,
    });
    const pipe = devCfg.find((event) => event.commandId === DevCfgCmd.PIPE_ROLE_CHANGE);
    expect(pipe?.roleChange?.asCmdRole).toBe(1);
    const timeSync = devCfg.find((event) => event.commandId === DevCfgCmd.TIME_SYNC);
    expect(timeSync?.timeSync).toEqual({
      timestamp: BigInt(FIXED_UNIX_SEC),
      timezone: BigInt(INDIA_OFFSET_MINUTES / 15),
      result: 0,
    });
    const labels = logLabels(snapshot);
    expect(labels).toEqual(expect.arrayContaining([
      'G2_AUTH_TX',
      'G2_AUTH_RX',
      'G2_PIPE_ROLE_TX',
      'G2_PIPE_ROLE_RX',
      'G2_TIME_SYNC_TX',
      'G2_TIME_SYNC_RX',
      'G2_CFG_REQUEST_TX',
      'G2_CFG_REPORT_RX',
    ]));
    const authTxLog = snapshot.logs.find((entry) => entry.label === 'G2_AUTH_TX');
    expect(authTxLog?.hex).toBe('[redacted]');
    expect(authTxLog?.redacted).toBe(true);
    expect(JSON.stringify(snapshot.logs)).not.toContain('super-secret-token');
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(Object.isFrozen(snapshot.g2)).toBe(true);

    await session.connectToDevice('g2_l');
    snapshot = session.getSnapshot();
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(snapshot.g2.left.generation).toBe(1);
    expect(snapshot.g2.left.mtu).toBe(247);
    expect(linkStateText(snapshot.g2.left)).toContain('G2 left: ready');
    expect(snapshot.g2.right.phase).toBe('ready');
    const leftConnection = transport.connections[1];
    expect(leftConnection?.subscribed).toEqual([
      GATT_UUIDS.G2_CONTROL_NOTIFY,
      GATT_UUIDS.G2_RENDER_NOTIFY,
    ]);

    await session.connectToDevice('r1');
    snapshot = session.getSnapshot();
    expect(snapshot.r1.link.phase).toBe('ready');
    expect(snapshot.r1.link.generation).toBe(1);
    expect(r1PairText(snapshot)).toBe('R1 pair: paired');
    expect(r1TimeSyncText(snapshot)).toContain('R1 time sync: synced');
    expect(snapshot.r1.timeSync.unixSec).toBe(FIXED_UNIX_SEC);
    expect(snapshot.r1.timeSync.timezoneHours).toBe(Math.trunc(INDIA_OFFSET_MINUTES / 60));
    expect(snapshot.r1.osBond.status).toBe('skipped');
    expect(r1OsBondText(snapshot)).toContain('not used');
    expect(snapshot.r1.g2Binding.available).toBe(false);
    expect(r1BindingText(snapshot)).toBe('R1 to G2 binding: available (Modeled ring binding ready)');
    expect(errorStateText(snapshot)).toBe('Error state: none');
    const r1Connection = transport.connections[2];
    if (r1Connection === undefined) throw new Error('missing R1 connection');
    expect(r1Connection.paired).toBe(true);
    expect(r1Connection.r1TimeSync).toEqual({
      unixSec: FIXED_UNIX_SEC,
      timezoneHours: Math.trunc(INDIA_OFFSET_MINUTES / 60),
    });
    const ringWrites = r1Connection.writes
      .filter((write) => write.characteristic.toLowerCase() === GATT_UUIDS.R1_MAIN_WRITE.toLowerCase())
      .map((write) => RingProtocol.decode(write.data));
    expect(ringWrites.map((packet) => packet?.subOrdinal)).toEqual([7, 4]);
    expect(ringWrites.every((packet) => packet?.variant === 'firmware')).toBe(true);
    const pairTx = snapshot.logs.find((entry) => entry.label === 'R1_PAIR_AUTH_TX');
    expect(pairTx?.hex).toBe('[redacted]');
    expect(logLabels(snapshot)).toEqual(expect.arrayContaining([
      'R1_PAIR_AUTH_TX',
      'R1_PAIR_AUTH_RX',
      'R1_TIME_SYNC_TX',
      'R1_TIME_SYNC_RX',
    ]));

    const beforeCommands = session.getSnapshot();
    await session.sendG2Brightness(80);
    await session.toggleG2SilentMode();
    await session.toggleG2WearDetection();
    await session.sendG2TimeSync();
    await session.syncR1Time();
    snapshot = session.getSnapshot();
    expect(rightConnection.brightness).toBe(80);
    expect(rightConnection.silentMode).toBe(true);
    expect(rightConnection.wearDetection).toBe(false);
    expect(snapshot.g2.settings.brightness).toBe(80);
    expect(snapshot.g2.settings.silentMode).toBe(true);
    expect(snapshot.g2.settings.wearDetection).toBe(false);
    expect(g2SettingsText(snapshot.g2.settings)).toBe('Brightness: 80 · Silent: on · Wear: off');
    expect(snapshot.g2.timeSync.status).toBe('ok');
    expect(snapshot.r1.timeSync.status).toBe('ok');
    expect(snapshot.g2.settings.lastAck?.ok).toBe(true);
    expect(logLabels(snapshot)).toEqual(expect.arrayContaining([
      'G2_BRIGHTNESS_TX',
      'G2_SILENT_TX',
      'G2_WEAR_TX',
      'G2_SETTING_ACK_RX',
      'R1_TIME_SYNC_TX',
      'R1_TIME_SYNC_RX',
    ]));
    const settingWrites = decodeG2Writes(rightConnection)
      .filter((message) => message.serviceId === G2Sid.UI_SETTING)
      .map((message) => G2SettingProto.parse(message.payload))
      .filter((event) => event.info !== null);
    expect(settingWrites).toHaveLength(3);
    expect(settingWrites[0]?.info?.brightnessLevel).toBe(80);
    expect(settingWrites[1]?.info?.silentMode).toBe(1);
    expect(settingWrites[2]?.info?.wearDetection).toBe(0);
    expect(beforeCommands.g2.settings.brightness).toBe(60);
    expect(beforeCommands).not.toBe(snapshot);
    expect(listenerCalls).toBeGreaterThan(5);
  });

  it('publishes notification state synchronously and reports malformed frames in errorState', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();
    await session.connectToDevice('g2_r');
    const connection = transport.lastConnection();
    expect(errorStateText(session.getSnapshot())).toBe('Error state: none');

    let notifications = 0;
    const unsubscribe = session.subscribe(() => {
      notifications += 1;
    });
    cleanups.push(unsubscribe);
    connection.emit(GATT_UUIDS.G2_CONTROL_NOTIFY, Uint8Array.of(0x00, 0x01));
    const snapshot = session.getSnapshot();
    expect(notifications).toBe(1);
    expect(snapshot.errorState?.code).toBe('g2_frame_parse');
    expect(snapshot.logs[0]?.label).toBe('G2_FRAME_UNPARSEABLE');
    expect(errorStateText(snapshot)).toContain('Error state: g2_frame_parse');

    connection.emitAsyncAuthNotification();
    expect(session.getSnapshot().logs[0]?.label).toBe('G2_AUTH_RX');
  });

  it('ignores late notifications from a replaced generation visibly and deterministically', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();
    await session.connectToDevice('g2_r');
    const oldConnection = transport.lastConnection();
    const oldListener = oldConnection.unsubscribedListeners[0];
    if (oldListener === undefined) throw new Error('missing old listener');

    await session.connectToDevice('g2_r');
    const newConnection = transport.lastConnection();
    expect(newConnection).not.toBe(oldConnection);
    expect(newConnection.generation).toBe(2);
    expect(session.getSnapshot().g2.right.generation).toBe(2);
    expect(oldConnection.disconnectCalls).toBeGreaterThanOrEqual(1);

    const before = session.getSnapshot();
    const authLog = before.logs.find((entry) => entry.label === 'G2_AUTH_TX');
    if (authLog === undefined) throw new Error('missing auth log');
    const frame = G2FrameCodec.encode(
      G2Sid.UX_DEVICE_SETTINGS,
      DevCfgProto.packageWith(
        DevCfgCmd.AUTH,
        0x77,
        DevCfgCmd.FIELD_AUTH,
        DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID, 0),
      ),
      9,
      true,
      2,
      1,
      247,
      true,
    )[0];
    if (frame === undefined) throw new Error('missing frame');

    oldConnection.emitToListener(oldListener, frame);
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.right.generation).toBe(2);
    expect(snapshot.g2.right.ignoredNotifications).toBe(1);
    expect(snapshot.logs[0]?.label).toBe('LATE_NOTIFICATION_IGNORED');
    expect(snapshot.logs[0]?.summary).toContain('generation 1');
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.auth.result).toBe(0);

    oldConnection.emitToListener(oldListener, frame);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.ignoredNotifications).toBe(2);
    expect(snapshot.g2.auth.result).toBe(0);
    expect(snapshot.errorState).toBeNull();
  });

  it('fences a late connect result after disconnect and tears down the late connection', async () => {
    class LateConnectTransport extends FakeTransport {
      gate: { resolve: () => void; promise: Promise<void> } = (() => {
        let resolveFn: () => void = () => {};
        const promise = new Promise<void>((resolve) => {
          resolveFn = resolve;
        });
        return { resolve: resolveFn, promise };
      })();

      override async connect(device: ScannedDevice, _signal: AbortSignal): Promise<Outcome<GattConnection>> {
        await this.gate.promise;
        return super.connect(device, new AbortController().signal);
      }
    }
    const transport = new LateConnectTransport();
    cleanups.push(() => transport.dispose());
    const session = createSession(transport);
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();
    const connecting = session.connectToDevice('g2_r');
    await flushMicrotasks();
    await session.disconnect('g2_r');
    transport.gate.resolve();
    await connecting;
    const snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('disconnected');
    expect(snapshot.g2.settings.firmwareLeft).toBeNull();
    expect(snapshot.g2.settings.firmwareRight).toBeNull();
    expect(snapshot.g2.right.connected).toBe(false);
    expect(snapshot.g2.right.generation).toBeNull();
    expect(snapshot.logs.some((entry) => entry.label === 'LATE_RESULT_IGNORED')).toBe(true);
    expect(transport.connections).toHaveLength(1);
    expect(transport.connections[0]?.disconnectCalls).toBeGreaterThanOrEqual(1);
  });

  it('updates errorState for failed results and retries independently', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();

    const mtuError: AppError = { code: 'mtu_failed', message: 'MTU request rejected', retryable: true };
    let failFirstMtu = true;
    transport.connectionMutator = (connection) => {
      if (!failFirstMtu) return;
      failFirstMtu = false;
      Object.assign(connection, { discoveredGatt: [{ uuid: '180f', characteristics: ['2a19'] }] });
      connection.requestMtu = async () => ({ ok: false, error: mtuError });
    };
    await session.connectToDevice('g2_r');
    transport.connectionMutator = null;
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('error');
    expect(snapshot.g2.right.connected).toBe(false);
    expect(snapshot.g2.right.generation).toBeNull();
    expect(snapshot.g2.right.mtu).toBeNull();
    expect(snapshot.g2.right.discoveredGatt).toBeNull();
    expect(snapshot.errorState?.code).toBe('mtu_failed');
    expect(snapshot.logs[0]?.label).toBe('MTU_FAILED');

    transport.connectionMutator = (connection) => {
      Object.assign(connection, { discoveredGatt: [{ uuid: '180a', characteristics: ['2a29'] }] });
    };
    await session.retry('g2_r');
    transport.connectionMutator = null;
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.errorState).toBeNull();
    expect(snapshot.g2.right.generation).toBe(2);
    expect(snapshot.g2.right.discoveredGatt).toEqual([{ uuid: '180a', characteristics: ['2a29'] }]);

    await session.disconnect('g2_r');
    expect(session.getSnapshot().g2.right.discoveredGatt).toBeNull();
    transport.connectionMutator = (connection) => {
      connection.authResult = 1;
    };
    await session.connectToDevice('g2_r');
    transport.connectionMutator = null;
    const rightConnection = transport.lastConnection();
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('error');
    expect(snapshot.g2.right.connected).toBe(true);
    expect(snapshot.g2.auth.status).toBe('failed');
    expect(snapshot.errorState?.code).toBe('g2_auth_rejected');
    rightConnection.authResult = 0;
    await session.retryG2Auth();
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.errorState).toBeNull();

    rightConnection.rejectSettingNext = true;
    await session.sendG2Brightness(77);
    snapshot = session.getSnapshot();
    expect(snapshot.errorState?.code).toBe('g2_setting_rejected');
    expect(snapshot.g2.settings.brightness).toBe(60);
    expect(snapshot.g2.settings.lastAck?.ok).toBe(false);
    await session.sendG2Brightness(78);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.brightness).toBe(78);
    expect(snapshot.errorState).toBeNull();
  });

  it('recovers a cached Renode settings read with a fresh magic on the same connection', async () => {
    const transport = createTransport({
      capabilities: EMULATOR_CAPABILITIES,
    });
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const session = createSession(transport, { timeoutMs: 30 });
    random.mockRestore();
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();
    let reads: number[] = [];
    transport.connectionMutator = (connection) => {
      connection.dropNextSettingRead = true;
      reads = connection.settingReads;
    };
    await session.connectToDevice('g2_r');
    expect(reads).toHaveLength(2);
    expect(reads[0]).toBeGreaterThan(127);
    expect(reads[1]).not.toBe(reads[0]);
    expect(session.getSnapshot().g2.right.ready).toBe(true);
  });

  it('times out unacknowledged G2 auth attempts and recovers on retry', async () => {
    const transport = createTransport();
    const session = createSession(transport, { timeoutMs: 25 });
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();
    transport.connectionMutator = (connection) => {
      connection.suppressResponses = true;
    };
    await session.connectToDevice('g2_r');
    transport.connectionMutator = null;
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('error');
    expect(snapshot.g2.auth.status).toBe('failed');
    expect(snapshot.errorState?.code).toBe('timeout');
    const attempts = snapshot.logs.filter((entry) => entry.label === 'G2_AUTH_ATTEMPT');
    expect(attempts).toHaveLength(3);

    transport.lastConnection().suppressResponses = false;
    await session.retryG2Auth();
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.errorState).toBeNull();
  });

  it('uses EvenBond only on Android hardware and keeps iOS binding unavailable', async () => {
    const iosDevices: ScannedDevice[] = [
      deviceFor('g2_r', { id: 'IOS-UUID-G2R', address: null }),
      deviceFor('g2_l', { id: 'IOS-UUID-G2L', address: null }),
      deviceFor('r1', { id: 'IOS-UUID-R1', address: null }),
    ];
    const iosTransport = createTransport({ capabilities: IOS_CAPABILITIES, devices: iosDevices });
    const iosSession = createSession(iosTransport);
    iosSession.startScan();
    await waitFor(() => iosSession.getSnapshot().scan.devices.length === 3);
    iosSession.stopScan();
    await iosSession.connectToDevice('r1');
    let snapshot = iosSession.getSnapshot();
    expect(iosTransport.bondCalls).toHaveLength(0);
    expect(snapshot.r1.osBond.status).toBe('skipped');
    expect(snapshot.r1.osBond.supported).toBe(false);
    expect(r1OsBondText(snapshot)).toContain('iOS');
    expect(snapshot.r1.g2Binding.available).toBe(false);
    expect(snapshot.r1.g2Binding.detail).toContain('UUID');
    expect(r1BindingText(snapshot)).toContain('unavailable');
    expect(snapshot.backend).toBe('hardware');
    expect(snapshot.executesFirmware).toBe(false);
    expect(snapshot.errorState).toBeNull();
    expect(snapshot.r1.link.phase).toBe('ready');
    expect(g2BindingState(IOS_CAPABILITIES).available).toBe(false);

    const androidTransport = createTransport({ capabilities: ANDROID_CAPABILITIES });
    const androidSession = createSession(androidTransport);
    androidSession.startScan();
    await waitFor(() => androidSession.getSnapshot().scan.devices.length === 3);
    androidSession.stopScan();
    await androidSession.connectToDevice('r1');
    snapshot = androidSession.getSnapshot();
    expect(androidTransport.bondCalls).toHaveLength(1);
    expect(androidTransport.bondCalls[0]?.address).toBe('02:45:76:00:01:01');
    expect(snapshot.r1.osBond.status).toBe('bonded');
    expect(snapshot.r1.link.phase).toBe('ready');
    expect(r1OsBondText(snapshot)).toContain('bonded');
    expect(androidTransport.lastConnection().paired).toBe(true);
    expect(snapshot.errorState).toBeNull();

    const failingTransport = createTransport({
      capabilities: ANDROID_CAPABILITIES,
      bondResult: { ok: false, error: { code: 'bond_timeout', message: 'Bond timed out', retryable: true } },
    });
    const failingSession = createSession(failingTransport);
    failingSession.startScan();
    await waitFor(() => failingSession.getSnapshot().scan.devices.length === 3);
    failingSession.stopScan();
    await failingSession.connectToDevice('r1');
    snapshot = failingSession.getSnapshot();
    expect(snapshot.r1.osBond.status).toBe('failed');
    expect(snapshot.errorState?.code).toBe('bond_timeout');
    expect(r1OsBondText(snapshot)).toContain('failed');
    expect(snapshot.r1.pair.status).toBe('ok');
  });

  it('runs simultaneous per-role operations and keeps disconnects independent', async () => {
    const transport = createTransport({ capabilities: ANDROID_CAPABILITIES });
    const session = createSession(transport);
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();

    await Promise.all([
      session.connectToDevice('g2_r'),
      session.connectToDevice('g2_l'),
      session.connectToDevice('r1'),
    ]);
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(snapshot.r1.link.phase).toBe('ready');
    expect(snapshot.g2.right.generation).toBe(1);
    expect(snapshot.g2.left.generation).toBe(1);
    expect(snapshot.r1.link.generation).toBe(1);

    await Promise.all([
      session.sendG2Brightness(72),
      session.toggleG2SilentMode(),
      session.toggleG2WearDetection(),
      session.syncR1Time(),
    ]);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.brightness).toBe(72);
    expect(snapshot.g2.settings.silentMode).toBe(true);
    expect(snapshot.g2.settings.wearDetection).toBe(false);
    expect(snapshot.errorState).toBeNull();

    await session.disconnect('r1');
    snapshot = session.getSnapshot();
    expect(snapshot.r1.link.phase).toBe('disconnected');
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(snapshot.g2.settings.brightness).toBe(72);

    await session.disconnect('g2_r');
    snapshot = session.getSnapshot();
    expect(snapshot.g2.right.connected).toBe(false);
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(snapshot.g2.settings.brightness).toBe(72);
  });

  it('cancels pending waits on disconnect without overwriting the disconnected state', async () => {
    const transport = createTransport();
    const session = createSession(transport, { timeoutMs: 5_000 });
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();
    await session.connectToDevice('g2_r');
    await session.connectToDevice('g2_l');
    const right = transport.connections[0];
    const left = transport.connections[1];
    if (right === undefined) throw new Error('missing right connection');
    right.suppressResponses = true;
    const pending = session.sendG2TimeSync();
    await flushMicrotasks();
    expect(session.getSnapshot().g2.timeSync.status).toBe('pending');
    await session.disconnect('g2_r');
    await pending;
    const snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('disconnected');
    expect(snapshot.g2.settings.firmwareLeft).toBeNull();
    expect(snapshot.g2.settings.firmwareRight).toBeNull();
    expect(snapshot.g2.right.connected).toBe(false);
    expect(snapshot.g2.timeSync.status).toBe('idle');
    expect(snapshot.errorState).toBeNull();
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(left?.disconnectCalls).toBe(0);
  });

  it('rejects actions and reports config errors without creating hardware fallback', async () => {
    const configErrorSession = createSession(null);
    const snapshot = configErrorSession.getSnapshot();
    expect(snapshot.configError).toContain('Invalid emulator configuration');
    expect(snapshot.backend).toBeNull();
    expect(snapshot.executesFirmware).toBeNull();
    expect(backendText(snapshot)).toBe('Backend: unavailable');
    expect(executesFirmwareText(snapshot)).toBe('Executes firmware: unknown');
    expect(snapshot.logs[0]?.label).toBe('CONFIG_ERROR');
    configErrorSession.startScan();
    expect(configErrorSession.getSnapshot().logs[0]?.label).toBe('SCAN_REJECTED');
    expect(configErrorSession.getSnapshot().errorState?.code).toBe('config_error');

    const transport = createTransport();
    const session = createSession(transport);
    await session.sendG2Brightness(80);
    expect(session.getSnapshot().errorState?.code).toBe('g2_not_ready');
    expect(transport.connections).toHaveLength(0);
  });

  it('disposes links, aborts scan and blocks later connections', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    await session.connectToDevice('g2_r');
    const connection = transport.lastConnection();
    await session.dispose();
    const snapshot = session.getSnapshot();
    expect(snapshot.disposed).toBe(true);
    expect(snapshot.scan.status).toBe('idle');
    expect(snapshot.g2.right.phase).toBe('disconnected');
    expect(snapshot.g2.settings.firmwareLeft).toBeNull();
    expect(snapshot.g2.settings.firmwareRight).toBeNull();
    expect(connection.disconnectCalls).toBeGreaterThanOrEqual(1);
    expect(transport.disposed).toBe(true);
    expect(transport.scanSignals[0]?.aborted).toBe(true);
    await session.connectToDevice('g2_r');
    expect(session.getSnapshot().g2.right.phase).toBe('disconnected');
  });

  it('keeps logs bounded and redacts secrets from transport errors', async () => {
    const transport = createTransport({ capabilities: EMULATOR_CAPABILITIES });
    const session = new CompanionSession({
      transport,
      clock: createFixedClock(FIXED_EPOCH_MS, INDIA_OFFSET_MINUTES),
      secrets: ['super-secret-token', 'token=abc123'],
      logLimit: 8,
    });
    cleanups.push(() => session.dispose());
    session.startScan();
    await waitFor(() => session.getSnapshot().scan.devices.length === 3);
    session.stopScan();
    await session.connectToDevice('g2_r');
    const connection = transport.lastConnection();
    connection.failNextWrite = {
      code: 'write_failed',
      message: 'failed with token=abc123 and super-secret-token',
      retryable: true,
    };
    await session.sendG2TimeSync();
    const snapshot = session.getSnapshot();
    expect(snapshot.logs.length).toBeLessThanOrEqual(8);
    expect(snapshot.errorState?.message).not.toContain('abc123');
    expect(snapshot.errorState?.message).not.toContain('super-secret-token');
    expect(JSON.stringify(snapshot)).not.toContain('abc123');
    expect(JSON.stringify(snapshot)).not.toContain('super-secret-token');
    expect(snapshot.errorState?.code).toBe('write_failed');
  });
});
