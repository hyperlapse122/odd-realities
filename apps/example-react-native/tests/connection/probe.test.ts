import { describe, expect, it } from 'vitest';

import { probeEmulatorBridge } from '../../src/connection/probe';
import type { EmulatorGattWebSocket } from '../../src/transport/emulator-gatt-types';

type Reply = (command: { readonly type: string; readonly requestId: string }) => unknown;

/** A bridge socket that opens (or fails with `openError`) and answers each command with `reply`. */
class FakeBridgeSocket implements EmulatorGattWebSocket {
  readyState = 0;
  onopen: ((event: never) => void) | null = null;
  onmessage: ((event: never) => void) | null = null;
  onerror: ((event: never) => void) | null = null;
  onclose: ((event: never) => void) | null = null;
  readonly sent: string[] = [];

  constructor(readonly url: string, private readonly reply: Reply, openError: string | null) {
    setTimeout(() => {
      if (openError !== null) {
        this.onerror?.({ message: openError } as never);
        return;
      }
      this.readyState = 1;
      this.onopen?.({} as never);
    }, 0);
  }

  send(data: string): void {
    this.sent.push(data);
    const command = JSON.parse(data) as { type: string; requestId: string };
    const response = this.reply(command);
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(response) } as never), 0);
  }

  close(): void {
    this.readyState = 3;
    setTimeout(() => this.onclose?.({ code: 1000, reason: '' } as never), 0);
  }
}

const ADVERTISEMENT = {
  peer: 'g2_r',
  name: 'Even G2_EMU_R',
  address: 'AA:BB:CC:DD:EE:01',
  connectable: true,
  serviceUuids: [],
  emulator: { backend: 'renode', executesFirmware: true },
};

function bridge(advertisements: readonly unknown[]): Reply {
  return (command) => ({
    type: 'response',
    requestId: command.requestId,
    command: command.type,
    result: command.type === 'scan_start' ? { scanning: true, advertisements } : { scanning: false },
  });
}

describe('bridge probe', () => {
  it('accepts a bridge that advertises firmware on Renode and sends the code as the token', async () => {
    const sockets: FakeBridgeSocket[] = [];
    const probe = await probeEmulatorBridge('ws://10.0.0.2:47811/', 'ABCD2345', {
      webSocketFactory: (url) => {
        const socket = new FakeBridgeSocket(url, bridge([ADVERTISEMENT]), null);
        sockets.push(socket);
        return socket;
      },
    });
    expect(probe).toEqual({ ok: true });
    expect(sockets[0]!.url).toBe('ws://10.0.0.2:47811/?token=ABCD2345');
    expect(sockets[0]!.sent.map((text) => (JSON.parse(text) as { type: string }).type)).toEqual(['scan_start', 'scan_stop']);
    expect(sockets[0]!.readyState).toBe(3);
  });

  it.each([
    { backend: 'qemu', executesFirmware: true },
    { backend: 'renode', executesFirmware: false },
  ])('refuses a bridge that does not run the original firmware on Renode: %o', async (emulator) => {
    const probe = await probeEmulatorBridge('ws://10.0.0.2:47811/', 'ABCD2345', {
      webSocketFactory: (url) => new FakeBridgeSocket(url, bridge([{ ...ADVERTISEMENT, emulator }]), null),
    });
    expect(probe).toEqual({
      ok: false,
      message: expect.stringContaining(`backend "${emulator.backend}" with executesFirmware=${String(emulator.executesFirmware)}`),
    });
  });

  it('names a rejected pairing code', async () => {
    const probe = await probeEmulatorBridge('ws://10.0.0.2:47811/', 'ABCD2345', {
      webSocketFactory: (url) =>
        new FakeBridgeSocket(url, bridge([]), 'Expected HTTP 101 response but was 401 Unauthorized'),
    });
    expect(probe).toEqual({ ok: false, message: 'The bridge rejected the pairing code.' });
  });

  it('tells the user to wait while the bridge locks out repeated wrong codes', async () => {
    const probe = await probeEmulatorBridge('ws://10.0.0.2:47811/', 'ABCD2345', {
      webSocketFactory: (url) =>
        new FakeBridgeSocket(url, bridge([]), 'Expected HTTP 101 response but was 429 Too Many Requests'),
    });
    expect(probe).toEqual({ ok: false, message: 'Too many wrong pairing codes. Wait a minute, then try again.' });
  });

  it('fails when the bridge advertises nothing to read metadata from', async () => {
    const probe = await probeEmulatorBridge('ws://10.0.0.2:47811/', 'ABCD2345', {
      webSocketFactory: (url) => new FakeBridgeSocket(url, bridge([]), null),
    });
    expect(probe).toEqual({ ok: false, message: 'The bridge advertised no devices.' });
  });

  it('settles as failed and closes the socket when aborted', async () => {
    const sockets: FakeBridgeSocket[] = [];
    const controller = new AbortController();
    const pending = probeEmulatorBridge('ws://10.0.0.2:47811/', 'ABCD2345', {
      signal: controller.signal,
      webSocketFactory: (url) => {
        const socket = new FakeBridgeSocket(url, bridge([ADVERTISEMENT]), null);
        sockets.push(socket);
        return socket;
      },
    });
    controller.abort();
    const probe = await pending;
    expect(probe.ok).toBe(false);
    expect(sockets.map((socket) => [socket.sent.length, socket.readyState])).toEqual([[0, 3]]);
  });
});
