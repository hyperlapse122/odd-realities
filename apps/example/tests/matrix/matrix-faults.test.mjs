import { createRequire } from 'node:module';
import { once } from 'node:events';
import { expect, test } from 'vitest';
import { parseMatrixFaults, startFaultRelay } from '../../scripts/matrix-faults.mjs';

const require = createRequire(new URL('../../../emulator/package.json', import.meta.url));
const { WebSocket, WebSocketServer } = require('ws');

test('validates fault settings, including a fully depleted battery', () => {
  expect(parseMatrixFaults(['--battery', '0', '--soak', '3'])).toEqual({ battery: 0, soak: 3 });
  for (const args of [['--battery', '101'], ['--soak', '0'], ['--drop-every'], ['--delay-ms', '1.5']]) {
    expect(() => parseMatrixFaults(args)).toThrow();
  }
});

test('delays and drops notifications, disconnects once, and forwards reconnections', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const probe = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(probe, 'listening');
  const bakedPort = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  const records = [];
  const relay = await startFaultRelay(`ws://127.0.0.1:${server.address().port}/`, {
    'drop-every': 2, 'delay-ms': 30, 'disconnect-after': 3,
  }, (record) => records.push(record), bakedPort);
  async function connect() {
    const connected = once(server, 'connection');
    const client = new WebSocket(`ws://127.0.0.1:${relay.port}/?token=test`, {
      headers: { authorization: 'Bearer test' },
    });
    const [upstream, request] = await connected;
    expect(request.url).toBe('/?token=test');
    expect(request.headers.authorization).toBe('Bearer test');
    return { client, upstream };
  }
  try {
    expect(relay.port).toBe(bakedPort);
    const { client, upstream } = await connect();
    const received = [];
    client.on('message', (data) => received.push(JSON.parse(data.toString())));
    const command = once(upstream, 'message');
    client.send('command');
    expect((await command)[0].toString()).toBe('command');
    const first = { type: 'notification', seq: 1 };
    const control = { type: 'response' };
    let next = once(client, 'message');
    upstream.send(JSON.stringify(first));
    upstream.send(JSON.stringify(control));
    await next;
    expect(received).toEqual([control]);
    await once(client, 'message');
    expect(received).toEqual([control, first]);
    const disconnected = once(client, 'close');
    upstream.send(JSON.stringify({ type: 'notification', seq: 2 }));
    upstream.send(JSON.stringify({ type: 'notification', seq: 3 }));
    await disconnected;
    expect(received).toEqual([control, first]);
    expect(records.map(({ kind, notification }) => [kind, notification])).toEqual([
      ['delay', 1], ['drop', 2], ['disconnect', 3],
    ]);

    const reconnected = await connect();
    next = once(reconnected.client, 'message');
    reconnected.upstream.send(JSON.stringify(control));
    expect(JSON.parse((await next)[0].toString())).toEqual(control);
  } finally {
    await relay.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});
