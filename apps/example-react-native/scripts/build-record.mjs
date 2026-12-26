/**
 * Decides whether a kept Release build still matches the checkout. A build is reused only when the
 * sources it was built from are the sources in the working tree now, uncommitted edits included.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Scripts that drive or check a built app. `native-evidence.mjs` is not one: it runs the prebuild,
 * xcodebuild and gradle, so its edits can change the build. A new script counts until listed here.
 */
const HARNESS_SCRIPTS = ['action-matrix', 'build-record', 'child-group', 'devices', 'emulator-bridge-fixture', 'emulator-evidence', 'locks', 'matrix-faults', 'matrix-gpui', 'matrix-parallel', 'matrix-report', 'parity', 'run-context'];

/**
 * What a Release build of the example app reads, as git pathspecs from the repository root: the
 * app, its workspace dependency, the dependency versions (lockfile and catalog), the package
 * manager pin in the root manifest, and the tool versions from mise.
 */
export const BUILD_INPUTS = [
  'apps/example-react-native',
  ':(exclude)apps/example-react-native/tests',
  ':(exclude)apps/example-react-native/e2e',
  ':(exclude)apps/example-react-native/parity',
  ':(exclude,glob)apps/example-react-native/**/README.md',
  ':(exclude)apps/example-react-native/modules/even-lc3/tests',
  ':(exclude)apps/example-react-native/modules/even-lc3/scripts',
  ...HARNESS_SCRIPTS.map((name) => `:(exclude,glob)apps/example-react-native/scripts/${name}.*`),
  'packages/react-native',
  'packages/shared',
  'scripts/build-adapter.mjs',
  'packages/protocol',
  ':(exclude)packages/protocol/tests',
  ':(exclude)packages/protocol/scripts',
  ':(exclude)packages/protocol/README.md',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'package.json',
  'mise.toml',
];

function git(repoRoot, args, env = {}) {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', env: { ...process.env, ...env }, maxBuffer: 64 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  return result.stdout;
}

/**
 * A hash of the working-tree content under `inputs`: tracked files as they are on disk, and
 * untracked files that are not ignored. It stages into a copy of the index, so the real index is
 * untouched. Rehash same-size edits even on filesystems with coarse timestamps.
 */
export function sourceFingerprint(repoRoot, inputs = BUILD_INPUTS) {
  const scratch = mkdtempSync(join(tmpdir(), 'matrix-index-'));
  try {
    const index = join(scratch, 'index');
    const realIndex = git(repoRoot, ['rev-parse', '--path-format=absolute', '--git-path', 'index']).trim();
    if (existsSync(realIndex)) copyFileSync(realIndex, index);
    const env = { GIT_INDEX_FILE: index };
    git(repoRoot, ['add', '--all', '--', ...inputs], env);
    // The copied index has a new timestamp, which can hide same-tick edits from Git's stat cache.
    git(repoRoot, ['add', '--renormalize', '--', ...inputs], env);
    return createHash('sha256').update(git(repoRoot, ['ls-files', '--stage', '--', ...inputs], env)).digest('hex');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * What a build is made from: the sources under `inputs` and the `settings` it bakes in, such as the
 * emulator bridge URL. A value that changes with every build, such as its token, stays out.
 */
export function buildFingerprint(repoRoot, settings, inputs = BUILD_INPUTS) {
  const baked = Object.fromEntries(Object.entries(settings).sort(([a], [b]) => (a < b ? -1 : 1)));
  return createHash('sha256').update(`${sourceFingerprint(repoRoot, inputs)}\n${JSON.stringify(baked)}`).digest('hex');
}

/** The build record at `recordPath` when its app exists and was built from `fingerprint`, else null. */
export function reusableBuild(recordPath, fingerprint) {
  if (!existsSync(recordPath)) return null;
  const record = JSON.parse(readFileSync(recordPath, 'utf8'));
  return record.sources === fingerprint && existsSync(record.app) ? record : null;
}
