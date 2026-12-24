import { encodeUtf8 } from '../byte/utf8.js';
import { encodeHex } from '../hex.js';
import {
  type DeepPartial,
  nonZero,
  optionalInt,
  optionalString,
  presentInt,
  stringOrEmpty,
} from './codec-helpers.js';
import { formatJavaDouble as formatDouble } from '../num/jvm-number.js';
import { ProtoReader, ProtoWriter } from './proto.js';

const SERVICE_ENTRIES: ReadonlyArray<readonly [number, string]> = [
  [0x01, 'Dashboard/app launch'],
  [0x03, 'Menu'],
  [0x04, 'Notifications'],
  [0x05, 'Translation (Translate)'],
  [0x06, 'Teleprompter (Teleprompt)'],
  [0x07, 'Even AI'],
  [0x08, 'Navigation'],
  [0x09, 'Settings (G2Setting)'],
  [0x0a, 'Transcribe'],
  [0x0b, 'Conversation (Conversate)'],
  [0x0c, 'Quicklist'],
  [0x0d, 'Sync info (SyncInfo)'],
  [0x0e, 'Health'],
  [0x0f, 'Logger'],
  [0x10, 'Onboarding'],
  [0x11, 'Tracepoint'],
  [0x12, 'Notes'],
  [0x13, 'Audio report'],
  [0x1f, 'Dashboard extension'],
  [0x20, 'Module settings'],
  [0x30, 'Terminal'],
  [0x80, 'DevCfg (auth/heartbeat/time)'],
  [0x81, 'Glasses case'],
  [0x91, 'R1 ring data relay'],
  [0xc0, 'OTA command'],
  [0xc1, 'OTA raw data'],
  [0xc4, 'File service command'],
  [0xc5, 'File service data'],
  [0xc6, 'File service export'],
  [0xe0, 'EvenHub'],
];

export const G2ServiceCatalog = { entries: SERVICE_ENTRIES };

export class G2Package {
  private constructor() {}

  static build(
    commandId: number,
    magic: number,
    magicField: number | null = null,
    payload: Uint8Array | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, commandId);
    writer.intAlways(2, magic);
    if (magicField !== null && payload !== null) writer.message(magicField, payload);
    return writer.toByteArray();
  }

  static commandId(payload: Uint8Array): number {
    return new ProtoReader(payload).int(1) ?? 0;
  }

  static magic(payload: Uint8Array): number {
    return new ProtoReader(payload).int(2) ?? 0;
  }

  static buildWithFields(
    commandId: number,
    magic: number,
    fields: ReadonlyMap<number, Uint8Array>,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, commandId);
    writer.intAlways(2, magic);
    for (const [tag, body] of fields) writer.message(tag, body);
    return writer.toByteArray();
  }
}

// ---------------- Translate (0x05) ----------------

export const TranslateCmd = {
  CTRL: 1,
  RESULT: 2,
  NOTIFY: 161,
  MODE_SWITCH: 163,
  LANG_SWITCH_REQ: 164,
  LANG_SWITCH_RSP: 165,
  HEARTBEAT: 255,
};

export const TranslateCtrl = {
  NONE: 0,
  OPEN: 1,
  CLOSE: 2,
  PAUSE: 3,
  RESUME: 4,
};

export const TranslateErrorCode = {
  SUCCESS: 0,
  FAIL: 1,
  NETWORK: 2,
  NOT_SUPPORT: 3,
  FALLBACK_FAIL: 4,
};

export interface LangItem {
  key: string;
  text: string;
}

export interface TranslateControl {
  cmd: number;
  languagePair: Uint8Array | null;
  useAudio: number | null;
  errorCode: number | null;
  langList: LangItem[];
  srcKey: string | null;
  dstKey: string | null;
}

export interface TranslateResult {
  srcText: string;
  dstText: string;
  errorCode: number;
  endFlag: number;
  speaker: string;
}

export interface TranslateNotify {
  cmd: number;
  errorCode: number;
}

export interface TranslateResp {
  errorCode: number;
}

export interface TranslatePacket {
  cmd: number;
  magic: number;
  control: TranslateControl | null;
  result: TranslateResult | null;
  notify: TranslateNotify | null;
  mode: number | null;
  resp: TranslateResp | null;
  langSwitchKey: string | null;
  langSwitchError: number | null;
}

export class TranslateProto {
  private constructor() {}

  static readonly Cmd = TranslateCmd;
  static readonly Ctrl = TranslateCtrl;
  static readonly ErrorCode = TranslateErrorCode;

  static ctrl(
    magic: number,
    cmd: number,
    languagePair: Uint8Array | null = null,
    useAudio: boolean | null = null,
  ): Uint8Array {
    return TranslateProto.ctrlFull(magic, cmd, languagePair, useAudio, null, null, null);
  }

  static ctrlFull(
    magic: number,
    cmd: number,
    languagePair: Uint8Array | null = null,
    useAudio: boolean | null = null,
    langList: ReadonlyArray<LangItem> | null = null,
    srcKey: string | null = null,
    dstKey: string | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmd);
    if (languagePair !== null && languagePair.length > 0) {
      writer.bytesAlways(2, languagePair);
    }
    if (useAudio !== null) writer.intAlways(3, useAudio ? 1 : 0);
    if (langList !== null) {
      for (const item of langList) {
        const itemWriter = new ProtoWriter();
        if (item.key.length > 0) itemWriter.bytesAlways(1, encodeUtf8(item.key));
        if (item.text.length > 0) itemWriter.bytesAlways(2, encodeUtf8(item.text));
        writer.message(5, itemWriter.toByteArray());
      }
    }
    if (srcKey !== null) writer.bytesAlways(6, encodeUtf8(srcKey));
    if (dstKey !== null) writer.bytesAlways(7, encodeUtf8(dstKey));
    return G2Package.build(TranslateCmd.CTRL, magic, 3, writer.toByteArray());
  }

  static open(magic: number, languagePair: string, useAudio = true): Uint8Array {
    return TranslateProto.ctrl(
      magic,
      TranslateCtrl.OPEN,
      encodeUtf8(languagePair),
      useAudio,
    );
  }

  static close(magic: number): Uint8Array {
    return TranslateProto.ctrl(magic, TranslateCtrl.CLOSE);
  }

  static pause(magic: number): Uint8Array {
    return TranslateProto.ctrl(magic, TranslateCtrl.PAUSE);
  }

  static resume(magic: number): Uint8Array {
    return TranslateProto.ctrl(magic, TranslateCtrl.RESUME);
  }

  static modeSwitch(magic: number, mode: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, mode);
    return G2Package.build(TranslateCmd.MODE_SWITCH, magic, 6, writer.toByteArray());
  }

  static heartbeat(magic: number): Uint8Array {
    return G2Package.build(TranslateCmd.HEARTBEAT, magic, 8, new Uint8Array(0));
  }

  static langSwitchRequest(magic: number, langKey: string): Uint8Array {
    const writer = new ProtoWriter();
    writer.bytesAlways(1, encodeUtf8(langKey));
    return G2Package.build(TranslateCmd.LANG_SWITCH_REQ, magic, 9, writer.toByteArray());
  }

  static langSwitchResponse(magic: number, errorCode: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errorCode);
    return G2Package.build(TranslateCmd.LANG_SWITCH_RSP, magic, 10, writer.toByteArray());
  }

  static response(magic: number, errorCode: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, errorCode);
    return G2Package.build(2, magic, 7, writer.toByteArray());
  }

  static parseControl(payload: Uint8Array): TranslateControl | null {
    const message = new ProtoReader(payload).message(3);
    if (message === null) return null;
    return {
      cmd: message.int(1) ?? 0,
      languagePair: message.bytes(2),
      useAudio: message.has(3) ? message.int(3) : null,
      errorCode: message.has(4) ? message.int(4) : null,
      langList: message.messages(5).map((item) => ({
        key: stringOrEmpty(item, 1),
        text: stringOrEmpty(item, 2),
      })),
      srcKey: optionalString(message, 6),
      dstKey: optionalString(message, 7),
    };
  }

  static parseResult(payload: Uint8Array): TranslateResult | null {
    const message = new ProtoReader(payload).message(4);
    if (message === null) return null;
    return {
      srcText: stringOrEmpty(message, 1),
      dstText: stringOrEmpty(message, 2),
      errorCode: message.int(3) ?? 0,
      endFlag: message.int(4) ?? 0,
      speaker: stringOrEmpty(message, 5),
    };
  }

  static parseNotify(payload: Uint8Array): TranslateNotify | null {
    const message = new ProtoReader(payload).message(5);
    if (message === null) return null;
    return { cmd: message.int(1) ?? 0, errorCode: message.int(2) ?? 0 };
  }

  static parse(payload: Uint8Array): TranslatePacket {
    const reader = new ProtoReader(payload);
    const modeMessage = reader.message(6);
    const respMessage = reader.message(7);
    const langRequestMessage = reader.message(9);
    const langResponseMessage = reader.message(10);
    return {
      cmd: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      control: TranslateProto.parseControl(payload),
      result: TranslateProto.parseResult(payload),
      notify: TranslateProto.parseNotify(payload),
      mode: modeMessage === null ? null : modeMessage.int(1),
      resp: respMessage === null ? null : { errorCode: respMessage.int(1) ?? 0 },
      langSwitchKey:
        langRequestMessage === null ? null : optionalString(langRequestMessage, 1),
      langSwitchError: langResponseMessage === null ? null : langResponseMessage.int(1),
    };
  }
}

// ---------------- AudioReport (0x13) ----------------

export const AudioReportCmd = {
  CONTROL: 1,
  STATUS_NOTIFY: 161,
  COMM_RESP: 162,
};

export const AudioReportCtrl = {
  NONE: 0,
  START: 1,
  STOP: 2,
};

export const AudioReportResult = {
  NONE: 0,
  COMPLETED: 1,
  CANCELED: 2,
};

export interface AudioReportNotify {
  result: number;
}

export interface AudioReportPacket {
  cmd: number;
  magic: number;
  ctrlCmd: number | null;
  promptText: string | null;
  notify: AudioReportNotify | null;
  commError: number | null;
}

export class AudioReportProto {
  private constructor() {}

  static readonly Cmd = AudioReportCmd;
  static readonly Ctrl = AudioReportCtrl;
  static readonly Result = AudioReportResult;

  static control(magic: number, cmd: number, promptText = ''): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmd);
    if (promptText.length > 0) writer.bytesAlways(2, encodeUtf8(promptText));
    return G2Package.build(AudioReportCmd.CONTROL, magic, 3, writer.toByteArray());
  }

  static start(magic: number, promptText = 'Even audio report'): Uint8Array {
    return AudioReportProto.control(magic, AudioReportCtrl.START, promptText);
  }

  static stop(magic: number): Uint8Array {
    return AudioReportProto.control(magic, AudioReportCtrl.STOP);
  }

  static parseStatusNotify(payload: Uint8Array): AudioReportNotify | null {
    const message = new ProtoReader(payload).message(4);
    if (message === null) return null;
    return { result: message.int(1) ?? 0 };
  }

  static parseCommError(payload: Uint8Array): number | null {
    const message = new ProtoReader(payload).message(5);
    return message === null ? null : message.int(1) ?? 0;
  }

  static parse(payload: Uint8Array): AudioReportPacket {
    const reader = new ProtoReader(payload);
    const controlMessage = reader.message(3);
    return {
      cmd: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      ctrlCmd: optionalInt(controlMessage, 1),
      promptText: optionalString(controlMessage, 2),
      notify: AudioReportProto.parseStatusNotify(payload),
      commError: AudioReportProto.parseCommError(payload),
    };
  }
}

// ---------------- Notes (0x12) ----------------

export const NoteAppCmd = {
  LIST_ITEM: 1,
  DETAIL_META: 2,
  DETAIL_PAGE: 3,
  CONTROL: 4,
  DRAFT_ASR_RESULT: 5,
  COMM_RESP: 166,
};

export const NoteOsCmd = {
  STATUS_NOTIFY: 161,
  LIST_REQUEST: 162,
  DETAIL_REQUEST: 163,
  PAGE_REQUEST: 164,
  PAGE_LOAD_DONE: 165,
  COMM_RESP: 166,
  DRAFT_CONTROL: 167,
  DRAFT_VOICE_CONTROL: 168,
};

export const NoteUpdateType = { FULL: 1, MODIFY: 2 };
export const NoteCtrl = {
  NONE: 0,
  CLOSE: 2,
  REFRESH: 4,
  DETAIL_INVALID: 5,
};
export const NoteDraftAction = {
  NONE: 0,
  CREATE: 1,
  UNDO: 2,
  SAVE: 3,
  DISCARD: 4,
};
export const NoteDraftVoiceAction = {
  NONE: 0,
  START: 1,
  STOP_MANUAL: 2,
  STOP_TIMEOUT: 3,
};
export const NoteBatchDir = { INIT: 0, UP: 1, DOWN: 2 };
export const NoteBatchStatus = { OK: 0, NO_MORE: 1, FAILED: 2 };
export const NoteEntry = {
  NONE: 0,
  SHORTCUT_FOREGROUND: 1,
  BACKGROUND: 2,
};

export interface NoteItem {
  noteId: Uint8Array;
  displayTime: string;
  isPinned: boolean;
  title: string;
  summary: string;
}

export interface NoteListItem {
  sessionId: number;
  updateType: number;
  dir: number;
  batchStatus: number;
  items: NoteItem[];
  errorCode: number | null;
  fromNoteId: Uint8Array | null;
  requestId: number | null;
}

export interface NoteDetailMeta {
  noteId: Uint8Array;
  title: string;
  displayTime: string;
  isPinned: boolean;
  totalPages: number;
  totalLines: number;
  errorCode: number | null;
  requestId: number | null;
}

export interface NoteDetailPage {
  noteId: Uint8Array;
  pageId: number;
  pageLineCount: number;
  pageText: string;
  startLine: number;
  requestId: number | null;
  errorCode: number | null;
}

export interface NoteControl {
  cmd: number;
  entry: number | null;
  errorCode: number | null;
  noteId: Uint8Array | null;
}

export interface NoteListRequest {
  dir: number | null;
  fromNoteId: Uint8Array | null;
  requestId: number | null;
}

export interface NoteDetailRequest {
  noteId: Uint8Array;
  requestId: number | null;
}

export interface NotePageRequest {
  noteId: Uint8Array;
  pageId: number;
  requestId: number | null;
}

export interface NotePageLoadDone {
  noteId: Uint8Array;
  startPageId: number;
  endPageId: number;
}

export interface NoteCommResp {
  ackedCommand: number;
  errorCode: number;
}

export interface NoteStatusNotify {
  cmd: number;
  entry: number | null;
  errorCode: number | null;
}

export interface NoteDraftAsr {
  replaceFrom: number;
  text: string;
  lineCount: number;
  isFinal: boolean;
}

export interface NoteDraftControl {
  action: number;
  entry: number | null;
}

export interface NoteDraftVoiceControl {
  action: number;
}

export interface NotePacket {
  cmd: number;
  magic: number;
  text: string | null;
  errorCode: number | null;
  listItem: NoteListItem | null;
  detailMeta: NoteDetailMeta | null;
  detailPage: NoteDetailPage | null;
  control: NoteControl | null;
  listReq: NoteListRequest | null;
  detailReq: NoteDetailRequest | null;
  pageReq: NotePageRequest | null;
  loadDone: NotePageLoadDone | null;
  commResp: NoteCommResp | null;
  statusNotify: NoteStatusNotify | null;
  draftAsr: NoteDraftAsr | null;
  draftControl: NoteDraftControl | null;
  draftVoice: NoteDraftVoiceControl | null;
  networkDisconnected: boolean | null;
}

function noteItemBody(item: DeepPartial<NoteItem>): Uint8Array {
  const writer = new ProtoWriter();
  writer.bytesAlways(1, item.noteId ?? new Uint8Array(0));
  if ((item.displayTime ?? '').length > 0) writer.stringAlways(2, item.displayTime ?? '');
  if (item.isPinned) writer.boolAlways(3, true);
  if ((item.title ?? '').length > 0) writer.bytesAlways(4, encodeUtf8(item.title ?? ''));
  if ((item.summary ?? '').length > 0) writer.bytesAlways(5, encodeUtf8(item.summary ?? ''));
  return writer.toByteArray();
}

function parseNoteItem(reader: ProtoReader): NoteItem {
  return {
    noteId: reader.bytes(1) ?? new Uint8Array(0),
    displayTime: stringOrEmpty(reader, 2),
    isPinned: reader.bool(3) ?? false,
    title: stringOrEmpty(reader, 4),
    summary: stringOrEmpty(reader, 5),
  };
}

export class NoteProto {
  private constructor() {}

  static readonly AppCmd = NoteAppCmd;
  static readonly OsCmd = NoteOsCmd;
  static readonly UpdateType = NoteUpdateType;
  static readonly Ctrl = NoteCtrl;
  static readonly DraftAction = NoteDraftAction;
  static readonly DraftVoiceAction = NoteDraftVoiceAction;
  static readonly BatchDir = NoteBatchDir;
  static readonly BatchStatus = NoteBatchStatus;
  static readonly Entry = NoteEntry;
  static readonly SID = 0x12;

  static listItem(
    magic: number,
    sessionId: number,
    updateType: number,
    dir: number,
    batchStatus: number,
    items: ReadonlyArray<DeepPartial<NoteItem>>,
    errorCode = 0,
    fromNoteId: Uint8Array | null = null,
    requestId = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, sessionId);
    writer.intAlways(2, updateType);
    writer.intAlways(3, dir);
    writer.intAlways(4, batchStatus);
    for (const item of items) writer.message(7, noteItemBody(item));
    if (errorCode !== 0) writer.intAlways(8, errorCode);
    if (fromNoteId !== null) writer.bytesAlways(9, fromNoteId);
    if (requestId !== 0) writer.intAlways(10, requestId);
    return G2Package.build(NoteAppCmd.LIST_ITEM, magic, 3, writer.toByteArray());
  }

  static detailMeta(
    magic: number,
    noteId: Uint8Array,
    title: string,
    displayTime: string,
    isPinned: boolean,
    totalPages: number,
    totalLines: number,
    errorCode = 0,
    requestId = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.bytesAlways(1, noteId);
    writer.bytesAlways(2, encodeUtf8(title));
    if (displayTime.length > 0) writer.stringAlways(3, displayTime);
    if (isPinned) writer.boolAlways(4, true);
    writer.intAlways(5, totalPages);
    writer.intAlways(6, totalLines);
    if (errorCode !== 0) writer.intAlways(7, errorCode);
    if (requestId !== 0) writer.intAlways(8, requestId);
    return G2Package.build(NoteAppCmd.DETAIL_META, magic, 4, writer.toByteArray());
  }

  static detailPage(
    magic: number,
    noteId: Uint8Array,
    pageId: number,
    pageLineCount: number,
    pageText: string,
    startLine: number,
    requestId = 0,
    errorCode = 0,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.bytesAlways(1, noteId);
    writer.intAlways(2, pageId);
    writer.intAlways(3, pageLineCount);
    writer.bytesAlways(4, encodeUtf8(pageText));
    writer.intAlways(5, startLine);
    if (requestId !== 0) writer.intAlways(6, requestId);
    if (errorCode !== 0) writer.intAlways(7, errorCode);
    return G2Package.build(NoteAppCmd.DETAIL_PAGE, magic, 5, writer.toByteArray());
  }

  static ctrl(
    magic: number,
    cmd: number,
    entry: number | null = null,
    errorCode = 0,
    noteId: Uint8Array | null = null,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmd);
    if (entry !== null) writer.intAlways(2, entry);
    if (errorCode !== 0) writer.intAlways(3, errorCode);
    if (noteId !== null) writer.bytesAlways(4, noteId);
    return G2Package.build(NoteAppCmd.CONTROL, magic, 6, writer.toByteArray());
  }

  static close(magic: number, noteId: Uint8Array | null = null): Uint8Array {
    return NoteProto.ctrl(magic, NoteCtrl.CLOSE, null, 0, noteId);
  }

  static refresh(magic: number, noteId: Uint8Array | null = null): Uint8Array {
    return NoteProto.ctrl(magic, NoteCtrl.REFRESH, null, 0, noteId);
  }

  static detailInvalid(magic: number, noteId: Uint8Array): Uint8Array {
    return NoteProto.ctrl(magic, NoteCtrl.DETAIL_INVALID, null, 0, noteId);
  }

  static draftAsrResult(
    magic: number,
    replaceFrom: number,
    text: string,
    lineCount: number,
    isFinal: boolean,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, replaceFrom);
    writer.bytesAlways(2, encodeUtf8(text));
    writer.intAlways(3, lineCount);
    writer.boolAlways(4, isFinal);
    return G2Package.build(NoteAppCmd.DRAFT_ASR_RESULT, magic, 13, writer.toByteArray());
  }

  static commResp(magic: number, ackedCommand: number, errorCode = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, ackedCommand);
    writer.intAlways(2, errorCode);
    return G2Package.build(NoteAppCmd.COMM_RESP, magic, 12, writer.toByteArray());
  }

  static parse(payload: Uint8Array): NotePacket {
    const reader = new ProtoReader(payload);
    const cmd = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;

    const listMessage = reader.message(3);
    const listItem: NoteListItem | null =
      listMessage === null
        ? null
        : {
            sessionId: listMessage.int(1) ?? 0,
            updateType: listMessage.int(2) ?? 0,
            dir: listMessage.int(3) ?? 0,
            batchStatus: listMessage.int(4) ?? 0,
            items: listMessage.messages(7).map(parseNoteItem),
            errorCode: presentInt(listMessage, 8),
            fromNoteId: listMessage.bytes(9),
            requestId: presentInt(listMessage, 10),
          };

    const detailMetaMessage = reader.message(4);
    const detailMeta: NoteDetailMeta | null =
      detailMetaMessage === null
        ? null
        : {
            noteId: detailMetaMessage.bytes(1) ?? new Uint8Array(0),
            title: stringOrEmpty(detailMetaMessage, 2),
            displayTime: stringOrEmpty(detailMetaMessage, 3),
            isPinned: detailMetaMessage.bool(4) ?? false,
            totalPages: detailMetaMessage.int(5) ?? 0,
            totalLines: detailMetaMessage.int(6) ?? 0,
            errorCode: presentInt(detailMetaMessage, 7),
            requestId: presentInt(detailMetaMessage, 8),
          };

    const detailPageMessage = reader.message(5);
    const detailPage: NoteDetailPage | null =
      detailPageMessage === null
        ? null
        : {
            noteId: detailPageMessage.bytes(1) ?? new Uint8Array(0),
            pageId: detailPageMessage.int(2) ?? 0,
            pageLineCount: detailPageMessage.int(3) ?? 0,
            pageText: stringOrEmpty(detailPageMessage, 4),
            startLine: detailPageMessage.int(5) ?? 0,
            requestId: presentInt(detailPageMessage, 6),
            errorCode: presentInt(detailPageMessage, 7),
          };

    const controlMessage = reader.message(6);
    const control: NoteControl | null =
      controlMessage === null
        ? null
        : {
            cmd: controlMessage.int(1) ?? 0,
            entry: presentInt(controlMessage, 2),
            errorCode: presentInt(controlMessage, 3),
            noteId: controlMessage.bytes(4),
          };

    const listRequestMessage = reader.message(7);
    const listReq: NoteListRequest | null =
      listRequestMessage === null
        ? null
        : {
            dir: presentInt(listRequestMessage, 1),
            fromNoteId: listRequestMessage.bytes(2),
            requestId: presentInt(listRequestMessage, 3),
          };

    const detailRequestMessage = reader.message(8);
    const detailReq: NoteDetailRequest | null =
      detailRequestMessage === null
        ? null
        : {
            noteId: detailRequestMessage.bytes(1) ?? new Uint8Array(0),
            requestId: presentInt(detailRequestMessage, 2),
          };

    const pageRequestMessage = reader.message(9);
    const pageReq: NotePageRequest | null =
      pageRequestMessage === null
        ? null
        : {
            noteId: pageRequestMessage.bytes(1) ?? new Uint8Array(0),
            pageId: pageRequestMessage.int(2) ?? 0,
            requestId: presentInt(pageRequestMessage, 3),
          };

    const loadDoneMessage = reader.message(10);
    const loadDone: NotePageLoadDone | null =
      loadDoneMessage === null
        ? null
        : {
            noteId: loadDoneMessage.bytes(1) ?? new Uint8Array(0),
            startPageId: loadDoneMessage.int(2) ?? 0,
            endPageId: loadDoneMessage.int(3) ?? 0,
          };

    const statusNotifyMessage = reader.message(11);
    const statusNotify: NoteStatusNotify | null =
      statusNotifyMessage === null
        ? null
        : {
            cmd: statusNotifyMessage.int(1) ?? 0,
            entry: presentInt(statusNotifyMessage, 2),
            errorCode: presentInt(statusNotifyMessage, 3),
          };

    const commRespMessage = reader.message(12);
    const commResp: NoteCommResp | null =
      commRespMessage === null
        ? null
        : {
            ackedCommand: commRespMessage.int(1) ?? 0,
            errorCode: commRespMessage.int(2) ?? 0,
          };

    const draftAsrMessage = reader.message(13);
    const draftAsr: NoteDraftAsr | null =
      draftAsrMessage === null
        ? null
        : {
            replaceFrom: draftAsrMessage.int(1) ?? 0,
            text: stringOrEmpty(draftAsrMessage, 2),
            lineCount: draftAsrMessage.int(3) ?? 0,
            isFinal: draftAsrMessage.bool(4) ?? false,
          };

    const draftControlMessage = reader.message(14);
    const draftControl: NoteDraftControl | null =
      draftControlMessage === null
        ? null
        : {
            action: draftControlMessage.int(1) ?? 0,
            entry: presentInt(draftControlMessage, 2),
          };

    const draftVoiceMessage = reader.message(15);
    const draftVoice: NoteDraftVoiceControl | null =
      draftVoiceMessage === null ? null : { action: draftVoiceMessage.int(1) ?? 0 };

    const networkMessage = reader.message(16);
    const network = networkMessage === null ? null : networkMessage.bool(1);

    const text =
      detailPage?.pageText ??
      listItem?.items[0]?.title ??
      detailMeta?.title ??
      draftAsr?.text ??
      (detailReq === null ? null : encodeHex(detailReq.noteId)) ??
      (listReq === null ? null : `dir=${listReq.dir}`) ??
      (pageReq === null ? null : `page=${pageReq.pageId}`);

    const errorCode =
      nonZero(commResp?.errorCode) ??
      nonZero(detailMeta?.errorCode) ??
      nonZero(detailPage?.errorCode) ??
      nonZero(listItem?.errorCode) ??
      nonZero(statusNotify?.errorCode);

    return {
      cmd,
      magic,
      text,
      errorCode,
      listItem,
      detailMeta,
      detailPage,
      control,
      listReq,
      detailReq,
      pageReq,
      loadDone,
      commResp,
      statusNotify,
      draftAsr,
      draftControl,
      draftVoice,
      networkDisconnected: network,
    };
  }
}

// ---------------- Quicklist (0x0C) ----------------

export const QuicklistCmd = { ITEM: 1, MULT_ITEMS: 2, EVENT: 3 };
export const QuicklistDataType = { UNKNOWN: 0, FULL_UPDATE: 1, ADD: 2 };
export const QuicklistTsType = { DATETIME: 0, DATE: 1, TIME: 2 };
export const QuicklistEventType = {
  NONE: 0,
  UPDATE_DATA_UP: 1,
  UPDATE_DATA_DOWN: 2,
};

export interface QuicklistItem {
  uid: number;
  index: number;
  isCompleted: boolean;
  timestamp: bigint;
  title: string;
  errorCode: number | null;
  tsType: number;
}

export interface QuicklistMultItems {
  dataType: number;
  totalCount: number;
  items: QuicklistItem[];
  errorCode: number | null;
}

export interface QuicklistEvent {
  event: number;
  uid: number;
  errorCode: number | null;
}

export interface QuicklistForegroundResult {
  createdCount: number;
  outcome: number;
  previewTitles: string[];
  resultText: string;
  errorCode: number | null;
}

export interface QuicklistForegroundAsr {
  replaceFrom: number;
  text: string;
  isFinal: boolean;
}

export interface QuicklistPacket {
  cmd: number;
  magic: number;
  item: QuicklistItem | null;
  multItems: QuicklistMultItems | null;
  event: QuicklistEvent | null;
  foregroundResult: QuicklistForegroundResult | null;
  foregroundAsr: QuicklistForegroundAsr | null;
  commRespAcked: number | null;
  commRespError: number | null;
}

function quicklistItemBody(item: DeepPartial<QuicklistItem>): Uint8Array {
  const writer = new ProtoWriter();
  const tsType = item.tsType ?? 0;
  writer.intAlways(1, item.uid ?? 0);
  writer.intAlways(2, item.index ?? 0);
  writer.intAlways(3, item.isCompleted ? 1 : 0);
  if ((item.timestamp ?? 0n) !== 0n) writer.int64(4, item.timestamp ?? 0n);
  if ((item.title ?? '').length > 0) writer.bytesAlways(5, encodeUtf8(item.title ?? ''));
  if (item.errorCode !== null && item.errorCode !== undefined) {
    writer.intAlways(6, item.errorCode);
  }
  if (tsType !== QuicklistTsType.DATETIME) writer.intAlways(7, tsType);
  return writer.toByteArray();
}

function parseQuicklistItem(reader: ProtoReader): QuicklistItem {
  return {
    uid: reader.int(1) ?? 0,
    index: reader.int(2) ?? 0,
    isCompleted: (reader.int(3) ?? 0) !== 0,
    timestamp: reader.varint(4) ?? 0n,
    title: stringOrEmpty(reader, 5),
    errorCode: presentInt(reader, 6),
    tsType: reader.int(7) ?? 0,
  };
}

export class QuicklistProto {
  private constructor() {}

  static readonly Cmd = QuicklistCmd;
  static readonly DataType = QuicklistDataType;
  static readonly TsType = QuicklistTsType;
  static readonly EventType = QuicklistEventType;
  static readonly SID = 0x0c;

  static item(magic: number, item: DeepPartial<QuicklistItem>): Uint8Array {
    return G2Package.build(QuicklistCmd.ITEM, magic, 3, quicklistItemBody(item));
  }

  static multItems(
    magic: number,
    dataType: number,
    items: ReadonlyArray<DeepPartial<QuicklistItem>>,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, dataType);
    writer.intAlways(2, items.length);
    for (const item of items) writer.message(3, quicklistItemBody(item));
    return G2Package.build(QuicklistCmd.MULT_ITEMS, magic, 4, writer.toByteArray());
  }

  static fullUpdate(
    magic: number,
    items: ReadonlyArray<DeepPartial<QuicklistItem>>,
  ): Uint8Array {
    return QuicklistProto.multItems(magic, QuicklistDataType.FULL_UPDATE, items);
  }

  static commResp(magic: number, ackedCommand: number, errorCode = 0): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, ackedCommand);
    writer.intAlways(2, errorCode);
    return G2Package.build(QuicklistCmd.EVENT, magic, 9, writer.toByteArray());
  }

  static addItem(magic: number, item: DeepPartial<QuicklistItem>): Uint8Array {
    return QuicklistProto.item(magic, { ...item, index: 0 });
  }

  static parseItem(reader: ProtoReader): QuicklistItem {
    return parseQuicklistItem(reader);
  }

  static parse(payload: Uint8Array): QuicklistPacket {
    const reader = new ProtoReader(payload);
    const itemMessage = reader.message(3);
    const item = itemMessage === null ? null : parseQuicklistItem(itemMessage);
    const multMessage = reader.message(4);
    const multItems: QuicklistMultItems | null =
      multMessage === null
        ? null
        : {
            dataType: multMessage.int(1) ?? 0,
            totalCount: multMessage.int(2) ?? 0,
            items: multMessage.messages(3).map(parseQuicklistItem),
            errorCode: presentInt(multMessage, 4),
          };
    const eventMessage = reader.message(5);
    const event: QuicklistEvent | null =
      eventMessage === null
        ? null
        : {
            event: eventMessage.int(1) ?? 0,
            uid: eventMessage.int(2) ?? 0,
            errorCode: presentInt(eventMessage, 3),
          };
    const foregroundResultMessage = reader.message(8);
    const foregroundResult: QuicklistForegroundResult | null =
      foregroundResultMessage === null
        ? null
        : {
            createdCount: foregroundResultMessage.int(1) ?? 0,
            outcome: foregroundResultMessage.int(2) ?? 0,
            previewTitles: foregroundResultMessage.messages(3).map((preview) =>
              stringOrEmpty(preview, 1),
            ),
            resultText: stringOrEmpty(foregroundResultMessage, 4),
            errorCode: presentInt(foregroundResultMessage, 5),
          };
    const foregroundAsrMessage = reader.message(7);
    const foregroundAsr: QuicklistForegroundAsr | null =
      foregroundAsrMessage === null
        ? null
        : {
            replaceFrom: foregroundAsrMessage.int(1) ?? 0,
            text: stringOrEmpty(foregroundAsrMessage, 2),
            isFinal: foregroundAsrMessage.bool(3) ?? false,
          };
    const commMessage = reader.message(9);
    return {
      cmd: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      item,
      multItems,
      event,
      foregroundResult,
      foregroundAsr,
      commRespAcked: optionalInt(commMessage, 1),
      commRespError: optionalInt(commMessage, 2),
    };
  }

  static parseText(payload: Uint8Array): string | null {
    const packet = QuicklistProto.parse(payload);
    return (
      packet.item?.title ??
      packet.multItems?.items[0]?.title ??
      packet.foregroundResult?.resultText ??
      packet.foregroundAsr?.text ??
      null
    );
  }
}

// ---------------- Health (0x0E) ----------------

export const HealthCmd = {
  SINGLE_DATA: 1,
  MULT_DATA: 2,
  SLEEP_DETAIL: 5,
};

export const HealthDataType = {
  UNKNOWN: 0,
  ALL: 1,
  STEPS: 2,
  CALORIES: 3,
  SLEEP: 4,
  HEART_RATE: 5,
  BLOOD_OXYGEN: 6,
  TEMPERATURE: 7,
  HRV: 8,
  PRODUCTIVITY: 9,
};

export const HealthSleepState = { UNKNOWN: 0, AWAKE: 1, ASLEEP: 2 };

export interface SingleData {
  dataType: number;
  goal: number;
  value: number;
  avgValue: number | null;
  duration: number;
  errorCode: number | null;
  trend: number | null;
  minValue: number | null;
  maxValue: number | null;
}

export interface MultData {
  dataType: number;
  dataSet: SingleData[];
  errorCode: number | null;
  updatedAt: number | null;
  historyState: number | null;
}

export interface SingleHighlight {
  dataType: number;
  text: string;
  errorCode: number | null;
}

export interface MultHighlight {
  highlights: SingleHighlight[];
  errorCode: number | null;
  status: number | null;
}

export interface SleepSegment {
  state: number;
  durationSec: number;
}

export interface SleepDetail {
  gradeText: string;
  startAt: bigint;
  endAt: bigint;
  segments: SleepSegment[];
  utcOffsetMinutes?: number;
  errorCode: number | null;
}

export interface HealthPacket {
  cmd: number;
  magic: number;
  single: SingleData | null;
  mult: MultData | null;
  singleHighlight: SingleHighlight | null;
  multHighlight: MultHighlight | null;
  sleep: SleepDetail | null;
}

function singleBody(data: DeepPartial<SingleData>): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, data.dataType ?? 0);
  if ((data.goal ?? 0) !== 0) writer.intAlways(2, data.goal ?? 0);
  if ((data.value ?? 0) !== 0) writer.float(3, data.value ?? 0);
  if (data.avgValue !== null && data.avgValue !== undefined) {
    writer.floatAlways(4, data.avgValue);
  }
  if ((data.duration ?? 0) !== 0) writer.intAlways(5, data.duration ?? 0);
  if (data.errorCode !== null && data.errorCode !== undefined) {
    writer.intAlways(6, data.errorCode);
  }
  if (data.trend !== null && data.trend !== undefined) {
    writer.intAlways(7, data.trend);
  }
  if (data.minValue !== null && data.minValue !== undefined) {
    writer.floatAlways(8, data.minValue);
  }
  if (data.maxValue !== null && data.maxValue !== undefined) {
    writer.floatAlways(9, data.maxValue);
  }
  return writer.toByteArray();
}

function parseSingle(reader: ProtoReader): SingleData {
  return {
    dataType: reader.int(1) ?? 0,
    goal: reader.int(2) ?? 0,
    value: reader.float(3) ?? 0.0,
    avgValue: reader.has(4) ? reader.float(4) : null,
    duration: reader.int(5) ?? 0,
    errorCode: presentInt(reader, 6),
    trend: presentInt(reader, 7),
    minValue: reader.has(8) ? reader.float(8) : null,
    maxValue: reader.has(9) ? reader.float(9) : null,
  };
}

function toInt32(value: bigint): number {
  return Number(BigInt.asIntN(32, value));
}

export class HealthProto {
  private constructor() {}

  static readonly Cmd = HealthCmd;
  static readonly DataType = HealthDataType;
  static readonly SleepState = HealthSleepState;
  static readonly SID = 0x0e;

  static single(magic: number, data: DeepPartial<SingleData>): Uint8Array {
    return G2Package.build(HealthCmd.SINGLE_DATA, magic, 3, singleBody(data));
  }

  static mult(magic: number, data: DeepPartial<MultData>): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, data.dataType ?? 0);
    for (const item of data.dataSet ?? []) writer.message(2, singleBody(item));
    if (data.errorCode !== null && data.errorCode !== undefined) {
      writer.intAlways(3, data.errorCode);
    }
    if (data.updatedAt !== null && data.updatedAt !== undefined) {
      writer.intAlways(4, data.updatedAt);
    }
    if (data.historyState !== null && data.historyState !== undefined) {
      writer.intAlways(5, data.historyState);
    }
    return G2Package.build(HealthCmd.MULT_DATA, magic, 4, writer.toByteArray());
  }

  static sleepDetail(magic: number, detail: DeepPartial<SleepDetail>): Uint8Array {
    const writer = new ProtoWriter();
    const gradeText = detail.gradeText ?? '';
    if (gradeText.length > 0) writer.stringAlways(1, gradeText);
    writer.intAlways(2, toInt32(detail.startAt ?? 0n));
    writer.intAlways(3, toInt32(detail.endAt ?? 0n));
    for (const segment of detail.segments ?? []) {
      const segmentWriter = new ProtoWriter();
      segmentWriter.intAlways(1, segment.state ?? 0);
      segmentWriter.intAlways(2, segment.durationSec ?? 0);
      writer.message(4, segmentWriter.toByteArray());
    }
    if (detail.errorCode !== null && detail.errorCode !== undefined) {
      writer.intAlways(5, detail.errorCode);
    }
    if (detail.utcOffsetMinutes !== undefined) {
      const offset = detail.utcOffsetMinutes;
      writer.intAlways(6, ((offset << 1) ^ (offset >> 31)) >>> 0);
    }
    return G2Package.build(HealthCmd.SLEEP_DETAIL, magic, 7, writer.toByteArray());
  }

  static parse(payload: Uint8Array): HealthPacket {
    const reader = new ProtoReader(payload);
    const singleMessage = reader.message(3);
    const single = singleMessage === null ? null : parseSingle(singleMessage);
    const multMessage = reader.message(4);
    const mult: MultData | null =
      multMessage === null
        ? null
        : {
            dataType: multMessage.int(1) ?? 0,
            dataSet: multMessage.messages(2).map(parseSingle),
            errorCode: presentInt(multMessage, 3),
            updatedAt: presentInt(multMessage, 4),
            historyState: presentInt(multMessage, 5),
          };
    const singleHighlightMessage = reader.message(5);
    const singleHighlight: SingleHighlight | null =
      singleHighlightMessage === null
        ? null
        : {
            dataType: singleHighlightMessage.int(1) ?? 0,
            text: stringOrEmpty(singleHighlightMessage, 2),
            errorCode: presentInt(singleHighlightMessage, 3),
          };
    const multHighlightMessage = reader.message(6);
    const multHighlight: MultHighlight | null =
      multHighlightMessage === null
        ? null
        : {
            highlights: multHighlightMessage.messages(1).map((highlight) => ({
              dataType: highlight.int(1) ?? 0,
              text: stringOrEmpty(highlight, 2),
              errorCode: presentInt(highlight, 3),
            })),
            errorCode: presentInt(multHighlightMessage, 2),
            status: presentInt(multHighlightMessage, 3),
          };
    const sleepMessage = reader.message(7);
    const encodedUtcOffset = sleepMessage?.int(6) ?? null;
    const sleep: SleepDetail | null =
      sleepMessage === null
        ? null
        : {
            gradeText: stringOrEmpty(sleepMessage, 1),
            startAt: sleepMessage.varint(2) ?? 0n,
            endAt: sleepMessage.varint(3) ?? 0n,
            segments: sleepMessage.messages(4).map((segment) => ({
              state: segment.int(1) ?? 0,
              durationSec: segment.int(2) ?? 0,
            })),
            errorCode: presentInt(sleepMessage, 5),
            ...(encodedUtcOffset === null
              ? {}
              : { utcOffsetMinutes: (encodedUtcOffset >>> 1) ^ -(encodedUtcOffset & 1) }),
          };
    return {
      cmd: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      single,
      mult,
      singleHighlight,
      multHighlight,
      sleep,
    };
  }

  static dataTypeLabel(type: number): string {
    switch (type) {
      case HealthDataType.STEPS:
        return 'Steps';
      case HealthDataType.CALORIES:
        return 'Calories';
      case HealthDataType.SLEEP:
        return 'Sleep';
      case HealthDataType.HEART_RATE:
        return 'Heart rate';
      case HealthDataType.BLOOD_OXYGEN:
        return 'Blood oxygen';
      case HealthDataType.TEMPERATURE:
        return 'Temperature';
      case HealthDataType.HRV:
        return 'HRV';
      case HealthDataType.PRODUCTIVITY:
        return 'Productivity';
      case HealthDataType.ALL:
        return 'All';
      default:
        return `Type ${type}`;
    }
  }

  static sleepStateLabel(state: number): string {
    switch (state) {
      case HealthSleepState.AWAKE:
        return 'Awake';
      case HealthSleepState.ASLEEP:
        return 'Asleep';
      default:
        return 'Unknown';
    }
  }

  static describe(payload: Uint8Array): string {
    const packet = HealthProto.parse(payload);
    switch (packet.cmd) {
      case HealthCmd.SINGLE_DATA:
        return packet.single === null
          ? 'health single (empty)'
          : `health single ${HealthProto.dataTypeLabel(packet.single.dataType)} value=${formatDouble(packet.single.value)} goal=${packet.single.goal} duration=${packet.single.duration}`;
      case HealthCmd.MULT_DATA:
        return packet.mult === null
          ? 'health mult (empty)'
          : `health mult ${HealthProto.dataTypeLabel(packet.mult.dataType)} sets=${packet.mult.dataSet.length} updated=${packet.mult.updatedAt} history=${packet.mult.historyState}`;
      case HealthCmd.SLEEP_DETAIL:
        if (packet.sleep === null) return 'health sleep (empty)';
        return `health sleep grade='${packet.sleep.gradeText}' segments=${packet.sleep.segments.length} asleep=${packet.sleep.segments
          .filter((segment) => segment.state === HealthSleepState.ASLEEP)
          .reduce((sum, segment) => sum + segment.durationSec, 0)}s`;
      default:
        return `health cmd=${packet.cmd} magic=${packet.magic}`;
    }
  }
}

// ---------------- SyncInfo (0x0D) ----------------

export const SyncInfoCmd = { APP_REQUEST: 0, OS_NOTIFY: 1 };

export interface AppIds {
  backgroundAppId: number;
  foregroundAppId: number;
}

export class SyncInfoProto {
  private constructor() {}

  static readonly Cmd = SyncInfoCmd;

  static request(magic: number): Uint8Array {
    return G2Package.build(SyncInfoCmd.APP_REQUEST, magic, null, null);
  }

  static notify(
    magic: number,
    backgroundAppId: number,
    foregroundAppId: number,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, backgroundAppId);
    writer.intAlways(2, foregroundAppId);
    return G2Package.build(SyncInfoCmd.OS_NOTIFY, magic, 3, writer.toByteArray());
  }

  static parse(payload: Uint8Array): AppIds | null {
    const message = new ProtoReader(payload).message(3);
    if (message === null) return null;
    return {
      backgroundAppId: message.int(1) ?? 0,
      foregroundAppId: message.int(2) ?? 0,
    };
  }
}

// ---------------- ModuleConfig (0x20) ----------------

export interface ModuleConfig {
  cmd: number;
  magic: number;
  languageIndex: number | null;
  autoCloseValue: number | null;
}

export class ModuleConfigProto {
  private constructor() {}

  static readonly CMD_SYSTEM_GENERAL_SETTING = 0;
  static readonly SID = 0x20;

  static systemGeneralSetting(magic: number, languageIndex: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, languageIndex);
    return G2Package.build(0, magic, 3, writer.toByteArray());
  }

  static dashboardAutoClose(magic: number, autoCloseValue: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, autoCloseValue);
    return G2Package.build(0, magic, 4, writer.toByteArray());
  }

  static parse(payload: Uint8Array): ModuleConfig {
    const reader = new ProtoReader(payload);
    const languageMessage = reader.message(3);
    const autoCloseMessage = reader.message(4);
    return {
      cmd: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      languageIndex: optionalInt(languageMessage, 1),
      autoCloseValue: optionalInt(autoCloseMessage, 1),
    };
  }
}

// ---------------- Notification (0x04) ----------------

export const NotificationCmd = {
  NONE: 0,
  CTRL: 1,
  IOS: 2,
  WHITELIST_CTRL: 3,
  WHITELIST_CHK: 4,
  COMM_RSP: 161,
};

export const NotificationWhitelistCheck = {
  UNKNOWN: 0,
  FILE_INEXIST: 1,
  SUCCESS: 2,
  FAIL: 3,
};

export interface NotificationCtrl {
  enabled: number | null;
  autoDisp: number | null;
  dispTime: number | null;
  avoidDisturb: number | null;
  errorCode: number | null;
}

export interface WhitelistCheckResult {
  crc: number | null;
  status: number | null;
  errorCode: number | null;
}

export interface NotificationPacket {
  cmd: number;
  magic: number;
  ctrl: NotificationCtrl | null;
  commRespCmd: number | null;
  commRespError: number | null;
  whitelistCtrlDisable: number | null;
  whitelistCtrlError: number | null;
  whitelistCheck: WhitelistCheckResult | null;
}

export class NotificationProto {
  private constructor() {}

  static readonly Cmd = NotificationCmd;
  static readonly WhitelistCheck = NotificationWhitelistCheck;
  static readonly SID = 0x04;

  static parse(payload: Uint8Array): NotificationCtrl | null {
    const message = new ProtoReader(payload).message(3);
    if (message === null) return null;
    return {
      enabled: presentInt(message, 1),
      autoDisp: presentInt(message, 2),
      dispTime: presentInt(message, 3),
      errorCode: presentInt(message, 4),
      avoidDisturb: presentInt(message, 5),
    };
  }

  static parsePacket(payload: Uint8Array): NotificationPacket {
    const reader = new ProtoReader(payload);
    const ctrl = NotificationProto.parse(payload);
    const responseMessage = reader.message(5);
    const whitelistCtrlMessage = reader.message(6);
    const whitelistCheckMessage = reader.message(7);
    const whitelistCheck: WhitelistCheckResult | null =
      whitelistCheckMessage === null
        ? null
        : {
            crc: presentInt(whitelistCheckMessage, 1),
            status: presentInt(whitelistCheckMessage, 2),
            errorCode: presentInt(whitelistCheckMessage, 3),
          };
    return {
      cmd: reader.int(1) ?? 0,
      magic: reader.int(2) ?? 0,
      ctrl,
      commRespCmd: optionalInt(responseMessage, 1),
      commRespError: optionalInt(responseMessage, 2),
      whitelistCtrlDisable: presentInt(whitelistCtrlMessage, 1),
      whitelistCtrlError: presentInt(whitelistCtrlMessage, 2),
      whitelistCheck,
    };
  }

  static whitelistCheck(magic: number, crc: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, crc);
    return G2Package.build(NotificationCmd.WHITELIST_CHK, magic, 7, writer.toByteArray());
  }

  static control(
    magic: number,
    notificationEnable: boolean,
    autoDisplayEnable: boolean,
    avoidDisturbEnable: boolean,
    stayTimeSec = 5,
  ): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, notificationEnable ? 1 : 0);
    writer.intAlways(2, autoDisplayEnable ? 1 : 0);
    writer.intAlways(3, Math.max(0, stayTimeSec));
    writer.intAlways(5, avoidDisturbEnable ? 1 : 0);
    return G2Package.build(NotificationCmd.CTRL, magic, 3, writer.toByteArray());
  }

  static whitelistCtrl(magic: number, disable: boolean): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, disable ? 1 : 0);
    return G2Package.build(
      NotificationCmd.WHITELIST_CTRL,
      magic,
      6,
      writer.toByteArray(),
    );
  }

  static commResponse(magic: number, cmdId: number, errorCode: number): Uint8Array {
    const writer = new ProtoWriter();
    writer.intAlways(1, cmdId);
    writer.intAlways(2, errorCode);
    return G2Package.build(NotificationCmd.COMM_RSP, magic, 5, writer.toByteArray());
  }
}

// ---------------- Ring relay (0x91) ----------------

export const RingRelayCmd = { NONE: 0, EVENT: 1, RAW_DATA: 2 };

export interface RingEvent {
  ringMac: Uint8Array;
  eventId: number;
  eventParam: number;
  errorCode: number | null;
}

export interface RingRawData {
  battery: number | null;
  chargeStates: number | null;
  hr: number | null;
  hrTs: number | null;
  spo2: number | null;
  spo2Ts: number | null;
  hrv: number | null;
  hrvTs: number | null;
  temp: number | null;
  steps: number | null;
  actKcal: number | null;
  allKcal: number | null;
  tempTs: number | null;
  stepsTs: number | null;
  actKcalTs: number | null;
  allKcalTs: number | null;
  errorCode: number | null;
}

export interface RelayPacket {
  cmd: number;
  magic: number;
  event: RingEvent | null;
  raw: RingRawData | null;
}

export class RingRelayProto {
  private constructor() {}

  static readonly Cmd = RingRelayCmd;
  static readonly SID = 0x91;

  static parse(payload: Uint8Array): RelayPacket {
    const reader = new ProtoReader(payload);
    const cmd = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;
    const eventMessage = reader.message(3);
    const event: RingEvent | null =
      eventMessage === null
        ? null
        : {
            ringMac: eventMessage.bytes(1) ?? new Uint8Array(0),
            eventId: eventMessage.int(2) ?? 0,
            eventParam: eventMessage.int(3) ?? 0,
            errorCode: presentInt(eventMessage, 4),
          };
    const rawMessage = reader.message(4);
    const raw: RingRawData | null =
      rawMessage === null
        ? null
        : {
            battery: presentInt(rawMessage, 1),
            chargeStates: presentInt(rawMessage, 2),
            hr: presentInt(rawMessage, 3),
            hrTs: presentInt(rawMessage, 4),
            spo2: presentInt(rawMessage, 5),
            spo2Ts: presentInt(rawMessage, 6),
            hrv: presentInt(rawMessage, 7),
            hrvTs: presentInt(rawMessage, 8),
            temp: presentInt(rawMessage, 9),
            actKcal: presentInt(rawMessage, 11),
            allKcal: presentInt(rawMessage, 13),
            steps: presentInt(rawMessage, 15),
            tempTs: presentInt(rawMessage, 10),
            actKcalTs: presentInt(rawMessage, 12),
            allKcalTs: presentInt(rawMessage, 14),
            stepsTs: presentInt(rawMessage, 16),
            errorCode: presentInt(rawMessage, 17),
          };
    return { cmd, magic, event, raw };
  }
}

// ---------------- GlassesCase (0x81) ----------------

export interface CaseInfo {
  soc: number | null;
  chargeStatus: number | null;
  lidStatus: number | null;
  inCase: number | null;
  errorCode: number | null;
}

export class GlassesCaseProto {
  private constructor() {}

  static readonly SID = 0x81;

  static parse(payload: Uint8Array): CaseInfo | null {
    const message = new ProtoReader(payload).message(3);
    if (message === null) return null;
    return {
      soc: presentInt(message, 1),
      chargeStatus: presentInt(message, 2),
      lidStatus: presentInt(message, 3),
      inCase: presentInt(message, 4),
      errorCode: presentInt(message, 5),
    };
  }
}

// ---------------- Generic layouts ----------------

export interface Layout {
  sid: number;
  fields: ReadonlyArray<readonly [number, string]>;
}

function layout(sid: number, fields: ReadonlyArray<readonly [number, string]>): Layout {
  return { sid, fields };
}

const LAYOUTS = new Map<number, Layout>([
  [
    0x06,
    layout(0x06, [
      [3, 'ctrl'],
      [4, 'fileList'],
      [5, 'pageData'],
      [6, 'aiSync'],
      [7, 'statusNotify'],
      [8, 'fileListReq'],
      [9, 'fileSelect'],
      [10, 'pageDataReq'],
      [11, 'scrollSync'],
      [12, 'commResp'],
      [13, 'heartBeat'],
      [14, 'loadDone'],
      [15, 'modeSwitchReq'],
    ]),
  ],
  [
    0x0a,
    layout(0x0a, [
      [3, 'ctrl'],
      [4, 'result'],
      [5, 'notify'],
      [6, 'resp'],
      [7, 'heartbeat'],
    ]),
  ],
  [
    0x0b,
    layout(0x0b, [
      [3, 'ctrl'],
      [4, 'prepNoteListRequest'],
      [5, 'prepNoteList'],
      [6, 'prepNoteSelect'],
      [7, 'tagData'],
      [8, 'transcribeData'],
      [9, 'statusNotify'],
      [10, 'commResp'],
      [11, 'heartBeat'],
      [12, 'tagTrackingData'],
      [13, 'prepNotePacket'],
      [14, 'interfaceSwitchReq'],
      [15, 'interfaceSwitchRsp'],
      [16, 'langSwitchReq'],
      [17, 'langSwitchRsp'],
      [18, 'endSessionReq'],
    ]),
  ],
  [
    0xc0,
    layout(0xc0, [
      [3, 'upgradeResp'],
      [4, 'upgradeCmd'],
    ]),
  ],
  [
    0xc1,
    layout(0xc1, [
      [3, 'rawData'],
      [4, 'upgradeData'],
    ]),
  ],
]);

export const GenericDataPackage = {
  layouts: LAYOUTS,
  parseLayout(sid: number, payload: Uint8Array): string {
    const entry = LAYOUTS.get(sid);
    if (entry === undefined) return `svc=0x${sid.toString(16)} ${payload.length}B`;
    const reader = new ProtoReader(payload);
    const cmd = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;
    const present = entry.fields
      .filter(([field]) => reader.has(field))
      .map(([field, name]) => `${name}(f${field})`)
      .join(',');
    return `cmd=${cmd} magic=${magic} [${present}]`;
  },
};
