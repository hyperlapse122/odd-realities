import type { Outcome } from '../transport.js';
import type { ActiveRole } from './types.js';

export function okOutcome<T>(value: T): Outcome<T> {
  return { ok: true, value };
}

export function failOutcome<T>(code: string, message: string, retryable = false): Outcome<T> {
  return { ok: false, error: { code, message, retryable } };
}

export function roleTag(role: ActiveRole): string {
  if (role === 'g2_l') return 'G2L';
  if (role === 'r1') return 'R1';
  return 'G2';
}

export function errorMessageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function errorCodeOf(error: unknown, fallback: string): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return fallback;
}
