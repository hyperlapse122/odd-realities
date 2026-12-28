const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function decodeChar(code: number): number {
  if (code >= 65 && code <= 90) return code - 65;
  if (code >= 97 && code <= 122) return code - 97 + 26;
  if (code >= 48 && code <= 57) return code - 48 + 52;
  if (code === 43) return 62;
  if (code === 47) return 63;
  return -1;
}

/** Portable standard base64 encoder with no Node Buffer dependency. */
export function encodeBase64(bytes: Uint8Array): string {
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index] ?? 0;
    const second = bytes[index + 1];
    const third = bytes[index + 2];
    output += ALPHABET[first >> 2] ?? '';
    output += ALPHABET[((first & 0x03) << 4) | ((second ?? 0) >> 4)] ?? '';
    output += second === undefined ? '=' : ALPHABET[((second & 0x0f) << 2) | ((third ?? 0) >> 6)] ?? '';
    output += third === undefined ? '=' : ALPHABET[third & 0x3f] ?? '';
  }
  return output;
}

/** Portable standard base64 decoder with strict alphabet validation. */
export function decodeBase64(value: string): Uint8Array {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  let padding = 0;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 61) {
      padding += 1;
      continue;
    }
    if (padding > 0) throw new Error('Invalid base64 padding');
    const decoded = decodeChar(code);
    if (decoded < 0) throw new Error('Invalid base64 character');
    buffer = (buffer << 6) | decoded;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((buffer >> bits) & 0xff);
    }
  }
  if (bits > 4) throw new Error('Invalid base64 length');
  if (padding > 2) throw new Error('Invalid base64 padding');
  return Uint8Array.from(bytes);
}
