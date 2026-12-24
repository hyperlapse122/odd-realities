import { sha256Hex } from '@hyperlapse122/odd-realities-protocol';

import {
  FirmwareError,
  redactUrlForDisplay,
  toFirmwareError,
  type FirmwareErrorInfo,
} from './errors';
import {
  FIRMWARE_SPECS,
  type FirmwareArtifact,
  type FirmwareDevice,
  type FirmwareSha256,
  type FirmwareSpec,
} from './specs';
import {
  cachePath,
  childPath,
  type CachePath,
  type FirmwareCacheOutcome,
  type FirmwareCacheResult,
  type FirmwareCacheService,
  type FirmwareCacheServiceOptions,
  type FirmwareCacheStorage,
  type FirmwareEnsureOptions,
  type FirmwareStorageEntry,
} from './types';
import { extractZipMembers, type ZipMemberRequest } from './zip';

const DEFAULT_TIMEOUT_MS = 30_000;

interface SharedEnsure {
  readonly controller: AbortController;
  activeWaiters: number;
  finished: boolean;
  commitStarted: boolean;
  readonly promise: Promise<FirmwareCacheOutcome>;
}

interface ExactFailure {
  readonly ok: false;
  readonly problem: 'larger' | 'size' | 'hash';
  readonly actualSize: number;
  readonly actualSha256: string | null;
}

type ExactCheck = { readonly ok: true; readonly bytes: Uint8Array } | ExactFailure;

function abortedError(): FirmwareError {
  return new FirmwareError('aborted', 'firmware operation aborted', { retryable: true });
}

function failure(error: FirmwareError): FirmwareCacheOutcome {
  const normalized = toFirmwareError(error);
  const info: FirmwareErrorInfo = {
    code: normalized.code,
    message: normalized.message,
    retryable: normalized.retryable,
  };
  return { ok: false, error: info };
}

function success(value: FirmwareCacheResult): FirmwareCacheOutcome {
  return { ok: true, value };
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortedError();
}

async function checkExactFile(
  storage: FirmwareCacheStorage,
  path: CachePath,
  expectedSize: number,
  expectedSha256: FirmwareSha256,
  entry: FirmwareStorageEntry,
): Promise<ExactCheck> {
  if (entry.size !== null && entry.size > expectedSize) {
    return { ok: false, problem: 'larger', actualSize: entry.size, actualSha256: null };
  }
  if (entry.size !== null && entry.size !== expectedSize) {
    return { ok: false, problem: 'size', actualSize: entry.size, actualSha256: null };
  }
  const bytes = await storage.readFile(path);
  if (bytes.length > expectedSize) {
    return { ok: false, problem: 'larger', actualSize: bytes.length, actualSha256: null };
  }
  if (bytes.length !== expectedSize) {
    return { ok: false, problem: 'size', actualSize: bytes.length, actualSha256: null };
  }
  const actualSha256 = sha256Hex(bytes);
  if (actualSha256 !== expectedSha256) {
    return { ok: false, problem: 'hash', actualSize: bytes.length, actualSha256 };
  }
  return { ok: true, bytes };
}

function sourceFailure(spec: FirmwareSpec, check: ExactFailure): FirmwareError {
  const url = redactUrlForDisplay(spec.sourceUrl);
  if (check.problem === 'larger') {
    return new FirmwareError(
      'source_size_mismatch',
      `source size mismatch for ${url}: expected ${spec.sourceSize} bytes, source is larger`,
      { retryable: false },
    );
  }
  if (check.problem === 'size') {
    return new FirmwareError(
      'source_size_mismatch',
      `source size mismatch for ${url}: expected ${spec.sourceSize} bytes, got ${check.actualSize}`,
      { retryable: false },
    );
  }
  return new FirmwareError(
    'source_hash_mismatch',
    `source SHA-256 mismatch for ${url}: expected ${spec.sourceSha256}, got ${check.actualSha256 ?? ''}`,
    { retryable: false },
  );
}

function extractedFailure(artifact: FirmwareArtifact, check: ExactFailure): FirmwareError {
  if (check.problem === 'larger') {
    return new FirmwareError(
      'member_size_mismatch',
      `extracted ${artifact.name} size mismatch: expected ${artifact.size} bytes, file is larger`,
      { retryable: false },
    );
  }
  if (check.problem === 'size') {
    return new FirmwareError(
      'member_size_mismatch',
      `extracted ${artifact.name} size mismatch: expected ${artifact.size} bytes, got ${check.actualSize}`,
      { retryable: false },
    );
  }
  return new FirmwareError(
    'member_hash_mismatch',
    `extracted ${artifact.name} SHA-256 mismatch: expected ${artifact.sha256}, got ${check.actualSha256 ?? ''}`,
    { retryable: false },
  );
}

async function validateCache(
  spec: FirmwareSpec,
  target: CachePath,
  storage: FirmwareCacheStorage,
): Promise<FirmwareError | null> {
  const label = `${spec.device} ${spec.version}`;
  const targetUri = storage.uri(target);
  const targetEntry = await storage.entry(target);
  if (targetEntry.kind === 'missing') {
    return new FirmwareError('cache_miss', `cache miss for ${label}: ${targetUri} not found`);
  }
  if (targetEntry.kind !== 'directory') {
    return new FirmwareError('cache_invalid', `cache invalid for ${label}: ${targetUri} is not a directory`);
  }
  for (const artifact of spec.artifacts) {
    const path = childPath(target, artifact.name);
    const uri = storage.uri(path);
    const entry = await storage.entry(path);
    if (entry.kind === 'missing') {
      return new FirmwareError('cache_miss', `cache miss for ${label}: ${uri} not found`);
    }
    if (entry.kind !== 'file') {
      return new FirmwareError('cache_invalid', `cache invalid for ${label}: ${uri} is not a regular file`);
    }
    let check: ExactCheck;
    try {
      check = await checkExactFile(storage, path, artifact.size, artifact.sha256, entry);
    } catch (error) {
      return new FirmwareError(
        'cache_invalid',
        `cache invalid for ${label}: ${toFirmwareError(error).message}`,
      );
    }
    if (!check.ok) {
      const prefix = `cached ${spec.device} ${spec.version} ${artifact.name}`;
      const detail = check.problem === 'larger'
        ? `${prefix} size mismatch: expected ${artifact.size} bytes, file is larger`
        : check.problem === 'size'
          ? `${prefix} size mismatch: expected ${artifact.size} bytes, got ${check.actualSize}`
          : `${prefix} SHA-256 mismatch: expected ${artifact.sha256}, got ${check.actualSha256 ?? ''}`;
      return new FirmwareError('cache_invalid', `cache invalid for ${label}: ${detail}`);
    }
  }
  return null;
}

function directoryUri(uri: string): string {
  return uri.endsWith('/') ? uri : `${uri}/`;
}

function buildResult(
  spec: FirmwareSpec,
  target: CachePath,
  storage: FirmwareCacheStorage,
  status: 'cached' | 'downloaded',
): FirmwareCacheResult {
  return {
    device: spec.device,
    version: spec.version,
    status,
    directoryUri: directoryUri(storage.uri(target)),
    files: spec.artifacts.map((artifact: FirmwareArtifact) => ({
      name: artifact.name,
      uri: storage.uri(childPath(target, artifact.name)),
      size: artifact.size,
      sha256: artifact.sha256,
    })),
  };
}

function makeNonce(randomToken: (() => string) | undefined, sequence: number): string {
  const candidate = randomToken !== undefined
    ? randomToken()
    : `${Date.now().toString(36)}-${sequence.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  if (!/^[A-Za-z0-9_-]+$/.test(candidate)) {
    throw new FirmwareError('storage_error', 'invalid firmware staging token', { retryable: false });
  }
  return candidate;
}

export function createFirmwareCacheService(
  options: FirmwareCacheServiceOptions,
): FirmwareCacheService {
  const { storage } = options;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const specs = new Map<FirmwareDevice, FirmwareSpec>();
  for (const spec of options.specs ?? Object.values(FIRMWARE_SPECS)) {
    specs.set(spec.device, spec);
  }
  const inFlight = new Map<FirmwareDevice, SharedEnsure>();
  let nonceCounter = 0;

  async function ensureOffline(spec: FirmwareSpec): Promise<FirmwareCacheOutcome> {
    const target = cachePath(spec.device, spec.version);
    const error = await validateCache(spec, target, storage);
    if (error === null) {
      return success(buildResult(spec, target, storage, 'cached'));
    }
    if (error.code === 'cache_miss') {
      return failure(new FirmwareError(
        'offline_miss',
        `${error.message} (offline; network disabled)`,
        { retryable: false },
      ));
    }
    if (error.code === 'cache_invalid') {
      return failure(new FirmwareError(
        'offline_invalid',
        `${error.message} (offline; network disabled)`,
        { retryable: false },
      ));
    }
    return failure(error);
  }

  async function downloadAndVerifySource(
    spec: FirmwareSpec,
    destination: CachePath,
    signal: AbortSignal,
  ): Promise<Uint8Array> {
    await storage.download({
      url: spec.sourceUrl,
      destination,
      maxBytes: spec.sourceSize,
      signal,
    });
    throwIfAborted(signal);
    const entry = await storage.entry(destination);
    if (entry.kind === 'missing') {
      throw sourceFailure(spec, {
        ok: false,
        problem: 'size',
        actualSize: 0,
        actualSha256: null,
      });
    }
    if (entry.kind !== 'file') {
      throw new FirmwareError(
        'download_failed',
        `downloaded source is not a regular file: ${storage.uri(destination)}`,
        { retryable: false },
      );
    }
    const check = await checkExactFile(storage, destination, spec.sourceSize, spec.sourceSha256, entry);
    if (!check.ok) throw sourceFailure(spec, check);
    return check.bytes;
  }

  async function stageArtifacts(
    spec: FirmwareSpec,
    staging: CachePath,
    signal: AbortSignal,
  ): Promise<void> {
    throwIfAborted(signal);
    if (spec.kind === 'direct') {
      const artifact = spec.artifacts[0];
      const part = childPath(staging, `${artifact.name}.part`);
      await downloadAndVerifySource(spec, part, signal);
      throwIfAborted(signal);
      await storage.move(part, childPath(staging, artifact.name));
      return;
    }

    const zipPart = childPath(staging, '.source.zip.part');
    const zipBytes = await downloadAndVerifySource(spec, zipPart, signal);
    throwIfAborted(signal);
    const requests: ZipMemberRequest[] = spec.artifacts.map((artifact) => ({
      name: artifact.name,
      member: artifact.member,
      expectedSize: artifact.size,
      expectedSha256: artifact.sha256,
    }));
    const members = extractZipMembers(zipBytes, requests);
    await storage.remove(zipPart);

    for (const artifact of spec.artifacts) {
      throwIfAborted(signal);
      const bytes = members.get(artifact.member);
      if (bytes === undefined) {
        throw new FirmwareError(
          'missing_zip_member',
          `ZIP missing required member(s): ${artifact.member}`,
          { retryable: false },
        );
      }
      const part = childPath(staging, `${artifact.name}.part`);
      await storage.writeFile(part, bytes);
      throwIfAborted(signal);
      const entry = await storage.entry(part);
      if (entry.kind !== 'file') {
        throw new FirmwareError(
          'extract_failed',
          `failed to extract firmware archive: missing staged ${artifact.name}`,
          { retryable: false },
        );
      }
      const check = await checkExactFile(storage, part, artifact.size, artifact.sha256, entry);
      if (!check.ok) throw extractedFailure(artifact, check);
      await storage.move(part, childPath(staging, artifact.name));
    }
  }

  async function downloadAndPublish(
    spec: FirmwareSpec,
    target: CachePath,
    signal: AbortSignal,
    onCommitStarted: () => void,
  ): Promise<void> {
    const devicePath = cachePath(spec.device);
    await storage.makeDirectory(devicePath);
    const nonce = makeNonce(options.randomToken, nonceCounter);
    nonceCounter += 1;
    const staging = cachePath(spec.device, `.${spec.version}.tmp-${nonce}`);
    let cleanupStaging: CachePath | null = staging;
    try {
      await storage.makeDirectory(staging);
      await stageArtifacts(spec, staging, signal);
      throwIfAborted(signal);

      // Validated staging is ready. Past this point cancellation must not
      // leave a published target paired with a false failure result.
      onCommitStarted();
      const backup = cachePath(spec.device, `.${spec.version}.old-${nonce}`);
      const existing = await storage.entry(target);
      const hadExisting = existing.kind !== 'missing';
      if (hadExisting) await storage.move(target, backup);
      try {
        await storage.move(staging, target);
        cleanupStaging = null;
      } catch (error) {
        if (hadExisting) {
          try {
            const remaining = await storage.entry(target);
            if (remaining.kind === 'missing') await storage.move(backup, target);
          } catch {
            // Keep the original publish failure; a restored backup is best effort.
          }
        }
        throw error;
      }
      if (hadExisting) {
        try {
          await storage.remove(backup);
        } catch {
          // The published target is already valid; leave a hidden backup only on cleanup failure.
        }
      }
    } finally {
      if (cleanupStaging !== null) {
        try {
          await storage.remove(cleanupStaging);
        } catch {
          // Best-effort cleanup of uncommitted staging data.
        }
      }
    }
  }

  async function runOnline(
    spec: FirmwareSpec,
    controller: AbortController,
    onCommitStarted: () => void,
  ): Promise<FirmwareCacheOutcome> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let timedOut = false;
    try {
      const target = cachePath(spec.device, spec.version);
      const cachedError = await validateCache(spec, target, storage);
      if (cachedError === null) {
        return success(buildResult(spec, target, storage, 'cached'));
      }
      throwIfAborted(controller.signal);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
      await downloadAndPublish(spec, target, controller.signal, onCommitStarted);
      return success(buildResult(spec, target, storage, 'downloaded'));
    } catch (error) {
      if (timedOut) {
        return failure(new FirmwareError(
          'timeout',
          `firmware operation timed out after ${timeoutMs}ms`,
          { retryable: true },
        ));
      }
      if (controller.signal.aborted) return failure(abortedError());
      return failure(toFirmwareError(error));
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  function startShared(device: FirmwareDevice, spec: FirmwareSpec): SharedEnsure {
    const controller = new AbortController();
    let shared: SharedEnsure | null = null;
    const promise = runOnline(spec, controller, () => {
      if (shared !== null) shared.commitStarted = true;
    }).finally(() => {
      if (shared !== null) {
        shared.finished = true;
        if (inFlight.get(device) === shared) inFlight.delete(device);
      }
    });
    shared = { controller, activeWaiters: 0, finished: false, commitStarted: false, promise };
    return shared;
  }

  function joinShared(
    shared: SharedEnsure,
    signal: AbortSignal | undefined,
  ): Promise<FirmwareCacheOutcome> {
    if (signal?.aborted) return Promise.resolve(failure(abortedError()));
    shared.activeWaiters += 1;
    return new Promise<FirmwareCacheOutcome>((resolve) => {
      let settled = false;
      let aborted = false;
      const finish = (outcome: FirmwareCacheOutcome) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        resolve(outcome);
      };
      const onAbort = () => {
        aborted = !shared.commitStarted;
        shared.activeWaiters = Math.max(0, shared.activeWaiters - 1);
        if (shared.commitStarted) return;
        if (shared.activeWaiters === 0 && !shared.finished) {
          shared.controller.abort();
          shared.promise.then(() => {
            finish(failure(abortedError()));
          });
        } else {
          finish(failure(abortedError()));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      shared.promise.then((outcome) => {
        if (settled) return;
        if (!aborted) shared.activeWaiters = Math.max(0, shared.activeWaiters - 1);
        finish(aborted && !shared.commitStarted ? failure(abortedError()) : outcome);
      });
    });
  }

  async function ensure(
    device: FirmwareDevice,
    ensureOptions: FirmwareEnsureOptions = {},
  ): Promise<FirmwareCacheOutcome> {
    try {
      const spec = specs.get(device);
      if (spec === undefined) {
        return failure(new FirmwareError('invalid_spec', `unsupported firmware device: ${String(device)}`));
      }
      if (ensureOptions.signal?.aborted) return failure(abortedError());
      if (ensureOptions.offline === true) {
        return await ensureOffline(spec);
      }
      const existing = inFlight.get(device);
      if (
        existing !== undefined
        && (!existing.controller.signal.aborted || existing.commitStarted)
      ) {
        return await joinShared(existing, ensureOptions.signal);
      }
      if (existing !== undefined) inFlight.delete(device);
      const shared = startShared(device, spec);
      inFlight.set(device, shared);
      return await joinShared(shared, ensureOptions.signal);
    } catch (error) {
      return failure(toFirmwareError(error));
    }
  }

  async function check(device: FirmwareDevice): Promise<FirmwareCacheOutcome> {
    try {
      const spec = specs.get(device);
      if (spec === undefined) {
        return failure(new FirmwareError('invalid_spec', `unsupported firmware device: ${String(device)}`));
      }
      const target = cachePath(spec.device, spec.version);
      const error = await validateCache(spec, target, storage);
      if (error !== null) return failure(error);
      return success(buildResult(spec, target, storage, 'cached'));
    } catch (error) {
      return failure(toFirmwareError(error));
    }
  }

  return { ensure, check };
}
