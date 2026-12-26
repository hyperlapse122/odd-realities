export type FirmwareErrorCode =
  | 'invalid_spec'
  | 'invalid_url'
  | 'http_status'
  | 'aborted'
  | 'timeout'
  | 'download_failed'
  | 'source_size_mismatch'
  | 'source_hash_mismatch'
  | 'cache_miss'
  | 'cache_invalid'
  | 'offline_miss'
  | 'offline_invalid'
  | 'invalid_zip'
  | 'unsafe_zip_member'
  | 'duplicate_zip_member'
  | 'missing_zip_member'
  | 'unsupported_zip'
  | 'encrypted_zip_member'
  | 'member_size_mismatch'
  | 'member_hash_mismatch'
  | 'member_crc_mismatch'
  | 'extract_failed'
  | 'storage_error';

export interface FirmwareErrorInfo {
  readonly code: FirmwareErrorCode;
  readonly message: string;
  readonly retryable: boolean;
}

const RETRYABLE_CODES: ReadonlySet<FirmwareErrorCode> = new Set([
  'aborted',
  'timeout',
  'download_failed',
  'storage_error',
]);

export class FirmwareError extends Error {
  readonly code: FirmwareErrorCode;
  readonly retryable: boolean;

  constructor(
    code: FirmwareErrorCode,
    message: string,
    options: { readonly retryable?: boolean } = {},
  ) {
    super(message);
    this.name = 'FirmwareError';
    this.code = code;
    this.retryable = options.retryable ?? RETRYABLE_CODES.has(code);
  }
}

const URL_PATTERN = /https?:\/\/[^\s"'<>]+/gi;
const TOKEN_QUERY = /([?&](?:token|access_token|auth|authorization|key|secret|signature|sig|expires)=)[^&\s#]+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_ASSIGNMENT = /\b(token|secret|password|authorization|api[_-]?key)\s*[:=]\s*[^\s,;]+/gi;

export function redactUrlForDisplay(rawUrl: string): string {
  try {
    const url = new URL(rawUrl);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return '[invalid-url]';
  }
}

export function redactFirmwareText(input: string): string {
  const withoutUrlSecrets = input.replace(URL_PATTERN, (match) => redactUrlForDisplay(match));
  return withoutUrlSecrets
    .replace(TOKEN_QUERY, '$1[redacted]')
    .replace(BEARER, 'Bearer [redacted]')
    .replace(SECRET_ASSIGNMENT, '$1=[redacted]');
}

export function requireFirmwareUrl(rawUrl: unknown): string {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) {
    throw new FirmwareError('invalid_url', 'source URL must be a non-empty HTTPS URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new FirmwareError(
      'invalid_url',
      `non-HTTPS URL rejected: ${redactUrlForDisplay(rawUrl)}`,
    );
  }
  if (parsed.protocol.toLowerCase() !== 'https:' || parsed.hostname.length === 0) {
    throw new FirmwareError(
      'invalid_url',
      `non-HTTPS URL rejected: ${redactUrlForDisplay(rawUrl)}`,
    );
  }
  return rawUrl;
}

export function downloadTooLargeError(url: string, maxBytes: number): FirmwareError {
  return new FirmwareError(
    'source_size_mismatch',
    `source size mismatch for ${redactUrlForDisplay(url)}: expected ${maxBytes} bytes, source is larger`,
    { retryable: false },
  );
}

export function toFirmwareError(error: unknown): FirmwareError {
  if (error instanceof FirmwareError) {
    return new FirmwareError(error.code, redactFirmwareText(error.message), {
      retryable: error.retryable,
    });
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return new FirmwareError('aborted', 'firmware operation aborted', { retryable: true });
  }
  const detail = error instanceof Error ? error.message : typeof error === 'string' ? error : 'unknown error';
  return new FirmwareError('storage_error', redactFirmwareText(`firmware storage failed: ${detail}`), {
    retryable: true,
  });
}
