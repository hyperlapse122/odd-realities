function requireByte(data: Uint8Array, offset: number): number {
  const value = data[offset];
  if (value === undefined) {
    throw new RangeError('byte index is outside the data');
  }
  return value;
}

export function readU16Le(data: Uint8Array, offset: number): number {
  return requireByte(data, offset) | (requireByte(data, offset + 1) << 8);
}

export function readU32Le(data: Uint8Array, offset: number): number {
  return (
    (requireByte(data, offset) |
      (requireByte(data, offset + 1) << 8) |
      (requireByte(data, offset + 2) << 16) |
      (requireByte(data, offset + 3) << 24)) >>>
    0
  );
}

export function readU32Be(data: Uint8Array, offset: number): number {
  return (
    ((requireByte(data, offset) << 24) |
      (requireByte(data, offset + 1) << 16) |
      (requireByte(data, offset + 2) << 8) |
      requireByte(data, offset + 3)) >>>
    0
  );
}

export function writeU16Le(data: Uint8Array, offset: number, value: number): void {
  data[offset] = value & 0xff;
  data[offset + 1] = (value >>> 8) & 0xff;
}

export function writeU32Le(data: Uint8Array, offset: number, value: number): void {
  data[offset] = value & 0xff;
  data[offset + 1] = (value >>> 8) & 0xff;
  data[offset + 2] = (value >>> 16) & 0xff;
  data[offset + 3] = (value >>> 24) & 0xff;
}
