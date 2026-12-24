import { createRequire } from 'node:module';
import { once } from 'node:events';

export function parseMatrixFaults(flags) {
  const ranges = {
    'drop-every': [1, Number.MAX_SAFE_INTEGER],
    'delay-ms': [0, 10_000],
    'disconnect-after': [1, Number.MAX_SAFE_INTEGER],
    battery: [0, 100],
    soak: [1, 10_000],
  };
  return Object.fromEntries(Object.entries(ranges).flatMap(([name, [min, max]]) => {
    const index = flags.indexOf(`--${name}`);
    if (index === -1) return [];
    const raw = flags[index + 1];
    const value = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) {
      throw new Error(`--${name} needs an integer between ${min} and ${max}`);
    }
    return [[name, value]];
  }));
}

export async function startFaultRelay(upstreamUrl, faults, record, port = 0) {
  const require = createRequire(new URL('../../emulator/package.json', import.meta.url));
  const { WebSocket, WebSocketServer } = require('ws');
  const server = new WebSocketServer({ host: '127.0.0.1', port });
  let notification = 0;
  server.on('connection', (phone, request) => {
    const upstreamAddress = new URL(upstreamUrl);
    upstreamAddress.search = new URL(request.url, 'ws://localhost').search;
    const { authorization } = request.headers;
    const headers = authorization === undefined ? {} : { authorization };
    const upstream = new WebSocket(upstreamAddress, { headers });
    const pending = [];
    const timers = new Set();
    const close = () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      upstream.terminate();
      phone.terminate();
    };
    for (const socket of [phone, upstream]) {
      socket.once('close', close);
      socket.on('error', close);
    }
    phone.on('message', (data, binary) => {
      if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary });
      else if (upstream.readyState === WebSocket.CONNECTING) pending.push([data, binary]);
    });
    upstream.once('open', () => {
      for (const [data, binary] of pending) upstream.send(data, { binary });
      pending.length = 0;
    });
    upstream.on('message', (data, binary) => {
      if (phone.readyState !== WebSocket.OPEN) return;
      const packet = binary ? null : JSON.parse(data.toString());
      if (packet?.type !== 'notification') {
        phone.send(data, { binary });
        return;
      }
      notification += 1;
      if (notification === faults['disconnect-after']) {
        record({ kind: 'disconnect', notification, packet });
        close();
      } else if (faults['drop-every'] !== undefined && notification % faults['drop-every'] === 0) {
        record({ kind: 'drop', notification, packet });
      } else if (faults['delay-ms'] > 0) {
        record({ kind: 'delay', notification, packet, ms: faults['delay-ms'] });
        const timer = setTimeout(() => {
          timers.delete(timer);
          if (phone.readyState === WebSocket.OPEN) phone.send(data, { binary });
        }, faults['delay-ms']);
        timers.add(timer);
      } else {
        phone.send(data, { binary });
      }
    });
  });
  await once(server, 'listening');
  return {
    port: server.address().port,
    close: () => new Promise((resolve) => {
      for (const phone of server.clients) phone.terminate();
      server.close(resolve);
    }),
  };
}
