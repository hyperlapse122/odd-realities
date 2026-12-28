import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { G2Reassembler, G2SettingProto, G2Sid, ModuleConfigProto, R1HealthProtocol, RingProtocol, RingV2, type RingPacket } from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import { createEvenLc3 } from '@hyperlapse122/odd-realities-lc3/pure';
import { SettingsScreen } from '../../src/screens/SettingsScreen';
import { createAppCompanionSession } from '../../src/app-session';
import type { AppFeatureOwners } from '../../src/features/app-features';
import { healthFirmwareStateOf, type FirmwareCachePort } from '../../src/features/health';
import {
  type CompanionSession,
  createFixedClock,
  featureState,
  type ActiveRole,
} from '@hyperlapse122/odd-realities-react-native/session';
import { createDocumentStorage } from '../../src/storage/document-storage';
import { G2_APPS_SECTIONS } from '../../src/features/g2-apps/types';
import type { EvenAiState } from '../../src/features/even-ai/model';
import { TABS, type TabId } from '../../src/tabs';
import { FakeConnection, FakeTransport, RENODE_CAPABILITIES } from '../session/fake-transport';
import { FakeDocumentFileSystem } from '../storage/fake-document-file-system';
import { PICKED_HEIGHT, PICKED_WIDTH } from './gallery-picker-stub';
import { waitFor as waitUntil } from '../support/wait';

vi.mock('react-native', () => import('./react-native-stub'));
vi.mock('../../src/features/g2-apps/gallery-picker', () => import('./gallery-picker-stub'));
vi.mock('react-native-safe-area-context', async () => {
  const { createElement, Fragment } = await import('react');
  type Children = Parameters<typeof createElement>[2];
  return {
    SafeAreaProvider: ({ children }: { readonly children: Children }) => createElement(Fragment, null, children),
    useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  };
});

const runtime = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('../../src/runtime', async () => ({
  createAppSession: () => runtime.session,
  connectionServices: (await import('./connection-stub')).connectionStub(),
}));

const { default: App } = await import('../../App');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** Config reads (system module, subs 14/15) carry a timestamp and flag; everything else acks empty. */
function ringReply(packet: RingPacket): Uint8Array {
  if (packet.module === 1 && packet.cmd === 0 && (packet.sub === 14 || packet.sub === 15)) {
    const payload = new Uint8Array(12);
    new DataView(payload.buffer).setUint32(0, 1_700_000_000, true);
    payload[4] = 1;
    return payload;
  }
  if (packet.module === 1 && packet.cmd === 0 && packet.sub === 11) return Uint8Array.of(0, 0);
  return new Uint8Array(0);
}

const missingFirmware: FirmwareCachePort = {
  readG2Bundle: async () => ({ status: 'miss' }),
  readR1Package: async () => ({ status: 'miss' }),
};

interface Harness {
  readonly renderer: ReactTestRenderer;
  readonly session: CompanionSession<AppFeatureOwners>;
  readonly transport: FakeTransport;
}

let current: Harness | null = null;

afterEach(async () => {
  if (current === null) return;
  const { renderer, session, transport } = current;
  current = null;
  await act(async () => renderer.unmount());
  await session.dispose();
  await transport.dispose();
});

async function waitFor(predicate: () => boolean, what: string): Promise<void> {
  await act(() => waitUntil(predicate, what));
}

function byTestId(renderer: ReactTestRenderer, testID: string): ReactTestInstance {
  const matches = renderer.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);
  if (matches.length !== 1) throw new Error(`expected one host node with testID ${testID}, found ${matches.length}`);
  return matches[0]!;
}

/** Presses a button the way a user would: a disabled button is a test failure, not a silent no-op. */
async function press(renderer: ReactTestRenderer, testID: string): Promise<void> {
  const node = byTestId(renderer, testID);
  expect(node.props.disabled, `${testID} is disabled`).not.toBe(true);
  await act(async () => {
    (node.props.onPress as () => void)();
  });
}

async function type(renderer: ReactTestRenderer, testID: string, text: string): Promise<void> {
  const node = byTestId(renderer, testID);
  await act(async () => {
    (node.props.onChangeText as (value: string) => void)(text);
  });
}

function textOf(renderer: ReactTestRenderer, testID: string): string {
  const children = byTestId(renderer, testID).props.children as unknown;
  return Array.isArray(children) ? children.join('') : String(children);
}

function connectionFor(transport: FakeTransport, role: ActiveRole): FakeConnection {
  const connection = transport.connections.filter((candidate) => candidate.role === role).at(-1);
  if (connection === undefined) throw new Error(`missing ${role} connection`);
  return connection;
}

/** Service ids of every complete G2 frame written to the control characteristic since `from`. */
function g2ServicesSince(connection: FakeConnection, from: number): number[] {
  const reassembler = new G2Reassembler();
  const services: number[] = [];
  for (const write of connection.writes.slice(from)) {
    if (write.characteristic !== GATT_UUIDS.G2_CONTROL_WRITE) continue;
    const message = reassembler.feed(write.data);
    if (message !== null) services.push(message.serviceId);
  }
  return services;
}

async function mountApp(transport = new FakeTransport()): Promise<Harness> {
  transport.connectionMutator = (connection) => {
    if (connection.role === 'r1') connection.ringReply = ringReply;
  };
  const session = createAppCompanionSession({ kind: 'hardware' }, {
    lc3: createEvenLc3(null, 'other'),
    firmwareCache: missingFirmware,
    storage: createDocumentStorage(new FakeDocumentFileSystem()),
    notifications: null,
    unbond: null,
    clock: createFixedClock(Date.UTC(2026, 11, 18, 3, 4, 5), 0),
    createHardwareTransport: () => transport,
    createEmulatorTransport: () => {
      throw new Error('emulator is not expected');
    },
  });
  runtime.session = session;
  let renderer: ReactTestRenderer | null = null;
  await act(async () => {
    renderer = create(<App />);
  });
  current = { renderer: renderer as unknown as ReactTestRenderer, session, transport };
  return current;
}

async function scanAndConnect({ renderer: mounted, session }: Harness): Promise<void> {
  await press(mounted, 'action-devices-start-scan');
  await waitFor(() => session.getSnapshot().scan.devices.length === 3, 'scan results');
  for (const testID of ['action-devices-connect-g2', 'action-devices-connect-g2-left', 'action-devices-connect-ring']) {
    await press(mounted, testID);
  }
  await waitFor(() => {
    const snapshot = session.getSnapshot();
    return snapshot.g2.auth.status === 'ok'
      && snapshot.g2.right.ready
      && snapshot.r1.link.ready
      && snapshot.r1.pair.status === 'ok';
  }, 'G2 auth and R1 pair');
}

async function mountConnectedApp(): Promise<Harness> {
  const harness = await mountApp();
  await scanAndConnect(harness);
  return harness;
}

async function openTab(renderer: ReactTestRenderer, id: string): Promise<void> {
  await press(renderer, `tab-${id}`);
  byTestId(renderer, `screen-${id}`);
  byTestId(renderer, `screen-title-${id}`);
}

const PARITY_ACTIONS = (JSON.parse(readFileSync(join(__dirname, '../../parity/actions.json'), 'utf8')) as {
  readonly actions: readonly { readonly testID: string }[];
}).actions.map((action) => action.testID);

/**
 * Parity controls that render only in some states, with the state the walk below sets up to see them.
 * Every other parity control renders on its tab, or its Apps section, once G2 and R1 are connected.
 */
const STATE_DEPENDENT: Readonly<Record<string, string>> = {
  'action-devices-start-scan': 'no scan running (the scan toggle)',
  'action-devices-stop-scan': 'a scan running (the scan toggle)',
  'action-devices-required-permissions': 'the Bluetooth access check reported permission_denied',
  'action-devices-connect-g2': 'the G2 right lens scanned and not connected',
  'action-devices-connect-ring': 'the R1 ring scanned and not connected',
  'action-tools-dismiss-notification': 'a sent notification in the recent list',
  'action-tools-mock-show-note': 'a mock note in the list',
  'action-tools-mock-delete-note': 'a mock note in the list',
  'action-tools-mock-toggle-quick-item': 'a mock quick-list item in the list',
  'action-ai-g2-even-ai-select-agent': 'the agent menu sent to the glasses',
  'action-ai-g2-even-ai-confirm-skill': 'a demo skill sent to the glasses',
  'action-ai-g2-even-ai-cancel-skill': 'a demo skill sent to the glasses',
  'action-ai-g2-even-ai-skill-timeout': 'a demo skill sent to the glasses',
};

/** Presses that put a connected tab into the states STATE_DEPENDENT names. */
const TAB_SETUP: Readonly<Partial<Record<TabId, (harness: Harness) => Promise<void>>>> = {
  tools: async ({ renderer, session }) => {
    const tools = () => session.featureOwners.tools.presentTools(session.getSnapshot());
    await press(renderer, 'action-tools-send-sample-notification');
    await type(renderer, 'tools-note-body', 'Lens order');
    await press(renderer, 'action-tools-mock-add-note');
    await type(renderer, 'tools-quick-input', 'Buy lenses');
    await press(renderer, 'action-tools-mock-add-quick-item');
    await waitFor(
      () => tools().recentNotifications.length > 0 && tools().notes.length > 0 && tools().quicklist.length > 0,
      'Tools rows',
    );
  },
  ai: async ({ renderer, session }) => {
    const ai = () => featureState<EvenAiState>(session.getSnapshot(), 'ai');
    await press(renderer, 'action-ai-g2-even-ai-send-agent-menu');
    await waitFor(() => (ai()?.agentItems.length ?? 0) > 0, 'agent menu');
    await press(renderer, 'action-ai-g2-even-ai-send-demo-skill');
    await waitFor(() => (ai()?.skills.length ?? 0) > 0, 'demo skill');
  },
};

function renderedTestIds(renderer: ReactTestRenderer): string[] {
  return renderer.root
    .findAll((node) => typeof node.type === 'string' && typeof node.props.testID === 'string')
    .map((node) => node.props.testID as string);
}

describe('App with the production feature wiring', () => {
  it('shows a lost link and reconnects from the same device card', async () => {
    const { renderer, session, transport } = await mountConnectedApp();
    expect(textOf(renderer, 'link-state-g2_r')).toContain('ready');
    await act(async () => connectionFor(transport, 'g2_r').dropLink({
      code: 'disconnected',
      message: 'Peer dropped the connection',
      retryable: true,
    }));

    expect(textOf(renderer, 'link-state-g2_r')).toContain('Peer dropped the connection');
    expect(byTestId(renderer, 'action-devices-connect-g2').props.accessibilityLabel)
      .toBe('Reconnect G2 right lens');
    expect(textOf(renderer, 'link-state-r1')).toContain('ready');

    await press(renderer, 'action-devices-connect-g2');
    await waitFor(() => session.getSnapshot().g2.right.ready, 'G2 reconnect');
    expect(textOf(renderer, 'link-state-g2_r')).toContain('ready · gen 2');
    expect(textOf(renderer, 'link-state-g2_r')).not.toContain('Peer dropped');
    byTestId(renderer, 'disconnect-g2_r');
  });

  it('recovers the dropped Renode ring without replacing the ready lenses', async () => {
    const transport = new FakeTransport({ capabilities: RENODE_CAPABILITIES });
    const app = await mountApp(transport);
    await scanAndConnect(app);
    const { renderer, session } = app;
    await waitFor(() => session.getSnapshot().g2.left.ready, 'left lens');
    const lenses = transport.connections.filter((link) => link.role !== 'r1');
    await act(async () => connectionFor(transport, 'r1').dropLink({
      code: 'disconnected', message: 'Peer dropped the connection', retryable: true,
    }));
    expect(byTestId(renderer, 'action-devices-connect-ring').props.accessibilityLabel)
      .toBe('Scan and reconnect Ring R1');
    await press(renderer, 'action-devices-connect-ring');
    await waitFor(() => session.getSnapshot().r1.link.ready, 'ring recovery');
    expect(transport.connections.filter((link) => link.role !== 'r1')).toEqual(lenses);
  });

  it('renders backend capability flags and recovers from injected permission and adapter failures', async () => {
    const transport = new FakeTransport({ capabilities: RENODE_CAPABILITIES });
    const { renderer } = await mountApp(transport);
    expect(textOf(renderer, 'backend-value')).toBe('Backend: renode');
    expect(textOf(renderer, 'executes-firmware-value')).toBe('Executes firmware: true');
    expect(textOf(renderer, 'capabilities-value')).toBe('Bond control: no · MAC addresses: yes');
    expect(textOf(renderer, 'device-capabilities-value')).toBe(
      'G2 left microphone: no · G2 firmware update: no · R1 firmware update: yes',
    );

    transport.accessOutcome = {
      ok: false,
      error: { code: 'permission_denied', message: 'Bluetooth permission denied', retryable: true },
    };
    await press(renderer, 'action-devices-refresh-system-state');
    expect(textOf(renderer, 'bluetooth-state')).toBe('Bluetooth blocked: Bluetooth permission denied');

    transport.accessOutcome = {
      ok: false,
      error: { code: 'bluetooth_off', message: 'Bluetooth is powered off', retryable: true },
    };
    await press(renderer, 'action-devices-required-permissions');
    expect(textOf(renderer, 'bluetooth-state')).toBe('Bluetooth blocked: Bluetooth is powered off');
    expect(renderer.root.findAllByProps({ testID: 'action-devices-required-permissions' })).toHaveLength(0);

    transport.accessOutcome = null;
    await press(renderer, 'action-devices-refresh-system-state');
    expect(textOf(renderer, 'bluetooth-state')).toBe('Bluetooth ready');
  });

  it('renders every iOS action and explains Android-only bridge controls', async () => {
    const harness = await mountApp();
    const { renderer, session, transport } = harness;
    const seen = new Set<string>();
    const collect = () => renderedTestIds(renderer).forEach((id) => seen.add(id));

    collect();
    transport.accessOutcome = { ok: false, error: { code: 'permission_denied', message: 'Bluetooth permission is not authorized', retryable: true } };
    await press(renderer, 'action-devices-refresh-system-state');
    await waitFor(() => session.getSnapshot().bluetooth.status === 'blocked', 'Bluetooth access check');
    collect();
    transport.accessOutcome = null;
    await press(renderer, 'action-devices-required-permissions');
    await waitFor(() => session.getSnapshot().bluetooth.status === 'ready', 'Bluetooth permission granted');

    await press(renderer, 'action-devices-start-scan');
    await waitFor(() => session.getSnapshot().scan.devices.length === 3, 'scan results');
    collect();
    await press(renderer, 'action-devices-stop-scan');
    await scanAndConnect(harness);
    for (const tab of TABS) {
      await openTab(renderer, tab.id);
      await TAB_SETUP[tab.id]?.(harness);
      collect();
      if (tab.id !== 'apps') continue;
      for (const section of G2_APPS_SECTIONS) {
        await press(renderer, `apps-section-tab-${section.id}`);
        collect();
      }
    }

    expect(Object.keys(STATE_DEPENDENT).filter((id) => !PARITY_ACTIONS.includes(id))).toEqual([]);
    expect(seen.has('tools-bridge-unavailable')).toBe(true);
    expect(PARITY_ACTIONS.filter((id) => !seen.has(id)).sort()).toEqual([
      'action-tools-start-ble-bridge',
      'action-tools-stop-ble-bridge',
    ]);
  });

  it('mounts every tab with a real screen and no placeholder copy', async () => {
    const { renderer } = await mountConnectedApp();
    for (const tab of TABS) {
      await openTab(renderer, tab.id);
      const json = JSON.stringify(renderer.toJSON());
      expect(json, tab.id).not.toMatch(/not migrated yet/i);
    }
  });

  // The fake glasses do not answer SyncInfo, so the Apps press goes last: its waiter holds the G2 queue.
  it('sends a G2 frame from AI, Tools, Settings, Console, and Apps presses', async () => {
    const { renderer, transport } = await mountConnectedApp();
    const right = connectionFor(transport, 'g2_r');

    const cases: readonly { readonly tab: string; readonly section?: string; readonly action: string; readonly service: number }[] = [
      { tab: 'ai', action: 'action-ai-g2-even-ai-send-event', service: G2Sid.UI_EVEN_AI },
      { tab: 'tools', action: 'action-tools-send-text-to-glasses', service: G2Sid.UI_EVENHUB },
      { tab: 'settings', action: 'action-settings-g2-set-silent-mode', service: G2Sid.UI_SETTING },
      { tab: 'console', action: 'action-console-g2-even-hub-show', service: G2Sid.UI_EVENHUB },
      { tab: 'apps', section: 'dashboard', action: 'action-glassapps-g2-request-sync-info', service: G2Sid.SERVICE_SYNC_INFO },
    ];
    for (const entry of cases) {
      await openTab(renderer, entry.tab);
      if (entry.section !== undefined) await press(renderer, `apps-section-tab-${entry.section}`);
      const from = right.writes.length;
      await press(renderer, entry.action);
      await waitFor(() => g2ServicesSince(right, from).includes(entry.service), `${entry.action} G2 frame`);
    }
  });

  it('applies named glasses language, dashboard auto-off, and explicitly chosen missing formats', async () => {
    const harness = await mountApp(new FakeTransport({ capabilities: RENODE_CAPABILITIES }));
    await scanAndConnect(harness);
    const { renderer, transport } = harness;
    const right = connectionFor(transport, 'g2_r');
    await openTab(renderer, 'settings');
    const from = right.writes.length;

    const select = async (field: string, label: string) => {
      const options = byTestId(renderer, field);
      const radio = options.findAll((node) =>
        typeof node.type === 'string' && node.props.accessibilityRole === 'radio'
        && node.findAll((child) => child.props.children === label).length > 0,
      );
      expect(radio).toHaveLength(1);
      expect(radio[0]!.props.disabled).toBe(false);
      await act(async () => radio[0]!.props.onPress());
    };

    expect(byTestId(renderer, 'action-settings-g2-set-universe').props.disabled).toBe(true);
    expect(byTestId(renderer, 'action-settings-g2-apply-language').props.disabled).toBe(true);
    await select('settings-language', '\ud55c\uad6d\uc5b4');
    await select('settings-dashboard-autoclose', 'Never');
    await select('settings-unit', 'Imperial');
    await select('settings-distance', 'Miles');
    await select('settings-time', '12-hour');
    await select('settings-date', 'DD/MM/YYYY');
    expect(byTestId(renderer, 'action-settings-g2-set-universe').props.disabled).toBe(true);
    await select('settings-temperature', 'Fahrenheit (°F)');
    expect(right.writes).toHaveLength(from);

    await press(renderer, 'action-settings-g2-apply-language');
    await press(renderer, 'action-settings-g2-set-dashboard-auto-close');
    await press(renderer, 'action-settings-g2-set-universe');
    await waitFor(() => g2ServicesSince(right, from).includes(G2Sid.UI_SETTING), 'Universe write');
    const reassembler = new G2Reassembler();
    const configs = [];
    const formats = [];
    for (const write of right.writes.slice(from)) {
      if (write.characteristic !== GATT_UUIDS.G2_CONTROL_WRITE) continue;
      const message = reassembler.feed(write.data);
      if (message?.serviceId === ModuleConfigProto.SID) configs.push(ModuleConfigProto.parse(message.payload));
      if (message?.serviceId === G2Sid.UI_SETTING) formats.push(G2SettingProto.parse(message.payload).info);
    }
    expect(configs).toMatchObject([{ languageIndex: 8 }, { autoCloseValue: 65365 }]);
    expect(formats).toMatchObject([{
      unitFormat: 1, distanceUnit: 1, timeFormat: 1, dateFormat: 2, temperatureUnit: 2,
    }]);
    const screen = renderer.root.findByType(SettingsScreen);
    await act(async () => screen.props.actions.g2SetUniverse(44, 45, 1, 46, 2));
    await select('settings-time', '24-hour');
    await press(renderer, 'action-settings-g2-set-universe');
    await waitFor(() => screen.props.presenter.settings.timeFormat === 0, 'new time format');
    expect(screen.props.presenter.settings).toMatchObject({
      unitFormat: 44, distanceUnit: 45, timeFormat: 0, dateFormat: 46, temperatureUnit: 2,
    });
  });

  it('rejects invalid manual firmware language codes', async () => {
    const { renderer } = await mountConnectedApp();
    await openTab(renderer, 'settings');
    for (const input of ['', '1.5', '-1', '256', 'abc', '0', '255']) {
      await type(renderer, 'settings-language-input', input);
      expect(byTestId(renderer, 'action-settings-g2-set-language-index').props.disabled)
        .toBe(input !== '0' && input !== '255');
    }
  });

  it('sends the image picked from the gallery to the glasses as an EvenHub page', async () => {
    const { renderer, transport } = await mountConnectedApp();
    const right = connectionFor(transport, 'g2_r');
    await openTab(renderer, 'apps');
    await press(renderer, 'apps-section-tab-image-hub');
    const from = right.writes.length;
    await press(renderer, 'action-glassapps-g2-even-hub-show-bitmap');
    await waitFor(() => g2ServicesSince(right, from).includes(G2Sid.UI_EVENHUB), 'EvenHub create page');
    expect(JSON.stringify(renderer.toJSON())).toContain(`PNG preview ${PICKED_WIDTH}x${PICKED_HEIGHT}`);
  });

  it('writes the Console raw hex bytes to the G2 control characteristic unchanged', async () => {
    const { renderer, transport } = await mountConnectedApp();
    const right = connectionFor(transport, 'g2_r');
    await openTab(renderer, 'console');
    await type(renderer, 'console-raw-hex-input', 'aa 21 01 0c 01 01 0a 03 08 b0 0b');
    const from = right.writes.length;
    await press(renderer, 'action-console-g2-send-raw');
    const expected = [0xaa, 0x21, 0x01, 0x0c, 0x01, 0x01, 0x0a, 0x03, 0x08, 0xb0, 0x0b];
    await waitFor(
      () => right.writes.slice(from).some((write) => write.characteristic === GATT_UUIDS.G2_CONTROL_WRITE
        && Array.from(write.data).join() === expected.join()),
      'raw G2 write',
    );
  });

  it('drives the delegated Health and Firmware actions in the Apps tab through their owners', async () => {
    const { renderer, session, transport } = await mountConnectedApp();
    const ring = connectionFor(transport, 'r1');
    await openTab(renderer, 'apps');
    await press(renderer, 'apps-section-tab-health-device');

    const from = ring.writes.length;
    await press(renderer, 'action-glassapps-r1-health-heart-rate-test');
    await waitFor(() => ring.writes.length > from, 'R1 heart rate test write');
    const heartRateOpen = ring.writes.slice(from).filter((write) => {
      const packet = RingProtocol.decode(write.data);
      return packet !== null
        && Array.from(write.data).join()
          === Array.from(RingProtocol.toFirmwareVariant(R1HealthProtocol.heartRateTestOpen(packet.seq))).join();
    });
    expect(heartRateOpen.map((write) => write.characteristic)).toEqual([GATT_UUIDS.R1_MAIN_WRITE]);

    await press(renderer, 'action-glassapps-go-more-ready-export');
    await waitFor(() => healthFirmwareStateOf(session.getSnapshot())?.health.readyJsonReady === true, 'ready JSON export');

    await press(renderer, 'apps-section-tab-firmware');
    await press(renderer, 'action-glassapps-r1-firmware-update-latest');
    await waitFor(
      () => healthFirmwareStateOf(session.getSnapshot())?.firmware.r1Dfu.error?.code === 'cache_miss',
      'R1 DFU cache miss',
    );
    expect(session.getSnapshot().r1.link.connected).toBe(false);
  });

  it('starts each lens OTA from the untouched Firmware form on that lens, then Reset state returns to idle', async () => {
    const { renderer, session } = await mountConnectedApp();
    const g2Ota = () => healthFirmwareStateOf(session.getSnapshot())!.firmware.g2Ota;
    await openTab(renderer, 'apps');
    await press(renderer, 'apps-section-tab-firmware');

    await press(renderer, 'action-glassapps-g2-firmware-update-latest');
    await waitFor(() => g2Ota().status === 'failed', 'G2 left OTA attempt');
    expect([g2Ota().target?.deviceId, g2Ota().error?.code]).toEqual(['g2_l', 'cache_miss']);

    await type(renderer, 'apps-firmware-g2-address', 'AA:BB:CC:DD:EE:FF');
    await press(renderer, 'action-glassapps-g2-firmware-update-latest-right');
    await waitFor(() => g2Ota().error?.code === 'device_not_found', 'unknown typed address refused');

    await press(renderer, 'action-glassapps-clear-ota-state');
    await waitFor(() => g2Ota().status === 'idle', 'Reset state');
    expect(g2Ota().error).toBeNull();
  });

  it('shows R1 health data on the Status tab', async () => {
    const { renderer, session, transport } = await mountConnectedApp();
    await openTab(renderer, 'status');
    expect(textOf(renderer, 'state-r1-vitals')).toContain('HR unknown bpm');
    await act(async () => {
      const point = RingProtocol.toFirmwareVariant(RingProtocol.buildCommand(
        42, RingV2.MOD_HEALTH, RingV2.CMD_HEART_RATE, RingV2.SUB_POINT,
        Uint8Array.of(0, 0, 0, 0xf1, 0x53, 0x65, 1, 72), false, false,
      ));
      connectionFor(transport, 'r1').emit(GATT_UUIDS.R1_MAIN_NOTIFY, point);
    });
    expect(textOf(renderer, 'state-r1-vitals')).toContain('HR 72 bpm');
    await act(async () => { await session.disconnectR1(); });
    expect(textOf(renderer, 'state-r1-vitals')).toContain('Ring disconnected');
  });
});
