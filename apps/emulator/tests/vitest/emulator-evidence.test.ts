import { describe, expect, it } from 'vitest';
import {
  DevCfgCmd,
  DevCfgProto,
  DeviceKind,
  G2FrameCodec,
  G2SettingProto,
  G2Sid,
  GlassesRole,
  InfoFromAppBuilder,
  RingProtocol,
} from '@hyperlapse122/odd-realities-protocol';
import {
  verifyEmulatorEvidence,
  decodeEvidenceFrames,
  type EmulatorEvidenceSummary,
} from '../../../example-react-native/scripts/emulator-evidence.mjs';

interface WireEvent {
  seq: number;
  time_ms: number;
  device: string;
  channel: string;
  kind: string;
  data: {
    channel: string;
    peer: string;
    service: string;
    characteristic: string;
    length: number;
    hex: string;
  };
}

interface EvidenceFixture {
  url: string;
  port: number;
  emulator: { backend: string; executesFirmware: boolean };
  status: { backend: string; executes_firmware: boolean };
  snapshot: { g2: { auth: boolean } };
  events: WireEvent[];
}

function wire(kind: 'wire_in' | 'wire_out', peer: string, bytes: Uint8Array): WireEvent {
  return {
    seq: 1,
    time_ms: 10,
    device: peer === 'r1' ? 'r1' : 'g2',
    channel: kind === 'wire_in' ? 'rx' : 'tx',
    kind,
    data: {
      channel: peer,
      peer,
      service: 'test',
      characteristic: kind === 'wire_in' ? 'test' : peer === 'r1' ? 'BAE80013' : '5402',
      length: bytes.length,
      hex: Buffer.from(bytes).toString('hex'),
    },
  };
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

function g2DevCfgHex(commandId: number, magic: number, field: number, body: Uint8Array): string[] {
  const payload = DevCfgProto.packageWith(commandId, magic, field, body);
  return G2FrameCodec.encode(G2Sid.UX_DEVICE_SETTINGS, payload, magic, true, 1, 2, 247).map(toHex);
}

function g2SettingHex(magic: number, info: Uint8Array): string[] {
  const payload = G2SettingProto.infoPackage(magic, info);
  return G2FrameCodec.encode(G2Sid.UI_SETTING, payload, magic, true, 1, 2, 247).map(toHex);
}

const UNIX_SEC = 1_797_563_045;
const QUARTER_HOURS = 22;
const HOURS = 5;

/** The app's writes, and after them the replies the firmware sends for them. */
function buildEvidence(): EvidenceFixture {
  const events: WireEvent[] = [];
  const addG2 = (kind: 'wire_in' | 'wire_out', hexes: readonly string[]) => {
    for (const hex of hexes) events.push(wire(kind, 'g2_r', new Uint8Array(Buffer.from(hex, 'hex'))));
  };
  const brightness = new InfoFromAppBuilder().brightness(0, 80).build();
  const silent = new InfoFromAppBuilder().silentMode(true).build();
  const wear = new InfoFromAppBuilder().wearDetection(false).build();
  addG2('wire_in', g2DevCfgHex(DevCfgCmd.AUTH, 1, DevCfgCmd.FIELD_AUTH, DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID)));
  addG2('wire_in', g2DevCfgHex(DevCfgCmd.PIPE_ROLE_CHANGE, 2, DevCfgCmd.FIELD_PIPE_ROLE, DevCfgProto.pipeRoleChange(GlassesRole.RIGHT)));
  addG2('wire_in', g2DevCfgHex(DevCfgCmd.TIME_SYNC, 3, DevCfgCmd.FIELD_TIME_SYNC, DevCfgProto.timeSync(BigInt(UNIX_SEC), BigInt(QUARTER_HOURS))));
  addG2('wire_in', g2SettingHex(4, brightness));
  addG2('wire_in', g2SettingHex(5, silent));
  addG2('wire_in', g2SettingHex(6, wear));
  events.push(wire('wire_in', 'r1', RingProtocol.pairAuthInit(7)));
  events.push(wire('wire_in', 'r1', RingProtocol.timeSync(8, UNIX_SEC, HOURS)));
  addG2('wire_out', g2DevCfgHex(DevCfgCmd.AUTH, 90, DevCfgCmd.FIELD_AUTH, DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID)));
  addG2('wire_out', g2DevCfgHex(DevCfgCmd.TIME_SYNC, 3, DevCfgCmd.FIELD_TIME_SYNC, new Uint8Array(0)));
  addG2('wire_out', g2SettingHex(4, brightness));
  addG2('wire_out', g2SettingHex(5, silent));
  addG2('wire_out', g2SettingHex(6, wear));
  events.push(wire('wire_out', 'r1', RingProtocol.encodeV2(7, 1, 0, 7, Uint8Array.of(0), 3)));
  events.push(wire('wire_out', 'r1', RingProtocol.encodeV2(8, 1, 0, 4, new Uint8Array(0), 3)));
  return {
    url: 'ws://127.0.0.1:1234/',
    port: 1234,
    emulator: { backend: 'renode', executesFirmware: true },
    status: { backend: 'renode', executes_firmware: true },
    snapshot: { g2: { auth: true } },
    events,
  };
}

describe('emulator evidence raw parser', () => {
  it('validates raw app-originated G2 DevCfg/G2Setting and R1 frames against the firmware replies', () => {
    const summary: EmulatorEvidenceSummary = verifyEmulatorEvidence(buildEvidence(), {
      expectedBrightness: 80,
      expectedSilentMode: true,
      expectedWearDetection: false,
      expectedUnixSec: UNIX_SEC,
    });
    expect(summary.backend).toBe('renode');
    expect(summary.g2AuthWrites).toBe(1);
    expect(summary.g2TimeSyncWrites).toBe(1);
    expect(summary.g2BrightnessWrites).toBe(1);
    expect(summary.g2SilentModeWrites).toBe(1);
    expect(summary.g2WearDetectionWrites).toBe(1);
    expect(summary.r1PairAuthWrites).toBe(1);
    expect(summary.r1TimeSyncWrites).toBe(1);
    expect(summary.g2TimeSync).toMatchObject({ timestamp: UNIX_SEC, timezone: QUARTER_HOURS });
    expect(summary.r1TimeSync).toEqual({ timezoneHours: HOURS, unixSec: UNIX_SEC });
    expect(summary.g2SettingReplies).toBe(3);
    expect(summary.r1Replies).toBe(2);
  });

  it('rejects missing firmware replies, missing settings commands and corrupt frames', () => {
    // The third G2 reply is the brightness echo.
    const unapplied = buildEvidence();
    const echo = unapplied.events.filter((event) => event.kind === 'wire_out' && event.device === 'g2')[2];
    unapplied.events.splice(unapplied.events.indexOf(echo!), 1);
    expect(() => verifyEmulatorEvidence(unapplied)).toThrow(/brightness/);

    const wrongBackend = buildEvidence();
    wrongBackend.status.backend = 'hardware';
    expect(() => verifyEmulatorEvidence(wrongBackend)).toThrow(/backend/);

    const missingCommand = buildEvidence();
    missingCommand.events = missingCommand.events.filter(
      (event) => !(event.kind === 'wire_in' && event.data.hex === toHex(RingProtocol.timeSync(8, UNIX_SEC, HOURS))),
    );
    expect(() => verifyEmulatorEvidence(missingCommand)).toThrow(/R1 time sync write missing/);

    const corrupted = buildEvidence();
    const target = corrupted.events[0];
    if (target === undefined) throw new Error('missing event');
    const bytes = Buffer.from(target.data.hex, 'hex');
    bytes[bytes.length - 1] = (bytes[bytes.length - 1] ?? 0) ^ 0xff;
    target.data.hex = bytes.toString('hex');
    expect(() => decodeEvidenceFrames(corrupted)).toThrow(/CRC/);
  });
});
