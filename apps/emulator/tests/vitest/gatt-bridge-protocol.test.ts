import { afterEach, describe, expect, it } from 'vitest';
import {
  GATT_DEFAULT_MTU,
  GATT_ERROR_CODES,
  GATT_UUIDS,
  decodeBase64,
  encodeBase64,
  type ConnectionId,
  type ConnectionInfo,
  type ServerMessage,
} from '@hyperlapse122/odd-realities-protocol/transport';
import { DevCfgCmd, DevCfgProto, DeviceKind } from '../../../../packages/protocol/src/g2/g2-proto.ts';
import { G2FrameCodec, G2Reassembler, type G2Message } from '../../../../packages/protocol/src/g2/frame.ts';
import { ProtoWriter } from '../../../../packages/protocol/src/g2/proto.ts';
import { R1DfuProto } from '../../../../packages/protocol/src/dfu/r1-dfu-proto.ts';
import { RingProtocol } from '../../../../packages/protocol/src/ring/ring-protocol.ts';
import { computeEvenCrc32c } from '../../../../packages/protocol/src/byte/crc32.ts';
import { readU16Le, readU32Le } from '../../../../packages/protocol/src/byte/bytes.ts';
import { openEmulator, type Emulator } from '../../src/index.ts';
import { startGattBridge, type GattBridgeOptions, type GattBridgeServer } from '../../src/gatt-bridge.ts';
import { wireWrites } from './wire-writes.ts';
import { awaitingFirmware, DUAL, G2_ONLY, openLeftMic, PAIR, R1_ONLY, speakIntoLeftMic } from './renode.ts';
import { RawGattClient } from '../../src/gatt-client.ts';

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) {
    await close();
  }
});

async function openBridge(options: GattBridgeOptions): Promise<GattBridgeServer> {
  const bridge = await startGattBridge(options);
  cleanup.push(() => bridge.close());
  return bridge;
}

async function openClient(bridge: GattBridgeServer): Promise<RawGattClient> {
  const startup = bridge.startup();
  const client = awaitingFirmware(await RawGattClient.connect(startup.url, startup.token));
  cleanup.push(() => client.close());
  return client;
}

function expectResponse(message: ServerMessage): Extract<ServerMessage, { type: 'response' }> {
  if (message.type !== 'response') throw new Error(`expected response, got ${JSON.stringify(message)}`);
  return message;
}

function expectError(message: ServerMessage, code: string): void {
  if (message.type !== 'error') throw new Error(`expected error ${code}, got ${JSON.stringify(message)}`);
  expect(message.code).toBe(code);
}

async function connect(client: RawGattClient, peer: 'g2_r' | 'g2_l' | 'r1'): Promise<ConnectionInfo> {
  const response = expectResponse(await client.request({ type: 'connect', peer }));
  if (response.command !== 'connect') throw new Error('expected connect response');
  return response.result;
}

async function subscribe(client: RawGattClient, connectionId: ConnectionId, characteristic: string): Promise<void> {
  expectResponse(await client.request({
    type: 'subscribe',
    connectionId,
    characteristic,
    enable: true,
  }));
}

async function writeBytes(
  client: RawGattClient,
  connectionId: ConnectionId,
  characteristic: string,
  bytes: Uint8Array,
  withResponse = false,
): Promise<string> {
  const data = encodeBase64(bytes);
  const response = expectResponse(await client.request({
    type: 'write',
    connectionId,
    characteristic,
    data,
    withResponse,
  }));
  if (response.command !== 'write') throw new Error('expected write response');
  expect(response.result.written).toBe(bytes.length);
  return data;
}

function decodeNotificationHex(message: Extract<ServerMessage, { type: 'notification' }>): string {
  const bytes = decodeBase64(message.data);
  if (bytes === null) throw new Error('notification was not valid base64');
  return Buffer.from(bytes).toString('hex');
}

async function waitForG2Message(
  client: RawGattClient,
  connectionId: ConnectionId,
  reassembler: G2Reassembler,
  predicate: (message: G2Message) => boolean,
  timeoutMs = 120_000,
): Promise<{ message: G2Message; notifications: Extract<ServerMessage, { type: 'notification' }>[] }> {
  const notifications: Extract<ServerMessage, { type: 'notification' }>[] = [];
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const notification = await client.nextNotification(
      (candidate) => candidate.connectionId === connectionId,
      Math.max(50, deadline - Date.now()),
    );
    notifications.push(notification);
    const bytes = decodeBase64(notification.data);
    if (bytes === null) throw new Error('invalid notification base64');
    const message = reassembler.feed(bytes);
    if (message !== null && predicate(message)) return { message, notifications };
  }
  throw new Error('timed out waiting for G2 message');
}

function parseR1FirmwareFrame(bytes: Uint8Array): {
  module: number;
  cmd: number;
  sub: number;
  serial: number;
  status: number;
  payload: Uint8Array;
} {
  if (bytes.length < 17 || bytes[0] !== 0x00) throw new Error('not an R1 v2 frame');
  const outerCrc = readU32Le(bytes, 1);
  const model = bytes.slice(5);
  if (computeEvenCrc32c(model) !== outerCrc) throw new Error('R1 firmware CRC32C mismatch');
  if (model[0] !== 0x64 || model[2] !== 0x64) throw new Error('unexpected R1 version bytes');
  const storedCrc16 = readU16Le(model, 10);
  const zeroed = model.slice();
  zeroed[10] = 0;
  zeroed[11] = 0;
  if (RingProtocol.crc16(zeroed) !== storedCrc16) throw new Error('R1 CRC16 mismatch');
  const declaredLength = readU16Le(model, 8);
  if (declaredLength !== model.length) throw new Error('R1 declared length mismatch');
  return {
    module: model[1] ?? 0,
    cmd: model[6] ?? 0,
    sub: model[7] ?? 0,
    serial: readU16Le(model, 3),
    status: model[5] ?? 0,
    payload: model.slice(12),
  };
}

function largeAuthPayload(): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, DevCfgCmd.AUTH);
  writer.intAlways(2, 0x65);
  writer.message(DevCfgCmd.FIELD_AUTH, DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID));
  writer.bytesAlways(60, new Uint8Array(600).fill(0x5a));
  return writer.toByteArray();
}

describe('raw GATT WebSocket bridge protocol conformance', () => {
  it('gates notifications on CCCD subscriptions and keeps G2 peers isolated', async () => {
    const emulator = openEmulator(DUAL);
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);
    const g2r = await connect(client, 'g2_r');
    const g2l = await connect(client, 'g2_l');

    // The firmware answers this host-side write on g2_r while nothing is subscribed.
    emulator.g2.auth();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.received.filter((message) => message.type === 'notification')).toHaveLength(0);

    await subscribe(client, g2l.connectionId, GATT_UUIDS.G2_RENDER_NOTIFY);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(client.received.filter((message) => message.type === 'notification')).toHaveLength(0);

    await subscribe(client, g2r.connectionId, GATT_UUIDS.G2_CONTROL_NOTIFY);
    const payload = DevCfgProto.packageWith(
      DevCfgCmd.AUTH,
      41,
      DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID),
    );
    const frame = G2FrameCodec.encode(0x80, payload, 4, true, 1, 2, 247)[0];
    if (frame === undefined) throw new Error('missing auth frame');
    await writeBytes(client, g2r.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, frame, false);
    const g2Notification = await client.nextNotification(
      (message) => message.connectionId === g2r.connectionId,
    );
    expect(g2Notification.peer).toBe('g2_r');
    expect(g2Notification.characteristic).toBe(GATT_UUIDS.G2_CONTROL_NOTIFY);
    expect(client.received.filter(
      (message) => message.type === 'notification' && message.connectionId === g2l.connectionId,
    )).toHaveLength(0);

    openLeftMic(emulator);
    speakIntoLeftMic(emulator);
    const micNotification = await client.nextNotification(
      (message) => message.connectionId === g2l.connectionId,
    );
    expect(micNotification.peer).toBe('g2_l');
    expect(micNotification.characteristic).toBe(GATT_UUIDS.G2_RENDER_NOTIFY);
    expect(client.received.filter(
      (message) =>
        message.type === 'notification'
        && message.connectionId === g2r.connectionId
        && message.characteristic === GATT_UUIDS.G2_RENDER_NOTIFY,
    )).toHaveLength(0);
    expect(client.parseFailures).toEqual([]);
  });

  it('records received non-write commands with their peer for harness evidence', async () => {
    const emulator = openEmulator(G2_ONLY);
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);
    expectResponse(await client.request({ type: 'scan_start' }));
    const g2r = await connect(client, 'g2_r');
    await subscribe(client, g2r.connectionId, GATT_UUIDS.G2_CONTROL_NOTIFY);
    const frame = G2FrameCodec.encode(0x80, new Uint8Array([8, 4]), 4, true, 1, 2, 247)[0];
    if (frame === undefined) throw new Error('missing frame');
    await writeBytes(client, g2r.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, frame, false);
    expectResponse(await client.request({ type: 'disconnect', connectionId: g2r.connectionId }));

    expect(bridge.commands().map(({ index, type, peer, characteristic, enable }) => ({ index, type, peer, characteristic, enable }))).toEqual([
      { index: 0, type: 'scan_start', peer: null, characteristic: null, enable: null },
      { index: 1, type: 'connect', peer: 'g2_r', characteristic: null, enable: null },
      { index: 2, type: 'subscribe', peer: 'g2_r', characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, enable: true },
      { index: 3, type: 'disconnect', peer: 'g2_r', characteristic: null, enable: null },
    ]);
    expect(bridge.evidence().commands).toEqual(bridge.commands());
  });

  it('maps full R1 DFU UUIDs to raw writes and notifications', async () => {
    const emulator = openEmulator(R1_ONLY);
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);
    const wireSince = emulator.lastEventSeq();
    const app = await connect(client, 'r1');
    await subscribe(client, app.connectionId, GATT_UUIDS.R1_DFU_BUTTONLESS);
    await writeBytes(client, app.connectionId, GATT_UUIDS.R1_DFU_BUTTONLESS, Uint8Array.of(0x01), true);
    const indication = await client.nextNotification((message) => message.connectionId === app.connectionId);
    expect(indication.characteristic).toBe(GATT_UUIDS.R1_DFU_BUTTONLESS);
    expect(decodeNotificationHex(indication)).toBe('200101');
    const dropped = await client.waitForMessage(
      (message) => message.type === 'disconnected' && message.connectionId === app.connectionId,
      1000,
    );
    expect(dropped.type === 'disconnected' && dropped.reason).toBe('peer_disconnected');

    const r1 = await connect(client, 'r1');
    expect(r1.services).toEqual([{
      uuid: GATT_UUIDS.R1_DFU_SERVICE,
      characteristics: [
        { uuid: GATT_UUIDS.R1_DFU_CONTROL, properties: ['write', 'notify'] },
        { uuid: GATT_UUIDS.R1_DFU_PACKET, properties: ['writeWithoutResponse'] },
      ],
    }]);
    await subscribe(client, r1.connectionId, GATT_UUIDS.R1_DFU_CONTROL);

    const select = R1DfuProto.selectPayload(R1DfuProto.ObjType.COMMAND);
    const sentBase64 = await writeBytes(
      client,
      r1.connectionId,
      GATT_UUIDS.R1_DFU_CONTROL,
      select,
      true,
    );
    expect(wireWrites(emulator, wireSince)).toContainEqual(['r1', GATT_UUIDS.R1_DFU_CONTROL, `b64:${sentBase64}`]);
    const notification = await client.nextNotification(
      (message) => message.connectionId === r1.connectionId,
    );
    expect(notification.peer).toBe('r1');
    expect(notification.service).toBe(GATT_UUIDS.R1_DFU_SERVICE);
    expect(notification.characteristic).toBe(GATT_UUIDS.R1_DFU_CONTROL);
    const bytes = decodeBase64(notification.data);
    if (bytes === null) throw new Error('invalid DFU notification base64');
    const response = R1DfuProto.parseResponse(bytes);
    if (response === null) throw new Error('invalid DFU response');
    expect(response.ok).toBe(true);
    expect(response.op).toBe(R1DfuProto.Op.SELECT);
    const selected = R1DfuProto.parseSelectResult(response);
    expect(selected?.offset).toBe(0);
    expect(selected?.maxSize).toBeGreaterThan(0);
    expect(emulator.snapshot().r1?.dfu?.active).toBe(true);
    expect(client.parseFailures).toEqual([]);
  });

  it('performs G2 DevCfg auth with TypeScript protocol encoding over raw WS without g2_message', async () => {
    const emulator = openEmulator(G2_ONLY);
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);
    const wireSince = emulator.lastEventSeq();

    const g2 = await connect(client, 'g2_r');
    await subscribe(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_NOTIFY);
    expectResponse(await client.request({ type: 'request_mtu', connectionId: g2.connectionId, mtu: 247 }));

    const payload = DevCfgProto.packageWith(
      DevCfgCmd.AUTH,
      0x65,
      DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID),
    );
    const frames = G2FrameCodec.encode(0x80, payload, 7, true, 1, 2, 247);
    expect(frames.length).toBeGreaterThanOrEqual(1);
    const sentBase64 = encodeBase64(frames[0] ?? new Uint8Array());
    const markerSeq = emulator.lastEventSeq();
    for (const frame of frames) {
      await writeBytes(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, frame, false);
    }
    expect(wireWrites(emulator, wireSince)).toContainEqual(['g2', 'g2_r', `b64:${sentBase64}`]);

    const reassembler = new G2Reassembler();
    const parsed: ReturnType<typeof DevCfgProto.parse>[] = [];
    const notifications: Extract<ServerMessage, { type: 'notification' }>[] = [];
    for (let expected = 0; expected < 2; expected += 1) {
      const result = await waitForG2Message(
        client,
        g2.connectionId,
        reassembler,
        (message) => message.serviceId === 0x80,
      );
      expect(result.message.crcOk).toBe(true);
      const decoded = DevCfgProto.parse(result.message.payload);
      expect(decoded.commandId).toBe(DevCfgCmd.AUTH);
      expect(decoded.authMgr?.result).toBe(0);
      parsed.push(decoded);
      notifications.push(...result.notifications);
    }
    expect(emulator.snapshot().g2?.auth).toBe(true);
    // The firmware echoes the request with an empty authMgr, then notifies secAuth.
    expect(parsed.map((event) => event.authMgr?.secAuth)).toEqual([false, true]);
    expect(new Set(parsed.map((event) => event.magic)).size).toBe(2);

    await new Promise((resolve) => setTimeout(resolve, 40));
    const wireOut = emulator.events(markerSeq, undefined, 20_000).filter(
      (event) => event.kind === 'wire_out' && event.data.peer === 'g2_r' && event.data.characteristic === '5402',
    );
    const wireIn = emulator.events(markerSeq, undefined, 20_000).filter(
      (event) => event.kind === 'wire_in' && event.data.peer === 'g2_r',
    );
    expect(wireIn.map((event) => event.data.hex)).toEqual(frames.map((frame) => Buffer.from(frame).toString('hex')));
    const g2Notifications = client.received.filter(
      (message): message is Extract<ServerMessage, { type: 'notification' }> =>
        message.type === 'notification' && message.connectionId === g2.connectionId,
    );
    expect(g2Notifications).toHaveLength(2);
    for (const notification of g2Notifications) {
      expect(notification.peer).toBe('g2_r');
      expect(notification.service).toBe(GATT_UUIDS.G2_CONTROL_SERVICE);
      expect(notification.characteristic).toBe(GATT_UUIDS.G2_CONTROL_NOTIFY);
      const matching = wireOut.find((event) => event.seq === notification.seq);
      expect(matching).toBeDefined();
      expect(decodeNotificationHex(notification)).toBe(matching?.data.hex);
    }
    expect(notifications.length).toBe(2);
    expect(client.parseFailures).toEqual([]);
  });

  it('sends and parses TypeScript RingProtocol pairAuth over the raw client without r1_send', async () => {
    const emulator = openEmulator(R1_ONLY);
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);
    const wireSince = emulator.lastEventSeq();

    const r1 = await connect(client, 'r1');
    await subscribe(client, r1.connectionId, GATT_UUIDS.R1_MAIN_NOTIFY);
    const pairAuth = RingProtocol.toFirmwareVariant(RingProtocol.pairAuthInit(9));
    const decodedRequest = RingProtocol.decode(pairAuth);
    expect(decodedRequest?.v2).toBe(true);
    expect(decodedRequest?.subOrdinal).toBe(7);
    expect(decodedRequest?.crc32Ok && decodedRequest?.crc16Ok).toBe(true);
    const sentBase64 = encodeBase64(pairAuth);
    await writeBytes(client, r1.connectionId, GATT_UUIDS.R1_MAIN_WRITE, pairAuth, false);

    const notification = await client.nextNotification((message) => message.connectionId === r1.connectionId);
    expect(notification.peer).toBe('r1');
    expect(notification.service).toBe(GATT_UUIDS.R1_MAIN_SERVICE);
    expect(notification.characteristic).toBe(GATT_UUIDS.R1_MAIN_NOTIFY);
    const bytes = decodeBase64(notification.data);
    if (bytes === null) throw new Error('invalid R1 notification base64');
    const frame = parseR1FirmwareFrame(bytes);
    expect(frame.module).toBe(1);
    expect(frame.cmd).toBe(0);
    expect(frame.sub).toBe(8);
    expect(frame.serial).toBe(9);
    expect(frame.status & 0x01).toBe(0x01);
    expect(Array.from(frame.payload)).toEqual([0]);
    expect(wireWrites(emulator, wireSince)).toContainEqual(['r1', 'r1', `b64:${sentBase64}`]);
    // The firmware records the pairing in its own log rather than as a `pair_auth` event.
    expect(
      emulator.events(wireSince, undefined, 20_000).map((event) => String(event.data.message)),
    ).toContainEqual(expect.stringContaining('CMD_SYSTEM_PAIR_AUTH type = 1 PHONE'));
    expect(client.parseFailures).toEqual([]);
  });

  it.skipIf(!process.env.ODD_EMULATOR_WIRE_SCHEMA)('keeps advance and injection autonomous frames byte-exact and paged without splitting at MTU 23', async () => {
    const emulator = openEmulator(DUAL);
    const bridge = await openBridge({ emulator, eventPageSize: 2 });
    const client = await openClient(bridge);
    const r1 = await connect(client, 'r1');
    await subscribe(client, r1.connectionId, GATT_UUIDS.R1_MAIN_NOTIFY);
    expectResponse(await client.request({ type: 'request_mtu', connectionId: r1.connectionId, mtu: 23 }));
    const mic = await connect(client, 'g2_l');
    await subscribe(client, mic.connectionId, GATT_UUIDS.G2_RENDER_NOTIFY);
    expectResponse(await client.request({ type: 'request_mtu', connectionId: mic.connectionId, mtu: 23 }));

    const markerSeq = emulator.lastEventSeq();
    emulator.r1.pairAuth();
    emulator.r1.send('health', 1, 'heartRateTestOpen', '', { status: 2 });
    emulator.r1.send('health', 2, 'spo2TestOpen', '', { status: 2 });
    emulator.inject('r1', 'wear', { worn: true });
    emulator.inject('r1', 'set_hr', { value: 77 });
    emulator.inject('r1', 'set_spo2', { value: 97 });
    emulator.advance(5000);
    // The ring queues its reports until the next write.
    emulator.r1.deviceStatus();
    const expectedR1 = emulator.events(markerSeq, undefined, 20_000).filter(
      (event) =>
        event.kind === 'wire_out'
        && event.data.peer === 'r1'
        && event.data.service === 'BAE80001'
        && event.data.characteristic === 'BAE80013',
    );
    expect(expectedR1.length).toBeGreaterThanOrEqual(4);
    // Firmware acknowledgements with no payload fit in one MTU 23 packet; the reports do not.
    expect(expectedR1.filter((event) => Number(event.data.length) > 23 - 3).length).toBeGreaterThanOrEqual(4);

    const r1Notifications: Extract<ServerMessage, { type: 'notification' }>[] = [];
    for (const event of expectedR1) {
      const notification = await client.nextNotification(
        (candidate) => candidate.connectionId === r1.connectionId && candidate.seq === event.seq,
        4000,
      );
      r1Notifications.push(notification);
      expect(notification.peer).toBe('r1');
      expect(notification.service).toBe(GATT_UUIDS.R1_MAIN_SERVICE);
      expect(notification.characteristic).toBe(GATT_UUIDS.R1_MAIN_NOTIFY);
      expect(notification.length).toBe(event.data.length);
      expect(decodeNotificationHex(notification)).toBe(event.data.hex);
    }
    expect(new Set(r1Notifications.map((notification) => notification.seq)).size).toBe(expectedR1.length);

    openLeftMic(emulator);
    speakIntoLeftMic(emulator);
    const micNotification = await client.nextNotification(
      (candidate) => candidate.connectionId === mic.connectionId,
      4000,
    );
    const micEvent = emulator.events(markerSeq, undefined, 20_000).find((event) => event.seq === micNotification.seq);
    if (micEvent === undefined) throw new Error('missing mic wire_out event');
    expect(micEvent.data).toMatchObject({ peer: 'g2_l', service: '6450', characteristic: '6402' });
    expect(micNotification.peer).toBe('g2_l');
    expect(micNotification.service).toBe(GATT_UUIDS.G2_RENDER_SERVICE);
    expect(micNotification.characteristic).toBe(GATT_UUIDS.G2_RENDER_NOTIFY);
    expect(micNotification.length).toBe(205);
    expect(micNotification.length).toBeGreaterThan(GATT_DEFAULT_MTU - 3);
    expect(decodeNotificationHex(micNotification)).toBe(micEvent.data.hex);
    expect(client.parseFailures).toEqual([]);
  });

  it('preserves large G2 fragment order and handles simultaneous G2 and R1 traffic', async () => {
    const emulator = openEmulator(PAIR);
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);
    const wireSince = emulator.lastEventSeq();
    const g2 = await connect(client, 'g2_r');
    await subscribe(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_NOTIFY);
    expectResponse(await client.request({ type: 'request_mtu', connectionId: g2.connectionId, mtu: 247 }));
    const r1 = await connect(client, 'r1');
    await subscribe(client, r1.connectionId, GATT_UUIDS.R1_MAIN_NOTIFY);

    const payload = largeAuthPayload();
    const frames = G2FrameCodec.encode(0x80, payload, 11, true, 1, 2, 247);
    expect(frames.length).toBeGreaterThanOrEqual(3);
    const pairAuth = RingProtocol.toFirmwareVariant(RingProtocol.pairAuthInit(12));
    const markerSeq = emulator.lastEventSeq();
    const writePromises: Promise<ServerMessage>[] = [];
    for (const [index, frame] of frames.entries()) {
      writePromises.push(client.request({
        type: 'write',
        connectionId: g2.connectionId,
        characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
        data: encodeBase64(frame),
        withResponse: false,
      }));
      if (index === 1) {
        writePromises.push(client.request({
          type: 'write',
          connectionId: r1.connectionId,
          characteristic: GATT_UUIDS.R1_MAIN_WRITE,
          data: encodeBase64(pairAuth),
          withResponse: false,
        }));
      }
    }
    for (const message of await Promise.all(writePromises)) {
      const response = expectResponse(message);
      expect(response.command).toBe('write');
    }

    const wireInG2 = emulator.events(markerSeq, undefined, 20_000).filter(
      (event) => event.kind === 'wire_in' && event.data.peer === 'g2_r',
    );
    expect(wireInG2.map((event) => event.data.hex)).toEqual(frames.map((frame) => Buffer.from(frame).toString('hex')));
    const g2WriteCalls = wireWrites(emulator, wireSince).filter((call) => call[0] === 'g2');
    expect(g2WriteCalls).toEqual(frames.map((frame) => ['g2', 'g2_r', `b64:${encodeBase64(frame)}`]));
    const r1WriteCalls = wireWrites(emulator, wireSince).filter((call) => call[0] === 'r1' && call[1] === 'r1');
    expect(r1WriteCalls).toEqual([['r1', 'r1', `b64:${encodeBase64(pairAuth)}`]]);

    expect(emulator.snapshot().g2?.auth).toBe(true);

    const reassembler = new G2Reassembler();
    const g2Message = await waitForG2Message(
      client,
      g2.connectionId,
      reassembler,
      (message) => message.serviceId === 0x80,
    );
    const auth = DevCfgProto.parse(g2Message.message.payload);
    expect(auth.commandId).toBe(DevCfgCmd.AUTH);
    expect(auth.authMgr?.result).toBe(0);

    const r1Notification = await client.nextNotification((message) => message.connectionId === r1.connectionId);
    expect(r1Notification.peer).toBe('r1');
    expect(r1Notification.service).toBe(GATT_UUIDS.R1_MAIN_SERVICE);
    const r1Bytes = decodeBase64(r1Notification.data);
    if (r1Bytes === null) throw new Error('invalid R1 notification base64');
    const ack = parseR1FirmwareFrame(r1Bytes);
    expect(ack.module).toBe(1);
    expect(ack.cmd).toBe(0);
    expect(ack.sub).toBe(8);
    expect(ack.serial).toBe(12);
    expect(ack.status & 0x01).toBe(0x01);
    expect(g2Message.notifications.every((message) => message.connectionId === g2.connectionId)).toBe(true);
    expect(client.parseFailures).toEqual([]);
  });

  it.skipIf(!process.env.ODD_EMULATOR_WIRE_SCHEMA)('handles concurrent G2 R, G2 L and R1 connection lifecycles across clients', async () => {
    const emulator = openEmulator(DUAL);
    const bridge = await openBridge({ emulator });
    const firstClient = await openClient(bridge);
    const g2r = await connect(firstClient, 'g2_r');
    await subscribe(firstClient, g2r.connectionId, GATT_UUIDS.G2_CONTROL_NOTIFY);
    const g2l = await connect(firstClient, 'g2_l');
    await subscribe(firstClient, g2l.connectionId, GATT_UUIDS.G2_RENDER_NOTIFY);
    const r1 = await connect(firstClient, 'r1');
    await subscribe(firstClient, r1.connectionId, GATT_UUIDS.R1_MAIN_NOTIFY);

    const authPayload = DevCfgProto.packageWith(
      DevCfgCmd.AUTH,
      21,
      DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID),
    );
    const authFrame = G2FrameCodec.encode(0x80, authPayload, 5, true, 1, 2, 247)[0];
    if (authFrame === undefined) throw new Error('missing auth frame');
    const pairAuth = RingProtocol.toFirmwareVariant(RingProtocol.pairAuthInit(3));
    await Promise.all([
      writeBytes(firstClient, g2r.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, authFrame, false),
      writeBytes(firstClient, r1.connectionId, GATT_UUIDS.R1_MAIN_WRITE, pairAuth, false),
    ]);
    openLeftMic(emulator);
    speakIntoLeftMic(emulator);

    const g2Notification = await firstClient.nextNotification(
      (message) => message.connectionId === g2r.connectionId,
    );
    expect(g2Notification.peer).toBe('g2_r');
    const r1Notification = await firstClient.nextNotification(
      (message) => message.connectionId === r1.connectionId,
    );
    expect(r1Notification.peer).toBe('r1');
    const micNotification = await firstClient.nextNotification(
      (message) => message.connectionId === g2l.connectionId,
    );
    expect(micNotification.peer).toBe('g2_l');
    expect(micNotification.characteristic).toBe(GATT_UUIDS.G2_RENDER_NOTIFY);

    expectResponse(await firstClient.request({ type: 'disconnect', connectionId: r1.connectionId }));
    expectError(
      await firstClient.request({
        type: 'write',
        connectionId: r1.connectionId,
        characteristic: GATT_UUIDS.R1_MAIN_WRITE,
        data: '',
        withResponse: false,
      }),
      GATT_ERROR_CODES.STALE_CONNECTION,
    );

    const replacementR1 = await connect(firstClient, 'r1');
    expect(replacementR1.generation).toBe(2);
    expectError(
      await firstClient.request({ type: 'disconnect', connectionId: r1.connectionId }),
      GATT_ERROR_CODES.STALE_CONNECTION,
    );

    const secondClient = await openClient(bridge);
    const secondG2 = await connect(secondClient, 'g2_r');
    expect(secondG2.generation).toBe(2);
    const replacedEvent = await firstClient.waitForMessage(
      (message) => message.type === 'disconnected' && message.connectionId === g2r.connectionId,
    );
    if (replacedEvent.type !== 'disconnected') throw new Error('expected disconnected event');
    expect(replacedEvent.reason).toBe('replaced');

    const replaced = emulator.lastEventSeq();
    speakIntoLeftMic(emulator);
    const micAfterReplace = await firstClient.nextNotification(
      (message) => message.connectionId === g2l.connectionId && message.seq > replaced,
    );
    expect(micAfterReplace.peer).toBe('g2_l');

    await firstClient.close();
    emulator.inject('r1', 'set_hr', { value: 66 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expectError(
      await secondClient.request({ type: 'disconnect', connectionId: replacementR1.connectionId }),
      GATT_ERROR_CODES.STALE_CONNECTION,
    );

    const thirdR1 = await connect(secondClient, 'r1');
    expect(thirdR1.generation).toBe(3);
    expect(secondClient.parseFailures).toEqual([]);
    expect(firstClient.parseFailures).toEqual([]);
  });
});
