import type { BuildRecord } from './build-record.mjs';

export interface ActionMatrix {
  readonly entries: readonly { readonly action: string }[];
  readonly heartbeats: readonly object[];
  readonly parityCount: number;
}

export function loadMatrix(path?: string): Promise<ActionMatrix>;

export function androidBridgeRoute(serial: string, env?: Record<string, string | undefined>): { direct: boolean, port: number };

export function ensureBuild(
  platform: 'ios' | 'android' | 'node',
  buildDir: string,
  reuse: boolean,
  build?: (platform: 'ios' | 'android', buildDir: string, emulatorEnv: Readonly<Record<string, string>>) => Promise<string>,
  sourceRoot?: string,
): Promise<BuildRecord>;

export class DeviceTime {
  constructor(drive: (untilMs: number) => number, stallMs?: number);
  readonly nowMs: number;
  run(ms: number): Promise<void>;
  until<T>(timeoutMs: number, check: (last: boolean) => T | null | Promise<T | null>): Promise<T | null>;
}

export function filterActions<T extends { readonly action: string }>(
  pattern: string, entries: readonly T[], timeoutMs?: number,
): Promise<T[]>;

export class DriverChannel {
  constructor(time: DeviceTime);
  listen(): Promise<string>;
  send(command: { op: string, target?: string }): Promise<unknown>;
  close(): void;
}
