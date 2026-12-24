import { decodeUtf8, decodeHex } from '@hyperlapse122/odd-realities-protocol';

export type StrictHexResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly error: string };

export function parseStrictHex(input: string): StrictHexResult {
  const cleaned = input.replace(/[\t\n\r ]+/g, '');
  if (cleaned.length === 0) {
    return { ok: false, error: 'Enter hexadecimal bytes.' };
  }
  if (cleaned.length % 2 !== 0) {
    return { ok: false, error: 'Enter an even number of hexadecimal digits.' };
  }
  if (!/^[0-9a-fA-F]+$/.test(cleaned)) {
    return { ok: false, error: 'Only hexadecimal digits 0-9 and A-F are allowed.' };
  }
  const bytes = new Uint8Array(cleaned.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(cleaned.slice(index * 2, index * 2 + 2), 16);
  }
  return { ok: true, bytes };
}

export function sanitizeUtf8ForDisplay(bytes: Uint8Array): string {
  const text = decodeUtf8(bytes);
  let out = '';
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (character === '\n') out += '\\n';
    else if (character === '\r') out += '\\r';
    else if (character === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f) out += `\\x${code.toString(16).padStart(2, '0')}`;
    else out += character;
  }
  return out;
}

export function logPayloadAsHex(hex: string | null): string | null {
  if (hex === null) return null;
  return hex;
}

export function logPayloadAsUtf8(hex: string | null): string | null {
  if (hex === null) return null;
  if (hex === '[redacted]') return '[redacted]';
  const complete = hex.endsWith('...') ? hex.slice(0, -3) : hex;
  const even = complete.length - (complete.length % 2);
  const bytes = decodeHex(complete.slice(0, even));
  if (bytes === null) return '[invalid hex]';
  const decoded = sanitizeUtf8ForDisplay(bytes);
  return hex.endsWith('...') ? `${decoded}...` : decoded;
}
