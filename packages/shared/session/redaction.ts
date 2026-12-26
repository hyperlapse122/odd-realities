const TOKEN_QUERY = /([?&]token=)[^&\s#]+/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_ASSIGNMENT = /\b(token|pkey|algo[_-]?key|secret|password|authorization)\s*[:=]\s*[^\s,;]+/gi;
const MAX_HEX_CHARS = 240;

export interface SecretScrubber {
  readonly secrets: readonly string[];
}

export function createSecretScrubber(secrets: readonly (string | null | undefined)[]): SecretScrubber {
  const cleaned = secrets
    .filter((secret): secret is string => typeof secret === 'string' && secret.length >= 3)
    .sort((left, right) => right.length - left.length);
  return { secrets: cleaned };
}

function replaceAllLiteral(input: string, needle: string, replacement: string): string {
  if (needle.length === 0) return input;
  return input.split(needle).join(replacement);
}

export function redactText(input: string, scrubber: SecretScrubber): string {
  let output = input;
  for (const secret of scrubber.secrets) {
    output = replaceAllLiteral(output, secret, '[redacted]');
  }
  return output
    .replace(TOKEN_QUERY, '$1[redacted]')
    .replace(BEARER, 'Bearer [redacted]')
    .replace(SECRET_ASSIGNMENT, '$1=[redacted]');
}

export function boundHex(hex: string, redacted: boolean): string | null {
  if (redacted) return '[redacted]';
  if (hex.length <= MAX_HEX_CHARS) return hex;
  return `${hex.slice(0, MAX_HEX_CHARS)}...`;
}

export function bytesToHex(bytes: Uint8Array): string {
  let output = '';
  for (const byte of bytes) {
    output += byte.toString(16).padStart(2, '0');
  }
  return output;
}

export function formatFrameHex(
  bytes: Uint8Array,
  scrubber: SecretScrubber,
  redacted: boolean,
): string | null {
  if (redacted) return '[redacted]';
  return boundHex(redactText(bytesToHex(bytes), scrubber), false);
}
