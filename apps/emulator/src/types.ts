export interface EmulatorOptions {
  seed?: number;
  firmwareDir?: string;
  g2Bundle?: string;
  g2Boot?: string;
  g2Main?: string;
  r1App?: string;
  r1Dat?: string;
  renode?: string;
  storageDir?: string;
  g2DelayPatch?: boolean;
  g2DualFirmware?: boolean;
  g2OtaReboot?: boolean;
}

export interface OutgoingFrame {
  channel: string;
  hex: string;
  length: number;
  decoded?: unknown;
}

export interface WireResult {
  device: string;
  in?: string;
  outgoing: OutgoingFrame[];
  module?: unknown;
  cmd?: unknown;
  sub?: unknown;
  payload_hex?: string;
}

export interface SendOptions {
  flags?: number;
  syncId?: number;
  mtu?: number;
  channel?: string;
}

export interface MessageOptions extends SendOptions {
  sid?: string | number;
}

export interface G2SendResult {
  device: string;
  sid: number;
  payload_hex: string;
  frames_sent: string[];
  outgoing: OutgoingFrame[];
}

export interface R1SendOptions {
  status?: number;
  serial?: number;
  variant?: 'firmware' | 'app';
  channel?: string;
}

export interface DeviceEvent {
  seq: number;
  time_ms: number;
  device: string;
  channel: string;
  kind: string;
  data: Record<string, unknown>;
  [key: string]: unknown;
}

export interface G2Snapshot {
  auth?: boolean;
  connected?: boolean;
  boot_stage?: string;
  display_on?: boolean;
  /** 0 until the firmware draws its first frame. */
  frame_seq?: number;
  [key: string]: unknown;
}

export interface R1Snapshot {
  connected?: boolean;
  /** These readings are null until the firmware reports them. */
  battery?: number | null;
  charging?: boolean | null;
  wear?: boolean | null;
  vitals?: Record<string, number | null>;
  steps?: number | null;
  dfu?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface EmulatorSnapshot {
  backend?: string;
  executes_firmware?: boolean;
  time_ms?: number;
  g2?: G2Snapshot;
  r1?: R1Snapshot;
  [key: string]: unknown;
}

export interface EmulatorStatus {
  backend?: string;
  running?: boolean;
  executes_firmware?: boolean;
  time_ms?: number;
  started?: boolean;
  last_event_seq?: number;
  [key: string]: unknown;
}

export interface SchemaField {
  name: string;
  tag: number;
  type: string;
  repeated: boolean;
  enum: Record<string, string> | null;
}

export interface SchemaMessage {
  name: string;
  fields: SchemaField[];
}

export interface ScenarioSummary {
  file: string;
  name: string;
  description: string;
  steps: number;
}

export const G2_SERVICES = [
  'Dashboard', 'Menu', 'Notification', 'Translate', 'Teleprompt', 'EvenAI', 'Navigation', 'G2Setting',
  'Transcribe', 'Conversate', 'Quicklist', 'SyncInfo', 'Health', 'Logger', 'Onboarding', 'Tracepoint',
  'Note', 'AudioReport', 'DashboardExt', 'ModuleConfig', 'Terminal', 'DevCfg', 'GlassesCase', 'RingRelay',
  'OTA', 'EFS', 'EvenHub',
] as const;

export const R1_COMMANDS = [
  'system', 'heartRate', 'spo2', 'temperature', 'hrv', 'activity', 'sleep',
  'sportRunCtrl', 'sportRunData', 'vivo', 'sportState', 'healthSetting', 'dfu',
] as const;
