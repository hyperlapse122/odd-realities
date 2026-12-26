import { MiniJson, MiniJsonReal } from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import {
  bytesToHex,
  type ActiveRole,
  type GattTraffic,
} from '@hyperlapse122/odd-realities-react-native/session';
import { trafficSummary } from './adb-bridge-summary';

/**
 * ADB BLE bridge protocol, ported from the Kotlin example's AdbBleBridge.
 *
 * Requests: {"id":1,"cmd":"..."}
 * Replies:  {"id":1,"ok":true,"result":...} or {"id":1,"ok":false,"code":"...","error":"..."}
 * Events:   {"event":"traffic","ts":...,"direction":"tx"|"rx","role":"g2"|"g2_left"|"r1",...}
 *
 * The native module only moves lines over the localhost socket; parsing and
 * every command run here against the app session.
 */

/** Error carrying a stable machine-readable code for the bridge. */
export class BridgeError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'BridgeError';
  }
}

export type BridgeRecord = Readonly<Record<string, unknown>>;

/** What the bridge reads from and writes through the app session. */
export interface BridgeHost {
  snapshot(): BridgeRecord;
  connections(): readonly BridgeRecord[];
  logs(limit: number): readonly BridgeRecord[];
  sendRaw(role: string, data: Uint8Array): Promise<BridgeRecord>;
}

export interface BridgeServerStatus {
  readonly running: boolean;
  readonly port: number;
  readonly clients: number;
}

export interface BridgeRoleSpec {
  readonly role: 'g2' | 'g2_left' | 'r1';
  readonly aliases: readonly string[];
  readonly label: string;
  readonly serviceUuid: string;
  readonly writeUuid: string;
  readonly notifyUuid: string;
  readonly rawNotifyUuid: string | null;
}

export const BRIDGE_ROLES: Readonly<Record<ActiveRole, BridgeRoleSpec>> = {
  g2_r: {
    role: 'g2',
    aliases: ['g2', 'g2_r', 'g2r', 'right'],
    label: 'G2 right (R) command channel',
    serviceUuid: GATT_UUIDS.G2_CONTROL_SERVICE,
    writeUuid: GATT_UUIDS.G2_CONTROL_WRITE,
    notifyUuid: GATT_UUIDS.G2_CONTROL_NOTIFY,
    rawNotifyUuid: null,
  },
  g2_l: {
    role: 'g2_left',
    aliases: ['g2_left', 'g2_l', 'g2l', 'left'],
    label: 'G2 left (L) lens (microphone stream)',
    serviceUuid: GATT_UUIDS.G2_CONTROL_SERVICE,
    writeUuid: GATT_UUIDS.G2_CONTROL_WRITE,
    notifyUuid: GATT_UUIDS.G2_CONTROL_NOTIFY,
    rawNotifyUuid: GATT_UUIDS.G2_RENDER_NOTIFY,
  },
  r1: {
    role: 'r1',
    aliases: ['r1', 'ring'],
    label: 'R1 ring',
    serviceUuid: GATT_UUIDS.R1_MAIN_SERVICE,
    writeUuid: GATT_UUIDS.R1_MAIN_WRITE,
    notifyUuid: GATT_UUIDS.R1_MAIN_NOTIFY,
    rawNotifyUuid: null,
  },
};

const ACTIVE_ROLE_BY_ALIAS: ReadonlyMap<string, ActiveRole> = new Map(
  (Object.entries(BRIDGE_ROLES) as [ActiveRole, BridgeRoleSpec][]).flatMap(
    ([role, spec]) => spec.aliases.map((alias) => [alias, role] as const),
  ),
);

export function resolveBridgeRole(name: string): ActiveRole | null {
  return ACTIVE_ROLE_BY_ALIAS.get(name.trim().toLowerCase()) ?? null;
}

const SERVICE_BY_CHARACTERISTIC: ReadonlyMap<string, string> = new Map([
  [GATT_UUIDS.G2_CONTROL_WRITE, GATT_UUIDS.G2_CONTROL_SERVICE],
  [GATT_UUIDS.G2_CONTROL_NOTIFY, GATT_UUIDS.G2_CONTROL_SERVICE],
  [GATT_UUIDS.G2_RENDER_NOTIFY, GATT_UUIDS.G2_RENDER_SERVICE],
  [GATT_UUIDS.G2_FILE_NOTIFY, GATT_UUIDS.G2_FILE_SERVICE],
  [GATT_UUIDS.R1_MAIN_WRITE, GATT_UUIDS.R1_MAIN_SERVICE],
  [GATT_UUIDS.R1_MAIN_NOTIFY, GATT_UUIDS.R1_MAIN_SERVICE],
]);

/** Kotlin AdbBleBridge.hexToBytes: spaces, colons and dashes are ignored; null when not even-length hex. */
export function bridgeHexToBytes(hex: string): Uint8Array | null {
  const clean = hex.trim().replace(/[ :-]/g, '');
  if (clean.length % 2 !== 0) return null;
  if (!/^[0-9a-fA-F]*$/.test(clean)) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(clean.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

export function trafficEventLine(traffic: GattTraffic, ts: number): string {
  const characteristic = traffic.characteristic.toLowerCase();
  return MiniJson.stringify({
    event: 'traffic',
    ts,
    direction: traffic.direction,
    role: BRIDGE_ROLES[traffic.role].role,
    address: traffic.address,
    service: SERVICE_BY_CHARACTERISTIC.get(characteristic) ?? null,
    characteristic,
    len: traffic.data.length,
    data: bytesToHex(traffic.data),
    summary: trafficSummary(traffic),
  });
}

const SUPPORTED_COMMANDS = 'ping, status, connections, logs, send';

function okLine(id: unknown, result: unknown): string {
  return MiniJson.stringify({ id, ok: true, result });
}

function errorLine(id: unknown, code: string, message: string): string {
  return MiniJson.stringify({ id, ok: false, code, error: message });
}

function isRequestObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArg(request: Record<string, unknown>, key: string): string | null {
  const value = request[key];
  return typeof value === 'string' ? value : null;
}

/** Kotlin: (limit as Number).toLong() ?: 50, clamped to 1..300. */
function logLimit(value: unknown): number {
  let limit = 50;
  if (typeof value === 'number') limit = Math.trunc(value);
  else if (typeof value === 'bigint') limit = Number(value);
  else if (value instanceof MiniJsonReal) limit = Math.trunc(value.value);
  return Math.min(300, Math.max(1, limit));
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : '';
}

async function handleSend(id: unknown, request: Record<string, unknown>, host: BridgeHost): Promise<string> {
  const role = (stringArg(request, 'role') ?? stringArg(request, 'target') ?? stringArg(request, 'channel'))?.trim();
  if (role === undefined || role.length === 0) {
    return errorLine(id, 'missing_arg', 'role is required (g2, g2_left, r1)');
  }
  const bytes = bridgeHexToBytes(stringArg(request, 'data') ?? '');
  if (bytes === null) return errorLine(id, 'bad_hex', 'data must be an even-length hex string');
  if (bytes.length === 0) return errorLine(id, 'empty_data', 'data to send is empty');
  try {
    return okLine(id, await host.sendRaw(role, bytes));
  } catch (error) {
    if (error instanceof BridgeError) return errorLine(id, error.code, error.message || 'error');
    return errorLine(id, 'write_failed', messageOf(error) || 'send failed');
  }
}

/** Answers one request line with one reply line. */
export async function handleBridgeLine(
  line: string,
  server: BridgeServerStatus,
  host: BridgeHost,
): Promise<string> {
  let parsed: unknown;
  try {
    parsed = MiniJson.parse(line);
  } catch (error) {
    return errorLine(null, 'parse_error', messageOf(error) || 'invalid json');
  }
  if (!isRequestObject(parsed)) return errorLine(null, 'bad_request', 'request must be a JSON object');
  const id = parsed.id ?? null;
  const cmd = parsed.cmd;
  if (typeof cmd !== 'string' || cmd.trim().length === 0) return errorLine(id, 'bad_request', 'missing cmd');
  switch (cmd) {
    case 'ping':
      return okLine(id, 'pong');
    case 'status':
      return okLine(id, {
        running: server.running,
        port: server.port,
        clients: server.clients,
        ...host.snapshot(),
      });
    case 'connections':
      return okLine(id, { connections: host.connections() });
    case 'logs':
      return okLine(id, { logs: host.logs(logLimit(parsed.limit)) });
    case 'send':
      return handleSend(id, parsed, host);
    default:
      return errorLine(id, 'unknown_command', `unknown cmd: ${cmd} (supported: ${SUPPORTED_COMMANDS})`);
  }
}
