import { GoMoreRawStore, type R1HealthFrameUi } from '@hyperlapse122/odd-realities-protocol';

export const RAW_TSV_FILE = 'go_more_raw.tsv';
export const RAW_EXPORT_FILE = 'go_more_raw_export.tsv';
export const READY_JSON_FILE = 'health_ready.json';
export const GOMORE_PKEY_FILE = 'gomore_pkey.txt';

/**
 * Explicit file boundary for GoMore persistence. The feature never reads a
 * platform filesystem directly; the app injects document storage and tests pass
 * MemoryTextFileStorage.
 */
export interface TextFileStorage {
  read(file: string): Promise<string | null>;
  write(file: string, content: string): Promise<void>;
  remove(file: string): Promise<void>;
}

export class MemoryTextFileStorage implements TextFileStorage {
  private readonly files = new Map<string, string>();

  async read(file: string): Promise<string | null> {
    return this.files.get(file) ?? null;
  }

  async write(file: string, content: string): Promise<void> {
    this.files.set(file, content);
  }

  async remove(file: string): Promise<void> {
    this.files.delete(file);
  }

  snapshot(): Readonly<Record<string, string>> {
    return Object.fromEntries(this.files);
  }
}

export interface RawExportResult {
  readonly file: string;
  readonly text: string;
}

/**
 * Serialized GoMore RAW repository:
 * - one mutex-like promise queue for TSV load/append/export/clear/ready JSON
 * - a clear generation guard so an in-flight initial load cannot overwrite a
 *   clear requested later or drop frames captured while loading
 * - GoMoreRawStore owns TSV formatting/parsing and the 2000-line cap.
 */
export class GoMoreRawRepository {
  private store = new GoMoreRawStore();
  private queue: Promise<void> = Promise.resolve();
  private generation = 0;
  private loaded = false;

  constructor(
    private readonly storage: TextFileStorage,
    private readonly maxLines: number = GoMoreRawStore.MAX_LINES,
    private readonly backend?: 'hardware' | 'renode' | 'unknown',
  ) {}

  private get rawFile(): string {
    return this.backend === undefined ? RAW_TSV_FILE : `go_more_raw.${this.backend}.tsv`;
  }

  private get exportFile(): string {
    return this.backend === undefined ? RAW_EXPORT_FILE : `go_more_raw_export.${this.backend}.tsv`;
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.queue.then(task, task);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  get isLoaded(): boolean {
    return this.loaded;
  }

  get rawTsv(): string {
    return this.store.rawTsv;
  }

  count(): number {
    return this.store.count();
  }

  frames(limit = 200): R1HealthFrameUi[] {
    return this.store.load(limit);
  }

  /** Runs inside the queue. Throws when the read fails, leaving the store unloaded. */
  private async loadAndMerge(): Promise<void> {
    const generationAtStart = this.generation;
    const stored = await this.storage.read(this.rawFile);
    if (generationAtStart !== this.generation) return;
    if (stored !== null && stored.trim().length > 0) {
      const loadedFrames = new GoMoreRawStore(stored).load(this.maxLines);
      const liveFrames = this.store.load(this.maxLines);
      const merged = new GoMoreRawStore();
      for (const frame of [...loadedFrames, ...liveFrames]) merged.append(frame);
      merged.load(this.maxLines);
      this.store = merged;
    }
    this.loaded = true;
  }

  async initialize(): Promise<void> {
    await this.enqueue(async () => {
      await this.loadAndMerge();
      if (this.loaded && this.store.rawTsv.length > 0) {
        await this.storage.write(this.rawFile, this.store.rawTsv);
      }
    });
  }

  /**
   * Keeps the frame in memory, then persists the whole TSV. An unloaded store
   * merges the file first so a failed initial read never truncates history;
   * if that read fails again the write is skipped and the error propagates.
   */
  async append(frame: R1HealthFrameUi): Promise<boolean> {
    const accepted = this.store.append(frame);
    if (!accepted) return false;
    await this.enqueue(async () => {
      if (!this.loaded) await this.loadAndMerge();
      if (!this.loaded) return;
      await this.storage.write(this.rawFile, this.store.rawTsv);
    });
    return true;
  }

  async exportRaw(): Promise<RawExportResult | null> {
    return await this.enqueue(async () => {
      if (!this.loaded) await this.loadAndMerge();
      const raw = this.store.exportText();
      if (raw === null) return null;
      const text = this.backend === undefined ? raw : `# Transport source: ${this.backend}\n${raw}`;
      await this.storage.write(this.exportFile, text);
      return { file: this.exportFile, text };
    });
  }

  async clear(): Promise<void> {
    this.generation += 1;
    this.store.clear();
    this.loaded = true;
    await this.enqueue(async () => {
      await this.storage.remove(this.rawFile);
      await this.storage.remove(this.exportFile);
    });
  }

  async writeReadyJson(text: string): Promise<string> {
    return await this.enqueue(async () => {
      await this.storage.write(READY_JSON_FILE, text);
      return READY_JSON_FILE;
    });
  }

  async readReadyJson(): Promise<string | null> {
    return await this.enqueue(async () => await this.storage.read(READY_JSON_FILE));
  }
}
