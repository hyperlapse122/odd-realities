import { sha256Hex as computeSha256Hex } from '../byte/sha256.js';
import { decodeUtf8, encodeUtf8 } from '../byte/utf8.js';
import { ProtoReader, ProtoWriter } from './proto.js';

/**
 * DashboardExt (0x1F) widget layout upload support for firmware 2.5.0.14.
 *
 * Upload command flow:
 *   0 APP_REQUEST_PB_FILE_INFO   AppRequestPbFileInfo{1 cmd}
 *   1 OS_RESPONSE_PB_FILE_INFO   OsResponsePbFileInfo{1 isPbFileExist,2 pbFileVersion,3 pbFileHashCode}
 *   2 APP_REQUEST_UPGRADE        AppRequestUpgradePbFile{...}
 *   3 OS_RESPONSE_UPGRADE_CMD    OsResponseUpgradePbFile{1 status}
 *   4 OS_NOTIFY_PB_FILE_TRANSMIT_START (device push) OsNotifyPbFileTransmitStart{1 cmd}
 *   5 APP_SEND_PB_FILE_DATA      AppSendPbFileData{1 sessionId,2 totalSize,3 compressMode,4 fragmentIndex,5 fragmentPacketSize,6 rawData}
 *   6 OS_RECEIVE_PB_FILE_DATA    OsResponsePbFileData{1 sessionId,2 totalSize,3 compressMode,4 fragmentIndex,5 fragmentPacketSize,6 OsStatus}
 *   7 OS_NOITFY_PB_FILE_UPDATE_SUCCESS (device push) OsNotifyPbFileUpdate{1 cmd}
 *
 * The payload file is `DashboardExtLayoutConfigureFile` (schema idx 116):
 *   1 pbFileVersion, 2 pbFileHashCode, 3 pos, 4 widgetCount,
 *   6 repeated widgetSeq, 7 watchfaceLayout, 8 repeated userExtCfg.
 */

export interface WatchfaceLayoutInput {
  clockType?: number;
  leftSelect?: number;
  rightSelect?: number;
  alignIndex?: number;
  dateEn?: number;
  temperatureEn?: number;
  worldClockCnt?: number;
}

export interface WatchfaceLayout {
  clockType: number;
  leftSelect: number;
  rightSelect: number;
  alignIndex: number;
  dateEn: number;
  temperatureEn: number;
  worldClockCnt: number;
}

export interface UserExtWidgetInput {
  name?: string;
  widgetPositionIndex?: number;
  userExtIndex?: number;
  containerType?: number;
  mini?: boolean;
  layoutX?: number;
  layoutY?: number;
  layoutHeight?: number;
  layoutLength?: number;
  iconRawData?: Uint8Array;
  setupStatus?: number;
}

export interface UserExtWidget {
  name: string;
  widgetPositionIndex: number;
  userExtIndex: number;
  containerType: number;
  mini: boolean;
  layoutX: number;
  layoutY: number;
  layoutHeight: number;
  layoutLength: number;
  iconRawData: Uint8Array;
  setupStatus: number;
}

export interface LayoutFileInput {
  pbFileVersion?: string;
  pbFileHashCode?: string;
  pos?: number;
  widgetSeq?: readonly number[];
  watchfaceLayout?: WatchfaceLayoutInput;
  userExtCfg?: readonly UserExtWidgetInput[];
}

export interface LayoutFile {
  pbFileVersion: string;
  pbFileHashCode: string;
  pos: number;
  widgetSeq: readonly number[];
  watchfaceLayout: WatchfaceLayout;
  userExtCfg: readonly UserExtWidget[];
  readonly widgetCount: number;
}

export interface ParsedLayout {
  version: string;
  hash: string;
  pos: number;
  widgetCount: number;
  widgetSeq: number[];
  userExtNames: string[];
  watchfacePresent: boolean;
}

const CMD_REQUEST_INFO = 0;
const CMD_RESPONSE_INFO = 1;
const CMD_REQUEST_UPGRADE = 2;
const CMD_RESPONSE_UPGRADE = 3;
const CMD_NOTIFY_TRANSMIT_START = 4;
const CMD_SEND_PB_FILE_DATA = 5;
const CMD_RESPONSE_PB_FILE_DATA = 6;
const CMD_NOTIFY_UPDATE_SUCCESS = 7;
const CMD_WIDGET_CTX_UPDATE = 8;
const CMD_WIDGET_CTX_RESPONSE = 9;

const FRAGMENT_DATA_SIZE = 4094;
const COMPRESS_NONE = 0;

/** Firmware 2.5.0.14 decodes each layout string into a 32-byte buffer with its terminator. */
const MAX_STRING_BYTES = 31;
/** `widgetSeq` holds five entries; a sixth fails the whole file with "array overflow". */
const MAX_WIDGETS = 5;

const POS_LEFT = 0;
const POS_CENTER = 1;
const POS_RIGHT = 2;

const WIDGET_NEWS = 0;
const WIDGET_STOCK = 1;
const WIDGET_SCHEDULE = 2;
const WIDGET_HEALTH = 3;
const WIDGET_QUICKLIST = 4;
const WIDGET_NOTE = 6;
const WIDGET_USER_EXT = 7;

const WATCHFACE_NONE = 0;
const WATCHFACE_TEMPERATURE = 1;
const WATCHFACE_SUNSET = 2;
const WATCHFACE_NEXTRAIN = 3;
const WATCHFACE_NOTIFICATION = 4;
const WATCHFACE_HEARTRATE = 5;
const WATCHFACE_STEPS = 6;
const WATCHFACE_CALORIES = 7;
const WATCHFACE_BLOOD_OXYGEN = 8;
const WATCHFACE_SLEEP = 9;

const DEFAULT_WIDGET_SEQ = [0, 2, 3, 4, 6] as const;

function normalizeWatchfaceLayout(layout: WatchfaceLayoutInput = {}): WatchfaceLayout {
  return {
    clockType: layout.clockType ?? 0,
    leftSelect: layout.leftSelect ?? WATCHFACE_TEMPERATURE,
    rightSelect: layout.rightSelect ?? WATCHFACE_NOTIFICATION,
    alignIndex: layout.alignIndex ?? 0,
    dateEn: layout.dateEn ?? 1,
    temperatureEn: layout.temperatureEn ?? 1,
    worldClockCnt: layout.worldClockCnt ?? 0,
  };
}

function normalizeUserExtWidget(widget: UserExtWidgetInput = {}): UserExtWidget {
  return {
    name: widget.name ?? 'Custom widget',
    widgetPositionIndex: widget.widgetPositionIndex ?? 0,
    userExtIndex: widget.userExtIndex ?? 0,
    containerType: widget.containerType ?? 0,
    mini: widget.mini ?? true,
    layoutX: widget.layoutX ?? 0,
    layoutY: widget.layoutY ?? 0,
    layoutHeight: widget.layoutHeight ?? 32,
    layoutLength: widget.layoutLength ?? 144,
    iconRawData: widget.iconRawData ?? new Uint8Array(0),
    setupStatus: widget.setupStatus ?? 0,
  };
}

function normalizeLayout(file: LayoutFileInput = {}): LayoutFile {
  const widgetSeq = file.widgetSeq ?? DEFAULT_WIDGET_SEQ;
  return {
    pbFileVersion: file.pbFileVersion ?? '1.0.0',
    pbFileHashCode: file.pbFileHashCode ?? '',
    pos: file.pos ?? (widgetSeq.length > 0 ? POS_LEFT : POS_CENTER),
    widgetSeq,
    watchfaceLayout: normalizeWatchfaceLayout(file.watchfaceLayout),
    userExtCfg: (file.userExtCfg ?? [{}]).map(normalizeUserExtWidget),
    widgetCount: widgetSeq.length,
  };
}

function widgetName(seq: number): string {
  switch (seq) {
    case WIDGET_NEWS:
      return 'News';
    case WIDGET_STOCK:
      return 'Stocks';
    case WIDGET_SCHEDULE:
      return 'Schedule';
    case WIDGET_HEALTH:
      return 'Health';
    case WIDGET_QUICKLIST:
      return 'Quicklist';
    case WIDGET_NOTE:
      return 'Note';
    case WIDGET_USER_EXT:
      return 'User widget';
    default:
      return `Widget ${seq}`;
  }
}

function encodeWatchfaceLayout(layout: WatchfaceLayoutInput = {}): Uint8Array {
  const normalized = normalizeWatchfaceLayout(layout);
  const writer = new ProtoWriter();
  writer.message(
    1,
    new ProtoWriter()
      .intAlways(1, normalized.clockType)
      .intAlways(2, normalized.leftSelect)
      .intAlways(3, normalized.rightSelect)
      .toByteArray(),
  );
  writer.message(
    2,
    new ProtoWriter()
      .intAlways(1, normalized.alignIndex)
      .intAlways(2, normalized.clockType)
      .intAlways(3, normalized.dateEn)
      .toByteArray(),
  );
  writer.message(
    3,
    new ProtoWriter()
      .intAlways(1, normalized.alignIndex)
      .intAlways(2, normalized.dateEn)
      .intAlways(3, normalized.temperatureEn)
      .toByteArray(),
  );
  writer.message(
    4,
    new ProtoWriter()
      .intAlways(1, normalized.alignIndex)
      .intAlways(2, normalized.worldClockCnt)
      .toByteArray(),
  );
  return writer.toByteArray();
}

function encodeUserExt(widget: UserExtWidget): Uint8Array {
  const writer = new ProtoWriter();
  writer.bytesAlways(1, encodeUtf8(widget.name));
  if (widget.iconRawData.length > 0) writer.bytesAlways(4, widget.iconRawData);
  writer.intAlways(5, widget.setupStatus);
  writer.intAlways(6, widget.widgetPositionIndex);
  const object = new ProtoWriter()
    .intAlways(1, widget.widgetPositionIndex)
    .intAlways(2, widget.userExtIndex)
    .intAlways(3, widget.containerType)
    .intAlways(4, widget.layoutX)
    .intAlways(5, widget.layoutY)
    .intAlways(6, widget.layoutHeight)
    .intAlways(7, widget.layoutLength)
    .toByteArray();
  if (widget.mini) writer.message(2, object);
  else writer.message(3, object);
  return writer.toByteArray();
}

function encodeWithHash(file: LayoutFile, hash: string): Uint8Array {
  const writer = new ProtoWriter();
  writer.bytesAlways(1, encodeUtf8(file.pbFileVersion));
  writer.bytesAlways(2, encodeUtf8(hash));
  writer.intAlways(3, file.pos);
  writer.intAlways(4, file.widgetCount);
  if (file.widgetSeq.length > 0) writer.packedVarints(6, file.widgetSeq);
  writer.message(7, encodeWatchfaceLayout(file.watchfaceLayout));
  for (const widget of file.userExtCfg) writer.message(8, encodeUserExt(widget));
  return writer.toByteArray();
}

function encodeWithoutHash(file: LayoutFileInput = {}): Uint8Array {
  return encodeWithHash(normalizeLayout(file), '');
}

function encode(file: LayoutFileInput = {}): Uint8Array {
  const normalized = normalizeLayout(file);
  const base = encodeWithHash(normalized, '');
  const hash =
    normalized.pbFileHashCode.trim().length > 0
      ? normalized.pbFileHashCode
      : computeSha256Hex(base).slice(0, MAX_STRING_BYTES);
  return encodeWithHash(normalized, hash);
}

/** Why the glasses would reject this file, or null when they accept it. */
function rejection(file: LayoutFileInput = {}): string | null {
  const { pos, widgetSeq, userExtCfg, pbFileVersion, pbFileHashCode } = normalizeLayout(file);
  if (widgetSeq.length > MAX_WIDGETS) return `The glasses hold up to ${MAX_WIDGETS} widgets`;
  if (pos === POS_CENTER && widgetSeq.length > 0) {
    return 'A centered watchface leaves no room for widgets. Choose left or right, or remove every widget';
  }
  const strings = [pbFileVersion, pbFileHashCode, ...userExtCfg.map((widget) => widget.name)];
  const long = strings.find((text) => encodeUtf8(text).length > MAX_STRING_BYTES);
  if (long !== undefined) return `"${long}" is longer than ${MAX_STRING_BYTES} bytes`;
  return null;
}

function sha256Hex(bytes: Uint8Array): string {
  return computeSha256Hex(bytes);
}

function parse(bytes: Uint8Array): ParsedLayout {
  const reader = new ProtoReader(bytes);
  const versionBytes = reader.bytes(1);
  const hashBytes = reader.bytes(2);
  const userExtNames = reader.messages(8).map((message) => {
    const name = message.bytes(1);
    return name === null ? '' : decodeUtf8(name);
  });
  return {
    version: versionBytes === null ? '' : decodeUtf8(versionBytes),
    hash: hashBytes === null ? '' : decodeUtf8(hashBytes),
    pos: reader.int(3) ?? POS_CENTER,
    widgetCount: reader.int(4) ?? 0,
    widgetSeq: reader.repeatedInts(6),
    userExtNames,
    watchfacePresent: reader.has(7),
  };
}

function fragments(
  file: Uint8Array,
  maxData: number = FRAGMENT_DATA_SIZE,
): Uint8Array[] {
  if (file.length === 0) return [];
  if (!Number.isInteger(maxData) || maxData <= 0) {
    throw new RangeError('DashboardExtLayout fragment size must be a positive integer');
  }
  const output: Uint8Array[] = [];
  for (let offset = 0; offset < file.length; offset += maxData) {
    output.push(file.slice(offset, Math.min(file.length, offset + maxData)));
  }
  return output;
}

export const DashboardExtLayout = {
  CMD_REQUEST_INFO,
  CMD_RESPONSE_INFO,
  CMD_REQUEST_UPGRADE,
  CMD_RESPONSE_UPGRADE,
  CMD_NOTIFY_TRANSMIT_START,
  CMD_SEND_PB_FILE_DATA,
  CMD_RESPONSE_PB_FILE_DATA,
  CMD_NOTIFY_UPDATE_SUCCESS,
  CMD_WIDGET_CTX_UPDATE,
  CMD_WIDGET_CTX_RESPONSE,

  FRAGMENT_DATA_SIZE,
  MAX_STRING_BYTES,
  MAX_WIDGETS,
  COMPRESS_NONE,

  POS_LEFT,
  POS_CENTER,
  POS_RIGHT,

  WIDGET_NEWS,
  WIDGET_STOCK,
  WIDGET_SCHEDULE,
  WIDGET_HEALTH,
  WIDGET_QUICKLIST,
  WIDGET_NOTE,
  WIDGET_USER_EXT,

  WATCHFACE_NONE,
  WATCHFACE_TEMPERATURE,
  WATCHFACE_SUNSET,
  WATCHFACE_NEXTRAIN,
  WATCHFACE_NOTIFICATION,
  WATCHFACE_HEARTRATE,
  WATCHFACE_STEPS,
  WATCHFACE_CALORIES,
  WATCHFACE_BLOOD_OXYGEN,
  WATCHFACE_SLEEP,

  widgetName,
  encodeWatchfaceLayout,
  encodeWithoutHash,
  encode,
  rejection,
  sha256Hex,
  parse,
  fragments,
};
