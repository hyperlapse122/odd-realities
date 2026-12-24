import { WebSocket, type RawData } from 'ws';
import {
  parseServerMessage,
  type ClientCommand,
  type NotificationMessage,
  type RequestId,
  type ServerMessage,
} from '@hyperlapse122/odd-realities-protocol/transport';

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

export type GattCommandInput = DistributiveOmit<ClientCommand, 'requestId'>;

export interface GattClientOptions {
  readonly authorization?: boolean;
  readonly queryToken?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
}

interface PendingRequest {
  readonly resolve: (message: ServerMessage) => void;
}

interface MessageWaiter {
  readonly predicate: (message: ServerMessage) => boolean;
  readonly resolve: (message: ServerMessage) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

function rawDataToText(data: RawData): string | null {
  if (Buffer.isBuffer(data)) return data.toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  if (Array.isArray(data)) {
    const parts: Buffer[] = [];
    for (const part of data) {
      if (!Buffer.isBuffer(part)) return null;
      parts.push(part);
    }
    return Buffer.concat(parts).toString('utf8');
  }
  return null;
}

export class RawGattClient {
  readonly socket: WebSocket;
  readonly parseFailures: string[] = [];
  readonly received: ServerMessage[] = [];
  private readonly pending = new Map<RequestId, PendingRequest>();
  private readonly queue: ServerMessage[] = [];
  private readonly waiters: MessageWaiter[] = [];
  private counter = 0;
  private closed = false;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.on('message', (data, isBinary) => {
      this.handleMessage(data, isBinary);
    });
    socket.on('close', () => {
      this.closed = true;
      const error = new Error('GATT WebSocket client closed');
      for (const pending of this.pending.values()) pending.resolve({ type: 'error', requestId: null, code: 'INTERNAL_ERROR', message: error.message });
      this.pending.clear();
      for (const waiter of this.waiters.splice(0)) {
        clearTimeout(waiter.timer);
        waiter.reject(error);
      }
    });
    socket.on('error', () => {});
  }

  static connect(url: string, token: string, options: GattClientOptions = {}): Promise<RawGattClient> {
    let target = url;
    const headers: Record<string, string> = { ...options.headers };
    if (options.authorization !== false) {
      headers.Authorization = `Bearer ${token}`;
    }
    if (options.queryToken === true) {
      const separator = target.includes('?') ? '&' : '?';
      target = `${target}${separator}token=${encodeURIComponent(token)}`;
    }
    const socket = new WebSocket(target, { headers });
    return new Promise<RawGattClient>((resolve, reject) => {
      const onOpen = () => {
        socket.off('error', onError);
        resolve(new RawGattClient(socket));
      };
      const onError = (error: Error) => {
        socket.off('open', onOpen);
        reject(error);
      };
      socket.once('open', onOpen);
      socket.once('error', onError);
    });
  }

  private handleMessage(data: RawData, isBinary: boolean): void {
    if (isBinary) {
      this.parseFailures.push('received binary server message');
      return;
    }
    const text = rawDataToText(data);
    if (text === null) {
      this.parseFailures.push('unreadable server message frame');
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      this.parseFailures.push(`invalid JSON: ${text.slice(0, 80)}`);
      return;
    }
    const message = parseServerMessage(parsed);
    if (!message.ok) {
      this.parseFailures.push(`${message.code}: ${message.message}`);
      return;
    }
    const value = message.value;
    this.received.push(value);
    if ((value.type === 'response' || value.type === 'error') && value.requestId !== null) {
      const pending = this.pending.get(value.requestId);
      if (pending !== undefined) {
        this.pending.delete(value.requestId);
        pending.resolve(value);
        return;
      }
    }
    const waiterIndex = this.waiters.findIndex((waiter) => waiter.predicate(value));
    if (waiterIndex !== -1) {
      const waiter = this.waiters.splice(waiterIndex, 1)[0];
      if (waiter !== undefined) {
        clearTimeout(waiter.timer);
        waiter.resolve(value);
        return;
      }
    }
    this.queue.push(value);
  }

  nextRequestId(): RequestId {
    this.counter += 1;
    return `req-${this.counter}`;
  }

  send(command: ClientCommand): Promise<ServerMessage> {
    if (this.closed || this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('GATT WebSocket client is not open'));
    }
    return new Promise<ServerMessage>((resolve) => {
      this.pending.set(command.requestId, { resolve });
      this.socket.send(JSON.stringify(command));
    });
  }

  request(command: GattCommandInput): Promise<ServerMessage> {
    const requestId = this.nextRequestId();
    switch (command.type) {
      case 'scan_start':
        return this.send({ type: 'scan_start', requestId });
      case 'scan_stop':
        return this.send({ type: 'scan_stop', requestId });
      case 'connect':
        return this.send({ type: 'connect', requestId, peer: command.peer });
      case 'disconnect':
        return this.send({ type: 'disconnect', requestId, connectionId: command.connectionId });
      case 'subscribe':
        return this.send({
          type: 'subscribe',
          requestId,
          connectionId: command.connectionId,
          characteristic: command.characteristic,
          enable: command.enable,
        });
      case 'read':
        return this.send({ ...command, requestId });
      case 'write':
        return this.send({
          type: 'write',
          requestId,
          connectionId: command.connectionId,
          characteristic: command.characteristic,
          data: command.data,
          withResponse: command.withResponse,
        });
      case 'wait_clock':
        return this.send({ type: 'wait_clock', requestId, untilMs: command.untilMs });
      case 'request_mtu':
        return this.send({ type: 'request_mtu', requestId, connectionId: command.connectionId, mtu: command.mtu });
    }
  }

  sendText(text: string): void {
    this.socket.send(text);
  }

  waitForMessage(
    predicate: (message: ServerMessage) => boolean,
    timeoutMs = 3000,
  ): Promise<ServerMessage> {
    const queuedIndex = this.queue.findIndex((message) => predicate(message));
    if (queuedIndex !== -1) {
      const [message] = this.queue.splice(queuedIndex, 1);
      if (message !== undefined) return Promise.resolve(message);
    }
    return new Promise<ServerMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        const index = this.waiters.findIndex((waiter) => waiter.timer === timer);
        if (index !== -1) this.waiters.splice(index, 1);
        reject(new Error('timed out waiting for GATT bridge message'));
      }, timeoutMs);
      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  async nextNotification(
    predicate: (message: NotificationMessage) => boolean = () => true,
    timeoutMs = 3000,
  ): Promise<NotificationMessage> {
    const message = await this.waitForMessage(
      (candidate) => candidate.type === 'notification' && predicate(candidate),
      timeoutMs,
    );
    if (message.type !== 'notification') throw new Error('expected notification message');
    return message;
  }

  close(): Promise<void> {
    if (this.closed || this.socket.readyState === WebSocket.CLOSED) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.socket.terminate();
        resolve();
      }, 200);
      timer.unref();
      this.socket.once('close', () => {
        clearTimeout(timer);
        resolve();
      });
      this.socket.close(1000, 'client done');
    });
  }
}

export async function expectCloseStatus(url: string, token: string, options: GattClientOptions = {}): Promise<number> {
  const target = options.queryToken === true
    ? `${url}${url.includes('?') ? '&' : '?'}token=${encodeURIComponent(token)}`
    : url;
  const headers: Record<string, string> = { ...options.headers };
  if (options.authorization !== false) headers.Authorization = `Bearer ${token}`;
  return new Promise<number>((resolve, reject) => {
    const socket = new WebSocket(target, { headers });
    socket.once('unexpected-response', (_request, response) => {
      resolve(response.statusCode ?? 0);
      socket.terminate();
    });
    socket.once('open', () => {
      socket.terminate();
      reject(new Error('unexpectedly authorized'));
    });
    socket.once('error', (error) => {
      reject(error);
    });
  });
}
