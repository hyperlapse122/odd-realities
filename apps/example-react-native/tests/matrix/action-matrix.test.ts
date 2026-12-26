import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { androidBridgeRoute, ensureBuild, loadMatrix } from '../../scripts/action-matrix.mjs';
import { decodeWireIn } from '../../scripts/emulator-evidence.mjs';

describe('native action matrix table', () => {
  it('covers every parity action once with raw evidence or a stated reason', async () => {
    const matrix = await loadMatrix();
    expect(matrix.entries).toHaveLength(matrix.parityCount);
    const bind = (entry: { action: string }) => entry.action === 'action-console-ring-bind-to-glasses';
    expect(matrix.entries.find(bind)).not.toHaveProperty('tap', false);
  });
});

describe('R1 matrix wire evidence', () => {
  it('decodes both R1 v2 wire formats and rejects a corrupted checksum', () => {
    const frame = (hex: string) => ({ seq: 42, kind: 'wire_in', data: { peer: 'r1', characteristic: 'BAE80012', hex } });
    const app = '00f9f1e725640164030000000e0c002dbb';
    const firmware = '00f532c6bf640164030000000e0c002dbb';
    const corrupt = '00f532c6be640164030000000e0c002dbb';
    expect(decodeWireIn([frame(app), frame(firmware), frame(corrupt)])).toMatchObject([
      { seq: 42, kind: 'r1', module: 1, cmd: 0, sub: 14, variant: 'app' },
      { seq: 42, kind: 'r1', module: 1, cmd: 0, sub: 14, variant: 'firmware' },
      { kind: 'undecoded', error: 'R1 CRC-32 mismatch' },
    ]);
  });
});

describe('a matrix run with --reuse-build', () => {
  let sourceRoot: string;
  let buildDir: string;
  beforeEach(() => {
    sourceRoot = mkdtempSync(join(tmpdir(), 'matrix-sources-'));
    buildDir = join(sourceRoot, 'build');
    execFileSync('git', ['init', '--quiet'], { cwd: sourceRoot });
    for (const dir of ['apps/example-react-native', 'packages/protocol', 'packages/react-native', 'packages/shared', 'scripts']) {
      mkdirSync(join(sourceRoot, dir), { recursive: true });
      writeFileSync(join(sourceRoot, dir, 'index.ts'), 'export {};');
    }
    for (const name of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'mise.toml', 'scripts/build-adapter.mjs']) {
      writeFileSync(join(sourceRoot, name), '');
    }
  });
  afterEach(() => rmSync(sourceRoot, { recursive: true, force: true }));

  it('isolates standalone emulators and keeps shared APKs on the reverse tunnel', () => {
    expect(androidBridgeRoute('emulator-5554', {})).toEqual({ direct: true, port: 47811 });
    expect(androidBridgeRoute('emulator-5558', {})).toEqual({ direct: true, port: 47815 });
    expect(androidBridgeRoute('emulator-5558', { MATRIX_BRIDGE_PORT: '49000' })).toEqual({ direct: true, port: 49000 });
    const tunnel = { direct: false, port: 47811 };
    expect(androidBridgeRoute('emulator-5558', { MATRIX_ANDROID_REVERSE: '1' })).toEqual(tunnel);
    expect(androidBridgeRoute('usb-device', {})).toEqual(tunnel);
  });

  it('embeds the selected Android bridge route', async () => {
    let url = '';
    const record = await ensureBuild('android', buildDir, false, async (_, dir, env) => {
      url = env.EVEN_EMULATOR_WS_URL!;
      const app = join(dir, 'app-release.apk');
      writeFileSync(app, 'apk');
      return app;
    }, sourceRoot);
    const route = androidBridgeRoute(process.env.ANDROID_SERIAL ?? 'emulator-5554');
    expect(record.port).toBe(route.port);
    expect(url).toBe(`ws://${route.direct ? '10.0.2.2' : '127.0.0.1'}:${route.port}/`);
  });

  it('rebuilds once the kept build is not of the current sources', async () => {
    let builds = 0;
    const build = async (_platform: string, dir: string) => {
      builds += 1;
      const app = join(dir, 'app-release.apk');
      writeFileSync(app, `apk ${builds}`);
      return app;
    };
    const first = await ensureBuild('android', buildDir, true, build, sourceRoot);
    expect(builds).toBe(1);
    expect((await ensureBuild('android', buildDir, true, build, sourceRoot)).token).toBe(first.token);
    expect(builds).toBe(1);

    const recordPath = join(buildDir, 'matrix-build.json');
    writeFileSync(recordPath, JSON.stringify({ ...JSON.parse(readFileSync(recordPath, 'utf8')), sources: 'an older checkout' }));
    expect((await ensureBuild('android', buildDir, true, build, sourceRoot)).token).not.toBe(first.token);
    expect(builds).toBe(2);
  });

  it('rebuilds the Android app once the NDK override changes', async () => {
    let builds = 0;
    const build = async (_platform: string, dir: string) => {
      builds += 1;
      const app = join(dir, 'app-release.apk');
      writeFileSync(app, `apk ${builds}`);
      return app;
    };
    const saved = process.env.ANDROID_NDK_VERSION;
    try {
      delete process.env.ANDROID_NDK_VERSION;
      await ensureBuild('android', buildDir, true, build, sourceRoot);
      process.env.ANDROID_NDK_VERSION = '27.1.12297006';
      await ensureBuild('android', buildDir, true, build, sourceRoot);
      expect(builds).toBe(2);
    } finally {
      if (saved === undefined) delete process.env.ANDROID_NDK_VERSION;
      else process.env.ANDROID_NDK_VERSION = saved;
    }
  });
});
