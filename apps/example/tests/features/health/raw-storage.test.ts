import { describe, expect, it } from 'vitest';
import type { R1HealthFrameUi } from '@hyperlapse122/odd-realities-protocol';

import {
  GoMoreRawRepository,
  MemoryTextFileStorage,
  RAW_EXPORT_FILE,
  RAW_TSV_FILE,
  READY_JSON_FILE,
  type TextFileStorage,
} from '../../../src/features/health/raw-storage';

function frame(overrides: Partial<R1HealthFrameUi> = {}): R1HealthFrameUi {
  return {
    time: '2026-12-18 03:04:05',
    metric: 'heartRate',
    summary: 'heartRate/point 8B bpm=72',
    hex: '0102030405060708',
    values: { bpm: 72, state: 1 },
    epochMs: 1_700_000_000_000,
    moduleWire: 2,
    cmdWire: 1,
    subWire: 2,
    status: 0,
    ...overrides,
  };
}

describe('GoMore RAW repository and storage adapters', () => {
  it('isolates hardware, Renode and legacy frames across restarts', async () => {
    const storage = new MemoryTextFileStorage();
    const legacy = new GoMoreRawRepository(storage);
    const emulated = new GoMoreRawRepository(storage, undefined, 'renode');
    const hardware = new GoMoreRawRepository(storage, undefined, 'hardware');
    await legacy.append(frame({ values: { bpm: 50 } }));
    await emulated.append(frame({ values: { bpm: 60 } }));
    await hardware.initialize();
    expect(hardware.frames()).toEqual([]);
    await hardware.append(frame({ values: { bpm: 70 } }));
    const hardwareAfterRestart = new GoMoreRawRepository(storage, undefined, 'hardware');
    const emulatorAfterRestart = new GoMoreRawRepository(storage, undefined, 'renode');
    await hardwareAfterRestart.initialize();
    await emulatorAfterRestart.initialize();
    expect(hardwareAfterRestart.frames()[0]?.values.bpm).toBe(70);
    expect(emulatorAfterRestart.frames()[0]?.values.bpm).toBe(60);
    expect((await emulatorAfterRestart.exportRaw())?.text).toContain('# Transport source: renode');
    expect((await hardwareAfterRestart.exportRaw())?.text).toContain('# Transport source: hardware');
    expect(await storage.read(RAW_TSV_FILE)).toContain('bpm=50');
    expect(await storage.read('go_more_raw_export.renode.tsv')).toContain('bpm=60');
    expect(await storage.read('go_more_raw_export.hardware.tsv')).toContain('bpm=70');
    await hardwareAfterRestart.clear();
    expect(await storage.read('go_more_raw_export.hardware.tsv')).toBeNull();
    expect(await storage.read('go_more_raw_export.renode.tsv')).toContain('bpm=60');
    expect(await storage.read(RAW_TSV_FILE)).toContain('bpm=50');
    expect(emulatorAfterRestart.frames()[0]?.values.bpm).toBe(60);
  });

  it('persists, reloads, exports, and clears TSV through the injected memory storage', async () => {
    const storage = new MemoryTextFileStorage();
    const repository = new GoMoreRawRepository(storage);
    await repository.initialize();
    expect(await repository.append(frame())).toBe(true);
    expect(await repository.append(frame({ metric: 'temperature', values: { temperature: 3696 }, hex: '700e' }))).toBe(true);
    expect(repository.count()).toBe(2);
    expect(await storage.read(RAW_TSV_FILE)).toContain('temperature');

    const exported = await repository.exportRaw();
    expect(exported?.file).toBe(RAW_EXPORT_FILE);
    expect(exported?.text).toContain('# GoMore local RAW export');
    expect(await storage.read(RAW_EXPORT_FILE)).toContain('700e');

    const readyFile = await repository.writeReadyJson('{"ok":true}\n');
    expect(readyFile).toBe(READY_JSON_FILE);
    expect(await repository.readReadyJson()).toBe('{"ok":true}\n');

    const reloaded = new GoMoreRawRepository(storage);
    await reloaded.initialize();
    expect(reloaded.count()).toBe(2);
    expect(reloaded.frames(10).map((entry) => entry.metric)).toEqual(['heartRate', 'temperature']);
    expect(reloaded.frames(10)[1]?.epochMs).toBe(1_700_000_000_000);

    await reloaded.clear();
    expect(reloaded.count()).toBe(0);
    expect(reloaded.frames(10)).toEqual([]);
    expect(await storage.read(RAW_TSV_FILE)).toBeNull();
    expect(await storage.read(RAW_EXPORT_FILE)).toBeNull();
    expect(await storage.read(READY_JSON_FILE)).toBe('{"ok":true}\n');
  });

  it('preserves int64 epoch values through TSV formatting', async () => {
    const storage = new MemoryTextFileStorage();
    const repository = new GoMoreRawRepository(storage);
    await repository.initialize();
    const large: R1HealthFrameUi = frame({
      epochMs: 9_007_199_254_740_993n,
      values: { bpm: 2147483647, temperature: -2147483648 },
    });
    await repository.append(large);
    expect(storage.snapshot()[RAW_TSV_FILE]).toContain('9007199254740993');

    const reloaded = new GoMoreRawRepository(storage);
    await reloaded.initialize();
    const loaded = reloaded.frames(10)[0];
    expect(loaded?.epochMs).toBe(9_007_199_254_740_993n);
    expect(loaded?.values).toEqual({ bpm: 2147483647, temperature: -2147483648 });
  });

  it('merges frames captured while the initial load is in flight', async () => {
    const inner = new MemoryTextFileStorage();
    await inner.write(RAW_TSV_FILE, `${[
      '1700000000000',
      '2',
      '1',
      '2',
      '0',
      'heartRate',
      '2026-12-18 03:04:05',
      'stored frame',
      'bpm=61',
      '01',
    ].join('\t')}\n`);
    let releaseRead: (value: string | null) => void = () => {};
    const delayed: TextFileStorage = {
      read: async (file) => {
        if (file !== RAW_TSV_FILE) return await inner.read(file);
        return await new Promise<string | null>((resolve) => {
          releaseRead = resolve;
        });
      },
      write: (file, content) => inner.write(file, content),
      remove: (file) => inner.remove(file),
    };
    const repository = new GoMoreRawRepository(delayed);
    const initialize = repository.initialize();
    const append = repository.append(frame({ metric: 'live', values: { bpm: 99 } }));
    await Promise.resolve();
    releaseRead(await inner.read(RAW_TSV_FILE));
    await initialize;
    await append;
    expect(repository.count()).toBe(2);
    expect(repository.frames(10).map((entry) => entry.metric)).toEqual(['heartRate', 'live']);
    expect(await inner.read(RAW_TSV_FILE)).toContain('live');
  });

  it('keeps a clear barrier so an in-flight load cannot resurrect cleared frames', async () => {
    const inner = new MemoryTextFileStorage();
    await inner.write(RAW_TSV_FILE, '1700000000000\t2\t1\t2\t0\theartRate\tt\ts\tbpm=61\t01\n');
    let releaseRead: (value: string | null) => void = () => {};
    const delayed: TextFileStorage = {
      read: async () => await new Promise<string | null>((resolve) => {
        releaseRead = resolve;
      }),
      write: (file, content) => inner.write(file, content),
      remove: (file) => inner.remove(file),
    };
    const repository = new GoMoreRawRepository(delayed);
    const initialize = repository.initialize();
    await Promise.resolve();
    const clear = repository.clear();
    releaseRead(await inner.read(RAW_TSV_FILE));
    await initialize;
    await clear;
    expect(repository.count()).toBe(0);
    expect(repository.frames(10)).toEqual([]);
    expect(await inner.read(RAW_TSV_FILE)).toBeNull();
  });

  it('reports a storage read error from initialize without losing the caller error', async () => {
    const broken: TextFileStorage = {
      read: async () => {
        throw new Error('disk unavailable');
      },
      write: async () => {},
      remove: async () => {},
    };
    const repository = new GoMoreRawRepository(broken);
    await expect(repository.initialize()).rejects.toThrow('disk unavailable');
  });

  it('merges persisted history on the first append after a failed initial read', async () => {
    const backing = new MemoryTextFileStorage();
    const seed = new GoMoreRawRepository(backing);
    await seed.initialize();
    for (let bpm = 60; bpm < 110; bpm += 1) {
      await seed.append(frame({ values: { bpm }, epochMs: 1_700_000_000_000 + bpm }));
    }
    const failingReads = { remaining: 1 };
    const flaky: TextFileStorage = {
      read: async (file) => {
        if (failingReads.remaining > 0) {
          failingReads.remaining -= 1;
          throw new Error('EIO');
        }
        return await backing.read(file);
      },
      write: (file, content) => backing.write(file, content),
      remove: (file) => backing.remove(file),
    };
    const repository = new GoMoreRawRepository(flaky);
    await expect(repository.initialize()).rejects.toThrow('EIO');

    expect(await repository.append(frame({ values: { bpm: 200 }, epochMs: 1_700_000_000_200 }))).toBe(true);

    expect(repository.count()).toBe(51);
    const reloaded = new GoMoreRawRepository(backing);
    await reloaded.initialize();
    expect(reloaded.count()).toBe(51);
    expect(reloaded.frames(100).at(-1)?.values).toEqual({ bpm: 200 });
  });

  it('skips the TSV write and keeps the frame in memory while the store cannot be read', async () => {
    const backing = new MemoryTextFileStorage();
    const original = '1700000000000\t2\t1\t2\t0\theartRate\tt\ts\tbpm=61\t01\n';
    await backing.write(RAW_TSV_FILE, original);
    const broken: TextFileStorage = {
      read: async () => {
        throw new Error('EIO');
      },
      write: (file, content) => backing.write(file, content),
      remove: (file) => backing.remove(file),
    };
    const repository = new GoMoreRawRepository(broken);
    await expect(repository.initialize()).rejects.toThrow('EIO');

    await expect(repository.append(frame({ values: { bpm: 99 } }))).rejects.toThrow('EIO');

    expect(repository.count()).toBe(1);
    expect(await backing.read(RAW_TSV_FILE)).toBe(original);
  });
});
