import { request } from 'node:http';

import { describe, it, vi } from 'vitest';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

import { createEvenLc3 } from '@hyperlapse122/odd-realities-lc3/pure';
import { createAppCompanionSession } from '../../src/app-session';
import type { FirmwareCachePort } from '../../src/features/health';
import { createDocumentStorage } from '../../src/storage/document-storage';
import { deviceClock } from '@hyperlapse122/odd-realities-react-native/session';
import { EmulatorGattTransport } from '../../src/transport/emulator-gatt-transport';
import { FakeDocumentFileSystem } from '../storage/fake-document-file-system';

/**
 * The Node driver of `scripts/action-matrix.mjs`: the real App tree under react-test-renderer on the
 * emulator transport, pulling UI commands from the matrix host. It runs only when the host starts it.
 */
vi.mock('react-native', () => import('../app/react-native-stub'));
vi.mock('../../src/features/g2-apps/gallery-picker', () => import('../app/gallery-picker-stub'));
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
  connectionServices: (await import('../app/connection-stub')).connectionStub(),
}));

const { default: App } = await import('../../App');

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const driverUrl = process.env.MATRIX_DRIVER_URL;

interface DriverCommand {
  readonly seq: number;
  readonly op: 'tap' | 'type' | 'read' | 'screenshot' | 'done';
  readonly target?: string;
  readonly text?: string;
}

const missingFirmware: FirmwareCachePort = {
  readG2Bundle: async () => ({ status: 'miss' }),
  readR1Package: async () => ({ status: 'miss' }),
};

function hostNodes(renderer: ReactTestRenderer, testID: string): ReactTestInstance[] {
  return renderer.root.findAll((node) => typeof node.type === 'string' && node.props.testID === testID);
}

/**
 * Text as a screen reader gets it: a host Text node's accessibilityLabel, else its strings joined,
 * with Text nodes space-separated.
 */
function textOf(node: ReactTestInstance): string {
  const parts: string[] = [];
  const walk = (value: ReactTestInstance | string): void => {
    if (typeof value === 'string') parts.push(value);
    else if ((value.type as unknown) === 'Text') parts.push((value.props.accessibilityLabel as string | undefined) ?? flatText(value));
    else value.children.forEach(walk);
  };
  walk(node);
  return parts.join(' ');
}

function flatText(node: ReactTestInstance): string {
  return node.children.map((child) => (typeof child === 'string' ? child : flatText(child))).join('');
}

async function execute(renderer: ReactTestRenderer, command: DriverCommand): Promise<Record<string, unknown>> {
  const testID = command.target ?? '';
  const nodes = command.op === 'tap' || command.op === 'type' || command.op === 'read' ? hostNodes(renderer, testID) : [];
  // A pick needs no element: the picker module is stubbed with the photo the devices are seeded with.
  if (command.op === 'read') {
    const node = nodes[0];
    if (node === undefined) return { ok: true, text: null };
    const state = node.props.accessibilityState as { disabled?: boolean } | undefined;
    return { ok: true, text: textOf(node), enabled: node.props.disabled !== true && state?.disabled !== true };
  }
  if (command.op === 'tap' || command.op === 'type') {
    if (nodes.length !== 1) return { ok: false, error: `expected one element ${testID}, found ${nodes.length}` };
    const node = nodes[0]!;
    if (command.op === 'tap' && node.props.disabled === true) return { ok: false, error: `${testID} is disabled` };
    await act(async () => {
      if (command.op === 'tap') (node.props.onPress as () => void)();
      else (node.props.onChangeText as (value: string) => void)(command.text ?? '');
    });
  }
  return { ok: true };
}

/** The host answers `/next` when it has a command, however long an action takes; `fetch` gives up after 5 minutes. */
function driverRequest(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sent = request(`${driverUrl}${path}`, { method }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { text += chunk; });
      response.on('error', reject);
      response.on('end', () => resolve(JSON.parse(text)));
    });
    sent.on('error', reject);
    sent.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

describe.runIf(driverUrl !== undefined)('action matrix Node driver', () => {
  it('runs the host matrix commands until done', { timeout: 0 }, async () => {
    const url = process.env.MATRIX_BRIDGE_URL!;
    const token = process.env.MATRIX_BRIDGE_TOKEN!;
    const config = { url, token } as const;
    runtime.session = createAppCompanionSession(
      { kind: 'emulator', ...config, label: 'Build override', source: 'build' },
      {
        lc3: createEvenLc3(null, 'other'),
        firmwareCache: missingFirmware,
        storage: createDocumentStorage(new FakeDocumentFileSystem()),
        notifications: null,
        unbond: null,
        createHardwareTransport: () => {
          throw new Error('hardware BLE is not used by the matrix');
        },
        createEmulatorTransport: () => ({
          transport: new EmulatorGattTransport({ url, token, clock: deviceClock }),
          secrets: [token],
        }),
      },
    );
    let renderer: ReactTestRenderer | null = null;
    await act(async () => {
      renderer = create(<App />);
    });
    for (;;) {
      const command = (await driverRequest('GET', '/next')) as DriverCommand;
      if (command.op === 'done') {
        await driverRequest('POST', '/result', { seq: command.seq, ok: true });
        break;
      }
      const result = await execute(renderer!, command).catch((error: unknown) => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      await driverRequest('POST', '/result', { seq: command.seq, ...result });
    }
    await act(async () => renderer!.unmount());
  });
});
