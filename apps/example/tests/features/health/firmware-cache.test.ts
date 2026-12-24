import { describe, expect, it } from 'vitest';
import {
  EvenOta,
  R1DfuProto,
  sha256Hex,
} from '@hyperlapse122/odd-realities-protocol';

import {
  FirmwareProvisioner,
  FirmwareProvisionError,
  createVerifiedFirmwareCache,
  type FirmwareCachePort,
} from '../../../src/features/health/firmware/cache';
import {
  FIRMWARE_G2_SPEC,
  FIRMWARE_R1_SPEC,
  type FirmwareDevice,
  type FirmwareSha256,
} from '../../../src/firmware/specs';
import type { FirmwareCacheOutcome } from '../../../src/firmware/types';
import {
  R1InitPacketError,
  parseR1InitPacket,
  validateR1InitPacket,
} from '../../../src/features/health/firmware/r1-init-packet';
import {
  FirmwareVerifyError,
  PinnedFirmwareVerifier,
} from '../../../src/features/health/firmware/verify';
import {
  FakeFirmwareCache,
  buildTestFirmwareFixture,
  buildTinyR1InitPacket,
} from './fixtures';

describe('pinned firmware verifier', () => {
  it('accepts fabricated tiny valid EVENOTA and R1 packages against explicit pins', () => {
    const fixture = buildTestFirmwareFixture();
    const verifier = new PinnedFirmwareVerifier(fixture.pins);
    const bundle = verifier.verifyG2Bundle(fixture.g2.bytes);
    expect(bundle.version).toBe(fixture.g2.bundle.version);
    expect(bundle.components).toHaveLength(6);
    expect(bundle.components[5]?.payload).toEqual(fixture.g2.mainPayload);

    const r1 = verifier.verifyR1Package(fixture.r1.dat, fixture.r1.bin);
    expect(r1.version).toBe(R1DfuProto.VERSION);
    expect(r1.bin).toEqual(fixture.r1.bin);
    expect(r1.initPacket.firmwareSize).toBe(fixture.r1.bin.length);
    expect(r1.initPacket.signed).toBe(true);
    expect(r1.initPacket.signature).toHaveLength(64);
    expect(r1.initPacket.softdeviceFirmwareIds).toEqual([256]);
    expect(r1.initPacket.applicationVersion).toBe(3);
    expect(r1.initPacket.hardwareVersion).toBe(52);
  });

  it('rejects corrupt bundles, tampered payloads, wrong pins, and malformed R1 images', () => {
    const fixture = buildTestFirmwareFixture();
    const verifier = new PinnedFirmwareVerifier(fixture.pins);
    const corrupted = fixture.g2.bytes.slice();
    corrupted[corrupted.length - 1] = corrupted[corrupted.length - 1]! ^ 0xff;
    expect(() => verifier.verifyG2Bundle(corrupted)).toThrow(FirmwareVerifyError);

    const wrongPins = {
      ...fixture.pins,
      g2: { ...fixture.pins.g2, bundleSha256: '0'.repeat(64) },
    };
    expect(() => new PinnedFirmwareVerifier(wrongPins).verifyG2Bundle(fixture.g2.bytes))
      .toThrow(/not pinned|SHA-256/);

    const truncated = fixture.g2.bytes.slice(0, 0x80);
    expect(() => verifier.verifyG2Bundle(truncated)).toThrow(FirmwareVerifyError);

    const wrongDat = fixture.r1.dat.slice();
    wrongDat[wrongDat.length - 1] = wrongDat[wrongDat.length - 1]! ^ 0xff;
    expect(() => verifier.verifyR1Package(wrongDat, fixture.r1.bin)).toThrow(/SHA-256/);

    // A validly-pinned init packet whose declared firmware size disagrees with the bin is rejected.
    const badSizeDat = buildTinyR1InitPacket({ firmwareSize: fixture.r1.bin.length + 1 });
    const fixtureWithBadSize = buildTestFirmwareFixture();
    const badSizePins = {
      ...fixture.pins,
      r1: {
        ...fixture.pins.r1,
        datSha256: sha256Hex(badSizeDat),
        datSize: badSizeDat.length,
      },
    };
    expect(() => new PinnedFirmwareVerifier(badSizePins).verifyR1Package(badSizeDat, fixtureWithBadSize.r1.bin))
      .toThrow(/firmware size mismatch/);

    const shortSignatureDat = buildTinyR1InitPacket({
      firmwareSize: fixture.r1.bin.length,
      signed: true,
      signatureLength: 8,
    });
    const shortPins = {
      ...fixture.pins,
      r1: {
        ...fixture.pins.r1,
        datSha256: sha256Hex(shortSignatureDat),
        datSize: shortSignatureDat.length,
      },
    };
    expect(() => new PinnedFirmwareVerifier(shortPins).verifyR1Package(shortSignatureDat, fixture.r1.bin))
      .toThrow(/signature length/);
  });

  it('rejects mismatched Nordic hashes even when both external pins match', () => {
    const { pins, r1 } = buildTestFirmwareFixture();
    const changed = r1.bin.slice();
    changed[0] = changed[0]! ^ 1;
    const verifier = new PinnedFirmwareVerifier({
      ...pins,
      r1: { ...pins.r1, binSha256: sha256Hex(changed) },
    });
    expect(() => verifier.verifyR1Package(r1.dat, changed)).toThrow(/firmware hash mismatch/);
    const packet = parseR1InitPacket(r1.dat);
    for (const invalid of [{ hashType: 2 }, { fwHash: packet.fwHash.slice(1) }]) {
      expect(validateR1InitPacket({ ...packet, ...invalid }, { firmware: r1.bin }))
        .toContain('expected Nordic SHA-256 firmware hash');
    }
  });

  it('parses R1 init packets and rejects malformed protobuf/wrapper inputs', () => {
    const dat = buildTinyR1InitPacket({ firmwareSize: 123 });
    const packet = parseR1InitPacket(dat);
    expect(packet.packetType).toBe(1);
    expect(packet.signatureType).toBe(0);
    expect(packet.bootValidationTypes).toEqual([1]);
    expect(packet.hashType).toBe(3);
    expect(packet.fwHash).toHaveLength(32);
    expect(validateR1InitPacket(packet, { firmwareLength: 123, requireSigned: true })).toEqual([]);
    expect(validateR1InitPacket(packet, { firmwareLength: 124 }).join(';')).toContain('firmware size mismatch');
    expect(() => parseR1InitPacket(new Uint8Array(0))).toThrow(R1InitPacketError);
    expect(() => parseR1InitPacket(Uint8Array.of(0x0a, 0x05, 0x01))).toThrow(R1InitPacketError);
    expect(() => parseR1InitPacket(Uint8Array.of(0xff, 0xff, 0xff))).toThrow(R1InitPacketError);
    // no field 2 wrapper and no field 1 command
    expect(() => parseR1InitPacket(Uint8Array.of(0x18, 0x01))).toThrow(R1InitPacketError);
  });
});

describe('FirmwareProvisioner', () => {
  it('prepares verified artifacts from the cache and fails a miss without downloading', async () => {
    const fixture = buildTestFirmwareFixture();
    const cache = new FakeFirmwareCache(fixture);
    const verifier = new PinnedFirmwareVerifier(fixture.pins);
    const provisioner = new FirmwareProvisioner({ cache, verifier });
    const bundle = await provisioner.prepareG2Bundle();
    expect(bundle.version).toBe(fixture.g2.bundle.version);
    const r1 = await provisioner.prepareR1Package();
    expect(r1.dat).toEqual(fixture.r1.dat);
    expect(cache.g2Reads).toEqual([fixture.g2.bundle.version]);
    expect(cache.r1Reads).toEqual([R1DfuProto.VERSION]);

    cache.g2Bytes = null;
    await expect(provisioner.prepareG2Bundle()).rejects.toMatchObject({ code: 'cache_miss' });
    cache.r1Dat = null;
    await expect(provisioner.prepareR1Package()).rejects.toMatchObject({ code: 'cache_miss' });
  });

  it('surfaces cache errors as cache_error', async () => {
    const fixture = buildTestFirmwareFixture();
    const brokenCache: FirmwareCachePort = {
      readG2Bundle: async () => ({ status: 'error', message: 'permission denied' }),
      readR1Package: async () => ({ status: 'error', message: 'permission denied' }),
    };
    const provisioner = new FirmwareProvisioner({
      cache: brokenCache,
      verifier: new PinnedFirmwareVerifier(fixture.pins),
    });
    await expect(provisioner.prepareG2Bundle()).rejects.toBeInstanceOf(FirmwareProvisionError);
    await expect(provisioner.prepareG2Bundle()).rejects.toMatchObject({ code: 'cache_error' });
    await expect(provisioner.prepareR1Package()).rejects.toMatchObject({ code: 'cache_error' });
  });
});

type CacheDisk = Map<string, Uint8Array>;

function cachedFiles(
  disk: CacheDisk,
  device: FirmwareDevice,
  version: string,
  files: Record<string, Uint8Array>,
): FirmwareCacheOutcome {
  const directoryUri = `file:///cache/${device}/${version}/`;
  for (const [name, bytes] of Object.entries(files)) disk.set(`${directoryUri}${name}`, bytes);
  return {
    ok: true,
    value: {
      device,
      version,
      status: 'cached',
      directoryUri,
      files: Object.entries(files).map(([name, bytes]) => ({
        name,
        uri: `${directoryUri}${name}`,
        size: bytes.length,
        sha256: sha256Hex(bytes) as FirmwareSha256,
      })),
    },
  };
}

function verifiedCache(disk: CacheDisk, outcomes: Partial<Record<FirmwareDevice, FirmwareCacheOutcome>>) {
  const ensured: FirmwareDevice[] = [];
  const cache = createVerifiedFirmwareCache(
    {
      ensure: async (device) => {
        ensured.push(device);
        return outcomes[device]!;
      },
    },
    async (uri) => {
      const bytes = disk.get(uri);
      if (bytes === undefined) throw new Error(`ENOENT ${uri}`);
      return bytes;
    },
  );
  return { cache, ensured };
}

describe('createVerifiedFirmwareCache', () => {
  it('reads the ensured G2 bundle and R1 dat/bin by artifact name', async () => {
    const fixture = buildTestFirmwareFixture();
    const disk: CacheDisk = new Map();
    const { cache, ensured } = verifiedCache(disk, {
      g2: cachedFiles(disk, 'g2', fixture.pins.g2.version, { 'bundle.bin': fixture.g2.bytes }),
      r1: cachedFiles(disk, 'r1', fixture.pins.r1.version, {
        'application.bin': fixture.r1.bin,
        'application.dat': fixture.r1.dat,
      }),
    });

    const provisioner = new FirmwareProvisioner({ cache, verifier: new PinnedFirmwareVerifier(fixture.pins) });
    expect((await provisioner.prepareG2Bundle()).sha256).toBe(fixture.pins.g2.bundleSha256);
    const r1 = await provisioner.prepareR1Package();
    expect(r1.dat).toEqual(fixture.r1.dat);
    expect(r1.bin).toEqual(fixture.r1.bin);
    expect(ensured).toEqual(['g2', 'r1']);
  });

  it('reports ensure failures, version drift, missing members, and unreadable files as cache errors', async () => {
    const disk: CacheDisk = new Map();
    const failed = verifiedCache(disk, {
      g2: { ok: false, error: { code: 'download_failed', message: 'offline', retryable: true } },
    });
    expect(await failed.cache.readG2Bundle(EvenOta.VERSION)).toEqual({
      status: 'error',
      message: 'download_failed: offline',
    });

    const drifted = verifiedCache(disk, {
      g2: cachedFiles(disk, 'g2', '9.9.9.9', { 'bundle.bin': Uint8Array.of(1) }),
    });
    expect(await drifted.cache.readG2Bundle(EvenOta.VERSION)).toEqual({
      status: 'error',
      message: `g2 cache holds 9.9.9.9, pinned ${EvenOta.VERSION}`,
    });

    const partial = verifiedCache(disk, {
      r1: cachedFiles(disk, 'r1', R1DfuProto.VERSION, { 'application.bin': Uint8Array.of(1) }),
    });
    expect(await partial.cache.readR1Package(R1DfuProto.VERSION)).toEqual({
      status: 'error',
      message: `r1 ${R1DfuProto.VERSION} cache has no application.dat`,
    });

    const unreadable = verifiedCache(disk, {
      g2: cachedFiles(disk, 'g2', EvenOta.VERSION, { 'bundle.bin': Uint8Array.of(1) }),
    });
    disk.clear();
    expect(await unreadable.cache.readG2Bundle(EvenOta.VERSION)).toMatchObject({ status: 'error' });
  });

  it('agrees with the official cache specs on versions and artifact names', () => {
    expect(FIRMWARE_G2_SPEC.version).toBe(EvenOta.VERSION);
    expect(FIRMWARE_G2_SPEC.artifacts.map((artifact) => artifact.name)).toEqual(['bundle.bin']);
    expect(FIRMWARE_R1_SPEC.version).toBe(R1DfuProto.VERSION);
    expect(FIRMWARE_R1_SPEC.artifacts.map((artifact) => artifact.name).sort())
      .toEqual(['application.bin', 'application.dat']);
  });
});

describe.skipIf(process.env.EVEN_FIRMWARE_TEST !== '1')('R1 official archive compatibility', () => {
  it('extracts and validates both pinned releases and rejects mixed components', async () => {
    const { readFileSync } = await import('node:fs');
    const { homedir } = await import('node:os');
    const { join } = await import('node:path');
    const { FIRMWARE_R1_PREVIOUS_SPEC } = await import('../../../src/firmware/specs');
    const { extractZipMembers } = await import('../../../src/firmware/zip');
    const { DEFAULT_FIRMWARE_PINS, PREVIOUS_R1_FIRMWARE_PINS } = await import('../../../src/features/health/firmware/verify');
    const cache = process.env.EVEN_FIRMWARE_CACHE ?? join(homedir(), '.cache/odd-realities/firmware');
    const packages = [FIRMWARE_R1_PREVIOUS_SPEC, FIRMWARE_R1_SPEC].map((spec) => {
      const archive = readFileSync(join(cache, 'r1', spec.version, 'source.zip'));
      expect(archive.length).toBe(spec.sourceSize);
      expect(sha256Hex(archive)).toBe(spec.sourceSha256);
      const members = extractZipMembers(archive, spec.artifacts.map((item) => ({
        name: item.name, member: item.member, expectedSize: item.size, expectedSha256: item.sha256,
      })));
      return { dat: members.get('application.dat')!, bin: members.get('application.bin')! };
    });
    const prior = new PinnedFirmwareVerifier({ ...DEFAULT_FIRMWARE_PINS, r1: PREVIOUS_R1_FIRMWARE_PINS });
    const current = new PinnedFirmwareVerifier();
    expect(prior.verifyR1Package(packages[0]!.dat, packages[0]!.bin).version).toBe(R1DfuProto.PREVIOUS.VERSION);
    expect(current.verifyR1Package(packages[1]!.dat, packages[1]!.bin).version).toBe(R1DfuProto.VERSION);
    expect(() => current.verifyR1Package(packages[0]!.dat, packages[1]!.bin)).toThrow(FirmwareVerifyError);
    expect(() => prior.verifyR1Package(packages[1]!.dat, packages[0]!.bin)).toThrow(FirmwareVerifyError);
  });
});
