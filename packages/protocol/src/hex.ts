const HEX_DIGITS = '0123456789ABCDEF';

export function encodeHex(bytes: Uint8Array, separator = ''): string {
  const parts = new Array<string>(bytes.length);
  for (let index = 0; index < bytes.length; index += 1) {
    const value = bytes[index]!;
    parts[index] = HEX_DIGITS[value >> 4]! + HEX_DIGITS[value & 0x0f]!;
  }
  return parts.join(separator);
}

export function decodeHex(text: string): Uint8Array | null {
  const cleaned = text.replace(/[\s:,_-]/g, '');
  if (cleaned.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(cleaned)) return null;
  const bytes = new Uint8Array(cleaned.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(cleaned.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}
