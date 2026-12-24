export function computeCrc32(data: Uint8Array, offset = 0, length = data.length - offset): number {
  if (offset < 0 || length < 0 || offset + length > data.length) {
    throw new RangeError('CRC-32 input range is outside the data');
  }
  let crc = 0xffffffff;
  for (let index = offset; index < offset + length; index += 1) {
    crc ^= data[index]!;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) !== 0 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function computeEvenCrc32c(data: Uint8Array, offset = 0, length = data.length - offset): number {
  if (offset < 0 || length < 0 || offset + length > data.length) {
    throw new RangeError('Even CRC-32C input range is outside the data');
  }
  let crc = 0;
  for (let index = offset; index < offset + length; index += 1) {
    crc = (crc ^ (data[index]! << 24)) >>> 0;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x80000000) !== 0 ? ((crc << 1) ^ 0x1edc6f41) >>> 0 : (crc << 1) >>> 0;
    }
  }
  return crc >>> 0;
}
