import { encodeUtf8 } from '../byte/utf8.js';
import {
  type DeepPartial,
  optionalInt,
  optionalString,
  presentInt,
  presentIntOrZero,
  stringOrEmpty,
} from './codec-helpers.js';
import { doubleToInt } from '../num/jvm-number.js';
import { G2Package } from './even-protocols.js';
import { ProtoReader, ProtoWriter } from './proto.js';

// ---------------- Teleprompt (0x06) ----------------

export const TelepromptCtrl = {
  NONE: 0,
  START: 1,
  PAUSE: 2,
  RESUME: 3,
  CLOSE: 4,
};

export const TelepromptMode = { AI: 0, MANUAL: 1, AUTO: 2 };
export const TelepromptScrollMode = { UNKNOWN: 0 };
export const TelepromptErr = { SUCCESS: 0, FAIL: 7 };

export interface TelepromptSetting {
  mode: number;
  startPageId: number;
  startLineId: number;
  totalPages: number;
  totalLines: number;
  displayWidth: number;
  scrollIntervalMs: number;
  countdownSeconds: number;
  displayLines: number;
  scrollMode: number;
}

export interface FileInfo {
  fileId: string;
  filename: string;
}

export interface PageData {
  pageId: number;
  pageLineCount: number;
  pageText: string;
}

export interface HeartBeat {
  appPageId: number;
  appLineId: number;
  osPageId: number;
  osLineId: number;
}

export interface FileList {
  files: FileInfo[];
  menuMode: number | null;
}

export interface StatusNotify {
  cmd: number;
  errCode: number;
}

export interface ScrollSync {
  pageId: number;
  lineId: number;
}

export interface PageReq {
  pageId: number;
}

export interface AiSync {
  pageId: number;
  lineId: number;
  charId: number;
}

export interface TelepromptPacket {
  cmdId: number;
  magic: number;
  ctrlCmd: number | null;
  ctrlErr: number | null;
  startSettings: TelepromptSetting | null;
  fileList: FileList | null;
  pageData: PageData | null;
  aiSync: AiSync | null;
  statusNotify: StatusNotify | null;
  fileListReq: boolean;
  fileSelect: string | null;
  pageDataReq: PageReq | null;
  scrollSync: ScrollSync | null;
  commErr: number | null;
  heartBeat: HeartBeat | null;
  loadDoneStart: number | null;
  loadDoneEnd: number | null;
  modeSwitchReq: number | null;
  modeSwitchRspErr: number | null;
  endSessionReq: boolean;
  globalMode: number | null;
}

/** The error a response carries. The firmware omits a zero, so an empty response is a success. */
function responseError(message: ProtoReader | null): number | null {
  return message === null ? null : message.int(1) ?? 0;
}

function telepromptSettingBody(setting: DeepPartial<TelepromptSetting>): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, setting.mode ?? TelepromptMode.MANUAL);
  writer.intAlways(2, setting.startPageId ?? 0);
  writer.intAlways(3, setting.startLineId ?? 0);
  writer.intAlways(4, setting.totalPages ?? 0);
  writer.intAlways(5, setting.totalLines ?? 0);
  writer.intAlways(6, setting.displayWidth ?? 0);
  writer.intAlways(7, setting.scrollIntervalMs ?? 0);
  writer.intAlways(8, setting.countdownSeconds ?? 0);
  writer.intAlways(9, setting.displayLines ?? 0);
  writer.intAlways(10, setting.scrollMode ?? 0);
  return writer.toByteArray();
}

function parseTelepromptSetting(reader: ProtoReader): TelepromptSetting {
  return {
    mode: reader.int(1) ?? 0,
    startPageId: reader.int(2) ?? 0,
    startLineId: reader.int(3) ?? 0,
    totalPages: reader.int(4) ?? 0,
    totalLines: reader.int(5) ?? 0,
    displayWidth: reader.int(6) ?? 0,
    scrollIntervalMs: reader.int(7) ?? 0,
    countdownSeconds: reader.int(8) ?? 0,
    displayLines: reader.int(9) ?? 0,
    scrollMode: reader.int(10) ?? 0,
  };
}

export const TelepromptCmd = {
  CONTROL: 1,
  FILE_LIST: 2,
  PAGE_DATA: 3,
  AI_SYNC: 4,
  GLOBAL_MODE_UPDATE: 5,
  FILE_LIST_REQUEST: 162,
  SCROLL_SYNC: 165,
  COMM_RESP: 166,
  PAGE_LOAD_DONE: 167,
  MODE_SWITCH_RESPONSE: 169,
  HEARTBEAT: 255,
};

export class TelepromptProto {
  private constructor() {}

  static readonly Cmd = TelepromptCmd;
  static readonly Ctrl = TelepromptCtrl;
  static readonly Mode = TelepromptMode;
  static readonly ScrollMode = TelepromptScrollMode;
  static readonly Err = TelepromptErr;
  static readonly SID = 0x06;

  static control(
    cmd: number,
    magic: number,
    setting: DeepPartial<TelepromptSetting> | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmd);
    if (setting !== null) writer.message(2, telepromptSettingBody(setting));
    return G2Package.build(TelepromptCmd.CONTROL, magic, 3, writer.toByteArray());
  }

  static start(
    magic: number,
    setting: DeepPartial<TelepromptSetting>,
  ): Uint8Array {
    return TelepromptProto.control(TelepromptCtrl.START, magic, setting);
  }

  static pause(magic: number): Uint8Array {
    return TelepromptProto.control(TelepromptCtrl.PAUSE, magic, null);
  }

  static resume(magic: number): Uint8Array {
    return TelepromptProto.control(TelepromptCtrl.RESUME, magic, null);
  }

  static close(magic: number): Uint8Array {
    return TelepromptProto.control(TelepromptCtrl.CLOSE, magic, null);
  }

  static fileList(
    magic: number,
    files: ReadonlyArray<DeepPartial<FileInfo>>,
    menuMode = TelepromptMode.MANUAL,
  ): Uint8Array {
    const writer = new ProtoWriter();
    for (const file of files) {
      const fileWriter = new ProtoWriter();
      fileWriter.bytesAlways(1, encodeUtf8(file.fileId ?? ''));
      fileWriter.bytesAlways(2, encodeUtf8(file.filename ?? ''));
      writer.message(1, fileWriter.toByteArray());
    }
    const menuWriter = new ProtoWriter();
    menuWriter.intAlways(1, menuMode);
    writer.message(2, menuWriter.toByteArray());
    return G2Package.build(TelepromptCmd.FILE_LIST, magic, 4, writer.toByteArray());
  }

  static fileListRequest(magic: number): Uint8Array {
    return G2Package.build(TelepromptCmd.FILE_LIST_REQUEST, magic, 8, new Uint8Array(0));
  }

  static pageData(
    magic: number,
    page: DeepPartial<PageData>,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, page.pageId ?? 0);
    writer.intAlways(2, page.pageLineCount ?? 0);
    writer.bytesAlways(3, encodeUtf8(page.pageText ?? ''));
    return G2Package.build(TelepromptCmd.PAGE_DATA, magic, 5, writer.toByteArray());
  }

  static pageLoadDone(
    magic: number,
    startPageId: number,
    endPageId: number,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, startPageId);
    writer.intAlways(2, endPageId);
    return G2Package.build(TelepromptCmd.PAGE_LOAD_DONE, magic, 14, writer.toByteArray());
  }

  static scrollSync(
    magic: number,
    pageId: number,
    lineId: number,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, pageId);
    writer.intAlways(2, lineId);
    return G2Package.build(TelepromptCmd.SCROLL_SYNC, magic, 11, writer.toByteArray());
  }

  static heartBeat(
    magic: number,
    heartBeat: DeepPartial<HeartBeat>,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, heartBeat.appPageId ?? 0);
    writer.intAlways(2, heartBeat.appLineId ?? 0);
    writer.intAlways(3, heartBeat.osPageId ?? 0);
    writer.intAlways(4, heartBeat.osLineId ?? 0);
    return G2Package.build(TelepromptCmd.HEARTBEAT, magic, 13, writer.toByteArray());
  }

  static commResp(magic: number, errCode = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errCode);
    return G2Package.build(TelepromptCmd.COMM_RESP, magic, 12, writer.toByteArray());
  }

  static modeSwitchResponse(magic: number, errCode = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errCode);
    return G2Package.build(TelepromptCmd.MODE_SWITCH_RESPONSE, magic, 16, writer.toByteArray());
  }

  static aiSync(
    magic: number,
    pageId: number,
    lineId: number,
    charId: number,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, pageId);
    writer.intAlways(2, lineId);
    writer.intAlways(3, charId);
    return G2Package.build(TelepromptCmd.AI_SYNC, magic, 6, writer.toByteArray());
  }

  static globalModeUpdate(magic: number, mode: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, mode);
    return G2Package.build(TelepromptCmd.GLOBAL_MODE_UPDATE, magic, 18, writer.toByteArray());
  }

  static parse(payload: Uint8Array): TelepromptPacket {
    const reader = new ProtoReader(payload);
    const controlMessage = reader.message(3);
    const fileListMessage = reader.message(4);
    const fileList: FileList | null =
      fileListMessage === null
        ? null
        : {
            files: fileListMessage.messages(1).map((file) => ({
              fileId: stringOrEmpty(file, 1),
              filename: stringOrEmpty(file, 2),
            })),
            menuMode: optionalInt(fileListMessage.message(2), 1),
          };
    const pageMessage = reader.message(5);
    const pageData: PageData | null =
      pageMessage === null
        ? null
        : {
            pageId: pageMessage.int(1) ?? 0,
            pageLineCount: pageMessage.int(2) ?? 0,
            pageText: stringOrEmpty(pageMessage, 3),
          };
    const aiSyncMessage = reader.message(6);
    const aiSync: AiSync | null =
      aiSyncMessage === null
        ? null
        : {
            pageId: aiSyncMessage.int(1) ?? 0,
            lineId: aiSyncMessage.int(2) ?? 0,
            charId: aiSyncMessage.int(3) ?? 0,
          };
    const statusMessage = reader.message(7);
    const statusNotify: StatusNotify | null =
      statusMessage === null
        ? null
        : {
            cmd: statusMessage.int(1) ?? 0,
            errCode: statusMessage.int(2) ?? 0,
          };
    const pageReqMessage = reader.message(10);
    const pageDataReq: PageReq | null =
      pageReqMessage === null ? null : { pageId: pageReqMessage.int(1) ?? 0 };
    const scrollMessage = reader.message(11);
    const scrollSync: ScrollSync | null =
      scrollMessage === null
        ? null
        : {
            pageId: scrollMessage.int(1) ?? 0,
            lineId: scrollMessage.int(2) ?? 0,
          };
    const heartBeatMessage = reader.message(13);
    const heartBeat: HeartBeat | null =
      heartBeatMessage === null
        ? null
        : {
            appPageId: heartBeatMessage.int(1) ?? 0,
            appLineId: heartBeatMessage.int(2) ?? 0,
            osPageId: heartBeatMessage.int(3) ?? 0,
            osLineId: heartBeatMessage.int(4) ?? 0,
          };
    const loadDoneMessage = reader.message(14);
    const fileSelectMessage = reader.message(9);
    const startSettings = controlMessage?.message(2);
    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      ctrlCmd: optionalInt(controlMessage, 1),
      ctrlErr: presentInt(controlMessage, 3),
      startSettings:
        startSettings === null || startSettings === undefined
          ? null
          : parseTelepromptSetting(startSettings),
      fileList,
      pageData,
      aiSync,
      statusNotify,
      fileListReq: reader.has(8),
      fileSelect:
        fileSelectMessage === null || fileSelectMessage === undefined
          ? null
          : optionalString(fileSelectMessage, 1),
      pageDataReq,
      scrollSync,
      commErr: responseError(reader.message(12)),
      heartBeat,
      loadDoneStart: optionalInt(loadDoneMessage, 1),
      loadDoneEnd: optionalInt(loadDoneMessage, 2),
      modeSwitchReq: optionalInt(reader.message(15), 1),
      modeSwitchRspErr: optionalInt(reader.message(16), 1),
      endSessionReq: reader.has(17),
      globalMode: optionalInt(reader.message(18), 1),
    };
  }
}

// ---------------- Transcribe (0x0A) ----------------

export const TranscribeCtrl = {
  NONE: 0,
  START: 1,
  PAUSE: 2,
  RESUME: 3,
  CLOSE: 4,
  STOP: 5,
};

export interface TranscribePacket {
  cmdId: number;
  magic: number;
  ctrlCmd: number | null;
  noteIdx: number | null;
  ctrlErr: number | null;
  resultText: string | null;
  resultErr: number | null;
  endFlag: number | null;
  speaker: string | null;
  notify: [number, number] | null;
  respErr: number | null;
  hbErr: number | null;
}

export const TranscribeCmd = {
  CONTROL: 1,
  RESULT: 2,
  HEARTBEAT: 255,
};

export class TranscribeProto {
  private constructor() {}

  static readonly Cmd = TranscribeCmd;
  static readonly Ctrl = TranscribeCtrl;
  static readonly SID = 0x0a;

  static control(
    magic: number,
    cmd: number,
    noteIdx = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmd);
    writer.intAlways(2, noteIdx);
    return G2Package.build(TranscribeCmd.CONTROL, magic, 3, writer.toByteArray());
  }

  static start(magic: number, noteIdx = 0): Uint8Array {
    return TranscribeProto.control(magic, TranscribeCtrl.START, noteIdx);
  }

  static stop(magic: number): Uint8Array {
    return TranscribeProto.control(magic, TranscribeCtrl.CLOSE, 0);
  }

  static pause(magic: number): Uint8Array {
    return TranscribeProto.control(magic, TranscribeCtrl.PAUSE, 0);
  }

  static resume(magic: number): Uint8Array {
    return TranscribeProto.control(magic, TranscribeCtrl.RESUME, 0);
  }

  static result(
    magic: number,
    text: string,
    endFlag: boolean,
    errorCode = 0,
    speaker = '',
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.bytesAlways(1, encodeUtf8(text));
    if (errorCode !== 0) writer.intAlways(2, errorCode);
    writer.intAlways(3, endFlag ? 1 : 0);
    if (speaker.length > 0) writer.bytesAlways(4, encodeUtf8(speaker));
    return G2Package.build(TranscribeCmd.RESULT, magic, 4, writer.toByteArray());
  }

  static heartbeat(magic: number, errorCode = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errorCode);
    return G2Package.build(TranscribeCmd.HEARTBEAT, magic, 7, writer.toByteArray());
  }

  static parse(payload: Uint8Array): TranscribePacket {
    const reader = new ProtoReader(payload);
    const controlMessage = reader.message(3);
    const resultMessage = reader.message(4);
    const notifyMessage = reader.message(5);
    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      ctrlCmd: optionalInt(controlMessage, 1),
      noteIdx: presentInt(controlMessage, 2),
      ctrlErr: presentInt(controlMessage, 3),
      resultText: optionalString(resultMessage, 1),
      resultErr: presentInt(resultMessage, 2),
      endFlag: presentInt(resultMessage, 3),
      speaker: optionalString(resultMessage, 4),
      notify:
        notifyMessage === null
          ? null
          : [notifyMessage.int(1) ?? 0, notifyMessage.int(2) ?? 0],
      respErr: optionalInt(reader.message(6), 1),
      hbErr: optionalInt(reader.message(7), 1),
    };
  }
}

// ---------------- Conversate (0x0B) ----------------

export const ConversateCtrl = {
  NONE: 0,
  START: 1,
  CLOSE: 2,
  PAUSE: 3,
  RESUME: 4,
  CONFIG: 5,
};

export const ConversateErr = {
  SUCCESS: 0,
  FAIL: 1,
  NETWORK: 2,
  FALLBACK_FAIL: 3,
};

export interface Settings {
  aiCue: number;
  transcribe: number;
  autoPopEn: number;
  useAudio: number;
  cueDuration: number;
}

export interface MenuConfig {
  transcribe: number;
  aiCue: number;
  curLangKey: string | null;
  langKeys: Array<[string, string]>;
}

export interface PrepNoteItem {
  id: number;
  title: string;
}

export interface PrepNoteList {
  items: PrepNoteItem[];
  selectId: number;
  menuConfig: MenuConfig | null;
}

export interface TagData {
  tagType: number;
  tagText: string;
  /** The text the opened tag shows. The firmware refuses a tag without one. */
  tagTextExtend: string;
  tagId: number;
}

export interface TranscribeData {
  text: string;
  endFlag: number;
}

export interface InterfaceSwitch {
  transcribe: number;
  aiCue: number;
}

export interface ConversatePacket {
  cmdId: number;
  magic: number;
  ctrlCmd: number | null;
  errCode: number | null;
  settings: Settings | null;
  prepNoteListReq: boolean;
  prepNoteList: PrepNoteList | null;
  prepNoteSelect: [number, number] | null;
  tagData: TagData | null;
  transcribeData: TranscribeData | null;
  statusNotify: [number, number] | null;
  commErr: number | null;
  hb: boolean;
  tagTracking: number[] | null;
  prepNotePacket: [number, string] | null;
  ifaceReq: InterfaceSwitch | null;
  ifaceRsp: InterfaceSwitch | null;
  ifaceErr: number | null;
  langSwitchKey: string | null;
  langSwitchErr: number | null;
  endSessionReq: boolean;
  noteTitle: string | null;
  noteTotalPackets: number | null;
  proStatus: number | null;
}

function conversateSettingsBody(settings: DeepPartial<Settings>): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, settings.aiCue ?? 1);
  writer.intAlways(2, settings.transcribe ?? 1);
  writer.intAlways(3, settings.autoPopEn ?? 0);
  writer.intAlways(4, settings.useAudio ?? 1);
  writer.intAlways(5, settings.cueDuration ?? 0);
  return writer.toByteArray();
}

export const ConversateCmd = {
  CONTROL: 1,
  PREP_NOTE_LIST: 3,
  TAG_DATA: 5,
  TRANSCRIBE_DATA: 6,
  PREP_NOTE_PACKET: 7,
  COMM_RESP: 162,
  INTERFACE_SWITCH_RESPONSE: 165,
  LANG_SWITCH_RESPONSE: 167,
  HEARTBEAT: 255,
};

export class ConversateProto {
  private constructor() {}

  static readonly Cmd = ConversateCmd;
  static readonly Ctrl = ConversateCtrl;
  static readonly Err = ConversateErr;
  static readonly SID = 0x0b;

  static control(
    magic: number,
    cmd: number,
    settings: DeepPartial<Settings> | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmd);
    if (settings !== null) writer.message(2, conversateSettingsBody(settings));
    return G2Package.build(ConversateCmd.CONTROL, magic, 3, writer.toByteArray());
  }

  static start(
    magic: number,
    settings: DeepPartial<Settings>,
  ): Uint8Array {
    return ConversateProto.control(magic, ConversateCtrl.START, settings);
  }

  static close(magic: number): Uint8Array {
    return ConversateProto.control(magic, ConversateCtrl.CLOSE, null);
  }

  static pause(magic: number): Uint8Array {
    return ConversateProto.control(magic, ConversateCtrl.PAUSE, null);
  }

  static resume(magic: number): Uint8Array {
    return ConversateProto.control(magic, ConversateCtrl.RESUME, null);
  }

  static config(
    magic: number,
    settings: DeepPartial<Settings>,
  ): Uint8Array {
    return ConversateProto.control(magic, ConversateCtrl.CONFIG, settings);
  }

  static commResp(magic: number, errCode = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errCode);
    return G2Package.build(ConversateCmd.COMM_RESP, magic, 10, writer.toByteArray());
  }

  static heartbeat(magic: number): Uint8Array {
    return G2Package.build(ConversateCmd.HEARTBEAT, magic, 11, new Uint8Array(0));
  }

  static tagData(
    magic: number,
    tag: DeepPartial<TagData>,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, tag.tagType ?? 0);
    writer.bytesAlways(2, encodeUtf8(tag.tagText ?? ''));
    if ((tag.tagTextExtend ?? '') !== '') writer.bytesAlways(3, encodeUtf8(tag.tagTextExtend ?? ''));
    if ((tag.tagId ?? 0) !== 0) writer.intAlways(4, tag.tagId ?? 0);
    return G2Package.build(ConversateCmd.TAG_DATA, magic, 7, writer.toByteArray());
  }

  static transcribeData(
    magic: number,
    text: string,
    endFlag: boolean,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.bytesAlways(1, encodeUtf8(text));
    writer.intAlways(2, endFlag ? 1 : 0);
    return G2Package.build(ConversateCmd.TRANSCRIBE_DATA, magic, 8, writer.toByteArray());
  }

  static prepNoteList(
    magic: number,
    list: DeepPartial<PrepNoteList>,
  ): Uint8Array {
    const writer = new ProtoWriter();
    for (const item of list.items ?? []) {
      const itemWriter = new ProtoWriter();
      itemWriter.intAlways(1, item.id ?? 0);
      itemWriter.bytesAlways(2, encodeUtf8(item.title ?? ''));
      writer.message(1, itemWriter.toByteArray());
    }
    writer.intAlways(2, list.selectId ?? 0);
    if (list.menuConfig !== null && list.menuConfig !== undefined) {
      const config = list.menuConfig;
      const configWriter = new ProtoWriter();
      configWriter.intAlways(1, config.transcribe ?? 0);
      configWriter.intAlways(2, config.aiCue ?? 0);
      for (const [key, value] of config.langKeys ?? []) {
        const langWriter = new ProtoWriter();
        langWriter.bytesAlways(1, encodeUtf8(key));
        langWriter.bytesAlways(2, encodeUtf8(value));
        configWriter.message(3, langWriter.toByteArray());
      }
      if (config.curLangKey !== null && config.curLangKey !== undefined) {
        configWriter.bytesAlways(4, encodeUtf8(config.curLangKey));
      }
      writer.message(3, configWriter.toByteArray());
    }
    return G2Package.build(ConversateCmd.PREP_NOTE_LIST, magic, 5, writer.toByteArray());
  }

  static prepNotePacket(
    magic: number,
    index: number,
    text: string,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, index);
    writer.bytesAlways(2, encodeUtf8(text));
    return G2Package.build(ConversateCmd.PREP_NOTE_PACKET, magic, 13, writer.toByteArray());
  }

  static interfaceSwitchResponse(
    magic: number,
    errCode: number,
    transcribe: number,
    aiCue: number,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errCode);
    writer.intAlways(2, transcribe);
    writer.intAlways(3, aiCue);
    return G2Package.build(ConversateCmd.INTERFACE_SWITCH_RESPONSE, magic, 15, writer.toByteArray());
  }

  static langSwitchResponse(
    magic: number,
    errCode: number,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errCode);
    return G2Package.build(ConversateCmd.LANG_SWITCH_RESPONSE, magic, 17, writer.toByteArray());
  }

  static parse(payload: Uint8Array): ConversatePacket {
    const reader = new ProtoReader(payload);
    const controlMessage = reader.message(3);
    const settingsMessage = controlMessage?.message(2);
    const settings: Settings | null =
      settingsMessage === null || settingsMessage === undefined
        ? null
        : {
            aiCue: settingsMessage.int(1) ?? 0,
            transcribe: settingsMessage.int(2) ?? 0,
            autoPopEn: settingsMessage.int(3) ?? 0,
            useAudio: settingsMessage.int(4) ?? 0,
            cueDuration: settingsMessage.int(5) ?? 0,
          };

    const prepListMessage = reader.message(5);
    const prepConfigMessage =
      prepListMessage === null ? null : prepListMessage.message(3);
    const prepNoteList: PrepNoteList | null =
      prepListMessage === null
        ? null
        : {
            items: prepListMessage.messages(1).map((item) => ({
              id: item.int(1) ?? 0,
              title: stringOrEmpty(item, 2),
            })),
            selectId: prepListMessage.int(2) ?? 0,
            menuConfig:
              prepConfigMessage === null
                ? null
                : {
                    transcribe: prepConfigMessage.int(1) ?? 0,
                    aiCue: prepConfigMessage.int(2) ?? 0,
                    curLangKey: optionalString(prepConfigMessage, 4),
                    langKeys: prepConfigMessage
                      .messages(3)
                      .map((lang): [string, string] => [
                        optionalString(lang, 1) ?? '',
                        optionalString(lang, 2) ?? '',
                      ]),
                  },
          };

    const selectMessage = reader.message(6);
    const prepNoteSelect: [number, number] | null =
      selectMessage === null
        ? null
        : [selectMessage.int(1) ?? 0, selectMessage.int(2) ?? 0];
    const tagMessage = reader.message(7);
    const tagData: TagData | null =
      tagMessage === null
        ? null
        : {
            tagType: tagMessage.int(1) ?? 0,
            tagText: stringOrEmpty(tagMessage, 2),
            tagTextExtend: stringOrEmpty(tagMessage, 3),
            tagId: tagMessage.int(4) ?? 0,
          };
    const transcribeDataMessage = reader.message(8);
    const transcribeData: TranscribeData | null =
      transcribeDataMessage === null
        ? null
        : {
            text: stringOrEmpty(transcribeDataMessage, 1),
            endFlag: transcribeDataMessage.int(2) ?? 0,
          };
    const statusMessage = reader.message(9);
    const statusNotify: [number, number] | null =
      statusMessage === null
        ? null
        : [statusMessage.int(1) ?? 0, statusMessage.int(2) ?? 0];
    const trackingMessage = reader.message(12);
    const tagTracking: number[] | null =
      trackingMessage === null
        ? null
        : [
            trackingMessage.int(1) ?? 0,
            trackingMessage.int(2) ?? 0,
            trackingMessage.int(3) ?? 0,
            trackingMessage.int(4) ?? 0,
          ];
    const prepPacketMessage = reader.message(13);
    const prepNotePacket: [number, string] | null =
      prepPacketMessage === null
        ? null
        : [prepPacketMessage.int(1) ?? 0, stringOrEmpty(prepPacketMessage, 2)];
    const ifaceReqMessage = reader.message(14);
    const ifaceReq: InterfaceSwitch | null =
      ifaceReqMessage === null
        ? null
        : {
            transcribe: ifaceReqMessage.int(1) ?? 0,
            aiCue: ifaceReqMessage.int(2) ?? 0,
          };
    const ifaceRspMessage = reader.message(15);
    const langSwitchMessage = reader.message(16);
    const noteInfoMessage = controlMessage?.message(3);

    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      ctrlCmd: optionalInt(controlMessage, 1),
      errCode: presentInt(controlMessage, 4),
      settings,
      prepNoteListReq: reader.has(4),
      prepNoteList,
      prepNoteSelect,
      tagData,
      transcribeData,
      statusNotify,
      commErr: responseError(reader.message(10)),
      hb: reader.has(11),
      tagTracking,
      prepNotePacket,
      ifaceReq,
      ifaceRsp:
        ifaceRspMessage === null || ifaceRspMessage === undefined
          ? null
          : {
              transcribe: ifaceRspMessage.int(2) ?? 0,
              aiCue: ifaceRspMessage.int(3) ?? 0,
            },
      ifaceErr: optionalInt(ifaceRspMessage ?? null, 1),
      langSwitchKey: optionalString(langSwitchMessage ?? null, 1),
      langSwitchErr: optionalInt(reader.message(17), 1),
      endSessionReq: reader.has(18),
      noteTitle: optionalString(noteInfoMessage ?? null, 1),
      noteTotalPackets: optionalInt(noteInfoMessage ?? null, 2),
      proStatus: presentInt(controlMessage, 7),
    };
  }
}

// ---------------- Navigation (0x08) ----------------

export const NavigationCmd = {
  HEARTBEAT: 0,
  FAVORITE_LIST: 2,
  LOCATION_SELECTED: 4,
  START: 5,
  START_ERROR: 6,
  BASIC_INFO: 7,
  OVERVIEW: 9,
  RECALC: 10,
  ARRIVE: 11,
  STOP: 12,
  DEVICE_EXIT: 13,
  REVIEW_CHANGED: 14,
  COMPASS_CHANGED: 15,
  SWITCH_TRANSPORT_REQUEST: 18,
  SWITCH_TRANSPORT_RESPONSE: 19,
};

export interface Location {
  name: string;
  icon: number;
}

export interface BasicInfo {
  directionSignIndex: number;
  distance: string;
  roadName: string;
  spendTime: string;
  remainDistance: string;
  etaTime: string;
  speed: string;
  method: number;
}

export class NavigationProto {
  private constructor() {}

  static readonly Cmd = NavigationCmd;
  static readonly SID = 0x08;

  static heartbeat(magic: number): Uint8Array {
    return G2Package.build(NavigationCmd.HEARTBEAT, magic, null, null);
  }

  static start(magic: number): Uint8Array {
    return G2Package.build(NavigationCmd.START, magic, null, null);
  }

  static stop(magic: number): Uint8Array {
    return G2Package.build(NavigationCmd.STOP, magic, null, null);
  }

  static arrive(magic: number): Uint8Array {
    return G2Package.build(NavigationCmd.ARRIVE, magic, null, null);
  }

  static recalc(magic: number): Uint8Array {
    return G2Package.build(NavigationCmd.RECALC, magic, null, null);
  }

  static startError(
    magic: number,
    errorCode: number,
    message: string,
    errorIndex = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errorCode);
    if (message.length > 0) writer.stringAlways(2, message);
    writer.intAlways(3, errorIndex);
    return G2Package.build(NavigationCmd.START_ERROR, magic, 3, writer.toByteArray());
  }

  static favoriteList(
    magic: number,
    locations: ReadonlyArray<DeepPartial<Location>>,
    errorCode = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, locations.length);
    for (const location of locations) writer.stringAlways(2, location.name ?? '');
    for (const location of locations) writer.intAlways(3, location.icon ?? 0);
    if (errorCode !== 0) writer.intAlways(4, errorCode);
    return G2Package.build(NavigationCmd.FAVORITE_LIST, magic, 4, writer.toByteArray());
  }

  static selectIndex(
    magic: number,
    locationName: string,
    index: number,
    navigateMethod = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    if (locationName.length > 0) writer.stringAlways(1, locationName);
    writer.intAlways(3, index);
    writer.intAlways(4, navigateMethod);
    return G2Package.build(NavigationCmd.LOCATION_SELECTED, magic, 8, writer.toByteArray());
  }

  static viewMsg(magic: number, viewIndex: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, viewIndex);
    return G2Package.build(NavigationCmd.REVIEW_CHANGED, magic, 9, writer.toByteArray());
  }

  static compassMsg(magic: number, compassIndex: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, compassIndex);
    return G2Package.build(NavigationCmd.COMPASS_CHANGED, magic, 10, writer.toByteArray());
  }

  static switchTransport(magic: number, method: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, method);
    return G2Package.build(NavigationCmd.SWITCH_TRANSPORT_REQUEST, magic, 11, writer.toByteArray());
  }

  static switchTransportResponse(magic: number, status: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, status);
    return G2Package.build(
      NavigationCmd.SWITCH_TRANSPORT_RESPONSE,
      magic,
      12,
      writer.toByteArray(),
    );
  }

  static basicInfo(
    magic: number,
    info: DeepPartial<BasicInfo>,
    basicInfoIndex = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, info.directionSignIndex ?? 0);
    if ((info.distance ?? '').length > 0) writer.stringAlways(2, info.distance ?? '');
    if ((info.roadName ?? '').length > 0) writer.stringAlways(3, info.roadName ?? '');
    if ((info.spendTime ?? '').length > 0) writer.stringAlways(4, info.spendTime ?? '');
    if ((info.remainDistance ?? '').length > 0) {
      writer.stringAlways(5, info.remainDistance ?? '');
    }
    if ((info.etaTime ?? '').length > 0) writer.stringAlways(6, info.etaTime ?? '');
    if ((info.speed ?? '').length > 0) writer.stringAlways(7, info.speed ?? '');
    writer.intAlways(8, info.method ?? 0);
    writer.intAlways(10, basicInfoIndex);
    return G2Package.build(NavigationCmd.BASIC_INFO, magic, 5, writer.toByteArray());
  }

  static overviewMap(
    magic: number,
    sessionId: number,
    totalSize: number,
    fragmentIndex: number,
    data: Uint8Array,
    compressMode = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    writer.intAlways(2, totalSize);
    writer.intAlways(3, compressMode);
    writer.intAlways(4, fragmentIndex);
    writer.intAlways(5, data.length);
    writer.bytesAlways(6, data);
    return G2Package.build(NavigationCmd.OVERVIEW, magic, 7, writer.toByteArray());
  }
}

// ---------------- Dashboard (0x01) ----------------

export const DashboardCmd = {
  NONE: 0,
  RENDER: 2,
  APP_RECEIVE: 4,
  NEWS_UPGRADE: 11,
  NEWS_EVENT: 12,
};

export interface Weather {
  temperature: number;
  unit: number;
  type: number;
  updateTime: bigint;
  statusString: string;
  rainIcon: number;
  rainHint: string;
  sunsetSelect: number;
  sunsetHint: string;
}

export interface Schedule {
  scheduleId: number;
  title: string;
  location: string;
  time: string;
  endTimestamp: bigint;
}

export interface News {
  newsId: number;
  title: string;
  reportTime: bigint;
  source: string;
  content: string;
}

export interface StatusComponents {
  unreadCount: number | null;
  powerLeft: number | null;
  powerRight: number | null;
}

export interface PageState {
  currentPageType: number | null;
  activeTileIndex: number | null;
  activeWidgetType: number | null;
  currentNewsIndex: number | null;
}

export interface DashboardPacket {
  cmdId: number;
  magic: number;
  status: StatusComponents | null;
  pageState: PageState | null;
  hasAppReceive: boolean;
  flag: number | null;
}

function weatherBody(weather: DeepPartial<Weather>): Uint8Array {
  const writer = new ProtoWriter();
  writer.floatAlways(1, weather.temperature ?? 0);
  writer.intAlways(2, weather.unit ?? 1);
  writer.intAlways(3, weather.type ?? 1);
  if ((weather.updateTime ?? 0n) !== 0n) {
    writer.int64Always(4, weather.updateTime ?? 0n);
  }
  if ((weather.statusString ?? '').length > 0) {
    writer.stringAlways(5, weather.statusString ?? '');
  }
  writer.intAlways(6, weather.rainIcon ?? 0);
  if ((weather.rainHint ?? '').length > 0) {
    writer.stringAlways(7, weather.rainHint ?? '');
  }
  writer.intAlways(8, weather.sunsetSelect ?? 0);
  if ((weather.sunsetHint ?? '').length > 0) {
    writer.stringAlways(9, weather.sunsetHint ?? '');
  }
  return writer.toByteArray();
}

function scheduleBody(schedule: DeepPartial<Schedule>): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, schedule.scheduleId ?? 0);
  writer.stringAlways(2, schedule.title ?? '');
  if ((schedule.location ?? '').length > 0) {
    writer.stringAlways(3, schedule.location ?? '');
  }
  if ((schedule.time ?? '').length > 0) writer.stringAlways(4, schedule.time ?? '');
  if ((schedule.endTimestamp ?? 0n) !== 0n) {
    writer.int64(5, schedule.endTimestamp ?? 0n);
  }
  return writer.toByteArray();
}

function parseDashboardStatus(reader: ProtoReader): StatusComponents {
  const notificationMessage = reader.message(1);
  const powerMessage = reader.message(2);
  const readPower = (field: number): number | null => {
    if (powerMessage === null || !powerMessage.has(field)) return null;
    const value = powerMessage.float(field);
    return value === null ? null : doubleToInt(value);
  };
  return {
    unreadCount:
      notificationMessage !== null && notificationMessage.has(1)
        ? notificationMessage.int(1)
        : null,
    powerLeft: readPower(1),
    powerRight: readPower(2),
  };
}

function parseDashboardPageState(reader: ProtoReader): PageState {
  const mainMessage = reader.message(2);
  return {
    currentPageType: reader.int(1),
    activeTileIndex:
      mainMessage !== null && mainMessage.has(1) ? mainMessage.int(1) : null,
    activeWidgetType:
      mainMessage !== null && mainMessage.has(2) ? mainMessage.int(2) : null,
    currentNewsIndex: optionalInt(reader.message(3), 1),
  };
}

function dashboardReceiveBody(
  packageId: number,
  displaySetting: Uint8Array | null = null,
  config: Uint8Array | null = null,
  appRequest: Uint8Array | null = null,
): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, packageId);
  if (displaySetting !== null) writer.message(2, displaySetting);
  if (config !== null) writer.message(3, config);
  if (appRequest !== null) writer.message(4, appRequest);
  return writer.toByteArray();
}

export class DashboardProto {
  private constructor() {}

  static readonly Cmd = DashboardCmd;
  static readonly SID = 0x01;

  static weather(
    magic: number,
    weather: DeepPartial<Weather>,
    commandId = DashboardCmd.APP_RECEIVE,
    packageId = 1,
  ): Uint8Array {
    const inner = new ProtoWriter();
    inner.message(1, weatherBody(weather));
    const content = new ProtoWriter();
    content.message(1, inner.toByteArray());
    return G2Package.build(
      commandId,
      magic,
      4,
      dashboardReceiveBody(packageId, null, content.toByteArray(), null),
    );
  }

  static schedules(
    magic: number,
    schedules: ReadonlyArray<DeepPartial<Schedule>>,
    commandId = DashboardCmd.APP_RECEIVE,
    packageId = 2,
  ): Uint8Array {
    const scheduleList = new ProtoWriter();
    scheduleList.intAlways(1, schedules.length);
    scheduleList.intAlways(2, schedules.length);
    for (const schedule of schedules) {
      scheduleList.message(3, scheduleBody(schedule));
    }
    const widget = new ProtoWriter();
    widget.message(3, scheduleList.toByteArray());
    const content = new ProtoWriter();
    content.message(2, widget.toByteArray());
    return G2Package.build(
      commandId,
      magic,
      4,
      dashboardReceiveBody(packageId, null, content.toByteArray(), null),
    );
  }

  static newsWidget(
    magic: number,
    items: ReadonlyArray<DeepPartial<News>>,
    commandId = DashboardCmd.APP_RECEIVE,
    packageId = 3,
  ): Uint8Array {
    const newsWidget = new ProtoWriter();
    newsWidget.intAlways(1, items.length);
    newsWidget.intAlways(2, items.length);
    for (const item of items) {
      const itemWriter = new ProtoWriter();
      itemWriter.intAlways(1, item.newsId ?? 0);
      itemWriter.stringAlways(2, item.title ?? '');
      if ((item.reportTime ?? 0n) !== 0n) {
        itemWriter.int64Always(3, item.reportTime ?? 0n);
      }
      if ((item.source ?? '').length > 0) itemWriter.stringAlways(4, item.source ?? '');
      if ((item.content ?? '').length > 0) {
        itemWriter.stringAlways(5, item.content ?? '');
      }
      newsWidget.message(3, itemWriter.toByteArray());
    }
    const widget = new ProtoWriter();
    widget.message(1, newsWidget.toByteArray());
    const content = new ProtoWriter();
    content.message(2, widget.toByteArray());
    return G2Package.build(
      commandId,
      magic,
      4,
      dashboardReceiveBody(packageId, null, content.toByteArray(), null),
    );
  }

  static appRequest(
    magic: number,
    requestNewsInfo = true,
    commandId = DashboardCmd.APP_RECEIVE,
  ): Uint8Array {
    const request = new ProtoWriter();
    if (requestNewsInfo) request.intAlways(1, 1);
    const payload = requestNewsInfo ? request.toByteArray() : new Uint8Array(0);
    return G2Package.build(
      commandId,
      magic,
      4,
      dashboardReceiveBody(0, null, null, payload),
    );
  }

  static parse(payload: Uint8Array): DashboardPacket {
    const reader = new ProtoReader(payload);
    const appReceiveMessage = reader.message(6);
    const statusMessage = appReceiveMessage?.message(3);
    const status =
      statusMessage === null || statusMessage === undefined
        ? null
        : parseDashboardStatus(statusMessage);
    const pageMessage = appReceiveMessage?.message(5);
    const pageState =
      pageMessage === null || pageMessage === undefined
        ? null
        : parseDashboardPageState(pageMessage);
    const appResponseMessage = reader.message(5);
    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      status,
      pageState,
      hasAppReceive: appReceiveMessage !== null,
      flag: optionalInt(appResponseMessage, 2),
    };
  }
}

// ---------------- Menu (0x03) ----------------

export interface MenuItem {
  itemType: number;
  iconNum: number;
  itemName: string;
  itemAppId: number;
}

export interface MenuRes {
  respValue: number;
}

export interface MenuPacket {
  cmd: number;
  magic: number;
  res: MenuRes | null;
  items: MenuItem[] | null;
}

export class MenuProto {
  private constructor() {}

  static readonly SID = 0x03;

  static sendMenuInfo(
    magic: number,
    items: ReadonlyArray<DeepPartial<MenuItem>>,
    commandId = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, items.length);
    for (const item of items) {
      const itemWriter = new ProtoWriter();
      itemWriter.intAlways(1, item.itemType ?? 0);
      itemWriter.intAlways(2, item.iconNum ?? 0);
      itemWriter.stringAlways(3, item.itemName ?? '');
      itemWriter.intAlways(4, item.itemAppId ?? 0);
      writer.message(2, itemWriter.toByteArray());
    }
    return G2Package.build(commandId, magic, 3, writer.toByteArray());
  }

  static parse(payload: Uint8Array): MenuPacket {
    const reader = new ProtoReader(payload);
    const resMessage = reader.message(4);
    const res = resMessage === null ? null : { respValue: resMessage.int(1) ?? 0 };
    const menuMessage = reader.message(3);
    const items =
      menuMessage === null
        ? null
        : menuMessage.messages(2).map((item) => ({
            itemType: item.int(1) ?? 0,
            iconNum: item.int(2) ?? 0,
            itemName: stringOrEmpty(item, 3),
            itemAppId: item.int(4) ?? 0,
          }));
    return {
      cmd: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      res,
      items,
    };
  }
}

// ---------------- Terminal (0x30) ----------------

export const TerminalCmd = {
  OPEN: 1,
  CLOSE: 2,
  ASR_RESULT: 3,
  SESSION_STATE_UPDATE: 4,
  CONTENT_UPSERT: 5,
  QUERY: 6,
  ERROR_MSG: 7,
  SESSION_LIST_UPDATE: 8,
  SESSION_SWITCH_RESULT: 9,
  SESSION_CHANGE: 10,
  NEW_SESSION_RESULT: 11,
  CONTENT_SYNC: 12,
  NEW_SESSION_START: 13,
  START_REQUEST: 161,
  VOICE_INPUT: 162,
  QUERY_REPLY: 163,
  AGENT_INTERRUPT: 164,
  SESSION_SWITCH_REQUEST: 165,
  NEW_SESSION_REQUEST: 166,
  DISPLAY_STATE_NOTIFY: 167,
  NEW_SESSION_CANCEL: 168,
  LIST_FOCUS: 169,
  OVERLAY_FOCUS: 170,
  EXIT_NOTIFY: 171,
  AGENT_FILTER_SYNC: 172,
  AWAIT_USER_DISMISS: 173,
  THINKING_WORD_SYNC: 174,
  COMM_RESP: 240,
  HEART_BEAT: 255,
};

/** As G2 firmware 2.5.0.14 names them in its log. */
export const TerminalSessionState = {
  UNSPECIFIED: 0,
  IDLE: 1,
  THINKING: 2,
  TOOL: 3,
  RESPONDING: 4,
  AWAIT_USER: 5,
};

/** What a line of a session is, as G2 firmware 2.5.0.14 names it in its log. */
export const TerminalContentKind = {
  UNSPECIFIED: 0,
  USER_INPUT: 1,
  AGENT_RESULT: 2,
  TOOL_ACTIVITY: 3,
  QUERY: 4,
  ANSWER: 5,
};

export const TerminalErr = { SUCCESS: 0, FAIL: 1 };

export interface Agent {
  agentId: number;
  displayName: string;
}

export interface SessionItem {
  sessionId: number;
  title: string;
  agentId: number;
  state: number;
}

export interface OpenContext {
  agents: Agent[];
  currentSessionId: number;
  sessions: SessionItem[];
}

export interface SessionList {
  currentSessionId: number;
  sessions: SessionItem[];
}

export interface TerminalPacket {
  cmdId: number;
  magic: number;
  open: OpenContext | null;
  closeErr: number | null;
  asrText: string | null;
  asrSentenceFinal: number | null;
  asrAllFinal: number | null;
  sessionStateSession: number | null;
  sessionState: number | null;
  contentSession: number | null;
  contentId: number | null;
  contentKind: number | null;
  contentText: string | null;
  queryId: number | null;
  queryQuestion: string | null;
  queryOptions: Array<[number, string]> | null;
  querySession: number | null;
  sessionList: SessionList | null;
  operationResult: number | null;
  sessionChange: number | null;
  contentSyncSession: number | null;
  contentSyncPhase: number | null;
  errCode: number | null;
  newSessionAgent: number | null;
  startRequest: boolean;
  exitNotify: boolean;
  voiceCmd: number | null;
  queryReply: [number, number] | null;
  agentInterrupt: number | null;
  switchReq: [number, boolean] | null;
  newSessionReq: number | null;
  newSessionCancel: boolean;
  displayState: number | null;
  displayStateSession: number | null;
  displayOverlay: number | null;
  agentFilter: number | null;
  listFocus: number | null;
  awaitDismissSession: number | null;
  thinkingSession: number | null;
  commErr: number | null;
  heartBeat: boolean;
}

function sessionItemBody(session: DeepPartial<SessionItem>): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, session.sessionId ?? 0);
  writer.bytesAlways(2, encodeUtf8(session.title ?? ''));
  writer.intAlways(3, session.agentId ?? 0);
  writer.intAlways(4, session.state ?? 0);
  return writer.toByteArray();
}

function sessionListBody(list: DeepPartial<SessionList>): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, list.currentSessionId ?? 0);
  for (const session of list.sessions ?? []) writer.message(2, sessionItemBody(session));
  return writer.toByteArray();
}

function parseSessionList(reader: ProtoReader): SessionList {
  return {
    currentSessionId: reader.int(1) ?? 0,
    sessions: reader.messages(2).map((session) => ({
      sessionId: session.int(1) ?? 0,
      title: stringOrEmpty(session, 2),
      agentId: session.int(3) ?? 0,
      state: session.int(4) ?? 0,
    })),
  };
}

/** A field of a message the glasses sent. They leave a zero out, such as agent 0 for any agent. */
function sentInt(message: ProtoReader | null, field: number): number | null {
  return message === null ? null : message.int(field) ?? 0;
}

export class TerminalProto {
  private constructor() {}

  static readonly Cmd = TerminalCmd;
  static readonly SessionState = TerminalSessionState;
  static readonly ContentKind = TerminalContentKind;
  static readonly Err = TerminalErr;
  static readonly SID = 0x30;

  static open(magic: number, context: DeepPartial<OpenContext>): Uint8Array {
    const writer = new ProtoWriter();
    for (const agent of context.agents ?? []) {
      const agentWriter = new ProtoWriter();
      agentWriter.intAlways(1, agent.agentId ?? 0);
      agentWriter.bytesAlways(2, encodeUtf8(agent.displayName ?? ''));
      writer.message(1, agentWriter.toByteArray());
    }
    writer.message(
      2,
      sessionListBody({
        currentSessionId: context.currentSessionId ?? 0,
        sessions: context.sessions ?? [],
      }),
    );
    return G2Package.build(TerminalCmd.OPEN, magic, 3, writer.toByteArray());
  }

  static close(magic: number, errCode = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errCode);
    return G2Package.build(TerminalCmd.CLOSE, magic, 4, writer.toByteArray());
  }

  static asrResult(
    magic: number,
    text: string,
    sentenceFinal: boolean,
    allFinal: boolean,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.bytesAlways(1, encodeUtf8(text));
    writer.intAlways(2, sentenceFinal ? 1 : 0);
    writer.intAlways(3, allFinal ? 1 : 0);
    return G2Package.build(TerminalCmd.ASR_RESULT, magic, 5, writer.toByteArray());
  }

  static sessionState(magic: number, sessionId: number, state: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    writer.intAlways(2, state);
    return G2Package.build(
      TerminalCmd.SESSION_STATE_UPDATE,
      magic,
      6,
      writer.toByteArray(),
    );
  }

  static contentUpsert(
    magic: number,
    sessionId: number,
    contentId: number,
    kind: number,
    text: string,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    writer.intAlways(2, contentId);
    writer.intAlways(3, kind);
    writer.bytesAlways(4, encodeUtf8(text));
    return G2Package.build(TerminalCmd.CONTENT_UPSERT, magic, 7, writer.toByteArray());
  }

  static query(
    magic: number,
    queryId: number,
    question: string,
    options: ReadonlyArray<readonly [number, string]>,
    sessionId: number,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, queryId);
    writer.bytesAlways(2, encodeUtf8(question));
    for (const [id, text] of options) {
      const optionWriter = new ProtoWriter();
      optionWriter.intAlways(1, id);
      optionWriter.bytesAlways(2, encodeUtf8(text));
      writer.message(3, optionWriter.toByteArray());
    }
    writer.intAlways(4, sessionId);
    return G2Package.build(TerminalCmd.QUERY, magic, 8, writer.toByteArray());
  }

  static errorMsg(magic: number, errCode: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errCode);
    return G2Package.build(TerminalCmd.ERROR_MSG, magic, 15, writer.toByteArray());
  }

  static sessionListUpdate(magic: number, list: DeepPartial<SessionList>): Uint8Array {
    return G2Package.build(
      TerminalCmd.SESSION_LIST_UPDATE,
      magic,
      10,
      sessionListBody(list),
    );
  }

  static operationResult(magic: number, cmd: number, result: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, result);
    const field = cmd === TerminalCmd.SESSION_SWITCH_RESULT ? 11 : 13;
    return G2Package.build(cmd, magic, field, writer.toByteArray());
  }

  static sessionChange(magic: number, sessionId: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    return G2Package.build(TerminalCmd.SESSION_CHANGE, magic, 12, writer.toByteArray());
  }

  static contentSync(magic: number, sessionId: number, phase: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    writer.intAlways(2, phase);
    return G2Package.build(TerminalCmd.CONTENT_SYNC, magic, 14, writer.toByteArray());
  }

  static newSessionStart(magic: number, agentId: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, agentId);
    return G2Package.build(
      TerminalCmd.NEW_SESSION_START,
      magic,
      16,
      writer.toByteArray(),
    );
  }

  static heartBeat(magic: number): Uint8Array {
    return G2Package.build(TerminalCmd.HEART_BEAT, magic, 41, new Uint8Array(0));
  }

  static thinkingWord(magic: number, sessionId: number, text: string): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    writer.bytesAlways(2, encodeUtf8(text));
    return G2Package.build(
      TerminalCmd.THINKING_WORD_SYNC,
      magic,
      33,
      writer.toByteArray(),
    );
  }

  static parse(payload: Uint8Array): TerminalPacket {
    const reader = new ProtoReader(payload);
    const openMessage = reader.message(3);
    const openSessionListMessage =
      openMessage === null ? null : openMessage.message(2);
    const open: OpenContext | null =
      openMessage === null
        ? null
        : {
            agents: openMessage.messages(1).map((agent) => ({
              agentId: agent.int(1) ?? 0,
              displayName: stringOrEmpty(agent, 2),
            })),
            currentSessionId: optionalInt(openSessionListMessage, 1) ?? 0,
            sessions:
              openSessionListMessage === null
                ? []
                : openSessionListMessage.messages(2).map((session) => ({
                    sessionId: session.int(1) ?? 0,
                    title: stringOrEmpty(session, 2),
                    agentId: session.int(3) ?? 0,
                    state: session.int(4) ?? 0,
                  })),
          };

    const asrMessage = reader.message(5);
    const stateMessage = reader.message(6);
    const contentMessage = reader.message(7);
    const queryMessage = reader.message(8);
    const sessionListMessage = reader.message(10);
    const sessionList =
      sessionListMessage === null ? null : parseSessionList(sessionListMessage);
    const operationMessage = reader.message(11) ?? reader.message(13);
    const syncMessage = reader.message(14);
    const displayMessage = reader.message(28);
    const queryReplyMessage = reader.message(23);
    const switchRequestMessage = reader.message(25);

    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      open,
      closeErr: optionalInt(reader.message(4), 1),
      asrText: optionalString(asrMessage, 1),
      asrSentenceFinal: optionalInt(asrMessage, 2),
      asrAllFinal: optionalInt(asrMessage, 3),
      sessionStateSession: optionalInt(stateMessage, 1),
      sessionState: optionalInt(stateMessage, 2),
      contentSession: optionalInt(contentMessage, 1),
      contentId: optionalInt(contentMessage, 2),
      contentKind: optionalInt(contentMessage, 3),
      contentText: optionalString(contentMessage, 4),
      queryId: optionalInt(queryMessage, 1),
      queryQuestion: optionalString(queryMessage, 2),
      queryOptions:
        queryMessage === null
          ? null
          : queryMessage.messages(3).map((option): [number, string] => [
              option.int(1) ?? 0,
              optionalString(option, 2) ?? '',
            ]),
      querySession: optionalInt(queryMessage, 4),
      sessionList,
      operationResult: optionalInt(operationMessage, 1),
      sessionChange: optionalInt(reader.message(12), 1),
      contentSyncSession: optionalInt(syncMessage, 1),
      contentSyncPhase: optionalInt(syncMessage, 2),
      errCode: optionalInt(reader.message(15), 1),
      newSessionAgent: optionalInt(reader.message(16), 1),
      startRequest: reader.has(20),
      exitNotify: reader.has(21),
      voiceCmd: sentInt(reader.message(22), 1),
      queryReply:
        queryReplyMessage === null
          ? null
          : [queryReplyMessage.int(1) ?? 0, queryReplyMessage.int(2) ?? 0],
      agentInterrupt: sentInt(reader.message(24), 1),
      switchReq:
        switchRequestMessage === null
          ? null
          : [
              switchRequestMessage.int(1) ?? 0,
              switchRequestMessage.bool(2) ?? false,
            ],
      newSessionReq: sentInt(reader.message(26), 1),
      newSessionCancel: reader.has(27),
      displayState: sentInt(displayMessage, 1),
      displayStateSession: sentInt(displayMessage, 2),
      displayOverlay: sentInt(displayMessage, 3),
      agentFilter: sentInt(reader.message(29), 1),
      listFocus: sentInt(reader.message(30), 1),
      awaitDismissSession: sentInt(reader.message(32), 1),
      thinkingSession: sentInt(reader.message(33), 1),
      commErr: responseError(reader.message(40)),
      heartBeat: reader.has(41),
    };
  }
}

// ---------------- Onboarding (0x10) ----------------

export const OnboardingProcess = {
  UNKNOWN: 0,
  START_UP: 1,
  TOUCH: 2,
  HEAD_UP: 3,
  FINISH: 4,
};

export const OnboardingEvent = { WEAR_STATUS: 1 };

export interface OnboardingPacket {
  cmdId: number;
  magic: number;
  processId: number | null;
  subProcessId: number | null;
  errCode: number | null;
  event: number | null;
  eventParam: number | null;
}

export const OnboardingCmd = {
  CONFIG: 1,
};

export class OnboardingProto {
  private constructor() {}

  static readonly Cmd = OnboardingCmd;
  static readonly Process = OnboardingProcess;
  static readonly Event = OnboardingEvent;
  static readonly SID = 0x10;

  static config(
    magic: number,
    processId: number,
    subProcessId: number | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, processId);
    if (subProcessId !== null) {
      const touchWriter = new ProtoWriter();
      touchWriter.intAlways(1, subProcessId);
      writer.message(3, touchWriter.toByteArray());
    }
    return G2Package.build(OnboardingCmd.CONFIG, magic, 3, writer.toByteArray());
  }

  static parse(payload: Uint8Array): OnboardingPacket {
    const reader = new ProtoReader(payload);
    const configMessage = reader.message(3);
    const eventMessage = reader.message(5);
    const touchMessage =
      configMessage === null ? null : configMessage.message(3);
    const configError = optionalInt(configMessage, 2);
    const eventError = optionalInt(eventMessage, 3);
    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      processId: optionalInt(configMessage, 1),
      subProcessId: optionalInt(touchMessage, 1),
      errCode: configError ?? eventError,
      event: optionalInt(eventMessage, 1),
      eventParam: optionalInt(eventMessage, 2),
    };
  }
}

// ---------------- Logger (0x0F) / Tracepoint (0x11) / DashboardExt (0x1F) ----------------

export interface LogPacket {
  cmdId: number;
  magic: number;
  bleTransEn: number | null;
  level: number | null;
  logStr: string | null;
  requestNames: string[];
  deleteName: string | null;
}

export class LoggerProto {
  private constructor() {}

  static readonly SID = 0x0f;

  static connectHeartbeat(magic: number, commandId = 0): Uint8Array {
    return G2Package.build(commandId, magic, null, null);
  }

  static parse(payload: Uint8Array): LogPacket {
    const reader = new ProtoReader(payload);
    const levelMessage = reader.message(4);
    const requestMessage = reader.message(6);
    const deleteMessage = reader.message(7);
    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      bleTransEn: presentInt(reader, 3),
      level: optionalInt(levelMessage, 1),
      logStr: reader.string(5),
      requestNames:
        requestMessage === null ? [] : requestMessage.repeatedStrings(1),
      deleteName: optionalString(deleteMessage, 1),
    };
  }
}

export interface TracePacket {
  cmdId: number;
  magic: number;
  requestNames: string[];
  deleteName: string | null;
  result: number | null;
}

export class TracepointProto {
  private constructor() {}

  static readonly SID = 0x11;

  static connectHeartbeat(magic: number, commandId = 0): Uint8Array {
    return G2Package.build(commandId, magic, null, null);
  }

  static parse(payload: Uint8Array): TracePacket {
    const reader = new ProtoReader(payload);
    const requestMessage = reader.message(3);
    const deleteMessage = reader.message(4);
    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      requestNames:
        requestMessage === null ? [] : requestMessage.repeatedStrings(1),
      deleteName: optionalString(deleteMessage, 1),
      result: optionalInt(reader.message(5), 1),
    };
  }
}

const DASHBOARD_EXT_CMD = {
  REQUEST_INFO: 0,
  REQUEST_UPGRADE: 2,
  SEND_PB_FILE_DATA: 5,
  WIDGET_CTX_RESPONSE: 9,
  COMPRESS_NONE: 0,
};

export interface PbFileInfo {
  exists: number;
  version: string;
  hash: string;
}

export interface FileData {
  sessionId: number;
  totalSize: number;
  compressMode: number;
  fragmentIndex: number;
  fragmentPacketSize: number;
  osStatus: number;
}

export interface WidgetCtxResp {
  subCmd: number;
  status: number;
  widgetPositionIndex: number;
  userExtIndex: number;
  mapSessionId: number;
  mapFragmentIndex: number;
}

export interface WidgetCtxUpdate {
  textItems: number;
  imageWidgetPosition: number | null;
  imageUserExtIndex: number | null;
  imageMapSize: number | null;
  imageCompressMode: number | null;
  imageRawDataSize: number;
  imageSessionId: number | null;
  imageFragmentIndex: number | null;
  imageFragmentPacketSize: number | null;
  setupWidgetPosition: number | null;
  setupStatus: number | null;
  setupVersion: string | null;
  setupHash: string | null;
}

export interface DashboardExtPacket {
  cmdId: number;
  magic: number;
  pbInfo: PbFileInfo | null;
  upgradeStatus: number | null;
  transmitStartCmd: number | null;
  fileStatus: number | null;
  updateNotify: number | null;
  widgetRes: number | null;
  reqPbInfoCmd: number | null;
  reqUpgradeCmd: number | null;
  sendFile: FileData | null;
  resFile: FileData | null;
  widgetCtx: WidgetCtxResp | null;
  widgetCtxUpdate: WidgetCtxUpdate | null;
}

function parseWidgetCtxUpdate(reader: ProtoReader): WidgetCtxUpdate {
  const imageMessage = reader.message(2);
  const setupMessage = reader.message(3);
  const textMessage = reader.message(1);
  const rawData = imageMessage === null ? null : imageMessage.bytes(5);
  return {
    textItems: textMessage === null ? 0 : textMessage.messages(1).length,
    imageWidgetPosition: presentIntOrZero(imageMessage, 1),
    imageUserExtIndex: presentIntOrZero(imageMessage, 2),
    imageMapSize: presentIntOrZero(imageMessage, 3),
    imageCompressMode: presentIntOrZero(imageMessage, 4),
    imageRawDataSize: rawData === null ? 0 : rawData.length,
    imageSessionId: presentIntOrZero(imageMessage, 6),
    imageFragmentIndex: presentIntOrZero(imageMessage, 7),
    imageFragmentPacketSize: presentIntOrZero(imageMessage, 8),
    setupWidgetPosition: presentIntOrZero(setupMessage, 1),
    setupStatus: presentIntOrZero(setupMessage, 2),
    setupVersion: optionalString(setupMessage, 3),
    setupHash: optionalString(setupMessage, 4),
  };
}

function parseDashboardExtFileData(reader: ProtoReader): FileData {
  return {
    sessionId: reader.int(1) ?? 0,
    totalSize: reader.int(2) ?? 0,
    compressMode: reader.int(3) ?? 0,
    fragmentIndex: reader.int(4) ?? 0,
    fragmentPacketSize: reader.int(5) ?? 0,
    osStatus: reader.int(6) ?? 0,
  };
}

export class DashboardExtProto {
  private constructor() {}

  static readonly SID = 0x1f;

  static requestPbInfo(
    magic: number,
    commandId = DASHBOARD_EXT_CMD.REQUEST_INFO,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, 1);
    return G2Package.build(commandId, magic, 3, writer.toByteArray());
  }

  static requestUpgrade(magic: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, 0);
    return G2Package.build(
      DASHBOARD_EXT_CMD.REQUEST_UPGRADE,
      magic,
      5,
      writer.toByteArray(),
    );
  }

  static sendPbFileData(
    magic: number,
    sessionId: number,
    totalSize: number,
    fragmentIndex: number,
    fragmentPacketSize: number,
    rawData: Uint8Array,
    compressMode = DASHBOARD_EXT_CMD.COMPRESS_NONE,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    writer.intAlways(2, totalSize);
    writer.intAlways(3, compressMode);
    writer.intAlways(4, fragmentIndex);
    writer.intAlways(5, fragmentPacketSize);
    writer.bytesAlways(6, rawData);
    return G2Package.build(
      DASHBOARD_EXT_CMD.SEND_PB_FILE_DATA,
      magic,
      8,
      writer.toByteArray(),
    );
  }

  static widgetCtxResponse(
    magic: number,
    subCmd = 0,
    widgetPositionIndex = 0,
    userExtIndex = 0,
    mapSessionId = 0,
    mapFragmentIndex = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, subCmd);
    writer.intAlways(2, 0);
    writer.intAlways(3, widgetPositionIndex);
    writer.intAlways(4, userExtIndex);
    writer.intAlways(5, mapSessionId);
    writer.intAlways(6, mapFragmentIndex);
    return G2Package.build(
      DASHBOARD_EXT_CMD.WIDGET_CTX_RESPONSE,
      magic,
      12,
      writer.toByteArray(),
    );
  }

  static parse(payload: Uint8Array): DashboardExtPacket {
    const reader = new ProtoReader(payload);
    const infoMessage = reader.message(4);
    const pbInfo: PbFileInfo | null =
      infoMessage === null
        ? null
        : {
            exists: infoMessage.int(1) ?? 0,
            version: stringOrEmpty(infoMessage, 2),
            hash: stringOrEmpty(infoMessage, 3),
          };
    const resFileMessage = reader.message(9);
    const resFile =
      resFileMessage === null ? null : parseDashboardExtFileData(resFileMessage);
    const sendFileMessage = reader.message(8);
    const sendFile: FileData | null =
      sendFileMessage === null
        ? null
        : {
            sessionId: sendFileMessage.int(1) ?? 0,
            totalSize: sendFileMessage.int(2) ?? 0,
            compressMode: sendFileMessage.int(3) ?? 0,
            fragmentIndex: sendFileMessage.int(4) ?? 0,
            fragmentPacketSize: sendFileMessage.int(5) ?? 0,
            osStatus: 0,
          };
    const upgradeMessage = reader.message(6);
    const transmitMessage = reader.message(7);
    const updateNotifyMessage = reader.message(10);
    const reqPbInfoMessage = reader.message(3);
    const reqUpgradeMessage = reader.message(5);
    const widgetCtxMessage = reader.message(12);
    const widgetCtx: WidgetCtxResp | null =
      widgetCtxMessage === null
        ? null
        : {
            subCmd: widgetCtxMessage.int(1) ?? 0,
            status: widgetCtxMessage.int(2) ?? 0,
            widgetPositionIndex: widgetCtxMessage.int(3) ?? 0,
            userExtIndex: widgetCtxMessage.int(4) ?? 0,
            mapSessionId: widgetCtxMessage.int(5) ?? 0,
            mapFragmentIndex: widgetCtxMessage.int(6) ?? 0,
          };
    const updateMessage = reader.message(11);
    const widgetCtxUpdate =
      updateMessage === null ? null : parseWidgetCtxUpdate(updateMessage);
    return {
      cmdId: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      pbInfo,
      upgradeStatus: upgradeMessage === null ? null : upgradeMessage.int(1) ?? 0,
      transmitStartCmd: transmitMessage === null ? null : transmitMessage.int(1) ?? 0,
      fileStatus: resFile === null ? null : resFile.osStatus,
      updateNotify:
        updateNotifyMessage === null ? null : updateNotifyMessage.int(1) ?? 0,
      widgetRes: optionalInt(widgetCtxMessage, 2),
      reqPbInfoCmd: presentIntOrZero(reqPbInfoMessage, 1),
      reqUpgradeCmd: presentIntOrZero(reqUpgradeMessage, 1),
      sendFile,
      resFile,
      widgetCtx,
      widgetCtxUpdate,
    };
  }
}
