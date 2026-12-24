import { computeCrc32, computeEvenCrc32c } from '../byte/crc32.js';
import { sha256Hex as computeSha256Hex } from '../byte/sha256.js';

/**
 * EVENOTA G2 firmware bundle parser and validator for firmware 2.5.1.12.
 *
 * Validates the outer magic, TOC, trailer, contiguity, expected component
 * topology, the per-component custom CRC-32C, and the inner Apollo main /
 * bootloader / charging-case wrappers before any BLE transfer.
 *
 * Loader boundary: this module is pure and accepts bytes only. It performs no
 * filesystem, network, or bundled-asset access. Callers own firmware acquisition
 * and caching, such as the external cache at
 * `$EVEN_FIRMWARE_CACHE/g2/2.5.1.12/bundle.bin` or
 * `$HOME/.cache/odd-realities/firmware/g2/2.5.1.12/bundle.bin`, and must fail
 * explicitly when that fixture is missing. Firmware bytes are never committed.
 */

export class OtaException extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OtaException';
  }
}

export interface MainInfo {
  declaredTotalSize: number;
  flags: number;
  crc32: number;
  firmwareDataType: number;
  runBase: number;
  installedImageSize: number;
  installedImageEnd: number;
  initialStackPointer: number;
  resetHandler: number;
  crcCheckEnabled: boolean;
}

export interface Component {
  index: number;
  entryId: number;
  typeId: number;
  name: string;
  offset: number;
  payloadSize: number;
  crc32c: number;
  header: Uint8Array;
  payload: Uint8Array;
  main: MainInfo | null;
  bootloaderRunBase: number | null;
  caseImageSize: number | null;
}

export interface Bundle {
  version: string;
  bytes: Uint8Array;
  sha256: string;
  components: Component[];
  main: MainInfo;
  caseImageSize: number | null;
  caseVersion: string;
}

function hex(value: number, width: number): string {
  return value.toString(16).padStart(width, '0');
}

function u32le(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset]! |
      (bytes[offset + 1]! << 8) |
      (bytes[offset + 2]! << 16) |
      (bytes[offset + 3]! << 24)) >>>
    0
  );
}

function u32be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function asciiString(bytes: Uint8Array, offset: number, length: number): string {
  let text = '';
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(bytes[offset + index]!);
  }
  return text;
}

function cString(bytes: Uint8Array, offset: number, max: number): string {
  let end = offset;
  const limit = Math.min(bytes.length, offset + max);
  while (end < limit && bytes[end] !== 0) end += 1;
  return asciiString(bytes, offset, end - offset);
}

function latin1Prefix(bytes: Uint8Array, max: number): string {
  const length = Math.min(bytes.length, max);
  const chunks: string[] = [];
  for (let offset = 0; offset < length; offset += 4096) {
    const end = Math.min(length, offset + 4096);
    let chunk = '';
    for (let index = offset; index < end; index += 1) {
      chunk += String.fromCharCode(bytes[index]!);
    }
    chunks.push(chunk);
  }
  return chunks.join('');
}

function hasMagic(bytes: Uint8Array, magic: Uint8Array): boolean {
  if (bytes.length < magic.length) return false;
  for (let index = 0; index < magic.length; index += 1) {
    if (bytes[index] !== magic[index]) return false;
  }
  return true;
}

function equalBytes(bytes: Uint8Array, offset: number, expected: Uint8Array): boolean {
  if (offset < 0 || offset + expected.length > bytes.length) return false;
  for (let index = 0; index < expected.length; index += 1) {
    if (bytes[offset + index] !== expected[index]) return false;
  }
  return true;
}

function parseMain(payload: Uint8Array): MainInfo {
  if (payload.length < 0x28) throw new OtaException('Apollo main preamble truncated');
  const sizeAndFlags = u32le(payload, 0);
  const declared = sizeAndFlags & 0x00ffffff;
  const flags = sizeAndFlags >>> 24;
  if (declared !== payload.length) {
    throw new OtaException(`Apollo main declared ${declared} bytes, actual ${payload.length}`);
  }
  if (flags !== 0x04) {
    throw new OtaException(`Apollo main flags ${hex(flags, 2)} != 04`);
  }
  for (const offset of [0x08, 0x0c, 0x18, 0x1c]) {
    if (u32le(payload, offset) !== 0) {
      throw new OtaException(`Apollo main reserved word @${hex(offset, 2)} not zero`);
    }
  }
  const storedCrc = u32le(payload, 4);
  const calculatedCrc = computeCrc32(payload, 8, payload.length - 8);
  if (storedCrc !== calculatedCrc) {
    throw new OtaException(
      `Apollo main inner CRC-32 mismatch stored=${hex(storedCrc, 8)} calc=${hex(calculatedCrc, 8)}`,
    );
  }
  const dataType = u32le(payload, 0x10);
  if (dataType !== 0xcb) {
    throw new OtaException(`Apollo main data type ${hex(dataType, 1)} != CB`);
  }
  const runBase = u32le(payload, 0x14);
  if (runBase !== EvenOta.APOLLO_APPLICATION_BASE) {
    throw new OtaException(`Apollo main runBase ${hex(runBase, 8)} unexpected`);
  }
  const installedSize = payload.length - 0x20;
  const installedEnd = runBase + installedSize;
  if (installedSize <= 0 || installedEnd > EvenOta.APOLLO_UPDATE_FLAG_ADDRESS) {
    throw new OtaException('Apollo main ends beyond update flag');
  }
  const stackPointer = u32le(payload, 0x20);
  const reset = u32le(payload, 0x24);
  const resetAddress = (reset & ~1) >>> 0;
  if (
    (stackPointer & 0xff000000) !== 0x20000000 ||
    (reset & 1) !== 1 ||
    resetAddress < runBase ||
    resetAddress >= installedEnd
  ) {
    throw new OtaException('Apollo main vector implausible');
  }
  return {
    declaredTotalSize: declared,
    flags,
    crc32: storedCrc,
    firmwareDataType: dataType,
    runBase,
    installedImageSize: installedSize,
    installedImageEnd: installedEnd,
    initialStackPointer: stackPointer,
    resetHandler: reset,
    crcCheckEnabled: (sizeAndFlags & (1 << 26)) !== 0,
  };
}

function parseCase(payload: Uint8Array): [number, string] {
  if (payload.length < 0x28 || asciiString(payload, 0, 4) !== 'EVEN') {
    throw new OtaException('Charging-case component missing EVEN wrapper');
  }
  const imageSize = u32be(payload, 8);
  const storedSum = u32be(payload, 12);
  if (imageSize !== payload.length - 0x20) {
    throw new OtaException('Charging-case wrapper size mismatch');
  }
  const raw = payload.subarray(0x20);
  let sum = 0;
  for (let offset = 0; offset + 3 < raw.length; offset += 4) {
    sum = (sum + u32be(raw, offset)) >>> 0;
  }
  if (sum !== storedSum) throw new OtaException('Charging-case checksum mismatch');
  if (raw.length < 8) throw new OtaException('Charging-case image truncated');
  const stackPointer = u32le(raw, 0);
  const reset = u32le(raw, 4);
  if ((stackPointer & 0xff000000) !== 0x20000000 || (reset & 1) !== 1) {
    throw new OtaException('Charging-case vector implausible');
  }
  const text = latin1Prefix(raw, 0x10000);
  const match = /(?:^|[^0-9])((?:1|2)\.\d{1,3}\.\d{1,3})(?:[^0-9]|$)/.exec(text);
  const version = match?.[1] ?? 'Unknown';
  return [imageSize, version];
}

const previous = Object.freeze({
  VERSION: '2.5.0.14',
  BUNDLE_SHA256: 'f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e',
  MAIN_SHA256: '9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9',
  MAIN_SIZE: 3_808_116,
});
const latest = {
  VERSION: '2.5.1.12',
  BUNDLE_SHA256: '1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce',
  MAIN_SHA256: 'f2941280beab41f7b3ca0f17b6943910c42492767f963a1805d136f2fba82767',
  MAIN_SIZE: 3_844_116,
};

export const EvenOta = {
  ...latest,
  PREVIOUS: previous,
  APOLLO_BOOTLOADER_BASE: 0x00410000,
  APOLLO_APPLICATION_BASE: 0x00438000,
  APOLLO_UPDATE_FLAG_ADDRESS: 0x007fe000,

  MAGIC: Uint8Array.of(0x45, 0x56, 0x45, 0x4e, 0x4f, 0x54, 0x41, 0x00),
  TOC_TRAILER: Uint8Array.of(
    0x65, 0x76, 0x65, 0x6e, 0x6f, 0x74, 0x61, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ),
  EXPECTED_COMPONENTS: [
    'firmware/codec.bin',
    'firmware/ble_em9305.bin',
    'firmware/touch.bin',
    'firmware/box.bin',
    'ota/s200_bootloader.bin',
    'ota/s200_firmware_ota.bin',
  ],
  EXPECTED_COMPONENT_TYPES: [4, 5, 3, 6, 1, 0],
  OtaException,

  /** Custom CRC-32C used by Even: MSB-first, poly 0x1EDC6F41, init 0, no final xor. */
  crc32c(
    data: Uint8Array,
    offset = 0,
    length = data.length - offset,
  ): number {
    return computeEvenCrc32c(data, offset, length);
  },

  crc32(data: Uint8Array): number {
    return computeCrc32(data);
  },

  sha256Hex(data: Uint8Array): string {
    return computeSha256Hex(data);
  },

  parse(bytes: Uint8Array): Bundle {
    if (!hasMagic(bytes, EvenOta.MAGIC)) {
      throw new OtaException('Not an EVENOTA firmware bundle');
    }
    if (bytes.length < 0x40) throw new OtaException('EVENOTA header truncated');
    const count = u32le(bytes, 8);
    if (count !== 5 && count !== 6) {
      throw new OtaException(`Expected 5 or 6 G2 components, got ${count}`);
    }
    const expectedNames =
      count === 6
        ? EvenOta.EXPECTED_COMPONENTS
        : EvenOta.EXPECTED_COMPONENTS.filter(
            (name) => name !== 'ota/s200_bootloader.bin',
          );
    const expectedTypes =
      count === 6
        ? EvenOta.EXPECTED_COMPONENT_TYPES
        : EvenOta.EXPECTED_COMPONENT_TYPES.filter((type) => type !== 1);
    const tocEnd = 0x40 + count * 16;
    const firstOffset = tocEnd + 16;
    if (
      firstOffset > bytes.length ||
      !equalBytes(bytes, tocEnd, EvenOta.TOC_TRAILER)
    ) {
      throw new OtaException('EVENOTA TOC trailer missing/corrupt');
    }

    let expectedOffset = firstOffset;
    const components: Component[] = [];
    for (let index = 0; index < count; index += 1) {
      const toc = 0x40 + index * 16;
      const entryId = u32le(bytes, toc);
      const offset = u32le(bytes, toc + 4);
      const storedSize = u32le(bytes, toc + 8);
      const tocCrc = u32le(bytes, toc + 12);
      if (
        offset < tocEnd ||
        offset + storedSize > bytes.length ||
        offset + 128 > bytes.length
      ) {
        throw new OtaException(`Component ${index + 1} outside bundle`);
      }
      if (offset !== expectedOffset) {
        throw new OtaException(`Component ${index + 1} not contiguous`);
      }
      const payloadSize = u32le(bytes, offset + 8);
      const echoedCrc = u32le(bytes, offset + 12);
      const typeId = u32le(bytes, offset + 0x24);
      const name = cString(bytes, offset + 48, 80);
      if (storedSize !== payloadSize + 128) {
        throw new OtaException(
          `Component ${name.length > 0 ? name : `${index}`} inconsistent size`,
        );
      }
      if (name !== expectedNames[index] || typeId !== expectedTypes[index]) {
        throw new OtaException(
          `Unexpected G2 component topology at entry ${index + 1}: ${name} type=${typeId}`,
        );
      }
      const header = bytes.slice(offset, offset + 128);
      const payload = bytes.slice(offset + 128, offset + 128 + payloadSize);
      const calculatedCrc = computeEvenCrc32c(payload);
      if (calculatedCrc !== tocCrc || calculatedCrc !== echoedCrc) {
        throw new OtaException(
          `${name} failed CRC-32C: calc=${hex(calculatedCrc, 8)} toc=${hex(tocCrc, 8)} hdr=${hex(echoedCrc, 8)}`,
        );
      }

      let main: MainInfo | null = null;
      let bootloaderRunBase: number | null = null;
      let caseImageSize: number | null = null;
      let caseVersion = 'Unknown';
      switch (typeId) {
        case 0:
          main = parseMain(payload);
          break;
        case 1: {
          if (payload.length < 8) throw new OtaException('Bootloader truncated');
          const stackPointer = u32le(payload, 0);
          const reset = u32le(payload, 4);
          const end = EvenOta.APOLLO_BOOTLOADER_BASE + payload.length;
          const resetAddress = (reset & ~1) >>> 0;
          if (
            end > EvenOta.APOLLO_APPLICATION_BASE ||
            (stackPointer & 0xff000000) !== 0x20000000 ||
            (reset & 1) !== 1 ||
            resetAddress < EvenOta.APOLLO_BOOTLOADER_BASE ||
            resetAddress >= end
          ) {
            throw new OtaException('Apollo bootloader vector/region implausible');
          }
          bootloaderRunBase = EvenOta.APOLLO_BOOTLOADER_BASE;
          break;
        }
        case 6: {
          const [size, version] = parseCase(payload);
          caseImageSize = size;
          caseVersion = version;
          break;
        }
      }
      components.push({
        index,
        entryId,
        typeId,
        name,
        offset,
        payloadSize,
        crc32c: calculatedCrc,
        header,
        payload,
        main,
        bootloaderRunBase,
        caseImageSize,
      });
      expectedOffset = offset + storedSize;
    }
    if (expectedOffset !== bytes.length) {
      throw new OtaException('EVENOTA table does not close at EOF');
    }
    const mainComponent = components.find((component) => component.typeId === 0);
    if (mainComponent === undefined || mainComponent.main === null) {
      throw new OtaException('Missing Apollo main component');
    }
    const caseComponent = components.find((component) => component.typeId === 6);
    if (caseComponent === undefined) {
      throw new OtaException('Missing charging-case component');
    }
    const caseVersion = parseCase(caseComponent.payload)[1];
    const versionMatch =
      /s200_v(\d+\.\d+\.\d+\.\d+)/.exec(latin1Prefix(bytes, 0x400));
    const version = versionMatch?.[1] ?? 'Unknown';
    return {
      version,
      bytes,
      sha256: computeSha256Hex(bytes),
      components,
      main: mainComponent.main,
      caseImageSize: caseComponent.caseImageSize,
      caseVersion,
    };
  },

  assertPinnedLatest(bundle: Bundle): void {
    EvenOta.assertPinned(bundle, latest.VERSION);
  },

  assertPinned(bundle: Bundle, version: string): void {
    const pin = version === latest.VERSION ? latest : version === previous.VERSION ? previous : undefined;
    if (!pin) throw new OtaException('Unknown G2 firmware version');
    if (bundle.version !== pin.VERSION) {
      throw new OtaException(
        `Bundle version ${bundle.version} != pinned ${pin.VERSION}`,
      );
    }
    if (bundle.sha256 !== pin.BUNDLE_SHA256 || computeSha256Hex(bundle.bytes) !== pin.BUNDLE_SHA256) {
      throw new OtaException('Bundle SHA-256 not pinned');
    }
    if (bundle.components.length !== 6) {
      throw new OtaException('Pinned bundle requires 6 components');
    }
    const original = EvenOta.parse(bundle.bytes);
    for (const expected of original.components) {
      const part = bundle.components[expected.index];
      if (!part || part.index !== expected.index || part.typeId !== expected.typeId ||
          part.entryId !== expected.entryId || part.name !== expected.name || part.offset !== expected.offset ||
          part.crc32c !== expected.crc32c || part.payloadSize !== expected.payloadSize ||
          part.header.length !== expected.header.length || part.payload.length !== expected.payload.length ||
          !equalBytes(part.header, 0, expected.header) || !equalBytes(part.payload, 0, expected.payload)) {
        throw new OtaException('Component differs from pinned bundle');
      }
    }
    const main = bundle.components.find((component) => component.typeId === 0);
    if (main === undefined) throw new OtaException('Missing Apollo main component');
    if (main.payload.length !== pin.MAIN_SIZE) {
      throw new OtaException('Main component size mismatch');
    }
    if (computeSha256Hex(main.payload) !== pin.MAIN_SHA256) {
      throw new OtaException('Main component SHA-256 not pinned');
    }
  },
};
