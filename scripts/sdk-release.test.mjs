import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const root = join(import.meta.dirname, '..');
const bin = createRequire(import.meta.url).resolve('@changesets/cli/bin.js');
const protocol = '@hyperlapse122/odd-realities-protocol';
const native = '@hyperlapse122/odd-realities-react-native';
const emulator = '@hyperlapse122/odd-realities-emulator';

function releaseFixture(t, { legacyEmulator = false, legacyLc3 = false } = {}) {
  const cwd = mkdtempSync(join(tmpdir(), 'odd-sdk-release-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const read = (path) => readFileSync(join(cwd, path), 'utf8');
  const write = (path, data) => writeFileSync(join(cwd, path), data);
  const manifest = (pkg) => JSON.parse(read(`${pkg === 'emulator' ? 'apps' : 'packages'}/${pkg}/package.json`));
  const changelog = (pkg) => read(`packages/${pkg}/CHANGELOG.md`);
  const git = (...args) => run('git', ...args);
  const changeset = (...args) => run(process.execPath, bin, ...args);
  function tag(name) {
    const parent = git('rev-parse', 'HEAD');
    git('add', '.');
    const commit = git('commit-tree', git('write-tree'), '-p', parent, '-m', name);
    git('update-ref', 'refs/heads/main', commit);
    git('update-ref', `refs/tags/${name}`, commit);
  }
  function note(bumps, summary) {
    const rows = Object.entries(bumps).map(([name, bump]) => `"${name}": ${bump}`);
    write('.changeset/test-release.md', `---\n${rows.join('\n')}\n---\n\n${summary}\n`);
  }
  function status() {
    changeset('status', '--output', join(cwd, '.git', 'plan.json'));
    const { releases } = JSON.parse(read('.git/plan.json'));
    return Object.fromEntries(releases
      .filter(({ type }) => type !== 'none')
      .map(({ name, newVersion }) => [name, newVersion]));
  }
  function plan(name, published = git('tag')) {
    write('published.txt', published);
    return JSON.parse(run('python3', 'scripts/sdk_release.py', '--tag', name, '--published', 'published.txt'));
  }

  for (const folder of ['.changeset', 'scripts', 'packages/protocol', 'packages/react-native', 'packages/lc3', 'apps/emulator']) {
    mkdirSync(join(cwd, folder), { recursive: true });
  }
  for (const path of ['.changeset/config.json', 'pnpm-workspace.yaml', 'package.json', 'scripts/sdk_release.py']) {
    copyFileSync(join(root, path), join(cwd, path));
  }
  write('.gitignore', 'node_modules\n');
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'dir');
  for (const pkg of ['protocol', 'react-native']) {
    const path = `packages/${pkg}/package.json`;
    const data = JSON.parse(readFileSync(join(root, path), 'utf8'));
    data.version = '0.0.1';
    if (pkg !== 'protocol') data.peerDependencies[protocol] = '0.0.1';
    write(path, JSON.stringify(data, null, 2) + '\n');
    write(`packages/${pkg}/CHANGELOG.md`, `# ${data.name}\n\n## 0.0.1\n\n- Initial preview.\n`);
  }
  if (!legacyLc3) write('packages/lc3/package.json', JSON.stringify({ name: '@hyperlapse122/odd-realities-lc3', version: '0.0.1' }));
  const emulatorPath = 'apps/emulator/package.json';
  const emulatorManifest = JSON.parse(readFileSync(join(root, emulatorPath), 'utf8'));
  emulatorManifest.version = '0.0.1';
  write(emulatorPath, JSON.stringify(legacyEmulator
    ? { ...emulatorManifest, name: '@odd-realities/emulator', private: true }
    : emulatorManifest));
  git('init', '-b', 'main');
  git('config', 'user.name', 'SDK release fixture');
  git('config', 'user.email', 'fixture@example.test');
  git('add', '.');
  const initial = git('commit-tree', git('write-tree'), '-m', 'Initial SDK preview');
  git('update-ref', 'refs/heads/main', initial);
  git('update-ref', 'refs/tags/v0.0.1', initial);
  return { changeset, changelog, emulatorManifest, emulatorPath, git, manifest, note, plan, read, status, tag, write };
}

test('Changesets versions React Native alone, cascades the exact peer, and accepts different bumps', (t) => {
  const sdk = releaseFixture(t);
  const originalProtocol = sdk.changelog('protocol');
  sdk.note({ [native]: 'patch' }, 'Fix React Native discovery.');
  assert.deepEqual(sdk.status(), { [native]: '0.0.2' });
  sdk.changeset('version');
  assert.equal(sdk.manifest('protocol').version, '0.0.1');
  assert.equal(sdk.changelog('protocol'), originalProtocol);
  assert.match(sdk.changelog('react-native'), /## 0\.0\.2[\s\S]*Fix React Native discovery/);
  sdk.tag('v0.0.2');
  assert.deepEqual(sdk.plan('v0.0.2'), {
    previousTag: 'v0.0.1',
    distTag: 'latest',
    prerelease: false,
    packages: {
      'react-native': {
        name: native, version: '0.0.2', directory: 'packages/react-native',
        archive: 'hyperlapse122-odd-realities-react-native-0.0.2.tgz',
      },
    },
  });
  sdk.git('update-ref', 'refs/tags/v0.0.3', 'HEAD');
  assert.equal(sdk.plan('v0.0.3', 'v0.0.1').packages['react-native'].version, '0.0.2');
  assert.throws(() => sdk.plan('v0.0.3'), /No SDK package versions changed/);
  sdk.git('update-ref', '-d', 'refs/tags/v0.0.3');

  sdk.note({ [protocol]: 'patch' }, 'Fix protocol decoding.');
  assert.deepEqual(sdk.status(), {
    [protocol]: '0.0.2', [native]: '0.0.3', [emulator]: '0.0.2',
  });
  sdk.changeset('version');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.0.2');
  assert.match(sdk.changelog('react-native'), /## 0\.0\.3[\s\S]*odd-realities-protocol@0\.0\.2/);
  sdk.tag('v0.0.3');
  const cascade = sdk.plan('v0.0.3');
  assert.equal(cascade.previousTag, 'v0.0.2');
  assert.equal(cascade.packages.protocol.version, '0.0.2');
  assert.equal(cascade.packages['react-native'].version, '0.0.3');
  assert.equal(cascade.packages.emulator.version, '0.0.2');

  sdk.note({ [protocol]: 'minor', [native]: 'patch' }, 'Add protocol support and adapt React Native.');
  assert.deepEqual(sdk.status(), {
    [protocol]: '0.1.0', [native]: '0.0.4', [emulator]: '0.0.3',
  });
  sdk.changeset('version');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.1.0');
  for (const [pkg, version] of [['protocol', '0.1.0'], ['react-native', '0.0.4']]) {
    assert.ok(sdk.changelog(pkg).includes(`## ${version}\n`));
    assert.match(sdk.changelog(pkg), /Add protocol support and adapt React Native/);
  }
});

test('Changesets controls the prerelease tag, peer pin, and exit to stable', (t) => {
  const sdk = releaseFixture(t);
  sdk.note({ [native]: 'patch' }, 'Preview React Native discovery.');
  sdk.changeset('pre', 'enter', 'next');
  assert.deepEqual(sdk.status(), { [native]: '0.0.2-next.0' });
  sdk.changeset('version');
  sdk.tag('v0.1.0-next.0');
  const nativePreview = sdk.plan('v0.1.0-next.0');
  assert.equal(nativePreview.distTag, 'next');
  assert.equal(nativePreview.prerelease, true);
  assert.deepEqual(Object.keys(nativePreview.packages), ['react-native']);
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.0.1');

  sdk.note({ [protocol]: 'minor' }, 'Preview protocol support.');
  sdk.changeset('version');
  sdk.tag('v0.1.0-next.1');
  const preview = sdk.plan('v0.1.0-next.1');
  assert.equal(preview.packages.protocol.version, '0.1.0-next.0');
  assert.equal(preview.packages['react-native'].version, '0.0.2-next.1');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.1.0-next.0');
  const pre = JSON.parse(sdk.read('.changeset/pre.json'));
  sdk.write('.changeset/pre.json', 'null');
  assert.throws(() => sdk.plan('v0.1.0-next.1'), /Invalid Changesets prerelease state/);
  sdk.write('.changeset/pre.json', JSON.stringify({ ...pre, tag: 'beta' }));
  assert.throws(() => sdk.plan('v0.1.0-next.1'), /does not match the Changesets release state/);
  sdk.write('.changeset/pre.json', JSON.stringify(pre));

  sdk.changeset('pre', 'exit');
  assert.throws(() => sdk.plan('v0.1.0-next.1'), /Run changeset version after pre exit/);
  sdk.changeset('version');
  sdk.tag('v0.1.0');
  const stable = sdk.plan('v0.1.0');
  assert.equal(stable.distTag, 'latest');
  assert.equal(stable.prerelease, false);
  assert.equal(stable.packages.protocol.version, '0.1.0');
  assert.equal(stable.packages['react-native'].version, '0.0.2');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.1.0');
});

test('A custom Changesets prerelease tag drives both release settings', (t) => {
  const sdk = releaseFixture(t);
  sdk.note({ [protocol]: 'patch' }, 'Preview protocol decoding.');
  sdk.changeset('pre', 'enter', 'beta');
  sdk.changeset('version');
  sdk.tag('v0.0.2-beta.0');
  const preview = sdk.plan('v0.0.2-beta.0');
  assert.equal(preview.distTag, 'beta');
  assert.equal(preview.prerelease, true);
  assert.equal(preview.packages.protocol.version, '0.0.2-beta.0');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.0.2-beta.0');
});

test('The first public emulator preview versions and releases independently from the SDKs', t => {
  const sdk = releaseFixture(t, { legacyEmulator: true });
  sdk.changeset('pre', 'enter', 'next');
  sdk.write(sdk.emulatorPath, JSON.stringify(sdk.emulatorManifest));
  sdk.note({ [emulator]: 'patch' }, 'Publish the headless emulator.');
  assert.deepEqual(sdk.status(), { [emulator]: '0.0.2-next.0' });
  sdk.changeset('version');
  assert.equal(sdk.manifest('emulator').dependencies[protocol], 'workspace:^');
  assert.equal(sdk.manifest('protocol').version, '0.0.1');
  sdk.tag('v0.0.2-next.0');
  assert.deepEqual(sdk.plan('v0.0.2-next.0'), {
    previousTag: 'v0.0.1',
    distTag: 'next',
    prerelease: true,
    packages: {
      emulator: {
        name: emulator, version: '0.0.2-next.0', directory: 'apps/emulator',
        archive: 'hyperlapse122-odd-realities-emulator-0.0.2-next.0.tgz',
      },
    },
  });

  sdk.note({ [emulator]: 'patch' }, 'Update the emulator bridge.');
  sdk.changeset('version');
  sdk.tag('v0.0.2-next.1');
  assert.deepEqual(Object.keys(sdk.plan('v0.0.2-next.1').packages), ['emulator']);
  assert.equal(sdk.manifest('emulator').version, '0.0.2-next.1');
});

test('The first LC3 preview is selected when the previous tag predates the decoder package', t => {
  const sdk = releaseFixture(t, { legacyLc3: true });
  const name = '@hyperlapse122/odd-realities-lc3';
  sdk.write('packages/lc3/package.json', JSON.stringify({ name, version: '0.0.0' }));
  sdk.changeset('pre', 'enter', 'next');
  sdk.note({ [name]: 'minor' }, 'Publish the Expo decoder.');
  sdk.changeset('version');
  sdk.tag('v0.1.0-next.1');
  assert.deepEqual(sdk.plan('v0.1.0-next.1').packages, {
    lc3: {
      name, version: '0.1.0-next.0', directory: 'packages/lc3',
      archive: 'hyperlapse122-odd-realities-lc3-0.1.0-next.0.tgz',
    },
  });
});

test('Release tags require SemVer and reject calendar versions as baselines', t => {
  const sdk = releaseFixture(t);
  sdk.note({ [native]: 'patch' }, 'Update the native adapter.');
  sdk.changeset('version');
  for (const tag of ['v2026.12.28-1', 'v2026.12.28', 'v2026.1.2-next.0', 'v1.02.3',
    'v1.2.3-next.01', 'v1.2.3-alpha_1', 'v1.2.3-01', 'v1.2.3+', '1.2.3']) {
    sdk.tag(tag);
    assert.throws(() => sdk.plan(tag), /v-prefixed SemVer tag/);
  }
  sdk.tag('v0.1.0-rc.1+build.007');
  assert.equal(sdk.plan('v0.1.0-rc.1+build.007').previousTag, 'v0.0.1');
});
