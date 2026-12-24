import { encodeUtf8 } from '../byte/utf8.js';
import { ProtoReader, ProtoWriter } from './proto.js';

export const G2Sid = {
  UI_DASHBOARD: 0x01,
  UI_MENU: 0x03,
  UI_NOTIFICATION: 0x04,
  UI_TRANSLATE: 0x05,
  UI_TELEPROMPT: 0x06,
  UI_EVEN_AI: 0x07,
  UI_NAVIGATION: 0x08,
  UI_SETTING: 0x09,
  UI_TRANSCRIBE: 0x0a,
  UI_CONVERSATE: 0x0b,
  UI_QUICKLIST: 0x0c,
  SERVICE_SYNC_INFO: 0x0d,
  UI_HEALTH: 0x0e,
  UI_LOGGER: 0x0f,
  UI_ONBOARDING: 0x10,
  UI_TRACEPOINT: 0x11,
  UI_NOTE: 0x12,
  UI_AUDIO_REPORT: 0x13,
  UI_TERMINAL: 0x30,
  SERVICE_MODULE_DASHBOARD_EXT: 0x1f,
  SERVICE_MODULE_CONFIGURE: 0x20,
  UX_DEVICE_SETTINGS: 0x80,
  UX_GLASSES_CASE: 0x81,
  UX_RING_DATA_RELAY: 0x91,
  UX_OTA_TRANSMIT_CMD: 0xc0,
  UX_OTA_TRANSMIT_RAW_DATA: 0xc1,
  UX_EVEN_FILE_CMD: 0xc4,
  UX_EVEN_FILE_RAW: 0xc5,
  UX_EVEN_FILE_EXPORT: 0xc6,
  UI_EVENHUB: 0xe0,
};

export const DevCfgCmd = {
  AUTH: 4,
  PIPE_ROLE_CHANGE: 5,
  RING_INFO: 6,
  CONN_PARAM: 7,
  DISCONNECT: 8,
  UNPAIR: 9,
  COMMAND_EXCEPTION: 10,
  SET_DEVICE_INFO: 11,
  GET_DEVICE_INFO: 12,
  RESTORE_FACTORY: 13,
  BASE_HEARTBEAT: 14,
  QUICK_RESTART: 15,
  TIME_SYNC: 128,
  AUD_CONTROL: 129,
  HEARTBEAT_CFG: 130,
  HEARTBEAT_REPORT: 132,
  FIELD_AUTH: 3,
  FIELD_PIPE_ROLE: 4,
  FIELD_RING_INFO: 5,
  FIELD_CONN_PARAM: 6,
  FIELD_DISCONNECT: 7,
  FIELD_UNPAIR: 8,
  FIELD_COMMAND_EXCEPTION: 9,
  FIELD_SET_DEVICE_INFO: 10,
  FIELD_GET_DEVICE_INFO: 11,
  FIELD_RESTORE_FACTORY: 12,
  FIELD_BASE_HEARTBEAT: 13,
  FIELD_QUICK_RESTART: 14,
  FIELD_TIME_SYNC: 128,
  FIELD_AUD_CONTROL: 129,
  FIELD_HEARTBEAT_CFG: 130,
  FIELD_HEARTBEAT_REPORT: 132,
};

export const DeviceKind = {
  RING: 0,
  GLASSES: 1,
  RING_GLASSES: 2,
  PHONE_ANDROID: 4,
};

export const GlassesRole = {
  BOTH: 0,
  RIGHT: 1,
};

export interface AuthMgrMsg {
  secAuth: boolean;
  phoneType: number;
  result: number;
}

export interface PipeRoleMsg {
  asCmdRole: number;
  result: number;
}

export interface TimeSyncMsg {
  timestamp: bigint;
  timezone: bigint;
  result: number;
}

export interface HeartbeatReportMsg {
  utc: bigint;
  rightSoc: number;
  leftSoc: number;
}

export interface HeartbeatCfgMsg {
  enable: boolean;
  intervalS: number;
  result: number;
}

export interface RingInfoMsg {
  connectRing: boolean;
  ringMac: Uint8Array;
  ringName: string;
  connRet: number;
  result: number;
}

export interface DevCfgEvent {
  commandId: number;
  magic: number;
  authMgr: AuthMgrMsg | null;
  roleChange: PipeRoleMsg | null;
  timeSync: TimeSyncMsg | null;
  heartbeatReport: HeartbeatReportMsg | null;
  heartbeatCfg: HeartbeatCfgMsg | null;
  ringInfo: RingInfoMsg | null;
  result: number | null;
}

export class DevCfgProto {
  private constructor() {}

  static packageWith(
    commandId: number,
    magic: number,
    payloadField: number | null = null,
    payload: Uint8Array | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, commandId);
    writer.intAlways(2, magic);
    if (payloadField !== null && payload !== null) writer.message(payloadField, payload);
    return writer.toByteArray();
  }

  static authMgr(
    secAuth: boolean,
    phoneType: number = DeviceKind.PHONE_ANDROID,
    result = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.boolAlways(1, secAuth);
    writer.intAlways(2, phoneType);
    if (result !== 0) writer.int(3, result);
    return writer.toByteArray();
  }

  static pipeRoleChange(
    asCmdRole: number = GlassesRole.RIGHT,
    result = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, asCmdRole);
    if (result !== 0) writer.int(2, result);
    return writer.toByteArray();
  }

  static timeSync(
    epochSeconds: bigint,
    timezoneQuarterHours: bigint,
    result = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.int64Always(1, epochSeconds);
    writer.int64Always(2, timezoneQuarterHours);
    if (result !== 0) writer.int(3, result);
    return writer.toByteArray();
  }

  static emptyResultMessage(): Uint8Array {
    return new Uint8Array(0);
  }

  static heartbeatCfg(enable: boolean, intervalS: number, result = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.boolAlways(1, enable);
    writer.intAlways(2, intervalS);
    if (result !== 0) writer.int(3, result);
    return writer.toByteArray();
  }

  static ringInfo(
    connectRing: boolean,
    ringMac: Uint8Array | null = null,
    ringName: string | null = null,
    connRet = 0,
    result = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.boolAlways(1, connectRing);
    if (ringMac !== null && ringMac.length > 0) writer.bytesAlways(2, ringMac);
    if (ringName !== null && ringName.length > 0) {
      writer.bytesAlways(3, encodeUtf8(ringName));
    }
    if (connRet !== 0) writer.intAlways(4, connRet);
    if (result !== 0) writer.intAlways(5, result);
    return writer.toByteArray();
  }

  static unpairInfo(
    dev: number,
    ringMac: Uint8Array | null = null,
    result = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, dev);
    if (ringMac !== null && ringMac.length > 0) writer.bytesAlways(2, ringMac);
    if (result !== 0) writer.intAlways(3, result);
    return writer.toByteArray();
  }

  static parse(payload: Uint8Array): DevCfgEvent {
    const reader = new ProtoReader(payload);
    const commandId = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;
    const authMgrMessage = reader.message(DevCfgCmd.FIELD_AUTH);
    const authMgr: AuthMgrMsg | null =
      authMgrMessage === null
        ? null
        : {
            secAuth: authMgrMessage.bool(1) ?? false,
            phoneType: authMgrMessage.int(2) ?? 0,
            result: authMgrMessage.int(3) ?? 0,
          };
    const roleChangeMessage = reader.message(DevCfgCmd.FIELD_PIPE_ROLE);
    const roleChange: PipeRoleMsg | null =
      roleChangeMessage === null
        ? null
        : {
            asCmdRole: roleChangeMessage.int(1) ?? 0,
            result: roleChangeMessage.int(2) ?? 0,
          };
    const timeSyncMessage = reader.message(DevCfgCmd.FIELD_TIME_SYNC);
    const timeSync: TimeSyncMsg | null =
      timeSyncMessage === null
        ? null
        : {
            timestamp: timeSyncMessage.varint(1) ?? 0n,
            timezone: timeSyncMessage.varint(2) ?? 0n,
            result: timeSyncMessage.int(3) ?? 0,
          };
    const heartbeatReportMessage = reader.message(DevCfgCmd.FIELD_HEARTBEAT_REPORT);
    const heartbeatReport: HeartbeatReportMsg | null =
      heartbeatReportMessage === null
        ? null
        : {
            utc: heartbeatReportMessage.varint(1) ?? 0n,
            rightSoc: heartbeatReportMessage.int(2) ?? 0,
            leftSoc: heartbeatReportMessage.int(3) ?? 0,
          };
    const heartbeatCfgMessage = reader.message(DevCfgCmd.FIELD_HEARTBEAT_CFG);
    const heartbeatCfg: HeartbeatCfgMsg | null =
      heartbeatCfgMessage === null
        ? null
        : {
            enable: heartbeatCfgMessage.bool(1) ?? false,
            intervalS: heartbeatCfgMessage.int(2) ?? 0,
            result: heartbeatCfgMessage.int(3) ?? 0,
          };
    const ringInfoMessage = reader.message(DevCfgCmd.FIELD_RING_INFO);
    const ringInfo: RingInfoMsg | null =
      ringInfoMessage === null
        ? null
        : {
            connectRing: ringInfoMessage.bool(1) ?? false,
            ringMac: ringInfoMessage.bytes(2) ?? new Uint8Array(0),
            ringName: ringInfoMessage.string(3) ?? '',
            connRet: ringInfoMessage.int(4) ?? 0,
            result: ringInfoMessage.int(5) ?? 0,
          };
    return {
      commandId,
      magic,
      authMgr,
      roleChange,
      timeSync,
      heartbeatReport,
      heartbeatCfg,
      ringInfo,
      result: reader.has(3) && authMgr === null ? reader.int(3) : null,
    };
  }
}

export const G2SettingCommand = {
  NONE: 0,
  DEVICE_RECEIVE_INFO: 1,
  DEVICE_RECEIVE_REQUEST: 2,
  DEVICE_RESPOND_TO_APP: 4,
};

const SHORTCUT_APP_LABELS: ReadonlyArray<readonly [number, string]> = [
  [0, 'None'],
  [1, 'Even AI'],
  [2, 'Menu'],
  [3, 'Quick note'],
  [4, 'Quicklist'],
  [5, 'Notifications'],
  [6, 'Conversation'],
  [7, 'Translate'],
  [8, 'Teleprompter'],
  [9, 'Navigation'],
  [10, 'Terminal'],
  [11, 'Note'],
  [12, 'EvenHub'],
];

export const ShortcutApp = {
  NONE: 0,
  EVEN_AI: 1,
  MENU: 2,
  QUICK_NOTE: 3,
  QUICKLIST: 4,
  NOTIFICATION: 5,
  CONVERSATE: 6,
  TRANSLATE: 7,
  TELEPROMPT: 8,
  NAVIGATE: 9,
  TERMINAL: 10,
  NOTE: 11,
  EVENHUB: 12,
  labels: SHORTCUT_APP_LABELS,
};

export class InfoFromAppBuilder {
  private readonly root = new ProtoWriter();

  brightness(
    autoAdjust: number | null = null,
    brightnessLevel: number | null = null,
    leftCalibration: number | null = null,
    rightCalibration: number | null = null,
  ): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    if (autoAdjust !== null) writer.intAlways(1, autoAdjust);
    if (brightnessLevel !== null) writer.intAlways(2, brightnessLevel);
    if (leftCalibration !== null) writer.intAlways(3, leftCalibration);
    if (rightCalibration !== null) writer.intAlways(4, rightCalibration);
    this.root.message(1, writer.toByteArray());
    return this;
  }

  yCoordinate(level: number): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, level);
    this.root.message(2, writer.toByteArray());
    return this;
  }

  xCoordinate(level: number): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, level);
    this.root.message(3, writer.toByteArray());
    return this;
  }

  headUp(
    switchValue: number | null,
    angle: number | null,
    calibrationSwitch: number | null = null,
    calibration: number | null = null,
  ): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    if (switchValue !== null) writer.intAlways(1, switchValue);
    if (angle !== null) writer.intAlways(2, angle);
    if (calibrationSwitch !== null) writer.intAlways(3, calibrationSwitch);
    if (calibration !== null) writer.intAlways(4, calibration);
    this.root.message(4, writer.toByteArray());
    return this;
  }

  wearDetection(on: boolean): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, on ? 1 : 0);
    this.root.message(5, writer.toByteArray());
    return this;
  }

  silentMode(on: boolean): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, on ? 1 : 0);
    this.root.message(6, writer.toByteArray());
    return this;
  }

  appPage(page: number): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, page);
    this.root.message(7, writer.toByteArray());
    return this;
  }

  killAllFeature(value: number): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, value);
    this.root.message(8, writer.toByteArray());
    return this;
  }

  universe(
    unitFormat: number,
    distanceUnit: number,
    timeFormat: number,
    dateFormat: number,
    temperatureUnit: number,
  ): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, unitFormat);
    writer.intAlways(2, distanceUnit);
    writer.intAlways(3, timeFormat);
    writer.intAlways(4, dateFormat);
    writer.intAlways(5, temperatureUnit);
    this.root.message(9, writer.toByteArray());
    return this;
  }

  gestureControl(screenOn: number, operationType: number, appType: number): InfoFromAppBuilder {
    const item = new ProtoWriter();
    item.intAlways(1, screenOn);
    item.intAlways(2, operationType);
    item.intAlways(3, appType);
    const list = new ProtoWriter();
    list.message(1, item.toByteArray());
    this.root.message(10, list.toByteArray());
    return this;
  }

  gestureControlList(
    items: ReadonlyArray<readonly [number, number, number]>,
  ): InfoFromAppBuilder {
    const list = new ProtoWriter();
    for (const [screenOn, operationType, appType] of items) {
      const item = new ProtoWriter();
      item.intAlways(1, screenOn);
      item.intAlways(2, operationType);
      item.intAlways(3, appType);
      list.message(1, item.toByteArray());
    }
    this.root.message(10, list.toByteArray());
    return this;
  }

  dominantHand(hand: number, ringMac: Uint8Array | null = null): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, hand);
    if (ringMac !== null && ringMac.length > 0) writer.bytesAlways(2, ringMac);
    this.root.message(11, writer.toByteArray());
    return this;
  }

  controlDevice(turnOnDevice: number): InfoFromAppBuilder {
    const writer = new ProtoWriter();
    writer.intAlways(1, turnOnDevice);
    this.root.message(12, writer.toByteArray());
    return this;
  }

  shortcutGlasses(
    application: number,
    target = 0,
    evenhubWidgetId: number | null = null,
    evenhubName: string | null = null,
  ): InfoFromAppBuilder {
    const glasses = new ProtoWriter();
    glasses.intAlways(1, target);
    glasses.intAlways(2, application);
    if (evenhubWidgetId !== null) glasses.intAlways(3, evenhubWidgetId);
    if (evenhubName !== null) glasses.stringAlways(4, evenhubName);
    const shortcut = new ProtoWriter();
    shortcut.message(1, glasses.toByteArray());
    this.root.message(13, shortcut.toByteArray());
    return this;
  }

  shortcutRing(
    application: number,
    displayOffEnable: boolean | null = null,
    evenhubWidgetId: number | null = null,
    evenhubName: string | null = null,
  ): InfoFromAppBuilder {
    const ring = new ProtoWriter();
    ring.intAlways(1, application);
    if (displayOffEnable !== null) ring.boolAlways(2, displayOffEnable);
    if (evenhubWidgetId !== null) ring.intAlways(3, evenhubWidgetId);
    if (evenhubName !== null) ring.stringAlways(4, evenhubName);
    const shortcut = new ProtoWriter();
    shortcut.message(2, ring.toByteArray());
    this.root.message(13, shortcut.toByteArray());
    return this;
  }

  build(): Uint8Array {
    return this.root.toByteArray();
  }
}

export interface InfoState {
  autoAdjust: number | null;
  brightnessLevel: number | null;
  leftCalibration: number | null;
  rightCalibration: number | null;
  yCoordinate: number | null;
  xCoordinate: number | null;
  headUpSwitch: number | null;
  headUpAngle: number | null;
  headUpCalibrationSwitch: number | null;
  headUpCalibration: number | null;
  wearDetection: number | null;
  silentMode: number | null;
  appPage: number | null;
  killAllFeature: number | null;
  unitFormat: number | null;
  distanceUnit: number | null;
  timeFormat: number | null;
  dateFormat: number | null;
  temperatureUnit: number | null;
  dominantHand: number | null;
  ringMac: Uint8Array | null;
  shortcutGlassesApp: number | null;
  shortcutRingApp: number | null;
  shortcutRingDisplayOff: boolean | null;
}

export interface DeviceReport {
  settingInfoType: number | null;
  autoBrightnessLevel: number | null;
  yCoordinateLevel: number | null;
  xCoordinateLevel: number | null;
  leftSoftwareVersion: string | null;
  rightSoftwareVersion: string | null;
  headUpSwitch: number | null;
  headUpAngle: number | null;
  headUpAngleCalibration: number | null;
  wearDetectionSwitch: number | null;
  deviceRunningStatus: number | null;
  battery: number | null;
  chargingStatus: number | null;
  silentModeSwitch: number | null;
  leftCalibration: number | null;
  rightCalibration: number | null;
  headUpRecalibrationSuccess: number | null;
  autoBrightnessSwitch: number | null;
  unreadMessageCount: number | null;
}

export interface DeviceSendInfo {
  currentRecalibrationStatus: number | null;
  silentModeSwitch: number | null;
}

export interface DeviceRespond {
  packageId: number;
  receiveFlag: number;
}

export interface AppRespond {
  packageId: number;
  receiveFlag: number;
}

export interface G2SettingEvent {
  commandId: number;
  magic: number;
  info: InfoState | null;
  report: DeviceReport | null;
  sendInfo: DeviceSendInfo | null;
  deviceRespond: DeviceRespond | null;
  appRespond: AppRespond | null;
}

function optInt(reader: ProtoReader, field: number): number | null {
  return reader.has(field) ? reader.int(field) ?? 0 : null;
}

function optIntFrom(message: ProtoReader | null, field: number): number | null {
  return message === null ? null : optInt(message, field);
}

function parseInfo(reader: ProtoReader): InfoState {
  const brightness = reader.message(1);
  const yCoordinate = reader.message(2);
  const xCoordinate = reader.message(3);
  const headUp = reader.message(4);
  const wearDetection = reader.message(5);
  const silentMode = reader.message(6);
  const appPage = reader.message(7);
  const killAllFeature = reader.message(8);
  const universe = reader.message(9);
  const hand = reader.message(11);
  const shortcut = reader.message(13);
  const scGlasses = shortcut === null ? null : shortcut.message(1);
  const scRing = shortcut === null ? null : shortcut.message(2);
  return {
    autoAdjust: optIntFrom(brightness, 1),
    brightnessLevel: optIntFrom(brightness, 2),
    leftCalibration: optIntFrom(brightness, 3),
    rightCalibration: optIntFrom(brightness, 4),
    yCoordinate: optIntFrom(yCoordinate, 1),
    xCoordinate: optIntFrom(xCoordinate, 1),
    headUpSwitch: optIntFrom(headUp, 1),
    headUpAngle: optIntFrom(headUp, 2),
    headUpCalibrationSwitch: optIntFrom(headUp, 3),
    headUpCalibration: optIntFrom(headUp, 4),
    wearDetection: optIntFrom(wearDetection, 1),
    silentMode: optIntFrom(silentMode, 1),
    appPage: optIntFrom(appPage, 1),
    killAllFeature: optIntFrom(killAllFeature, 1),
    unitFormat: optIntFrom(universe, 1),
    distanceUnit: optIntFrom(universe, 2),
    timeFormat: optIntFrom(universe, 3),
    dateFormat: optIntFrom(universe, 4),
    temperatureUnit: optIntFrom(universe, 5),
    dominantHand: optIntFrom(hand, 1),
    ringMac: hand === null ? null : hand.bytes(2),
    shortcutGlassesApp: optIntFrom(scGlasses, 2),
    shortcutRingApp: optIntFrom(scRing, 1),
    shortcutRingDisplayOff:
      scRing === null ? null : scRing.has(2) ? scRing.bool(2) : null,
  };
}

function parseReport(reader: ProtoReader): DeviceReport {
  return {
    settingInfoType: optInt(reader, 1),
    autoBrightnessLevel: optInt(reader, 2),
    yCoordinateLevel: optInt(reader, 3),
    xCoordinateLevel: optInt(reader, 4),
    leftSoftwareVersion: reader.has(5) ? reader.string(5) : null,
    rightSoftwareVersion: reader.has(6) ? reader.string(6) : null,
    headUpSwitch: optInt(reader, 7),
    headUpAngle: optInt(reader, 8),
    headUpAngleCalibration: optInt(reader, 9),
    wearDetectionSwitch: optInt(reader, 10),
    deviceRunningStatus: optInt(reader, 11),
    battery: optInt(reader, 12),
    chargingStatus: optInt(reader, 13),
    silentModeSwitch: optInt(reader, 14),
    leftCalibration: optInt(reader, 15),
    rightCalibration: optInt(reader, 16),
    headUpRecalibrationSuccess: optInt(reader, 17),
    autoBrightnessSwitch: optInt(reader, 18),
    unreadMessageCount: optInt(reader, 19),
  };
}

export class G2SettingProto {
  private constructor() {}

  static packageWith(
    commandId: number,
    magic: number,
    payloadField: number | null = null,
    payload: Uint8Array | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, commandId);
    writer.intAlways(2, magic);
    if (payloadField !== null && payload !== null) writer.message(payloadField, payload);
    return writer.toByteArray();
  }

  static infoPackage(magic: number, info: Uint8Array): Uint8Array {
    return G2SettingProto.packageWith(
      G2SettingCommand.DEVICE_RECEIVE_INFO,
      magic,
      3,
      info,
    );
  }

  static requestPackage(magic: number, settingInfoType: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, settingInfoType);
    return G2SettingProto.packageWith(
      G2SettingCommand.DEVICE_RECEIVE_REQUEST,
      magic,
      4,
      writer.toByteArray(),
    );
  }

  static parse(payload: Uint8Array): G2SettingEvent {
    const reader = new ProtoReader(payload);
    const commandId = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;
    const infoMessage = reader.message(3);
    const info = infoMessage === null ? null : parseInfo(infoMessage);
    const reportMessage = reader.message(4);
    const report = reportMessage === null ? null : parseReport(reportMessage);
    const sendInfoMessage = reader.message(5);
    const sendInfo: DeviceSendInfo | null =
      sendInfoMessage === null
        ? null
        : {
            currentRecalibrationStatus: optInt(sendInfoMessage, 1),
            silentModeSwitch: optInt(sendInfoMessage, 2),
          };
    const respondMessage = reader.message(6);
    const deviceRespond: DeviceRespond | null =
      respondMessage === null
        ? null
        : {
            packageId: optInt(respondMessage, 1) ?? 0,
            receiveFlag: optInt(respondMessage, 2) ?? 0,
          };
    const appRespondMessage = reader.message(7);
    const appRespond: AppRespond | null =
      appRespondMessage === null
        ? null
        : {
            packageId: optInt(appRespondMessage, 1) ?? 0,
            receiveFlag: optInt(appRespondMessage, 2) ?? 0,
          };
    return { commandId, magic, info, report, sendInfo, deviceRespond, appRespond };
  }
}
