import { FirmwareError, requireFirmwareUrl } from './errors';

export type FirmwareDevice = 'g2' | 'r1';

export type FirmwareSha256 = string & { readonly __brand: 'FirmwareSha256' };

export interface FirmwareArtifact {
  readonly name: string;
  readonly size: number;
  readonly sha256: FirmwareSha256;
}

export interface ZipFirmwareArtifact extends FirmwareArtifact {
  readonly member: string;
}

export interface DirectFirmwareSpec {
  readonly kind: 'direct';
  readonly device: FirmwareDevice;
  readonly version: string;
  readonly sourceUrl: string;
  readonly sourceSize: number;
  readonly sourceSha256: FirmwareSha256;
  readonly artifacts: readonly [FirmwareArtifact];
}

export interface ZipFirmwareSpec {
  readonly kind: 'zip';
  readonly device: 'r1';
  readonly version: string;
  readonly sourceUrl: string;
  readonly sourceSize: number;
  readonly sourceSha256: FirmwareSha256;
  readonly artifacts: readonly ZipFirmwareArtifact[];
}

export type FirmwareSpec = DirectFirmwareSpec | ZipFirmwareSpec;

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const VERSION_PATTERN = /^[A-Za-z0-9._-]+$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function specError(message: string): FirmwareError {
  return new FirmwareError('invalid_spec', message, { retryable: false });
}

export function isFirmwareSha256(value: string): value is FirmwareSha256 {
  return SHA256_PATTERN.test(value);
}

function parseSha256(value: unknown, label: string): FirmwareSha256 {
  if (typeof value !== 'string') {
    throw specError(`${label} must be a 64-character SHA-256 hex digest`);
  }
  const lower = value.toLowerCase();
  if (!isFirmwareSha256(lower)) {
    throw specError(`${label} must be a 64-character SHA-256 hex digest`);
  }
  return lower;
}

export function parseFirmwareSha256(value: unknown, label = 'sha256'): FirmwareSha256 {
  return parseSha256(value, label);
}

function parsePositiveSize(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    throw specError(`${label} must be a positive integer`);
  }
  return value;
}

function parseVersion(value: unknown): string {
  if (typeof value !== 'string' || !VERSION_PATTERN.test(value) || value === '.' || value === '..') {
    throw specError(`invalid metadata version: ${JSON.stringify(value)}`);
  }
  return value;
}

function parsePlainName(value: unknown, label: string): string {
  if (
    typeof value !== 'string'
    || value.length === 0
    || value === '.'
    || value === '..'
    || value.includes('/')
    || value.includes('\\')
    || value.includes('\0')
  ) {
    throw specError(`${label} must be a plain file name`);
  }
  return value;
}

function parseDevice(value: unknown): FirmwareDevice {
  if (value === 'g2' || value === 'r1') return value;
  throw specError(`unsupported firmware device: ${JSON.stringify(value)}`);
}

function parseArtifact(value: unknown, label: string, withMember: boolean): ZipFirmwareArtifact {
  if (!isRecord(value)) throw specError(`${label} must be a JSON object`);
  const name = parsePlainName(value.name, `${label}.name`);
  const member = withMember ? parsePlainName(value.member, `${label}.member`) : name;
  const size = parsePositiveSize(value.size, `${label}.size`);
  const sha256 = parseSha256(value.sha256, `${label}.sha256`);
  return { name, member, size, sha256 };
}

export function parseFirmwareSpec(input: unknown): FirmwareSpec {
  if (!isRecord(input)) throw specError('firmware metadata must be a JSON object');
  const kind = input.kind;
  const device = parseDevice(input.device);
  const version = parseVersion(input.version);
  const sourceUrl = requireFirmwareUrl(input.sourceUrl);
  const sourceSize = parsePositiveSize(input.sourceSize, 'sourceSize');
  const sourceSha256 = parseSha256(input.sourceSha256, 'sourceSha256');

  if (kind === 'direct') {
    if (device !== 'g2') throw specError('direct firmware spec is only valid for g2');
    const artifactName = parsePlainName(input.artifactName, 'artifactName');
    const artifact: FirmwareArtifact = { name: artifactName, size: sourceSize, sha256: sourceSha256 };
    return {
      kind,
      device,
      version,
      sourceUrl,
      sourceSize,
      sourceSha256,
      artifacts: [artifact],
    };
  }

  if (kind === 'zip') {
    if (device !== 'r1') throw specError('zip firmware spec is only valid for r1');
    if (!Array.isArray(input.artifacts) || input.artifacts.length === 0) {
      throw specError('artifacts must be a non-empty array');
    }
    const artifacts: ZipFirmwareArtifact[] = [];
    const names = new Set<string>();
    const members = new Set<string>();
    for (const [index, raw] of input.artifacts.entries()) {
      const artifact = parseArtifact(raw, `artifacts[${index}]`, true);
      if (names.has(artifact.name) || members.has(artifact.member)) {
        throw specError('artifact names and ZIP members must be unique');
      }
      names.add(artifact.name);
      members.add(artifact.member);
      artifacts.push(artifact);
    }
    return {
      kind,
      device,
      version,
      sourceUrl,
      sourceSize,
      sourceSha256,
      artifacts,
    };
  }

  throw specError(`unsupported firmware spec kind: ${JSON.stringify(kind)}`);
}

const OFFICIAL_G2_SPEC: unknown = {
  kind: 'direct',
  device: 'g2',
  version: '2.5.1.12',
  sourceUrl: 'https://cdn.evenreal.co/firmware/c92706d7d1031818933b65b56f67637c.bin',
  sourceSize: 4627169,
  sourceSha256: '1d839251ef2e765e5a67c6316e7154860a2c60978ef3fa3710488d1a2c5ba5ce',
  artifactName: 'bundle.bin',
};

const PREVIOUS_R1_SPEC: unknown = {
  kind: 'zip',
  device: 'r1',
  version: '2.5.0.0005',
  sourceUrl: 'https://cdn.evenreal.co/firmware/7da23f235eed6782dc4ecb3fc0fbce11.zip',
  sourceSize: 619883,
  sourceSha256: '8f54bee3ae7eea0b3a442dd59201eedf07262a17e54130fa4e018f4cad94a0e8',
  artifacts: [
    {
      name: 'application.bin',
      member: 'application.bin',
      size: 619252,
      sha256: '2cb544e05413dec300f1b6e490af722c7e68c9b308ba085dc6353b1344a7bc1c',
    },
    {
      name: 'application.dat',
      member: 'application.dat',
      size: 141,
      sha256: '266029c48a43382f7ccbe3a6ee07683aed2164f3a198ceaa966d96fb0c26a0d1',
    },
  ],
};

const OFFICIAL_R1_SPEC: unknown = {
  kind: 'zip',
  device: 'r1',
  version: '2.5.1.0007',
  sourceUrl: 'https://cdn.evenreal.co/firmware/2101b3849ddc3569e1bc5e23b0d18b77.zip',
  sourceSize: 625483,
  sourceSha256: '488a941ab47afc04d63863e26285fc62a02e1f566a9c62b4b42c2cc2fe0435a6',
  artifacts: [
    { name: 'application.bin', member: 'application.bin', size: 624852,
      sha256: 'd3363ee5573ccd69204643229b06c0b6ecf7a0fd55f5dc8f4b2b5e0fc029d43c' },
    { name: 'application.dat', member: 'application.dat', size: 141,
      sha256: '9dc8c79fdfb6ecd3d1dbad937b72a35f9b13cf60ae527440efe269a264e7eeae' },
  ],
};

function buildOfficialSpecs(): { readonly g2: DirectFirmwareSpec; readonly r1: ZipFirmwareSpec } {
  const g2 = parseFirmwareSpec(OFFICIAL_G2_SPEC);
  if (g2.device !== 'g2' || g2.kind !== 'direct') {
    throw specError('official g2 spec is malformed');
  }
  const r1 = parseFirmwareSpec(OFFICIAL_R1_SPEC);
  if (r1.device !== 'r1' || r1.kind !== 'zip') {
    throw specError('official r1 spec is malformed');
  }
  return Object.freeze({ g2, r1 });
}

const OFFICIAL_SPECS = buildOfficialSpecs();

export const FIRMWARE_G2_SPEC: DirectFirmwareSpec = OFFICIAL_SPECS.g2;
const PREVIOUS_PARSED = parseFirmwareSpec(PREVIOUS_R1_SPEC);
if (PREVIOUS_PARSED.kind !== 'zip') throw specError('previous R1 spec is malformed');
export const FIRMWARE_R1_PREVIOUS_SPEC: ZipFirmwareSpec = PREVIOUS_PARSED;
export const FIRMWARE_R1_SPEC: ZipFirmwareSpec = OFFICIAL_SPECS.r1;
export const FIRMWARE_SPECS: Readonly<Record<FirmwareDevice, FirmwareSpec>> = Object.freeze({
  g2: OFFICIAL_SPECS.g2,
  r1: OFFICIAL_SPECS.r1,
});
