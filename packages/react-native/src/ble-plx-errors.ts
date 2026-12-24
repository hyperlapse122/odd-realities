import type { AppError, Outcome } from './types.js';

export function appError(
  code: string,
  message: string,
  retryable: boolean,
  cause?: string,
): AppError {
  if (cause === undefined) return { code, message, retryable };
  return { code, message, retryable, cause };
}

export function okOutcome<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

export function failOutcome<T>(
  code: string,
  message: string,
  retryable: boolean,
  cause?: string,
): Outcome<T> {
  return { ok: false, error: appError(code, message, retryable, cause) };
}

export function messageOf(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  if (typeof error === 'object' && error !== null && 'message' in error) {
    const message = error.message;
    if (typeof message === 'string') return message;
  }
  return 'Unknown BLE error';
}

function bleErrorCodeOf(error: unknown): number | null {
  if (typeof error !== 'object' || error === null) return null;
  if (!('errorCode' in error)) return null;
  const value = error.errorCode;
  return typeof value === 'number' ? value : null;
}

export function mapBleFailure(error: unknown, fallbackCode: string): AppError {
  const message = messageOf(error);
  const code = bleErrorCodeOf(error);
  switch (code) {
    case 1:
      return appError('transport_disposed', message, false, 'ble_error_1');
    case 2:
      return appError('operation_cancelled', message, true, 'ble_error_2');
    case 3:
      return appError('operation_timeout', message, true, 'ble_error_3');
    case 6:
      return appError('connect_timeout', message, true, 'ble_error_6');
    case 7:
      return appError('disconnected', message, true, 'ble_error_7');
    case 10:
      return appError('connect_failed', message, true, 'ble_error_10');
    case 100:
      return appError('bluetooth_unavailable', message, false, 'ble_error_100');
    case 101:
      return appError('permission_denied', message, true, 'ble_error_101');
    case 102:
      return appError('bluetooth_off', message, true, 'ble_error_102');
    default:
      return appError(
        fallbackCode,
        message,
        true,
        code === null ? undefined : `ble_error_${code}`,
      );
  }
}
