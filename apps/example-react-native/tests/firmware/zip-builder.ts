import { deflateRawSync } from 'node:zlib';

import { computeCrc32 } from '@hyperlapse122/odd-realities-protocol';

export interface ZipEntryInput {
  readonly name: string;
  readonly data: Uint8Array;
  readonly method?: number;
  readonly flags?: number;
  readonly externalAttrs?: number;
  readonly crc32?: number;
  readonly compressedData?: Uint8Array;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const output = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function u16(value: number): Uint8Array {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value & 0xffff, true);
  return bytes;
}

function u32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

function encodeName(name: string): Uint8Array {
  return new TextEncoder().encode(name);
}

export function buildZip(
  entries: readonly ZipEntryInput[],
  options: { readonly comment?: Uint8Array } = {},
): Uint8Array {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let localOffset = 0;

  for (const entry of entries) {
    const nameBytes = encodeName(entry.name);
    const method = entry.method ?? 8;
    const compressed = entry.compressedData
      ?? (method === 8 ? new Uint8Array(deflateRawSync(entry.data)) : entry.data);
    const crc = entry.crc32 ?? computeCrc32(entry.data);
    const flags = entry.flags ?? 0;
    const defaultMode = entry.name.endsWith('/') ? 0o040755 : 0o100644;
    const externalAttrs = entry.externalAttrs ?? (defaultMode << 16);

    const localHeader = concat([
      u32(0x04034b50),
      u16(20),
      u16(flags),
      u16(method),
      u16(0),
      u16(0),
      u32(crc),
      u32(compressed.length),
      u32(entry.data.length),
      u16(nameBytes.length),
      u16(0),
    ]);
    localParts.push(localHeader, nameBytes, compressed);

    const centralHeader = concat([
      u32(0x02014b50),
      u16(0x031e),
      u16(20),
      u16(flags),
      u16(method),
      u16(0),
      u16(0),
      u32(crc),
      u32(compressed.length),
      u32(entry.data.length),
      u16(nameBytes.length),
      u16(0),
      u16(0),
      u16(0),
      u16(0),
      u32(externalAttrs),
      u32(localOffset),
    ]);
    centralParts.push(centralHeader, nameBytes);
    localOffset += localHeader.length + nameBytes.length + compressed.length;
  }

  const comment = options.comment ?? new Uint8Array(0);
  const central = concat(centralParts);
  const eocd = concat([
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(central.length),
    u32(localOffset),
    u16(comment.length),
    comment,
  ]);
  return concat([...localParts, central, eocd]);
}
