import { afterEach, describe, expect, it } from 'vitest';
import { DeviceClassifier } from '../../../../packages/protocol/src/model/device-classifier.ts';
import { DeviceFamily, Side } from '../../../../packages/protocol/src/model/models.ts';
import {
  GATT_DEFAULT_MTU,
  GATT_ERROR_CODES,
  GATT_UUIDS,
  decodeBase64,
  encodeBase64,
  makeConnectionId,
  parseServerMessage,
  type Advertisement,
  type ConnectionId,
  type ConnectionInfo,
  type ErrorMessage,
  type ServerMessage,
} from '@hyperlapse122/odd-realities-protocol/transport';
import { openEmulator, type Emulator } from '../../src/index.ts';
import { startGattBridge, type GattBridgeOptions, type GattBridgeServer } from '../../src/gatt-bridge.ts';
import { RawGattClient, expectCloseStatus } from '../../src/gatt-client.ts';
import { wireWrites } from './wire-writes.ts';
import { G2FrameCodec } from '../../../../packages/protocol/src/g2/frame.ts';
import { awaitingFirmware, DUAL, DUAL_OTA, G2_ONLY, openLeftMic, PAIR, R1_ONLY, speakIntoLeftMic } from './renode.ts';

const cleanup: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) {
    await close();
  }
});

async function openBridge(
  options: GattBridgeOptions = { emulatorOptions: R1_ONLY },
): Promise<GattBridgeServer> {
  const bridge = await startGattBridge(options);
  cleanup.push(() => bridge.close());
  return bridge;
}

async function openClient(bridge: GattBridgeServer, options: { queryToken?: boolean } = {}): Promise<RawGattClient> {
  const startup = bridge.startup();
  const client = awaitingFirmware(await RawGattClient.connect(startup.url, startup.token, {
    queryToken: options.queryToken === true,
  }));
  cleanup.push(() => client.close());
  return client;
}

function expectResponse(message: ServerMessage): Extract<ServerMessage, { type: 'response' }> {
  if (message.type !== 'response') {
    throw new Error(`expected response, got ${JSON.stringify(message)}`);
  }
  return message;
}

function expectError(message: ServerMessage, code: string): ErrorMessage {
  if (message.type !== 'error') {
    throw new Error(`expected error ${code}, got ${JSON.stringify(message)}`);
  }
  expect(message.code).toBe(code);
  return message;
}

function requireError(message: ServerMessage): ErrorMessage {
  if (message.type !== 'error') {
    throw new Error(`expected error, got ${JSON.stringify(message)}`);
  }
  return message;
}

async function connect(client: RawGattClient, peer: 'g2_r' | 'g2_l' | 'r1'): Promise<ConnectionInfo> {
  const message = await client.request({ type: 'connect', peer });
  const response = expectResponse(message);
  if (response.command !== 'connect') throw new Error('expected connect response');
  return response.result;
}

async function subscribe(
  client: RawGattClient,
  connectionId: ConnectionId,
  characteristic: string,
  enable = true,
): Promise<void> {
  const response = expectResponse(await client.request({
    type: 'subscribe',
    connectionId,
    characteristic,
    enable,
  }));
  expect(response.command).toBe('subscribe');
}

function wireOutHex(emulator: Emulator, seq: number): string | null {
  const event = emulator.events(seq - 1, undefined, 1).find((candidate) => candidate.seq === seq);
  return event?.kind === 'wire_out' && typeof event.data.hex === 'string' ? event.data.hex : null;
}

async function writeBase64(
  client: RawGattClient,
  connectionId: ConnectionId,
  characteristic: string,
  dataBase64: string,
  withResponse = false,
): Promise<ServerMessage> {
  return client.request({
    type: 'write',
    connectionId,
    characteristic,
    data: dataBase64,
    withResponse,
  });
}

/** A G2 frame `length` bytes long: the emulator takes only AA-framed bytes on the control characteristic. */
function framed(length: number): Uint8Array {
  const [frame] = G2FrameCodec.encode(0x70, new Uint8Array(length - 10), 1, true, 1, 2, 517);
  if (frame?.length !== length) throw new Error(`G2 frame is not ${length} bytes`);
  return frame;
}

describe('raw GATT WebSocket bridge transport', () => {
  it('rejects unauthenticated upgrades and accepts Authorization and query tokens', async () => {
    const bridge = await openBridge();
    const startup = bridge.startup();
    expect(startup.url.startsWith('ws://127.0.0.1:')).toBe(true);
    expect(startup.token.length).toBeGreaterThan(20);

    expect(await expectCloseStatus(startup.url, 'wrong-token')).toBe(401);
    expect(await expectCloseStatus(startup.url, startup.token, { authorization: false })).toBe(401);
    expect(await expectCloseStatus(startup.url, 'wrong-token', { authorization: false, queryToken: true })).toBe(401);
    expect(await expectCloseStatus(startup.url, startup.token, { authorization: false })).toBe(401);

    const headerClient = awaitingFirmware(await RawGattClient.connect(startup.url, startup.token));
    cleanup.push(() => headerClient.close());
    const scan = expectResponse(await headerClient.request({ type: 'scan_start' }));
    expect(scan.command).toBe('scan_start');
    expect(headerClient.parseFailures).toEqual([]);

    const queryClient = await openClient(bridge, { queryToken: true });
    const stop = expectResponse(await queryClient.request({ type: 'scan_stop' }));
    expect(stop.command).toBe('scan_stop');
    expect(queryClient.parseFailures).toEqual([]);
  });

  it('advertises deterministic classifier-compatible peers with locally administered addresses', async () => {
    const first = await openBridge({ emulatorOptions: DUAL_OTA });
    const client = await openClient(first);
    const scan = expectResponse(await client.request({ type: 'scan_start' }));
    if (scan.command !== 'scan_start') throw new Error('expected scan_start response');
    expect(scan.result.scanning).toBe(true);
    const advertisements = scan.result.advertisements;
    expect(advertisements).toHaveLength(3);
    const byPeer = new Map(advertisements.map((advertisement) => [advertisement.peer, advertisement]));
    const g2r = byPeer.get('g2_r');
    const g2l = byPeer.get('g2_l');
    const r1 = byPeer.get('r1');
    if (g2r === undefined || g2l === undefined || r1 === undefined) throw new Error('missing advertisement');
    expect(DeviceClassifier.classify(g2r.name)).toEqual([DeviceFamily.G2, Side.RIGHT]);
    expect(DeviceClassifier.classify(g2l.name)).toEqual([DeviceFamily.G2, Side.LEFT]);
    expect(DeviceClassifier.classify(r1.name)).toEqual([DeviceFamily.R1, null]);
    expect(DeviceClassifier.pairKey(g2r.name)).toBe(DeviceClassifier.pairKey(g2l.name));

    const addresses = advertisements.map((advertisement) => advertisement.address);
    expect(new Set(addresses).size).toBe(3);
    for (const address of addresses) {
      expect(address).toMatch(/^(?:[0-9A-F]{2}:){5}[0-9A-F]{2}$/);
      const firstOctet = Number.parseInt(address.slice(0, 2), 16);
      expect(firstOctet & 0x01).toBe(0);
      expect(firstOctet & 0x02).toBe(0x02);
    }
    expect(g2r.serviceUuids).toEqual([
      GATT_UUIDS.G2_CONTROL_SERVICE,
      GATT_UUIDS.G2_FILE_SERVICE,
      GATT_UUIDS.G2_OTA_SERVICE,
    ]);
    expect(g2l.serviceUuids).toEqual([
      GATT_UUIDS.G2_CONTROL_SERVICE,
      GATT_UUIDS.G2_RENDER_SERVICE,
      GATT_UUIDS.G2_FILE_SERVICE,
      GATT_UUIDS.G2_OTA_SERVICE,
    ]);
    expect(r1.serviceUuids).toEqual([GATT_UUIDS.R1_MAIN_SERVICE, GATT_UUIDS.R1_DFU_SERVICE]);
    for (const advertisement of advertisements) {
      expect(advertisement.connectable).toBe(true);
      expect(advertisement.emulator).toEqual({ backend: 'renode', executesFirmware: true, g2LeftMic: true });
    }

    const advertisementMessages: Advertisement[] = [];
    for (let index = 0; index < 3; index += 1) {
      const message = await client.waitForMessage((candidate) => candidate.type === 'advertisement');
      if (message.type !== 'advertisement') throw new Error('expected advertisement');
      expect(parseServerMessage(message).ok).toBe(true);
      advertisementMessages.push(message.advertisement);
    }
    expect(advertisementMessages.map((advertisement) => advertisement.peer)).toEqual(['g2_r', 'g2_l', 'r1']);

    await client.close();
    await first.close();
    const second = await openBridge({ emulatorOptions: DUAL_OTA });
    const secondClient = await openClient(second);
    const secondScan = expectResponse(await secondClient.request({ type: 'scan_start' }));
    if (secondScan.command !== 'scan_start') throw new Error('expected scan_start response');
    expect(secondScan.result.advertisements.map((advertisement) => [advertisement.peer, advertisement.address, advertisement.name]))
      .toEqual(advertisements.map((advertisement) => [advertisement.peer, advertisement.address, advertisement.name]));
    expect(client.parseFailures).toEqual([]);
    expect(secondClient.parseFailures).toEqual([]);
  });

  it('connects each peer with matching identity, generation, MTU and full characteristic mappings', async () => {
    const bridge = await openBridge({ emulatorOptions: DUAL_OTA });
    const client = await openClient(bridge);
    for (const peer of ['g2_r', 'g2_l', 'r1'] as const) {
      const info = await connect(client, peer);
      expect(info.peer).toBe(peer);
      expect(info.generation).toBe(1);
      expect(info.mtu).toBe(GATT_DEFAULT_MTU);
      expect(info.emulator).toEqual({ backend: 'renode', executesFirmware: true, g2LeftMic: true });
      expect(DeviceClassifier.sideOf(info.name)).toBe(peer === 'r1' ? null : peer === 'g2_r' ? Side.RIGHT : Side.LEFT);
      const characteristicUuids = info.services.flatMap((service) => service.characteristics.map((characteristic) => characteristic.uuid));
      if (peer === 'g2_r') {
        expect(characteristicUuids).toEqual([
          GATT_UUIDS.DEVICE_NAME,
          GATT_UUIDS.G2_CONTROL_WRITE,
          GATT_UUIDS.G2_CONTROL_NOTIFY,
          GATT_UUIDS.G2_FILE_WRITE,
          GATT_UUIDS.G2_FILE_NOTIFY,
          GATT_UUIDS.G2_OTA_WRITE,
          GATT_UUIDS.G2_OTA_NOTIFY,
        ]);
      } else if (peer === 'g2_l') {
        expect(characteristicUuids).toEqual([
          GATT_UUIDS.DEVICE_NAME,
          GATT_UUIDS.G2_CONTROL_WRITE,
          GATT_UUIDS.G2_CONTROL_NOTIFY,
          GATT_UUIDS.G2_RENDER_NOTIFY,
          GATT_UUIDS.G2_FILE_WRITE,
          GATT_UUIDS.G2_FILE_NOTIFY,
          GATT_UUIDS.G2_OTA_WRITE,
          GATT_UUIDS.G2_OTA_NOTIFY,
        ]);
      } else {
        expect(characteristicUuids).toEqual([
          GATT_UUIDS.DEVICE_NAME,
          GATT_UUIDS.R1_MAIN_WRITE,
          GATT_UUIDS.R1_MAIN_NOTIFY,
          GATT_UUIDS.R1_DFU_BUTTONLESS,
        ]);
      }
    }
    expect(client.parseFailures).toEqual([]);
  });

  it('gates subscriptions on CCCD, validates characteristic mappings, and negotiates MTU', async () => {
    const bridge = await openBridge({ emulatorOptions: PAIR });
    const client = await openClient(bridge);
    const g2 = await connect(client, 'g2_r');
    await subscribe(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_NOTIFY);
    const unsubscribe = expectResponse(await client.request({
      type: 'subscribe',
      connectionId: g2.connectionId,
      characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY,
      enable: false,
    }));
    if (unsubscribe.command !== 'subscribe') throw new Error('expected subscribe response');
    expect(unsubscribe.result.subscribed).toBe(false);

    const notNotifiable = expectError(await client.request({
      type: 'subscribe',
      connectionId: g2.connectionId,
      characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
      enable: true,
    }), GATT_ERROR_CODES.CHARACTERISTIC_NOT_NOTIFIABLE);
    expect(notNotifiable.requestId).toBeTypeOf('string');

    const wrongPeer = expectError(await client.request({
      type: 'subscribe',
      connectionId: g2.connectionId,
      characteristic: GATT_UUIDS.R1_MAIN_NOTIFY,
      enable: true,
    }), GATT_ERROR_CODES.CHARACTERISTIC_NOT_AVAILABLE);
    expect(wrongPeer.requestId).toBeTypeOf('string');

    const mtuResponse = expectResponse(await client.request({
      type: 'request_mtu',
      connectionId: g2.connectionId,
      mtu: 247,
    }));
    if (mtuResponse.command !== 'request_mtu') throw new Error('expected request_mtu response');
    expect(mtuResponse.result).toEqual({ connectionId: g2.connectionId, mtu: 247, previousMtu: 23 });

    expectError(await client.request({
      type: 'request_mtu',
      connectionId: g2.connectionId,
      mtu: 22,
    }), GATT_ERROR_CODES.INVALID_MTU);
    expectError(await client.request({
      type: 'request_mtu',
      connectionId: g2.connectionId,
      mtu: 518,
    }), GATT_ERROR_CODES.INVALID_MTU);

    const g2WithResponse = expectError(
      await writeBase64(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, encodeBase64(Uint8Array.of(1)), true),
      GATT_ERROR_CODES.WRITE_TYPE_NOT_SUPPORTED,
    );
    expect(g2WithResponse.requestId).toBeTypeOf('string');

    const app = await connect(client, 'r1');
    expectError(await client.request({
      type: 'subscribe',
      connectionId: app.connectionId,
      characteristic: GATT_UUIDS.R1_DFU_CONTROL,
      enable: true,
    }), GATT_ERROR_CODES.CHARACTERISTIC_NOT_AVAILABLE);
    const withoutIndications = expectError(
      await writeBase64(client, app.connectionId, GATT_UUIDS.R1_DFU_BUTTONLESS, encodeBase64(Uint8Array.of(1)), true),
      GATT_ERROR_CODES.ATT_ERROR,
    );
    expect(withoutIndications.message).toContain('0xFD');
    await subscribe(client, app.connectionId, GATT_UUIDS.R1_DFU_BUTTONLESS);
    expectResponse(
      await writeBase64(client, app.connectionId, GATT_UUIDS.R1_DFU_BUTTONLESS, encodeBase64(Uint8Array.of(1)), true),
    );
    await client.waitForMessage(
      (message) => message.type === 'disconnected' && message.connectionId === app.connectionId,
      1000,
    );
    const r1 = await connect(client, 'r1');
    await subscribe(client, r1.connectionId, GATT_UUIDS.R1_DFU_CONTROL);
    expectError(
      await writeBase64(client, r1.connectionId, GATT_UUIDS.R1_MAIN_WRITE, encodeBase64(Uint8Array.of(1)), true),
      GATT_ERROR_CODES.CHARACTERISTIC_NOT_AVAILABLE,
    );
    expectError(
      await writeBase64(client, r1.connectionId, GATT_UUIDS.R1_DFU_CONTROL, encodeBase64(Uint8Array.of(1)), false),
      GATT_ERROR_CODES.WRITE_TYPE_NOT_SUPPORTED,
    );
    expectError(
      await writeBase64(client, r1.connectionId, GATT_UUIDS.R1_DFU_PACKET, encodeBase64(Uint8Array.of(1)), true),
      GATT_ERROR_CODES.WRITE_TYPE_NOT_SUPPORTED,
    );
    const packetWrite = expectResponse(
      await writeBase64(client, r1.connectionId, GATT_UUIDS.R1_DFU_PACKET, encodeBase64(Uint8Array.of(1)), false),
    );
    if (packetWrite.command !== 'write') throw new Error('expected write response');
    expect(packetWrite.result.written).toBe(1);
    expect(client.parseFailures).toEqual([]);
  });

  it.skipIf(!process.env.ODD_EMULATOR_WIRE_SCHEMA)('enforces ATT MTU on writes without fragmenting notifications', async () => {
    const bridge = await openBridge({ emulatorOptions: DUAL });
    openLeftMic(bridge.emulator);
    const client = await openClient(bridge);
    const g2 = await connect(client, 'g2_r');
    await subscribe(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_NOTIFY);
    expectError(
      await writeBase64(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, encodeBase64(new Uint8Array(21)), false),
      GATT_ERROR_CODES.MTU_EXCEEDED,
    );
    const acceptedAtDefault = expectResponse(
      await writeBase64(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, encodeBase64(framed(20)), false),
    );
    if (acceptedAtDefault.command !== 'write') throw new Error('expected write response');
    expect(acceptedAtDefault.result.written).toBe(20);

    expectResponse(await client.request({ type: 'request_mtu', connectionId: g2.connectionId, mtu: 247 }));
    expectError(
      await writeBase64(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, encodeBase64(new Uint8Array(245)), false),
      GATT_ERROR_CODES.MTU_EXCEEDED,
    );
    const acceptedAt247 = expectResponse(
      await writeBase64(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, encodeBase64(framed(244)), false),
    );
    if (acceptedAt247.command !== 'write') throw new Error('expected write response');
    expect(acceptedAt247.result.written).toBe(244);

    const mic = await connect(client, 'g2_l');
    expectResponse(await client.request({ type: 'request_mtu', connectionId: mic.connectionId, mtu: 23 }));
    await subscribe(client, mic.connectionId, GATT_UUIDS.G2_RENDER_NOTIFY);
    speakIntoLeftMic(bridge.emulator);
    const notification = await client.nextNotification((message) => message.connectionId === mic.connectionId);
    expect(notification.peer).toBe('g2_l');
    expect(notification.service).toBe(GATT_UUIDS.G2_RENDER_SERVICE);
    expect(notification.characteristic).toBe(GATT_UUIDS.G2_RENDER_NOTIFY);
    expect(notification.length).toBe(205);
    expect(notification.length).toBeGreaterThan(23 - 3);
    const bytes = decodeBase64(notification.data);
    if (bytes === null) throw new Error('invalid notification base64');
    expect(bytes).toHaveLength(205);
    expect(Buffer.from(bytes).toString('hex')).toBe(wireOutHex(bridge.emulator, notification.seq));
    expect(client.parseFailures).toEqual([]);
  });

  it('reports unknown commands, invalid base64, invalid JSON and connection errors with request ids', async () => {
    const bridge = await openBridge({ emulatorOptions: G2_ONLY });
    const client = await openClient(bridge);
    const g2 = await connect(client, 'g2_r');

    client.sendText(JSON.stringify({ type: 'no_such_command', requestId: 'unknown-1' }));
    const unknown = await client.waitForMessage(
      (message) => message.type === 'error' && message.requestId === 'unknown-1',
    );
    expect(requireError(unknown).code).toBe(GATT_ERROR_CODES.UNKNOWN_COMMAND);

    client.sendText('{not-json');
    const invalidJson = await client.waitForMessage(
      (message) => message.type === 'error' && message.code === GATT_ERROR_CODES.INVALID_JSON,
    );
    expect(requireError(invalidJson).requestId).toBeNull();

    const invalidBase64 = await writeBase64(
      client,
      g2.connectionId,
      GATT_UUIDS.G2_CONTROL_WRITE,
      '***not-base64***',
      false,
    );
    expect(expectError(invalidBase64, GATT_ERROR_CODES.INVALID_BASE64).requestId).toBeTypeOf('string');

    const unknownCharacteristic = await client.request({
      type: 'write',
      connectionId: g2.connectionId,
      characteristic: '00000000-0000-4000-8000-000000000000',
      data: '',
      withResponse: false,
    });
    expectError(unknownCharacteristic, GATT_ERROR_CODES.UNKNOWN_CHARACTERISTIC);

    const missing = makeConnectionId('g2_r', 999);
    if (missing === null) throw new Error('could not build connection id');
    expectError(
      await client.request({ type: 'disconnect', connectionId: missing }),
      GATT_ERROR_CODES.UNKNOWN_CONNECTION,
    );
    client.sendText(JSON.stringify({ type: 'disconnect', requestId: 'bad-conn', connectionId: 'nope' }));
    const invalidConnection = await client.waitForMessage(
      (message) => message.type === 'error' && message.requestId === 'bad-conn',
    );
    expect(requireError(invalidConnection).code).toBe(GATT_ERROR_CODES.INVALID_CONNECTION_ID);

    const disconnected = expectResponse(await client.request({
      type: 'disconnect',
      connectionId: g2.connectionId,
    }));
    expect(disconnected.command).toBe('disconnect');
    const disconnectedEvent = await client.waitForMessage(
      (message) => message.type === 'disconnected' && message.connectionId === g2.connectionId,
    );
    if (disconnectedEvent.type !== 'disconnected') throw new Error('expected disconnected event');
    expect(disconnectedEvent.reason).toBe('requested');

    expectError(
      await writeBase64(client, g2.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, '', false),
      GATT_ERROR_CODES.STALE_CONNECTION,
    );
    expectError(
      await client.request({ type: 'disconnect', connectionId: g2.connectionId }),
      GATT_ERROR_CODES.STALE_CONNECTION,
    );
    expect(client.parseFailures).toEqual([]);
  });

  it('bounds the per-connection write queue with explicit overflow errors', async () => {
    const bridge = await openBridge({
      emulatorOptions: G2_ONLY,
      maxWriteQueue: 2,
      pumpIntervalMs: 60,
      pumpStepMs: 10,
    });
    const client = await openClient(bridge);
    const g2 = await connect(client, 'g2_r');
    const payload = encodeBase64(framed(20));
    const requests = [];
    for (let index = 0; index < 6; index += 1) {
      requests.push(client.request({
        type: 'write',
        connectionId: g2.connectionId,
        characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
        data: payload,
        withResponse: false,
      }));
    }
    const results = await Promise.all(requests);
    const errors = results.filter((message): message is ErrorMessage => message.type === 'error');
    expect(errors.length).toBeGreaterThanOrEqual(4);
    for (const error of errors) {
      expect(error.code).toBe(GATT_ERROR_CODES.QUEUE_OVERFLOW);
      expect(error.requestId).not.toBeNull();
    }
    const successes = results.filter((message) => message.type === 'response');
    expect(successes).toHaveLength(2);
    expect(client.parseFailures).toEqual([]);
  });

  it.skipIf(!process.env.ODD_EMULATOR_WIRE_SCHEMA)('starts new connections at the current event sequence and invalidates stale generations', async () => {
    const bridge = await openBridge({ emulatorOptions: DUAL });
    const client = await openClient(bridge);
    const first = await connect(client, 'g2_l');
    await subscribe(client, first.connectionId, GATT_UUIDS.G2_RENDER_NOTIFY);
    openLeftMic(bridge.emulator);
    speakIntoLeftMic(bridge.emulator);
    const firstNotification = await client.nextNotification((message) => message.connectionId === first.connectionId);
    expect(firstNotification.generation).toBe(1);

    expectResponse(await client.request({ type: 'disconnect', connectionId: first.connectionId }));
    speakIntoLeftMic(bridge.emulator);
    await new Promise((resolve) => setTimeout(resolve, 40));
    // Nothing the firmware sent before this connection may reach it.
    const beforeSecond = bridge.emulator.lastEventSeq();

    const second = await connect(client, 'g2_l');
    expect(second.generation).toBe(2);
    await subscribe(client, second.connectionId, GATT_UUIDS.G2_RENDER_NOTIFY);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expectError(
      await client.request({
        type: 'subscribe',
        connectionId: first.connectionId,
        characteristic: GATT_UUIDS.G2_RENDER_NOTIFY,
        enable: true,
      }),
      GATT_ERROR_CODES.STALE_CONNECTION,
    );

    // The microphone stopped when the phone left.
    openLeftMic(bridge.emulator);
    speakIntoLeftMic(bridge.emulator);
    const secondNotification = await client.nextNotification((message) => message.connectionId === second.connectionId);
    expect(secondNotification.generation).toBe(2);
    const secondBytes = decodeBase64(secondNotification.data);
    if (secondBytes === null) throw new Error('invalid notification base64');
    expect(secondBytes).toHaveLength(205);
    expect(Buffer.from(secondBytes).toString('hex')).toBe(wireOutHex(bridge.emulator, secondNotification.seq));
    expect(secondNotification.seq).toBeGreaterThan(beforeSecond);
    expect(secondNotification.seq).toBeGreaterThan(firstNotification.seq);

    const replaced = await connect(client, 'g2_l');
    expect(replaced.generation).toBe(3);
    const replacedEvent = await client.waitForMessage(
      (message) => message.type === 'disconnected' && message.connectionId === second.connectionId,
    );
    if (replacedEvent.type !== 'disconnected') throw new Error('expected disconnected event');
    expect(replacedEvent.reason).toBe('replaced');
    expectError(
      await writeBase64(client, second.connectionId, GATT_UUIDS.G2_CONTROL_WRITE, '', false),
      GATT_ERROR_CODES.STALE_CONNECTION,
    );
    expectError(
      await writeBase64(client, replaced.connectionId, GATT_UUIDS.R1_MAIN_WRITE, '', false),
      GATT_ERROR_CODES.CHARACTERISTIC_NOT_AVAILABLE,
    );
    expect(client.parseFailures).toEqual([]);
  });
});

describe('raw GATT bridge device fidelity', () => {
  function serviceUuids(info: ConnectionInfo): string[] {
    return info.services.map((service) => service.uuid);
  }

  it('starts with the R1 mode the emulator is in, not an assumed application mode', async () => {
    const emulator = openEmulator(R1_ONLY);
    emulator.sendWire('r1', 'buttonless', '01');
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);

    const ring = await connect(client, 'r1');

    expect(serviceUuids(ring)).toEqual([GATT_UUIDS.R1_DFU_SERVICE]);
    expect(ring.services[0]?.characteristics.map((c) => c.uuid)).toEqual([
      GATT_UUIDS.R1_DFU_CONTROL,
      GATT_UUIDS.R1_DFU_PACKET,
    ]);
  });

  it('returns to application services when the ring is reset out of its bootloader', async () => {
    const bridge = await openBridge();
    const client = await openClient(bridge);
    const app = await connect(client, 'r1');
    await subscribe(client, app.connectionId, GATT_UUIDS.R1_DFU_BUTTONLESS);
    expectResponse(
      await writeBase64(client, app.connectionId, GATT_UUIDS.R1_DFU_BUTTONLESS, encodeBase64(Uint8Array.of(1)), true),
    );
    await client.waitForMessage(
      (message) => message.type === 'disconnected' && message.connectionId === app.connectionId,
      1000,
    );
    const bootloader = await connect(client, 'r1');
    expect(serviceUuids(bootloader)).toEqual([GATT_UUIDS.R1_DFU_SERVICE]);

    bridge.emulator.reset('r1');

    await client.waitForMessage(
      (message) => message.type === 'disconnected' && message.connectionId === bootloader.connectionId,
      1000,
    );
    const rebooted = await connect(client, 'r1');
    expect(serviceUuids(rebooted)).toEqual([GATT_UUIDS.GAP_SERVICE, GATT_UUIDS.R1_MAIN_SERVICE, GATT_UUIDS.R1_DFU_SERVICE]);
  });

  it('fails a write still queued when the ring reboots instead of delivering it to the new firmware', async () => {
    const emulator = openEmulator(R1_ONLY);
    const bridge = await openBridge({ emulator, clock: 'host' });
    const client = await openClient(bridge);
    const ring = await connect(client, 'r1');

    const since = emulator.lastEventSeq();
    const write = writeBase64(client, ring.connectionId, GATT_UUIDS.R1_MAIN_WRITE, encodeBase64(Uint8Array.of(1, 2)), true);
    // The bridge handles commands in order, so this answer means the write is queued.
    expectResponse(await client.request({ type: 'request_mtu', connectionId: ring.connectionId, mtu: 100 }));
    bridge.emulator.reset('r1');
    bridge.service();

    expectError(await write, GATT_ERROR_CODES.CONNECTION_CLOSED);
    expect(wireWrites(emulator, since)).toEqual([]);
  });

  it('hides firmware-update services the backend cannot serve', async () => {
    const emulator = openEmulator(DUAL_OTA);
    const capabilities = emulator.capabilities();
    emulator.capabilities = () => ({ ...capabilities, ota: false, dfu: false });
    const bridge = await openBridge({ emulator });
    const client = await openClient(bridge);

    const scan = expectResponse(await client.request({ type: 'scan_start' }));
    if (scan.command !== 'scan_start') throw new Error('expected scan_start response');
    const advertised = new Map(scan.result.advertisements.map((ad) => [ad.peer, ad.serviceUuids]));
    expect(advertised.get('g2_r')).toEqual([GATT_UUIDS.G2_CONTROL_SERVICE, GATT_UUIDS.G2_FILE_SERVICE]);
    expect(advertised.get('r1')).toEqual([GATT_UUIDS.R1_MAIN_SERVICE]);

    const glasses = await connect(client, 'g2_r');
    expect(serviceUuids(glasses)).toEqual([GATT_UUIDS.GAP_SERVICE, GATT_UUIDS.G2_CONTROL_SERVICE, GATT_UUIDS.G2_FILE_SERVICE]);
    const ring = await connect(client, 'r1');
    expect(serviceUuids(ring)).toEqual([GATT_UUIDS.GAP_SERVICE, GATT_UUIDS.R1_MAIN_SERVICE]);
  });
});
