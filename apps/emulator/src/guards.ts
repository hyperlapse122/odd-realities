import type {
  DeviceEvent,
  EmulatorSnapshot,
  EmulatorStatus,
  G2SendResult,
  G2Snapshot,
  OutgoingFrame,
  R1Snapshot,
  ScenarioSummary,
  SchemaField,
  SchemaMessage,
  WireResult,
} from './types.ts';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string';
}

function isOptionalBoolean(value: unknown): boolean {
  return value === undefined || typeof value === 'boolean';
}

function isOptionalNumber(value: unknown): boolean {
  return value === undefined || typeof value === 'number';
}

function isOutgoingFrame(value: unknown): value is OutgoingFrame {
  return isRecord(value)
    && typeof value.channel === 'string'
    && typeof value.hex === 'string'
    && typeof value.length === 'number';
}

export function isDeviceEvent(value: unknown): value is DeviceEvent {
  return isRecord(value)
    && typeof value.seq === 'number'
    && typeof value.time_ms === 'number'
    && typeof value.device === 'string'
    && typeof value.channel === 'string'
    && typeof value.kind === 'string'
    && isRecord(value.data);
}

export function isDeviceEventList(value: unknown): value is DeviceEvent[] {
  return Array.isArray(value) && value.every(isDeviceEvent);
}

export function isG2Snapshot(value: unknown): value is G2Snapshot {
  if (!isRecord(value)) return false;
  return isOptionalBoolean(value.auth)
    && isOptionalBoolean(value.connected)
    && isOptionalString(value.boot_stage)
    && isOptionalBoolean(value.display_on)
    && isOptionalNumber(value.frame_seq);
}

export function isR1Snapshot(value: unknown): value is R1Snapshot {
  if (!isRecord(value)) return false;
  if (!isOptionalBoolean(value.connected) || !isOptionalBoolean(value.wear ?? undefined) || !isOptionalNumber(value.steps ?? undefined)) return false;
  if (!isOptionalNumber(value.battery ?? undefined) || !isOptionalBoolean(value.charging ?? undefined)) return false;
  if (value.vitals !== undefined) {
    if (!isRecord(value.vitals)) return false;
    if (!Object.values(value.vitals).every((entry) => entry === null || typeof entry === 'number')) return false;
  }
  if (value.dfu !== undefined && !isRecord(value.dfu)) return false;
  return true;
}

export function isEmulatorSnapshot(value: unknown): value is EmulatorSnapshot {
  if (!isRecord(value)) return false;
  if (!isOptionalString(value.backend) || !isOptionalBoolean(value.executes_firmware) || !isOptionalNumber(value.time_ms)) return false;
  if (value.g2 !== undefined && !isG2Snapshot(value.g2)) return false;
  if (value.r1 !== undefined && !isR1Snapshot(value.r1)) return false;
  return true;
}

export function isEmulatorStatus(value: unknown): value is EmulatorStatus {
  return isRecord(value)
    && isOptionalString(value.backend)
    && isOptionalBoolean(value.running)
    && isOptionalBoolean(value.executes_firmware)
    && isOptionalNumber(value.time_ms)
    && isOptionalBoolean(value.started)
    && isOptionalNumber(value.last_event_seq);
}

export function isWireResult(value: unknown): value is WireResult {
  return isRecord(value)
    && typeof value.device === 'string'
    && Array.isArray(value.outgoing)
    && value.outgoing.every(isOutgoingFrame);
}

export function isG2SendResult(value: unknown): value is G2SendResult {
  return isRecord(value)
    && typeof value.device === 'string'
    && typeof value.sid === 'number'
    && typeof value.payload_hex === 'string'
    && Array.isArray(value.frames_sent)
    && value.frames_sent.every((frame) => typeof frame === 'string')
    && Array.isArray(value.outgoing)
    && value.outgoing.every(isOutgoingFrame);
}

export function isSchemaField(value: unknown): value is SchemaField {
  return isRecord(value)
    && typeof value.name === 'string'
    && typeof value.tag === 'number'
    && typeof value.type === 'string'
    && typeof value.repeated === 'boolean'
    && (value.enum === null || isRecord(value.enum));
}

export function isSchemaMessage(value: unknown): value is SchemaMessage {
  return isRecord(value)
    && typeof value.name === 'string'
    && Array.isArray(value.fields)
    && value.fields.every(isSchemaField);
}

export function isScenarioSummary(value: unknown): value is ScenarioSummary {
  return isRecord(value)
    && typeof value.file === 'string'
    && typeof value.name === 'string'
    && typeof value.description === 'string'
    && typeof value.steps === 'number';
}

export function parseStatus(value: unknown): EmulatorStatus {
  if (!isEmulatorStatus(value)) throw new Error('native status response has an unexpected shape');
  return value;
}

export function parseSnapshot(value: unknown): EmulatorSnapshot {
  if (!isEmulatorSnapshot(value)) throw new Error('native snapshot response has an unexpected shape');
  return value;
}

export function parseG2SendResult(value: unknown): G2SendResult {
  if (!isG2SendResult(value)) throw new Error('native G2 send response has an unexpected shape');
  return value;
}

export function parseWireResult(value: unknown): WireResult {
  if (!isWireResult(value)) throw new Error('native wire response has an unexpected shape');
  return value;
}

export function parseEvents(value: unknown): DeviceEvent[] {
  if (!isDeviceEventList(value)) throw new Error('native event response has an unexpected shape');
  return value;
}

export function parseSchemaMessage(value: unknown): SchemaMessage {
  if (!isSchemaMessage(value)) throw new Error('native schema response has an unexpected shape');
  return value;
}

export function parseStringList(value: unknown): string[] {
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string')) {
    throw new Error('native string list response has an unexpected shape');
  }
  return value;
}

export function parseRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('native object response has an unexpected shape');
  return value;
}

export function parseScenarioList(value: unknown): ScenarioSummary[] {
  if (!isRecord(value) || !Array.isArray(value.scenarios) || !value.scenarios.every(isScenarioSummary)) {
    throw new Error('native scenario list response has an unexpected shape');
  }
  return value.scenarios;
}
