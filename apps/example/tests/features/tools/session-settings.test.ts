import { afterEach, describe, expect, it } from 'vitest';
import {
  G2FrameCodec,
  G2Reassembler,
  G2SettingProto,
  G2Sid,
  ProtoWriter,
  type G2SettingEvent,
} from '@hyperlapse122/odd-realities-protocol';
import { GATT_UUIDS } from '@hyperlapse122/odd-realities-protocol/transport';

import { createToolsSettingsFeature, type ToolsSettingsFeature } from '../../../src/features/tools';
import {
  createFixedClock,
  CompanionSession,
  g2SettingsText,
} from '@hyperlapse122/odd-realities-react-native/session';
import { DEFAULT_DEVICES, FakeConnection, FakeTransport } from '../../session/fake-transport';

interface ToolsOnly {
  readonly tools: ToolsSettingsFeature;
}

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connectedSession(): Promise<{
  readonly session: CompanionSession<ToolsOnly>;
  readonly connection: FakeConnection;
}> {
  const transport = new FakeTransport();
  const session = new CompanionSession<ToolsOnly>({
    transport,
    clock: createFixedClock(Date.UTC(2026, 11, 18, 3, 4, 5), 0),
    notificationTimeoutMs: 50,
    features: {
      tools: ({ host, g2Link, r1Link }) => createToolsSettingsFeature({ host, g2Link, r1Link }),
    },
  });
  cleanups.push(() => session.dispose(), () => transport.dispose());
  const device = DEFAULT_DEVICES.find((candidate) => candidate.role === 'g2_r');
  if (device === undefined) throw new Error('missing fake G2 device');
  await session.connectToDevice('g2_r', device);
  const connection = transport.connections.filter((candidate) => candidate.role === 'g2_r').at(-1);
  if (connection === undefined) throw new Error('missing G2 connection');
  expect(session.getSnapshot().g2.configRequested).toBe(true);
  return { session, connection };
}

function sentSettingInfos(connection: FakeConnection): G2SettingEvent[] {
  const reassembler = new G2Reassembler();
  const events: G2SettingEvent[] = [];
  for (const write of connection.writes) {
    if (write.characteristic.toLowerCase() !== GATT_UUIDS.G2_CONTROL_WRITE.toLowerCase()) continue;
    const message = reassembler.feed(write.data);
    if (message === null || message.serviceId !== G2Sid.UI_SETTING) continue;
    const event = G2SettingProto.parse(message.payload);
    if (event.info !== null) events.push(event);
  }
  return events;
}

function emitUnsolicitedReport(connection: FakeConnection, magic: number): void {
  const report = new ProtoWriter();
  report.intAlways(1, 1);
  report.intAlways(2, 12);
  report.intAlways(3, 9);
  report.intAlways(10, 0);
  report.intAlways(13, 1);
  const pkg = new ProtoWriter();
  pkg.intAlways(1, 2);
  pkg.intAlways(2, magic);
  pkg.message(4, report.toByteArray());
  for (const frame of G2FrameCodec.encode(G2Sid.UI_SETTING, pkg.toByteArray(), 210, true, 2, 1, 247, true)) {
    connection.emit(GATT_UUIDS.G2_CONTROL_NOTIFY, frame);
  }
}

describe('Status and Settings share one G2 settings state', () => {
  it('shows a Status toggle in Settings and a Settings change in Status', async () => {
    const { session, connection } = await connectedSession();
    const tools = session.featureOwners.tools;
    const settingsWear = (): boolean | null => tools.presentSettings(session.getSnapshot()).settings.wearDetection;

    expect(settingsWear()).toBe(true);
    expect(tools.presentSettings(session.getSnapshot()).chargingText).toBe('Charging: no');

    await session.toggleG2WearDetection();
    expect(g2SettingsText(session.getSnapshot().g2.settings)).toContain('Wear: off');
    expect(settingsWear()).toBe(false);

    await tools.actions.g2SetWearDetection(true);
    expect(settingsWear()).toBe(true);
    expect(g2SettingsText(session.getSnapshot().g2.settings)).toContain('Wear: on');
    expect(session.getSnapshot().g2.settings.lastAck).toMatchObject({ label: 'G2_WEAR_TX', ok: true });

    await session.toggleG2WearDetection();
    expect(sentSettingInfos(connection).at(-1)?.info?.wearDetection).toBe(0);
    expect(settingsWear()).toBe(false);
  });

  it('builds a brightness write from the auto-brightness value Status confirmed', async () => {
    const { session, connection } = await connectedSession();
    const tools = session.featureOwners.tools;
    connection.autoBrightness = true;
    await tools.actions.g2SetAutoBrightness(true);

    await session.sendG2Brightness(40);
    await tools.actions.g2SetBrightness(55);

    const last = sentSettingInfos(connection).at(-1)?.info;
    expect(last).toMatchObject({ brightnessLevel: 55, autoAdjust: 1 });
    expect(session.getSnapshot().g2.settings).toMatchObject({ brightness: 55, autoBrightness: true });
  });

  it('logs each settings reply once, so the ACK stays the last log entry', async () => {
    const { session } = await connectedSession();
    const before = session.getSnapshot().logs.length;

    await session.toggleG2WearDetection();

    // Newest first.
    const logs = session.getSnapshot().logs;
    const added = logs.slice(0, logs.length - before);
    expect(added.filter((entry) => entry.dir === 'RX').map((entry) => entry.label)).toEqual(['G2_SETTING_ACK_RX']);
    expect(added[0]?.label).toBe('G2_SETTING_ACK_RX');
  });

  it('ignores a settings report no request asked for', async () => {
    const { session, connection } = await connectedSession();
    const tools = session.featureOwners.tools;
    const before = tools.presentSettings(session.getSnapshot()).settings;

    emitUnsolicitedReport(connection, 77);

    const after = tools.presentSettings(session.getSnapshot()).settings;
    expect(after.brightness).toBe(before.brightness);
    expect(after.wearDetection).toBe(before.wearDetection);
    expect(after.yCoordinate).toBe(before.yCoordinate);
    expect(after.charging).toBe(before.charging);
  });
});
