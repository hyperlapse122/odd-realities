import { describe, expect, it } from 'vitest';

import { sha256Hex } from '@hyperlapse122/odd-realities-protocol';

import { FirmwareError } from '../../src/firmware/errors';
import { parseFirmwareSha256 } from '../../src/firmware/specs';
import { extractZipMembers, type ZipMemberRequest } from '../../src/firmware/zip';
import { buildZip } from './zip-builder';

const binData = new TextEncoder().encode('fabricated r1 application bin');
const datData = new TextEncoder().encode('fabricated r1 application dat');

function request(name: string, data: Uint8Array, overrides: Partial<ZipMemberRequest> = {}): ZipMemberRequest {
  return {
    name,
    member: name,
    expectedSize: data.length,
    expectedSha256: parseFirmwareSha256(sha256Hex(data)),
    ...overrides,
  };
}

function requests(): ZipMemberRequest[] {
  return [request('application.bin', binData), request('application.dat', datData)];
}

function expectZipError(run: () => unknown): FirmwareError {
  try {
    run();
  } catch (error) {
    if (error instanceof FirmwareError) return error;
    throw error;
  }
  throw new Error('expected a FirmwareError');
}

function withDeclaredEntryCount(archive: Uint8Array, count: number): Uint8Array {
  const patched = archive.slice();
  const eocdOffset = patched.length - 22;
  const view = new DataView(patched.buffer, patched.byteOffset, patched.byteLength);
  view.setUint16(eocdOffset + 8, count, true);
  view.setUint16(eocdOffset + 10, count, true);
  return patched;
}

describe('safe R1 ZIP extraction', () => {
  it('extracts only required stored and deflated members and ignores directories and unrelated files', () => {
    const archive = buildZip([
      { name: 'application.bin', data: binData, method: 8 },
      { name: 'nested/', data: new Uint8Array(0), method: 0 },
      { name: 'unrelated.txt', data: new TextEncoder().encode('must not be extracted'), method: 8 },
      { name: 'application.dat', data: datData, method: 0 },
    ]);
    const extracted = extractZipMembers(archive, requests());
    expect([...extracted.keys()]).toEqual(['application.bin', 'application.dat']);
    expect(extracted.get('application.bin')).toEqual(binData);
    expect(extracted.get('application.dat')).toEqual(datData);
  });

  it('supports ZIP comments and trailing data after the central directory', () => {
    const archive = buildZip([
      { name: 'application.bin', data: binData },
      { name: 'application.dat', data: datData },
    ], { comment: new TextEncoder().encode('fabricated archive comment') });
    const extracted = extractZipMembers(archive, requests());
    expect(extracted.get('application.bin')).toEqual(binData);
  });

  it('rejects traversal, absolute, backslash, symlink, special, and encrypted members', () => {
    const unsafeEntries = [
      [
        { name: 'application.bin', data: binData },
        { name: 'application.dat', data: datData },
        { name: '../escape.bin', data: new Uint8Array([1]) },
      ],
      [
        { name: 'application.bin', data: binData },
        { name: 'application.dat', data: datData },
        { name: '/escape.bin', data: new Uint8Array([1]) },
      ],
      [
        { name: 'application.bin', data: binData },
        { name: 'application.dat', data: datData },
        { name: '..\\escape.bin', data: new Uint8Array([1]) },
      ],
      [
        { name: 'application.bin', data: binData },
        { name: 'application.dat', data: datData },
        { name: 'nested/../escape.bin', data: new Uint8Array([1]) },
      ],
      [
        { name: 'application.bin', data: binData, externalAttrs: 0o120777 << 16 },
        { name: 'application.dat', data: datData },
      ],
      [
        { name: 'application.bin', data: binData, externalAttrs: 0o010644 << 16 },
        { name: 'application.dat', data: datData },
      ],
      [
        { name: 'application.bin', data: binData, flags: 0x1 },
        { name: 'application.dat', data: datData },
      ],
    ];
    for (const entries of unsafeEntries) {
      const error = expectZipError(() => extractZipMembers(buildZip(entries), requests()));
      expect(['unsafe_zip_member', 'encrypted_zip_member']).toContain(error.code);
    }
  });

  it('rejects duplicate and missing required members', () => {
    const duplicate = buildZip([
      { name: 'application.bin', data: binData },
      { name: 'application.bin', data: binData },
      { name: 'application.dat', data: datData },
    ]);
    expect(expectZipError(() => extractZipMembers(duplicate, requests())).code).toBe(
      'duplicate_zip_member',
    );

    const missing = buildZip([
      { name: 'application.bin', data: binData },
      { name: 'unrelated.txt', data: datData },
    ]);
    const missingError = expectZipError(() => extractZipMembers(missing, requests()));
    expect(missingError.code).toBe('missing_zip_member');
    expect(missingError.message).toContain('application.dat');
  });

  it('validates central entries beyond a forged declared count', () => {
    const traversal = withDeclaredEntryCount(buildZip([
      { name: 'application.bin', data: binData },
      { name: 'application.dat', data: datData },
      { name: '../escape.bin', data: new Uint8Array([1]) },
    ]), 2);
    expect(expectZipError(() => extractZipMembers(traversal, requests())).code).toBe(
      'unsafe_zip_member',
    );

    const duplicate = withDeclaredEntryCount(buildZip([
      { name: 'application.bin', data: binData },
      { name: 'application.dat', data: datData },
      { name: 'application.dat', data: datData },
    ]), 2);
    expect(expectZipError(() => extractZipMembers(duplicate, requests())).code).toBe(
      'duplicate_zip_member',
    );
  });

  it('rejects declared counts greater than the central directory contents', () => {
    const archive = withDeclaredEntryCount(buildZip([
      { name: 'application.bin', data: binData },
      { name: 'application.dat', data: datData },
    ]), 3);
    expect(expectZipError(() => extractZipMembers(archive, requests())).message).toContain(
      'entry count mismatch',
    );
  });

  it('rejects unsupported compression, bad CRC, wrong hash, wrong size, and corrupt deflate data', () => {
    const unsupported = buildZip([
      { name: 'application.bin', data: binData, method: 99 },
      { name: 'application.dat', data: datData },
    ]);
    expect(expectZipError(() => extractZipMembers(unsupported, requests())).code).toBe(
      'unsupported_zip',
    );

    const badCrc = buildZip([
      { name: 'application.bin', data: binData, crc32: 0 },
      { name: 'application.dat', data: datData },
    ]);
    expect(expectZipError(() => extractZipMembers(badCrc, requests())).code).toBe(
      'member_crc_mismatch',
    );

    const wrongHash = buildZip([
      { name: 'application.bin', data: binData },
      { name: 'application.dat', data: datData },
    ]);
    const wrongHashRequests = [
      request('application.bin', binData, { expectedSha256: parseFirmwareSha256(sha256Hex(datData)) }),
      request('application.dat', datData),
    ];
    expect(expectZipError(() => extractZipMembers(wrongHash, wrongHashRequests)).code).toBe(
      'member_hash_mismatch',
    );

    const wrongSizeRequests = [
      request('application.bin', binData, { expectedSize: binData.length + 1 }),
      request('application.dat', datData),
    ];
    expect(expectZipError(() => extractZipMembers(wrongHash, wrongSizeRequests)).code).toBe(
      'member_size_mismatch',
    );
    const tooSmallRequests = [
      request('application.bin', binData, { expectedSize: binData.length - 1 }),
      request('application.dat', datData),
    ];
    expect(expectZipError(() => extractZipMembers(wrongHash, tooSmallRequests)).code).toBe(
      'member_size_mismatch',
    );

    const corrupt = buildZip([
      {
        name: 'application.bin',
        data: binData,
        compressedData: new Uint8Array([1, 2, 3, 4]),
      },
      { name: 'application.dat', data: datData },
    ]);
    expect(['extract_failed', 'member_size_mismatch']).toContain(
      expectZipError(() => extractZipMembers(corrupt, requests())).code,
    );
  });
});
