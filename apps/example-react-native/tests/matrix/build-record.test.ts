import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { buildFingerprint, reusableBuild, sourceFingerprint } from '../../scripts/build-record.mjs';

let repo: string;
let recordPath: string;

function write(path: string, text: string): void {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}

function git(...args: string[]): void {
  const result = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
}

/** Records a build of the repository as it is now, the way `ensureBuild` does; null leaves out its sources, as records did before. */
function recordBuild(sources: string | null = sourceFingerprint(repo)): void {
  write('build/app-release.apk', 'apk');
  const record = { port: 1, token: 't', app: join(repo, 'build/app-release.apk'), builtAt: 'then' };
  write('build/matrix-build.json', JSON.stringify(sources === null ? record : { ...record, sources }));
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'build-record-'));
  recordPath = join(repo, 'build/matrix-build.json');
  git('init', '--quiet');
  write('.gitignore', 'build/\napps/example-react-native/artifacts/\n');
  write('apps/example-react-native/App.tsx', 'export const brightness = 37;\n');
  write('apps/example-react-native/tests/app.test.ts', 'test\n');
  write('packages/react-native/index.ts', 'export {};\n');
  write('packages/shared/index.ts', 'export {};');
  write('scripts/build-adapter.mjs', 'export {};');
  write('packages/protocol/index.ts', 'export {};\n');
  write('packages/protocol/tests/codec.test.ts', 'test\n');
  write('packages/protocol/scripts/capture-kotlin-vectors.mjs', 'export {};\n');
  write('pnpm-lock.yaml', 'lockfileVersion: 9\n');
  write('pnpm-workspace.yaml', 'catalog:\n  react-native: "0.88.2"\n');
  write('package.json', '{ "packageManager": "pnpm@12.29.0" }\n');
  write('mise.toml', '[tools]\nnode = "lts"\n');
  write('apps/example-react-native/README.md', '# Example\n');
  write('apps/example-react-native/src/features/health/README.md', '# Health\n');
  write('apps/example-react-native/modules/even-lc3/tests/lc3.test.ts', 'test\n');
  write('apps/example-react-native/modules/even-lc3/scripts/verify-lc3.mjs', 'export {};\n');
  write('apps/example-react-native/scripts/native-evidence.mjs', "run('./gradlew', ['assembleRelease']);\n");
  write('apps/example-react-native/scripts/matrix-parallel.mjs', 'export {};\n');
  write('apps/example-react-native/e2e/android/smoke.py', 'pass\n');
  write('apps/example-react-native/parity/actions.json', '[]\n');
  write('apps/emulator/lib.rs', 'fn main() {}\n');
  git('add', '--all');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'base');
});

afterEach(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe('a kept Release build', () => {
  it('is reused while its sources are unchanged', () => {
    recordBuild();
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).not.toBeNull();
  });

  it('is stale once an app source is edited, committed or not', () => {
    recordBuild();
    write('apps/example-react-native/App.tsx', 'export const brightness = 38;\n');
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).toBeNull();
  });

  it('is stale once a new source file appears or a workspace dependency changes', () => {
    recordBuild();
    write('apps/example-react-native/src/new.ts', 'export {};\n');
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).toBeNull();
    recordBuild();
    write('packages/react-native/index.ts', 'export const changed = 1;\n');
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).toBeNull();
    recordBuild();
    write('packages/protocol/index.ts', 'export const changed = 1;\n');
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).toBeNull();
  });

  it('is stale once a catalog version, the root manifest or a tool version changes', () => {
    for (const [path, text] of <[string, string][]>[
      ['pnpm-workspace.yaml', 'catalog:\n  react-native: "0.88.3"\n'],
      ['package.json', '{ "packageManager": "pnpm@12.30.0" }\n'],
      ['mise.toml', '[tools]\nnode = "22"\n'],
    ]) {
      recordBuild();
      write(path, text);
      expect(reusableBuild(recordPath, sourceFingerprint(repo)), path).toBeNull();
    }
  });

  it('fingerprints this repository, where every input exists', () => {
    expect(sourceFingerprint(resolve(import.meta.dirname, '../../../..'))).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is stale once the commands that build it change', () => {
    recordBuild();
    write('apps/example-react-native/scripts/native-evidence.mjs', "run('./gradlew', ['assembleRelease', '-PndkVersion=27']);\n");
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).toBeNull();
  });

  it('is still reused after edits the app build does not read', () => {
    recordBuild();
    write('apps/emulator/lib.rs', 'fn main() { loop {} }\n');
    write('apps/example-react-native/tests/app.test.ts', 'changed\n');
    write('apps/example-react-native/artifacts/run.log', 'log\n');
    write('apps/example-react-native/README.md', '# Example app\n');
    write('apps/example-react-native/src/features/health/README.md', '# Health data\n');
    write('apps/example-react-native/modules/even-lc3/tests/lc3.test.ts', 'changed\n');
    write('apps/example-react-native/modules/even-lc3/scripts/verify-lc3.mjs', 'export const changed = 1;\n');
    write('apps/example-react-native/scripts/matrix-parallel.mjs', 'export const changed = 1;\n');
    write('apps/example-react-native/e2e/android/smoke.py', 'print(1)\n');
    write('apps/example-react-native/parity/actions.json', '[{}]\n');
    write('packages/protocol/tests/codec.test.ts', 'changed\n');
    write('packages/protocol/scripts/capture-kotlin-vectors.mjs', 'export const changed = 1;\n');
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).not.toBeNull();
  });

  it('is stale once the settings baked into it change', () => {
    const settings = { EVEN_EMULATOR_WS_URL: 'ws://127.0.0.1:47811/', EXPO_PUBLIC_EVEN_INFERENCE: 'mock' };
    recordBuild(buildFingerprint(repo, settings));
    expect(reusableBuild(recordPath, buildFingerprint(repo, { EXPO_PUBLIC_EVEN_INFERENCE: 'mock', EVEN_EMULATOR_WS_URL: 'ws://127.0.0.1:47811/' }))).not.toBeNull();
    expect(reusableBuild(recordPath, buildFingerprint(repo, { ...settings, EVEN_EMULATOR_WS_URL: 'ws://10.0.2.2:47811/' }))).toBeNull();
  });

  it('is stale when its record does not say what it was built from', () => {
    recordBuild(null);
    expect(reusableBuild(recordPath, sourceFingerprint(repo))).toBeNull();
  });

  it('leaves the real index alone', () => {
    write('apps/example-react-native/src/new.ts', 'export {};\n');
    sourceFingerprint(repo);
    const status = spawnSync('git', ['status', '--porcelain'], { cwd: repo, encoding: 'utf8' }).stdout;
    expect(status).toContain('?? apps/example-react-native/src/');
  });
});
