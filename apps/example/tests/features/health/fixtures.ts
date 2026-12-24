import {
  EvenOta,
  R1DfuProto,
  computeCrc32,
  sha256,
  sha256Hex,
  type Bundle,
} from '@hyperlapse122/odd-realities-protocol';

import type { FirmwareCachePort, FirmwareCacheRead } from '../../../src/features/health/firmware/cache';
import { PinnedFirmwareVerifier, type FirmwarePins } from '../../../src/features/health/firmware/verify';
import { FirmwareProvisioner } from '../../../src/features/health/firmware/cache';

export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function writeU32Le(data: Uint8Array, offset: number, value: number): void {
  data[offset] = value & 0xff;
  data[offset + 1] = (value >>> 8) & 0xff;
  data[offset + 2] = (value >>> 16) & 0xff;
  data[offset + 3] = (value >>> 24) & 0xff;
}

function writeU32Be(data: Uint8Array, offset: number, value: number): void {
  data[offset] = (value >>> 24) & 0xff;
  data[offset + 1] = (value >>> 16) & 0xff;
  data[offset + 2] = (value >>> 8) & 0xff;
  data[offset + 3] = value & 0xff;
}

function asciiPadded(text: string, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let index = 0; index < Math.min(text.length, length); index += 1) {
    out[index] = text.charCodeAt(index) & 0x7f;
  }
  return out;
}

function buildMainPayload(): Uint8Array {
  const payload = new Uint8Array(0x28);
  writeU32Le(payload, 0, (0x04 << 24) | payload.length);
  writeU32Le(payload, 0x10, 0xcb);
  writeU32Le(payload, 0x14, 0x00438000);
  writeU32Le(payload, 0x20, 0x20000000);
  writeU32Le(payload, 0x24, 0x00438001);
  const crc = computeCrc32(payload, 8, payload.length - 8);
  writeU32Le(payload, 4, crc);
  return payload;
}

function buildBootloaderPayload(): Uint8Array {
  const payload = new Uint8Array(8);
  writeU32Le(payload, 0, 0x20000000);
  writeU32Le(payload, 4, 0x00410001);
  return payload;
}

function buildCasePayload(): Uint8Array {
  const payload = new Uint8Array(0x28);
  payload.set(asciiPadded('EVEN', 4), 0);
  writeU32Be(payload, 8, 8);
  const raw = new Uint8Array(8);
  writeU32Le(raw, 0, 0x20000000);
  writeU32Le(raw, 4, 1);
  const sum = (((raw[0]! << 24) | (raw[1]! << 16) | (raw[2]! << 8) | raw[3]!) >>> 0)
    + (((raw[4]! << 24) | (raw[5]! << 16) | (raw[6]! << 8) | raw[7]!) >>> 0);
  writeU32Be(payload, 12, sum >>> 0);
  payload.set(raw, 0x20);
  return payload;
}

function buildComponentHeader(typeId: number, path: string, payload: Uint8Array): Uint8Array {
  const header = new Uint8Array(128);
  writeU32Le(header, 8, payload.length);
  writeU32Le(header, 12, EvenOta.crc32c(payload));
  header.set(asciiPadded('EVEN', 4), 20);
  header.fill(0xff, 24, 32);
  writeU32Le(header, 0x24, typeId);
  writeU32Le(header, 0x28, 3);
  writeU32Le(header, 0x2c, 0xffffffff);
  header.set(asciiPadded(path, 80), 48);
  return header;
}

interface ComponentSpec {
  readonly typeId: number;
  readonly name: string;
  readonly payload: Uint8Array;
}

export interface TinyG2Fixture {
  readonly bytes: Uint8Array;
  readonly bundle: Bundle;
  readonly mainPayload: Uint8Array;
}

export function buildTinyG2Bundle(options: {
  readonly codecPayload?: Uint8Array;
  readonly mainPayload?: Uint8Array;
  readonly version?: string;
} = {}): TinyG2Fixture {
  const version = options.version ?? '0.0.0.1';
  const codecPayload = options.codecPayload ?? Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]);
  const specs: ComponentSpec[] = [
    { typeId: 4, name: 'firmware/codec.bin', payload: codecPayload },
    { typeId: 5, name: 'firmware/ble_em9305.bin', payload: Uint8Array.from([9, 10, 11, 12]) },
    { typeId: 3, name: 'firmware/touch.bin', payload: Uint8Array.from([13, 14, 15]) },
    { typeId: 6, name: 'firmware/box.bin', payload: buildCasePayload() },
    { typeId: 1, name: 'ota/s200_bootloader.bin', payload: buildBootloaderPayload() },
    { typeId: 0, name: 'ota/s200_firmware_ota.bin', payload: options.mainPayload ?? buildMainPayload() },
  ];
  const count = specs.length;
  const tocEnd = 0x40 + count * 16;
  const trailerEnd = tocEnd + 16;
  const header = new Uint8Array(0x40);
  header.set(EvenOta.MAGIC, 0);
  writeU32Le(header, 8, count);
  header.set(asciiPadded('2026-12-01', 16), 0x10);
  header.set(asciiPadded('16:27:49', 16), 0x20);
  header.set(asciiPadded(`s200_v${version}`, 16), 0x30);
  const trailer = EvenOta.TOC_TRAILER.slice();
  const tocEntries: Uint8Array[] = [];
  const componentChunks: Uint8Array[] = [];
  let offset = trailerEnd;
  specs.forEach((spec, index) => {
    const componentHeader = buildComponentHeader(spec.typeId, spec.name, spec.payload);
    const storedSize = componentHeader.length + spec.payload.length;
    const toc = new Uint8Array(16);
    writeU32Le(toc, 0, index + 1);
    writeU32Le(toc, 4, offset);
    writeU32Le(toc, 8, storedSize);
    writeU32Le(toc, 12, EvenOta.crc32c(spec.payload));
    tocEntries.push(toc);
    componentChunks.push(componentHeader, spec.payload);
    offset += storedSize;
  });
  const bytes = concatBytes(header, ...tocEntries, trailer, ...componentChunks);
  return {
    bytes,
    bundle: EvenOta.parse(bytes),
    mainPayload: specs[5]!.payload,
  };
}

function encodeVarint(value: number): Uint8Array {
  const out: number[] = [];
  let remaining = value;
  do {
    let byte = remaining & 0x7f;
    remaining = Math.floor(remaining / 128);
    if (remaining > 0) byte |= 0x80;
    out.push(byte);
  } while (remaining > 0);
  return Uint8Array.from(out);
}

function uintField(fieldNo: number, value: number): Uint8Array {
  return concatBytes(encodeVarint(fieldNo * 8), encodeVarint(value));
}

function bytesField(fieldNo: number, bytes: Uint8Array): Uint8Array {
  return concatBytes(encodeVarint(fieldNo * 8 + 2), encodeVarint(bytes.length), bytes);
}

export function buildTinyR1InitPacket(options: {
  readonly firmwareSize: number;
  readonly signed?: boolean;
  readonly signatureLength?: number;
  readonly applicationVersion?: number;
  readonly hardwareVersion?: number;
  readonly fwHash?: Uint8Array;
}): Uint8Array {
  const signed = options.signed ?? true;
  const signatureLength = options.signatureLength ?? 64;
  const fwHash = options.fwHash ?? Uint8Array.from({ length: 32 }, (_, index) => (index * 3 + 1) & 0xff);
  const signature = signed
    ? Uint8Array.from({ length: signatureLength }, (_, index) => (index * 5 + 2) & 0xff)
    : new Uint8Array(0);
  const init = concatBytes(
    uintField(1, options.applicationVersion ?? 3),
    uintField(2, options.hardwareVersion ?? 52),
    bytesField(3, encodeVarint(256)),
    uintField(4, 0),
    uintField(5, 0),
    uintField(6, 0),
    uintField(7, options.firmwareSize),
    bytesField(8, concatBytes(uintField(1, 3), bytesField(2, fwHash))),
    uintField(9, 0),
    bytesField(10, concatBytes(uintField(1, 1), bytesField(2, new Uint8Array(0)))),
  );
  const command = concatBytes(uintField(1, 1), bytesField(2, init));
  const wrapperParts = [bytesField(1, command), uintField(2, 0)];
  if (signed) wrapperParts.push(bytesField(3, signature));
  return bytesField(2, concatBytes(...wrapperParts));
}

export interface TinyR1Fixture {
  readonly dat: Uint8Array;
  readonly bin: Uint8Array;
  readonly initPacket: Uint8Array;
}

export function buildTinyR1Package(options: {
  readonly bin?: Uint8Array;
  readonly dat?: Uint8Array;
  readonly appVersion?: number;
  readonly hwVersion?: number;
} = {}): TinyR1Fixture {
  const bin = options.bin ?? Uint8Array.from({ length: 100 }, (_, index) => (index * 7 + 3) & 0xff);
  const dat = options.dat ?? buildTinyR1InitPacket({
    firmwareSize: bin.length,
    fwHash: sha256(bin).reverse(),
    applicationVersion: options.appVersion ?? 3,
    hardwareVersion: options.hwVersion ?? 52,
  });
  return { dat, bin, initPacket: dat };
}

export interface TestFirmwareFixture {
  readonly g2: TinyG2Fixture;
  readonly r1: TinyR1Fixture;
  readonly pins: FirmwarePins;
}

export function buildTestFirmwareFixture(options: {
  readonly codecPayload?: Uint8Array;
  readonly r1Bin?: Uint8Array;
} = {}): TestFirmwareFixture {
  const g2 = buildTinyG2Bundle({
    ...(options.codecPayload !== undefined ? { codecPayload: options.codecPayload } : {}),
  });
  const r1 = buildTinyR1Package({
    ...(options.r1Bin !== undefined ? { bin: options.r1Bin } : {}),
  });
  const main = g2.bundle.components.find((component) => component.typeId === 0);
  if (main === undefined) throw new Error('fixture missing main component');
  return {
    g2,
    r1,
    pins: {
      g2: {
        version: g2.bundle.version,
        bundleSha256: g2.bundle.sha256,
        mainSha256: sha256Hex(main.payload),
        mainSize: main.payload.length,
        requireSixComponents: true,
      },
      r1: {
        version: R1DfuProto.VERSION,
        datSha256: sha256Hex(r1.dat),
        datSize: r1.dat.length,
        binSha256: sha256Hex(r1.bin),
        binSize: r1.bin.length,
        applicationVersion: 3,
        hardwareVersion: 52,
        requireSigned: true,
      },
    },
  };
}

export class FakeFirmwareCache implements FirmwareCachePort {
  g2Reads: string[] = [];
  r1Reads: string[] = [];
  g2Bytes: Uint8Array | null = null;
  r1Dat: Uint8Array | null = null;
  r1Bin: Uint8Array | null = null;

  constructor(fixture: TestFirmwareFixture) {
    this.g2Bytes = fixture.g2.bytes;
    this.r1Dat = fixture.r1.dat;
    this.r1Bin = fixture.r1.bin;
  }

  async readG2Bundle(version: string): Promise<FirmwareCacheRead<Uint8Array>> {
    this.g2Reads.push(version);
    if (this.g2Bytes === null) return { status: 'miss' };
    return { status: 'hit', value: this.g2Bytes };
  }

  async readR1Package(version: string): Promise<FirmwareCacheRead<{ readonly dat: Uint8Array; readonly bin: Uint8Array }>> {
    this.r1Reads.push(version);
    if (this.r1Dat === null || this.r1Bin === null) return { status: 'miss' };
    return { status: 'hit', value: { dat: this.r1Dat, bin: this.r1Bin } };
  }
}

export function createTestProvisioner(
  fixture: TestFirmwareFixture,
  cache = new FakeFirmwareCache(fixture),
): { provisioner: FirmwareProvisioner; cache: FakeFirmwareCache; verifier: PinnedFirmwareVerifier } {
  const verifier = new PinnedFirmwareVerifier(fixture.pins);
  return {
    provisioner: new FirmwareProvisioner({ cache, verifier }),
    cache,
    verifier,
  };
}
