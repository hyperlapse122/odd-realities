import { fetch as expoFetch } from 'expo/fetch';
import { Directory, File, FileMode, Paths } from 'expo-file-system';

import {
  FirmwareError,
  downloadTooLargeError,
  redactFirmwareText,
  redactUrlForDisplay,
  requireFirmwareUrl,
} from './errors';
import {
  DEFAULT_FIRMWARE_CACHE_SEGMENTS,
  type CachePath,
  type FirmwareCacheStorage,
  type FirmwareDownloadRequest,
  type FirmwareStorageEntry,
} from './types';

const MAX_REDIRECTS = 5;

function abortedError(): FirmwareError {
  return new FirmwareError('aborted', 'firmware download aborted', { retryable: true });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function resolveDirectory(root: Directory, path: CachePath): Directory {
  return path.segments.length === 0 ? root : new Directory(root, ...path.segments);
}

function resolveFile(root: Directory, path: CachePath): File {
  return new File(root, ...path.segments);
}

async function entryFor(root: Directory, path: CachePath): Promise<FirmwareStorageEntry> {
  const file = resolveFile(root, path);
  const info = Paths.info(file.uri);
  if (!info.exists) return { kind: 'missing', size: null };
  if (info.isDirectory === true) return { kind: 'directory', size: null };
  if (info.isDirectory === false) return { kind: 'file', size: file.size };
  return { kind: 'other', size: null };
}

async function streamHttpsDownload(
  url: string,
  maxBytes: number,
  signal: AbortSignal,
  writeChunk: (chunk: Uint8Array) => Promise<void>,
): Promise<void> {
  let currentUrl = requireFirmwareUrl(url);
  for (let redirectCount = 0; redirectCount <= MAX_REDIRECTS; redirectCount += 1) {
    if (signal.aborted) throw abortedError();
    let response: Awaited<ReturnType<typeof expoFetch>>;
    try {
      response = await expoFetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal,
        headers: { Accept: 'application/octet-stream' },
      });
    } catch (error) {
      if (signal.aborted) throw abortedError();
      throw new FirmwareError(
        'download_failed',
        `failed to download ${redactUrlForDisplay(currentUrl)}: ${redactFirmwareText(errorMessage(error))}`,
        { retryable: true },
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancellation cleanup for an unread redirect body.
      }
      if (location === null) {
        throw new FirmwareError('http_status', `HTTP ${response.status}`, { retryable: false });
      }
      if (redirectCount === MAX_REDIRECTS) {
        throw new FirmwareError('download_failed', 'too many firmware download redirects', {
          retryable: false,
        });
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        throw new FirmwareError(
          'invalid_url',
          `non-HTTPS URL rejected: ${redactUrlForDisplay(location)}`,
          { retryable: false },
        );
      }
      currentUrl = requireFirmwareUrl(nextUrl);
      continue;
    }

    if (response.status < 200 || response.status >= 300) {
      try {
        await response.body?.cancel();
      } catch {
        // Ignore cancellation cleanup for an unread error body.
      }
      throw new FirmwareError('http_status', `HTTP ${response.status}`, {
        retryable: response.status >= 500 || response.status === 429 || response.status === 408,
      });
    }

    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader !== null && /^\d+$/.test(contentLengthHeader.trim())) {
      const contentLength = Number(contentLengthHeader.trim());
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        try {
          await response.body?.cancel();
        } catch {
          // Ignore cancellation cleanup for an oversized body.
        }
        throw downloadTooLargeError(currentUrl, maxBytes);
      }
    }

    const body = response.body;
    if (body === null) {
      throw new FirmwareError(
        'download_failed',
        `failed to download ${redactUrlForDisplay(currentUrl)}: empty response body`,
        { retryable: true },
      );
    }
    const reader = body.getReader();
    let total = 0;
    try {
      while (true) {
        if (signal.aborted) throw abortedError();
        const { done, value } = await reader.read();
        if (done) break;
        if (value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // Ignore cancellation cleanup after an oversized chunk.
          }
          throw downloadTooLargeError(currentUrl, maxBytes);
        }
        await writeChunk(value);
      }
    } catch (error) {
      try {
        await reader.cancel();
      } catch {
        // Ignore cancellation cleanup after a failed chunk read.
      }
      if (signal.aborted) throw abortedError();
      if (error instanceof FirmwareError) throw error;
      throw new FirmwareError(
        'download_failed',
        `failed to download ${redactUrlForDisplay(currentUrl)}: ${redactFirmwareText(errorMessage(error))}`,
        { retryable: true },
      );
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // The reader may already be released after cancellation.
      }
    }
    return;
  }
  throw new FirmwareError('download_failed', 'too many firmware download redirects', {
    retryable: false,
  });
}

async function downloadFile(
  root: Directory,
  request: FirmwareDownloadRequest,
): Promise<void> {
  const file = resolveFile(root, request.destination);
  try {
    file.create({ intermediates: true, overwrite: true });
    const handle = file.open(FileMode.WriteOnly);
    try {
      await streamHttpsDownload(request.url, request.maxBytes, request.signal, async (chunk) => {
        await handle.writeBytes(chunk);
      });
    } finally {
      handle.close();
    }
  } catch (error) {
    if (request.signal.aborted) throw abortedError();
    if (error instanceof FirmwareError) throw error;
    throw new FirmwareError(
      'download_failed',
      `failed to download ${redactUrlForDisplay(request.url)}: ${redactFirmwareText(errorMessage(error))}`,
      { retryable: true },
    );
  }
}

export function createExpoFirmwareStorage(
  root: Directory = new Directory(Paths.cache, ...DEFAULT_FIRMWARE_CACHE_SEGMENTS),
): FirmwareCacheStorage {
  return {
    rootUri: root.uri,

    uri(path: CachePath): string {
      return path.segments.length === 0 ? root.uri : resolveFile(root, path).uri;
    },

    entry(path: CachePath): Promise<FirmwareStorageEntry> {
      return entryFor(root, path);
    },

    async makeDirectory(path: CachePath): Promise<void> {
      resolveDirectory(root, path).create({ intermediates: true, idempotent: true });
    },

    async remove(path: CachePath): Promise<void> {
      const entry = await entryFor(root, path);
      if (entry.kind === 'missing') return;
      if (entry.kind === 'directory') {
        resolveDirectory(root, path).delete();
      } else {
        resolveFile(root, path).delete();
      }
    },

    async move(from: CachePath, to: CachePath): Promise<void> {
      const source = await entryFor(root, from);
      if (source.kind === 'missing') {
        throw new FirmwareError('storage_error', 'firmware cache source does not exist');
      }
      const destination = await entryFor(root, to);
      if (destination.kind !== 'missing') {
        throw new FirmwareError('storage_error', 'firmware cache destination already exists');
      }
      if (source.kind === 'directory') {
        await resolveDirectory(root, from).move(resolveDirectory(root, to), { overwrite: false });
      } else {
        await resolveFile(root, from).move(resolveFile(root, to), { overwrite: false });
      }
    },

    async readFile(path: CachePath): Promise<Uint8Array> {
      return await resolveFile(root, path).bytes();
    },

    async writeFile(path: CachePath, bytes: Uint8Array): Promise<void> {
      await resolveFile(root, path).write(bytes);
    },

    download(request: FirmwareDownloadRequest): Promise<void> {
      return downloadFile(root, request);
    },
  };
}

/** FirmwareFileReader for the `file://` uris that `ensure` returns. */
export function readFirmwareFile(uri: string): Promise<Uint8Array> {
  return new File(uri).bytes();
}
