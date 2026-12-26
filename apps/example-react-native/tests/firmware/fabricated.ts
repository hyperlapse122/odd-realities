import { sha256Hex } from '@hyperlapse122/odd-realities-protocol';

import {
  parseFirmwareSpec,
  type DirectFirmwareSpec,
  type ZipFirmwareSpec,
} from '../../src/firmware/specs';

export interface G2SpecOverrides {
  readonly version?: string;
  readonly url?: string;
  readonly size?: number;
  readonly sha256?: string;
}

export function makeG2Spec(data: Uint8Array, overrides: G2SpecOverrides = {}): DirectFirmwareSpec {
  const spec = parseFirmwareSpec({
    kind: 'direct',
    device: 'g2',
    version: overrides.version ?? '2.5.0.14',
    sourceUrl: overrides.url ?? 'https://firmware.invalid/g2.bin',
    sourceSize: overrides.size ?? data.length,
    sourceSha256: overrides.sha256 ?? sha256Hex(data),
    artifactName: 'bundle.bin',
  });
  if (spec.kind !== 'direct') throw new Error('expected direct spec');
  return spec;
}

export interface R1SpecOverrides {
  readonly version?: string;
  readonly url?: string;
  readonly sourceSize?: number;
  readonly sourceSha256?: string;
  readonly binSize?: number;
  readonly binSha256?: string;
  readonly datSize?: number;
  readonly datSha256?: string;
}

export function makeR1Spec(
  zipData: Uint8Array,
  binData: Uint8Array,
  datData: Uint8Array,
  overrides: R1SpecOverrides = {},
): ZipFirmwareSpec {
  const spec = parseFirmwareSpec({
    kind: 'zip',
    device: 'r1',
    version: overrides.version ?? '2.5.0.0005',
    sourceUrl: overrides.url ?? 'https://firmware.invalid/r1.zip',
    sourceSize: overrides.sourceSize ?? zipData.length,
    sourceSha256: overrides.sourceSha256 ?? sha256Hex(zipData),
    artifacts: [
      {
        name: 'application.bin',
        member: 'application.bin',
        size: overrides.binSize ?? binData.length,
        sha256: overrides.binSha256 ?? sha256Hex(binData),
      },
      {
        name: 'application.dat',
        member: 'application.dat',
        size: overrides.datSize ?? datData.length,
        sha256: overrides.datSha256 ?? sha256Hex(datData),
      },
    ],
  });
  if (spec.kind !== 'zip') throw new Error('expected zip spec');
  return spec;
}
