import {
  EvenOta,
  R1DfuProto,
  sha256Hex,
  type Bundle,
} from '@hyperlapse122/odd-realities-protocol';

import {
  assertValidR1InitPacket,
  parseR1InitPacket,
  type R1InitPacket,
} from './r1-init-packet';

export class FirmwareVerifyError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FirmwareVerifyError';
    this.code = code;
  }
}

export interface G2FirmwarePins {
  readonly version: string;
  readonly bundleSha256: string;
  readonly mainSha256: string;
  readonly mainSize: number;
  readonly requireSixComponents: boolean;
}

export interface R1FirmwarePins {
  readonly version: string;
  readonly datSha256: string;
  readonly datSize: number;
  readonly binSha256: string;
  readonly binSize: number;
  readonly applicationVersion: number;
  readonly hardwareVersion: number;
  readonly requireSigned: boolean;
}

export interface FirmwarePins {
  readonly g2: G2FirmwarePins;
  readonly r1: R1FirmwarePins;
}

export const DEFAULT_FIRMWARE_PINS: FirmwarePins = {
  g2: {
    version: EvenOta.VERSION,
    bundleSha256: EvenOta.BUNDLE_SHA256,
    mainSha256: EvenOta.MAIN_SHA256,
    mainSize: EvenOta.MAIN_SIZE,
    requireSixComponents: true,
  },
  r1: {
    version: R1DfuProto.VERSION,
    datSha256: R1DfuProto.DAT_SHA256,
    datSize: R1DfuProto.DAT_SIZE,
    binSha256: R1DfuProto.APPLICATION_SHA256,
    binSize: R1DfuProto.APPLICATION_SIZE,
    applicationVersion: 3,
    hardwareVersion: 52,
    requireSigned: true,
  },
};

/** Use with a cache service configured with FIRMWARE_R1_PREVIOUS_SPEC. */
export const PREVIOUS_R1_FIRMWARE_PINS: R1FirmwarePins = Object.freeze({
  version: R1DfuProto.PREVIOUS.VERSION,
  datSha256: R1DfuProto.PREVIOUS.DAT_SHA256,
  datSize: R1DfuProto.PREVIOUS.DAT_SIZE,
  binSha256: R1DfuProto.PREVIOUS.APPLICATION_SHA256,
  binSize: R1DfuProto.PREVIOUS.APPLICATION_SIZE,
  applicationVersion: 3,
  hardwareVersion: 52,
  requireSigned: true,
});

export interface VerifiedR1Package {
  readonly version: string;
  readonly dat: Uint8Array;
  readonly bin: Uint8Array;
  readonly initPacket: R1InitPacket;
  readonly datSha256: string;
  readonly binSha256: string;
}

export interface FirmwareVerifierPort {
  readonly g2Version: string;
  readonly r1Version: string;
  verifyG2Bundle(bytes: Uint8Array): Bundle;
  verifyR1Package(dat: Uint8Array, bin: Uint8Array): VerifiedR1Package;
}

export class PinnedFirmwareVerifier implements FirmwareVerifierPort {
  readonly pins: FirmwarePins;

  constructor(pins: FirmwarePins = DEFAULT_FIRMWARE_PINS) {
    this.pins = pins;
  }

  get g2Version(): string {
    return this.pins.g2.version;
  }

  get r1Version(): string {
    return this.pins.r1.version;
  }

  verifyG2Bundle(bytes: Uint8Array): Bundle {
    let bundle: Bundle;
    try {
      bundle = EvenOta.parse(bytes);
    } catch (error) {
      throw new FirmwareVerifyError(
        'invalid_g2_bundle',
        error instanceof Error ? error.message : String(error),
      );
    }
    const pins = this.pins.g2;
    if (bundle.version !== pins.version) {
      throw new FirmwareVerifyError(
        'g2_pin_mismatch',
        `G2 bundle version ${bundle.version} != pinned ${pins.version}`,
      );
    }
    if (bundle.sha256 !== pins.bundleSha256) {
      throw new FirmwareVerifyError(
        'g2_pin_mismatch',
        `G2 bundle SHA-256 ${bundle.sha256} != pinned ${pins.bundleSha256}`,
      );
    }
    if (pins.requireSixComponents && bundle.components.length !== 6) {
      throw new FirmwareVerifyError(
        'g2_pin_mismatch',
        `Pinned G2 bundle requires 6 components, found ${bundle.components.length}`,
      );
    }
    const main = bundle.components.find((component) => component.typeId === 0);
    if (main === undefined) {
      throw new FirmwareVerifyError('invalid_g2_bundle', 'Missing Apollo main component');
    }
    if (main.payload.length !== pins.mainSize) {
      throw new FirmwareVerifyError(
        'g2_pin_mismatch',
        `G2 main component size ${main.payload.length} != pinned ${pins.mainSize}`,
      );
    }
    if (sha256Hex(main.payload) !== pins.mainSha256) {
      throw new FirmwareVerifyError('g2_pin_mismatch', 'G2 main component SHA-256 not pinned');
    }
    return bundle;
  }

  verifyR1Package(dat: Uint8Array, bin: Uint8Array): VerifiedR1Package {
    const pins = this.pins.r1;
    if (dat.length !== pins.datSize) {
      throw new FirmwareVerifyError(
        'r1_pin_mismatch',
        `application.dat size ${dat.length} != pinned ${pins.datSize}`,
      );
    }
    if (bin.length !== pins.binSize) {
      throw new FirmwareVerifyError(
        'r1_pin_mismatch',
        `application.bin size ${bin.length} != pinned ${pins.binSize}`,
      );
    }
    const datSha256 = sha256Hex(dat);
    if (datSha256 !== pins.datSha256) {
      throw new FirmwareVerifyError(
        'r1_pin_mismatch',
        `application.dat SHA-256 ${datSha256} != pinned ${pins.datSha256}`,
      );
    }
    const binSha256 = sha256Hex(bin);
    if (binSha256 !== pins.binSha256) {
      throw new FirmwareVerifyError(
        'r1_pin_mismatch',
        `application.bin SHA-256 ${binSha256} != pinned ${pins.binSha256}`,
      );
    }
    let initPacket: R1InitPacket;
    try {
      initPacket = parseR1InitPacket(dat);
      assertValidR1InitPacket(initPacket, {
        firmware: bin,
        requireSigned: pins.requireSigned,
        applicationVersion: pins.applicationVersion,
        hardwareVersion: pins.hardwareVersion,
      });
    } catch (error) {
      throw new FirmwareVerifyError(
        'invalid_r1_init',
        error instanceof Error ? error.message : String(error),
      );
    }
    return {
      version: pins.version,
      dat: dat.slice(),
      bin: bin.slice(),
      initPacket,
      datSha256,
      binSha256,
    };
  }
}
