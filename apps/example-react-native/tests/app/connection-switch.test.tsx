import { afterEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { createEvenDiscovery, type EvenDiscoveryNativeModule } from '@hyperlapse122/odd-realities-react-native/transport';
import { createEvenLc3 } from '@hyperlapse122/odd-realities-lc3/pure';
import { createAppCompanionSession } from '../../src/app-session';
import type { BridgeProbe } from '../../src/connection/probe';
import type { ConnectionServices } from '../../src/connection/services';
import { HARDWARE_TARGET, type ConnectionSelection, type SessionTarget, type UserTarget } from '../../src/connection/target';
import type { AppFeatureOwners } from '../../src/features/app-features';
import {
  type CompanionSession,
  createFixedClock,
} from '@hyperlapse122/odd-realities-react-native/session';
import { createDocumentStorage } from '../../src/storage/document-storage';
import { FakeTransport } from '../session/fake-transport';
import { FakeDocumentFileSystem } from '../storage/fake-document-file-system';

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

const OK_PROBE: BridgeProbe = { ok: true };

const harness = vi.hoisted(() => ({
  opened: [] as { target: SessionTarget; session: CompanionSession<AppFeatureOwners> }[],
  saved: [] as UserTarget[],
  probes: [] as { url: string; token: string; signal: AbortSignal }[],
  selection: null as ConnectionSelection | null,
  emitFound: (_payload: unknown): void => {},
  /** Each probe resolves with this; a test that holds a probe open swaps in its own promise. */
  probeResult: null as Promise<BridgeProbe> | null,
  saveError: null as Error | null,
}));

vi.mock('../../src/runtime', () => {
  const native: EvenDiscoveryNativeModule = {
    start: async () => {},
    stop: async () => {},
    addListener: (eventName, listener) => {
      if (eventName === 'onFound') harness.emitFound = listener;
      return { remove: () => {} };
    },
  };
  const services: ConnectionServices = {
    load: async () => harness.selection!,
    save: async (target) => {
      if (harness.saveError !== null) throw harness.saveError;
      harness.saved.push(target);
    },
    discovery: createEvenDiscovery(native),
    probe: (url, token, signal) => {
      harness.probes.push({ url, token, signal });
      return harness.probeResult!;
    },
  };
  return {
    connectionServices: services,
    createAppSession: (target: SessionTarget) => {
      const session = createAppCompanionSession(target, {
        lc3: createEvenLc3(null, 'other'),
        firmwareCache: { readG2Bundle: async () => ({ status: 'miss' }), readR1Package: async () => ({ status: 'miss' }) },
        storage: createDocumentStorage(new FakeDocumentFileSystem()),
        notifications: null,
        unbond: null,
        clock: createFixedClock(Date.UTC(2026, 11, 19), 0),
        createHardwareTransport: () => new FakeTransport(),
        createEmulatorTransport: () => ({ transport: new FakeTransport(), secrets: [] }),
      });
      harness.opened.push({ target, session });
      return session;
    },
  };
});

const { default: App } = await import('../../App');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let renderer: ReactTestRenderer | null = null;

afterEach(async () => {
  await act(async () => renderer?.unmount());
  for (const { session } of harness.opened.splice(0)) await session.dispose();
  harness.saved.length = 0;
  harness.probes.length = 0;
  harness.probeResult = Promise.resolve(OK_PROBE);
  harness.saveError = null;
});

harness.probeResult = Promise.resolve(OK_PROBE);

const MANUAL: UserTarget = {
  kind: 'emulator',
  url: 'ws://10.0.0.2:47811/',
  token: 'ABCD2345',
  label: '10.0.0.2:47811',
  source: 'manual',
};

/** Holds the next probe open until the test settles it. */
function holdProbe(): (result: BridgeProbe) => void {
  let settle: (result: BridgeProbe) => void = () => {};
  harness.probeResult = new Promise((resolve) => {
    settle = resolve;
  });
  return settle;
}

async function mount(selection: ConnectionSelection): Promise<ReactTestRenderer> {
  harness.selection = selection;
  await act(async () => {
    renderer = create(<App />);
  });
  return renderer!;
}

function find(root: ReactTestRenderer, testID: string): ReactTestInstance[] {
  return root.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);
}

async function press(root: ReactTestRenderer, testID: string): Promise<void> {
  const [node] = find(root, testID);
  expect(node, testID).toBeDefined();
  await act(async () => {
    (node!.props.onPress as () => void)();
  });
}

async function type(root: ReactTestRenderer, testID: string, text: string): Promise<void> {
  await act(async () => {
    (find(root, testID)[0]!.props.onChangeText as (value: string) => void)(text);
  });
}

it('switches from hardware to a discovered emulator, disposing the old session and saving the pick', async () => {
  const app = await mount({ locked: false, target: HARDWARE_TARGET });
  expect(harness.opened.map(({ target }) => target.kind)).toEqual(['hardware']);

  await press(app, 'connection-bar');
  expect(find(app, 'screen-connection')).toHaveLength(1);
  await act(async () => {
    harness.emitFound({
      id: 'Even Emulator (studio)',
      host: '192.168.1.20',
      port: 47811,
      txt: { v: '1', path: '/', backend: 'renode', fw: '1', peers: 'g2_r,g2_l,r1', auth: 'code' },
    });
  });
  await press(app, 'connection-discovered-0');
  await type(app, 'connection-pairing-code', 'abcd-2345');
  await press(app, 'connection-connect');

  const emulator = {
    kind: 'emulator',
    url: 'ws://192.168.1.20:47811/',
    token: 'ABCD2345',
    label: 'Even Emulator (studio)',
    source: 'mdns',
  };
  expect(harness.probes.map(({ url, token }) => ({ url, token }))).toEqual([
    { url: 'ws://192.168.1.20:47811/', token: 'ABCD2345' },
  ]);
  expect(harness.saved).toEqual([emulator]);
  expect(harness.opened.map(({ target }) => target)).toEqual([HARDWARE_TARGET, emulator]);
  expect(harness.opened.map(({ session }) => session.getSnapshot().disposed)).toEqual([true, false]);
  expect(find(app, 'screen-devices')).toHaveLength(1);
  expect(find(app, 'connection-bar')[0]!.props.accessibilityLabel).toContain('Emulator · Even Emulator (studio)');
});

it('connects a pick to its advertised URL, following the instance when it re-resolves', async () => {
  const app = await mount({ locked: false, target: HARDWARE_TARGET });
  await press(app, 'connection-bar');
  const advertise = async (host: string) =>
    act(async () => {
      harness.emitFound({ id: 'studio', host, port: 47811, txt: { v: '1', path: '/emu', backend: 'renode', fw: '1' } });
    });
  await advertise('192.168.1.20');
  await press(app, 'connection-discovered-0');
  await advertise('192.168.1.21');
  expect(find(app, 'connection-address')[0]!.props.value).toBe('192.168.1.21:47811/emu');

  await type(app, 'connection-pairing-code', 'ABCD2345');
  await press(app, 'connection-connect');
  expect(harness.probes.map(({ url }) => url)).toEqual(['ws://192.168.1.21:47811/emu']);
  expect(harness.saved).toMatchObject([{ url: 'ws://192.168.1.21:47811/emu', label: 'studio', source: 'mdns' }]);
});

it('switches back to real hardware from a manual emulator', async () => {
  const app = await mount({ locked: false, target: MANUAL });
  await press(app, 'connection-bar');
  await press(app, 'connection-use-hardware');
  expect(harness.saved).toEqual([HARDWARE_TARGET]);
  expect(harness.opened.map(({ target }) => target.kind)).toEqual(['emulator', 'hardware']);
});

it('opens the form on the emulator in use, so a stale code can be retyped and reconnected', async () => {
  const app = await mount({ locked: false, target: MANUAL });
  await press(app, 'connection-bar');
  expect(find(app, 'connection-address')[0]!.props.value).toBe('10.0.0.2:47811');
  expect(find(app, 'connection-pairing-code')[0]!.props.value).toBe('ABCD2345');
});

it.each([
  ['closing the screen', 'connection-close'],
  ['changing tab', 'tab-tools'],
])('drops a probe still running after %s, so it never switches or saves', async (_name, leaveBy) => {
  const app = await mount({ locked: false, target: MANUAL });
  await press(app, 'connection-bar');
  await type(app, 'connection-address', '10.0.0.9:47811');
  const settle = holdProbe();
  await press(app, 'connection-connect');
  expect(find(app, 'connection-use-hardware')[0]!.props.disabled).toBe(true);

  await press(app, leaveBy);
  expect(harness.probes.map(({ signal }) => signal.aborted)).toEqual([true]);
  await act(async () => settle(OK_PROBE));

  expect(harness.saved).toEqual([]);
  expect(harness.opened.map(({ target }) => target)).toEqual([MANUAL]);
});

it('shows why a probe failed and stays on the current connection', async () => {
  harness.probeResult = Promise.resolve({ ok: false, message: 'The bridge rejected the pairing code.' });
  const app = await mount({ locked: false, target: HARDWARE_TARGET });
  await press(app, 'connection-bar');
  await type(app, 'connection-address', '10.0.0.2');
  await type(app, 'connection-pairing-code', 'ABCD2345');
  await press(app, 'connection-connect');

  expect(find(app, 'connection-probe-status')[0]!.props.accessibilityLabel).toBe('The bridge rejected the pairing code.');
  expect(find(app, 'screen-connection')).toHaveLength(1);
  expect(harness.saved).toEqual([]);
  expect(harness.opened.map(({ target }) => target.kind)).toEqual(['hardware']);
});

it('switches even when saving the pick fails, and says the pick was not saved', async () => {
  harness.saveError = new Error('disk full');
  const app = await mount({ locked: false, target: MANUAL });
  await press(app, 'connection-bar');
  await press(app, 'connection-use-hardware');

  expect(harness.opened.map(({ target }) => target.kind)).toEqual(['emulator', 'hardware']);
  expect(find(app, 'connection-save-error')[0]!.props.children).toContain('disk full');
});

it('keeps a build override locked: no choices, and the session stays on the build target', async () => {
  const build: SessionTarget = {
    kind: 'emulator',
    url: 'ws://127.0.0.1:9000/',
    token: 'build-token',
    label: 'Build override',
    source: 'build',
  };
  const app = await mount({ locked: true, target: build });
  await press(app, 'connection-bar');
  expect(find(app, 'connection-locked')).toHaveLength(1);
  expect(find(app, 'connection-use-hardware')).toHaveLength(0);
  expect(find(app, 'connection-connect')).toHaveLength(0);
  await press(app, 'connection-close');
  expect(find(app, 'screen-devices')).toHaveLength(1);
  expect(harness.opened.map(({ target }) => target)).toEqual([build]);
});
