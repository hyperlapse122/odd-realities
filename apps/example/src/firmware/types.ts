import type { FirmwareErrorInfo } from './errors';
import type { FirmwareDevice, FirmwareSha256, FirmwareSpec } from './specs';

export const DEFAULT_FIRMWARE_CACHE_SEGMENTS = ['odd-realities', 'firmware'] as const;

export interface CachePath {
  readonly segments: readonly string[];
}

function assertPathSegment(segment: string): string {
  if (
    segment.length === 0
    || segment === '.'
    || segment === '..'
    || segment.includes('/')
    || segment.includes('\\')
    || segment.includes('\0')
  ) {
    throw new RangeError('invalid firmware cache path segment');
  }
  return segment;
}

export function cachePath(...segments: readonly string[]): CachePath {
  return Object.freeze({
    segments: Object.freeze(segments.map((segment) => assertPathSegment(segment))),
  });
}

export function childPath(parent: CachePath, name: string): CachePath {
  return cachePath(...parent.segments, name);
}

export type FirmwareStorageEntryKind = 'missing' | 'file' | 'directory' | 'other';

export interface FirmwareStorageEntry {
  readonly kind: FirmwareStorageEntryKind;
  readonly size: number | null;
}

export interface FirmwareDownloadRequest {
  readonly url: string;
  readonly destination: CachePath;
  readonly maxBytes: number;
  readonly signal: AbortSignal;
}

export interface FirmwareCacheStorage {
  readonly rootUri: string;

  uri(path: CachePath): string;
  entry(path: CachePath): Promise<FirmwareStorageEntry>;
  makeDirectory(path: CachePath): Promise<void>;
  remove(path: CachePath): Promise<void>;
  move(from: CachePath, to: CachePath): Promise<void>;
  readFile(path: CachePath): Promise<Uint8Array>;
  writeFile(path: CachePath, bytes: Uint8Array): Promise<void>;
  download(request: FirmwareDownloadRequest): Promise<void>;
}

export interface FirmwareCacheFile {
  readonly name: string;
  readonly uri: string;
  readonly size: number;
  readonly sha256: FirmwareSha256;
}

export interface FirmwareCacheResult {
  readonly device: FirmwareDevice;
  readonly version: string;
  readonly status: 'cached' | 'downloaded';
  readonly directoryUri: string;
  readonly files: readonly FirmwareCacheFile[];
}

export interface FirmwareCacheSuccess {
  readonly ok: true;
  readonly value: FirmwareCacheResult;
}

export interface FirmwareCacheFailure {
  readonly ok: false;
  readonly error: FirmwareErrorInfo;
}

export type FirmwareCacheOutcome = FirmwareCacheSuccess | FirmwareCacheFailure;

export interface FirmwareEnsureOptions {
  readonly offline?: boolean;
  readonly signal?: AbortSignal;
}

export interface FirmwareCacheService {
  ensure(device: FirmwareDevice, options?: FirmwareEnsureOptions): Promise<FirmwareCacheOutcome>;
  check(device: FirmwareDevice): Promise<FirmwareCacheOutcome>;
}

export interface FirmwareCacheServiceOptions {
  readonly storage: FirmwareCacheStorage;
  readonly specs?: readonly FirmwareSpec[];
  readonly timeoutMs?: number;
  readonly randomToken?: () => string;
}
