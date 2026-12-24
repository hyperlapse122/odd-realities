import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { nativeProfile, writeNativeStamp } from './native-stamp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const repoRoot = resolve(appRoot, '../..');
const profile = nativeProfile();
const args = ['build', '-p', 'even-emulator-node', '-p', 'even-emulator-cli'];
if (profile === 'release') args.push('--release');

const run = spawnSync('cargo', args, { cwd: repoRoot, stdio: 'inherit' });
if (run.status !== 0) process.exit(run.status ?? 1);

const libNames = process.platform === 'darwin'
  ? ['libeven_emulator_node.dylib']
  : process.platform === 'win32'
    ? ['even_emulator_node.dll']
    : ['libeven_emulator_node.so'];
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR) : join(repoRoot, 'target');
const source = libNames.map((name) => join(targetDir, profile, name)).find((p) => existsSync(p));
if (!source) {
  console.error(`native addon artifact not found in ${join(targetDir, profile)}`);
  process.exit(1);
}
const destinationDir = join(appRoot, 'native');
mkdirSync(destinationDir, { recursive: true });
const destination = join(destinationDir, 'even_emulator_node.node');
function installArtifact(from, to) {
  const next = `${to}.${process.pid}.tmp`;
  try {
    copyFileSync(from, next);
    renameSync(next, to);
  } finally {
    rmSync(next, { force: true });
  }
}

installArtifact(source, destination);
const cliName = process.platform === 'win32' ? 'even-emu.exe' : 'even-emu';
const cliSource = join(targetDir, profile, cliName);
installArtifact(cliSource, join(destinationDir, cliName));
writeNativeStamp([source.replace(/\.[^.]+$/, '.d'), join(targetDir, profile, 'even-emu.d')]);
console.log(`built ${destination} and ${join(destinationDir, cliName)}`);
