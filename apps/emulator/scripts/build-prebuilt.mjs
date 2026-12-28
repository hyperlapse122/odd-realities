import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prebuiltTarget } from '../src/prebuilt.ts';

const app = fileURLToPath(new URL('../', import.meta.url));
const root = resolve(app, '../..');
const target = prebuiltTarget();
if (!target) throw new Error('Prebuilt addons support Linux x64 glibc and macOS arm64.');

const rustTarget = target === 'darwin-arm64' ? 'aarch64-apple-darwin' : 'x86_64-unknown-linux-gnu';
const extension = target === 'darwin-arm64' ? 'dylib' : 'so';
execFileSync('cargo', [
  'build', '--locked', '--release', '--target', rustTarget, '-p', 'even-emulator-node',
  '--config', 'profile.release.strip="debuginfo"',
], { cwd: root, stdio: 'inherit' });

const targetDir = resolve(root, process.env.CARGO_TARGET_DIR || 'target');
const destination = resolve(app, 'prebuilds', target);
mkdirSync(destination, { recursive: true });
copyFileSync(
  resolve(targetDir, rustTarget, 'release', `libeven_emulator_node.${extension}`),
  resolve(destination, 'even_emulator_node.node'),
);
