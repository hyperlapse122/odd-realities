import { createExpoFirmwareStorage } from './expo-storage';
import { createFirmwareCacheService } from './service';
import type {
  FirmwareCacheOutcome,
  FirmwareCacheService,
  FirmwareEnsureOptions,
} from './types';
import type { FirmwareDevice } from './specs';

export {
  FirmwareError,
  downloadTooLargeError,
  redactFirmwareText,
  redactUrlForDisplay,
  requireFirmwareUrl,
  toFirmwareError,
  type FirmwareErrorCode,
  type FirmwareErrorInfo,
} from './errors';
export {
  FIRMWARE_G2_SPEC,
  FIRMWARE_R1_SPEC,
  FIRMWARE_R1_PREVIOUS_SPEC,
  FIRMWARE_SPECS,
  parseFirmwareSha256,
  parseFirmwareSpec,
  type DirectFirmwareSpec,
  type FirmwareArtifact,
  type FirmwareDevice,
  type FirmwareSha256,
  type FirmwareSpec,
  type ZipFirmwareArtifact,
  type ZipFirmwareSpec,
} from './specs';
export { createFirmwareCacheService } from './service';
export {
  DEFAULT_FIRMWARE_CACHE_SEGMENTS,
  cachePath,
  childPath,
  type CachePath,
  type FirmwareCacheFailure,
  type FirmwareCacheFile,
  type FirmwareCacheOutcome,
  type FirmwareCacheResult,
  type FirmwareCacheService,
  type FirmwareCacheServiceOptions,
  type FirmwareCacheStorage,
  type FirmwareCacheSuccess,
  type FirmwareDownloadRequest,
  type FirmwareEnsureOptions,
  type FirmwareStorageEntry,
  type FirmwareStorageEntryKind,
} from './types';
export { createExpoFirmwareStorage, readFirmwareFile } from './expo-storage';
export { extractZipMembers, type ExtractedZipMember, type ZipMemberRequest } from './zip';


const defaultService = createFirmwareCacheService({
  storage: createExpoFirmwareStorage(),
});

export const firmwareCache: FirmwareCacheService = defaultService;

export function ensureFirmware(
  device: FirmwareDevice,
  options?: FirmwareEnsureOptions,
): Promise<FirmwareCacheOutcome> {
  return defaultService.ensure(device, options);
}

export function checkFirmware(device: FirmwareDevice): Promise<FirmwareCacheOutcome> {
  return defaultService.check(device);
}
