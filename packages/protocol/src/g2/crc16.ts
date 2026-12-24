const INITIAL = 0xffff;
const POLYNOMIAL = 0x1021;
const TABLE = Uint16Array.from({ length: 256 }, (_, value) => {
  let crc = value << 8;
  for (let bit = 0; bit < 8; bit += 1) {
    crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ POLYNOMIAL) : crc << 1;
    crc &= 0xffff;
  }
  return crc;
});

function update(crc: number, data: Uint8Array, offset: number, length: number): number {
  let current = crc;
  const end = offset + length;
  for (let index = offset; index < end; index += 1) {
    const byte = data[index];
    if (byte === undefined) {
      throw new RangeError('CRC input range is outside the data');
    }
    current = ((current << 8) ^ TABLE[((current >>> 8) ^ byte) & 0xff]!) & 0xffff;
  }
  return current & 0xffff;
}

export function compute(data: Uint8Array, offset?: number, length?: number): number;
export function compute(...parts: Uint8Array[]): number;
export function compute(
  first?: Uint8Array,
  second?: number | Uint8Array,
  third?: number | Uint8Array,
  ...rest: Uint8Array[]
): number {
  if (first === undefined) return INITIAL;
  if (typeof second === 'number' || second === undefined) {
    const offset = second ?? 0;
    const length = typeof third === 'number' ? third : first.length - offset;
    return update(INITIAL, first, offset, length);
  }
  let crc = update(INITIAL, first, 0, first.length);
  crc = update(crc, second, 0, second.length);
  if (third !== undefined) {
    if (typeof third === 'number') {
      throw new TypeError('Multi-part CRC input must contain only byte arrays');
    }
    crc = update(crc, third, 0, third.length);
  }
  for (const part of rest) {
    crc = update(crc, part, 0, part.length);
  }
  return crc;
}

export const Crc16 = { compute };
