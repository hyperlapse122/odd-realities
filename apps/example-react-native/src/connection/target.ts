import { parseEmulatorExtra, type EmulatorConfig, type EmulatorConfigResolution } from '../session/emulator-config';

/** Where an emulator target came from. `build` is the native-build override and is never persisted. */
export type EmulatorSource = 'mdns' | 'manual' | 'build';

export interface HardwareTarget {
  readonly kind: 'hardware';
}

export interface EmulatorTarget<S extends EmulatorSource = EmulatorSource> extends EmulatorConfig {
  readonly kind: 'emulator';
  readonly label: string;
  readonly source: S;
}

export type ConnectionTarget = HardwareTarget | EmulatorTarget;

/** A target the user can pick in the Connection screen and the app persists. */
export type UserTarget = HardwareTarget | EmulatorTarget<'mdns' | 'manual'>;

/** What a session opens on: a target, or a build override too broken to open, shown as a config error. */
export type SessionTarget = ConnectionTarget | { readonly kind: 'invalid'; readonly message: string };

export type ConnectionSelection =
  | { readonly locked: true; readonly target: SessionTarget }
  | { readonly locked: false; readonly target: UserTarget };

export const HARDWARE_TARGET: HardwareTarget = Object.freeze({ kind: 'hardware' });

/** Port the emulator bridge listens on by default; mDNS advertises the real one. */
export const DEFAULT_BRIDGE_PORT = 47811;

/**
 * Precedence: a build-time `extra.evenEmulator` locks the app to it (the native harness relies on that),
 * then the persisted user pick, then real hardware.
 */
export function selectConnection(build: EmulatorConfigResolution, persisted: UserTarget | null): ConnectionSelection {
  if (build.kind === 'error') return { locked: true, target: { kind: 'invalid', message: build.message } };
  if (build.kind === 'emulator') {
    return { locked: true, target: { kind: 'emulator', ...build.config, label: 'Build override', source: 'build' } };
  }
  return { locked: false, target: persisted ?? HARDWARE_TARGET };
}

export function targetLabel(target: SessionTarget): string {
  if (target.kind === 'hardware') return 'Real device (BLE)';
  if (target.kind === 'invalid') return 'Invalid build emulator config';
  return `Emulator · ${target.label}`;
}

declare const pairingCodeBrand: unique symbol;
/** 8-character Crockford base32 rendering of a bridge token; it is sent as the token as is. */
export type PairingCode = string & { readonly [pairingCodeBrand]: true };

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Accepts what a person types: any case, spaces or hyphens, and O/I/L for 0/1/1. */
export function parsePairingCode(input: string): PairingCode | null {
  const code = input
    .replace(/[\s-]/g, '')
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (code.length !== 8 || [...code].some((char) => !CROCKFORD.includes(char))) return null;
  return code as PairingCode;
}

const ADDRESS = /^(?:(wss?):\/\/)?(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(?::(\d{1,5}))?\/?$/;

/** Parses `host`, `host:port`, `[v6]:port`, or a `ws://` / `wss://` URL into the bridge WebSocket URL. */
export function parseBridgeAddress(input: string): string | null {
  const match = ADDRESS.exec(input.trim());
  if (match === null) return null;
  const [, scheme = 'ws', host = '', portText] = match;
  const port = portText === undefined ? DEFAULT_BRIDGE_PORT : Number(portText);
  if (port < 1 || port > 65535) return null;
  return `${scheme}://${host}:${port}/`;
}

/** Host and port of a bridge URL, for a manual target's label. */
export function bridgeHostPort(url: string): string {
  return url.replace(/^wss?:\/\//, '').replace(/\/$/, '');
}

const PERSISTED_VERSION = 1;

export function encodeUserTarget(target: UserTarget): string {
  return JSON.stringify({ v: PERSISTED_VERSION, target });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Reads the persisted pick; anything unreadable or from another version counts as no pick. */
export function decodeUserTarget(text: string | null): UserTarget | null {
  if (text === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== PERSISTED_VERSION || !isRecord(parsed.target)) return null;
  const raw = parsed.target;
  if (raw.kind === 'hardware') return HARDWARE_TARGET;
  if (raw.kind !== 'emulator') return null;
  const { label, source } = raw;
  if (typeof label !== 'string' || label.length === 0) return null;
  if (source !== 'mdns' && source !== 'manual') return null;
  const config = parseEmulatorExtra({ evenEmulator: raw });
  if (config.kind !== 'emulator') return null;
  return { kind: 'emulator', ...config.config, label, source };
}

/** Resolves the startup selection from the build extra and the persisted pick; unreadable storage means no pick. */
export async function loadConnectionSelection(
  extra: unknown,
  readPersisted: () => Promise<string | null>,
): Promise<ConnectionSelection> {
  const build = parseEmulatorExtra(extra);
  if (build.kind !== 'hardware') return selectConnection(build, null);
  const persisted = await readPersisted().catch(() => null);
  return selectConnection(build, decodeUserTarget(persisted));
}
