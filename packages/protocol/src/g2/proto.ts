import { decodeUtf8, encodeUtf8 } from '../byte/utf8.js';

export class ProtoWriter {
  private readonly out: number[] = [];

  rawVarint(value: bigint): ProtoWriter {
    let current = BigInt.asUintN(64, value);
    // A uint64 has nine full groups of seven bits and at most one final bit.
    // Bound the loop even on runtimes that sign-extend the high bit on shift.
    for (let group = 0; group < 9; group++) {
      const low = Number(current & 0x7fn);
      current >>= 7n;
      if (current === 0n) {
        this.out.push(low);
        return this;
      }
      this.out.push(low | 0x80);
    }
    this.out.push(1);
    return this;
  }

  private key(field: number, wireType: number): ProtoWriter {
    return this.rawVarint(BigInt((field << 3) | wireType));
  }

  varint(field: number, value: bigint): ProtoWriter {
    this.key(field, 0);
    return this.rawVarint(value);
  }

  intAlways(field: number, value: number): ProtoWriter {
    return this.varint(field, BigInt(value));
  }

  int(field: number, value: number): ProtoWriter {
    if (value !== 0) return this.varint(field, BigInt(value));
    return this;
  }

  int64(field: number, value: bigint): ProtoWriter {
    if (value !== 0n) return this.varint(field, value);
    return this;
  }

  int64Always(field: number, value: bigint): ProtoWriter {
    return this.varint(field, value);
  }

  bool(field: number, value: boolean): ProtoWriter {
    if (value) return this.varint(field, 1n);
    return this;
  }

  boolAlways(field: number, value: boolean): ProtoWriter {
    return this.varint(field, value ? 1n : 0n);
  }

  string(field: number, value: string): ProtoWriter {
    if (value.length > 0) return this.bytes(field, encodeUtf8(value));
    return this;
  }

  stringAlways(field: number, value: string): ProtoWriter {
    return this.message(field, encodeUtf8(value));
  }

  message(field: number, body: Uint8Array): ProtoWriter {
    this.key(field, 2);
    this.rawVarint(BigInt(body.length));
    for (const byte of body) this.out.push(byte);
    return this;
  }

  bytes(field: number, value: Uint8Array): ProtoWriter {
    if (value.length === 0) return this;
    return this.message(field, value);
  }

  bytesAlways(field: number, value: Uint8Array): ProtoWriter {
    return this.message(field, value);
  }

  private fixed64Raw(field: number, bits: bigint): ProtoWriter {
    this.key(field, 1);
    const value = BigInt.asUintN(64, bits);
    for (let index = 0; index < 8; index += 1) {
      this.out.push(Number((value >> BigInt(8 * index)) & 0xffn));
    }
    return this;
  }

  private fixed32Raw(field: number, bits: number): ProtoWriter {
    this.key(field, 5);
    for (let index = 0; index < 4; index += 1) {
      this.out.push((bits >>> (8 * index)) & 0xff);
    }
    return this;
  }

  double(field: number, value: number): ProtoWriter {
    if (value !== 0) return this.fixed64Raw(field, doubleToRawBits(value));
    return this;
  }

  doubleAlways(field: number, value: number): ProtoWriter {
    return this.fixed64Raw(field, doubleToRawBits(value));
  }

  float(field: number, value: number): ProtoWriter {
    if (Math.fround(value) !== 0) return this.fixed32Raw(field, floatToRawBits(value));
    return this;
  }

  floatAlways(field: number, value: number): ProtoWriter {
    return this.fixed32Raw(field, floatToRawBits(value));
  }

  fixed64(field: number, value: bigint): ProtoWriter {
    return this.fixed64Raw(field, value);
  }

  packedVarints(field: number, values: readonly number[]): ProtoWriter {
    if (values.length === 0) return this;
    const inner = new ProtoWriter();
    for (const value of values) inner.rawVarint(BigInt(value));
    return this.message(field, inner.toByteArray());
  }

  toByteArray(): Uint8Array {
    return Uint8Array.from(this.out);
  }
}

export interface ProtoField {
  number: number;
  wireType: number;
  varint: bigint;
  bytes: Uint8Array | null;
}

interface VarintRead {
  value: bigint;
  next: number;
}

function readVarint(data: Uint8Array, start: number, end: number): VarintRead | null {
  let result = 0n;
  let shift = 0;
  let position = start;
  while (position < end && shift < 64) {
    const byte = data[position];
    if (byte === undefined) return null;
    result = BigInt.asIntN(64, result | (BigInt(byte & 0x7f) << BigInt(shift)));
    position += 1;
    if ((byte & 0x80) === 0) return { value: result, next: position };
    shift += 7;
  }
  return null;
}

function readVarintIn(bytes: Uint8Array, start: number): VarintRead | null {
  return readVarint(bytes, start, bytes.length);
}

function toInt32(value: bigint): number {
  return Number(BigInt.asIntN(32, value));
}

function decodeDouble(bytes: Uint8Array): number | null {
  if (bytes.length !== 8) return null;
  const buffer = new ArrayBuffer(8);
  new Uint8Array(buffer).set(bytes);
  return new DataView(buffer).getFloat64(0, true);
}

function decodeFloat(bytes: Uint8Array): number | null {
  if (bytes.length !== 4) return null;
  const buffer = new ArrayBuffer(4);
  new Uint8Array(buffer).set(bytes);
  return new DataView(buffer).getFloat32(0, true);
}

function decodeFixed64(bytes: Uint8Array): bigint | null {
  if (bytes.length !== 8) return null;
  let bits = 0n;
  for (let index = 0; index < 8; index += 1) {
    const byte = bytes[index];
    if (byte === undefined) return null;
    bits |= BigInt(byte) << BigInt(8 * index);
  }
  return BigInt.asIntN(64, bits);
}

function doubleToRawBits(value: number): bigint {
  const buffer = new ArrayBuffer(8);
  const view = new DataView(buffer);
  view.setFloat64(0, value, false);
  return (BigInt(view.getUint32(0, false)) << 32n) | BigInt(view.getUint32(4, false));
}

function floatToRawBits(value: number): number {
  const buffer = new ArrayBuffer(4);
  const view = new DataView(buffer);
  view.setFloat32(0, value, false);
  return view.getUint32(0, false);
}

export class ProtoReader {
  private readonly fields: ProtoField[] = [];

  constructor(data: Uint8Array, start = 0, end = data.length) {
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end < start ||
      end > data.length
    ) {
      throw new RangeError('ProtoReader range is outside the data');
    }

    let position = start;
    parse: while (position < end) {
      const tagRead = readVarint(data, position, end);
      if (tagRead === null) break;
      const tag = tagRead.value;
      position = tagRead.next;
      const number = toInt32(BigInt.asUintN(64, tag) >> 3n);
      const wireType = Number(tag & 0x7n);
      if (number === 0) break;
      switch (wireType) {
        case 0: {
          const valueRead = readVarint(data, position, end);
          if (valueRead === null) break parse;
          this.fields.push({ number, wireType, varint: valueRead.value, bytes: null });
          position = valueRead.next;
          break;
        }
        case 1: {
          if (position + 8 > end) break parse;
          this.fields.push({
            number,
            wireType,
            varint: 0n,
            bytes: data.slice(position, position + 8),
          });
          position += 8;
          break;
        }
        case 2: {
          const lengthRead = readVarint(data, position, end);
          if (lengthRead === null) break parse;
          const length = toInt32(lengthRead.value);
          if (length < 0 || lengthRead.next + length > end) break parse;
          this.fields.push({
            number,
            wireType,
            varint: 0n,
            bytes: data.slice(lengthRead.next, lengthRead.next + length),
          });
          position = lengthRead.next + length;
          break;
        }
        case 5: {
          if (position + 4 > end) break parse;
          this.fields.push({
            number,
            wireType,
            varint: 0n,
            bytes: data.slice(position, position + 4),
          });
          position += 4;
          break;
        }
        default:
          break parse;
      }
    }
  }

  all(): readonly ProtoField[] {
    return this.fields;
  }

  has(number: number): boolean {
    return this.fields.some((field) => field.number === number);
  }

  last(number: number): ProtoField | null {
    return this.lastWithWire(number, 0);
  }

  private lastWithWire(number: number, wireType: number): ProtoField | null {
    for (let index = this.fields.length - 1; index >= 0; index -= 1) {
      const field = this.fields[index];
      if (field !== undefined && field.number === number && field.wireType === wireType) {
        return field;
      }
    }
    return null;
  }

  varint(number: number): bigint | null {
    const field = this.last(number);
    return field === null ? null : field.varint;
  }

  int(number: number): number | null {
    const value = this.varint(number);
    return value === null ? null : toInt32(value);
  }

  double(number: number): number | null {
    const field = this.lastWithWire(number, 1);
    if (field === null || field.bytes === null) return null;
    return decodeDouble(field.bytes);
  }

  bool(number: number): boolean | null {
    const value = this.varint(number);
    return value === null ? null : value !== 0n;
  }

  float(number: number): number | null {
    const field = this.lastWithWire(number, 5);
    if (field === null || field.bytes === null) return null;
    return decodeFloat(field.bytes);
  }

  fixed64(number: number): bigint | null {
    const field = this.lastWithWire(number, 1);
    if (field === null || field.bytes === null) return null;
    return decodeFixed64(field.bytes);
  }

  repeatedDoubles(number: number): number[] {
    const result: number[] = [];
    for (const field of this.fields) {
      if (field.number !== number || field.wireType !== 1 || field.bytes === null) continue;
      const value = decodeDouble(field.bytes);
      if (value !== null) result.push(value);
    }
    return result;
  }

  bytes(number: number): Uint8Array | null {
    const field = this.lastWithWire(number, 2);
    return field === null ? null : field.bytes;
  }

  string(number: number): string | null {
    const value = this.bytes(number);
    return value === null ? null : decodeUtf8(value);
  }

  message(number: number): ProtoReader | null {
    const value = this.bytes(number);
    return value === null ? null : new ProtoReader(value);
  }

  messages(number: number): ProtoReader[] {
    const result: ProtoReader[] = [];
    for (const field of this.fields) {
      if (field.number !== number || field.wireType !== 2 || field.bytes === null) continue;
      result.push(new ProtoReader(field.bytes));
    }
    return result;
  }

  repeatedInts(number: number): number[] {
    const result: number[] = [];
    for (const field of this.fields) {
      if (field.number !== number) continue;
      if (field.wireType === 0) {
        result.push(toInt32(field.varint));
      } else if (field.wireType === 2 && field.bytes !== null) {
        let position = 0;
        while (position < field.bytes.length) {
          const valueRead = readVarintIn(field.bytes, position);
          if (valueRead === null) break;
          result.push(toInt32(valueRead.value));
          position = valueRead.next;
        }
      }
    }
    return result;
  }

  repeatedVarints(number: number): bigint[] {
    const result: bigint[] = [];
    for (const field of this.fields) {
      if (field.number !== number) continue;
      if (field.wireType === 0) {
        result.push(field.varint);
      } else if (field.wireType === 2 && field.bytes !== null) {
        let position = 0;
        while (position < field.bytes.length) {
          const valueRead = readVarintIn(field.bytes, position);
          if (valueRead === null) break;
          result.push(valueRead.value);
          position = valueRead.next;
        }
      }
    }
    return result;
  }

  repeatedStrings(number: number): string[] {
    const result: string[] = [];
    for (const field of this.fields) {
      if (field.number !== number || field.wireType !== 2 || field.bytes === null) continue;
      result.push(decodeUtf8(field.bytes));
    }
    return result;
  }
}
