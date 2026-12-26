import { describe, expect, it } from 'vitest';
import { encodeHex } from '../src/hex.js';
import {
  DevCfgCmd,
  DevCfgProto,
  DeviceKind,
  G2SettingCommand,
  G2SettingProto,
  GlassesRole,
  InfoFromAppBuilder,
  ShortcutApp,
} from '../src/g2/g2-proto.js';
import { ProtoReader, ProtoWriter } from '../src/g2/proto.js';
import { requireAt, requireValue } from './helpers.js';

describe('G2ProtoTest', () => {
  it('encodes signed whitelist CRC and uint64 boundaries in at most ten bytes', () => {
    const bytes = (value: bigint) => encodeHex(new ProtoWriter().rawVarint(value).toByteArray()).toLowerCase();
    expect(bytes(-931281389n)).toBe('938cf7c3fcffffffff01');
    expect(bytes((1n << 63n) - 1n)).toBe('ffffffffffffffff7f');
    expect(bytes(1n << 63n)).toBe('80808080808080808001');
    expect(bytes(-1n)).toBe('ffffffffffffffffff01');
  });

  it('protoVarintHandlesNegativeLong', () => {
    const written = new ProtoWriter().int64(2, -20n).toByteArray();
    expect(written[0]).toBe(0x10);
    expect(written.length).toBe(11);
    const reader = new ProtoReader(written);
    expect(reader.varint(2)).toBe(-20n);
  });

  it('devCfgAuthPackageRoundTrip', () => {
    const payload = DevCfgProto.packageWith(
      DevCfgCmd.AUTH,
      7,
      DevCfgCmd.FIELD_AUTH,
      DevCfgProto.authMgr(true, DeviceKind.PHONE_ANDROID),
    );
    const event = DevCfgProto.parse(payload);
    expect(event.commandId).toBe(DevCfgCmd.AUTH);
    expect(event.magic).toBe(7);
    expect(event.authMgr).not.toBeNull();
    const auth = requireValue(event.authMgr, 'authMgr');
    expect(auth.secAuth).toBe(true);
    expect(auth.phoneType).toBe(DeviceKind.PHONE_ANDROID);
  });

  it('devCfgTimeSyncAndHeartbeatReport', () => {
    const timeSync = DevCfgProto.packageWith(
      DevCfgCmd.TIME_SYNC,
      3,
      DevCfgCmd.FIELD_TIME_SYNC,
      DevCfgProto.timeSync(1760000000n, -20n),
    );
    const event = DevCfgProto.parse(timeSync);
    expect(event.commandId).toBe(DevCfgCmd.TIME_SYNC);
    const parsedTimeSync = requireValue(event.timeSync, 'timeSync');
    expect(parsedTimeSync.timestamp).toBe(1760000000n);
    expect(parsedTimeSync.timezone).toBe(-20n);
    const heartbeatBytes = new ProtoWriter()
      .int(1, 123456)
      .int(2, 88)
      .int(3, 81)
      .toByteArray();
    const heartbeat = DevCfgProto.packageWith(
      DevCfgCmd.HEARTBEAT_REPORT,
      4,
      DevCfgCmd.FIELD_HEARTBEAT_REPORT,
      heartbeatBytes,
    );
    const heartbeatEvent = DevCfgProto.parse(heartbeat);
    expect(heartbeatEvent.commandId).toBe(DevCfgCmd.HEARTBEAT_REPORT);
    const report = requireValue(heartbeatEvent.heartbeatReport, 'heartbeatReport');
    expect(report.rightSoc).toBe(88);
    expect(report.leftSoc).toBe(81);
  });

  it('settingInfoBrightnessRoundTrip', () => {
    const info = new InfoFromAppBuilder().brightness(0, 73).build();
    const payload = G2SettingProto.infoPackage(9, info);
    const event = G2SettingProto.parse(payload);
    expect(event.commandId).toBe(G2SettingCommand.DEVICE_RECEIVE_INFO);
    expect(event.magic).toBe(9);
    expect(event.info).not.toBeNull();
    const parsed = requireValue(event.info, 'info');
    expect(parsed.brightnessLevel).toBe(73);
    expect(parsed.autoAdjust).toBe(0);
  });

  it('settingInfoNestedFields', () => {
    const info = new InfoFromAppBuilder()
      .headUp(1, 30, 0, 1)
      .silentMode(true)
      .wearDetection(false)
      .xCoordinate(4)
      .yCoordinate(2)
      .dominantHand(1)
      .shortcutGlasses(ShortcutApp.EVEN_AI)
      .build();
    const event = G2SettingProto.parse(G2SettingProto.infoPackage(5, info));
    const parsed = requireValue(event.info, 'info');
    expect(parsed.headUpSwitch).toBe(1);
    expect(parsed.headUpAngle).toBe(30);
    expect(parsed.headUpCalibrationSwitch).toBe(0);
    expect(parsed.headUpCalibration).toBe(1);
    expect(parsed.silentMode).toBe(1);
    expect(parsed.wearDetection).toBe(0);
    expect(parsed.xCoordinate).toBe(4);
    expect(parsed.yCoordinate).toBe(2);
  });

  it('settingRequestAndReportParsing', () => {
    const request = G2SettingProto.requestPackage(11, 1);
    const requestEvent = G2SettingProto.parse(request);
    expect(requestEvent.commandId).toBe(G2SettingCommand.DEVICE_RECEIVE_REQUEST);
    expect(requestEvent.magic).toBe(11);

    const reportBytes = new ProtoWriter()
      .intAlways(1, 1)
      .intAlways(2, 35)
      .intAlways(3, 2)
      .intAlways(4, 4)
      .string(5, '2.2.2.20')
      .string(6, '2.2.2.21')
      .intAlways(7, 1)
      .intAlways(8, 30)
      .intAlways(10, 1)
      .intAlways(12, 90)
      .intAlways(13, 1)
      .intAlways(14, 0)
      .intAlways(18, 1)
      .intAlways(19, 3)
      .toByteArray();
    const payload = G2SettingProto.packageWith(
      G2SettingCommand.DEVICE_RECEIVE_REQUEST,
      12,
      4,
      reportBytes,
    );
    const event = G2SettingProto.parse(payload);
    expect(event.magic).toBe(12);
    const report = requireValue(event.report, 'report');
    expect(report.battery).toBe(90);
    expect(report.chargingStatus).toBe(1);
    expect(report.leftSoftwareVersion).toBe('2.2.2.20');
    expect(report.rightSoftwareVersion).toBe('2.2.2.21');
    expect(report.autoBrightnessLevel).toBe(35);
    expect(report.autoBrightnessSwitch).toBe(1);
    expect(report.headUpSwitch).toBe(1);
    expect(report.headUpAngle).toBe(30);
    expect(report.wearDetectionSwitch).toBe(1);
    expect(report.silentModeSwitch).toBe(0);
    expect(report.unreadMessageCount).toBe(3);
  });

  it('deviceRespondParsed', () => {
    const response = new ProtoWriter().intAlways(1, 42).intAlways(2, 0).toByteArray();
    const payload = G2SettingProto.packageWith(
      G2SettingCommand.DEVICE_RESPOND_TO_APP,
      1,
      6,
      response,
    );
    const event = G2SettingProto.parse(payload);
    const respond = requireValue(event.deviceRespond, 'deviceRespond');
    expect(respond.packageId).toBe(42);
    expect(respond.receiveFlag).toBe(0);
    expect(event.report).toBeNull();
  });

  it('ringInfoAndUnpairInfoEncodeExplicitValues', () => {
    const mac = Uint8Array.from([0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);
    const ringInfo = DevCfgProto.packageWith(
      DevCfgCmd.RING_INFO,
      9,
      DevCfgCmd.FIELD_RING_INFO,
      DevCfgProto.ringInfo(true, mac, 'EVEN R1_445566'),
    );
    const event = DevCfgProto.parse(ringInfo);
    expect(event.commandId).toBe(DevCfgCmd.RING_INFO);
    const parsedRing = requireValue(event.ringInfo, 'ringInfo');
    expect(parsedRing.connectRing).toBe(true);
    expect(encodeHex(parsedRing.ringMac)).toBe('112233445566');
    expect(parsedRing.ringName).toBe('EVEN R1_445566');

    const unpair = DevCfgProto.packageWith(
      DevCfgCmd.UNPAIR,
      10,
      DevCfgCmd.FIELD_UNPAIR,
      DevCfgProto.unpairInfo(DeviceKind.RING, mac),
    );
    const rawUnpair = requireValue(
      new ProtoReader(unpair).message(DevCfgCmd.FIELD_UNPAIR),
      'unpairInfo message',
    );
    expect(rawUnpair.has(1)).toBe(true);
    expect(rawUnpair.int(1)).toBe(DeviceKind.RING);
    expect(encodeHex(requireValue(rawUnpair.bytes(2), 'ringMac'))).toBe('112233445566');
  });

  it('dominantHandAndInfoEchoParse', () => {
    const mac = Uint8Array.from([0x66, 0x55, 0x44, 0x33, 0x22, 0x11]);
    const info = new InfoFromAppBuilder()
      .dominantHand(1, mac)
      .universe(1, 2, 0, 1, 2)
      .shortcutRing(7, true)
      .build();
    const handMessage = requireValue(new ProtoReader(info).message(11), 'hand message');
    expect(handMessage.int(1)).toBe(1);
    expect(handMessage.bytes(2)).toEqual(mac);

    const payload = G2SettingProto.infoPackage(3, info);
    const event = G2SettingProto.parse(payload);
    const parsed = requireValue(event.info, 'info');
    expect(parsed.dominantHand).toBe(1);
    expect(parsed.ringMac).toEqual(mac);
    expect(parsed.unitFormat).toBe(1);
    expect(parsed.distanceUnit).toBe(2);
    expect(parsed.timeFormat).toBe(0);
    expect(parsed.dateFormat).toBe(1);
    expect(parsed.temperatureUnit).toBe(2);
    expect(parsed.shortcutRingApp).toBe(7);
    expect(parsed.shortcutRingDisplayOff).toBe(true);
  });
});

describe('G2ProtoPortableCoverage', () => {
  it('protoWriterSkipsDefaultsAndEncodesExplicitValueTypes', () => {
    const skipped = new ProtoWriter()
      .int(1, 0)
      .int64(2, 0n)
      .bool(3, false)
      .string(4, '')
      .bytes(5, new Uint8Array(0))
      .double(6, 0)
      .float(7, 0)
      .packedVarints(8, [])
      .toByteArray();
    expect(skipped).toEqual(new Uint8Array(0));

    const encoded = new ProtoWriter()
      .intAlways(1, 0)
      .int64Always(2, -20n)
      .boolAlways(3, false)
      .stringAlways(4, '\uC548\uB155')
      .bytesAlways(5, new Uint8Array(0))
      .doubleAlways(6, 1.5)
      .floatAlways(7, -2.25)
      .fixed64(8, -123n)
      .packedVarints(9, [1, -2, 300])
      .toByteArray();
    const reader = new ProtoReader(encoded);
    expect(reader.int(1)).toBe(0);
    expect(reader.varint(2)).toBe(-20n);
    expect(reader.bool(3)).toBe(false);
    expect(reader.string(4)).toBe('\uC548\uB155');
    const stringField = reader.all().find((field) => field.number === 4);
    expect(stringField?.bytes?.length).toBe(6);
    expect(reader.has(5)).toBe(true);
    expect(reader.bytes(5)).toEqual(new Uint8Array(0));
    expect(reader.double(6)).toBe(1.5);
    expect(reader.float(7)).toBe(-2.25);
    expect(reader.fixed64(8)).toBe(-123n);
    expect(reader.repeatedInts(9)).toEqual([1, -2, 300]);
    expect(reader.repeatedVarints(9)).toEqual([1n, -2n, 300n]);
  });

  it('protoReaderSupportsRepeatedMessagesAndLastValueLookup', () => {
    const encoded = new ProtoWriter()
      .varint(10, 1n)
      .varint(10, -2n)
      .packedVarints(10, [3, -4])
      .string(11, 'one')
      .string(11, 'two')
      .message(12, new ProtoWriter().intAlways(1, 7).toByteArray())
      .message(12, new ProtoWriter().intAlways(1, 8).toByteArray())
      .doubleAlways(13, 1.25)
      .doubleAlways(13, -2.5)
      .fixed64(14, -123n)
      .toByteArray();
    const reader = new ProtoReader(encoded);
    expect(reader.repeatedInts(10)).toEqual([1, -2, 3, -4]);
    expect(reader.repeatedVarints(10)).toEqual([1n, -2n, 3n, -4n]);
    expect(reader.repeatedStrings(11)).toEqual(['one', 'two']);
    expect(reader.string(11)).toBe('two');
    const messages = reader.messages(12);
    expect(messages.map((message) => message.int(1))).toEqual([7, 8]);
    expect(reader.message(12)?.int(1)).toBe(8);
    expect(reader.repeatedDoubles(13)).toEqual([1.25, -2.5]);
    expect(reader.double(13)).toBe(-2.5);
    expect(reader.fixed64(14)).toBe(-123n);
  });

  it('protoReaderStopsAtMalformedTailWithoutThrowing', () => {
    const truncatedVarint = new ProtoReader(Uint8Array.from([0x08, 0x01, 0x10, 0x80]));
    expect(truncatedVarint.int(1)).toBe(1);
    expect(truncatedVarint.has(2)).toBe(false);

    const truncatedLength = new ProtoReader(Uint8Array.from([0x08, 0x01, 0x12, 0x05, 0x2a]));
    expect(truncatedLength.int(1)).toBe(1);
    expect(truncatedLength.has(2)).toBe(false);

    const invalidWire = new ProtoReader(Uint8Array.from([0x08, 0x01, 0x0b]));
    expect(invalidWire.int(1)).toBe(1);
    expect(invalidWire.all()).toHaveLength(1);

    expect(new ProtoReader(Uint8Array.from([0x00])).all()).toEqual([]);
    const packedTail = new ProtoWriter()
      .message(5, Uint8Array.from([0x01, 0x80]))
      .toByteArray();
    expect(new ProtoReader(packedTail).repeatedInts(5)).toEqual([1]);
    expect(() => new ProtoReader(Uint8Array.from([1]), 2)).toThrow(RangeError);
  });

  it('devCfgPipeRoleHeartbeatCfgAndTopLevelResult', () => {
    const pipePayload = DevCfgProto.packageWith(
      DevCfgCmd.PIPE_ROLE_CHANGE,
      2,
      DevCfgCmd.FIELD_PIPE_ROLE,
      DevCfgProto.pipeRoleChange(),
    );
    const pipeEvent = DevCfgProto.parse(pipePayload);
    expect(pipeEvent.commandId).toBe(DevCfgCmd.PIPE_ROLE_CHANGE);
    const role = requireValue(pipeEvent.roleChange, 'roleChange');
    expect(role.asCmdRole).toBe(GlassesRole.RIGHT);
    expect(role.result).toBe(0);

    const cfgPayload = DevCfgProto.packageWith(
      DevCfgCmd.HEARTBEAT_CFG,
      3,
      DevCfgCmd.FIELD_HEARTBEAT_CFG,
      DevCfgProto.heartbeatCfg(false, 30, 2),
    );
    const cfgEvent = DevCfgProto.parse(cfgPayload);
    const cfg = requireValue(cfgEvent.heartbeatCfg, 'heartbeatCfg');
    expect(cfg.enable).toBe(false);
    expect(cfg.intervalS).toBe(30);
    expect(cfg.result).toBe(2);
    const rawCfg = new ProtoReader(DevCfgProto.heartbeatCfg(false, 0));
    expect(rawCfg.has(1)).toBe(true);
    expect(rawCfg.bool(1)).toBe(false);
    expect(rawCfg.int(2)).toBe(0);

    const topResult = new ProtoWriter()
      .intAlways(1, DevCfgCmd.AUTH)
      .intAlways(2, 4)
      .intAlways(3, 9)
      .toByteArray();
    const topEvent = DevCfgProto.parse(topResult);
    expect(topEvent.authMgr).toBeNull();
    expect(topEvent.result).toBe(9);
    const authEvent = DevCfgProto.parse(
      DevCfgProto.packageWith(
        DevCfgCmd.AUTH,
        7,
        DevCfgCmd.FIELD_AUTH,
        DevCfgProto.authMgr(true),
      ),
    );
    expect(authEvent.authMgr).not.toBeNull();
    expect(authEvent.result).toBeNull();
  });

  it('settingSendInfoAndAppRespondParsed', () => {
    const sendInfo = new ProtoWriter().intAlways(1, 2).intAlways(2, 0).toByteArray();
    const appRespond = new ProtoWriter().intAlways(1, 77).intAlways(2, 1).toByteArray();
    const payload = new ProtoWriter()
      .intAlways(1, G2SettingCommand.DEVICE_RESPOND_TO_APP)
      .intAlways(2, 6)
      .message(5, sendInfo)
      .message(7, appRespond)
      .toByteArray();
    const event = G2SettingProto.parse(payload);
    expect(event.commandId).toBe(G2SettingCommand.DEVICE_RESPOND_TO_APP);
    expect(event.magic).toBe(6);
    const parsedSendInfo = requireValue(event.sendInfo, 'sendInfo');
    expect(parsedSendInfo.currentRecalibrationStatus).toBe(2);
    expect(parsedSendInfo.silentModeSwitch).toBe(0);
    const parsedAppRespond = requireValue(event.appRespond, 'appRespond');
    expect(parsedAppRespond.packageId).toBe(77);
    expect(parsedAppRespond.receiveFlag).toBe(1);
    expect(event.deviceRespond).toBeNull();
  });

  it('infoBuilderEncodesGestureShortcutAndControlFields', () => {
    const info = new InfoFromAppBuilder()
      .appPage(3)
      .killAllFeature(2)
      .gestureControl(1, 2, 3)
      .controlDevice(1)
      .shortcutGlasses(8, 1, 42, '\uC704\uC82F')
      .shortcutRing(9, false, 43, '\uB9C1')
      .build();
    const root = new ProtoReader(info);
    expect(root.message(7)?.int(1)).toBe(3);
    expect(root.message(8)?.int(1)).toBe(2);
    const gesture = requireValue(root.message(10), 'gesture');
    const gestureItem = requireValue(gesture.message(1), 'gesture item');
    expect(gestureItem.int(1)).toBe(1);
    expect(gestureItem.int(2)).toBe(2);
    expect(gestureItem.int(3)).toBe(3);
    expect(root.message(12)?.int(1)).toBe(1);

    const shortcuts = root.messages(13);
    expect(shortcuts).toHaveLength(2);
    const glassesShortcut = requireValue(
      requireAt(shortcuts, 0, 'glasses shortcut wrapper').message(1),
      'glasses shortcut',
    );
    expect(glassesShortcut.int(1)).toBe(1);
    expect(glassesShortcut.int(2)).toBe(8);
    expect(glassesShortcut.int(3)).toBe(42);
    expect(glassesShortcut.string(4)).toBe('\uC704\uC82F');

    const ringShortcut = requireValue(
      requireAt(shortcuts, 1, 'ring shortcut wrapper').message(2),
      'ring shortcut',
    );
    expect(ringShortcut.int(1)).toBe(9);
    expect(ringShortcut.has(2)).toBe(true);
    expect(ringShortcut.bool(2)).toBe(false);
    expect(ringShortcut.int(3)).toBe(43);
    expect(ringShortcut.string(4)).toBe('\uB9C1');
  });

  it('infoBuilderEncodesGestureControlLists', () => {
    const info = new InfoFromAppBuilder()
      .gestureControlList([
        [1, 2, 3],
        [4, 5, 6],
      ])
      .build();
    const root = new ProtoReader(info);
    const list = requireValue(root.message(10), 'gesture list');
    const items = list.messages(1);
    expect(items).toHaveLength(2);
    expect(items.map((item) => [item.int(1), item.int(2), item.int(3)])).toEqual([
      [1, 2, 3],
      [4, 5, 6],
    ]);
  });
});
