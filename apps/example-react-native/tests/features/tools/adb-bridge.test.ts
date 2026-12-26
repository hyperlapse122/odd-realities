import { afterEach, describe, expect, it } from 'vitest';
import { G2FrameCodec, RingProtocol } from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import {
  createEvenAdbBridge,
  type AdbBridgeOs,
  type AdbBridgeState,
  type EvenAdbBridgeNativeModule,
} from '../../../modules/even-adb-bridge/src/even-adb-bridge';
import { trafficSummary } from '../../../src/features/tools/adb-bridge-summary';
import { createToolsSettingsFeature, type ToolsSettingsFeature } from '../../../src/features/tools';
import {
  createFixedClock,
  CompanionSession,
  type ActiveRole,
} from '@hyperlapse122/odd-realities-react-native/session';
import { DEFAULT_DEVICES, FakeConnection, FakeTransport } from '../../session/fake-transport';
import { waitFor } from '../../support/wait';

interface ToolsOnly {
  readonly tools: ToolsSettingsFeature;
}

type Listener = (event: unknown) => void;

/** Stands in for the native socket: records replies and broadcasts, and plays client requests. */
class FakeBridgeNative implements EvenAdbBridgeNativeModule {
  readonly listeners = new Map<string, Set<Listener>>();
  readonly replies: { readonly clientId: number; readonly line: string }[] = [];
  readonly broadcasts: string[] = [];
  readonly startPorts: number[] = [];
  stopCalls = 0;
  bindError: string | null = null;
  state: AdbBridgeState = { running: false, port: 8765, clients: 0, error: null };

  async start(port: number): Promise<unknown> {
    this.startPorts.push(port);
    this.setState(this.bindError === null
      ? { running: true, port, clients: 0, error: null }
      : { running: false, port, clients: 0, error: this.bindError });
    return this.state;
  }

  async stop(): Promise<unknown> {
    this.stopCalls += 1;
    this.setState({ ...this.state, running: false, clients: 0, error: null });
    return this.state;
  }

  send(clientId: number, line: string): void {
    this.replies.push({ clientId, line });
  }

  broadcast(line: string): void {
    this.broadcasts.push(line);
  }

  addListener(eventName: string, listener: Listener) {
    const set = this.listeners.get(eventName) ?? new Set<Listener>();
    set.add(listener);
    this.listeners.set(eventName, set);
    return { remove: () => set.delete(listener) };
  }

  emit(eventName: string, payload: unknown): void {
    for (const listener of this.listeners.get(eventName) ?? []) listener(payload);
  }

  setState(state: AdbBridgeState): void {
    this.state = state;
    this.emit('onState', state);
  }

  connectClient(): void {
    this.setState({ ...this.state, clients: this.state.clients + 1 });
  }

  /** Sends one raw request line as client 1 and returns the raw reply line. */
  async requestLine(line: string): Promise<string> {
    const before = this.replies.length;
    this.emit('onRequest', { clientId: 1, line });
    await waitFor(() => this.replies.length > before);
    const reply = this.replies[before];
    if (reply === undefined) throw new Error('no reply');
    expect(reply.clientId).toBe(1);
    return reply.line;
  }

  async request(request: Record<string, unknown>): Promise<Record<string, unknown>> {
    return JSON.parse(await this.requestLine(JSON.stringify(request))) as Record<string, unknown>;
  }
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function bridgeSession(os: AdbBridgeOs = 'android', native: FakeBridgeNative | null = new FakeBridgeNative()) {
  const transport = new FakeTransport();
  let session: CompanionSession<ToolsOnly> | null = null;
  session = new CompanionSession<ToolsOnly>({
    transport,
    clock: createFixedClock(Date.UTC(2026, 11, 18, 3, 4, 5), 0),
    notificationTimeoutMs: 50,
    features: {
      tools: ({ host, g2Link, r1Link }) => createToolsSettingsFeature({
        host,
        g2Link,
        r1Link,
        adbBridge: createEvenAdbBridge(native, os),
        sessionControl: {
          observeTraffic: (listener) => {
            if (session === null) throw new Error('session not built');
            return session.observeTraffic(listener);
          },
        },
      }),
    },
  });
  const built = session;
  cleanups.push(() => built.dispose(), () => transport.dispose());
  const tools = built.featureOwners.tools;
  return {
    session: built,
    transport,
    tools,
    native,
    state: () => tools.core.state.bleBridge,
    connect: async (role: ActiveRole): Promise<FakeConnection> => {
      const device = DEFAULT_DEVICES.find((candidate) => candidate.role === role);
      if (device === undefined) throw new Error(`missing ${role} device`);
      await built.connectToDevice(role, device);
      const connection = transport.connections.filter((candidate) => candidate.role === role).at(-1);
      if (connection === undefined) throw new Error(`missing ${role} connection`);
      return connection;
    },
    labels: () => built.getSnapshot().logs.map((entry) => entry.label),
  };
}

async function runningBridge() {
  const harness = bridgeSession();
  await harness.tools.actions.startBleBridge();
  return { ...harness, native: harness.native as FakeBridgeNative };
}

describe('ADB BLE bridge lifecycle', () => {
  it('starts on the default port, logs like Kotlin, and stops once', async () => {
    const { tools, native, state, labels, session } = await runningBridge();
    expect(native.startPorts).toEqual([8765]);
    expect(state()).toEqual({ running: true, port: 8765, clients: 0, error: null });
    expect(labels()).toContain('BRIDGE_STARTED');
    expect(session.getSnapshot().logs.find((entry) => entry.label === 'BRIDGE_STARTED')?.summary)
      .toBe('ADB BLE bridge started (sharing app connection): 127.0.0.1:8765 · adb forward tcp:8765 tcp:8765');
    expect(tools.presentTools(session.getSnapshot()).bridgeText).toBe('Running · 127.0.0.1:8765 · 0 connected');

    await tools.actions.startBleBridge();
    expect(native.startPorts).toEqual([8765]);

    await tools.actions.stopBleBridge();
    await tools.actions.stopBleBridge();
    expect(native.stopCalls).toBe(1);
    expect(state().running).toBe(false);
    expect(labels().filter((label) => label === 'BRIDGE_STOPPED')).toHaveLength(1);
  });

  it('follows a start and stop that came from the adb broadcast receiver', async () => {
    const { native, state, labels } = bridgeSession();
    const fake = native as FakeBridgeNative;
    fake.setState({ running: true, port: 9000, clients: 0, error: null });
    expect(state()).toMatchObject({ running: true, port: 9000 });
    expect(labels()).toContain('BRIDGE_STARTED');
    fake.connectClient();
    expect(state().clients).toBe(1);
    fake.setState({ running: false, port: 9000, clients: 0, error: null });
    expect(labels()).toContain('BRIDGE_STOPPED');
  });

  it('reports a bind failure as the bridge error', async () => {
    const harness = bridgeSession();
    const fake = harness.native as FakeBridgeNative;
    fake.bindError = 'Failed to bind localhost:8765: Address already in use';
    await harness.tools.actions.startBleBridge();
    expect(harness.state()).toMatchObject({ running: false, error: fake.bindError });
    expect(harness.labels()).toContain('BRIDGE_ERROR');
    expect(harness.tools.presentTools(harness.session.getSnapshot()).bridgeText).toContain(`Error: ${fake.bindError}`);
  });

  it('rejects start on iOS with unsupported_platform and never touches the native module', async () => {
    const native = new FakeBridgeNative();
    const { tools, session, state } = bridgeSession('ios', native);
    await tools.actions.startBleBridge();
    expect(native.startPorts).toEqual([]);
    expect(state().running).toBe(false);
    expect(session.getSnapshot().errorState?.code).toBe('unsupported_platform');
    expect(tools.core.state.feedback).toMatchObject({ area: 'tools', ok: false });
  });

  it('rejects start with module_unavailable when the build lacks the module', async () => {
    const { tools, session } = bridgeSession('android', null);
    await tools.actions.startBleBridge();
    expect(session.getSnapshot().errorState?.code).toBe('module_unavailable');
  });
});

describe('ADB BLE bridge request framing', () => {
  it('answers ping with the Kotlin reply line', async () => {
    const { native } = await runningBridge();
    expect(await native.requestLine('{"id":1,"cmd":"ping"}')).toBe('{"id":1,"ok":true,"result":"pong"}');
  });

  it('echoes 64-bit and string ids unchanged', async () => {
    const { native } = await runningBridge();
    expect(await native.requestLine('{"id":9007199254740993,"cmd":"ping"}'))
      .toBe('{"id":9007199254740993,"ok":true,"result":"pong"}');
    expect(await native.requestLine('{"id":"a","cmd":"ping"}')).toBe('{"id":"a","ok":true,"result":"pong"}');
  });

  it('reports parse_error, bad_request and unknown_command', async () => {
    const { native } = await runningBridge();
    expect(JSON.parse(await native.requestLine('{nope'))).toMatchObject({ id: null, ok: false, code: 'parse_error' });
    expect(await native.requestLine('[1]'))
      .toBe('{"id":null,"ok":false,"code":"bad_request","error":"request must be a JSON object"}');
    expect(await native.request({ id: 2 })).toEqual({ id: 2, ok: false, code: 'bad_request', error: 'missing cmd' });
    expect(await native.request({ id: 3, cmd: '  ' })).toMatchObject({ code: 'bad_request' });
    expect(await native.request({ id: 4, cmd: 'reboot' })).toEqual({
      id: 4,
      ok: false,
      code: 'unknown_command',
      error: 'unknown cmd: reboot (supported: ping, status, connections, logs, send)',
    });
  });
});

describe('ADB BLE bridge commands against the session', () => {
  it('status reports the server, app state, and shared connections', async () => {
    const harness = await runningBridge();
    await harness.connect('g2_r');
    harness.native.connectClient();
    const reply = await harness.native.request({ id: 1, cmd: 'status' });
    expect(reply.ok).toBe(true);
    const result = reply.result as Record<string, unknown>;
    expect(Object.keys(result)).toEqual([
      'running', 'port', 'clients', 'adapterPresent', 'adapterEnabled', 'permissionsGranted',
      'scanning', 'g2', 'r1', 'connections',
    ]);
    expect(result).toMatchObject({
      running: true,
      port: 8765,
      clients: 1,
      adapterPresent: true,
      scanning: false,
      g2: {
        address: '02:45:76:00:02:01',
        name: 'Even G2_S21_R_0201',
        stage: 'ready',
        ready: true,
        authorized: true,
        leftAddress: null,
        leftConnected: false,
      },
      r1: { address: null, ready: false, linkedToGlasses: false },
    });
    expect(result.connections).toHaveLength(1);
  });

  it('connections lists each live app link with its Kotlin role, aliases and UUIDs', async () => {
    const harness = await runningBridge();
    expect(await harness.native.request({ id: 1, cmd: 'connections' })).toEqual({
      id: 1,
      ok: true,
      result: { connections: [] },
    });
    await harness.connect('g2_r');
    await harness.connect('g2_l');
    const reply = await harness.native.request({ id: 2, cmd: 'connections' });
    const connections = (reply.result as { connections: Record<string, unknown>[] }).connections;
    expect(connections.map((entry) => entry.role)).toEqual(['g2', 'g2_left']);
    expect(connections[0]).toEqual({
      role: 'g2',
      aliases: ['g2', 'g2_r', 'g2r', 'right'],
      label: 'G2 right (R) command channel',
      address: '02:45:76:00:02:01',
      name: 'Even G2_S21_R_0201',
      ready: true,
      connected: true,
      stage: 'ready',
      mtu: 247,
      serviceUuid: GATT_UUIDS.G2_CONTROL_SERVICE,
      writeUuid: GATT_UUIDS.G2_CONTROL_WRITE,
      notifyUuid: GATT_UUIDS.G2_CONTROL_NOTIFY,
      rawNotifyUuid: null,
    });
    expect(connections[1]).toMatchObject({
      aliases: ['g2_left', 'g2_l', 'g2l', 'left'],
      rawNotifyUuid: GATT_UUIDS.G2_RENDER_NOTIFY,
    });
  });

  it('logs returns newest-first entries in the Kotlin shape and clamps limit to 1..300', async () => {
    const harness = await runningBridge();
    const logs = async (limit?: unknown) => {
      const reply = await harness.native.request({ id: 1, cmd: 'logs', ...(limit === undefined ? {} : { limit }) });
      return (reply.result as { logs: Record<string, unknown>[] }).logs;
    };
    const total = harness.session.getSnapshot().logs.length;
    const all = await logs();
    expect(all).toHaveLength(Math.min(50, total));
    expect(Object.keys(all[0] ?? {})).toEqual(['id', 'time', 'dir', 'tag', 'summary', 'hex']);
    expect(all[0]?.time).toMatch(/^\d\d:\d\d:\d\d\.\d{3}$/);
    expect(all[0]?.id).toBe(harness.session.getSnapshot().logs[0]?.id);
    expect(await logs(0)).toHaveLength(1);
    expect(await logs(1.9)).toHaveLength(1);
    expect(await logs('5')).toHaveLength(Math.min(50, total));
    expect((await logs(100000)).length).toBe(Math.min(300, total));
  });

  it('send writes raw bytes through the shared link and returns the Kotlin result', async () => {
    const harness = await runningBridge();
    const g2 = await harness.connect('g2_r');
    g2.suppressResponses = true;
    const before = g2.writes.length;
    const reply = await harness.native.request({ id: 7, cmd: 'send', target: 'Right', data: 'aa:21 01-02' });
    expect(reply).toEqual({
      id: 7,
      ok: true,
      result: {
        ok: true,
        role: 'g2',
        address: '02:45:76:00:02:01',
        service: GATT_UUIDS.G2_CONTROL_SERVICE,
        characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
        written: 4,
      },
    });
    const write = g2.writes[before];
    expect(write?.characteristic).toBe(GATT_UUIDS.G2_CONTROL_WRITE);
    expect([...(write?.data ?? [])]).toEqual([0xaa, 0x21, 0x01, 0x02]);
    expect(harness.session.getSnapshot().logs[0]).toMatchObject({
      dir: 'TX',
      tag: 'BRIDGE',
      summary: 'g2 raw write 4B',
      hex: 'aa210102',
    });
  });

  it('send rejects bad arguments with Kotlin error codes', async () => {
    const harness = await runningBridge();
    await harness.connect('g2_r');
    const send = (args: Record<string, unknown>) => harness.native.request({ id: 1, cmd: 'send', ...args });
    expect(await send({ data: '01' })).toEqual({
      id: 1, ok: false, code: 'missing_arg', error: 'role is required (g2, g2_left, r1)',
    });
    expect(await send({ role: '  ', data: '01' })).toMatchObject({ code: 'missing_arg' });
    expect(await send({ role: 'g2', data: 'abc' })).toEqual({
      id: 1, ok: false, code: 'bad_hex', error: 'data must be an even-length hex string',
    });
    expect(await send({ role: 'g2', data: 'zz' })).toMatchObject({ code: 'bad_hex' });
    expect(await send({ role: 'g2', data: '' })).toEqual({
      id: 1, ok: false, code: 'empty_data', error: 'data to send is empty',
    });
    expect(await send({ role: 'g2', data: 7 })).toMatchObject({ code: 'empty_data' });
    expect(await send({ role: 'glasses', data: '01' })).toEqual({
      id: 1, ok: false, code: 'unknown_role', error: 'Unknown role: glasses (use: g2, g2_left, r1)',
    });
    expect(await send({ channel: 'ring', data: '01' })).toEqual({
      id: 1, ok: false, code: 'not_connected', error: 'No r1 connection. Connect first from the app Devices tab',
    });
  });

  it('send reports not_ready and write_failed from the link', async () => {
    const harness = await runningBridge();
    const g2 = await harness.connect('g2_r');
    g2.failNextWrite = { code: 'gatt_error', message: 'boom', retryable: false };
    expect(await harness.native.request({ id: 1, cmd: 'send', role: 'g2', data: '01' })).toEqual({
      id: 1, ok: false, code: 'write_failed', error: 'g2 BLE write failed',
    });
    expect(harness.labels()).toContain('BRIDGE_RAW_TX_FAILED');
    g2.connected = false;
    expect(await harness.native.request({ id: 2, cmd: 'send', role: 'g2', data: '01' })).toEqual({
      id: 2, ok: false, code: 'not_ready', error: 'g2 connection is not ready yet',
    });
  });
});

describe('ADB BLE bridge send serialization', () => {
  it('fails not_connected when the app replaces the link while the write waits in the role queue', async () => {
    const harness = await runningBridge();
    await harness.connect('g2_r');
    const before = harness.native.replies.length;
    harness.native.emit('onRequest', { clientId: 1, line: '{"id":1,"cmd":"send","role":"g2","data":"01"}' });
    const reconnect = harness.connect('g2_r');
    await waitFor(() => harness.native.replies.length > before);
    expect(JSON.parse(harness.native.replies[before]?.line ?? '')).toEqual({
      id: 1, ok: false, code: 'not_connected', error: 'g2 connection is disconnected',
    });
    await reconnect;
  });
});

describe('ADB BLE bridge traffic events', () => {
  it('streams session TX and RX to clients only while one is connected', async () => {
    const harness = await runningBridge();
    const g2 = await harness.connect('g2_r');
    g2.suppressResponses = true;
    await harness.native.request({ id: 1, cmd: 'send', role: 'g2', data: '0102' });
    expect(harness.native.broadcasts).toEqual([]);

    harness.native.connectClient();
    await harness.native.request({ id: 2, cmd: 'send', role: 'g2', data: '0a0b' });
    g2.emit(GATT_UUIDS.G2_CONTROL_NOTIFY, new Uint8Array([0xff]));
    const events = harness.native.broadcasts.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toEqual([
      {
        event: 'traffic',
        ts: Date.UTC(2026, 11, 18, 3, 4, 5),
        direction: 'tx',
        role: 'g2',
        address: '02:45:76:00:02:01',
        service: GATT_UUIDS.G2_CONTROL_SERVICE,
        characteristic: GATT_UUIDS.G2_CONTROL_WRITE,
        len: 2,
        data: '0a0b',
        summary: 'raw 2B',
      },
      expect.objectContaining({ direction: 'rx', role: 'g2', characteristic: GATT_UUIDS.G2_CONTROL_NOTIFY, data: 'ff' }),
    ]);

    harness.native.setState({ ...harness.native.state, clients: 0 });
    g2.emit(GATT_UUIDS.G2_CONTROL_NOTIFY, new Uint8Array([0xee]));
    expect(harness.native.broadcasts).toHaveLength(2);
  });
});

describe('ADB BLE bridge traffic summaries (Kotlin EvenBleController parity)', () => {
  const summaryOf = (role: ActiveRole, direction: 'tx' | 'rx', characteristic: string, data: Uint8Array) =>
    trafficSummary({ direction, role, address: null, characteristic, data });
  const payload = Uint8Array.of(1, 2, 3);
  const g2Frame = (notify: boolean) => G2FrameCodec.encode(0x0b, payload, 5, true, 1, 2, 247, notify)[0]!;

  it('summarizes G2 writes like sendG2 (EvenBleController.kt:828) and falls back to raw (kt:1582)', () => {
    expect(summaryOf('g2_r', 'tx', GATT_UUIDS.G2_CONTROL_WRITE, g2Frame(false))).toBe(
      'svc=0x0b sync=5 pkt=1/1 len=3 syncBoth=true',
    );
    expect(summaryOf('g2_r', 'tx', GATT_UUIDS.G2_CONTROL_WRITE, Uint8Array.of(0x0a, 0x0b))).toBe('raw 2B');
  });

  it('summarizes G2 notifications like onGattNotification (kt:674)', () => {
    expect(summaryOf('g2_r', 'rx', GATT_UUIDS.G2_CONTROL_NOTIFY, g2Frame(true))).toBe(
      'svc=0x0b sync=5 pkt=1/1 flags=0x1 len=3 crc=0xadad',
    );
    expect(summaryOf('g2_r', 'rx', GATT_UUIDS.G2_CONTROL_NOTIFY, Uint8Array.of(0xff))).toBe('Frame parse failed (1B)');
  });

  it('summarizes left lens traffic like g2LeftListener (kt:1697, kt:1706)', () => {
    expect(summaryOf('g2_l', 'rx', GATT_UUIDS.G2_CONTROL_NOTIFY, Uint8Array.of(1, 2, 3))).toBe('L lens notification 3B');
    expect(summaryOf('g2_l', 'rx', GATT_UUIDS.G2_RENDER_NOTIFY, Uint8Array.of(0xcc, 9, 0, 0))).toBe(
      'mic marker=0xcc seq=9 len=4',
    );
    expect(summaryOf('g2_l', 'rx', GATT_UUIDS.G2_RENDER_NOTIFY, Uint8Array.of(0xcd, 0x10))).toBe(
      'mic marker=0xcd seq=16 len=2',
    );
    expect(summaryOf('g2_l', 'rx', GATT_UUIDS.G2_RENDER_NOTIFY, Uint8Array.of(0xcc))).toBe('raw mic 1B');
    expect(summaryOf('g2_l', 'rx', GATT_UUIDS.G2_RENDER_NOTIFY, Uint8Array.of(0x01, 0x02))).toBe('raw mic 2B');
  });

  it('summarizes R1 v2 frames like ringSend (kt:3755) and handleRingNotification (kt:4418)', () => {
    const frame = RingProtocol.pairAuthInit(9);
    expect(summaryOf('r1', 'tx', GATT_UUIDS.R1_MAIN_WRITE, frame)).toBe(
      'ring v2 serial=9 module=1 cmd=0 sub=8 (0x08) status=0x0 payload=1B',
    );
    expect(summaryOf('r1', 'rx', GATT_UUIDS.R1_MAIN_NOTIFY, frame)).toBe(
      'ring v2 serial=9 module=1 cmd=0 sub=8(0x08) status=0x0 crc32=ok crc16=ok payload=1B',
    );
  });

  it('summarizes R1 v1 frames like ringSend (kt:3755) and handleRingNotification (kt:4423)', () => {
    const frame = RingProtocol.encode(7, 0x0e, 0x01, Uint8Array.of(1, 2), 0x0001);
    expect(summaryOf('r1', 'tx', GATT_UUIDS.R1_MAIN_WRITE, frame)).toBe(
      'ring seq=7 cmd=0x0e sub=0x01 flags=0x1 payload=2B',
    );
    expect(summaryOf('r1', 'rx', GATT_UUIDS.R1_MAIN_NOTIFY, frame)).toBe(
      'ring seq=7 flags=0x1 cmd=0x0e sub=0x01 payload=2B',
    );
  });

  it('falls back for undecodable R1 frames (kt:3763, kt:4410)', () => {
    expect(summaryOf('r1', 'tx', GATT_UUIDS.R1_MAIN_WRITE, Uint8Array.of(1, 2, 3))).toBe('ring 3B');
    expect(summaryOf('r1', 'rx', GATT_UUIDS.R1_MAIN_NOTIFY, Uint8Array.of(1, 2, 3))).toBe('Unknown ring packet 3B');
  });
});

describe('even-adb-bridge portable wrapper', () => {
  it('drops malformed native state and request events', () => {
    const native = new FakeBridgeNative();
    const api = createEvenAdbBridge(native, 'android');
    const states: AdbBridgeState[] = [];
    const lines: string[] = [];
    const unsubscribe = api.subscribe({
      onRequest: (_clientId, line) => lines.push(line),
      onState: (state) => states.push(state),
    });
    native.emit('onState', { running: 'yes', port: 1, clients: 0, error: null });
    native.emit('onState', { running: true, port: 8765, clients: 2 });
    native.emit('onRequest', { clientId: '1', line: 'x' });
    native.emit('onRequest', { clientId: 3, line: '{}' });
    expect(states).toEqual([{ running: true, port: 8765, clients: 2, error: null }]);
    expect(lines).toEqual(['{}']);
    unsubscribe();
    native.emit('onRequest', { clientId: 3, line: 'after' });
    expect(lines).toEqual(['{}']);
  });

  it('maps a malformed or failing native start to native_error', async () => {
    const native = new FakeBridgeNative();
    native.start = async () => ({ running: true });
    expect(await createEvenAdbBridge(native, 'android').start(8765)).toEqual({ supported: false, reason: 'native_error' });
    native.start = async () => {
      throw new Error('boom');
    };
    expect(await createEvenAdbBridge(native, 'android').start(8765)).toEqual({ supported: false, reason: 'native_error' });
  });

  it('is inert on iOS', async () => {
    const native = new FakeBridgeNative();
    const api = createEvenAdbBridge(native, 'ios');
    expect(await api.start(8765)).toEqual({ supported: false, reason: 'unsupported_platform' });
    api.send(1, 'x');
    api.broadcast('y');
    await api.stop();
    api.subscribe({ onRequest: () => {}, onState: () => {} });
    expect(native.startPorts).toEqual([]);
    expect(native.stopCalls).toBe(0);
    expect(native.replies).toEqual([]);
    expect(native.broadcasts).toEqual([]);
    expect(native.listeners.size).toBe(0);
  });
});
