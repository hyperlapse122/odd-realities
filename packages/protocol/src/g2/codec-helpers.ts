import type { ProtoReader } from './proto.js';

const KOTLIN_BLANK = /^[\u0009-\u000d\u001c-\u0020\u1680\u2000-\u2006\u2008-\u200a\u2028\u2029\u205f\u3000]*$/;

export function isKotlinBlank(value: string): boolean {
  return KOTLIN_BLANK.test(value);
}

export type DeepPartial<T> = T extends Uint8Array
  ? T
  : T extends bigint | number | string | boolean | null | undefined
    ? T
    : T extends readonly [infer A, infer B]
      ? readonly [DeepPartial<A>, DeepPartial<B>]
      : T extends ReadonlyArray<infer U>
        ? ReadonlyArray<DeepPartial<U>>
        : T extends object
          ? { [K in keyof T]?: DeepPartial<T[K]> }
          : T;

export function optionalInt(reader: ProtoReader | null, field: number): number | null {
  return reader === null ? null : reader.int(field);
}

export function presentInt(reader: ProtoReader | null, field: number): number | null {
  if (reader === null || !reader.has(field)) return null;
  return reader.int(field);
}

export function presentIntOrZero(reader: ProtoReader | null, field: number): number | null {
  if (reader === null || !reader.has(field)) return null;
  return reader.int(field) ?? 0;
}

export function optionalString(reader: ProtoReader | null, field: number): string | null {
  return reader === null ? null : reader.string(field);
}

export function stringOrEmpty(reader: ProtoReader, field: number): string {
  return reader.string(field) ?? '';
}

export function nonZero(value: number | null | undefined): number | null {
  if (value === null || value === undefined || value === 0) return null;
  return value;
}
