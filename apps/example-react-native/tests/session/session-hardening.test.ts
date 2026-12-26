import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DevCfgCmd,
  DevCfgProto,
  DeviceKind,
  G2FrameCodec,
  G2Reassembler,
  G2SettingCommand,
  G2SettingProto,
  G2Sid,
  ProtoWriter,
  RingProtocol,
  RingV2,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';
import {
  CompanionSession,
  createFixedClock,
  canSendG2SettingCommands,
} from '@hyperlapse122/odd-realities-react-native/session';
import {
  DEFAULT_DEVICES,
  FakeConnection,
  FakeTransport,
  flushMicrotasks,
} from './fake-transport';
import { waitFor } from '../support/wait';

const FIXED_EPOCH_MS = Date.UTC(2026, 11, 18, 3, 4, 5);
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

function createTransport(): FakeTransport {
  const transport = new FakeTransport();
  cleanups.push(() => transport.dispose());
  return transport;
}

function createSession(transport: FakeTransport, timeoutMs = 60): CompanionSession {
  const session = new CompanionSession({
    transport,
    clock: createFixedClock(FIXED_EPOCH_MS, 540),
    notificationTimeoutMs: timeoutMs,
  });
  cleanups.push(() => session.dispose());
  return session;
}

async function scan(session: CompanionSession): Promise<void> {
  session.startScan();
  await waitFor(() => session.getSnapshot().scan.devices.length === 3);
  session.stopScan();
}

function deviceFor(role: 'g2_r' | 'g2_l' | 'r1') {
  const device = DEFAULT_DEVICES.find((candidate) => candidate.role === role);
  if (device === undefined) throw new Error(`missing device ${role}`);
  return device;
}

function emitG2Frame(
  connection: FakeConnection,
  serviceId: number,
  payload: Uint8Array,
  syncId = 200,
): void {
  const frames = G2FrameCodec.encode(serviceId, payload, syncId, true, 2, 1, 247, true);
  for (const frame of frames) {
    connection.emit(GATT_UUIDS.G2_CONTROL_NOTIFY, frame);
  }
}

function emitDevCfg(
  connection: FakeConnection,
  commandId: number,
  magic: number,
  field: number,
  body: Uint8Array,
): void {
  emitG2Frame(
    connection,
    G2Sid.UX_DEVICE_SETTINGS,
    DevCfgProto.packageWith(commandId, magic, field, body),
  );
}

function emitHeartbeatReport(connection: FakeConnection, magic: number): void {
  const body = new ProtoWriter();
  body.int64Always(1, 123n);
  body.intAlways(2, 40);
  body.intAlways(3, 55);
  emitDevCfg(connection, DevCfgCmd.HEARTBEAT_REPORT, magic, DevCfgCmd.FIELD_HEARTBEAT_REPORT, body.toByteArray());
}

function emitSettingReport(
  connection: FakeConnection,
  magic: number,
  values: {
    readonly brightness: number;
    readonly silentMode: boolean;
    readonly wearDetection: boolean;
    readonly battery: number;
    readonly firmwareLeft: string;
    readonly firmwareRight: string;
  },
): void {
  const report = new ProtoWriter();
  report.intAlways(1, 1);
  report.intAlways(2, values.brightness);
  report.string(5, values.firmwareLeft);
  report.string(6, values.firmwareRight);
  report.intAlways(10, values.wearDetection ? 1 : 0);
  report.intAlways(12, values.battery);
  report.intAlways(14, values.silentMode ? 1 : 0);
  report.intAlways(18, 0);
  emitG2Frame(
    connection,
    G2Sid.UI_SETTING,
    G2SettingProto.packageWith(
      G2SettingCommand.DEVICE_RECEIVE_REQUEST,
      magic,
      4,
      report.toByteArray(),
    ),
  );
}

function emitSettingAck(
  connection: FakeConnection,
  outerMagic: number,
  packageId: number,
  receiveFlag: number,
): void {
  const respond = new ProtoWriter();
  respond.intAlways(1, packageId);
  respond.intAlways(2, receiveFlag);
  emitG2Frame(
    connection,
    G2Sid.UI_SETTING,
    G2SettingProto.packageWith(
      G2SettingCommand.DEVICE_RESPOND_TO_APP,
      outerMagic,
      6,
      respond.toByteArray(),
    ),
  );
}

function emitR1Raw(connection: FakeConnection, bytes: Uint8Array): void {
  connection.emit(GATT_UUIDS.R1_MAIN_NOTIFY, bytes);
}

function decodeG2Write(
  reassembler: G2Reassembler,
  data: Uint8Array,
): { readonly serviceId: number; readonly payload: Uint8Array } | null {
  const packet = G2FrameCodec.decode(data);
  if (packet === null) return null;
  const message = reassembler.feed(data);
  if (message === null) return null;
  return { serviceId: message.serviceId, payload: message.payload };
}

describe('session correlation and operation bounds', () => {
  it('ignores a wrong-magic G2 DevCfg response and still times out the pending operation', async () => {
    const transport = createTransport();
    const session = createSession(transport, 30);
    await scan(session);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const connection = transport.lastConnection();
    const originalWrite = connection.write.bind(connection);
    const reassembler = new G2Reassembler();
    let requestedMagic: number | null = null;
    let responseMagic: number | null = null;
    connection.suppressResponses = true;
    connection.write = async (characteristic, data, withResponse = false) => {
      const outcome = await originalWrite(characteristic, data, withResponse);
      const message = decodeG2Write(reassembler, data);
      if (message?.serviceId === G2Sid.UX_DEVICE_SETTINGS) {
        const event = DevCfgProto.parse(message.payload);
        if (event.commandId === DevCfgCmd.TIME_SYNC && event.timeSync !== null) {
          requestedMagic = event.magic;
          responseMagic = event.magic >= 255 ? 1 : event.magic + 1;
          emitDevCfg(
            connection,
            DevCfgCmd.TIME_SYNC,
            responseMagic,
            DevCfgCmd.FIELD_TIME_SYNC,
            DevCfgProto.timeSync(event.timeSync.timestamp, event.timeSync.timezone, 0),
          );
        }
      }
      return outcome;
    };

    const pending = session.sendG2TimeSync();
    await flushMicrotasks();
    expect(requestedMagic).not.toBeNull();
    expect(responseMagic).not.toBeNull();
    expect(responseMagic).not.toBe(requestedMagic);
    expect(session.getSnapshot().g2.timeSync.status).toBe('pending');
    await pending;

    const snapshot = session.getSnapshot();
    expect(snapshot.g2.timeSync.status).toBe('failed');
    expect(snapshot.g2.timeSync.error).toContain('Timed out');
    expect(snapshot.errorState?.code).toBe('timeout');
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.timeSync.result).toBeNull();
    expect(
      snapshot.logs.some((entry) =>
        entry.label === 'G2_TIME_SYNC_RX' && entry.summary.includes(`magic=${String(responseMagic)}`),
      ),
    ).toBe(true);
  });

  it('does not let a late AUTH rejection race the retried AUTH attempt', async () => {
    const transport = createTransport();
    const session = createSession(transport, 20);
    let authAttempts = 0;
    let firstMagic: number | null = null;
    transport.connectionMutator = (connection) => {
      const originalWrite = connection.write.bind(connection);
      const reassembler = new G2Reassembler();
      connection.write = async (characteristic, data, withResponse = false) => {
        const message = decodeG2Write(reassembler, data);
        if (message?.serviceId === G2Sid.UX_DEVICE_SETTINGS) {
          const event = DevCfgProto.parse(message.payload);
          if (event.commandId === DevCfgCmd.AUTH) {
            authAttempts += 1;
            if (authAttempts === 1) {
              firstMagic = event.magic;
              connection.suppressResponses = true;
              const outcome = await originalWrite(characteristic, data, withResponse);
              connection.suppressResponses = false;
              return outcome;
            }
            if (authAttempts === 2 && firstMagic !== null) {
              emitDevCfg(
                connection,
                DevCfgCmd.AUTH,
                firstMagic,
                DevCfgCmd.FIELD_AUTH,
                DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID, 9),
              );
            }
          }
        }
        return originalWrite(characteristic, data, withResponse);
      };
    };
    await scan(session);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));

    const snapshot = session.getSnapshot();
    expect(authAttempts).toBe(2);
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.auth.result).toBe(0);
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.errorState).toBeNull();
    expect(
      snapshot.logs.some((entry) =>
        entry.label === 'G2_AUTH_RX' && entry.summary.includes('result=9'),
      ),
    ).toBe(true);
  });

  it('ignores a wrong-magic G2Setting ack and keeps the setting pending until timeout', async () => {
    const transport = createTransport();
    const session = createSession(transport, 30);
    await scan(session);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const connection = transport.lastConnection();
    const originalWrite = connection.write.bind(connection);
    const reassembler = new G2Reassembler();
    connection.suppressResponses = true;
    connection.write = async (characteristic, data, withResponse = false) => {
      const outcome = await originalWrite(characteristic, data, withResponse);
      const message = decodeG2Write(reassembler, data);
      if (message?.serviceId === G2Sid.UI_SETTING) {
        const event = G2SettingProto.parse(message.payload);
        if (event.commandId === G2SettingCommand.DEVICE_RECEIVE_INFO && event.info !== null) {
          const wrongPackageId = event.magic >= 255 ? 1 : event.magic + 1;
          emitSettingAck(connection, wrongPackageId, wrongPackageId, 0);
        }
      }
      return outcome;
    };

    const pending = session.sendG2Brightness(88);
    await flushMicrotasks();
    expect(session.getSnapshot().g2.settings.pending).toBe(true);
    expect(session.getSnapshot().g2.settings.lastAck).toBeNull();
    await pending;

    const snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.pending).toBe(false);
    expect(snapshot.g2.settings.brightness).toBe(60);
    expect(snapshot.g2.settings.lastAck?.ok).toBe(false);
    expect(snapshot.g2.settings.lastAck?.error).toContain('Timed out');
    expect(snapshot.errorState?.code).toBe('timeout');
    expect(snapshot.errorState?.code).not.toBe('g2_setting_rejected');
  });

  it('ignores a wrong-magic G2Setting report during config request and does not publish its settings', async () => {
    const transport = createTransport();
    const session = createSession(transport, 30);
    transport.connectionMutator = (connection) => {
      const originalWrite = connection.write.bind(connection);
      const reassembler = new G2Reassembler();
      connection.write = async (characteristic, data, withResponse = false) => {
        const message = decodeG2Write(reassembler, data);
        if (message?.serviceId === G2Sid.UI_SETTING) {
          const event = G2SettingProto.parse(message.payload);
          if (event.commandId === G2SettingCommand.DEVICE_RECEIVE_REQUEST) {
            connection.suppressResponses = true;
            const outcome = await originalWrite(characteristic, data, withResponse);
            connection.suppressResponses = false;
            const wrongMagic = event.magic >= 255 ? 1 : event.magic + 1;
            emitSettingReport(connection, wrongMagic, {
              brightness: 42,
              silentMode: true,
              wearDetection: false,
              battery: 33,
              firmwareLeft: '9.9.9',
              firmwareRight: '8.8.8',
            });
            return outcome;
          }
        }
        return originalWrite(characteristic, data, withResponse);
      };
    };
    await scan(session);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));

    const snapshot = session.getSnapshot();
    expect(snapshot.g2.right.phase).toBe('error');
    expect(snapshot.errorState?.code).toBe('timeout');
    expect(snapshot.g2.settings.brightness).toBeNull();
    expect(snapshot.g2.settings.battery).toBeNull();
    expect(snapshot.g2.configRequested).toBe(false);
    expect(
      snapshot.logs.some((entry) =>
        entry.label === 'G2_CFG_REPORT_RX' && entry.summary.includes('brightness=42'),
      ),
    ).toBe(true);
  });

  it('ignores wrong-module, wrong-cmd, wrong-sub, wrong-seq and non-ACK R1 responses', async () => {
    const transport = createTransport();
    const session = createSession(transport, 30);
    await scan(session);
    await session.connectToDevice('r1', deviceFor('r1'));
    const connection = transport.lastConnection();
    const originalWrite = connection.write.bind(connection);
    let requestedSeq: number | null = null;
    connection.suppressResponses = true;
    connection.write = async (characteristic, data, withResponse = false) => {
      const outcome = await originalWrite(characteristic, data, withResponse);
      if (characteristic.toLowerCase() === GATT_UUIDS.R1_MAIN_WRITE.toLowerCase()) {
        const packet = RingProtocol.decode(data);
        if (packet?.v2 && packet.cmdOrdinal === 0 && packet.subOrdinal === 4) {
          requestedSeq = packet.seq;
          const seq = packet.seq;
          emitR1Raw(connection, RingProtocol.encodeV2(seq + 1, 0, 0, 4, new Uint8Array(0), 3));
          emitR1Raw(
            connection,
            RingProtocol.encodeV2Raw(
              seq,
              RingV2.moduleWire(RingV2.MOD_HEALTH),
              RingV2.cmdWire(RingV2.CMD_SYSTEM),
              5,
              new Uint8Array(0),
              3,
            ),
          );
          emitR1Raw(
            connection,
            RingProtocol.encodeV2Raw(
              seq,
              RingV2.moduleWire(RingV2.MOD_SYSTEM),
              RingV2.cmdWire(RingV2.CMD_HEART_RATE),
              5,
              new Uint8Array(0),
              3,
            ),
          );
          emitR1Raw(
            connection,
            RingProtocol.encodeV2Raw(
              seq,
              RingV2.moduleWire(RingV2.MOD_SYSTEM),
              RingV2.cmdWire(RingV2.CMD_SYSTEM),
              8,
              new Uint8Array(0),
              3,
            ),
          );
          emitR1Raw(connection, RingProtocol.encodeV2(seq, 0, 0, 4, new Uint8Array(0), 0));
        }
      }
      return outcome;
    };

    const pending = session.syncR1Time();
    await flushMicrotasks();
    expect(requestedSeq).not.toBeNull();
    expect(session.getSnapshot().r1.timeSync.status).toBe('pending');
    await pending;

    const snapshot = session.getSnapshot();
    expect(snapshot.r1.timeSync.status).toBe('failed');
    expect(snapshot.r1.timeSync.error).toContain('Timed out');
    expect(snapshot.errorState?.code).toBe('timeout');
    expect(snapshot.r1.timeSync.status).not.toBe('ok');
  });

  it('delivers a correlated R1 ACK with a rejection status as a rejection rather than a timeout', async () => {
    const transport = createTransport();
    const session = createSession(transport, 30);
    await scan(session);
    await session.connectToDevice('r1', deviceFor('r1'));
    const connection = transport.lastConnection();
    connection.timeAckStatus = 7;
    await session.syncR1Time();

    const snapshot = session.getSnapshot();
    expect(snapshot.r1.timeSync.status).toBe('failed');
    expect(snapshot.r1.timeSync.error).toContain('status 0x7');
    expect(snapshot.errorState?.code).toBe('r1_time_sync_failed');
  });

  it('keeps writes and notification handling working when a traffic observer throws', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    let calls = 0;
    session.observeTraffic(() => {
      calls += 1;
      throw new Error('observer boom');
    });
    await scan(session);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const right = transport.connections.find((connection) => connection.role === 'g2_r');
    if (right === undefined) throw new Error('missing right connection');
    expect(right.writes.length).toBeGreaterThan(0);

    emitDevCfg(
      right,
      DevCfgCmd.AUTH,
      222,
      DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID, 0),
    );
    emitHeartbeatReport(right, 77);
    const snapshot = session.getSnapshot();
    expect(calls).toBeGreaterThan(2);
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.settings.battery).toBe(55);
    expect(
      snapshot.logs.filter((entry) => entry.label === 'TRAFFIC_OBSERVER_ERROR'),
    ).toHaveLength(1);
  });

  it('keeps left-lens logs and shared heartbeats without letting left AUTH own right state', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    await scan(session);
    await Promise.all([
      session.connectToDevice('g2_r', deviceFor('g2_r')),
      session.connectToDevice('g2_l', deviceFor('g2_l')),
    ]);
    const left = transport.connections.find((connection) => connection.role === 'g2_l');
    if (left === undefined) throw new Error('missing left connection');

    emitDevCfg(
      left,
      DevCfgCmd.AUTH,
      222,
      DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID, 9),
    );
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.auth.result).toBe(0);
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.g2.right.ready).toBe(true);
    expect(snapshot.g2.left.phase).toBe('ready');
    expect(snapshot.errorState).toBeNull();
    expect(
      snapshot.logs.some((entry) =>
        entry.tag === 'G2L'
        && entry.label === 'G2_AUTH_RX'
        && entry.summary.includes('result=9'),
      ),
    ).toBe(true);

    emitHeartbeatReport(left, 77);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.battery).toBe(55);
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.errorState).toBeNull();
    expect(
      snapshot.logs.some((entry) =>
        entry.tag === 'G2L' && entry.label === 'G2_HEARTBEAT_REPORT_RX',
      ),
    ).toBe(true);

    emitSettingReport(left, 5, {
      brightness: 42,
      silentMode: true,
      wearDetection: false,
      battery: 33,
      firmwareLeft: '9.9.9',
      firmwareRight: '8.8.8',
    });
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.brightness).toBe(42);
    expect(snapshot.g2.settings.silentMode).toBe(true);
    expect(snapshot.g2.settings.wearDetection).toBe(false);
    expect(snapshot.g2.settings.battery).toBe(33);
    expect(snapshot.g2.settings.firmwareLeft).toBe('9.9.9');
    expect(snapshot.g2.settings.firmwareRight).toBe('8.8.8');
    expect(snapshot.g2.settings.lastAck).toBeNull();
    expect(snapshot.g2.auth.status).toBe('ok');
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.errorState).toBeNull();
    expect(
      snapshot.logs.some((entry) => entry.tag === 'G2L' && entry.label === 'G2_CFG_REPORT_RX'),
    ).toBe(true);
  });

  it('does not let a left-lens setting ACK satisfy or fail a pending right-lens setting', async () => {
    const transport = createTransport();
    const session = createSession(transport, 30);
    await scan(session);
    await Promise.all([
      session.connectToDevice('g2_r', deviceFor('g2_r')),
      session.connectToDevice('g2_l', deviceFor('g2_l')),
    ]);
    const right = transport.connections.find((connection) => connection.role === 'g2_r');
    const left = transport.connections.find((connection) => connection.role === 'g2_l');
    if (right === undefined || left === undefined) throw new Error('missing G2 connections');
    const baselineWrites = right.writes.length;
    right.suppressResponses = true;
    const pending = session.sendG2Brightness(90);
    await flushMicrotasks();
    expect(session.getSnapshot().g2.settings.pending).toBe(true);
    const reassembler = new G2Reassembler();
    let packageId: number | null = null;
    for (const write of right.writes.slice(baselineWrites)) {
      if (write.characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) continue;
      const message = decodeG2Write(reassembler, write.data);
      if (message?.serviceId !== G2Sid.UI_SETTING) continue;
      const event = G2SettingProto.parse(message.payload);
      if (event.commandId === G2SettingCommand.DEVICE_RECEIVE_INFO && event.info !== null) {
        packageId = event.magic;
      }
    }
    expect(packageId).not.toBeNull();
    emitSettingAck(left, 99, packageId ?? 1, 1);
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.pending).toBe(true);
    expect(snapshot.g2.settings.lastAck).toBeNull();
    expect(snapshot.errorState).toBeNull();
    expect(snapshot.g2.settings.brightness).toBe(60);

    await pending;
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.pending).toBe(false);
    expect(snapshot.g2.settings.brightness).toBe(60);
    expect(snapshot.g2.settings.lastAck?.ok).toBe(false);
    expect(snapshot.g2.settings.lastAck?.error).toContain('Timed out');
    expect(snapshot.errorState?.code).toBe('timeout');
    expect(
      snapshot.logs.some((entry) => entry.tag === 'G2L' && entry.label === 'G2_SETTING_ACK_RX'),
    ).toBe(true);
  });

  it('bounds a setting flood visibly and stays operable after disconnect and reconnect', async () => {
    const transport = createTransport();
    const session = createSession(transport, 5_000);
    await scan(session);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const connection = transport.lastConnection();
    connection.suppressResponses = true;
    const baselineWrites = connection.writes.length;
    const operations = Array.from({ length: 64 }, (_, index) =>
      session.sendG2Brightness(2 + (index % 99)),
    );
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.pending).toBe(true);
    expect(canSendG2SettingCommands(snapshot)).toBe(false);
    expect(snapshot.errorState?.code).toBe('operation_busy');
    expect(snapshot.g2.settings.lastAck?.ok).toBe(false);
    const busyLogs = snapshot.logs.filter((entry) => entry.label === 'OPERATION_BUSY');
    expect(busyLogs.length).toBeGreaterThan(0);
    const admitted = operations.length - busyLogs.length;
    expect(admitted).toBeGreaterThan(0);
    expect(admitted).toBeLessThan(64);
    expect(admitted).toBeLessThanOrEqual(4);
    await flushMicrotasks(50);
    expect(connection.writes.length - baselineWrites).toBe(1);

    await session.disconnect('g2_r');
    await Promise.all(operations);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.pending).toBe(false);
    expect(snapshot.g2.right.phase).toBe('disconnected');
    expect(snapshot.errorState).toBeNull();

    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    snapshot = session.getSnapshot();
    expect(canSendG2SettingCommands(snapshot)).toBe(true);
    await session.sendG2Brightness(77);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.brightness).toBe(77);
    expect(snapshot.g2.settings.pending).toBe(false);
    expect(snapshot.g2.settings.lastAck?.ok).toBe(true);
    expect(snapshot.errorState).toBeNull();
  });

  it('clears pending setting state on timeout and keeps settings operable for retry', async () => {
    const transport = createTransport();
    const session = createSession(transport, 30);
    await scan(session);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const connection = transport.lastConnection();
    connection.suppressResponses = true;
    const pending = session.sendG2Brightness(80);
    await flushMicrotasks();
    let snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.pending).toBe(true);
    expect(canSendG2SettingCommands(snapshot)).toBe(false);
    await pending;
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.pending).toBe(false);
    expect(snapshot.g2.right.phase).toBe('ready');
    expect(snapshot.errorState?.code).toBe('timeout');
    expect(snapshot.g2.settings.brightness).toBe(60);
    expect(snapshot.g2.settings.lastAck?.ok).toBe(false);
    expect(canSendG2SettingCommands(snapshot)).toBe(true);

    connection.suppressResponses = false;
    await session.sendG2Brightness(78);
    snapshot = session.getSnapshot();
    expect(snapshot.g2.settings.brightness).toBe(78);
    expect(snapshot.g2.settings.pending).toBe(false);
    expect(snapshot.g2.settings.lastAck?.ok).toBe(true);
    expect(snapshot.errorState).toBeNull();
  });
});

describe('emulator socket recovery', () => {
  it('respects an explicit disconnect while a lost link is being cleared', async () => {
    const transport = createTransport();
    const session = createSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    const unsubscribe = session.subscribe(() => {
      if (session.getSnapshot().g2.right.phase === 'error') {
        unsubscribe();
        void session.disconnect('g2_r');
      }
    });
    await transport.connections[0]!.dropLink({ code: 'socket_closed', retryable: true, message: 'lost' });
    await flushMicrotasks();
    expect(session.getSnapshot().g2.right.phase).toBe('disconnected');
    expect(transport.connections).toHaveLength(1);
  });

  describe('while the bridge is still down', () => {
    afterEach(() => { vi.useRealTimers(); });

    async function lostLink(refusals: number) {
      vi.useFakeTimers();
      const transport = createTransport();
      const session = createSession(transport);
      await session.connectToDevice('g2_r', deviceFor('g2_r'));
      const connect = vi.spyOn(transport, 'connect');
      for (let i = 0; i < refusals; i += 1) {
        connect.mockResolvedValueOnce({
          ok: false,
          error: { code: 'connect_failed', retryable: true, message: 'refused' },
        });
      }
      await transport.connections[0]!.dropLink({ code: 'socket_closed', retryable: true, message: 'lost' });
      return { session, connect, transport };
    }

    it('keeps trying until the link is ready again', async () => {
      const { session, connect } = await lostLink(2);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(session.getSnapshot().g2.right.phase).toBe('ready');
      expect(connect).toHaveBeenCalledTimes(3);
    });

    it('keeps trying when the link drops again before it is ready', async () => {
      const { session, transport } = await lostLink(1);
      const subscribe = vi.spyOn(FakeConnection.prototype, 'subscribe').mockImplementationOnce(async function (this: FakeConnection) {
        await this.dropLink({ code: 'socket_closed', retryable: true, message: 'lost again' });
        return { ok: false, error: { code: 'disconnected', retryable: true, message: 'closed' } };
      });
      await vi.advanceTimersByTimeAsync(20_000);
      subscribe.mockRestore();
      expect(session.getSnapshot().g2.right.phase).toBe('ready');
      expect(transport.connections).toHaveLength(3);
    });

    it('stops and shows the error when the bridge stays down', async () => {
      const { session, connect } = await lostLink(20);
      await vi.advanceTimersByTimeAsync(120_000);
      expect(session.getSnapshot().g2.right.phase).toBe('error');
      expect(connect).toHaveBeenCalledTimes(4);
    });

    it('leaves the role alone once the user disconnects', async () => {
      const { session, connect } = await lostLink(20);
      await vi.advanceTimersByTimeAsync(500);
      await session.disconnect('g2_r');
      await vi.advanceTimersByTimeAsync(120_000);
      expect(session.getSnapshot().g2.right.phase).toBe('disconnected');
      expect(connect).toHaveBeenCalledTimes(1);
    });
  });

  it.each([
    ['connection_closed', true],
    ['disconnected', true],
    ['socket_closed', false],
  ] as const)('does not re-open %s (retryable %s)', async (code, retryable) => {
    const transport = createTransport();
    const session = createSession(transport);
    await session.connectToDevice('g2_r', deviceFor('g2_r'));
    await transport.connections[0]!.dropLink({ code, retryable, message: 'closed' });
    await flushMicrotasks();
    expect(session.getSnapshot().g2.right.phase).toBe('error');
    expect(transport.connections).toHaveLength(1);
  });
});

it.each(['onNotification', 'subscribe', 'requestMtu'] as const)(
  'releases the link when %s throws during setup and allows a retry',
  async (method) => {
    const transport = createTransport();
    const session = createSession(transport);
    const failure = vi.spyOn(FakeConnection.prototype, method).mockImplementationOnce(() => {
      throw new Error('setup failed');
    });
    cleanups.push(() => { failure.mockRestore(); });
    await session.connectToDevice('g2_l', deviceFor('g2_l'));
    expect(transport.connections[0]?.disconnectCalls).toBe(1);
    expect(session.getSnapshot().g2.left).toMatchObject({
      phase: 'error', connected: false, generation: null, error: 'setup failed',
    });
    await session.connectToDevice('g2_l', deviceFor('g2_l'));
    expect(session.getSnapshot().g2.left.ready).toBe(true);
  },
);
