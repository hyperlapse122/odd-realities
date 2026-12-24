// Records what the native addon was built from, so tests can refuse a stale addon.
// Cargo's dep-info file lists the cdylib's Rust sources and include_str! files. Manifests,
// Cargo.lock, and the build profile also change the binary, so they are recorded too.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const repoRoot = resolve(appRoot, '../..');
export const addonPath = join(appRoot, 'native', 'even_emulator_node.node');
export const cliPath = join(appRoot, 'native', process.platform === 'win32' ? 'even-emu.exe' : 'even-emu');
const stampPath = `${addonPath}.sources.json`;

export function nativeProfile() {
  return process.env.EMULATOR_NATIVE_PROFILE === 'release' ? 'release' : 'debug';
}

function hashFile(path) {
  return existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null;
}

function depInfoInputs(depInfoPath) {
  const text = readFileSync(depInfoPath, 'utf8');
  const firstRule = text.split('\n').find((line) => line.includes(': '));
  if (!firstRule) throw new Error(`no dependency rule in ${depInfoPath}`);
  const inputs = firstRule.slice(firstRule.indexOf(': ') + 2);
  return inputs.split(/(?<!\\) /).filter(Boolean).map((path) => path.replaceAll('\\ ', ' '));
}

function cargoManifests() {
  const metadata = JSON.parse(
    execFileSync('cargo', ['metadata', '--no-deps', '--format-version', '1'], { cwd: repoRoot, encoding: 'utf8' }),
  );
  return [
    join(metadata.workspace_root, 'Cargo.toml'),
    join(metadata.workspace_root, 'Cargo.lock'),
    ...metadata.packages.map((pkg) => pkg.manifest_path),
  ];
}

/** `depInfoPaths`: Cargo dep-info files of the addon and the `even-emu` binary built with it. */
export function writeNativeStamp(depInfoPaths) {
  const inputs = new Set([...depInfoPaths.flatMap(depInfoInputs), ...cargoManifests()].map((path) => resolve(path)));
  const sources = Object.fromEntries([...inputs].map((path) => [relative(repoRoot, path), hashFile(path)]));
  writeFileSync(stampPath, `${JSON.stringify({ profile: nativeProfile(), sources }, null, 2)}\n`);
}

/** Returns why the addon cannot be trusted, or null when it matches the current sources and profile. */
export function staleNativeReason() {
  if (!existsSync(addonPath)) return `native addon missing at ${addonPath}`;
  if (!existsSync(cliPath)) return `even-emu binary missing at ${cliPath}`;
  if (!existsSync(stampPath)) return `native addon has no source stamp at ${stampPath}`;
  const { profile, sources } = JSON.parse(readFileSync(stampPath, 'utf8'));
  if (profile !== nativeProfile()) {
    return `native addon was built with the ${profile ?? 'unknown'} profile; EMULATOR_NATIVE_PROFILE wants ${nativeProfile()}`;
  }
  const changed = Object.entries(sources)
    .filter(([path, hash]) => hashFile(join(repoRoot, path)) !== hash)
    .map(([path]) => path);
  if (changed.length === 0) return null;
  return `native addon is older than its sources; changed since build:\n  ${changed.join('\n  ')}`;
}
