import { sha256Hex } from '@hyperlapse122/odd-realities-protocol';
import { decodeBase64 } from '@hyperlapse122/odd-realities-lynx/transport';
import { FIRMWARE_G2_SPEC, FIRMWARE_R1_SPEC } from './shared/src/firmware/specs';
import { extractZipMembers } from './shared/src/firmware/zip';
import type { AppFeatureDeps } from './shared/src/features/app-features';

interface FilesModule {
  call(method: string, argument: string, callback: (response: string) => void): void;
}

type StoragePorts = Pick<AppFeatureDeps, 'storage' | 'firmwareCache'>;

export async function createPorts(): Promise<StoragePorts> {
  const native = NativeModules.ExampleFiles as FilesModule | undefined;
  if (!native) throw new Error('ExampleFiles native module is not registered');
  const call = <T>(method: string, args: unknown): Promise<T> => new Promise((resolve, reject) => {
    native.call(method, JSON.stringify(args), response => {
      try {
        const result = JSON.parse(response) as { value?: T; error?: string };
        if (result.error) reject(new Error(result.error));
        else resolve(result.value as T);
      } catch (error) { reject(error); }
    });
  });
  const files = await call<Record<string, string>>('all', []);
  let writes = Promise.resolve();
  let failure: Error | null = null;
  function check() { if (failure) throw failure; }
  function write(name: string, text: string | null): Promise<void> {
    const operation = writes.then(() => call<void>('write', [name, text]));
    writes = operation.catch(error => { failure = error instanceof Error ? error : new Error(String(error)); });
    return operation.then(() => { if (text === null) delete files[name]; else files[name] = text; });
  }
  async function read(name: string) { await writes; check(); return files[name] ?? null; }
  const toolsFile = 'tools_settings.json';
  const appsFile = 'g2_apps_data.json';
  const connectionFile = 'connection_target.json';
  const storage: StoragePorts['storage'] = {
    health: { read, write, remove: name => write(name, null) },
    tools: { read: () => read(toolsFile), write: text => write(toolsFile, text), clear: () => write(toolsFile, null) },
    g2Apps: {
      load() { check(); return files[appsFile] === undefined ? null : JSON.parse(files[appsFile]); },
      save(data) { check(); const text = JSON.stringify(data); files[appsFile] = text; void write(appsFile, text).catch(() => {}); },
    },
    connection: { read: () => read(connectionFile), write: text => write(connectionFile, text) },
  };
  async function firmware(spec: typeof FIRMWARE_G2_SPEC | typeof FIRMWARE_R1_SPEC, version: string, signal?: AbortSignal) {
    if (spec.version !== version) throw new Error('Unsupported firmware version');
    if (signal?.aborted) throw new Error('Firmware request aborted');
    const encoded = await call<string>('firmware', [spec.device, spec.sourceUrl, spec.sourceSize]);
    if (signal?.aborted) throw new Error('Firmware request aborted');
    const bytes = decodeBase64(encoded);
    if (bytes.length !== spec.sourceSize || sha256Hex(bytes) !== spec.sourceSha256) throw new Error('Firmware source verification failed');
    return bytes;
  }
  const firmwareCache: StoragePorts['firmwareCache'] = {
    async readG2Bundle(version, signal) {
      try { return { status: 'hit', value: await firmware(FIRMWARE_G2_SPEC, version, signal) }; }
      catch (error) { return { status: 'error', message: error instanceof Error ? error.message : String(error) }; }
    },
    async readR1Package(version, signal) {
      try {
        const spec = FIRMWARE_R1_SPEC;
        const bytes = await firmware(spec, version, signal);
        const entries = extractZipMembers(bytes, spec.artifacts.map(item => ({
          name: item.name, member: item.member, expectedSize: item.size, expectedSha256: item.sha256,
        })));
        const dat = entries.get('application.dat');
        const bin = entries.get('application.bin');
        if (!dat || !bin) throw new Error('Firmware package is incomplete');
        return { status: 'hit', value: { dat, bin } };
      } catch (error) { return { status: 'error', message: error instanceof Error ? error.message : String(error) }; }
    },
  };
  return { storage, firmwareCache };
}
