import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { encodeUtf8 } from '../src/byte/utf8.js';
import { EvenOta, OtaException } from '../src/g2/even-ota.js';
import { requireValue } from './helpers.js';

function externalBundlePath(cacheRoot?: string): string {
  const root =
    cacheRoot ??
    (process.env.EVEN_FIRMWARE_CACHE && process.env.EVEN_FIRMWARE_CACHE.length > 0
      ? process.env.EVEN_FIRMWARE_CACHE
      : join(process.env.HOME ?? homedir(), '.cache', 'odd-realities', 'firmware'));
  return join(root, 'g2', EvenOta.VERSION, 'bundle.bin');
}

function loadExternalBundle(cacheRoot?: string): Uint8Array {
  const path = externalBundlePath(cacheRoot);
  if (!existsSync(path)) {
    throw new Error(
      `Required external G2 firmware fixture is missing at ${path}. Set EVEN_FIRMWARE_CACHE or place the official ${EvenOta.VERSION} bundle in the external cache.`,
    );
  }
  return Uint8Array.from(readFileSync(path));
}

function expectOtaFailure(run: () => void): OtaException {
  try {
    run();
  } catch (error) {
    if (error instanceof OtaException) return error;
    throw error;
  }
  throw new Error('Expected an EvenOta OtaException');
}

describe('EvenOtaTest', () => {
  it('crc32cMatchesVendorVectors', () => {
    expect(EvenOta.crc32c(new Uint8Array())).toBe(0);
    expect(EvenOta.crc32c(Uint8Array.of(0))).toBe(0);
    expect(EvenOta.crc32c(encodeUtf8('123456789'))).toBe(0xc052a8c8);
    expect(EvenOta.crc32(encodeUtf8('123456789'))).toBe(0xcbf43926);
  });

  it.runIf(process.env.EVEN_FIRMWARE_TEST === '1')('parsesAndValidatesLatestPinnedG2Bundle', () => {
    const bundle = EvenOta.parse(loadExternalBundle());
    expect(bundle.version).toBe('2.5.1.12');
    expect(bundle.sha256).toBe(EvenOta.BUNDLE_SHA256);
    expect(bundle.components.length).toBe(6);
    expect(bundle.components.map((component) => component.name)).toEqual(
      EvenOta.EXPECTED_COMPONENTS,
    );
    expect(bundle.components.map((component) => component.typeId)).toEqual(
      EvenOta.EXPECTED_COMPONENT_TYPES,
    );
    const main = bundle.components.find((component) => component.typeId === 0);
    if (main === undefined) throw new Error('Expected main component');
    expect(main.payload.length).toBe(EvenOta.MAIN_SIZE);
    expect(EvenOta.sha256Hex(main.payload)).toBe(EvenOta.MAIN_SHA256);
    expect(main.main).not.toBeNull();
    const mainInfo = requireValue(main.main, 'main info');
    expect(mainInfo.flags).toBe(0x04);
    expect(mainInfo.runBase).toBe(0x00438000);
    expect(mainInfo.crc32).toBe(0x6a4747a2);
    const caseImageSize = requireValue(bundle.caseImageSize, 'caseImageSize');
    expect(caseImageSize).toBeGreaterThan(0);
    expect(() => EvenOta.assertPinnedLatest(bundle)).not.toThrow();
    const codec = bundle.components[0]!;
    codec.payload[0] = codec.payload[0]! ^ 1;
    expect(() => EvenOta.assertPinnedLatest(bundle)).toThrow(OtaException);
  });

  it.runIf(process.env.EVEN_FIRMWARE_TEST === '1')('requires an explicit pin for the previous release', () => {
    const path = externalBundlePath().replace(EvenOta.VERSION, '2.5.0.14');
    const previous = EvenOta.parse(Uint8Array.from(readFileSync(path)));
    expect(() => EvenOta.assertPinned(previous, '2.5.0.14')).not.toThrow();
    expect(() => EvenOta.assertPinnedLatest(previous)).toThrow(OtaException);
    previous.bytes[0] = 0;
    expect(() => EvenOta.assertPinned(previous, '2.5.0.14')).toThrow(OtaException);
  });

  it.runIf(process.env.EVEN_FIRMWARE_TEST === '1')('rejectsTamperedBundle', () => {
    const bytes = loadExternalBundle();
    bytes[0x140] = (bytes[0x140]! ^ 0x01) & 0xff;
    const error = expectOtaFailure(() => EvenOta.parse(bytes));
    expect(error.message).toContain('CRC-32C');
  });
});

describe('EvenOtaPortableExtensions', () => {
  it('rejectsMalformedBundleBoundaries', () => {
    expect(expectOtaFailure(() => EvenOta.parse(new Uint8Array(0))).message).toContain(
      'Not an EVENOTA firmware bundle',
    );
    const header = new Uint8Array(0x40);
    header.set(EvenOta.MAGIC);
    expect(expectOtaFailure(() => EvenOta.parse(header)).message).toContain(
      'Expected 5 or 6 G2 components',
    );
    expect(expectOtaFailure(() => EvenOta.parse(EvenOta.MAGIC)).message).toContain(
      'EVENOTA header truncated',
    );
  });

  it('sha256MatchesKnownVectors', () => {
    expect(EvenOta.sha256Hex(new Uint8Array())).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(EvenOta.sha256Hex(encodeUtf8('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('missingExternalFirmwareFixtureFailsExplicitly', () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), 'odd-realities-empty-firmware-'));
    try {
      expect(() => loadExternalBundle(emptyRoot)).toThrow(
        /Required external G2 firmware fixture is missing/,
      );
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  });
});
