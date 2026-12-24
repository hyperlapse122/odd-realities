import { lstat, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { FirmwareError, downloadTooLargeError } from '../../src/firmware/errors';
import type {
  CachePath,
  FirmwareCacheStorage,
  FirmwareDownloadRequest,
  FirmwareStorageEntry,
} from '../../src/firmware/types';

export type FakeDownloadResponse =
  | Uint8Array
  | Error
  | {
      readonly bytes?: Uint8Array;
      readonly error?: unknown;
      readonly chunkSize?: number;
      readonly pause?: Promise<void>;
      readonly ignoreMaxBytes?: boolean;
    };

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function abortedError(): FirmwareError {
  return new FirmwareError('aborted', 'firmware download aborted', { retryable: true });
}

function abortableWait(signal: AbortSignal, promise: Promise<void>): Promise<void> {
  if (signal.aborted) return Promise.reject(abortedError());
  return new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(abortedError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      () => {
        cleanup();
        resolve();
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

export class HostFirmwareStorage implements FirmwareCacheStorage {
  readonly rootUri: string;
  readonly requests: FirmwareDownloadRequest[] = [];
  readonly responses = new Map<string, FakeDownloadResponse>();
  downloadGate: Promise<void> | null = null;
  failMove: ((from: CachePath, to: CachePath) => boolean) | null = null;
  onChunk: ((request: FirmwareDownloadRequest, total: number) => void) | null = null;

  constructor(readonly rootDir: string) {
    this.rootUri = pathToFileURL(rootDir).href;
  }

  resolve(path: CachePath): string {
    return join(this.rootDir, ...path.segments);
  }

  uri(path: CachePath): string {
    return pathToFileURL(this.resolve(path)).href;
  }

  async entry(path: CachePath): Promise<FirmwareStorageEntry> {
    try {
      const stats = await lstat(this.resolve(path));
      if (stats.isSymbolicLink()) return { kind: 'other', size: stats.size };
      if (stats.isDirectory()) return { kind: 'directory', size: null };
      if (stats.isFile()) return { kind: 'file', size: stats.size };
      return { kind: 'other', size: null };
    } catch (error) {
      if (isMissing(error)) return { kind: 'missing', size: null };
      throw error;
    }
  }

  async makeDirectory(path: CachePath): Promise<void> {
    await mkdir(this.resolve(path), { recursive: true });
  }

  async remove(path: CachePath): Promise<void> {
    await rm(this.resolve(path), { recursive: true, force: true });
  }

  async move(from: CachePath, to: CachePath): Promise<void> {
    const source = await this.entry(from);
    if (source.kind === 'missing') throw new Error('source does not exist');
    const destination = await this.entry(to);
    if (destination.kind !== 'missing') throw new Error('destination already exists');
    if (this.failMove !== null && this.failMove(from, to)) {
      throw new Error('simulated move failure');
    }
    await rename(this.resolve(from), this.resolve(to));
  }

  async readFile(path: CachePath): Promise<Uint8Array> {
    const buffer = await readFile(this.resolve(path));
    return new Uint8Array(buffer);
  }

  async writeFile(path: CachePath, bytes: Uint8Array): Promise<void> {
    await writeFile(this.resolve(path), bytes);
  }

  async download(request: FirmwareDownloadRequest): Promise<void> {
    this.requests.push(request);
    try {
      if (request.signal.aborted) throw abortedError();
      if (this.downloadGate !== null) {
        await abortableWait(request.signal, this.downloadGate);
      }
      const raw = this.responses.get(request.url);
      if (raw === undefined) {
        throw new FirmwareError('http_status', 'HTTP 404', { retryable: false });
      }
      if (raw instanceof Error) throw raw;
      const response = raw instanceof Uint8Array ? { bytes: raw } : raw;
      const bytes = response.bytes;
      if (bytes !== undefined) {
        const full = this.resolve(request.destination);
        await mkdir(dirname(full), { recursive: true });
        const handle = await open(full, 'w');
        try {
          const chunkSize = response.chunkSize ?? 9;
          let total = 0;
          let chunksWritten = 0;
          for (let offset = 0; offset < bytes.length; offset += chunkSize) {
            if (request.signal.aborted) throw abortedError();
            const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize));
            total += chunk.length;
            if (total > request.maxBytes && response.ignoreMaxBytes !== true) {
              throw downloadTooLargeError(request.url, request.maxBytes);
            }
            await handle.write(chunk);
            chunksWritten += 1;
            this.onChunk?.(request, total);
            if (chunksWritten === 1 && response.pause !== undefined) {
              await abortableWait(request.signal, response.pause);
            }
          }
        } finally {
          await handle.close();
        }
      }
      if (request.signal.aborted) throw abortedError();
      if (response.error !== undefined) throw response.error;
    } catch (error) {
      if (request.signal.aborted) throw abortedError();
      throw error;
    }
  }
}
