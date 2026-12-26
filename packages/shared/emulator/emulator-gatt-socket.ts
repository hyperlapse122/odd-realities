import { scheduleMicrotask } from '../microtask.js';
import {
  parseServerMessage,
  type Advertisement,
  type ClientCommand,
  type ClientCommandType,
  type ConnectionId,
  type DisconnectedMessage,
  type NotificationMessage,
  type RequestId,
  type ServerMessage,
  type ServerResponseMessage,
} from '@hyperlapse122/odd-realities-protocol/transport';

import {
  abortFailure,
  bridgeErrorMessageFailure,
  disposedFailure,
  EmulatorGattRequestFailure,
  errorMessageOf,
} from './emulator-gatt-errors.js';
import type { DeviceClock } from '../session/index.js';
import type {
  EmulatorGattDiagnostic,
  EmulatorGattTransportConfig,
  EmulatorGattWebSocket,
  EmulatorGattWebSocketFactory,
} from './emulator-gatt-types.js';

const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;
const MAX_LATE_REQUESTS = 64;
/** The longest the devices run before the app has seen what they sent. */
const CLOCK_STEP_MS = 50;

interface PendingRequest {
  readonly requestId: RequestId;
  readonly commandType: ClientCommandType;
  readonly connectionId: ConnectionId | null;
  readonly respond: (message: ServerResponseMessage) => void;
  readonly fail: (failure: EmulatorGattRequestFailure) => void;
}

type LateResponseHandler = (message: ServerMessage) => void;

export interface EmulatorGattRequestOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
  readonly connectionId?: ConnectionId;
  readonly onLateResponse?: LateResponseHandler;
}

export interface EmulatorGattSocketCallbacks {
  readonly onAdvertisement: (advertisement: Advertisement) => void;
  readonly onNotification: (message: NotificationMessage) => void;
  readonly onDisconnected: (message: DisconnectedMessage) => void;
  readonly onDiagnostic: (diagnostic: EmulatorGattDiagnostic) => void;
  readonly onSocketDown: (failure: EmulatorGattRequestFailure) => void;
}

export interface EmulatorGattSocketClientOptions {
  readonly url: string;
  readonly token: string;
  readonly webSocketFactory?: EmulatorGattWebSocketFactory;
  readonly config: EmulatorGattTransportConfig;
  readonly callbacks: EmulatorGattSocketCallbacks;
  readonly clock?: DeviceClock;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function recordField(value: unknown, key: string): unknown {
  return isRecord(value) ? value[key] : undefined;
}

type SocketPayload =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'malformed'; readonly message: string };

function readSocketPayload(event: unknown): SocketPayload {
  const data = recordField(event, 'data');
  if (typeof data === 'string') return { kind: 'text', text: data };
  if (data instanceof ArrayBuffer || ArrayBuffer.isView(data)) {
    return { kind: 'malformed', message: 'binary server messages are not supported' };
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return { kind: 'malformed', message: 'binary server messages are not supported' };
  }
  return { kind: 'malformed', message: 'unreadable server message frame' };
}

interface CloseInfo {
  readonly code: number;
  readonly reason: string;
}

function readCloseInfo(event: unknown): CloseInfo {
  const code = recordField(event, 'code');
  const reason = recordField(event, 'reason');
  return {
    code: typeof code === 'number' && Number.isFinite(code) ? code : 1006,
    reason: typeof reason === 'string' ? safeSocketReason(reason) : '',
  };
}

function readSocketErrorMessage(event: unknown): string {
  const direct = recordField(event, 'message');
  if (typeof direct === 'string' && direct.length > 0) return direct;
  const nested = recordField(event, 'error');
  if (nested instanceof Error && nested.message.length > 0) return nested.message;
  if (isRecord(nested) && typeof nested.message === 'string' && nested.message.length > 0) {
    return nested.message;
  }
  return '';
}

function safeSocketReason(raw: string): string {
  if (/\b401\b|unauthori[sz]ed/i.test(raw)) return 'HTTP 401 Unauthorized';
  if (/\b429\b/.test(raw)) return 'HTTP 429 Too Many Requests';
  if (/connection reset/i.test(raw)) return 'Connection reset by peer';
  if (/broken pipe/i.test(raw)) return 'Broken pipe';
  if (/connection refused|econnrefused/i.test(raw)) return 'Connection refused';
  if (/timed? ?out|etimedout/i.test(raw)) return 'Connection timed out';
  if (/unexpected end of stream|end of input|\beof\b/i.test(raw)) return 'Unexpected end of stream';
  if (/unable to resolve host|unknownhostexception|enotfound/i.test(raw)) return 'Host lookup failed';
  if (raw === 'bridge shutting down') return 'bridge shutting down';
  return '';
}

function buildSocketUrl(url: string, token: string): string {
  const trimmed = url.trim();
  const hashAt = trimmed.indexOf('#');
  const base = hashAt === -1 ? trimmed : trimmed.slice(0, hashAt);
  const separator = base.endsWith('?') || base.endsWith('&')
    ? ''
    : base.includes('?')
      ? '&'
      : '?';
  return `${base}${separator}token=${encodeURIComponent(token)}`;
}

function defaultWebSocketFactory(url: string): EmulatorGattWebSocket {
  const constructor = globalThis.WebSocket;
  if (typeof constructor !== 'function') {
    throw new EmulatorGattRequestFailure(
      'websocket_unavailable',
      'No global WebSocket implementation is available',
      false,
    );
  }
  return new constructor(url);
}

function openFailureFromMessage(raw: string): EmulatorGattRequestFailure {
  if (/\b401\b/.test(raw) || /unauthori[sz]ed/i.test(raw)) {
    return new EmulatorGattRequestFailure(
      'auth_failed',
      `Raw GATT bridge authentication failed: ${raw}`,
      false,
      'http_401',
    );
  }
  return new EmulatorGattRequestFailure(
    'connect_failed',
    `WebSocket connection failed: ${raw}`,
    true,
  );
}

function socketDownFailure(raw: string, code = 1006): EmulatorGattRequestFailure {
  return new EmulatorGattRequestFailure(
    code === 1006 ? 'socket_closed' : 'connection_closed',
    `WebSocket connection closed: ${raw}`,
    true,
  );
}

function waitForOpen(promise: Promise<void>, signal: AbortSignal | undefined): Promise<void> {
  if (signal === undefined) return promise;
  if (signal.aborted) return Promise.reject(abortFailure('WebSocket open aborted'));
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const onAbort = (): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      reject(abortFailure('WebSocket open aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        resolve();
      },
      (failure: unknown) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', onAbort);
        reject(failure);
      },
    );
  });
}

export class EmulatorGattSocketClient {
  private readonly url: string;
  private readonly token: string;
  private readonly factory: EmulatorGattWebSocketFactory;
  private readonly config: EmulatorGattTransportConfig;
  private readonly callbacks: EmulatorGattSocketCallbacks;
  private readonly clock: DeviceClock | undefined;
  /** The `wait_clock` the bridge has not answered yet. */
  private clockRequestId: RequestId | null = null;
  private readonly pending = new Map<RequestId, PendingRequest>();
  private readonly lateHandlers = new Map<RequestId, LateResponseHandler>();
  private socket: EmulatorGattWebSocket | null = null;
  private pendingErrorSocket: EmulatorGattWebSocket | null = null;
  private openPromise: Promise<void> | null = null;
  private openFail: ((failure: EmulatorGattRequestFailure) => void) | null = null;
  private closeResolve: (() => void) | null = null;
  private closePromise: Promise<void> | null = null;
  private counter = 0;
  private closed = false;
  private closing = false;

  constructor(options: EmulatorGattSocketClientOptions) {
    this.url = options.url;
    this.token = options.token;
    this.factory = options.webSocketFactory ?? defaultWebSocketFactory;
    this.config = options.config;
    this.callbacks = options.callbacks;
    this.clock = options.clock;
  }

  nextRequestId(): RequestId {
    this.counter += 1;
    return `emu-${this.counter}`;
  }

  ensureOpen(signal?: AbortSignal): Promise<void> {
    if (this.closed) return Promise.reject(disposedFailure());
    if (signal?.aborted) return Promise.reject(abortFailure('WebSocket open aborted'));
    if (this.pendingErrorSocket !== null && this.socket === this.pendingErrorSocket) {
      return Promise.resolve().then(() => this.ensureOpen(signal));
    }
    if (this.socket !== null && this.socket.readyState === SOCKET_OPEN) {
      return Promise.resolve();
    }
    if (this.openPromise === null) {
      this.openPromise = this.startSocket();
    }
    return waitForOpen(this.openPromise, signal);
  }

  request(command: ClientCommand, options: EmulatorGattRequestOptions): Promise<ServerResponseMessage> {
    if (this.closed) return Promise.reject(disposedFailure());
    if (options.signal?.aborted) return Promise.reject(abortFailure());
    const socket = this.socket;
    if (socket === null || socket === this.pendingErrorSocket || socket.readyState !== SOCKET_OPEN) {
      return Promise.reject(
        new EmulatorGattRequestFailure('socket_closed', 'WebSocket is not open', true),
      );
    }
    return new Promise<ServerResponseMessage>((resolve, reject) => {
      const requestId = command.requestId;
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let signalListener: (() => void) | null = null;
      let entry: PendingRequest | null = null;

      const cleanup = (): void => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        if (signalListener !== null && options.signal !== undefined) {
          options.signal.removeEventListener('abort', signalListener);
          signalListener = null;
        }
      };
      const removePending = (): void => {
        if (entry !== null && this.pending.get(requestId) === entry) {
          this.pending.delete(requestId);
        }
      };
      const rememberLate = (): void => {
        if (options.onLateResponse === undefined) return;
        this.lateHandlers.set(requestId, options.onLateResponse);
        if (this.lateHandlers.size > MAX_LATE_REQUESTS) {
          const oldest = this.lateHandlers.keys().next().value;
          if (oldest !== undefined) this.lateHandlers.delete(oldest);
        }
      };
      const settle = (
        outcome:
          | { readonly ok: true; readonly message: ServerResponseMessage }
          | { readonly ok: false; readonly failure: EmulatorGattRequestFailure; readonly rememberLate: boolean },
      ): void => {
        if (settled) return;
        settled = true;
        cleanup();
        removePending();
        if (outcome.ok) {
          resolve(outcome.message);
          return;
        }
        if (outcome.rememberLate) rememberLate();
        reject(outcome.failure);
      };

      entry = {
        requestId,
        commandType: command.type,
        connectionId: options.connectionId ?? null,
        respond: (message) => settle({ ok: true, message }),
        fail: (failure) => settle({ ok: false, failure, rememberLate: false }),
      };
      this.pending.set(requestId, entry);

      if (options.signal !== undefined) {
        const onAbort = (): void => {
          settle({ ok: false, failure: abortFailure(), rememberLate: true });
        };
        signalListener = onAbort;
        options.signal.addEventListener('abort', onAbort, { once: true });
      }
      timer = setTimeout(() => {
        settle({
          ok: false,
          failure: new EmulatorGattRequestFailure(
            'request_timeout',
            `${command.type} request timed out after ${options.timeoutMs} ms`,
            true,
          ),
          rememberLate: true,
        });
      }, options.timeoutMs);

      try {
        socket.send(JSON.stringify(command));
      } catch (error) {
        settle({
          ok: false,
          failure: new EmulatorGattRequestFailure(
            'socket_send_failed',
            `Failed to send ${command.type}: ${errorMessageOf(error)}`,
            true,
          ),
          rememberLate: false,
        });
      }
    });
  }

  failConnectionRequests(connectionId: ConnectionId, failure: EmulatorGattRequestFailure): void {
    const matches: PendingRequest[] = [];
    for (const pending of this.pending.values()) {
      if (pending.connectionId === connectionId) matches.push(pending);
    }
    for (const pending of matches) pending.fail(failure);
  }

  close(): Promise<void> {
    if (this.closePromise !== null) return this.closePromise;
    this.closed = true;
    this.closing = true;
    const failure = disposedFailure('Transport was closed');
    this.failAllPending(failure);
    this.lateHandlers.clear();
    const failOpen = this.openFail;
    this.openFail = null;
    if (failOpen !== null) failOpen(failure);
    const socket = this.socket;
    if (socket === null) {
      this.closePromise = Promise.resolve();
      return this.closePromise;
    }
    this.closePromise = new Promise<void>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (): void => {
        if (done) return;
        done = true;
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        this.closeResolve = null;
        if (this.socket === socket) this.socket = null;
        this.detachSocket(socket);
        resolve();
      };
      this.closeResolve = finish;
      if (socket.readyState === SOCKET_CLOSED) {
        finish();
        return;
      }
      timer = setTimeout(() => {
        this.safeCloseSocket(socket, 1000, 'close timeout');
        finish();
      }, this.config.disconnectTimeoutMs);
      this.safeCloseSocket(socket, 1000, 'client done');
    });
    return this.closePromise;
  }

  private startSocket(): Promise<void> {
    const socketPromise = new Promise<void>((resolve, reject) => {
      let socket: EmulatorGattWebSocket;
      try {
        socket = this.factory(buildSocketUrl(this.url, this.token));
      } catch (error) {
        const failure = error instanceof EmulatorGattRequestFailure
          ? error
          : new EmulatorGattRequestFailure(
              'connect_failed',
              `Failed to create WebSocket: ${errorMessageOf(error)}`,
              true,
            );
        this.recordDiagnostic({ kind: 'socket_error', message: failure.message });
        reject(failure);
        return;
      }
      this.socket = socket;
      let settled = false;
      let socketOpen = false;
      let errorReason = '';
      let openTimer: ReturnType<typeof setTimeout> | null = null;

      const clearOpenTimer = (): void => {
        if (openTimer !== null) {
          clearTimeout(openTimer);
          openTimer = null;
        }
      };
      const finishOpen = (): void => {
        settled = true;
        clearOpenTimer();
        this.openFail = null;
      };
      const failOpen = (failure: EmulatorGattRequestFailure): void => {
        if (settled) return;
        finishOpen();
        reject(failure);
      };
      this.openFail = (failure) => {
        if (settled) return;
        finishOpen();
        if (this.socket === socket) this.socket = null;
        this.detachSocket(socket);
        this.safeCloseSocket(socket, 1000, 'open aborted');
        reject(failure);
      };
      openTimer = setTimeout(() => {
        const failure = new EmulatorGattRequestFailure(
          'connect_timeout',
          `WebSocket open timed out after ${this.config.openTimeoutMs} ms`,
          true,
        );
        this.recordDiagnostic({ kind: 'socket_error', message: failure.message });
        if (settled) return;
        finishOpen();
        if (this.socket === socket) this.socket = null;
        this.detachSocket(socket);
        this.safeCloseSocket(socket, 1000, 'open timeout');
        reject(failure);
      }, this.config.openTimeoutMs);

      socket.onopen = (_event: unknown): void => {
        if (this.socket !== socket || this.closing) return;
        socketOpen = true;
        if (!settled) {
          finishOpen();
          this.waitClock(socket, 0);
          resolve();
        }
      };
      socket.onmessage = (event: unknown): void => {
        if (this.socket !== socket || this.closed) return;
        this.handleMessage(event);
      };
      const finishSocketError = (reason: string): void => {
        if (this.socket !== socket || this.closing) return;
        this.recordDiagnostic({ kind: 'socket_error', message: reason });
        if (!socketOpen) {
          const failure = openFailureFromMessage(reason);
          failOpen(failure);
          if (this.socket === socket) this.socket = null;
          this.detachSocket(socket);
          this.safeCloseSocket(socket, 1000, 'open failed');
          return;
        }
        this.handleSocketDown(socket, socketDownFailure(reason));
      };
      socket.onerror = (event: unknown): void => {
        if (this.socket !== socket || this.closing || this.pendingErrorSocket === socket) return;
        errorReason = safeSocketReason(readSocketErrorMessage(event));
        // React Native dispatches a reasonless error immediately before its reason-bearing close.
        this.pendingErrorSocket = socket;
        scheduleMicrotask(() => {
          if (this.pendingErrorSocket !== socket) return;
          this.pendingErrorSocket = null;
          finishSocketError(errorReason || 'WebSocket error event');
        });
      };
      socket.onclose = (event: unknown): void => {
        if (this.socket !== socket) return;
        if (this.pendingErrorSocket === socket) this.pendingErrorSocket = null;
        const info = readCloseInfo(event);
        const reason = info.reason || errorReason;
        const raw = `WebSocket closed (code ${info.code}${reason.length > 0 ? `: ${reason}` : ''})`;
        if (this.closing) {
          this.socket = null;
          const resolveClose = this.closeResolve;
          this.closeResolve = null;
          resolveClose?.();
          return;
        }
        if (errorReason) this.recordDiagnostic({ kind: 'socket_error', message: errorReason });
        this.recordDiagnostic({ kind: 'socket_closed', message: raw });
        if (!socketOpen) {
          const failure = openFailureFromMessage(raw);
          failOpen(failure);
          if (this.socket === socket) this.socket = null;
          this.detachSocket(socket);
          return;
        }
        this.handleSocketDown(socket, socketDownFailure(raw, info.code));
      };
    });
    this.openPromise = socketPromise;
    void socketPromise.then(
      () => {
        if (this.openPromise === socketPromise) this.openPromise = null;
      },
      () => {
        if (this.openPromise === socketPromise) this.openPromise = null;
      },
    );
    return socketPromise;
  }

  private handleMessage(event: unknown): void {
    const payload = readSocketPayload(event);
    if (payload.kind === 'malformed') {
      this.recordDiagnostic({ kind: 'malformed_message', message: payload.message });
      return;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(payload.text);
    } catch {
      this.recordDiagnostic({
        kind: 'malformed_message',
        message: `invalid JSON: ${payload.text.slice(0, 80)}`,
      });
      return;
    }
    const parsed = parseServerMessage(parsedJson);
    if (!parsed.ok) {
      this.recordDiagnostic({
        kind: 'malformed_message',
        message: `${parsed.code}: ${parsed.message}`,
        requestId: parsed.requestId,
      });
      return;
    }
    this.dispatch(parsed.value);
  }

  private dispatch(message: ServerMessage): void {
    switch (message.type) {
      case 'response':
        this.handleResponse(message);
        return;
      case 'error':
        this.handleErrorMessage(message);
        return;
      case 'advertisement':
        this.callbacks.onAdvertisement(message.advertisement);
        return;
      case 'notification':
        this.callbacks.onNotification(message);
        return;
      case 'disconnected':
        this.callbacks.onDisconnected(message);
        return;
      default: {
        const exhaustive: never = message;
        void exhaustive;
      }
    }
  }

  /** Asks the bridge to answer when the devices reach the next moment the app waits for. */
  private waitClock(socket: EmulatorGattWebSocket, untilMs: number): void {
    if (this.clock === undefined || this.socket !== socket || this.closed) return;
    this.clockRequestId = `${this.nextRequestId()}-clock`;
    const command: ClientCommand = { type: 'wait_clock', requestId: this.clockRequestId, untilMs };
    try {
      socket.send(JSON.stringify(command));
    } catch {
      // A socket that cannot send is going down, which unfollows the clock.
    }
  }

  private handleClock(timeMs: number): void {
    const socket = this.socket;
    this.clockRequestId = null;
    if (this.clock === undefined || socket === null) return;
    this.clock.follow(timeMs);
    // Work that the timers and earlier notifications started runs before the devices go on.
    const defer = (globalThis as { setImmediate?: (fn: () => void) => void }).setImmediate ?? setTimeout;
    defer(() => {
      const next = this.clock?.untilNextMs() ?? CLOCK_STEP_MS;
      this.waitClock(socket, Math.ceil(timeMs + Math.max(1, Math.min(CLOCK_STEP_MS, next))));
    });
  }

  private handleResponse(message: ServerResponseMessage): void {
    if (message.command === 'wait_clock') {
      if (message.requestId === this.clockRequestId) this.handleClock(message.result.timeMs);
      return;
    }
    const pending = this.pending.get(message.requestId);
    if (pending === undefined) {
      if (this.consumeLateResponse(message)) return;
      this.recordDiagnostic({
        kind: 'unmatched_message',
        message: `no pending request for ${message.command} response`,
        requestId: message.requestId,
      });
      return;
    }
    if (pending.commandType !== message.command) {
      this.recordDiagnostic({
        kind: 'malformed_message',
        message: `response command ${message.command} did not match ${pending.commandType} request`,
        requestId: message.requestId,
      });
      pending.fail(
        new EmulatorGattRequestFailure(
          'protocol_error',
          `Response command ${message.command} did not match ${pending.commandType}`,
          false,
          'response_command_mismatch',
        ),
      );
      return;
    }
    pending.respond(message);
  }

  private handleErrorMessage(message: Extract<ServerMessage, { type: 'error' }>): void {
    // A bridge from before `wait_clock`: the app stays on the phone's clock.
    if (message.requestId !== null && message.requestId === this.clockRequestId) {
      this.clockRequestId = null;
      return;
    }
    if (message.requestId === null) {
      this.recordDiagnostic({
        kind: 'server_error',
        message: `${message.code}: ${message.message}`,
      });
      return;
    }
    const pending = this.pending.get(message.requestId);
    if (pending === undefined) {
      if (this.consumeLateResponse(message)) return;
      this.recordDiagnostic({
        kind: 'unmatched_message',
        message: `no pending request for ${message.code} error`,
        requestId: message.requestId,
      });
      return;
    }
    pending.fail(bridgeErrorMessageFailure(message));
  }

  private consumeLateResponse(message: ServerMessage): boolean {
    if (message.type !== 'response' && message.type !== 'error') return false;
    if (message.requestId === null) return false;
    const handler = this.lateHandlers.get(message.requestId);
    if (handler === undefined) return false;
    this.lateHandlers.delete(message.requestId);
    try {
      handler(message);
    } catch (error) {
      this.recordDiagnostic({
        kind: 'server_error',
        message: `late response handler failed: ${errorMessageOf(error)}`,
      });
    }
    return true;
  }

  private handleSocketDown(socket: EmulatorGattWebSocket, failure: EmulatorGattRequestFailure): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.detachSocket(socket);
    this.failAllPending(failure);
    this.lateHandlers.clear();
    this.safeCloseSocket(socket, 1000, 'socket failed');
    this.callbacks.onSocketDown(failure);
  }

  private failAllPending(failure: EmulatorGattRequestFailure): void {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const pending of entries) pending.fail(failure);
  }

  private detachSocket(socket: EmulatorGattWebSocket): void {
    socket.onopen = null;
    socket.onmessage = null;
    socket.onerror = null;
    socket.onclose = null;
    this.clockRequestId = null;
    this.clock?.unfollow();
  }

  private safeCloseSocket(socket: EmulatorGattWebSocket, code: number, reason: string): void {
    if (socket.readyState === SOCKET_CLOSED) return;
    try {
      socket.close(code, reason);
    } catch {
      // Closing a socket that failed during the handshake can throw; the failure is already reported.
    }
  }

  private recordDiagnostic(diagnostic: EmulatorGattDiagnostic): void {
    this.callbacks.onDiagnostic(diagnostic);
  }
}
