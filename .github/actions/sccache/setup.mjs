import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';

const version = 'v0.21.0';
const targets = {
  'linux-x64': ['x86_64-unknown-linux-musl', '178e37c0b0d48f8f95f72b6ea9e1f2c1327be93822dc98de36d25c851dc65c80'],
  'linux-arm64': ['aarch64-unknown-linux-musl', '3665b29aa28a6bf40eb13cbc559a0597822d3cf6c868015de1dacd8372266918'],
  'darwin-x64': ['x86_64-apple-darwin', '6147262d206bc0ab3ceff0bae4abdcbc22e9e0ff9993aea1f1d56217b84157de'],
  'darwin-arm64': ['aarch64-apple-darwin', '64d017986906adbec6cadbae46d3c43ede9ce9a330c5a79fc4f00aaa80abecb1'],
  'win32-x64': ['x86_64-pc-windows-msvc', '70c0123db19dca4599c572908846b974c4e1a24525e34a311ce2c6476504ca22'],
  'win32-arm64': ['aarch64-pc-windows-msvc', '48c797c348701e6afd1f16df28edbfb16713163c08829608b14aae40c65c7b5c'],
};

try {
  const target = targets[`${process.platform}-${process.arch}`];
  if (!target) throw new Error('unsupported runner');
  if (!process.env.ACTIONS_RESULTS_URL || !process.env.ACTIONS_RUNTIME_TOKEN) {
    throw new Error('GitHub cache service unavailable');
  }

  const [triple, checksum] = target;
  const name = `sccache-${version}-${triple}`;
  const url = `https://github.com/mozilla/sccache/releases/download/${version}/${name}.tar.gz`;
  const archive = execFileSync('curl', ['-fsSL', '--max-time', '30', url], { maxBuffer: 32 * 1024 * 1024 });
  if (createHash('sha256').update(archive).digest('hex') !== checksum) throw new Error('checksum mismatch');
  const dir = mkdtempSync(join(process.env.RUNNER_TEMP, 'sccache-'));
  const executable = process.platform === 'win32' ? 'sccache.exe' : 'sccache';
  execFileSync('tar', ['-xzf', '-', '-C', dir, `${name}/${executable}`], { input: archive });
  const binary = join(dir, name, executable);

  // Only the daemon needs the runner token. Keep its counters alive through long test suites.
  execFileSync(binary, ['--start-server'], {
    env: { ...process.env, ACTIONS_CACHE_SERVICE_V2: 'on', SCCACHE_GHA_ENABLED: 'on', SCCACHE_IDLE_TIMEOUT: '0' },
    timeout: 30000,
  });
  appendFileSync(process.env.GITHUB_ENV,
    `RUSTC_WRAPPER=${binary}\nCARGO_INCREMENTAL=0\nSCCACHE_IGNORE_SERVER_IO_ERROR=1\n`);
} catch (error) {
  console.log(`::warning::sccache disabled, compiling locally (${error.message.split('\n')[0]})`);
}
