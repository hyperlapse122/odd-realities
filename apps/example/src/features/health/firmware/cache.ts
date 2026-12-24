import type { Bundle } from '@hyperlapse122/odd-realities-protocol';

import type { FirmwareDevice } from '../../../firmware/specs';
import type { FirmwareCacheService } from '../../../firmware/types';

import {
  DEFAULT_FIRMWARE_PINS,
  PinnedFirmwareVerifier,
  type FirmwarePins,
  type FirmwareVerifierPort,
  type VerifiedR1Package,
} from './verify';

export type FirmwareCacheRead<T> =
  | { readonly status: 'hit'; readonly value: T }
  | { readonly status: 'miss' }
  | { readonly status: 'error'; readonly message: string };

export interface FirmwareCachePort {
  readG2Bundle(version: string, signal?: AbortSignal): Promise<FirmwareCacheRead<Uint8Array>>;
  readR1Package(
    version: string,
    signal?: AbortSignal,
  ): Promise<FirmwareCacheRead<{ readonly dat: Uint8Array; readonly bin: Uint8Array }>>;
}

/** Reads a verified cache file (`FirmwareCacheFile.uri`) as bytes. */
export type FirmwareFileReader = (uri: string) => Promise<Uint8Array>;

/**
 * Adapts the src/firmware cache service: `ensure` downloads on demand and
 * verifies size and SHA-256, then the reader loads each artifact by name.
 */
export function createVerifiedFirmwareCache(
  service: Pick<FirmwareCacheService, 'ensure'>,
  readFile: FirmwareFileReader,
): FirmwareCachePort {
  async function readArtifacts(
    device: FirmwareDevice,
    version: string,
    names: readonly string[],
    signal: AbortSignal | undefined,
  ): Promise<FirmwareCacheRead<Uint8Array[]>> {
    const outcome = await service.ensure(device, { signal });
    if (!outcome.ok) {
      return { status: 'error', message: `${outcome.error.code}: ${outcome.error.message}` };
    }
    const cached = outcome.value;
    if (cached.version !== version) {
      return { status: 'error', message: `${device} cache holds ${cached.version}, pinned ${version}` };
    }
    try {
      const value = await Promise.all(names.map(async (name) => {
        const file = cached.files.find((candidate) => candidate.name === name);
        if (file === undefined) throw new Error(`${device} ${cached.version} cache has no ${name}`);
        return await readFile(file.uri);
      }));
      return { status: 'hit', value };
    } catch (error) {
      return { status: 'error', message: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    async readG2Bundle(version, signal) {
      const read = await readArtifacts('g2', version, ['bundle.bin'], signal);
      return read.status === 'hit' ? { status: 'hit', value: read.value[0]! } : read;
    },
    async readR1Package(version, signal) {
      const read = await readArtifacts('r1', version, ['application.dat', 'application.bin'], signal);
      return read.status === 'hit'
        ? { status: 'hit', value: { dat: read.value[0]!, bin: read.value[1]! } }
        : read;
    },
  };
}

export class FirmwareProvisionError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FirmwareProvisionError';
    this.code = code;
  }
}

export interface FirmwareProvisionerOptions {
  readonly cache: FirmwareCachePort;
  readonly verifier?: FirmwareVerifierPort;
  readonly pins?: FirmwarePins;
}

/**
 * Resolves pinned firmware artifacts from the cache, then applies strict
 * structural/hash verification before any BLE byte is sent.
 */
export class FirmwareProvisioner {
  private readonly cache: FirmwareCachePort;
  private readonly verifier: FirmwareVerifierPort;

  constructor(options: FirmwareProvisionerOptions) {
    this.cache = options.cache;
    this.verifier = options.verifier
      ?? new PinnedFirmwareVerifier(options.pins ?? DEFAULT_FIRMWARE_PINS);
  }

  async prepareG2Bundle(signal?: AbortSignal): Promise<Bundle> {
    const version = this.verifier.g2Version;
    const cached = await this.cache.readG2Bundle(version, signal);
    if (cached.status === 'error') {
      throw new FirmwareProvisionError('cache_error', `G2 cache error: ${cached.message}`);
    }
    if (cached.status === 'miss') {
      throw new FirmwareProvisionError('cache_miss', `G2 ${version} bundle is not in the firmware cache`);
    }
    return this.verifier.verifyG2Bundle(cached.value);
  }

  async prepareR1Package(signal?: AbortSignal): Promise<VerifiedR1Package> {
    const version = this.verifier.r1Version;
    const cached = await this.cache.readR1Package(version, signal);
    if (cached.status === 'error') {
      throw new FirmwareProvisionError('cache_error', `R1 cache error: ${cached.message}`);
    }
    if (cached.status === 'miss') {
      throw new FirmwareProvisionError(
        'cache_miss',
        `R1 ${version} application.dat/application.bin are not in the firmware cache`,
      );
    }
    return this.verifier.verifyR1Package(cached.value.dat, cached.value.bin);
  }
}
