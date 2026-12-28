import { StrictMode } from 'react';
import { SessionProvider, useSessionContext } from '../../src/session-provider';
import { afterEach, expect, it, vi } from 'vitest';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';

import { createEvenLc3 } from '@hyperlapse122/odd-realities-lc3/pure';
import { createAppCompanionSession } from '../../src/app-session';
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

const created = vi.hoisted(() => [] as CompanionSession<AppFeatureOwners>[]);
const disposeGate = vi.hoisted(() => ({ wait: null as Promise<void> | null, release: () => {} }));

class GatedDisposeTransport extends FakeTransport {
  override async dispose(): Promise<void> {
    await disposeGate.wait;
    await super.dispose();
  }
}
vi.mock('../../src/runtime', async () => ({
  connectionServices: (await import('./connection-stub')).connectionStub(),
  createAppSession: () => {
    const session = createAppCompanionSession({ kind: 'hardware' }, {
      lc3: createEvenLc3(null, 'other'),
      firmwareCache: { readG2Bundle: async () => ({ status: 'miss' }), readR1Package: async () => ({ status: 'miss' }) },
      storage: createDocumentStorage(new FakeDocumentFileSystem()),
      notifications: null,
      unbond: null,
      clock: createFixedClock(Date.UTC(2026, 11, 18), 0),
      createHardwareTransport: () => new GatedDisposeTransport(),
      createEmulatorTransport: () => {
        throw new Error('emulator is not expected');
      },
    });
    created.push(session);
    return session;
  },
}));

const { default: App } = await import('../../App');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(async () => {
  disposeGate.release();
  disposeGate.wait = null;
  for (const session of created.splice(0)) await session.dispose();
});

const live = () => created.filter((session) => !session.getSnapshot().disposed);

it('drives a live session after StrictMode remounts the app, and disposes it on unmount', async () => {
  let renderer: ReactTestRenderer | null = null;
  await act(async () => {
    renderer = create(<StrictMode><App /></StrictMode>);
  });
  const mounted = renderer as unknown as ReactTestRenderer;
  expect(live()).toHaveLength(1);

  const scan = mounted.root.find((node) => typeof node.type === 'string' && node.props.testID === 'action-devices-start-scan');
  await act(async () => {
    (scan.props.onPress as () => void)();
  });
  expect(live()[0]!.getSnapshot().scan.status).not.toBe('idle');

  await act(async () => mounted.unmount());
  expect(live()).toHaveLength(0);
});

it('starts the next session only after the previous one finishes disposing', async () => {
  disposeGate.wait = new Promise<void>((resolve) => {
    disposeGate.release = resolve;
  });
  let renderer: ReactTestRenderer | null = null;
  await act(async () => {
    renderer = create(<App key="first" />);
  });
  const mounted = renderer as unknown as ReactTestRenderer;
  expect(created).toHaveLength(1);

  await act(async () => mounted.update(<App key="second" />));
  expect(created).toHaveLength(1);
  expect(mounted.root.findAll((node) => node.props.children === 'Starting session…')).not.toHaveLength(0);

  await act(async () => disposeGate.release());
  expect(created).toHaveLength(2);
  expect(live()).toEqual([created[1]]);

  await act(async () => mounted.unmount());
});

it('keeps a single live session when the navigation subtree changes', async () => {
  const observed: (CompanionSession<AppFeatureOwners> | null)[] = [];
  function Route() {
    observed.push(useSessionContext().session);
    return null;
  }

  let renderer: ReactTestRenderer | null = null;
  await act(async () => {
    renderer = create(<SessionProvider><Route key="devices" /></SessionProvider>);
  });
  const mounted = renderer as unknown as ReactTestRenderer;
  const session = observed.at(-1);
  expect(session).toBe(created[0]);

  await act(async () => {
    mounted.update(<SessionProvider><Route key="settings" /></SessionProvider>);
  });
  expect(observed.at(-1)).toBe(session);
  expect(created).toHaveLength(1);
  expect(live()).toEqual([session]);

  await act(async () => mounted.unmount());
  expect(live()).toHaveLength(0);
});
