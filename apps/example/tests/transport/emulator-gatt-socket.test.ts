import { describe, expect, it, vi } from 'vitest';

import { DeviceClock } from '@hyperlapse122/odd-realities-react-native/session';
import { EmulatorGattSocketClient } from '../../src/transport/emulator-gatt-socket';
import {
  EMULATOR_GATT_DEFAULT_CONFIG,
  type EmulatorGattWebSocket,
} from '../../src/transport/emulator-gatt-types';
import { waitFor } from '../support/wait';

function harness(clock?: DeviceClock) {
  const sockets: EmulatorGattWebSocket[] = [];
  const onSocketDown = vi.fn();
  const onDiagnostic = vi.fn();
  const client = new EmulatorGattSocketClient({
    url: 'ws://localhost/',
    token: 'private-test-token',
    config: EMULATOR_GATT_DEFAULT_CONFIG,
    ...(clock === undefined ? {} : { clock }),
    webSocketFactory: () => {
      const socket = {
        readyState: 1,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: vi.fn(),
        close: vi.fn(),
      };
      sockets.push(socket);
      return socket;
    },
    callbacks: {
      onAdvertisement: vi.fn(),
      onNotification: vi.fn(),
      onDisconnected: vi.fn(),
      onDiagnostic,
      onSocketDown,
    },
  });
  return { client, sockets, onSocketDown, onDiagnostic };
}

async function open({ client, sockets }: ReturnType<typeof harness>) {
  const opening = client.ensureOpen();
  const socket = sockets.at(-1)!;
  socket.onopen?.({} as never);
  await opening;
  return socket;
}

describe('EmulatorGattSocketClient socket failures', () => {
  it('uses the React Native follow-up close reason and settles pending work once', async () => {
    const subject = harness();
    const socket = await open(subject);
    const pending = subject.client.request(
      { type: 'scan_stop', requestId: 'pending' }, { timeoutMs: 1000 },
    );
    const rejected = expect(pending).rejects.toThrow('Connection reset by peer');

    socket.onerror?.({} as never);
    socket.onclose?.({ code: 1006, reason: 'Connection reset by peer' } as never);

    await rejected;
    expect(subject.onSocketDown).toHaveBeenCalledTimes(1);
    expect(subject.onDiagnostic).toHaveBeenCalledWith({
      kind: 'socket_closed',
      message: 'WebSocket closed (code 1006: Connection reset by peer)',
    });
  });

  it('handles a standalone error and does not let stale callbacks affect a new socket', async () => {
    const subject = harness();
    const socket = await open(subject);
    const previousClose = socket.onclose;
    socket.onerror?.({} as never);
    await Promise.resolve();
    expect(subject.onSocketDown).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: 'WebSocket connection closed: WebSocket error event' }),
    );

    await open(subject);
    previousClose?.({ code: 1006, reason: 'Broken pipe' } as never);
    expect(subject.onSocketDown).toHaveBeenCalledTimes(1);
  });

  it('waits for socket teardown when a reconnect starts during the error event', async () => {
    const subject = harness();
    const socket = await open(subject);
    const pending = subject.client.request(
      { type: 'scan_stop', requestId: 'before-reconnect' }, { timeoutMs: 1000 },
    );
    const rejected = expect(pending).rejects.toThrow('WebSocket error event');
    socket.onerror?.({} as never);
    const reopen = subject.client.ensureOpen();
    expect(subject.sockets).toHaveLength(1);

    await Promise.resolve();
    expect(subject.sockets).toHaveLength(2);
    subject.sockets[1]!.onopen?.({} as never);
    await reopen;
    await rejected;
    expect(subject.onSocketDown).toHaveBeenCalledTimes(1);
  });

  it('retains an opening authentication error when the close has no reason', async () => {
    const subject = harness();
    const opening = subject.client.ensureOpen();
    const socket = subject.sockets[0]!;
    socket.onerror?.({ message: 'Unexpected server response: 401' } as never);
    socket.onclose?.({ code: 1006, reason: '' } as never);
    await expect(opening).rejects.toMatchObject({ code: 'auth_failed', retryable: false });
    expect(subject.onDiagnostic).toHaveBeenCalledWith({ kind: 'socket_error', message: 'HTTP 401 Unauthorized' });
  });

  it('uses the actual close code even after a recognized error', async () => {
    const subject = harness();
    const socket = await open(subject);
    socket.onerror?.({ message: 'Broken pipe' } as never);
    socket.onclose?.({ code: 1001, reason: 'bridge shutting down' } as never);
    await Promise.resolve();
    expect(subject.onSocketDown).toHaveBeenCalledTimes(1);
    expect(subject.onSocketDown.mock.calls[0]![0].code).toBe('connection_closed');
    expect(subject.onSocketDown.mock.calls[0]![0].message).toContain('1001');
  });

  it.each(['close', 'error'])('keeps unknown %s text out of diagnostics and failures', async (kind) => {
    const subject = harness();
    const socket = await open(subject);
    const secret = 'ws://localhost/?token=private-test-token&value=other-secret';
    if (kind === 'close') socket.onclose?.({ code: 1006, reason: secret } as never);
    else socket.onerror?.({ message: secret } as never);

    await Promise.resolve();
    expect(subject.onSocketDown).toHaveBeenCalledTimes(1);
    expect(subject.onSocketDown.mock.calls[0]![0].message).not.toContain(secret);
    expect(JSON.stringify(subject.onDiagnostic.mock.calls)).not.toContain(secret);
  });
});

describe('EmulatorGattSocketClient device time', () => {
  const lastWait = (socket: EmulatorGattWebSocket) =>
    JSON.parse(vi.mocked(socket.send).mock.lastCall![0]) as { type: string; requestId: string; untilMs: number };
  const answer = (socket: EmulatorGattWebSocket, message: object) =>
    socket.onmessage?.({ data: JSON.stringify(message) } as never);
  const reach = async (socket: EmulatorGattWebSocket, timeMs: number) => {
    const { requestId } = lastWait(socket);
    answer(socket, { type: 'response', command: 'wait_clock', requestId, result: { timeMs } });
    await vi.waitFor(() => expect(lastWait(socket).requestId).not.toBe(requestId), { timeout: 60_000 });
  };

  it('ends a wait when the devices have run that long, however long the phone waited', async () => {
    const clock = new DeviceClock();
    const socket = await open(harness(clock));
    expect(lastWait(socket)).toMatchObject({ type: 'wait_clock', untilMs: 0 });
    await reach(socket, 1_000);
    const done = vi.fn();
    clock.setTimeout(done, 80);
    await reach(socket, 1_050);
    // The devices stop where the app waits, not a whole step later.
    expect(lastWait(socket).untilMs).toBe(1_080);
    expect(done).not.toHaveBeenCalled();
    await reach(socket, 1_080);
    expect(done).toHaveBeenCalledOnce();
  });

  it('counts phone time again once the bridge is gone', async () => {
    const clock = new DeviceClock();
    const socket = await open(harness(clock));
    await reach(socket, 5_000);
    const done = vi.fn();
    clock.setTimeout(done, 5);
    socket.onclose?.({ code: 1006, reason: '' } as never);
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 60_000 });
  });

  it('stays on phone time with a bridge that does not know the command', async () => {
    const clock = new DeviceClock();
    const subject = harness(clock);
    const socket = await open(subject);
    answer(socket, { type: 'error', requestId: lastWait(socket).requestId, code: 'UNKNOWN_COMMAND', message: 'unknown command wait_clock' });
    const done = vi.fn();
    clock.setTimeout(done, 5);
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce(), { timeout: 60_000 });
    expect(subject.onDiagnostic).not.toHaveBeenCalled();
  });
});
