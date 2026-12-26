import type { G2AppsDataStore } from '../features/g2-apps/local-engine';
import type { TextFileStorage } from '../features/health/raw-storage';
import type { ToolsSettingsStorage } from '../features/tools/storage';

export const TOOLS_SETTINGS_FILE = 'tools_settings.json';
export const G2_APPS_DATA_FILE = 'g2_apps_data.json';
export const CONNECTION_TARGET_FILE = 'connection_target.json';

/** The file calls document storage makes, on bare file names inside one directory. */
export interface DocumentFileSystem {
  exists(name: string): boolean;
  readText(name: string): Promise<string>;
  readTextSync(name: string): string;
  writeText(name: string, text: string): Promise<void>;
  writeTextSync(name: string, text: string): void;
  /** Moves `from` onto `to`, replacing `to` when it exists. */
  replace(from: string, to: string): Promise<void>;
  replaceSync(from: string, to: string): void;
  remove(name: string): void;
}

export class PersistenceError extends Error {
  constructor(file: string, action: string, cause: unknown) {
    super(`${action} ${file} failed: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'PersistenceError';
  }
}

export interface AppStorage {
  readonly health: TextFileStorage;
  readonly tools: ToolsSettingsStorage;
  /** Synchronous because G2AppsLocalEngine loads in its constructor and saves inside each mutation. */
  readonly g2Apps: G2AppsDataStore;
  /** The last connection target the user picked, as `encodeUserTarget` text. */
  readonly connection: {
    read(): Promise<string | null>;
    write(text: string): Promise<void>;
  };
}

/*
 * A write goes to `<name>.tmp`, is renamed to `<name>.ready` once complete, then replaces `<name>`.
 * The platform replace deletes the target before moving, so an app crash can leave only `<name>.ready`;
 * reads and writes promote a leftover `.ready` first. A partial `.tmp` is never read.
 * This survives the process dying mid-write, not power loss: expo-file-system has no fsync, so the
 * OS may not have flushed the new bytes to disk when the rename lands.
 */
const tmpOf = (name: string): string => `${name}.tmp`;
const readyOf = (name: string): string => `${name}.ready`;

function guard<T>(name: string, action: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    throw new PersistenceError(name, action, error);
  }
}

async function guardAsync<T>(name: string, action: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw new PersistenceError(name, action, error);
  }
}

async function promote(fs: DocumentFileSystem, name: string): Promise<void> {
  if (fs.exists(readyOf(name))) await fs.replace(readyOf(name), name);
}

function promoteSync(fs: DocumentFileSystem, name: string): void {
  if (fs.exists(readyOf(name))) fs.replaceSync(readyOf(name), name);
}

function read(fs: DocumentFileSystem, name: string): Promise<string | null> {
  return guardAsync(name, 'Reading', async () => {
    await promote(fs, name);
    return fs.exists(name) ? await fs.readText(name) : null;
  });
}

function readSync(fs: DocumentFileSystem, name: string): string | null {
  return guard(name, 'Reading', () => {
    promoteSync(fs, name);
    return fs.exists(name) ? fs.readTextSync(name) : null;
  });
}

function write(fs: DocumentFileSystem, name: string, text: string): Promise<void> {
  return guardAsync(name, 'Writing', async () => {
    await promote(fs, name);
    await fs.writeText(tmpOf(name), text);
    await fs.replace(tmpOf(name), readyOf(name));
    await fs.replace(readyOf(name), name);
  });
}

function writeSync(fs: DocumentFileSystem, name: string, text: string): void {
  guard(name, 'Writing', () => {
    promoteSync(fs, name);
    fs.writeTextSync(tmpOf(name), text);
    fs.replaceSync(tmpOf(name), readyOf(name));
    fs.replaceSync(readyOf(name), name);
  });
}

function remove(fs: DocumentFileSystem, name: string): void {
  guard(name, 'Removing', () => {
    for (const file of [readyOf(name), name, tmpOf(name)]) {
      if (fs.exists(file)) fs.remove(file);
    }
  });
}

export function createDocumentStorage(fs: DocumentFileSystem): AppStorage {
  // One chain per file: async calls on the same name share the .tmp/.ready files, so they run in order.
  const tails = new Map<string, Promise<unknown>>();
  const serialize = <T>(name: string, run: () => Promise<T>): Promise<T> => {
    const result = (tails.get(name) ?? Promise.resolve()).then(run);
    tails.set(name, result.catch(() => undefined));
    return result;
  };
  return {
    health: {
      read: (file) => serialize(file, () => read(fs, file)),
      write: (file, content) => serialize(file, () => write(fs, file, content)),
      remove: (file) => serialize(file, async () => remove(fs, file)),
    },
    tools: {
      read: () => serialize(TOOLS_SETTINGS_FILE, () => read(fs, TOOLS_SETTINGS_FILE)),
      write: (serialized) => serialize(TOOLS_SETTINGS_FILE, () => write(fs, TOOLS_SETTINGS_FILE, serialized)),
      clear: () => serialize(TOOLS_SETTINGS_FILE, async () => remove(fs, TOOLS_SETTINGS_FILE)),
    },
    // Only this synchronous pair touches G2_APPS_DATA_FILE, so its calls cannot interleave.
    g2Apps: {
      load: () => {
        const text = readSync(fs, G2_APPS_DATA_FILE);
        if (text === null) return null;
        try {
          return JSON.parse(text) as unknown;
        } catch (error) {
          throw new PersistenceError(G2_APPS_DATA_FILE, 'Parsing', error);
        }
      },
      save: (data) => writeSync(fs, G2_APPS_DATA_FILE, JSON.stringify(data)),
    },
    connection: {
      read: () => serialize(CONNECTION_TARGET_FILE, () => read(fs, CONNECTION_TARGET_FILE)),
      write: (text) => serialize(CONNECTION_TARGET_FILE, () => write(fs, CONNECTION_TARGET_FILE, text)),
    },
  };
}
