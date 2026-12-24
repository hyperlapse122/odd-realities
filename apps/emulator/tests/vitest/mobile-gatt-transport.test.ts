import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import {
  GATT_DEFAULT_MTU,
  GATT_UUIDS,
  decodeBase64,
  encodeBase64,
  describeGattServices,
  makeConnectionId,
  type ConnectionId,
  type EmulatorMetadata,
  type PeerId,
} from '@hyperlapse122/odd-realities-protocol/transport';
import { G2OtaProto } from '../../../../packages/protocol/src/g2/g2-ota-proto.ts';
import { DeviceKind, DevCfgCmd, DevCfgProto } from '../../../../packages/protocol/src/g2/g2-proto.ts';
import { G2FrameCodec, G2Reassembler, type G2Message } from '../../../../packages/protocol/src/g2/frame.ts';
import { ProtoWriter } from '../../../../packages/protocol/src/g2/proto.ts';
import { RingProtocol } from '../../../../packages/protocol/src/ring/ring-protocol.ts';
import { openEmulator, type Emulator } from '../../src/index.ts';
import { startGattBridge, type GattBridgeOptions, type GattBridgeServer } from '../../src/gatt-bridge.ts';
import { wireWrites } from './wire-writes.ts';
import { DUAL, DUAL_OTA, G2_ONLY, openLeftMic, PAIR, R1_ONLY, speakIntoLeftMic } from './renode.ts';
import {
  EmulatorGattTransport,
  EmulatorGattConnection,
  EmulatorGattTransportError,
} from '../../../example/src/transport/emulator-gatt-transport.ts';
import { EMULATOR_GATT_DEFAULT_CONFIG } from '../../../example/src/transport/emulator-gatt-types.ts';
import type {
  EmulatorGattTransportConfig,
  EmulatorGattTransportOptions,
  EmulatorGattWebSocket,
} from '../../../example/src/transport/emulator-gatt-types.ts';
import type {
  GattConnection,
  GattNotification,
  ScannedDevice,
} from '@hyperlapse122/odd-realities-react-native/transport';

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

/** Real firmware can take seconds to answer. */
const FIRMWARE_WAIT_MS = 120_000;
const RENODE_METADATA: EmulatorMetadata = { backend: 'renode', executesFirmware: true };

const DEVICE_IDENTITIES: Readonly<Record<PeerId, ScannedDevice>> = {
  g2_r: {
    id: 'g2_r',
    role: 'g2_r',
    name: 'Even G2_S21_R_0201',
    address: '02:45:76:00:02:01',
    rssi: null,
  },
  g2_l: {
    id: 'g2_l',
    role: 'g2_l',
    name: 'Even G2_S21_L_0201',
    address: '02:45:76:00:02:02',
    rssi: null,
  },
  r1: {
    id: 'r1',
    role: 'r1',
    name: 'EVEN R1_000101',
    address: '02:45:76:00:01:01',
    rssi: null,
  },
};

async function openBridge(
  options: GattBridgeOptions = { emulatorOptions: R1_ONLY },
): Promise<GattBridgeServer> {
  const bridge = await startGattBridge(options);
  cleanups.push(() => bridge.close());
  return bridge;
}

function createTransport(
  bridge: GattBridgeServer,
  overrides: Partial<EmulatorGattTransportOptions> = {},
): EmulatorGattTransport {
  const startup = bridge.startup();
  const transport = new EmulatorGattTransport({
    url: startup.url,
    token: startup.token,
    webSocketFactory: (url) => new WebSocket(url),
    ...overrides,
  });
  cleanups.push(() => transport.close());
  return transport;
}

async function connectOk(
  transport: EmulatorGattTransport,
  device: ScannedDevice,
  signal: AbortSignal = new AbortController().signal,
): Promise<GattConnection> {
  const outcome = await transport.connect(device, signal);
  if (!outcome.ok) {
    throw new Error(`connect failed: ${outcome.error.code} ${outcome.error.message}`);
  }
  return outcome.value;
}

async function waitFor(predicate: () => boolean, timeoutMs = FIRMWARE_WAIT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('timed out waiting for condition');
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function scanThree(transport: EmulatorGattTransport): Promise<ScannedDevice[]> {
  const controller = new AbortController();
  const devices: ScannedDevice[] = [];
  const iterator = transport.scan(controller.signal);
  const pump = (async () => {
    for await (const device of iterator) devices.push(device);
  })();
  await waitFor(() => devices.length >= 3);
  await sleep(40);
  expect(devices).toHaveLength(3);
  controller.abort();
  await pump;
  return devices;
}

function recordNotifications(connection: GattConnection): {
  readonly all: GattNotification[];
  readonly unsubscribe: () => void;
} {
  const all: GattNotification[] = [];
  const unsubscribe = connection.onNotification((notification) => {
    all.push(notification);
  });
  return { all, unsubscribe };
}

function decodeNotificationHex(notification: GattNotification): string {
  return Buffer.from(notification.data).toString('hex');
}

function findWireOut(emulator: Emulator, sequence: number | undefined): {
  readonly peer?: unknown;
  readonly service?: unknown;
  readonly characteristic?: unknown;
  readonly hex?: unknown;
} {
  if (sequence === undefined) throw new Error('notification has no sequence');
  const event = emulator.events(sequence - 1, undefined, 1).find((candidate) => candidate.seq === sequence);
  if (event === undefined || event.kind !== 'wire_out') {
    throw new Error(`missing wire_out event for sequence ${sequence}`);
  }
  return event.data;
}

function expectNotificationMatchesEvent(
  emulator: Emulator,
  notification: GattNotification,
  peer: PeerId,
): void {
  const event = findWireOut(emulator, notification.sequence);
  expect(event.peer).toBe(peer);
  expect(event.hex).toBe(decodeNotificationHex(notification));
}

function largeAuthPayload(): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, DevCfgCmd.AUTH);
  writer.intAlways(2, 0x65);
  writer.message(DevCfgCmd.FIELD_AUTH, DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID));
  writer.bytesAlways(60, new Uint8Array(600).fill(0x5a));
  return writer.toByteArray();
}

function smallAuthFrames(serial: number): Uint8Array[] {
  const payload = DevCfgProto.packageWith(
    DevCfgCmd.AUTH,
    serial & 0xff,
    DevCfgCmd.FIELD_AUTH,
    DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID),
  );
  return G2FrameCodec.encode(0x80, payload, serial, true, 1, 2, 247);
}

/** A G2 frame `length` bytes long: the emulator takes only AA-framed bytes on the control characteristic. */
function framed(length: number): Uint8Array {
  const [frame] = G2FrameCodec.encode(0x70, new Uint8Array(length - 10), 1, true, 1, 2, 247);
  if (frame?.length !== length) throw new Error(`G2 frame is not ${length} bytes`);
  return frame;
}

async function collectG2Messages(
  recorder: { readonly all: GattNotification[] },
  count: number,
  timeoutMs = FIRMWARE_WAIT_MS,
): Promise<G2Message[]> {
  const reassembler = new G2Reassembler();
  const messages: G2Message[] = [];
  let processed = 0;
  await waitFor(() => {
    while (processed < recorder.all.length) {
      const notification = recorder.all[processed];
      processed += 1;
      if (notification === undefined) continue;
      const message = reassembler.feed(notification.data);
      if (message !== null && message.serviceId === 0x80) messages.push(message);
    }
    return messages.length >= count;
  }, timeoutMs);
  return messages;
}

class FakeWebSocket {
  readonly url: string;
  readonly sent: string[] = [];
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  closedCode: number | null = null;

  constructor(url: string) {
    this.url = url;
    queueMicrotask(() => {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.onopen?.({});
    });
  }

  send(data: string): void {
    if (this.readyState !== 1) throw new Error('fake WebSocket is not open');
    this.sent.push(data);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.closedCode = code;
    this.onclose?.({ code, reason });
  }

  receive(message: object): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  receiveRaw(text: string): void {
    this.onmessage?.({ data: text });
  }

  receiveBinary(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes });
  }

  fail(message: string): void {
    this.onerror?.({ message });
  }

  commands(): Array<Record<string, unknown>> {
    return this.sent.map((text) => {
      const value: unknown = JSON.parse(text);
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        throw new Error('expected a command object');
      }
      return value as Record<string, unknown>;
    });
  }
}

interface FakeTransportOptions {
  readonly config?: Partial<EmulatorGattTransportConfig>;
}

function createFakeTransport(options: FakeTransportOptions = {}): {
  readonly transport: EmulatorGattTransport;
  readonly sockets: FakeWebSocket[];
} {
  const sockets: FakeWebSocket[] = [];
  const transport = new EmulatorGattTransport({
    url: 'ws://127.0.0.1:9999/',
    token: 'test-token',
    ...(options.config !== undefined ? { config: options.config } : {}),
    webSocketFactory: (url): EmulatorGattWebSocket => {
      const socket = new FakeWebSocket(url);
      sockets.push(socket);
      return socket;
    },
  });
  cleanups.push(() => transport.close());
  return { transport, sockets };
}

function connectResponseMessage(
  requestId: unknown,
  peer: PeerId,
  generation: number,
  emulator: EmulatorMetadata,
  ota = true,
  otaBlock = false,
): object {
  const connectionId = makeConnectionId(peer, generation);
  if (connectionId === null) throw new Error('could not build connection id');
  const identity = DEVICE_IDENTITIES[peer];
  return {
    type: 'response',
    command: 'connect',
    requestId,
    result: {
      connectionId,
      peer,
      generation,
      mtu: GATT_DEFAULT_MTU,
      name: identity.name,
      address: identity.address,
      ...(otaBlock ? { otaBlock: true } : {}),
      services: describeGattServices(peer).filter((service) => ota || service.uuid !== GATT_UUIDS.G2_OTA_SERVICE),
      emulator,
    },
  };
}

function writeResponseMessage(
  requestId: unknown,
  connectionId: ConnectionId,
  characteristic: string,
  written: number,
  withResponse: boolean,
): object {
  return {
    type: 'response',
    command: 'write',
    requestId,
    result: { connectionId, characteristic, written, withResponse },
  };
}

function notificationMessage(
  connectionId: ConnectionId,
  peer: PeerId,
  generation: number,
  characteristic: string,
  service: string,
  bytes: Uint8Array,
  seq: number,
): object {
  return {
    type: 'notification',
    connectionId,
    peer,
    generation,
    service,
    characteristic,
    data: encodeBase64(bytes),
    length: bytes.length,
    seq,
    timeMs: seq * 10,
  };
}

describe('mobile EmulatorGattTransport contract', () => {
  it('opens lazily, scans three deterministic identities, and reports capabilities from the connect reply', async () => {
    const bridge = await openBridge({ emulatorOptions: DUAL_OTA });
    const startup = bridge.startup();
    let created = 0;
    const transport = new EmulatorGattTransport({
      url: startup.url,
      token: startup.token,
      webSocketFactory: (url) => {
        created += 1;
        return new WebSocket(url);
      },
    });
    cleanups.push(() => transport.close());

    expect(created).toBe(0);
    const bridgeFree = {
      backend: 'renode',
      executesFirmware: true,
      bondControl: false,
      modeledRingBinding: true,
      macAddress: true,
      g2LeftMic: false,
      g2Ota: false,
      r1Dfu: true,
    };
    expect(transport.capabilities).toEqual(bridgeFree);

    const devices = await scanThree(transport);
    expect(created).toBe(1);
    expect(devices.map((device) => device.role)).toEqual(['g2_r', 'g2_l', 'r1']);
    const g2r = devices.find((device) => device.role === 'g2_r');
    const g2l = devices.find((device) => device.role === 'g2_l');
    const r1 = devices.find((device) => device.role === 'r1');
    expect(g2r?.name).toBe('Even G2_S21_R_0201');
    expect(g2r?.address).toBe('02:45:76:00:02:01');
    expect(g2l?.name).toBe('Even G2_S21_L_0201');
    expect(g2l?.address).toBe('02:45:76:00:02:02');
    expect(r1?.name).toBe('EVEN R1_000101');
    expect(r1?.address).toBe('02:45:76:00:01:01');
    expect(new Set(devices.map((device) => device.id)).size).toBe(3);
    expect(new Set(devices.map((device) => device.address)).size).toBe(3);
    expect(transport.diagnostics).toEqual([]);

    const connection = await connectOk(transport, g2r ?? DEVICE_IDENTITIES.g2_r);
    expect(connection.role).toBe('g2_r');
    expect(connection.generation).toBe(1);
    expect(connection.mtu).toBe(GATT_DEFAULT_MTU);
    expect(connection.connected).toBe(true);
    expect(transport.capabilities).toEqual({ ...bridgeFree, g2LeftMic: true, g2Ota: true });
    expect(connection.capabilities).toEqual(transport.capabilities);
    expect(created).toBe(1);
  });

  it('performs TypeScript DevCfg auth over raw GATT and routes exact notifications', async () => {
    const emulator = openEmulator(G2_ONLY);
    const bridge = await openBridge({ emulator });
    const wireSince = emulator.lastEventSeq();
    const transport = createTransport(bridge);

    const connection = await connectOk(transport, DEVICE_IDENTITIES.g2_r);
    expect(transport.diagnostics).toEqual([]);
    expect(await connection.subscribe(GATT_UUIDS.G2_CONTROL_NOTIFY)).toEqual({ ok: true, value: undefined });
    expect(await connection.requestMtu(247)).toEqual({ ok: true, value: 247 });
    expect(connection.mtu).toBe(247);
    expect(connection.role).toBe('g2_r');
    const name = await connection.read(GATT_UUIDS.DEVICE_NAME.toUpperCase());
    expect(name).toEqual({
      ok: true,
      value: new TextEncoder().encode(DEVICE_IDENTITIES.g2_r.name ?? ''),
    });
    const readOutcome = await connection.read(GATT_UUIDS.G2_CONTROL_NOTIFY);
    expect(readOutcome.ok).toBe(false);
    if (!readOutcome.ok) expect(readOutcome.error.code).toBe('characteristic_not_readable');

    // Not 7: the firmware's own secAuth notify uses magic 7, and the echo repeats the request's.
    const frames = smallAuthFrames(0x65);
    expect(frames.length).toBeGreaterThanOrEqual(1);
    const recorder = recordNotifications(connection);
    const outcomes = await Promise.all(
      frames.map((frame) => connection.write(GATT_UUIDS.G2_CONTROL_WRITE, frame, false)),
    );
    expect(outcomes).toEqual(frames.map(() => ({ ok: true, value: undefined })));
    expect(wireWrites(emulator, wireSince)).toEqual(
      frames.map((frame) => ['g2', 'g2_r', `b64:${encodeBase64(frame)}`]),
    );
    await waitFor(() => emulator.snapshot().g2?.auth === true);

    const messages = await collectG2Messages(recorder, 2);
    expect(messages).toHaveLength(2);
    const decoded = messages.map((message) => {
      expect(message.crcOk).toBe(true);
      return DevCfgProto.parse(message.payload);
    });
    for (const event of decoded) {
      expect(event.commandId).toBe(DevCfgCmd.AUTH);
      expect(event.authMgr?.result).toBe(0);
    }
    // The firmware echoes the request with an empty authMgr, then notifies secAuth.
    expect(decoded.map((event) => event.authMgr?.secAuth)).toEqual([false, true]);
    expect(new Set(decoded.map((event) => event.magic)).size).toBe(2);
    expect(recorder.all).toHaveLength(2);
    for (const notification of recorder.all) {
      expect(notification.characteristic).toBe(GATT_UUIDS.G2_CONTROL_NOTIFY);
      expect(notification.sequence).toBeTypeOf('number');
      expectNotificationMatchesEvent(emulator, notification, 'g2_r');
    }
    expect(transport.diagnostics).toEqual([]);
  });

  it('preserves R1 pairAuthInit response bytes decoded by shared RingProtocol firmware CRC-32C support', async () => {
    const emulator = openEmulator(R1_ONLY);
    const bridge = await openBridge({ emulator });
    const wireSince = emulator.lastEventSeq();
    const transport = createTransport(bridge);

    const connection = await connectOk(transport, DEVICE_IDENTITIES.r1);
    expect(await connection.subscribe(GATT_UUIDS.R1_MAIN_NOTIFY)).toEqual({ ok: true, value: undefined });
    const pairAuth = RingProtocol.toFirmwareVariant(RingProtocol.pairAuthInit(9));
    const requestPacket = RingProtocol.decode(pairAuth);
    expect(requestPacket?.v2).toBe(true);
    expect(requestPacket?.subOrdinal).toBe(7);
    expect(requestPacket?.crc32Ok && requestPacket?.crc16Ok).toBe(true);
    const recorder = recordNotifications(connection);
    expect(await connection.write(GATT_UUIDS.R1_MAIN_WRITE, pairAuth, false)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(wireWrites(emulator, wireSince)).toContainEqual(['r1', 'r1', `b64:${encodeBase64(pairAuth)}`]);

    await waitFor(() => recorder.all.length >= 1);
    const notification = recorder.all[0];
    if (notification === undefined) throw new Error('missing R1 notification');
    expect(notification.characteristic).toBe(GATT_UUIDS.R1_MAIN_NOTIFY);
    expect(notification.sequence).toBeTypeOf('number');
    expectNotificationMatchesEvent(emulator, notification, 'r1');
    const responsePacket = RingProtocol.decode(notification.data);
    expect(responsePacket).not.toBeNull();
    if (responsePacket === null) throw new Error('R1 response did not decode');
    expect(responsePacket.v2).toBe(true);
    expect(responsePacket.variant).toBe('firmware');
    expect(responsePacket.crc16Ok).toBe(true);
    expect(responsePacket.crc32Ok).toBe(true);
    expect(responsePacket.module).toBe(1);
    expect(responsePacket.cmd).toBe(0);
    expect(responsePacket.sub).toBe(8);
    expect(responsePacket.seq).toBe(9);
    expect(RingProtocol.isAckOk(responsePacket.status)).toBe(true);
    expect(Array.from(responsePacket.payload)).toEqual([0]);
    expect(transport.diagnostics).toEqual([]);
  });

  it.skipIf(!process.env.ODD_EMULATOR_WIRE_SCHEMA)('gates CCCD subscriptions, enforces MTU limits, and delivers full G2 L mic bytes at MTU 23', async () => {
    const emulator = openEmulator(DUAL);
    const bridge = await openBridge({ emulator });
    const wireSince = emulator.lastEventSeq();
    const transport = createTransport(bridge);

    const g2l = await connectOk(transport, DEVICE_IDENTITIES.g2_l);
    openLeftMic(emulator);
    const nonNotifiable = await g2l.subscribe(GATT_UUIDS.G2_CONTROL_WRITE);
    expect(nonNotifiable.ok).toBe(false);
    if (!nonNotifiable.ok) expect(nonNotifiable.error.code).toBe('characteristic_not_notifiable');
    const wrongPeer = await g2l.subscribe(GATT_UUIDS.R1_MAIN_NOTIFY);
    expect(wrongPeer.ok).toBe(false);
    if (!wrongPeer.ok) expect(wrongPeer.error.code).toBe('characteristic_not_available');
    const invalidLow = await g2l.requestMtu(22);
    expect(invalidLow.ok).toBe(false);
    if (!invalidLow.ok) expect(invalidLow.error.code).toBe('invalid_mtu');
    const invalidHigh = await g2l.requestMtu(518);
    expect(invalidHigh.ok).toBe(false);
    if (!invalidHigh.ok) expect(invalidHigh.error.code).toBe('invalid_mtu');

    const recorder = recordNotifications(g2l);
    speakIntoLeftMic(emulator);
    await sleep(80);
    expect(recorder.all).toHaveLength(0);

    expect(await g2l.subscribe(GATT_UUIDS.G2_RENDER_NOTIFY)).toEqual({ ok: true, value: undefined });
    expect(await g2l.requestMtu(23)).toEqual({ ok: true, value: 23 });
    expect(g2l.mtu).toBe(23);
    speakIntoLeftMic(emulator);
    await waitFor(() => recorder.all.length >= 1);
    const micNotification = recorder.all[0];
    if (micNotification === undefined) throw new Error('missing mic notification');
    expect(micNotification.characteristic).toBe(GATT_UUIDS.G2_RENDER_NOTIFY);
    expect(micNotification.data).toHaveLength(205);
    expectNotificationMatchesEvent(emulator, micNotification, 'g2_l');

    const g2r = await connectOk(transport, DEVICE_IDENTITIES.g2_r);
    expect(await g2r.subscribe(GATT_UUIDS.G2_CONTROL_NOTIFY)).toEqual({ ok: true, value: undefined });
    const before = wireWrites(emulator, wireSince).length;
    const tooLarge = await g2r.write(GATT_UUIDS.G2_CONTROL_WRITE, new Uint8Array(21), false);
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.error.code).toBe('mtu_exceeded');
    const wrongMode = await g2r.write(GATT_UUIDS.G2_CONTROL_WRITE, new Uint8Array(1), true);
    expect(wrongMode.ok).toBe(false);
    if (!wrongMode.ok) expect(wrongMode.error.code).toBe('write_type_not_supported');
    expect(wireWrites(emulator, wireSince).length).toBe(before);
    expect(await g2r.write(GATT_UUIDS.G2_CONTROL_WRITE, framed(20), false)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await g2r.requestMtu(247)).toEqual({ ok: true, value: 247 });
    expect(g2r.mtu).toBe(247);
    expect(await g2r.write(GATT_UUIDS.G2_CONTROL_WRITE, framed(21), false)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(wireWrites(emulator, wireSince).length).toBe(before + 2);
  });

  it('serializes queued writes in order across the bridge', async () => {
    const emulator = openEmulator(G2_ONLY);
    const bridge = await openBridge({ emulator });
    const wireSince = emulator.lastEventSeq();
    const transport = createTransport(bridge);

    const connection = await connectOk(transport, DEVICE_IDENTITIES.g2_r);
    expect(await connection.subscribe(GATT_UUIDS.G2_CONTROL_NOTIFY)).toEqual({ ok: true, value: undefined });
    expect(await connection.requestMtu(247)).toEqual({ ok: true, value: 247 });
    const frames = G2FrameCodec.encode(0x80, largeAuthPayload(), 11, true, 1, 2, 247);
    expect(frames.length).toBeGreaterThanOrEqual(3);
    const markerSeq = emulator.lastEventSeq();
    const outcomes = await Promise.all(
      frames.map((frame) => connection.write(GATT_UUIDS.G2_CONTROL_WRITE, frame, false)),
    );
    expect(outcomes).toEqual(frames.map(() => ({ ok: true, value: undefined })));
    const expectedWireCalls = frames.map((frame) => ['g2', 'g2_r', `b64:${encodeBase64(frame)}`]);
    expect(wireWrites(emulator, wireSince)).toEqual(expectedWireCalls);
    const wireIn = emulator.events(markerSeq, undefined, 20_000).filter(
      (event) => event.kind === 'wire_in' && event.data.peer === 'g2_r',
    );
    expect(wireIn.map((event) => event.data.hex)).toEqual(
      frames.map((frame) => Buffer.from(frame).toString('hex')),
    );
    await waitFor(() => emulator.snapshot().g2?.auth === true);
    expect(transport.diagnostics).toEqual([]);
  });

  it('routes simultaneous G2 and R1 traffic without crossing connections', async () => {
    const emulator = openEmulator(PAIR);
    const bridge = await openBridge({ emulator });
    const wireSince = emulator.lastEventSeq();
    const transport = createTransport(bridge);

    const g2 = await connectOk(transport, DEVICE_IDENTITIES.g2_r);
    const r1 = await connectOk(transport, DEVICE_IDENTITIES.r1);
    expect(g2.generation).toBe(1);
    expect(r1.generation).toBe(1);
    expect(await g2.subscribe(GATT_UUIDS.G2_CONTROL_NOTIFY)).toEqual({ ok: true, value: undefined });
    expect(await r1.subscribe(GATT_UUIDS.R1_MAIN_NOTIFY)).toEqual({ ok: true, value: undefined });
    const g2Recorder = recordNotifications(g2);
    const r1Recorder = recordNotifications(r1);
    const frame = smallAuthFrames(21)[0];
    if (frame === undefined) throw new Error('missing auth frame');
    const pairAuth = RingProtocol.toFirmwareVariant(RingProtocol.pairAuthInit(3));
    const outcomes = await Promise.all([
      g2.write(GATT_UUIDS.G2_CONTROL_WRITE, frame, false),
      r1.write(GATT_UUIDS.R1_MAIN_WRITE, pairAuth, false),
    ]);
    expect(outcomes).toEqual([{ ok: true, value: undefined }, { ok: true, value: undefined }]);
    await waitFor(() => emulator.snapshot().g2?.auth === true);
    expect(wireWrites(emulator, wireSince)).toContainEqual(['g2', 'g2_r', `b64:${encodeBase64(frame)}`]);
    expect(wireWrites(emulator, wireSince)).toContainEqual(['r1', 'r1', `b64:${encodeBase64(pairAuth)}`]);

    const g2Messages = await collectG2Messages(g2Recorder, 2);
    expect(g2Messages).toHaveLength(2);
    await waitFor(() => r1Recorder.all.length >= 1);
    const r1Notification = r1Recorder.all[0];
    if (r1Notification === undefined) throw new Error('missing R1 notification');
    expect(r1Notification.characteristic).toBe(GATT_UUIDS.R1_MAIN_NOTIFY);
    const ack = RingProtocol.decode(r1Notification.data);
    expect(ack?.variant).toBe('firmware');
    expect(ack?.sub).toBe(8);
    expect(RingProtocol.isAckOk(ack?.status ?? 0)).toBe(true);
    for (const notification of g2Recorder.all) {
      expect(notification.characteristic).toBe(GATT_UUIDS.G2_CONTROL_NOTIFY);
      expectNotificationMatchesEvent(emulator, notification, 'g2_r');
    }
    expectNotificationMatchesEvent(emulator, r1Notification, 'r1');
    expect(transport.diagnostics).toEqual([]);
  });

  it.skipIf(!process.env.ODD_EMULATOR_WIRE_SCHEMA)('stops stale replay across disconnect and replacement and closes cleanly', async () => {
    const emulator = openEmulator(DUAL);
    const bridge = await openBridge({ emulator });
    const transport = createTransport(bridge);

    const first = await connectOk(transport, DEVICE_IDENTITIES.g2_l);
    expect(first.generation).toBe(1);
    expect(await first.subscribe(GATT_UUIDS.G2_RENDER_NOTIFY)).toEqual({ ok: true, value: undefined });
    openLeftMic(emulator);
    const firstRecorder = recordNotifications(first);
    speakIntoLeftMic(emulator);
    await waitFor(() => firstRecorder.all.length >= 1);
    const firstNotification = firstRecorder.all[0];
    if (firstNotification === undefined) throw new Error('missing first notification');
    expectNotificationMatchesEvent(emulator, firstNotification, 'g2_l');
    await first.disconnect();
    expect(first.connected).toBe(false);
    const staleWrite = await first.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(1), false);
    expect(staleWrite.ok).toBe(false);
    if (!staleWrite.ok) expect(staleWrite.error.code).toBe('disconnected');
    const delivered = firstRecorder.all.length;
    speakIntoLeftMic(emulator);
    await sleep(80);
    expect(firstRecorder.all).toHaveLength(delivered);

    // Nothing the firmware sent before this connection may reach it.
    const beforeSecond = emulator.lastEventSeq();

    const second = await connectOk(transport, DEVICE_IDENTITIES.g2_l);
    expect(second.generation).toBe(2);
    expect(await second.subscribe(GATT_UUIDS.G2_RENDER_NOTIFY)).toEqual({ ok: true, value: undefined });
    // The microphone stopped when the phone left.
    openLeftMic(emulator);
    const secondRecorder = recordNotifications(second);
    speakIntoLeftMic(emulator);
    await waitFor(() => secondRecorder.all.length >= 1);
    const secondNotification = secondRecorder.all[0];
    if (secondNotification === undefined) throw new Error('missing second notification');
    expect(secondNotification.sequence).toBeGreaterThan(firstNotification.sequence ?? 0);
    expect(secondNotification.sequence).toBeGreaterThan(beforeSecond);
    expectNotificationMatchesEvent(emulator, secondNotification, 'g2_l');

    const third = await connectOk(transport, DEVICE_IDENTITIES.g2_l);
    expect(third.generation).toBe(3);
    await waitFor(() => !second.connected);
    const replacedWrite = await second.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(1), false);
    expect(replacedWrite.ok).toBe(false);
    if (!replacedWrite.ok) expect(replacedWrite.error.code).toBe('stale_connection');
    const replaced = secondRecorder.all.length;
    expect(await third.subscribe(GATT_UUIDS.G2_RENDER_NOTIFY)).toEqual({ ok: true, value: undefined });
    openLeftMic(emulator);
    const thirdRecorder = recordNotifications(third);
    speakIntoLeftMic(emulator);
    await waitFor(() => thirdRecorder.all.length >= 1);
    expect(secondRecorder.all).toHaveLength(replaced);
    const thirdNotification = thirdRecorder.all[0];
    if (thirdNotification === undefined) throw new Error('missing third notification');
    expectNotificationMatchesEvent(emulator, thirdNotification, 'g2_l');

    await transport.close();
    expect(third.connected).toBe(false);
    const afterClose = await transport.connect(DEVICE_IDENTITIES.r1, new AbortController().signal);
    expect(afterClose.ok).toBe(false);
    if (!afterClose.ok) expect(afterClose.error.code).toBe('transport_disposed');
    const scanIterator = transport.scan(new AbortController().signal);
    const scanFailure = await scanIterator.next().then(
      () => null,
      (error: unknown) => error,
    );
    expect(scanFailure).toBeInstanceOf(EmulatorGattTransportError);
    if (scanFailure instanceof EmulatorGattTransportError) {
      expect(scanFailure.code).toBe('transport_disposed');
    }
    expect(transport.diagnostics).toEqual([]);
  });

  it('reports authentication failure on a wrong bridge token without retrying or fabricating a connection', async () => {
    const bridge = await openBridge();
    const startup = bridge.startup();
    let created = 0;
    const transport = new EmulatorGattTransport({
      url: startup.url,
      token: 'wrong-token',
      webSocketFactory: (url) => {
        created += 1;
        return new WebSocket(url);
      },
    });
    cleanups.push(() => transport.close());

    const outcome = await transport.connect(DEVICE_IDENTITIES.g2_r, new AbortController().signal);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('auth_failed');
    expect(created).toBe(1);
    expect(transport.diagnostics.some((diagnostic) => diagnostic.kind === 'socket_error')).toBe(true);
  });

  it('batches Renode OTA frames into one ordered write and enforces each MTU', async () => {
    const { transport, sockets } = createFakeTransport();
    const connecting = transport.connect(DEVICE_IDENTITIES.g2_r, new AbortController().signal);
    await waitFor(() => sockets.length === 1 && sockets[0]!.sent.length > 0);
    const socket = sockets[0]!;
    socket.receive(connectResponseMessage(socket.commands()[0]!.requestId, 'g2_r', 1, RENODE_METADATA, true, true));
    const result = await connecting;
    if (!result.ok) throw new Error('connect failed');
    const connection = result.value as EmulatorGattConnection;
    expect(connection.writeOtaBlock).toBeDefined();
    const rejected = await connection.writeOtaBlock!(GATT_UUIDS.G2_OTA_WRITE, G2OtaProto.block(new Uint8Array(11), 1));
    expect(rejected.ok).toBe(false);
    const frames = G2OtaProto.block(Uint8Array.of(1, 2, 3, 4), 2);
    const bytes = Uint8Array.from(frames.flatMap(frame => Array.from(frame)));
    const writing = connection.writeOtaBlock!(GATT_UUIDS.G2_OTA_WRITE, frames);
    await waitFor(() => socket.commands().length === 2);
    const command = socket.commands()[1]!;
    expect(command.otaBlock).toBe(true);
    expect(decodeBase64(command.data as string)).toEqual(bytes);
    socket.receive(writeResponseMessage(command.requestId, connection.connectionId, GATT_UUIDS.G2_OTA_WRITE, bytes.length, false));
    expect((await writing).ok).toBe(true);
  });

  it('reports Renode OTA only when the OTA service is present', async () => {
    const { transport, sockets } = createFakeTransport();
    const connecting = transport.connect(DEVICE_IDENTITIES.g2_r, new AbortController().signal);
    await waitFor(() => sockets.length === 1 && sockets[0]!.sent.length > 0);
    const socket = sockets[0]!;
    socket.receive(connectResponseMessage(socket.commands()[0]!.requestId, 'g2_r', 1, RENODE_METADATA, false));
    const result = await connecting;
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value.capabilities.g2Ota).toBe(false);
  });

  it('enables the Renode microphone only when the bridge reports dual firmware', async () => {
    const { transport, sockets } = createFakeTransport();
    expect(transport.capabilities.g2LeftMic).toBe(false);
    const pending = transport.connect(DEVICE_IDENTITIES.g2_l, new AbortController().signal);
    await waitFor(() => Boolean(sockets[0]?.sent.length));
    const socket = sockets[0]!;
    socket.receive(connectResponseMessage(socket.commands()[0]!.requestId, 'g2_l', 1, {
      ...RENODE_METADATA, g2LeftMic: true,
    }));
    expect((await pending).ok).toBe(true);
    expect(transport.capabilities.g2LeftMic).toBe(true);
    await transport.close();
  });

  it('captures malformed diagnostics, updates metadata from connect, and drops stale notifications and disconnects', async () => {
    const { transport, sockets } = createFakeTransport({
      config: { requestTimeoutMs: 200, writeQueueLimit: 2 },
    });
    expect(sockets).toHaveLength(0);
    const connectPromise = transport.connect(DEVICE_IDENTITIES.g2_l, new AbortController().signal);
    await waitFor(() => sockets.length === 1);
    const fake = sockets[0];
    if (fake === undefined) throw new Error('missing fake socket');
    await waitFor(() => fake.sent.length >= 1);
    const connectCommand = fake.commands()[0];
    if (connectCommand === undefined) throw new Error('missing connect command');
    expect(connectCommand.type).toBe('connect');
    expect(connectCommand.peer).toBe('g2_l');
    fake.receive(connectResponseMessage(connectCommand.requestId, 'g2_l', 1, RENODE_METADATA));
    const outcome = await connectPromise;
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) throw new Error('connect failed');
    const connection = outcome.value;
    expect(connection.generation).toBe(1);
    expect(connection.capabilities).toEqual({
      backend: 'renode',
      executesFirmware: true,
      bondControl: false,
      modeledRingBinding: true,
      macAddress: true,
      g2LeftMic: false,
      g2Ota: true,
      r1Dfu: true,
    });
    expect((connection as EmulatorGattConnection).writeOtaBlock).toBeUndefined();
    expect(transport.capabilities).toEqual(connection.capabilities);

    const notifications: GattNotification[] = [];
    connection.onNotification((notification) => notifications.push(notification));
    fake.receiveRaw('{not-json');
    fake.receive({ type: 'response', command: 'scan_start', requestId: 'scan-x', result: { nope: true } });
    fake.receiveBinary(Uint8Array.of(0x00, 0x01));
    expect(transport.diagnostics.filter((diagnostic) => diagnostic.kind === 'malformed_message'))
      .toHaveLength(3);

    const staleConnectionId = makeConnectionId('g2_l', 2);
    const activeConnectionId = makeConnectionId('g2_l', 1);
    if (staleConnectionId === null || activeConnectionId === null) {
      throw new Error('could not build connection ids');
    }
    fake.receive(notificationMessage(
      staleConnectionId,
      'g2_l',
      2,
      GATT_UUIDS.G2_RENDER_NOTIFY,
      GATT_UUIDS.G2_RENDER_SERVICE,
      Uint8Array.of(1, 2),
      4,
    ));
    expect(notifications).toHaveLength(0);
    fake.receive(notificationMessage(
      activeConnectionId,
      'g2_l',
      1,
      GATT_UUIDS.G2_RENDER_NOTIFY,
      GATT_UUIDS.G2_RENDER_SERVICE,
      Uint8Array.of(9, 8, 7),
      5,
    ));
    expect(notifications).toHaveLength(1);
    expect(notifications[0]?.characteristic).toBe(GATT_UUIDS.G2_RENDER_NOTIFY);
    expect(Array.from(notifications[0]?.data ?? [])).toEqual([9, 8, 7]);
    expect(notifications[0]?.sequence).toBe(5);

    fake.receive({
      type: 'disconnected',
      connectionId: staleConnectionId,
      peer: 'g2_l',
      generation: 2,
      reason: 'replaced',
    });
    expect(connection.connected).toBe(true);
    fake.receive({
      type: 'disconnected',
      connectionId: activeConnectionId,
      peer: 'g2_l',
      generation: 1,
      reason: 'replaced',
    });
    expect(connection.connected).toBe(false);
    const closedWrite = await connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(1), false);
    expect(closedWrite.ok).toBe(false);
    if (!closedWrite.ok) expect(closedWrite.error.code).toBe('stale_connection');
  });

  it('times out pending requests, aborts connect, and cleans up late connect responses', async () => {
    const { transport, sockets } = createFakeTransport({
      config: { requestTimeoutMs: 40 },
    });
    const timeoutOutcome = await transport.connect(DEVICE_IDENTITIES.g2_r, new AbortController().signal);
    expect(timeoutOutcome.ok).toBe(false);
    if (!timeoutOutcome.ok) expect(timeoutOutcome.error.code).toBe('request_timeout');
    const fake = sockets[0];
    if (fake === undefined) throw new Error('missing fake socket');
    await waitFor(() => fake.sent.length >= 1);
    const connectCommand = fake.commands()[0];
    if (connectCommand === undefined) throw new Error('missing connect command');
    fake.receive(connectResponseMessage(connectCommand.requestId, 'g2_r', 1, RENODE_METADATA));
    await waitFor(() => fake.sent.length >= 2);
    const cleanupCommand = fake.commands()[1];
    if (cleanupCommand === undefined) throw new Error('missing cleanup command');
    expect(cleanupCommand.type).toBe('disconnect');
    expect(cleanupCommand.connectionId).toBe('conn-g2_r-1');

    const { transport: abortTransport, sockets: abortSockets } = createFakeTransport({
      config: { requestTimeoutMs: 500 },
    });
    const controller = new AbortController();
    const abortedConnect = abortTransport.connect(DEVICE_IDENTITIES.g2_r, controller.signal);
    await waitFor(() => abortSockets.length === 1);
    const abortSocket = abortSockets[0];
    if (abortSocket === undefined) throw new Error('missing abort fake socket');
    await waitFor(() => abortSocket.sent.length >= 1);
    const abortedConnectCommand = abortSocket.commands()[0];
    if (abortedConnectCommand === undefined) throw new Error('missing aborted connect command');
    controller.abort();
    const abortedOutcome = await abortedConnect;
    expect(abortedOutcome.ok).toBe(false);
    if (!abortedOutcome.ok) expect(abortedOutcome.error.code).toBe('aborted');
    abortSocket.receive(
      connectResponseMessage(abortedConnectCommand.requestId, 'g2_r', 1, RENODE_METADATA),
    );
    await waitFor(() => abortSocket.sent.length >= 2);
    const abortedCleanup = abortSocket.commands()[1];
    if (abortedCleanup === undefined) throw new Error('missing aborted cleanup command');
    expect(abortedCleanup.type).toBe('disconnect');
    expect(abortedCleanup.connectionId).toBe('conn-g2_r-1');
  });

  it('closes a timed-out write without sending queued writes and permits reconnect', async () => {
    const { transport, sockets } = createFakeTransport({ config: { requestTimeoutMs: 60 } });
    const connecting = transport.connect(DEVICE_IDENTITIES.g2_r, new AbortController().signal);
    await waitFor(() => (sockets[0]?.sent.length ?? 0) >= 1);
    const fake = sockets[0]!;
    const connect = fake.commands()[0]!;
    fake.receive(connectResponseMessage(connect.requestId, 'g2_r', 1, RENODE_METADATA));
    const result = await connecting;
    if (!result.ok) throw new Error('connect failed');
    const connection = result.value;
    const disconnected = vi.fn();
    connection.onDisconnected?.(disconnected);
    const first = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(1), false);
    const queued = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(2), false);
    const firstResult = await first;
    expect(firstResult.ok ? null : firstResult.error.code).toBe('request_timeout');
    expect((await queued).ok).toBe(false);
    expect(connection.connected).toBe(false);
    expect(disconnected).toHaveBeenCalledOnce();
    expect(fake.commands().filter((command) => command.type === 'write')).toHaveLength(1);
    const reconnecting = transport.connect(DEVICE_IDENTITIES.g2_r, new AbortController().signal);
    await waitFor(() => fake.commands().filter((command) => command.type === 'connect').length === 2);
    const secondConnect = fake.commands().filter((command) => command.type === 'connect')[1]!;
    fake.receive(connectResponseMessage(secondConnect.requestId, 'g2_r', 2, RENODE_METADATA));
    const reconnected = await reconnecting;
    expect(reconnected.ok).toBe(true);
    await transport.close();
  });

  it('waits longer than the base request timeout for a firmware-executing emulator', async () => {
    vi.useFakeTimers();
    cleanups.push(() => {
      vi.useRealTimers();
    });
    const { transport, sockets } = createFakeTransport();
    let settled = false;
    const connecting = transport.connect(DEVICE_IDENTITIES.r1, new AbortController().signal);
    void connecting.then(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(2 * EMULATOR_GATT_DEFAULT_CONFIG.requestTimeoutMs);
    expect(settled).toBe(false);
    const connectCommand = sockets[0]?.commands()[0];
    if (connectCommand === undefined) throw new Error('missing connect command');
    sockets[0]?.receive(connectResponseMessage(connectCommand.requestId, 'r1', 1, RENODE_METADATA));
    expect((await connecting).ok).toBe(true);
  });

  it.each([
    { backend: 'qemu', executesFirmware: true },
    { backend: 'renode', executesFirmware: false },
  ])('rejects a connection to a bridge reporting $backend with executesFirmware=$executesFirmware', async (metadata) => {
    const { transport, sockets } = createFakeTransport();
    const connecting = transport.connect(DEVICE_IDENTITIES.g2_r, new AbortController().signal);
    await waitFor(() => (sockets[0]?.sent.length ?? 0) >= 1);
    const fake = sockets[0]!;
    fake.receive(connectResponseMessage(fake.commands()[0]!.requestId, 'g2_r', 1, metadata as EmulatorMetadata));

    const outcome = await connecting;

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('protocol_error');
      expect(outcome.error.message).toContain('needs the original firmware on Renode');
    }
    await waitFor(() => fake.commands().length >= 2);
    expect(fake.commands()[1]?.type).toBe('disconnect');
  });

  it('keeps a write the bridge acknowledged when the disconnect arrives in the same burst', async () => {
    const { transport, sockets } = createFakeTransport({ config: { requestTimeoutMs: 500 } });
    const connectPromise = transport.connect(DEVICE_IDENTITIES.g2_l, new AbortController().signal);
    await waitFor(() => sockets.length === 1);
    const fake = sockets[0];
    if (fake === undefined) throw new Error('missing fake socket');
    await waitFor(() => fake.sent.length >= 1);
    const connectCommand = fake.commands()[0];
    if (connectCommand === undefined) throw new Error('missing connect command');
    fake.receive(connectResponseMessage(connectCommand.requestId, 'g2_l', 1, RENODE_METADATA));
    const outcome = await connectPromise;
    if (!outcome.ok) throw new Error('connect failed');
    const connection = outcome.value;
    const connectionId = makeConnectionId('g2_l', 1);
    if (connectionId === null) throw new Error('could not build connection id');

    const acknowledged = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(1), false);
    const queued = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(2), false);
    await waitFor(() => fake.sent.length >= 2);
    const writeCommand = fake.commands()[1];
    if (writeCommand === undefined) throw new Error('missing write command');
    // A peer that resets right after acting on a write: the ack and the drop share one socket read.
    fake.receive(writeResponseMessage(writeCommand.requestId, connectionId, GATT_UUIDS.G2_CONTROL_WRITE, 1, false));
    fake.receive({ type: 'disconnected', connectionId, peer: 'g2_l', generation: 1, reason: 'peer_disconnected' });

    expect(await acknowledged).toEqual({ ok: true, value: undefined });
    const dropped = await queued;
    expect(dropped.ok).toBe(false);
    if (!dropped.ok) expect(dropped.error.code).toBe('disconnected');
    expect(connection.connected).toBe(false);
    await transport.close();
  });

  it('bounds and serializes writes, terminates pending work on close, and rejects unsupported reads', async () => {
    const { transport, sockets } = createFakeTransport({
      config: { requestTimeoutMs: 500, writeQueueLimit: 2 },
    });
    const connectPromise = transport.connect(DEVICE_IDENTITIES.g2_l, new AbortController().signal);
    await waitFor(() => sockets.length === 1);
    const fake = sockets[0];
    if (fake === undefined) throw new Error('missing fake socket');
    await waitFor(() => fake.sent.length >= 1);
    const connectCommand = fake.commands()[0];
    if (connectCommand === undefined) throw new Error('missing connect command');
    fake.receive(connectResponseMessage(connectCommand.requestId, 'g2_l', 1, RENODE_METADATA));
    const outcome = await connectPromise;
    if (!outcome.ok) throw new Error('connect failed');
    const connection = outcome.value;
    const activeConnectionId = makeConnectionId('g2_l', 1);
    if (activeConnectionId === null) throw new Error('could not build connection id');

    const readOutcome = await connection.read(GATT_UUIDS.G2_CONTROL_NOTIFY);
    expect(readOutcome.ok).toBe(false);
    if (!readOutcome.ok) expect(readOutcome.error.code).toBe('characteristic_not_readable');

    const p1 = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(1), false);
    const p2 = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(2), false);
    const p3 = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(3), false);
    const p4 = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(4), false);
    const p4Outcome = await p4;
    expect(p4Outcome.ok).toBe(false);
    if (!p4Outcome.ok) expect(p4Outcome.error.code).toBe('queue_overflow');
    expect(fake.sent).toHaveLength(2);
    const firstWrite = fake.commands()[1];
    if (firstWrite === undefined) throw new Error('missing first write command');
    expect(firstWrite.type).toBe('write');
    expect(firstWrite.data).toBe(encodeBase64(Uint8Array.of(1)));
    fake.receive(writeResponseMessage(
      firstWrite.requestId,
      activeConnectionId,
      GATT_UUIDS.G2_CONTROL_WRITE,
      1,
      false,
    ));
    expect(await p1).toEqual({ ok: true, value: undefined });
    await waitFor(() => fake.sent.length >= 3);
    const secondWrite = fake.commands()[2];
    if (secondWrite === undefined) throw new Error('missing second write command');
    expect(secondWrite.data).toBe(encodeBase64(Uint8Array.of(2)));
    fake.receive(writeResponseMessage(
      secondWrite.requestId,
      activeConnectionId,
      GATT_UUIDS.G2_CONTROL_WRITE,
      1,
      false,
    ));
    expect(await p2).toEqual({ ok: true, value: undefined });
    await waitFor(() => fake.sent.length >= 4);
    const thirdWrite = fake.commands()[3];
    if (thirdWrite === undefined) throw new Error('missing third write command');
    expect(thirdWrite.data).toBe(encodeBase64(Uint8Array.of(3)));
    fake.receive(writeResponseMessage(
      thirdWrite.requestId,
      activeConnectionId,
      GATT_UUIDS.G2_CONTROL_WRITE,
      1,
      false,
    ));
    expect(await p3).toEqual({ ok: true, value: undefined });

    const pendingWrite = connection.write(GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(5), false);
    await waitFor(() => fake.sent.length >= 5);
    await transport.close();
    const pendingOutcome = await pendingWrite;
    expect(pendingOutcome.ok).toBe(false);
    if (!pendingOutcome.ok) expect(pendingOutcome.error.code).toBe('transport_disposed');
    expect(connection.connected).toBe(false);
    expect(fake.readyState).toBe(3);
    const afterClose = await transport.connect(DEVICE_IDENTITIES.r1, new AbortController().signal);
    expect(afterClose.ok).toBe(false);
    if (!afterClose.ok) expect(afterClose.error.code).toBe('transport_disposed');
    const scanFailure = await transport.scan(new AbortController().signal).next().then(
      () => null,
      (error: unknown) => error,
    );
    expect(scanFailure).toBeInstanceOf(EmulatorGattTransportError);
  });

  it('fails a session connect to a ring in its bootloader with service_not_found, like ble-plx', async () => {
    const emulator = openEmulator(PAIR);
    emulator.sendWire('r1', 'buttonless', '01');
    const bridge = await openBridge({ emulator });
    const transport = createTransport(bridge);

    const outcome = await transport.connect(DEVICE_IDENTITIES.r1, new AbortController().signal);

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(outcome.error.code).toBe('service_not_found');
    const glasses = await transport.connect(DEVICE_IDENTITIES.g2_l, new AbortController().signal);
    expect(glasses.ok).toBe(true);
    if (glasses.ok) await glasses.value.disconnect();
  });

  it('reports a buttonless write without indications as write_failed with the ATT 0xFD message, like ble-plx', async () => {
    const bridge = await openBridge();
    const transport = createTransport(bridge);
    const link = await transport.connectFirmware(DEVICE_IDENTITIES.r1, 'r1_dfu_buttonless', new AbortController().signal);
    if (!link.ok) throw new Error(link.error.message);

    const outcome = await link.value.write(GATT_UUIDS.R1_DFU_BUTTONLESS, Uint8Array.of(1), true);

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('write_failed');
      expect(outcome.error.message).toContain('0xFD');
    }
  });
});
