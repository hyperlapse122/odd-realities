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
const lynx = '@hyperlapse122/odd-realities-lynx';
const native = '@hyperlapse122/odd-realities-react-native';

function releaseFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'odd-sdk-release-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (cmd, ...args) => execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
  const read = (path) => readFileSync(join(cwd, path), 'utf8');
  const write = (path, data) => writeFileSync(join(cwd, path), data);
  const manifest = (pkg) => JSON.parse(read(`packages/${pkg}/package.json`));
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
    return Object.fromEntries(releases.map(({ name, newVersion }) => [name, newVersion]));
  }
  function plan(name, published = git('tag')) {
    write('published.txt', published);
    return JSON.parse(run('python3', 'scripts/sdk_release.py', '--tag', name, '--published', 'published.txt'));
  }

  for (const folder of ['.changeset', 'scripts', 'packages/protocol', 'packages/react-native', 'packages/lynx']) {
    mkdirSync(join(cwd, folder), { recursive: true });
  }
  for (const path of ['.changeset/config.json', 'pnpm-workspace.yaml', 'package.json', 'scripts/sdk_release.py']) {
    copyFileSync(join(root, path), join(cwd, path));
  }
  write('.gitignore', 'node_modules\n');
  symlinkSync(join(root, 'node_modules'), join(cwd, 'node_modules'), 'dir');
  for (const pkg of ['protocol', 'react-native', 'lynx']) {
    const path = `packages/${pkg}/package.json`;
    const data = JSON.parse(readFileSync(join(root, path), 'utf8'));
    data.version = '0.0.1';
    if (pkg !== 'protocol') data.peerDependencies[protocol] = '0.0.1';
    write(path, JSON.stringify(data, null, 2) + '\n');
    write(`packages/${pkg}/CHANGELOG.md`, `# ${data.name}\n\n## 0.0.1\n\n- Initial preview.\n`);
  }
  git('init', '-b', 'main');
  git('config', 'user.name', 'SDK release fixture');
  git('config', 'user.email', 'fixture@example.test');
  git('add', '.');
  const initial = git('commit-tree', git('write-tree'), '-m', 'Initial SDK preview');
  git('update-ref', 'refs/heads/main', initial);
  git('update-ref', 'refs/tags/v0.0.1', initial);
  return { changeset, changelog, git, manifest, note, plan, read, status, tag, write };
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
  sdk.tag('v2026.12.24-1');
  assert.deepEqual(sdk.plan('v2026.12.24-1'), {
    previousTag: 'v0.0.1',
    distTag: 'latest',
    prerelease: false,
    packages: {
      'react-native': { name: native, version: '0.0.2', archive: 'hyperlapse122-odd-realities-react-native-0.0.2.tgz' },
    },
  });
  sdk.git('update-ref', 'refs/tags/v2026.12.24-2', 'HEAD');
  assert.equal(sdk.plan('v2026.12.24-2', 'v0.0.1').packages['react-native'].version, '0.0.2');
  assert.throws(() => sdk.plan('v2026.12.24-2'), /No SDK package versions changed/);
  sdk.git('update-ref', '-d', 'refs/tags/v2026.12.24-2');

  sdk.note({ [protocol]: 'patch' }, 'Fix protocol decoding.');
  assert.deepEqual(sdk.status(), { [protocol]: '0.0.2', [native]: '0.0.3', [lynx]: '0.0.2' });
  sdk.changeset('version');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.0.2');
  assert.match(sdk.changelog('react-native'), /## 0\.0\.3[\s\S]*odd-realities-protocol@0\.0\.2/);
  sdk.tag('v2026.12.24-2');
  const cascade = sdk.plan('v2026.12.24-2');
  assert.equal(cascade.previousTag, 'v2026.12.24-1');
  assert.equal(cascade.packages.protocol.version, '0.0.2');
  assert.equal(cascade.packages['react-native'].version, '0.0.3');

  sdk.note({ [protocol]: 'minor', [native]: 'patch' }, 'Add protocol support and adapt React Native.');
  assert.deepEqual(sdk.status(), { [protocol]: '0.1.0', [native]: '0.0.4', [lynx]: '0.0.3' });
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
  sdk.tag('v2026.12.24-1');
  const nativePreview = sdk.plan('v2026.12.24-1');
  assert.equal(nativePreview.distTag, 'next');
  assert.equal(nativePreview.prerelease, true);
  assert.deepEqual(Object.keys(nativePreview.packages), ['react-native']);
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.0.1');

  sdk.note({ [protocol]: 'minor' }, 'Preview protocol support.');
  sdk.changeset('version');
  sdk.tag('v2026.12.24-2');
  const preview = sdk.plan('v2026.12.24-2');
  assert.equal(preview.packages.protocol.version, '0.1.0-next.0');
  assert.equal(preview.packages['react-native'].version, '0.0.2-next.1');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.1.0-next.0');
  const pre = JSON.parse(sdk.read('.changeset/pre.json'));
  sdk.write('.changeset/pre.json', 'null');
  assert.throws(() => sdk.plan('v2026.12.24-2'), /Invalid Changesets prerelease state/);
  sdk.write('.changeset/pre.json', JSON.stringify({ ...pre, tag: 'beta' }));
  assert.throws(() => sdk.plan('v2026.12.24-2'), /does not match the Changesets release state/);
  sdk.write('.changeset/pre.json', JSON.stringify(pre));

  sdk.changeset('pre', 'exit');
  assert.throws(() => sdk.plan('v2026.12.24-2'), /Run changeset version after pre exit/);
  sdk.changeset('version');
  sdk.tag('v2026.12.24-3');
  const stable = sdk.plan('v2026.12.24-3');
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
  sdk.tag('v2026.12.24-1');
  const preview = sdk.plan('v2026.12.24-1');
  assert.equal(preview.distTag, 'beta');
  assert.equal(preview.prerelease, true);
  assert.equal(preview.packages.protocol.version, '0.0.2-beta.0');
  assert.equal(sdk.manifest('react-native').peerDependencies[protocol], '0.0.2-beta.0');
});

test('Lynx can be released without publishing the other SDKs', t => {
  const sdk = releaseFixture(t);
  sdk.note({ [lynx]: 'patch' }, 'Update the Lynx host bridge.');
  sdk.changeset('version');
  sdk.tag('v2026.12.26-1');
  const plan = sdk.plan('v2026.12.26-1');
  assert.deepEqual(Object.keys(plan.packages), ['lynx']);
  assert.equal(plan.packages.lynx.version, '0.0.2');
});
