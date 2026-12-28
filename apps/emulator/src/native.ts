import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { EmulatorOptions } from './types.ts';
import { prebuiltTarget } from './prebuilt.ts';

export interface NativeEmulator {
  status(): unknown;
  snapshot(): unknown;
  capabilities(): unknown;
  features(): unknown;
  advance(ms: number): unknown;
  reset(device?: string): unknown;
  events(since?: number, device?: string, limit?: number): unknown;
  lastEventSeq(): number;
  inject(device: string, kind: string, payload?: unknown): unknown;
  sendWire(device: string, channel: string, data: string): unknown;
  g2Send(sid: unknown, payload?: string, flags?: number, syncId?: number, mtu?: number, channel?: string): unknown;
  g2Message(message: string, fields?: unknown, sid?: unknown, flags?: number, syncId?: number, mtu?: number, channel?: string): unknown;
  g2Service(sid: unknown, fields?: unknown, flags?: number, syncId?: number, mtu?: number, channel?: string): unknown;
  r1Send(module: unknown, cmd: unknown, sub: unknown, payload?: string, status?: number, serial?: number, variant?: string, channel?: string): unknown;
  command(method: string, params?: unknown): unknown;
  scenarioRun(scenario: unknown): unknown;
  scenarioRunFile(file: string): unknown;
  scenarios(): unknown;
  schemaMessages(): unknown;
  schemaMessage(message: string): unknown;
  screenshotPng(device?: string, scale?: number): Buffer;
  screenshot4bpp(device?: string): Buffer;
  frameCanvas(device?: string): unknown;
  files(): unknown;
  fileGet(path: string): unknown;
  filePut(path: string, data: string): unknown;
  fileDelete(path: string): unknown;
  close(): void;
}

export interface NativeEmulatorConstructor {
  new (config?: EmulatorOptions & { renodeAssets?: string }): NativeEmulator;
}

export interface NativeGattBridgeInstance {
  startup(): unknown;
  commands(): unknown;
  service(): void;
  driveClock(untilMs: number | null): number | null;
  close(): Promise<void>;
}

export interface NativeGattBridgeFactory {
  start(emulator: NativeEmulator, options?: Record<string, unknown>): NativeGattBridgeInstance;
}

const here = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(here, '..');
const localAddon = join(appRoot, 'native', 'even_emulator_node.node');
let addonPath = localAddon;
if (!existsSync(localAddon)) {
  const target = prebuiltTarget();
  if (!target) {
    throw new Error(`No emulator addon for ${process.platform}/${process.arch}. Prebuilt addons support Linux x64 glibc and macOS arm64.`);
  }
  addonPath = join(appRoot, 'prebuilds', target, 'even_emulator_node.node');
  if (!existsSync(addonPath)) {
    throw new Error(`Native addon missing at ${addonPath}. Reinstall the emulator package or run \`pnpm build:native\` in the source checkout.`);
  }
}
const require = createRequire(import.meta.url);
const nativeModule: { Emulator: NativeEmulatorConstructor; GattBridge: NativeGattBridgeFactory } = require(addonPath);
export function openNativeEmulator(options: EmulatorOptions): NativeEmulator {
  return new nativeModule.Emulator({
    ...options,
    renodeAssets: join(appRoot, 'renode_assets'),
  });
}
export const NativeGattBridge = nativeModule.GattBridge;
