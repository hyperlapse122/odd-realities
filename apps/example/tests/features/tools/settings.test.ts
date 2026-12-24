import { matchesSettingEcho, parseSettingReply } from '@hyperlapse122/odd-realities-react-native/session';
import { describe, expect, it } from 'vitest';
import {
  DevCfgCmd,
  DevCfgProto,
  G2Sid,
  G2SettingProto,
  InfoFromAppBuilder,
  ModuleConfigProto,
  RingProtocol,
} from '@hyperlapse122/odd-realities-protocol';

import { bytesEqual, createHarness } from './harness';
import { ANDROID_CAPABILITIES } from '../../session/fake-transport';

async function expectSettingBytes(
  harness: ReturnType<typeof createHarness>,
  action: () => Promise<void>,
  expectedMagic: number,
  expectedInfo: Uint8Array,
): Promise<void> {
  await action();
  const expectedPayload = G2SettingProto.infoPackage(expectedMagic, expectedInfo);
  const seen = harness.responder.seenSettingInfos;
  const last = seen[seen.length - 1];
  expect(last).toBeDefined();
  expect(bytesEqual(last ?? new Uint8Array(), expectedPayload)).toBe(true);
}

describe('G2 settings control bytes and acknowledgement flow', () => {
  it('matches omitted zero fields only inside an echoed firmware Universe message', () => {
    const reply = G2SettingProto.infoPackage(200, Uint8Array.of(0x4a, 4, 0x18, 1, 0x28, 1));
    const expected = (distance: number) => G2SettingProto.parse(G2SettingProto.infoPackage(
      200, new InfoFromAppBuilder().universe(0, distance, 1, 0, 1).build(),
    )).info;
    const event = parseSettingReply(reply, true);
    expect(matchesSettingEcho(event, 200, expected(0))).toBe(true);
    expect(matchesSettingEcho(event, 200, expected(1))).toBe(false);
    expect(matchesSettingEcho(parseSettingReply(reply, false), 200, expected(0))).toBe(false);
    expect(parseSettingReply(G2SettingProto.infoPackage(200, Uint8Array.of(0x32, 0)), true).info?.distanceUnit).toBeNull();
  });

  it('matches firmware switch defaults only for the requested field and magic', () => {
    const reply = G2SettingProto.infoPackage(42, Uint8Array.of(0x2a, 0));
    const expected = G2SettingProto.parse(G2SettingProto.infoPackage(42, new InfoFromAppBuilder().wearDetection(false).build())).info;
    const event = parseSettingReply(reply, true);
    expect(matchesSettingEcho(event, 42, expected)).toBe(true);
    expect(matchesSettingEcho(event, 43, expected)).toBe(false);
    expect(matchesSettingEcho(parseSettingReply(reply, false), 42, expected)).toBe(false);
    const other = parseSettingReply(G2SettingProto.infoPackage(42, Uint8Array.of(0x32, 0)), true);
    expect(matchesSettingEcho(other, 42, expected)).toBe(false);
  });

  it('matches a disabled head-up switch with the echoed angle but rejects a different angle', () => {
    const request = G2SettingProto.parse(G2SettingProto.infoPackage(42, new InfoFromAppBuilder().headUp(0, 30).build()));
    const reply = (angle: number) => parseSettingReply(
      G2SettingProto.infoPackage(42, new InfoFromAppBuilder().headUp(null, angle).build()), true,
    );
    expect(matchesSettingEcho(reply(30), 42, request.info)).toBe(true);
    expect(matchesSettingEcho(reply(31), 42, request.info)).toBe(false);
  });

  it('accepts matching Renode firmware setting echo as confirmation', async () => {
    const harness = createHarness({
      capabilities: { ...ANDROID_CAPABILITIES, backend: 'renode', executesFirmware: true },
      firmware: { settingEcho: true },
    });
    try {
      await harness.feature.actions.g2SetBrightness(73, true);
      expect(harness.settings().lastAck).toMatchObject({ ok: true, label: 'G2_BRIGHTNESS_TX' });
    } finally {
      await harness.dispose();
    }
  });

  it('writes exact InfoFromApp payloads for display, behavior, head-up, position, and shortcuts', async () => {
    const harness = createHarness();
    try {
      const { actions, core } = harness.feature;
      let magic = 0;
      const nextMagic = (): number => {
        magic = magic >= 255 ? 1 : magic + 1;
        return magic;
      };

      await expectSettingBytes(
        harness,
        () => actions.g2SetBrightness(73, true),
        nextMagic(),
        new InfoFromAppBuilder().brightness(1, 73).build(),
      );
      expect(harness.settings().brightness).toBe(73);
      expect(harness.settings().autoBrightness).toBe(true);
      expect(harness.settings().lastAck).toMatchObject({
        label: 'G2_BRIGHTNESS_TX',
        ok: true,
        receiveFlag: 0,
      });

      await expectSettingBytes(
        harness,
        () => actions.g2SetAutoBrightness(false),
        nextMagic(),
        new InfoFromAppBuilder().brightness(0, 73).build(),
      );
      expect(harness.settings().autoBrightness).toBe(false);

      await expectSettingBytes(
        harness,
        () => actions.g2SetSilentMode(true),
        nextMagic(),
        new InfoFromAppBuilder().silentMode(true).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetWearDetection(false),
        nextMagic(),
        new InfoFromAppBuilder().wearDetection(false).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetHeadUp(true, 30),
        nextMagic(),
        new InfoFromAppBuilder().headUp(1, 30).build(),
      );
      expect(harness.settings().headUpSwitch).toBe(true);
      expect(harness.settings().headUpAngle).toBe(30);
      await expectSettingBytes(
        harness,
        () => actions.g2SetHeadUp(null, 45),
        nextMagic(),
        new InfoFromAppBuilder().headUp(1, 45).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetHeadUpCalibration(true, null),
        nextMagic(),
        new InfoFromAppBuilder().headUp(null, null, 1, null).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetHeadUpCalibration(null, 200),
        nextMagic(),
        new InfoFromAppBuilder().headUp(null, null, 1, 200).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetXCoordinate(4),
        nextMagic(),
        new InfoFromAppBuilder().xCoordinate(4).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetYCoordinate(6),
        nextMagic(),
        new InfoFromAppBuilder().yCoordinate(6).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetAppPage(3),
        nextMagic(),
        new InfoFromAppBuilder().appPage(3).build(),
      );
      const ringMac = RingProtocol.macBytesReversedOrNull('02:45:76:00:01:01');
      await expectSettingBytes(
        harness,
        () => actions.g2SetDominantHand(1),
        nextMagic(),
        new InfoFromAppBuilder().dominantHand(1, ringMac).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetShortcutGlasses(11),
        nextMagic(),
        new InfoFromAppBuilder().shortcutGlasses(11, 2).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetShortcutGlasses(12),
        nextMagic(),
        new InfoFromAppBuilder().shortcutGlasses(12, 2).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetShortcutRing(5, null),
        nextMagic(),
        new InfoFromAppBuilder().shortcutRing(5, null).build(),
      );
      await expectSettingBytes(
        harness,
        () => actions.g2SetShortcutRing(5, true),
        nextMagic(),
        new InfoFromAppBuilder().shortcutRing(5, true).build(),
      );
      expect(harness.settings()).toMatchObject({
        silentMode: true,
        wearDetection: false,
        headUpSwitch: true,
        headUpAngle: 45,
        headUpCalibrationSwitch: true,
        headUpCalibration: 200,
        xCoordinate: 4,
        yCoordinate: 6,
        appPage: 3,
        dominantHand: 1,
        shortcutGlassesApp: 12,
        shortcutRingApp: 5,
        shortcutRingDisplayOff: true,
      });
      expect(core.state.settingsPending).toBe(false);

      await expectSettingBytes(
        harness,
        () => actions.g2SetUniverse(2, 3, 1, 4, 5),
        nextMagic(),
        new InfoFromAppBuilder().universe(2, 3, 1, 4, 5).build(),
      );
      expect(harness.settings()).toMatchObject({
        unitFormat: 2,
        distanceUnit: 3,
        timeFormat: 1,
        dateFormat: 4,
        temperatureUnit: 5,
      });
    } finally {
      await harness.dispose();
    }
  });

  it.each([
    { values: [0, 0, 0, 0, 1] as const, name: 'metric formats' },
    { values: [1, 1, 1, 1, 2] as const, name: 'imperial formats' },
    { values: [1, 1, 1, 2, 2] as const, name: 'day-first date' },
  ])('writes and decodes $name across acknowledgement and a later report', async ({ values }) => {
    const harness = createHarness();
    try {
      const [unit, distance, time, date, temperature] = values;
      const wire = Uint8Array.of(0x4a, 10, 0x08, unit, 0x10, distance, 0x18, time, 0x20, date, 0x28, temperature);
      await expectSettingBytes(harness, () => harness.feature.actions.g2SetUniverse(unit, distance, time, date, temperature), 1, wire);
      expect(harness.settings().lastAck).toMatchObject({ ok: true, receiveFlag: 0, label: 'G2_UNIVERSE_TX' });

      const reader = createHarness();
      try {
        reader.g2Connection.emitG2(G2Sid.UI_SETTING, G2SettingProto.infoPackage(90, wire));
        expect(reader.settings()).toMatchObject({
          unitFormat: unit, distanceUnit: distance, timeFormat: time, dateFormat: date, temperatureUnit: temperature,
        });
      } finally {
        await reader.dispose();
      }
    } finally {
      await harness.dispose();
    }
  });

  it('preserves unlabelled Universe codes when changing the temperature and accepts a subsequent device info value', async () => {
    const harness = createHarness();
    try {
      const initial = Uint8Array.of(0x4a, 10, 0x08, 9, 0x10, 7, 0x18, 0, 0x20, 6, 0x28, 1);
      harness.g2Connection.emitG2(G2Sid.UI_SETTING, G2SettingProto.infoPackage(90, initial));
      const { unitFormat, distanceUnit, timeFormat, dateFormat } = harness.settings();
      expect([unitFormat, distanceUnit, timeFormat, dateFormat]).toEqual([9, 7, 0, 6]);

      const fahrenheit = 2;
      const written = Uint8Array.of(0x4a, 10, 0x08, 9, 0x10, 7, 0x18, 0, 0x20, 6, 0x28, fahrenheit);
      await expectSettingBytes(
        harness,
        () => harness.feature.actions.g2SetUniverse(unitFormat ?? 0, distanceUnit ?? 0, timeFormat ?? 0, dateFormat ?? 0, fahrenheit),
        1,
        written,
      );
      expect(harness.settings().lastAck).toMatchObject({ ok: true, receiveFlag: 0 });

      await harness.feature.actions.g2RefreshConfig();
      expect(harness.settings()).toMatchObject({ unitFormat: 9, distanceUnit: 7, dateFormat: 6, temperatureUnit: 2 });
      harness.g2Connection.emitG2(G2Sid.UI_SETTING, G2SettingProto.infoPackage(91, initial));
      expect(harness.settings().temperatureUnit).toBe(1);
      harness.g2Connection.emitG2(G2Sid.UI_SETTING, G2SettingProto.infoPackage(92, written));
      expect(harness.settings()).toMatchObject({ unitFormat: 9, distanceUnit: 7, dateFormat: 6, temperatureUnit: 2 });
    } finally {
      await harness.dispose();
    }
  });

  it('sends Korean and Never as independent ModuleConfig values without claiming a readback', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.g2SetLanguageIndex(8);
      expect(harness.state().feedback?.message).toContain('\ud55c\uad6d\uc5b4');
      await harness.feature.actions.g2SetDashboardAutoClose(0xff55);
      expect(harness.state().feedback?.message).toContain('Never');
      const configs = harness.responder.seenModuleConfigs.map(({ payload }) => ModuleConfigProto.parse(payload));
      expect(configs).toMatchObject([
        { languageIndex: 8, autoCloseValue: null },
        { languageIndex: null, autoCloseValue: 65365 },
      ]);
      await harness.feature.actions.g2SetDashboardAutoClose(256);
      expect(harness.responder.seenModuleConfigs).toHaveLength(2);
    } finally {
      await harness.dispose();
    }
  });

  it('writes module config bytes for CONT_LANGUAGE and dashboard auto-close', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.g2SetLanguageIndex(7);
      const configs = harness.responder.seenModuleConfigs;
      expect(configs).toHaveLength(1);
      expect(configs[0]?.serviceId).toBe(ModuleConfigProto.SID);
      expect(
        bytesEqual(
          configs[0]?.payload ?? new Uint8Array(),
          ModuleConfigProto.systemGeneralSetting(1, 7),
        ),
      ).toBe(true);
      expect(harness.settings().languageIndex).toBe(7);

      await harness.feature.actions.g2SetDashboardAutoClose(11);
      const all = harness.responder.seenModuleConfigs;
      expect(all).toHaveLength(2);
      expect(
        bytesEqual(
          all[1]?.payload ?? new Uint8Array(),
          ModuleConfigProto.dashboardAutoClose(2, 11),
        ),
      ).toBe(true);
      expect(harness.settings().dashboardAutoClose).toBe(11);
    } finally {
      await harness.dispose();
    }
  });

  it('keeps the G2 2.5.0.14 format echo when the next configuration report omits formats', async () => {
    const settingReportBytes = Buffer.from('08011032180620012a08322e352e302e31343208322e352e302e31343801401e58016054900101', 'hex');
    const harness = createHarness({ firmware: { settingReportBytes } });
    try {
      const echo = Buffer.from('080110361a0c4a0a08011001180120022802', 'hex');
      const formats = { unitFormat: 1, distanceUnit: 1, timeFormat: 1, dateFormat: 2, temperatureUnit: 2 };
      harness.g2Connection.emitG2(G2Sid.UI_SETTING, echo);
      expect(harness.settings()).toMatchObject(formats);
      await harness.feature.actions.g2RefreshConfig();
      expect(harness.settings()).toMatchObject({ ...formats, firmwareLeft: '2.5.0.14', firmwareRight: '2.5.0.14' });
    } finally {
      await harness.dispose();
    }
  });

  it('reports a console refresh on the console after the glasses reply', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.refreshConsoleConfig();
      expect(harness.state().feedback).toMatchObject({
        area: 'console', ok: true, message: 'Settings refreshed from glasses',
      });
    } finally {
      await harness.dispose();
    }
  });

  it('writes exact DevCfg payloads for refresh config, quick restart, factory reset, and ring info', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.g2RefreshConfig();
      expect(harness.responder.seenSettingInfos).toHaveLength(0);
      const requests = harness.g2Connection.writes
        .map((write) => write.data)
        .filter((data) => data.length > 0);
      expect(requests.length).toBeGreaterThan(0);
      expect(harness.settings()).toMatchObject({
        brightness: 70,
        battery: 77,
        firmwareLeft: '2.5.0.14',
        firmwareRight: '2.5.0.15',
      });
      expect(harness.settings().lastAck).toBeNull();
      expect(harness.state().feedback).toMatchObject({
        area: 'settings',
        ok: true,
        message: 'Settings refreshed from glasses',
      });

      await harness.feature.actions.g2QuickRestart();
      await harness.feature.actions.g2RestoreFactory();
      await harness.feature.actions.g2SendRingInfo();
      const devCfg = harness.responder.seenDevCfg;
      expect(devCfg.map((entry) => entry.commandId)).toEqual([
        DevCfgCmd.QUICK_RESTART,
        DevCfgCmd.RESTORE_FACTORY,
        DevCfgCmd.RING_INFO,
      ]);
      const expectedRingMac = RingProtocol.macBytesReversedOrNull('02:45:76:00:01:01');
      expect(
        bytesEqual(
          devCfg[2]?.payload ?? new Uint8Array(),
          DevCfgProto.packageWith(
            DevCfgCmd.RING_INFO,
            devCfg[2]?.magic ?? 0,
            DevCfgCmd.FIELD_RING_INFO,
            DevCfgProto.ringInfo(true, expectedRingMac, 'EVEN R1_000101'),
          ),
        ),
      ).toBe(true);
      expect(
        bytesEqual(
          devCfg[0]?.payload ?? new Uint8Array(),
          DevCfgProto.packageWith(
            DevCfgCmd.QUICK_RESTART,
            devCfg[0]?.magic ?? 0,
            DevCfgCmd.FIELD_QUICK_RESTART,
            new Uint8Array(0),
          ),
        ),
      ).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('reports device receiveFlag rejection without applying the optimistic value', async () => {
    const harness = createHarness({ firmware: { rejectSettingNext: true } });
    try {
      await harness.feature.actions.g2SetSilentMode(true);
      expect(harness.settings().silentMode).toBeNull();
      expect(harness.settings().lastAck).toMatchObject({
        label: 'G2_SILENT_TX',
        ok: false,
        error: expect.stringContaining('receiveFlag 1'),
      });
      expect(harness.state().feedback).toMatchObject({ area: 'settings', ok: false });
      const errors = harness.feature.presentSettings().errors;
      expect(errors.some((entry) => entry.includes('G2_SILENT_TX'))).toBe(true);
    } finally {
      await harness.dispose();
    }
  });

  it('rejects malformed and out-of-range setting inputs without sending frames', async () => {
    const harness = createHarness();
    try {
      const { actions } = harness.feature;
      const logsBefore = harness.snapshot().logs.length;
      await actions.g2SetBrightness(Number.NaN);
      await actions.g2SetBrightness(Number.POSITIVE_INFINITY);
      await actions.g2SetHeadUp(null, Number.NaN);
      await actions.g2SetHeadUpCalibration(null, 300);
      await actions.g2SetHeadUpCalibration(null, 1.5);
      await actions.g2SetXCoordinate(Number.NaN);
      await actions.g2SetYCoordinate(Number.POSITIVE_INFINITY);
      await actions.g2SetAppPage(Number.NaN);
      await actions.g2SetShortcutGlasses(13);
      await actions.g2SetShortcutGlasses(1.5);
      await actions.g2SetShortcutRing(99, null);
      await actions.g2SetDominantHand(2);
      await actions.g2SetUniverse(-1, 0, 0, 0, 1);
      await actions.g2SetLanguageIndex(1.2);
      await actions.g2SetDashboardAutoClose(Number.NaN);
      await actions.g2SetHeadUp(null, null);
      expect(harness.responder.seenSettingInfos).toHaveLength(0);
      expect(harness.responder.seenModuleConfigs).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({ area: 'settings', ok: false });
      const labels = harness.snapshot().logs.slice(0, 30).map((entry) => entry.label);
      expect(labels).toContain('G2_SETTING_REJECTED');
      expect(labels).toContain('G2_HEADUP_REJECTED');
      expect(harness.snapshot().logs.length).toBeGreaterThan(logsBefore);
      const errors = harness.feature.presentSettings().errors;
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      await harness.dispose();
    }
  });

  it('rejects ring display-off toggle until a ring shortcut app is known', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.g2SetShortcutRing(5, true);
      expect(harness.responder.seenSettingInfos).toHaveLength(0);
      expect(harness.state().feedback).toMatchObject({
        area: 'settings',
        ok: false,
        message: expect.stringContaining('Select a ring shortcut app first'),
      });
      await harness.feature.actions.g2SetShortcutRing(5, null);
      expect(harness.responder.seenSettingInfos).toHaveLength(1);
      expect(harness.settings().shortcutRingApp).toBe(5);
    } finally {
      await harness.dispose();
    }
  });

  it('retains local ownership and stored lists when settings are refreshed or reset', async () => {
    const harness = createHarness();
    try {
      await harness.feature.actions.mockAddNote('Keep me', 'Body');
      harness.feature.core.update((state) => ({
        ...state,
        ownership: {
          ...state.ownership,
          pairedRingAddress: '02:00:00:00:00:99',
          pairedRingName: 'EVEN R1_0099',
          lastDeviceAddress: '02:00:00:00:00:88',
          lastDeviceName: 'Even G2',
          lastDeviceFamily: 'G2',
        },
      }));
      await harness.feature.actions.g2RefreshConfig();
      expect(harness.state().notes).toHaveLength(1);
      expect(harness.state().ownership.pairedRingAddress).toBe('02:00:00:00:00:99');
      harness.feature.reset();
      expect(harness.state().notes).toHaveLength(1);
      expect(harness.state().ownership.pairedRingAddress).toBe('02:00:00:00:00:99');
      expect(harness.settings().lastAck).toBeNull();
      expect(harness.settings().brightness).toBe(70);
      expect(harness.snapshot().g2.right.ready).toBe(true);
      expect(G2Sid.UI_SETTING).toBe(0x09);
    } finally {
      await harness.dispose();
    }
  });

  it('turns wear detection off on the first press while its value is unknown and shown On', async () => {
    const harness = createHarness();
    try {
      const toggles = () => harness.feature.presentSettings().toggles;
      expect(harness.settings().wearDetection).toBeNull();
      expect(toggles().wearDetection).toBe(true);

      await harness.feature.actions.g2SetWearDetection(!toggles().wearDetection);

      const sent = G2SettingProto.parse(harness.responder.seenSettingInfos.at(-1) ?? new Uint8Array());
      expect(sent.info?.wearDetection).toBe(0);
      expect(toggles().wearDetection).toBe(false);
    } finally {
      await harness.dispose();
    }
  });

  it('fails a setting at once when its acknowledgement carries a nonzero outer result code', async () => {
    const harness = createHarness();
    try {
      harness.g2Connection.g2ResultCode = 9;
      await harness.feature.actions.g2SetSilentMode(true);
      expect(harness.settings().silentMode).toBeNull();
      expect(harness.settings().lastAck).toMatchObject({
        label: 'G2_SILENT_TX',
        ok: false,
        error: expect.stringContaining('result code 9'),
      });

      await harness.feature.actions.g2RefreshConfig();
      expect(harness.snapshot().errorState?.message).toContain('result code 9');
      expect(harness.settings().battery).toBeNull();
    } finally {
      await harness.dispose();
    }
  });
});
