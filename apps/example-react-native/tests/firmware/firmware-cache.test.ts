import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FirmwareErrorInfo } from '../../src/firmware/errors';
import { createFirmwareCacheService } from '../../src/firmware/service';
import type { FirmwareSpec } from '../../src/firmware/specs';
import {
  cachePath,
  type FirmwareCacheOutcome,
  type FirmwareCacheResult,
} from '../../src/firmware/types';
import { makeG2Spec, makeR1Spec } from './fabricated';
import { HostFirmwareStorage, type FakeDownloadResponse } from './host-storage';
import { buildZip } from './zip-builder';
import { waitFor } from '../support/wait';

let tmpDir: string;
let storage: HostFirmwareStorage;

const g2Bytes = new TextEncoder().encode('fabricated g2 bundle bytes');
const r1BinBytes = new TextEncoder().encode('fabricated r1 application bin');
const r1DatBytes = new TextEncoder().encode('fabricated r1 application dat');

beforeEach(async () => {
  tmpDir = await mkdtemp(join(tmpdir(), 'odd-realities-firmware-'));
  storage = new HostFirmwareStorage(tmpDir);
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function serviceFor(
  specs: readonly FirmwareSpec[],
  options: { readonly timeoutMs?: number; readonly randomToken?: () => string } = {},
) {
  return createFirmwareCacheService({
    storage,
    specs,
    timeoutMs: options.timeoutMs ?? 5_000,
    ...(options.randomToken !== undefined ? { randomToken: options.randomToken } : {}),
  });
}

function expectOk(outcome: FirmwareCacheOutcome): FirmwareCacheResult {
  if (!outcome.ok) throw new Error(`expected ok, got ${outcome.error.code}: ${outcome.error.message}`);
  return outcome.value;
}

function expectFailure(outcome: FirmwareCacheOutcome): FirmwareErrorInfo {
  if (outcome.ok) throw new Error('expected failure outcome');
  return outcome.error;
}

async function hiddenEntries(relativeDirectory: string): Promise<string[]> {
  try {
    const entries = await readdir(join(tmpDir, relativeDirectory));
    return entries.filter((name) => name.startsWith('.')).sort();
  } catch {
    return [];
  }
}

function deferred<T = void>(): {
  readonly promise: Promise<T>;
  resolve(value: T): void;
} {
  let resolveFn: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => {
    resolveFn = resolve;
  });
  return { promise, resolve: (value: T) => resolveFn(value) };
}

function r1Archive(
  bin: Uint8Array = r1BinBytes,
  dat: Uint8Array = r1DatBytes,
  extra: readonly { readonly name: string; readonly data: Uint8Array }[] = [],
): Uint8Array {
  return buildZip([
    { name: 'application.bin', data: bin, method: 8 },
    { name: 'application.dat', data: dat, method: 0 },
    ...extra,
  ]);
}

describe('G2 direct firmware cache', () => {
  it('downloads with .part staging, verifies, caches, and returns explicit device URIs', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, g2Bytes);
    const service = serviceFor([spec]);

    const downloaded = expectOk(await service.ensure('g2'));
    expect(downloaded.device).toBe('g2');
    expect(downloaded.version).toBe(spec.version);
    expect(downloaded.status).toBe('downloaded');
    expect(downloaded.directoryUri.startsWith('file://')).toBe(true);
    expect(downloaded.directoryUri.endsWith('/')).toBe(true);
    expect(downloaded.files).toHaveLength(1);
    const file = downloaded.files[0];
    if (file === undefined) throw new Error('missing artifact');
    expect(file).toMatchObject({
      name: 'bundle.bin',
      size: g2Bytes.length,
      sha256: spec.sourceSha256,
    });
    expect(file.uri.startsWith('file://')).toBe(true);
    expect(new Uint8Array(await readFile(fileURLToPath(file.uri)))).toEqual(g2Bytes);
    expect(await readdir(join(tmpDir, 'g2', spec.version))).toEqual(['bundle.bin']);
    expect(await hiddenEntries('g2')).toEqual([]);
    expect(storage.requests).toHaveLength(1);
    expect(storage.requests[0]).toMatchObject({
      url: spec.sourceUrl,
      maxBytes: spec.sourceSize,
    });
    expect(storage.requests[0]?.destination.segments.at(-1)).toBe('bundle.bin.part');

    const again = expectOk(await service.ensure('g2'));
    expect(again.status).toBe('cached');
    expect(storage.requests).toHaveLength(1);
    const checked = expectOk(await service.check('g2'));
    expect(checked.status).toBe('cached');
    expect(checked.files[0]?.uri).toBe(file.uri);
    expect(storage.requests).toHaveLength(1);
  });

  it('rejects corrupt cached files and repairs them while preserving errors offline', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, g2Bytes);
    const service = serviceFor([spec]);
    expectOk(await service.ensure('g2'));

    const cachedPath = cachePath('g2', spec.version, 'bundle.bin');
    const corrupted = g2Bytes.slice();
    corrupted[0] = (corrupted[0] ?? 0) ^ 0xff;
    await storage.writeFile(cachedPath, corrupted);

    const check = expectFailure(await service.check('g2'));
    expect(check.code).toBe('cache_invalid');
    expect(check.message).toContain('SHA-256 mismatch');

    const offline = expectFailure(await service.ensure('g2', { offline: true }));
    expect(offline.code).toBe('offline_invalid');
    expect(offline.message).toContain('cache invalid');
    expect(offline.message).toContain('offline; network disabled');
    expect(storage.requests).toHaveLength(1);

    const repaired = expectOk(await service.ensure('g2'));
    expect(repaired.status).toBe('downloaded');
    expect(storage.requests).toHaveLength(2);
    expect(await storage.readFile(cachedPath)).toEqual(g2Bytes);
    expect(await hiddenEntries('g2')).toEqual([]);
  });

  it('detects wrong cached byte length', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, g2Bytes);
    const service = serviceFor([spec]);
    expectOk(await service.ensure('g2'));
    await storage.writeFile(cachePath('g2', spec.version, 'bundle.bin'), g2Bytes.subarray(0, 4));
    const check = expectFailure(await service.check('g2'));
    expect(check.code).toBe('cache_invalid');
    expect(check.message).toContain('size mismatch');
  });

  it('reports explicit offline misses without opening the network', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, g2Bytes);
    const service = serviceFor([spec]);

    const offline = expectFailure(await service.ensure('g2', { offline: true }));
    expect(offline.code).toBe('offline_miss');
    expect(offline.message).toContain('cache miss');
    expect(offline.message).toContain('offline; network disabled');
    expect(storage.requests).toHaveLength(0);
    expect(existsSync(join(tmpDir, 'g2'))).toBe(false);

    const check = expectFailure(await service.check('g2'));
    expect(check.code).toBe('cache_miss');
    expect(check.message).toContain('cache miss');
    expect(storage.requests).toHaveLength(0);
  });
});

describe('G2 source verification and failure cleanup', () => {
  it('keeps a valid old cache intact on network, hash, and size failures', async () => {
    const originalSpec = makeG2Spec(g2Bytes);
    storage.responses.set(originalSpec.sourceUrl, g2Bytes);
    expectOk(await serviceFor([originalSpec]).ensure('g2'));

    const replacement = new TextEncoder().encode('fabricated replacement g2 bundle');
    const badSpec = makeG2Spec(replacement, { sha256: '1'.repeat(64) });
    storage.responses.set(badSpec.sourceUrl, replacement);
    const failed = expectFailure(await serviceFor([badSpec]).ensure('g2'));
    expect(failed.code).toBe('source_hash_mismatch');
    expect(failed.message).toContain('source SHA-256 mismatch');
    expect(await storage.readFile(cachePath('g2', originalSpec.version, 'bundle.bin'))).toEqual(
      g2Bytes,
    );
    expect(await readdir(join(tmpDir, 'g2', originalSpec.version))).toEqual(['bundle.bin']);
    expect(await hiddenEntries('g2')).toEqual([]);
  });

  it('rejects oversized and truncated sources and cleans staging', async () => {
    const oversizeSpec = makeG2Spec(g2Bytes.subarray(0, 8));
    const oversizeBytes = new TextEncoder().encode('fabricated source that is larger than expected');
    storage.responses.set(oversizeSpec.sourceUrl, oversizeBytes);
    const oversize = expectFailure(await serviceFor([oversizeSpec]).ensure('g2'));
    expect(oversize.code).toBe('source_size_mismatch');
    expect(oversize.message).toContain('source size mismatch');
    expect(oversize.message).toContain('source is larger');
    expect(existsSync(join(tmpDir, 'g2', oversizeSpec.version))).toBe(false);
    expect(await hiddenEntries('g2')).toEqual([]);

    const bypassSpec = makeG2Spec(g2Bytes.subarray(0, 8));
    storage.responses.set(bypassSpec.sourceUrl, { bytes: g2Bytes, ignoreMaxBytes: true });
    const serviceBypass = serviceFor([bypassSpec]);
    const bypass = expectFailure(await serviceBypass.ensure('g2'));
    expect(bypass.code).toBe('source_size_mismatch');
    expect(bypass.message).toContain('source is larger');
    expect(await hiddenEntries('g2')).toEqual([]);

    const truncatedSpec = makeG2Spec(g2Bytes, { size: g2Bytes.length + 5 });
    storage.responses.set(truncatedSpec.sourceUrl, g2Bytes);
    const truncated = expectFailure(await serviceFor([truncatedSpec]).ensure('g2'));
    expect(truncated.code).toBe('source_size_mismatch');
    expect(truncated.message).toContain(`got ${g2Bytes.length}`);
    expect(await hiddenEntries('g2')).toEqual([]);
  });

  it('cleans partial .part files on HTTP and network errors and redacts tokens', async () => {
    const spec = makeG2Spec(g2Bytes);
    const service = serviceFor([spec]);

    const notFound = expectFailure(await service.ensure('g2'));
    expect(notFound.code).toBe('http_status');
    expect(notFound.message).toContain('HTTP 404');
    expect(notFound.retryable).toBe(false);
    expect(await hiddenEntries('g2')).toEqual([]);

    storage.responses.set(spec.sourceUrl, {
      bytes: g2Bytes.subarray(0, 10),
      error: new Error(
        'network dropped https://user:pass@firmware.invalid/g2.bin?token=secret-token Authorization: Bearer abc.def',
      ),
    });
    const network = expectFailure(await service.ensure('g2'));
    expect(network.code).toBe('storage_error');
    expect(network.message).not.toContain('secret-token');
    expect(network.message).not.toContain('abc.def');
    expect(network.message).not.toContain('pass');
    expect(await hiddenEntries('g2')).toEqual([]);
    expect(existsSync(join(tmpDir, 'g2', spec.version))).toBe(false);
  });

  it('restores the previous target if publishing the validated staging directory fails', async () => {
    const originalSpec = makeG2Spec(g2Bytes);
    storage.responses.set(originalSpec.sourceUrl, g2Bytes);
    expectOk(await serviceFor([originalSpec]).ensure('g2'));

    const replacement = new TextEncoder().encode('fabricated publish replacement');
    const replacementSpec = makeG2Spec(replacement);
    storage.responses.set(replacementSpec.sourceUrl, replacement);
    let failedOnce = false;
    storage.failMove = (from) => {
      const name = from.segments.at(-1) ?? '';
      if (!failedOnce && name.includes('.tmp-')) {
        failedOnce = true;
        return true;
      }
      return false;
    };
    const failed = expectFailure(await serviceFor([replacementSpec]).ensure('g2'));
    expect(failed.code).toBe('storage_error');
    expect(failed.message).toContain('simulated move failure');
    expect(failedOnce).toBe(true);
    expect(await storage.readFile(cachePath('g2', replacementSpec.version, 'bundle.bin'))).toEqual(
      g2Bytes,
    );
    expect(await hiddenEntries('g2')).toEqual([]);
    expectOk(await serviceFor([originalSpec]).check('g2'));
  });

  it('serializes duplicate in-process writers into one ensure operation', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, g2Bytes);
    const gate = deferred();
    storage.downloadGate = gate.promise;
    const service = serviceFor([spec]);

    const first = service.ensure('g2');
    const second = service.ensure('g2');
    await waitFor(() => storage.requests.length === 1, 'one shared download request');
    expect(storage.requests).toHaveLength(1);
    gate.resolve();
    const [firstResult, secondResult] = await Promise.all([first, second]);
    expect(expectOk(firstResult).status).toBe('downloaded');
    expect(expectOk(secondResult).status).toBe('downloaded');
    expect(storage.requests).toHaveLength(1);
    expect(await storage.readFile(cachePath('g2', spec.version, 'bundle.bin'))).toEqual(g2Bytes);
    expect(await hiddenEntries('g2')).toEqual([]);

    const cached = expectOk(await service.ensure('g2'));
    expect(cached.status).toBe('cached');
    expect(storage.requests).toHaveLength(1);
  });

  it('keeps a shared download alive when only one duplicate waiter aborts', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, g2Bytes);
    const gate = deferred();
    storage.downloadGate = gate.promise;
    const service = serviceFor([spec]);
    const controller = new AbortController();

    const first = service.ensure('g2', { signal: controller.signal });
    const second = service.ensure('g2');
    await waitFor(() => storage.requests.length === 1, 'one shared download request');
    expect(storage.requests).toHaveLength(1);
    controller.abort();
    const aborted = expectFailure(await first);
    expect(aborted.code).toBe('aborted');
    gate.resolve();
    expect(expectOk(await second).status).toBe('downloaded');
    expect(storage.requests).toHaveLength(1);
  });

  it('cleans partial staging on abort and supports a later retry', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, {
      bytes: g2Bytes,
      chunkSize: 5,
      pause: new Promise<void>(() => {}),
    });
    const service = serviceFor([spec]);
    const controller = new AbortController();
    const firstChunk = deferred();
    storage.onChunk = () => firstChunk.resolve();

    const pending = service.ensure('g2', { signal: controller.signal });
    await firstChunk.promise;
    expect(await hiddenEntries('g2')).not.toEqual([]);
    controller.abort();
    const aborted = expectFailure(await pending);
    expect(aborted.code).toBe('aborted');
    expect(await hiddenEntries('g2')).toEqual([]);
    expect(existsSync(join(tmpDir, 'g2', spec.version))).toBe(false);

    storage.onChunk = null;
    storage.responses.set(spec.sourceUrl, g2Bytes);
    const retried = expectOk(await service.ensure('g2'));
    expect(retried.status).toBe('downloaded');
    expect(storage.requests).toHaveLength(2);
    expect(await storage.readFile(cachePath('g2', spec.version, 'bundle.bin'))).toEqual(g2Bytes);
  });

  it('times out a stalled download, cleans staging, and allows retry', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, {
      bytes: g2Bytes,
      pause: new Promise<void>(() => {}),
    });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const service = serviceFor([spec], { timeoutMs: 60_000 });
      const stalled = service.ensure('g2');
      await vi.waitUntil(() => vi.getTimerCount() === 1, { timeout: 60_000 });
      await vi.advanceTimersByTimeAsync(60_000);
      const timedOut = expectFailure(await stalled);
      expect(timedOut.code).toBe('timeout');
      expect(timedOut.retryable).toBe(true);
      expect(timedOut.message).toContain('timed out');
      expect(await hiddenEntries('g2')).toEqual([]);

      storage.responses.set(spec.sourceUrl, g2Bytes);
      const retried = expectOk(await service.ensure('g2'));
      expect(retried.status).toBe('downloaded');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('firmware publication cancellation', () => {
  it('keeps a shared publication atomic and reports its completed commit honestly', async () => {
    const original = makeG2Spec(g2Bytes);
    storage.responses.set(original.sourceUrl, g2Bytes);
    expectOk(await serviceFor([original]).ensure('g2'));

    const replacementBytes = new TextEncoder().encode('fabricated validated replacement');
    const replacement = makeG2Spec(replacementBytes);
    storage.responses.set(replacement.sourceUrl, replacementBytes);
    const publicationGate = deferred();
    const atPublication = deferred();
    const baseMove = storage.move.bind(storage);
    const baseEntry = storage.entry.bind(storage);
    let staged = false;
    storage.move = async (from, to) => {
      await baseMove(from, to);
      if (from.segments.at(-1) === 'bundle.bin.part') staged = true;
    };
    storage.entry = async (path) => {
      if (staged && path.segments.at(-1) === replacement.version) {
        atPublication.resolve();
        await publicationGate.promise;
      }
      return baseEntry(path);
    };

    const controller = new AbortController();
    const pending = serviceFor([replacement]).ensure('g2', { signal: controller.signal });
    await atPublication.promise;
    controller.abort();
    await Promise.resolve();
    publicationGate.resolve();

    const committed = expectOk(await pending);
    expect(committed.status).toBe('downloaded');
    expect(await storage.readFile(cachePath('g2', replacement.version, 'bundle.bin'))).toEqual(
      replacementBytes,
    );
    expect(await hiddenEntries('g2')).toEqual([]);
  });

  it('joins another ensure onto a timed-out publication still committing', async () => {
    const original = makeG2Spec(g2Bytes);
    storage.responses.set(original.sourceUrl, g2Bytes);
    expectOk(await serviceFor([original]).ensure('g2'));

    const replacementBytes = new TextEncoder().encode('fabricated shared timed-out publication');
    const replacement = makeG2Spec(replacementBytes);
    storage.responses.set(replacement.sourceUrl, replacementBytes);
    const publicationGate = deferred();
    const atPublication = deferred();
    const baseMove = storage.move.bind(storage);
    const baseEntry = storage.entry.bind(storage);
    let staged = false;
    storage.move = async (from, to) => {
      await baseMove(from, to);
      if (from.segments.at(-1) === 'bundle.bin.part') staged = true;
    };
    storage.entry = async (path) => {
      if (staged && path.segments.at(-1) === replacement.version) {
        atPublication.resolve();
        await publicationGate.promise;
      }
      return baseEntry(path);
    };

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const service = serviceFor([replacement], { timeoutMs: 60_000 });
      const first = service.ensure('g2');
      await atPublication.promise;
      await vi.advanceTimersByTimeAsync(60_000);
      expect(vi.getTimerCount()).toBe(0);
      const requestCount = storage.requests.length;
      const second = service.ensure('g2');
      expect(storage.requests).toHaveLength(requestCount);
      publicationGate.resolve();

      const [firstResult, secondResult] = await Promise.all([first, second]);
      expect(expectOk(firstResult).status).toBe('downloaded');
      expect(expectOk(secondResult).status).toBe('downloaded');
      expect(storage.requests).toHaveLength(requestCount);
      expect(await storage.readFile(cachePath('g2', replacement.version, 'bundle.bin'))).toEqual(
        replacementBytes,
      );
      expect(await hiddenEntries('g2')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('honors an already-aborted signal even for an offline cache check', async () => {
    const spec = makeG2Spec(g2Bytes);
    storage.responses.set(spec.sourceUrl, g2Bytes);
    expectOk(await serviceFor([spec]).ensure('g2'));
    const controller = new AbortController();
    controller.abort();
    const outcome = expectFailure(await serviceFor([spec]).ensure('g2', {
      offline: true,
      signal: controller.signal,
    }));
    expect(outcome.code).toBe('aborted');
    expect(storage.requests).toHaveLength(1);
  });
});

describe('R1 ZIP firmware cache', () => {
  it('downloads the pinned archive shape, extracts only application.bin and application.dat, and caches', async () => {
    const zip = r1Archive(r1BinBytes, r1DatBytes, [
      { name: 'unrelated.txt', data: new TextEncoder().encode('must not be extracted') },
    ]);
    const spec = makeR1Spec(zip, r1BinBytes, r1DatBytes);
    storage.responses.set(spec.sourceUrl, zip);
    const service = serviceFor([spec]);

    const downloaded = expectOk(await service.ensure('r1'));
    expect(downloaded.status).toBe('downloaded');
    expect(downloaded.files.map((file) => file.name)).toEqual([
      'application.bin',
      'application.dat',
    ]);
    expect(downloaded.files[0]).toMatchObject({
      size: r1BinBytes.length,
      sha256: spec.artifacts[0]?.sha256,
    });
    expect(downloaded.files[1]).toMatchObject({
      size: r1DatBytes.length,
      sha256: spec.artifacts[1]?.sha256,
    });
    expect(await readdir(join(tmpDir, 'r1', spec.version)).then((names) => names.sort())).toEqual([
      'application.bin',
      'application.dat',
    ]);
    expect(await storage.readFile(cachePath('r1', spec.version, 'application.bin'))).toEqual(
      r1BinBytes,
    );
    expect(await storage.readFile(cachePath('r1', spec.version, 'application.dat'))).toEqual(
      r1DatBytes,
    );
    expect(await hiddenEntries('r1')).toEqual([]);
    expect(storage.requests).toHaveLength(1);

    const cached = expectOk(await service.ensure('r1'));
    expect(cached.status).toBe('cached');
    expect(expectOk(await service.check('r1')).status).toBe('cached');
    expect(storage.requests).toHaveLength(1);
  });

  it('rejects source zip hash mismatch and extracted member mismatches without publishing', async () => {
    const zip = r1Archive();
    const sourceBad = makeR1Spec(zip, r1BinBytes, r1DatBytes, { sourceSha256: 'f'.repeat(64) });
    storage.responses.set(sourceBad.sourceUrl, zip);
    const sourceFailure = expectFailure(await serviceFor([sourceBad]).ensure('r1'));
    expect(sourceFailure.code).toBe('source_hash_mismatch');
    expect(await hiddenEntries('r1')).toEqual([]);
    expect(existsSync(join(tmpDir, 'r1', sourceBad.version))).toBe(false);

    const badBin = makeR1Spec(zip, r1BinBytes, r1DatBytes, { binSha256: 'a'.repeat(64) });
    const binFailure = expectFailure(await serviceFor([badBin]).ensure('r1'));
    expect(binFailure.code).toBe('member_hash_mismatch');
    expect(binFailure.message).toContain('application.bin SHA-256 mismatch');
    expect(await hiddenEntries('r1')).toEqual([]);

    const badDatSize = makeR1Spec(zip, r1BinBytes, r1DatBytes, {
      datSize: r1DatBytes.length + 1,
    });
    const datFailure = expectFailure(await serviceFor([badDatSize]).ensure('r1'));
    expect(datFailure.code).toBe('member_size_mismatch');
    expect(datFailure.message).toContain('application.dat size mismatch');
    expect(await hiddenEntries('r1')).toEqual([]);
  });

  it('keeps the old R1 cache intact on a failed replacement', async () => {
    const originalZip = r1Archive(r1BinBytes, r1DatBytes);
    const originalSpec = makeR1Spec(originalZip, r1BinBytes, r1DatBytes);
    storage.responses.set(originalSpec.sourceUrl, originalZip);
    expectOk(await serviceFor([originalSpec]).ensure('r1'));

    const newBin = new TextEncoder().encode('fabricated replacement bin');
    const newDat = new TextEncoder().encode('fabricated replacement dat');
    const newZip = r1Archive(newBin, newDat);
    const badSpec = makeR1Spec(newZip, newBin, newDat, { binSha256: '2'.repeat(64) });
    storage.responses.set(badSpec.sourceUrl, newZip);
    const failed = expectFailure(await serviceFor([badSpec]).ensure('r1'));
    expect(failed.code).toBe('member_hash_mismatch');
    expect(failed.message).toContain('application.bin SHA-256 mismatch');
    expect(await storage.readFile(cachePath('r1', originalSpec.version, 'application.bin'))).toEqual(
      r1BinBytes,
    );
    expect(await storage.readFile(cachePath('r1', originalSpec.version, 'application.dat'))).toEqual(
      r1DatBytes,
    );
    expect(await hiddenEntries('r1')).toEqual([]);
  });

  it('rejects zip-slip and malicious members before writing outside staging', async () => {
    const traversal = r1Archive(r1BinBytes, r1DatBytes, [
      { name: '../escape.bin', data: new TextEncoder().encode('evil') },
    ]);
    const traversalSpec = makeR1Spec(traversal, r1BinBytes, r1DatBytes);
    storage.responses.set(traversalSpec.sourceUrl, traversal);
    const traversalFailure = expectFailure(await serviceFor([traversalSpec]).ensure('r1'));
    expect(traversalFailure.code).toBe('unsafe_zip_member');
    expect(existsSync(join(tmpDir, 'escape.bin'))).toBe(false);
    expect(existsSync(join(tmpDir, 'r1', 'escape.bin'))).toBe(false);
    expect(existsSync(join(tmpDir, 'r1', traversalSpec.version))).toBe(false);
    expect(await hiddenEntries('r1')).toEqual([]);

    const symlinkZip = buildZip([
      {
        name: 'application.bin',
        data: r1BinBytes,
        externalAttrs: 0o120777 << 16,
      },
      { name: 'application.dat', data: r1DatBytes },
    ]);
    const symlinkSpec = makeR1Spec(symlinkZip, r1BinBytes, r1DatBytes);
    storage.responses.set(symlinkSpec.sourceUrl, symlinkZip);
    const symlinkFailure = expectFailure(await serviceFor([symlinkSpec]).ensure('r1'));
    expect(symlinkFailure.code).toBe('unsafe_zip_member');
    expect(await hiddenEntries('r1')).toEqual([]);
  });
});
