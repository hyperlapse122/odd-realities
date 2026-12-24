import { afterEach, describe, expect, it } from 'vitest';

import {
  createDocumentStorage,
  G2_APPS_DATA_FILE,
  PersistenceError,
  TOOLS_SETTINGS_FILE,
} from '../../src/storage/document-storage';
import { TestAppsHost } from '../features/g2-apps/test-host';
import { createHarness } from '../features/tools/harness';
import { FakeDocumentFileSystem } from './fake-document-file-system';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe('document storage', () => {
  it('reads a missing file as absent', async () => {
    const storage = createDocumentStorage(new FakeDocumentFileSystem());
    expect(await storage.health.read('go_more_raw.tsv')).toBeNull();
    expect(await storage.tools.read()).toBeNull();
    expect(storage.g2Apps.load()).toBeNull();
  });

  it('replaces content and leaves no temporary files', async () => {
    const fs = new FakeDocumentFileSystem();
    const storage = createDocumentStorage(fs);
    await storage.health.write('health_ready.json', 'old');
    await storage.health.write('health_ready.json', 'new');
    storage.g2Apps.save({ version: 1, notes: [], quicklist: [] });
    expect(await storage.health.read('health_ready.json')).toBe('new');
    expect([...fs.files.keys()].sort()).toEqual([G2_APPS_DATA_FILE, 'health_ready.json']);
  });

  it.each([
    ['write', `${TOOLS_SETTINGS_FILE}.tmp`],
    ['replace', `${TOOLS_SETTINGS_FILE}.ready`],
  ] as const)('keeps the old content when the %s step fails', async (operation, name) => {
    const fs = new FakeDocumentFileSystem();
    const storage = createDocumentStorage(fs);
    await storage.tools.write('old');
    fs.failOnce(operation, name);
    await expect(storage.tools.write('new')).rejects.toBeInstanceOf(PersistenceError);
    expect(await storage.tools.read()).toBe('old');
  });

  it('recovers a complete write interrupted after the target was deleted', async () => {
    const fs = new FakeDocumentFileSystem();
    const storage = createDocumentStorage(fs);
    storage.g2Apps.save({ version: 1, notes: [], quicklist: [] });
    fs.failOnce('replace', G2_APPS_DATA_FILE);
    const saved = { version: 1, notes: [{ id: '7', title: 't', body: 'b' }], quicklist: [] } as const;
    expect(() => storage.g2Apps.save(saved)).toThrow(PersistenceError);
    expect(fs.exists(G2_APPS_DATA_FILE)).toBe(false);
    expect(storage.g2Apps.load()).toEqual(saved);
  });

  it('surfaces read failures and corrupt JSON as persistence errors', async () => {
    const fs = new FakeDocumentFileSystem();
    const storage = createDocumentStorage(fs);
    await storage.health.write('gomore_pkey.txt', 'key');
    fs.failOnce('read', 'gomore_pkey.txt');
    await expect(storage.health.read('gomore_pkey.txt')).rejects.toThrow('Reading gomore_pkey.txt failed');
    fs.files.set(G2_APPS_DATA_FILE, '{"version":1,');
    expect(() => storage.g2Apps.load()).toThrow(`Parsing ${G2_APPS_DATA_FILE} failed`);
  });

  it('runs concurrent calls on one file in call order', async () => {
    const fs = new FakeDocumentFileSystem();
    fs.yieldOnAsync = true;
    const storage = createDocumentStorage(fs);
    await storage.tools.write('old');
    const results = await Promise.allSettled([
      storage.tools.write('A'),
      storage.tools.write('B'),
      storage.tools.read(),
      storage.tools.clear(),
      storage.tools.read(),
    ]);
    expect(results).toEqual([
      { status: 'fulfilled', value: undefined },
      { status: 'fulfilled', value: undefined },
      { status: 'fulfilled', value: 'B' },
      { status: 'fulfilled', value: undefined },
      { status: 'fulfilled', value: null },
    ]);
    await storage.tools.write('C');
    expect([...fs.files]).toEqual([[TOOLS_SETTINGS_FILE, 'C']]);
  });

  it('removes the file and any interrupted write', async () => {
    const fs = new FakeDocumentFileSystem();
    const storage = createDocumentStorage(fs);
    await storage.tools.write('a');
    fs.failOnce('replace', TOOLS_SETTINGS_FILE);
    await expect(storage.tools.write('b')).rejects.toBeInstanceOf(PersistenceError);
    await storage.tools.clear();
    expect(fs.files.size).toBe(0);
    expect(await storage.tools.read()).toBeNull();
  });
});

describe('features restore their state from document storage after a restart', () => {
  it('Tools', async () => {
    const fs = new FakeDocumentFileSystem();
    const start = async () => {
      const harness = createHarness({ featureOptions: { storage: createDocumentStorage(fs).tools } });
      cleanups.push(() => harness.dispose());
      await harness.feature.load();
      return harness;
    };
    const first = await start();
    await first.feature.actions.mockAddNote('Kept', 'across restarts');
    await first.feature.core.flushPersistence();
    await first.dispose();

    const second = await start();
    expect(second.state().storageStatus).toBe('loaded');
    expect(second.state().notes[0]).toMatchObject({ title: 'Kept', body: 'across restarts' });
  });

  it('Tools reports a failed write through its storage status', async () => {
    const fs = new FakeDocumentFileSystem();
    const harness = createHarness({ featureOptions: { storage: createDocumentStorage(fs).tools } });
    cleanups.push(() => harness.dispose());
    await harness.feature.load();
    fs.failOnce('write', `${TOOLS_SETTINGS_FILE}.tmp`);
    await harness.feature.actions.mockAddNote('Lost', 'body');
    await harness.feature.core.flushPersistence();
    expect(harness.state().storageStatus).toBe('error');
    expect(harness.state().storageError).toContain(`Writing ${TOOLS_SETTINGS_FILE} failed`);
  });

  it('G2 Apps', async () => {
    const fs = new FakeDocumentFileSystem();
    const start = () => {
      const host = new TestAppsHost({ owner: { store: createDocumentStorage(fs).g2Apps } });
      cleanups.push(() => host.disposeOwner());
      return host;
    };
    const first = start();
    await first.owner.g2QuicklistAdd('Buy lenses');
    first.disposeOwner();

    const second = start();
    expect(second.owner.engine.getPersistenceError()).toBeNull();
    expect(second.owner.getState().local.quicklist.map((item) => item.text)).toContain('Buy lenses');
  });

  it('G2 Apps reports a corrupt file instead of loading it', () => {
    const fs = new FakeDocumentFileSystem();
    fs.files.set(G2_APPS_DATA_FILE, 'not json');
    const host = new TestAppsHost({ owner: { store: createDocumentStorage(fs).g2Apps } });
    cleanups.push(() => host.disposeOwner());
    expect(host.owner.engine.getPersistenceError()).toContain(`Parsing ${G2_APPS_DATA_FILE} failed`);
  });
});
