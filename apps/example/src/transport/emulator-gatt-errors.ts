import type { GattErrorCode } from '@hyperlapse122/odd-realities-protocol/transport';

import type { AppError, Outcome } from '@hyperlapse122/odd-realities-react-native/transport';

export function okOutcome<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

export function failOutcome<T>(
  code: string,
  message: string,
  retryable: boolean,
  cause?: string,
): Outcome<T> {
  const error: AppError = cause === undefined
    ? { code, message, retryable }
    : { code, message, retryable, cause };
  return { ok: false, error };
}

export function errorMessageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = error.message;
    if (typeof message === 'string') return message;
  }
  return 'Unknown error';
}

export class EmulatorGattRequestFailure extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly causeMessage?: string;

  constructor(code: string, message: string, retryable: boolean, causeMessage?: string) {
    super(message);
    this.name = 'EmulatorGattRequestFailure';
    this.code = code;
    this.retryable = retryable;
    if (causeMessage !== undefined) this.causeMessage = causeMessage;
  }
}

export class EmulatorGattTransportError extends Error {
  readonly code: string;
  readonly retryable: boolean;
  readonly causeMessage?: string;

  constructor(code: string, message: string, retryable: boolean, cause?: string) {
    super(cause === undefined ? message : `${message}: ${cause}`);
    this.name = 'EmulatorGattTransportError';
    this.code = code;
    this.retryable = retryable;
    if (cause !== undefined) this.causeMessage = cause;
  }
}

const RETRYABLE_BRIDGE_CODES: ReadonlySet<GattErrorCode> = new Set<GattErrorCode>([
  'QUEUE_OVERFLOW',
  'CONNECTION_CLOSED',
  'ATT_ERROR',
  'STALE_CONNECTION',
  'EMULATOR_ERROR',
  'INTERNAL_ERROR',
]);

/** Bridge codes that stand for a radio failure take the code BlePlxGattTransport reports for it. */
const HARDWARE_EQUIVALENT_CODES: Partial<Record<GattErrorCode, string>> = {
  ATT_ERROR: 'write_failed',
};

export function bridgeErrorCode(code: GattErrorCode): string {
  return HARDWARE_EQUIVALENT_CODES[code] ?? code.toLowerCase();
}

export function bridgeErrorRetryable(code: GattErrorCode): boolean {
  return RETRYABLE_BRIDGE_CODES.has(code);
}

export function bridgeErrorMessageFailure(message: {
  readonly code: GattErrorCode;
  readonly message: string;
}): EmulatorGattRequestFailure {
  return new EmulatorGattRequestFailure(
    bridgeErrorCode(message.code),
    message.message,
    bridgeErrorRetryable(message.code),
    message.code,
  );
}

export function failureFromUnknown(
  error: unknown,
  fallbackCode: string,
): EmulatorGattRequestFailure {
  if (error instanceof EmulatorGattRequestFailure) return error;
  if (error instanceof EmulatorGattTransportError) {
    return new EmulatorGattRequestFailure(error.code, error.message, error.retryable, error.causeMessage);
  }
  return new EmulatorGattRequestFailure(fallbackCode, errorMessageOf(error), true);
}

export function appErrorFromFailure(failure: EmulatorGattRequestFailure): AppError {
  const { code, message, retryable, causeMessage } = failure;
  return causeMessage === undefined
    ? { code, message, retryable }
    : { code, message, retryable, cause: causeMessage };
}

export function failureOutcome<T>(failure: EmulatorGattRequestFailure): Outcome<T> {
  return { ok: false, error: appErrorFromFailure(failure) };
}

export function abortFailure(message = 'Operation aborted'): EmulatorGattRequestFailure {
  return new EmulatorGattRequestFailure('aborted', message, true);
}

export function disposedFailure(message = 'Transport was disposed'): EmulatorGattRequestFailure {
  return new EmulatorGattRequestFailure('transport_disposed', message, false);
}
