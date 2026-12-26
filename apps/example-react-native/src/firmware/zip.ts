import { Inflate } from 'fflate';

import {
  computeCrc32,
  decodeUtf8,
  readU16Le,
  readU32Le,
  sha256Hex,
} from '@hyperlapse122/odd-realities-protocol';

import { FirmwareError } from './errors';
import type { FirmwareSha256 } from './specs';

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_HEADER_SIGNATURE = 0x04034b50;
const MAX_EOCD_COMMENT = 0xffff;
const INFLATE_CHUNK_BYTES = 64 * 1024;

export interface ZipMemberRequest {
  readonly name: string;
  readonly member: string;
  readonly expectedSize: number;
  readonly expectedSha256: FirmwareSha256;
}

export interface ExtractedZipMember {
  readonly member: string;
  readonly bytes: Uint8Array;
}

interface CentralEntry {
  readonly name: string;
  readonly nameBytes: Uint8Array;
  readonly flags: number;
  readonly method: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

function zipFailure(message: string): FirmwareError {
  return new FirmwareError('invalid_zip', `failed to extract firmware archive: ${message}`, {
    retryable: false,
  });
}

function requireRange(
  bytes: Uint8Array,
  offset: number,
  length: number,
  context: string,
): void {
  if (
    !Number.isInteger(offset)
    || !Number.isInteger(length)
    || offset < 0
    || length < 0
    || offset + length > bytes.length
  ) {
    throw zipFailure(`truncated ${context}`);
  }
}

function readU16(bytes: Uint8Array, offset: number, context: string): number {
  requireRange(bytes, offset, 2, context);
  return readU16Le(bytes, offset);
}

function readU32(bytes: Uint8Array, offset: number, context: string): number {
  requireRange(bytes, offset, 4, context);
  return readU32Le(bytes, offset);
}

function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function validateZipMemberName(name: string, flags: number, externalAttrs: number): void {
  if (!name || name.includes('\0') || name.includes('\\')) {
    throw new FirmwareError('unsafe_zip_member', `unsafe ZIP member: ${JSON.stringify(name)}`);
  }
  if (name.startsWith('/') || (name.length >= 2 && name[1] === ':')) {
    throw new FirmwareError('unsafe_zip_member', `unsafe ZIP member: ${JSON.stringify(name)}`);
  }
  const trimmed = name.endsWith('/') ? name.slice(0, -1) : name;
  const parts = trimmed.split('/');
  if (trimmed.length === 0 || parts.some((part) => part === '' || part === '.' || part === '..')) {
    throw new FirmwareError('unsafe_zip_member', `unsafe ZIP member: ${JSON.stringify(name)}`);
  }
  const mode = externalAttrs >>> 16;
  const fileType = mode & 0o170000;
  if (fileType === 0o120000) {
    throw new FirmwareError('unsafe_zip_member', `unsafe ZIP member (symlink): ${JSON.stringify(name)}`);
  }
  if (fileType !== 0 && fileType !== 0o100000 && fileType !== 0o040000) {
    throw new FirmwareError('unsafe_zip_member', `unsafe ZIP member (special file): ${JSON.stringify(name)}`);
  }
  if ((flags & 0x1) !== 0 || (flags & 0x40) !== 0) {
    throw new FirmwareError('encrypted_zip_member', `unsupported encrypted ZIP member: ${JSON.stringify(name)}`);
  }
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  if (bytes.length < 22) throw zipFailure('missing end of central directory');
  const minimum = Math.max(0, bytes.length - 22 - MAX_EOCD_COMMENT);
  for (let offset = bytes.length - 22; offset >= minimum; offset -= 1) {
    if (readU32(bytes, offset, 'end of central directory') !== EOCD_SIGNATURE) continue;
    const commentLength = readU16(bytes, offset + 20, 'end of central directory');
    if (offset + 22 + commentLength <= bytes.length) return offset;
  }
  throw zipFailure('missing end of central directory');
}

function parseCentralEntry(bytes: Uint8Array, offset: number, end: number): {
  readonly entry: CentralEntry;
  readonly nextOffset: number;
} {
  if (offset + 46 > end) throw zipFailure('truncated central directory');
  if (readU32(bytes, offset, 'central directory') !== CENTRAL_SIGNATURE) {
    throw zipFailure('bad central directory signature');
  }
  const flags = readU16(bytes, offset + 8, 'central directory');
  const method = readU16(bytes, offset + 10, 'central directory');
  const crc32 = readU32(bytes, offset + 16, 'central directory');
  const compressedSize = readU32(bytes, offset + 20, 'central directory');
  const uncompressedSize = readU32(bytes, offset + 24, 'central directory');
  const nameLength = readU16(bytes, offset + 28, 'central directory');
  const extraLength = readU16(bytes, offset + 30, 'central directory');
  const commentLength = readU16(bytes, offset + 32, 'central directory');
  const diskStart = readU16(bytes, offset + 34, 'central directory');
  const externalAttrs = readU32(bytes, offset + 38, 'central directory');
  const localHeaderOffset = readU32(bytes, offset + 42, 'central directory');
  const recordEnd = offset + 46 + nameLength + extraLength + commentLength;
  if (recordEnd > end) throw zipFailure('truncated central directory entry');
  if (diskStart !== 0) throw new FirmwareError('unsupported_zip', 'multi-disk ZIP archives are not supported', { retryable: false });
  const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
  const name = decodeUtf8(nameBytes);
  validateZipMemberName(name, flags, externalAttrs);
  return {
    entry: {
      name,
      nameBytes,
      flags,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    },
    nextOffset: recordEnd,
  };
}

function parseCentralDirectory(
  bytes: Uint8Array,
  requiredNames: ReadonlySet<string>,
): Map<string, CentralEntry> {
  const eocdOffset = findEndOfCentralDirectory(bytes);
  const diskNumber = readU16(bytes, eocdOffset + 4, 'end of central directory');
  const centralDisk = readU16(bytes, eocdOffset + 6, 'end of central directory');
  const entriesOnDisk = readU16(bytes, eocdOffset + 8, 'end of central directory');
  const totalEntries = readU16(bytes, eocdOffset + 10, 'end of central directory');
  const centralSize = readU32(bytes, eocdOffset + 12, 'end of central directory');
  const centralOffset = readU32(bytes, eocdOffset + 16, 'end of central directory');
  if (
    diskNumber !== 0
    || centralDisk !== 0
    || entriesOnDisk !== totalEntries
    || totalEntries === 0xffff
    || centralSize === 0xffffffff
    || centralOffset === 0xffffffff
  ) {
    throw new FirmwareError('unsupported_zip', 'multi-disk or ZIP64 archives are not supported', { retryable: false });
  }
  const centralEnd = centralOffset + centralSize;
  if (centralEnd > eocdOffset || centralEnd > bytes.length) {
    throw zipFailure('central directory is out of bounds');
  }

  const found = new Map<string, CentralEntry>();
  let offset = centralOffset;
  let count = 0;
  while (offset < centralEnd) {
    const parsed = parseCentralEntry(bytes, offset, centralEnd);
    offset = parsed.nextOffset;
    count += 1;
    const { entry } = parsed;
    if (entry.name.endsWith('/')) continue;
    if (!requiredNames.has(entry.name)) continue;
    if (found.has(entry.name)) {
      throw new FirmwareError('duplicate_zip_member', `duplicate ZIP member: ${entry.name}`, {
        retryable: false,
      });
    }
    found.set(entry.name, entry);
  }
  if (count !== totalEntries) {
    throw zipFailure('central directory entry count mismatch');
  }

  const missing = [...requiredNames].filter((name) => !found.has(name)).sort();
  if (missing.length > 0) {
    throw new FirmwareError(
      'missing_zip_member',
      `ZIP missing required member(s): ${missing.join(', ')}`,
      { retryable: false },
    );
  }
  return found;
}

function inflateRawMember(
  compressed: Uint8Array,
  maxBytes: number,
  displayName: string,
): Uint8Array {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let failed: FirmwareError | null = null;
  const inflater = new Inflate();
  inflater.ondata = (chunk, _final) => {
    if (failed || chunk.length === 0) return;
    total += chunk.length;
    if (total > maxBytes) {
      failed = new FirmwareError(
        'member_size_mismatch',
        `extracted ${displayName} size mismatch: expected ${maxBytes} bytes, file is larger`,
        { retryable: false },
      );
      return;
    }
    chunks.push(chunk.slice());
  };

  try {
    if (compressed.length === 0) {
      throw new Error('empty deflate stream');
    }
    for (let offset = 0; offset < compressed.length; offset += INFLATE_CHUNK_BYTES) {
      if (failed) break;
      const end = Math.min(compressed.length, offset + INFLATE_CHUNK_BYTES);
      inflater.push(compressed.subarray(offset, end), end === compressed.length);
    }
  } catch (error) {
    if (failed) throw failed;
    const detail = error instanceof Error ? error.message : 'invalid deflate data';
    throw new FirmwareError('extract_failed', `failed to extract firmware archive: ${detail}`, {
      retryable: false,
    });
  }
  if (failed) throw failed;

  const output = new Uint8Array(total);
  let position = 0;
  for (const chunk of chunks) {
    output.set(chunk, position);
    position += chunk.length;
  }
  return output;
}

function extractMember(
  bytes: Uint8Array,
  entry: CentralEntry,
  centralOffset: number,
  request: ZipMemberRequest,
): Uint8Array {
  const { localHeaderOffset } = entry;
  if (localHeaderOffset >= centralOffset) {
    throw zipFailure('local header is outside the entry data area');
  }
  requireRange(bytes, localHeaderOffset, 30, 'local header');
  if (readU32(bytes, localHeaderOffset, 'local header') !== LOCAL_HEADER_SIGNATURE) {
    throw zipFailure('bad local header signature');
  }
  const localFlags = readU16(bytes, localHeaderOffset + 6, 'local header');
  const localMethod = readU16(bytes, localHeaderOffset + 8, 'local header');
  if ((localFlags & 0x1) !== 0 || (localFlags & 0x40) !== 0) {
    throw new FirmwareError(
      'encrypted_zip_member',
      `unsupported encrypted ZIP member: ${JSON.stringify(entry.name)}`,
      { retryable: false },
    );
  }
  if (localMethod !== entry.method) {
    throw zipFailure('local header does not match central directory');
  }
  const nameLength = readU16(bytes, localHeaderOffset + 26, 'local header');
  const extraLength = readU16(bytes, localHeaderOffset + 28, 'local header');
  requireRange(bytes, localHeaderOffset + 30, nameLength + extraLength, 'local header');
  const localName = bytes.subarray(
    localHeaderOffset + 30,
    localHeaderOffset + 30 + nameLength,
  );
  if (!bytesEqual(localName, entry.nameBytes)) {
    throw zipFailure('local header file name does not match central directory');
  }
  const dataStart = localHeaderOffset + 30 + nameLength + extraLength;
  requireRange(bytes, dataStart, entry.compressedSize, 'member data');
  if (dataStart + entry.compressedSize > centralOffset) {
    throw zipFailure('member data overlaps the central directory');
  }
  const compressed = bytes.subarray(dataStart, dataStart + entry.compressedSize);

  let output: Uint8Array;
  if (entry.method === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw zipFailure(`stored member size mismatch for ${request.member}`);
    }
    if (compressed.length > request.expectedSize) {
      throw new FirmwareError(
        'member_size_mismatch',
        `extracted ${request.name} size mismatch: expected ${request.expectedSize} bytes, file is larger`,
        { retryable: false },
      );
    }
    output = compressed.slice();
  } else if (entry.method === 8) {
    output = inflateRawMember(compressed, request.expectedSize, request.name);
  } else {
    throw new FirmwareError(
      'unsupported_zip',
      `unsupported ZIP compression method ${entry.method} for ${request.member}`,
      { retryable: false },
    );
  }

  if (output.length > request.expectedSize) {
    throw new FirmwareError(
      'member_size_mismatch',
      `extracted ${request.name} size mismatch: expected ${request.expectedSize} bytes, file is larger`,
      { retryable: false },
    );
  }
  if (output.length !== request.expectedSize) {
    throw new FirmwareError(
      'member_size_mismatch',
      `extracted ${request.name} size mismatch: expected ${request.expectedSize} bytes, got ${output.length}`,
      { retryable: false },
    );
  }
  const actualCrc = computeCrc32(output);
  if (actualCrc !== entry.crc32) {
    throw new FirmwareError(
      'member_crc_mismatch',
      `failed to extract firmware archive: bad CRC-32 for file ${request.name}`,
      { retryable: false },
    );
  }
  const actualSha256 = sha256Hex(output);
  if (actualSha256 !== request.expectedSha256) {
    throw new FirmwareError(
      'member_hash_mismatch',
      `extracted ${request.name} SHA-256 mismatch: expected ${request.expectedSha256}, got ${actualSha256}`,
      { retryable: false },
    );
  }
  return output;
}

export function extractZipMembers(
  bytes: Uint8Array,
  requests: readonly ZipMemberRequest[],
): ReadonlyMap<string, Uint8Array> {
  const requiredNames = new Set(requests.map((request) => request.member));
  const found = parseCentralDirectory(bytes, requiredNames);
  const eocdOffset = findEndOfCentralDirectory(bytes);
  const centralOffset = readU32(bytes, eocdOffset + 16, 'end of central directory');

  const extracted = new Map<string, Uint8Array>();
  for (const request of requests) {
    const entry = found.get(request.member);
    if (entry === undefined) {
      throw new FirmwareError(
        'missing_zip_member',
        `ZIP missing required member(s): ${request.member}`,
        { retryable: false },
      );
    }
    extracted.set(request.member, extractMember(bytes, entry, centralOffset, request));
  }
  return extracted;
}
