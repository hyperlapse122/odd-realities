import { encodeUtf8 } from '../byte/utf8.js';
import {
  type DeepPartial,
  optionalString,
  stringOrEmpty,
} from './codec-helpers.js';
import { ProtoReader, ProtoWriter } from './proto.js';

export const EvenAiCmd = {
  NONE: 0,
  CTRL: 1,
  VAD_INFO: 2,
  ASK_INFO: 3,
  ANALYSE_INFO: 4,
  REPLY_INFO: 5,
  SKILL: 6,
  PROMPT_INFO: 7,
  EVENT: 8,
  HEARTBEAT: 9,
  CONFIG: 10,
  HOME: 11,
  HISTORY: 12,
  AGENT_SYNC: 13,
  AGENT_MENU_REQUEST: 14,
  AGENT_SWITCH_REQUEST: 15,
  AGENT_SWITCH_RESPONSE: 16,
  AGENT_SWITCH_INFO: 17,
};

export const EvenAiStatus = {
  UNKNOWN: 0,
  WAKE_UP: 1,
  EXIT: 3,
  STANDBY: 4,
};

export const EvenAiEventType = {
  NONE: 0,
  SCROLL: 1,
  STREAM_COMPLETE: 2,
  DOUBLE_CLICK: 4,
  LONG_PRESS: 5,
  SKILL_ACTION_CONFIRM: 6,
  SKILL_ACTION_CONFIRM_TIMEOUT: 7,
  SKILL_ACTION_CANCEL: 8,
  SUGGESTION_CONFIRM: 9,
  HOME_REQUEST: 10,
};

export const EvenAiVad = {
  UNKNOWN: 0,
  START: 1,
  END: 2,
  TIMEOUT: 3,
};

export const EvenAiHistoryPacketType = {
  UNKNOWN: 0,
  PAGE_REQUEST: 1,
  PAGE_ITEM: 2,
  PAGE_END: 3,
};

export const EvenAiHistoryDirection = {
  UNKNOWN: 0,
  LATEST: 1,
  OLDER: 2,
  NEWER: 3,
};

export const EvenAiHistoryStatus = {
  OK: 0,
  ERROR: 1,
};

export const EvenAiSkill = {
  NONE: 0,
  BRIGHTNESS: 1,
  TRANSLATE_CTRL: 2,
  NOTIFICATION: 3,
  TELEPROMPT: 4,
  NAVIGATE: 5,
  CONVERSATE: 6,
  QUICKLIST: 7,
  AUTO_BRIGHTNESS: 8,
  NOTE: 9,
  CALENDAR: 10,
  EVENHUB: 11,
  TERMINAL: 12,
  EVEN_AI: 13,
  name(id: number): string {
    switch (id) {
      case 0:
        return 'None';
      case 1:
        return 'Brightness';
      case 2:
        return 'Translate';
      case 3:
        return 'Notifications';
      case 4:
        return 'Teleprompt';
      case 5:
        return 'Navigation';
      case 6:
        return 'Conversation';
      case 7:
        return 'Quicklist';
      case 8:
        return 'Auto brightness';
      case 9:
        return 'Note';
      case 10:
        return 'Calendar';
      case 11:
        return 'EvenHub';
      case 12:
        return 'Terminal';
      case 13:
        return 'Even AI';
      default:
        return `Skill ${id}`;
    }
  },
};

export const EvenAiSkillFeature = {
  NONE: 0,
  CONVERSATE: 1,
  TRANSLATE: 2,
  NAVIGATE: 3,
  TELEPROMPT: 4,
  EVENHUB: 5,
  TERMINAL: 6,
  EVEN_AI: 7,
  name(id: number): string {
    switch (id) {
      case 0:
        return 'None';
      case 1:
        return 'Conversation';
      case 2:
        return 'Translate';
      case 3:
        return 'Navigation';
      case 4:
        return 'Teleprompt';
      case 5:
        return 'EvenHub';
      case 6:
        return 'Terminal';
      case 7:
        return 'Even AI';
      default:
        return `Feature ${id}`;
    }
  },
};

export interface EvenAiControl {
  status: number;
  errorCode: number;
  triggerSource: number | null;
  displayLayer: number | null;
}

export interface EvenAiConfig {
  voiceSwitch: number;
  streamSpeed: number;
  errorCode: number;
  duplexMode: number;
  streamEnable: number;
  autoExitTimeoutS: number;
  disableVoiceWakeupDuringFeatures?: number;
}

export interface EvenAiVadInfo {
  vadStatus: number;
  errorCode: number;
}

export interface EvenAiAskInfo {
  cmdCnt: number;
  streamEnable: number;
  textMode: number;
  text: string;
  errorCode: number;
  replaceFrom: number;
  turnId: bigint;
  id: bigint;
}

export interface EvenAiReplyInfo {
  cmdCnt: number;
  streamEnable: number;
  textMode: number;
  text: string;
  errorCode: number;
  fTextEnd: number;
  turnId: bigint;
  id: bigint;
}

export interface EvenAiEventInfo {
  event: number;
  errorCode: number;
  longPressDurationType: number | null;
  skillAction: EvenAiSkillActionEvent | null;
  skillActionConfirmTimeout: EvenAiSkillInstanceEvent | null;
  skillActionCancel: EvenAiSkillInstanceEvent | null;
  suggestionConfirm: EvenAiSuggestionConfirmEvent | null;
}

export interface EvenAiHeartbeat {
  hbCnt: number;
  errorCode: number;
}

export interface EvenAiPromptInfo {
  promptType: number;
  errorCode: number;
  turnId: bigint;
  id: bigint;
  text: string;
}

export interface EvenAiHomeInfo {
  greeting: string;
  suggestions: Array<[number, string]>;
}

export interface EvenAiAgentItem {
  agentId: number;
  name: string;
}

export interface EvenAiAgentMenuInfo {
  revision: number;
  currentAgentId: number;
  items: EvenAiAgentItem[];
}

export interface EvenAiAgentMenuRequest {
  raw: boolean;
}

export interface EvenAiAgentSwitchRequest {
  requestId: number;
  revision: number;
  agentId: number;
}

export interface EvenAiAgentSwitchResponse {
  requestId: number;
  result: number;
  revision: number;
  currentAgentId: number;
}

export interface EvenAiAgentSwitchInfo {
  id: bigint;
  primaryText: string;
  secondaryText: string;
  anchorId: bigint;
}

export interface EvenAiSkillActionItem {
  actionId: number;
  text: string;
}

export interface EvenAiSkillActionUI {
  primaryText: string;
  secondaryText: string;
  actions: EvenAiSkillActionItem[];
  focusedActionId: number;
  selectionMode: number;
  selectedActionIds: number[];
  minSelectionCount: number;
  maxSelectionCount: number;
}

export interface EvenAiSkillTextList {
  items: string[];
  secondaryTexts: string[];
}

export interface EvenAiSkillTodoItem {
  title: string;
  dueTimeText: string;
  completed: boolean;
}

export interface EvenAiSkillCalendarItem {
  title: string;
  timeText: string;
  locationText: string;
}

export interface EvenAiSkillItemListUI {
  resultText: string;
  textList: EvenAiSkillTextList | null;
  todoList: EvenAiSkillTodoItem[];
  calendarList: EvenAiSkillCalendarItem[];
}

export interface EvenAiSkillValueUI {
  brightnessPercent: number | null;
  distance: number | null;
  heightLevel: number | null;
  resultText: string;
}

export interface EvenAiSkillFeatureUI {
  feature: number;
  primaryText: string;
  secondaryText: string;
}

export interface EvenAiSkillInfo {
  streamEnable: number;
  skillId: number;
  skillParam: number;
  text: string;
  errorCode: number;
  fTextEnd: number;
  skillInstanceId: number;
  actionUi: EvenAiSkillActionUI | null;
  itemListUi: EvenAiSkillItemListUI | null;
  valueUi: EvenAiSkillValueUI | null;
  featureUi: EvenAiSkillFeatureUI | null;
  turnId: bigint;
  id: bigint;
}

export interface EvenAiHistoryPageRequest {
  requestId: number;
  direction: number;
  anchorId: bigint;
  maxRecords: number;
}

export interface EvenAiHistoryTopic {
  topicId: bigint;
  anchorId: bigint;
  title: string;
  startAtUtcS: bigint;
  endAtUtcS: bigint;
  recordCount: number;
  timeText: string;
}

export interface EvenAiHistoryRecord {
  createdAtUtcS: bigint;
  ask: EvenAiAskInfo | null;
  reply: EvenAiReplyInfo | null;
  skill: EvenAiSkillInfo | null;
  prompt: EvenAiPromptInfo | null;
  agentSwitchInfo: EvenAiAgentSwitchInfo | null;
}

export interface EvenAiHistoryPageItem {
  requestId: number;
  direction: number;
  itemIndex: number;
  topic: EvenAiHistoryTopic | null;
  record: EvenAiHistoryRecord | null;
}

export interface EvenAiHistoryPageEnd {
  requestId: number;
  direction: number;
  status: number;
  itemCount: number;
  hasOlder: boolean;
  hasNewer: boolean;
}

export interface EvenAiHistoryDeleteTopic {
  topicId: bigint;
  anchorId: bigint;
  startAtUtcS: bigint;
  endAtUtcS: bigint;
  recordCount: number;
}

export interface EvenAiHistoryDeleteRecord {
  id: bigint;
  createdAtUtcS: bigint;
}

export interface EvenAiHistory {
  packetType: number;
  pageRequest: EvenAiHistoryPageRequest | null;
  pageItem: EvenAiHistoryPageItem | null;
  pageEnd: EvenAiHistoryPageEnd | null;
  topic: EvenAiHistoryTopic | null;
  deleteRecord: EvenAiHistoryDeleteRecord | null;
  errorCode: number;
  deleteTopic: EvenAiHistoryDeleteTopic | null;
}

export interface EvenAiSkillActionEvent {
  skillInstanceId: number;
  selectedActionIds: number[];
}

export interface EvenAiSkillInstanceEvent {
  skillInstanceId: number;
}

export interface EvenAiSuggestionConfirmEvent {
  suggestionId: number;
}

export interface EvenAiPacket {
  commandId: number;
  magic: number;
  sessionId: number;
  ctrl: EvenAiControl | null;
  vad: EvenAiVadInfo | null;
  ask: EvenAiAskInfo | null;
  analyseError: number | null;
  reply: EvenAiReplyInfo | null;
  event: EvenAiEventInfo | null;
  heartbeat: EvenAiHeartbeat | null;
  prompt: EvenAiPromptInfo | null;
  home: EvenAiHomeInfo | null;
  commError: number | null;
  config: EvenAiConfig | null;
  agentMenu: EvenAiAgentMenuInfo | null;
  agentMenuReq: boolean;
  agentSwitchReq: EvenAiAgentSwitchRequest | null;
  agentSwitchRsp: EvenAiAgentSwitchResponse | null;
  agentSwitchInfo: EvenAiAgentSwitchInfo | null;
  skill: EvenAiSkillInfo | null;
  history: EvenAiHistory | null;
  raw: Uint8Array;
}

function packageWith(
  commandId: number,
  magic: number,
  field: number,
  body: Uint8Array,
  sessionId: number,
): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, commandId);
  writer.intAlways(2, magic);
  writer.message(field, body);
  writer.intAlways(14, sessionId);
  return writer.toByteArray();
}

function parseAskInfo(reader: ProtoReader): EvenAiAskInfo {
  return {
    cmdCnt: reader.int(1) ?? 0,
    streamEnable: reader.int(2) ?? 0,
    textMode: reader.int(3) ?? 0,
    text: optionalString(reader, 4) ?? '',
    errorCode: reader.int(5) ?? 0,
    replaceFrom: reader.int(6) ?? 0,
    turnId: reader.varint(7) ?? 0n,
    id: reader.varint(8) ?? 0n,
  };
}

function parseReplyInfo(reader: ProtoReader): EvenAiReplyInfo {
  return {
    cmdCnt: reader.int(1) ?? 0,
    streamEnable: reader.int(2) ?? 0,
    textMode: reader.int(3) ?? 0,
    text: optionalString(reader, 4) ?? '',
    errorCode: reader.int(5) ?? 0,
    fTextEnd: reader.int(6) ?? 0,
    turnId: reader.varint(8) ?? 0n,
    id: reader.varint(9) ?? 0n,
  };
}

function parseSkillActionUi(reader: ProtoReader): EvenAiSkillActionUI {
  return {
    primaryText: optionalString(reader, 1) ?? '',
    secondaryText: optionalString(reader, 2) ?? '',
    actions: reader.messages(3).map((action) => ({
      actionId: action.int(1) ?? 0,
      text: optionalString(action, 2) ?? '',
    })),
    focusedActionId: reader.int(4) ?? 0,
    selectionMode: reader.int(5) ?? 0,
    selectedActionIds: reader.repeatedInts(6),
    minSelectionCount: reader.int(7) ?? 0,
    maxSelectionCount: reader.int(8) ?? 0,
  };
}

function parseSkillItemListUi(reader: ProtoReader): EvenAiSkillItemListUI {
  const textListMessage = reader.message(2);
  const todoMessage = reader.message(3);
  const calendarMessage = reader.message(4);
  return {
    resultText: optionalString(reader, 1) ?? '',
    textList:
      textListMessage === null
        ? null
        : {
            items: textListMessage.repeatedStrings(1),
            secondaryTexts: textListMessage.repeatedStrings(2),
          },
    todoList:
      todoMessage === null
        ? []
        : todoMessage.messages(1).map((todo) => ({
            title: optionalString(todo, 1) ?? '',
            dueTimeText: optionalString(todo, 2) ?? '',
            completed: todo.bool(3) ?? false,
          })),
    calendarList:
      calendarMessage === null
        ? []
        : calendarMessage.messages(1).map((calendar) => ({
            title: optionalString(calendar, 1) ?? '',
            timeText: optionalString(calendar, 2) ?? '',
            locationText: optionalString(calendar, 3) ?? '',
          })),
  };
}

function parseSkillValueUi(reader: ProtoReader): EvenAiSkillValueUI {
  return {
    brightnessPercent: reader.has(1) ? reader.int(1) ?? 0 : null,
    distance: reader.has(2) ? reader.int(2) ?? 0 : null,
    heightLevel: reader.has(3) ? reader.int(3) ?? 0 : null,
    resultText: optionalString(reader, 4) ?? '',
  };
}

function parseSkillFeatureUi(reader: ProtoReader): EvenAiSkillFeatureUI {
  return {
    feature: reader.int(1) ?? 0,
    primaryText: optionalString(reader, 2) ?? '',
    secondaryText: optionalString(reader, 3) ?? '',
  };
}

function parseSkillInfo(reader: ProtoReader): EvenAiSkillInfo {
  const actionMessage = reader.message(8);
  const itemListMessage = reader.message(9);
  const valueMessage = reader.message(10);
  const featureMessage = reader.message(11);
  return {
    streamEnable: reader.int(1) ?? 0,
    skillId: reader.int(2) ?? 0,
    skillParam: reader.int(3) ?? 0,
    text: optionalString(reader, 4) ?? '',
    errorCode: reader.int(5) ?? 0,
    fTextEnd: reader.int(6) ?? 0,
    skillInstanceId: reader.int(7) ?? 0,
    actionUi: actionMessage === null ? null : parseSkillActionUi(actionMessage),
    itemListUi: itemListMessage === null ? null : parseSkillItemListUi(itemListMessage),
    valueUi: valueMessage === null ? null : parseSkillValueUi(valueMessage),
    featureUi: featureMessage === null ? null : parseSkillFeatureUi(featureMessage),
    turnId: reader.varint(13) ?? 0n,
    id: reader.varint(14) ?? 0n,
  };
}

function parseHistoryTopic(reader: ProtoReader): EvenAiHistoryTopic {
  return {
    topicId: reader.varint(1) ?? 0n,
    anchorId: reader.varint(2) ?? 0n,
    title: optionalString(reader, 3) ?? '',
    startAtUtcS: reader.varint(4) ?? 0n,
    endAtUtcS: reader.varint(5) ?? 0n,
    recordCount: reader.int(6) ?? 0,
    timeText: optionalString(reader, 7) ?? '',
  };
}

function parseHistoryRecord(reader: ProtoReader): EvenAiHistoryRecord {
  const askMessage = reader.message(2);
  const replyMessage = reader.message(3);
  const skillMessage = reader.message(4);
  const promptMessage = reader.message(5);
  const agentSwitchMessage = reader.message(6);
  return {
    createdAtUtcS: reader.varint(1) ?? 0n,
    ask: askMessage === null ? null : parseAskInfo(askMessage),
    reply: replyMessage === null ? null : parseReplyInfo(replyMessage),
    skill: skillMessage === null ? null : parseSkillInfo(skillMessage),
    prompt:
      promptMessage === null
        ? null
        : {
            promptType: promptMessage.int(1) ?? 0,
            errorCode: promptMessage.int(2) ?? 0,
            turnId: promptMessage.varint(3) ?? 0n,
            id: promptMessage.varint(4) ?? 0n,
            text: optionalString(promptMessage, 5) ?? '',
          },
    agentSwitchInfo:
      agentSwitchMessage === null
        ? null
        : {
            id: agentSwitchMessage.varint(1) ?? 0n,
            primaryText: optionalString(agentSwitchMessage, 2) ?? '',
            secondaryText: optionalString(agentSwitchMessage, 3) ?? '',
            anchorId: agentSwitchMessage.varint(4) ?? 0n,
          },
  };
}

function parseHistory(reader: ProtoReader): EvenAiHistory {
  const pageRequestMessage = reader.message(2);
  const pageItemMessage = reader.message(3);
  const pageItemTopicMessage =
    pageItemMessage === null ? null : pageItemMessage.message(4);
  const pageItemRecordMessage =
    pageItemMessage === null ? null : pageItemMessage.message(5);
  const pageEndMessage = reader.message(4);
  const topicMessage = reader.message(5);
  const deleteRecordMessage = reader.message(6);
  const deleteTopicMessage = reader.message(8);
  return {
    packetType: reader.int(1) ?? 0,
    pageRequest:
      pageRequestMessage === null
        ? null
        : {
            requestId: pageRequestMessage.int(1) ?? 0,
            direction: pageRequestMessage.int(2) ?? 0,
            anchorId: pageRequestMessage.varint(3) ?? 0n,
            maxRecords: pageRequestMessage.int(4) ?? 0,
          },
    pageItem:
      pageItemMessage === null
        ? null
        : {
            requestId: pageItemMessage.int(1) ?? 0,
            direction: pageItemMessage.int(2) ?? 0,
            itemIndex: pageItemMessage.int(3) ?? 0,
            topic:
              pageItemTopicMessage === null
                ? null
                : parseHistoryTopic(pageItemTopicMessage),
            record:
              pageItemRecordMessage === null
                ? null
                : parseHistoryRecord(pageItemRecordMessage),
          },
    pageEnd:
      pageEndMessage === null
        ? null
        : {
            requestId: pageEndMessage.int(1) ?? 0,
            direction: pageEndMessage.int(2) ?? 0,
            status: pageEndMessage.int(3) ?? 0,
            itemCount: pageEndMessage.int(4) ?? 0,
            hasOlder: pageEndMessage.bool(5) ?? false,
            hasNewer: pageEndMessage.bool(6) ?? false,
          },
    topic: topicMessage === null ? null : parseHistoryTopic(topicMessage),
    deleteRecord:
      deleteRecordMessage === null
        ? null
        : {
            id: deleteRecordMessage.varint(1) ?? 0n,
            createdAtUtcS: deleteRecordMessage.varint(2) ?? 0n,
          },
    errorCode: reader.int(7) ?? 0,
    deleteTopic:
      deleteTopicMessage === null
        ? null
        : {
            topicId: deleteTopicMessage.varint(1) ?? 0n,
            anchorId: deleteTopicMessage.varint(2) ?? 0n,
            startAtUtcS: deleteTopicMessage.varint(3) ?? 0n,
            endAtUtcS: deleteTopicMessage.varint(4) ?? 0n,
            recordCount: deleteTopicMessage.int(5) ?? 0,
          },
  };
}

function parseCtrlInfo(reader: ProtoReader): EvenAiControl {
  const target = reader.message(3);
  return {
    status: reader.int(1) ?? 0,
    errorCode: reader.int(2) ?? 0,
    triggerSource: target === null || !target.has(1) ? null : target.int(1),
    displayLayer: target === null || !target.has(2) ? null : target.int(2),
  };
}

function parseEventInfo(reader: ProtoReader): EvenAiEventInfo {
  const longPress = reader.message(3);
  const action = reader.message(4);
  const timeout = reader.message(5);
  const cancel = reader.message(6);
  const suggestion = reader.message(7);
  return {
    event: reader.int(1) ?? 0,
    errorCode: reader.int(2) ?? 0,
    longPressDurationType:
      longPress === null || !longPress.has(1) ? null : longPress.int(1),
    skillAction:
      action === null
        ? null
        : {
            skillInstanceId: action.int(1) ?? 0,
            selectedActionIds: action.repeatedInts(2),
          },
    skillActionConfirmTimeout:
      timeout === null ? null : { skillInstanceId: timeout.int(1) ?? 0 },
    skillActionCancel:
      cancel === null ? null : { skillInstanceId: cancel.int(1) ?? 0 },
    suggestionConfirm:
      suggestion === null ? null : { suggestionId: suggestion.int(1) ?? 0 },
  };
}

function encodeHistoryTopic(topic: DeepPartial<EvenAiHistoryTopic>): Uint8Array {
  const writer = new ProtoWriter();
  writer.int64(1, topic.topicId ?? 0n);
  writer.int64(2, topic.anchorId ?? 0n);
  writer.bytesAlways(3, encodeUtf8(topic.title ?? ''));
  writer.int64(4, topic.startAtUtcS ?? 0n);
  writer.int64(5, topic.endAtUtcS ?? 0n);
  writer.intAlways(6, topic.recordCount ?? 0);
  writer.bytesAlways(7, encodeUtf8(topic.timeText ?? ''));
  return writer.toByteArray();
}

function encodeHistoryRecord(record: DeepPartial<EvenAiHistoryRecord>): Uint8Array {
  const writer = new ProtoWriter();
  writer.int64(1, record.createdAtUtcS ?? 0n);
  if (record.ask !== null && record.ask !== undefined) {
    const ask = record.ask;
    const askWriter = new ProtoWriter();
    askWriter.intAlways(1, ask.cmdCnt ?? 0);
    askWriter.intAlways(2, ask.streamEnable ?? 0);
    askWriter.intAlways(3, ask.textMode ?? 0);
    askWriter.bytesAlways(4, encodeUtf8(ask.text ?? ''));
    askWriter.intAlways(5, ask.errorCode ?? 0);
    askWriter.intAlways(6, ask.replaceFrom ?? 0);
    askWriter.int64(7, ask.turnId ?? 0n);
    askWriter.int64(8, ask.id ?? 0n);
    writer.message(2, askWriter.toByteArray());
  }
  if (record.reply !== null && record.reply !== undefined) {
    const reply = record.reply;
    const replyWriter = new ProtoWriter();
    replyWriter.intAlways(1, reply.cmdCnt ?? 0);
    replyWriter.intAlways(2, reply.streamEnable ?? 0);
    replyWriter.intAlways(3, reply.textMode ?? 0);
    replyWriter.bytesAlways(4, encodeUtf8(reply.text ?? ''));
    replyWriter.intAlways(5, reply.errorCode ?? 0);
    replyWriter.intAlways(6, reply.fTextEnd ?? 0);
    replyWriter.int64(8, reply.turnId ?? 0n);
    replyWriter.int64(9, reply.id ?? 0n);
    writer.message(3, replyWriter.toByteArray());
  }
  if (record.skill !== null && record.skill !== undefined) {
    writer.message(4, encodeSkillInfo(record.skill));
  }
  if (record.prompt !== null && record.prompt !== undefined) {
    const prompt = record.prompt;
    const promptWriter = new ProtoWriter();
    promptWriter.intAlways(1, prompt.promptType ?? 0);
    promptWriter.intAlways(2, prompt.errorCode ?? 0);
    promptWriter.int64(3, prompt.turnId ?? 0n);
    promptWriter.int64(4, prompt.id ?? 0n);
    promptWriter.bytesAlways(5, encodeUtf8(prompt.text ?? ''));
    writer.message(5, promptWriter.toByteArray());
  }
  if (record.agentSwitchInfo !== null && record.agentSwitchInfo !== undefined) {
    const info = record.agentSwitchInfo;
    const infoWriter = new ProtoWriter();
    infoWriter.int64Always(1, info.id ?? 0n);
    infoWriter.bytesAlways(2, encodeUtf8(info.primaryText ?? ''));
    infoWriter.bytesAlways(3, encodeUtf8(info.secondaryText ?? ''));
    infoWriter.int64Always(4, info.anchorId ?? 0n);
    writer.message(6, infoWriter.toByteArray());
  }
  return writer.toByteArray();
}

function encodeSkillActionUi(ui: DeepPartial<EvenAiSkillActionUI>): Uint8Array {
  const writer = new ProtoWriter();
  writer.bytesAlways(1, encodeUtf8(ui.primaryText ?? ''));
  writer.bytesAlways(2, encodeUtf8(ui.secondaryText ?? ''));
  for (const action of ui.actions ?? []) {
    const actionWriter = new ProtoWriter();
    actionWriter.intAlways(1, action.actionId ?? 0);
    actionWriter.bytesAlways(2, encodeUtf8(action.text ?? ''));
    writer.message(3, actionWriter.toByteArray());
  }
  writer.intAlways(4, ui.focusedActionId ?? 0);
  writer.intAlways(5, ui.selectionMode ?? 0);
  for (const actionId of ui.selectedActionIds ?? []) {
    writer.intAlways(6, actionId);
  }
  writer.intAlways(7, ui.minSelectionCount ?? 0);
  writer.intAlways(8, ui.maxSelectionCount ?? 0);
  return writer.toByteArray();
}

function encodeSkillInfo(info: DeepPartial<EvenAiSkillInfo>): Uint8Array {
  const writer = new ProtoWriter();
  writer.intAlways(1, info.streamEnable ?? 0);
  writer.intAlways(2, info.skillId ?? 0);
  writer.intAlways(3, info.skillParam ?? 0);
  writer.bytesAlways(4, encodeUtf8(info.text ?? ''));
  writer.intAlways(5, info.errorCode ?? 0);
  writer.intAlways(6, info.fTextEnd ?? 0);
  writer.intAlways(7, info.skillInstanceId ?? 0);
  if (info.actionUi !== null && info.actionUi !== undefined) {
    writer.message(8, encodeSkillActionUi(info.actionUi));
  }
  if (info.itemListUi !== null && info.itemListUi !== undefined) {
    const itemList = info.itemListUi;
    const itemListWriter = new ProtoWriter();
    itemListWriter.bytesAlways(1, encodeUtf8(itemList.resultText ?? ''));
    if (itemList.textList !== null && itemList.textList !== undefined) {
      const textList = itemList.textList;
      const textListWriter = new ProtoWriter();
      for (const item of textList.items ?? []) {
        textListWriter.bytesAlways(1, encodeUtf8(item));
      }
      for (const secondary of textList.secondaryTexts ?? []) {
        textListWriter.bytesAlways(2, encodeUtf8(secondary));
      }
      itemListWriter.message(2, textListWriter.toByteArray());
    }
    if ((itemList.todoList ?? []).length > 0) {
      const todoWriter = new ProtoWriter();
      for (const todo of itemList.todoList ?? []) {
        const todoItemWriter = new ProtoWriter();
        todoItemWriter.bytesAlways(1, encodeUtf8(todo.title ?? ''));
        todoItemWriter.bytesAlways(2, encodeUtf8(todo.dueTimeText ?? ''));
        todoItemWriter.boolAlways(3, todo.completed ?? false);
        todoWriter.message(1, todoItemWriter.toByteArray());
      }
      itemListWriter.message(3, todoWriter.toByteArray());
    }
    if ((itemList.calendarList ?? []).length > 0) {
      const calendarWriter = new ProtoWriter();
      for (const calendar of itemList.calendarList ?? []) {
        const calendarItemWriter = new ProtoWriter();
        calendarItemWriter.bytesAlways(1, encodeUtf8(calendar.title ?? ''));
        calendarItemWriter.bytesAlways(2, encodeUtf8(calendar.timeText ?? ''));
        calendarItemWriter.bytesAlways(3, encodeUtf8(calendar.locationText ?? ''));
        calendarWriter.message(1, calendarItemWriter.toByteArray());
      }
      itemListWriter.message(4, calendarWriter.toByteArray());
    }
    writer.message(9, itemListWriter.toByteArray());
  }
  if (info.valueUi !== null && info.valueUi !== undefined) {
    const valueUi = info.valueUi;
    const valueWriter = new ProtoWriter();
    if (valueUi.brightnessPercent !== null && valueUi.brightnessPercent !== undefined) {
      valueWriter.intAlways(1, valueUi.brightnessPercent);
    }
    if (valueUi.distance !== null && valueUi.distance !== undefined) {
      valueWriter.intAlways(2, valueUi.distance);
    }
    if (valueUi.heightLevel !== null && valueUi.heightLevel !== undefined) {
      valueWriter.intAlways(3, valueUi.heightLevel);
    }
    valueWriter.bytesAlways(4, encodeUtf8(valueUi.resultText ?? ''));
    writer.message(10, valueWriter.toByteArray());
  }
  if (info.featureUi !== null && info.featureUi !== undefined) {
    const featureUi = info.featureUi;
    const featureWriter = new ProtoWriter();
    featureWriter.intAlways(1, featureUi.feature ?? 0);
    featureWriter.bytesAlways(2, encodeUtf8(featureUi.primaryText ?? ''));
    featureWriter.bytesAlways(3, encodeUtf8(featureUi.secondaryText ?? ''));
    writer.message(11, featureWriter.toByteArray());
  }
  writer.int64(13, info.turnId ?? 0n);
  writer.int64(14, info.id ?? 0n);
  return writer.toByteArray();
}

export class EvenAiProto {
  private constructor() {}

  static ctrl(
    magic: number,
    status: number,
    sessionId: number,
    triggerSource: number | null = null,
    displayLayer: number | null = null,
    errorCode = 0,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, status);
    if (errorCode !== 0) body.intAlways(2, errorCode);
    if (triggerSource !== null || displayLayer !== null) {
      const target = new ProtoWriter();
      if (triggerSource !== null) target.intAlways(1, triggerSource);
      if (displayLayer !== null) target.intAlways(2, displayLayer);
      body.message(3, target.toByteArray());
    }
    return packageWith(EvenAiCmd.CTRL, magic, 3, body.toByteArray(), sessionId);
  }

  static config(
    magic: number,
    voiceSwitch: number,
    streamSpeed: number,
    duplexMode: number,
    streamEnable: number,
    autoExitTimeoutS: number,
    sessionId = 0,
    disableVoiceWakeupDuringFeatures?: number,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, voiceSwitch);
    body.intAlways(2, streamSpeed);
    body.intAlways(4, duplexMode);
    body.intAlways(5, streamEnable);
    body.intAlways(6, autoExitTimeoutS);
    if (disableVoiceWakeupDuringFeatures !== undefined) {
      body.intAlways(7, disableVoiceWakeupDuringFeatures >>> 0);
    }
    return packageWith(EvenAiCmd.CONFIG, magic, 13, body.toByteArray(), sessionId);
  }

  static ask(
    magic: number,
    sessionId: number,
    text: string,
    cmdCnt = 0,
    streamEnable = 0,
    textMode = 0,
    replaceFrom = 0,
    turnId = 0n,
    id = 0n,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, cmdCnt);
    body.intAlways(2, streamEnable);
    body.intAlways(3, textMode);
    body.bytesAlways(4, encodeUtf8(text));
    if (replaceFrom !== 0) body.intAlways(6, replaceFrom);
    if (turnId !== 0n) body.int64Always(7, turnId);
    if (id !== 0n) body.int64Always(8, id);
    return packageWith(EvenAiCmd.ASK_INFO, magic, 5, body.toByteArray(), sessionId);
  }

  static analyse(magic: number, sessionId: number, errorCode = 0): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, errorCode);
    return packageWith(EvenAiCmd.ANALYSE_INFO, magic, 6, body.toByteArray(), sessionId);
  }

  static reply(
    magic: number,
    sessionId: number,
    text: string,
    cmdCnt = 0,
    streamEnable = 0,
    textMode = 0,
    fTextEnd = 0,
    turnId = 0n,
    id = 0n,
    errorCode = 0,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, cmdCnt);
    body.intAlways(2, streamEnable);
    body.intAlways(3, textMode);
    body.bytesAlways(4, encodeUtf8(text));
    if (errorCode !== 0) body.intAlways(5, errorCode);
    body.intAlways(6, fTextEnd);
    if (turnId !== 0n) body.int64Always(8, turnId);
    if (id !== 0n) body.int64Always(9, id);
    return packageWith(EvenAiCmd.REPLY_INFO, magic, 7, body.toByteArray(), sessionId);
  }

  static event(
    magic: number,
    sessionId: number,
    event: number,
    errorCode = 0,
    longPressDurationType: number | null = null,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, event);
    if (errorCode !== 0) body.intAlways(2, errorCode);
    if (longPressDurationType !== null) {
      const durationWriter = new ProtoWriter();
      durationWriter.intAlways(1, longPressDurationType);
      body.message(3, durationWriter.toByteArray());
    }
    return packageWith(EvenAiCmd.EVENT, magic, 10, body.toByteArray(), sessionId);
  }

  static heartbeat(magic: number, sessionId: number, hbCnt: number): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, hbCnt);
    return packageWith(EvenAiCmd.HEARTBEAT, magic, 11, body.toByteArray(), sessionId);
  }

  static prompt(
    magic: number,
    sessionId: number,
    promptType: number,
    turnId = 0n,
    id = 0n,
    text = '',
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, promptType);
    if (turnId !== 0n) body.int64Always(3, turnId);
    if (id !== 0n) body.int64Always(4, id);
    if (text.length > 0) body.bytesAlways(5, encodeUtf8(text));
    return packageWith(EvenAiCmd.PROMPT_INFO, magic, 9, body.toByteArray(), sessionId);
  }

  static home(
    magic: number,
    sessionId: number,
    greeting: string,
    suggestions: ReadonlyArray<readonly [number, string]>,
    errorCode = 0,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.bytesAlways(1, encodeUtf8(greeting));
    for (const [id, text] of suggestions) {
      const suggestionWriter = new ProtoWriter();
      suggestionWriter.intAlways(1, id);
      suggestionWriter.bytesAlways(2, encodeUtf8(text));
      body.message(2, suggestionWriter.toByteArray());
    }
    if (errorCode !== 0) body.intAlways(3, errorCode);
    return packageWith(EvenAiCmd.HOME, magic, 15, body.toByteArray(), sessionId);
  }

  static agentMenu(
    magic: number,
    sessionId: number,
    menu: DeepPartial<EvenAiAgentMenuInfo>,
    commandId = EvenAiCmd.AGENT_SYNC,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, menu.revision ?? 0);
    body.intAlways(2, menu.currentAgentId ?? 0);
    for (const item of menu.items ?? []) {
      const itemWriter = new ProtoWriter();
      itemWriter.intAlways(1, item.agentId ?? 0);
      itemWriter.bytesAlways(2, encodeUtf8(item.name ?? ''));
      body.message(3, itemWriter.toByteArray());
    }
    return packageWith(commandId, magic, 17, body.toByteArray(), sessionId);
  }

  static agentSwitchRequest(
    magic: number,
    sessionId: number,
    request: DeepPartial<EvenAiAgentSwitchRequest>,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, request.requestId ?? 0);
    body.intAlways(2, request.revision ?? 0);
    body.intAlways(3, request.agentId ?? 0);
    return packageWith(
      EvenAiCmd.AGENT_SWITCH_REQUEST,
      magic,
      19,
      body.toByteArray(),
      sessionId,
    );
  }

  static agentSwitchResponse(
    magic: number,
    sessionId: number,
    response: DeepPartial<EvenAiAgentSwitchResponse>,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.intAlways(1, response.requestId ?? 0);
    body.intAlways(2, response.result ?? 0);
    body.intAlways(3, response.revision ?? 0);
    body.intAlways(4, response.currentAgentId ?? 0);
    return packageWith(
      EvenAiCmd.AGENT_SWITCH_RESPONSE,
      magic,
      20,
      body.toByteArray(),
      sessionId,
    );
  }

  static agentSwitchInfo(
    magic: number,
    sessionId: number,
    info: DeepPartial<EvenAiAgentSwitchInfo>,
  ): Uint8Array {
    const body = new ProtoWriter();
    body.int64Always(1, info.id ?? 0n);
    body.bytesAlways(2, encodeUtf8(info.primaryText ?? ''));
    body.bytesAlways(3, encodeUtf8(info.secondaryText ?? ''));
    body.int64Always(4, info.anchorId ?? 0n);
    return packageWith(
      EvenAiCmd.AGENT_SWITCH_INFO,
      magic,
      21,
      body.toByteArray(),
      sessionId,
    );
  }

  static splitText(text: string, maxBytes = 512): string[] {
    if (text.length === 0) return [''];
    if (encodeUtf8(text).length <= maxBytes) return [text];
    const out: string[] = [];
    let current: string[] = [];
    let bytes = 0;
    let index = 0;
    while (index < text.length) {
      const codePoint = text.codePointAt(index) ?? 0;
      const charCount = codePoint > 0xffff ? 2 : 1;
      const piece = text.substring(index, index + charCount);
      const length = encodeUtf8(piece).length;
      if (bytes + length > maxBytes && current.length > 0) {
        out.push(current.join(''));
        current = [];
        bytes = 0;
      }
      current.push(piece);
      bytes += length;
      index += charCount;
    }
    if (current.length > 0) out.push(current.join(''));
    return out;
  }

  static historyPageRequest(
    magic: number,
    sessionId: number,
    requestId: number,
    direction: number,
    anchorId = 0n,
    maxRecords = 20,
  ): Uint8Array {
    const requestWriter = new ProtoWriter();
    requestWriter.intAlways(1, requestId);
    requestWriter.intAlways(2, direction);
    requestWriter.int64(3, anchorId);
    requestWriter.intAlways(4, maxRecords);
    const historyWriter = new ProtoWriter();
    historyWriter.intAlways(1, EvenAiHistoryPacketType.PAGE_REQUEST);
    historyWriter.message(2, requestWriter.toByteArray());
    return packageWith(
      EvenAiCmd.HISTORY,
      magic,
      16,
      historyWriter.toByteArray(),
      sessionId,
    );
  }

  static historyPageItem(
    magic: number,
    sessionId: number,
    requestId: number,
    direction: number,
    itemIndex: number,
    record: DeepPartial<EvenAiHistoryRecord>,
    topic: DeepPartial<EvenAiHistoryTopic> | null = null,
  ): Uint8Array {
    const itemWriter = new ProtoWriter();
    itemWriter.intAlways(1, requestId);
    itemWriter.intAlways(2, direction);
    itemWriter.intAlways(3, itemIndex);
    if (topic !== null) itemWriter.message(4, encodeHistoryTopic(topic));
    itemWriter.message(5, encodeHistoryRecord(record));
    const historyWriter = new ProtoWriter();
    historyWriter.intAlways(1, EvenAiHistoryPacketType.PAGE_ITEM);
    historyWriter.message(3, itemWriter.toByteArray());
    return packageWith(
      EvenAiCmd.HISTORY,
      magic,
      16,
      historyWriter.toByteArray(),
      sessionId,
    );
  }

  static historyPageEnd(
    magic: number,
    sessionId: number,
    requestId: number,
    direction: number,
    status: number = EvenAiHistoryStatus.OK,
    itemCount: number,
    hasOlder: boolean,
    hasNewer: boolean,
  ): Uint8Array {
    const endWriter = new ProtoWriter();
    endWriter.intAlways(1, requestId);
    endWriter.intAlways(2, direction);
    endWriter.intAlways(3, status);
    endWriter.intAlways(4, itemCount);
    endWriter.bool(5, hasOlder);
    endWriter.bool(6, hasNewer);
    const historyWriter = new ProtoWriter();
    historyWriter.intAlways(1, EvenAiHistoryPacketType.PAGE_END);
    historyWriter.message(4, endWriter.toByteArray());
    return packageWith(
      EvenAiCmd.HISTORY,
      magic,
      16,
      historyWriter.toByteArray(),
      sessionId,
    );
  }

  static encodeSkillActionUi(ui: DeepPartial<EvenAiSkillActionUI>): Uint8Array {
    return encodeSkillActionUi(ui);
  }

  static encodeSkillInfo(info: DeepPartial<EvenAiSkillInfo>): Uint8Array {
    return encodeSkillInfo(info);
  }

  static skill(
    magic: number,
    sessionId: number,
    info: DeepPartial<EvenAiSkillInfo>,
  ): Uint8Array {
    return packageWith(EvenAiCmd.SKILL, magic, 8, encodeSkillInfo(info), sessionId);
  }

  static skillActionConfirm(
    magic: number,
    sessionId: number,
    skillInstanceId: number,
    selectedActionIds: ReadonlyArray<number>,
    errorCode = 0,
  ): Uint8Array {
    const eventWriter = new ProtoWriter();
    eventWriter.intAlways(1, EvenAiEventType.SKILL_ACTION_CONFIRM);
    if (errorCode !== 0) eventWriter.intAlways(2, errorCode);
    const actionWriter = new ProtoWriter();
    actionWriter.intAlways(1, skillInstanceId);
    for (const actionId of selectedActionIds) {
      actionWriter.intAlways(2, actionId);
    }
    eventWriter.message(4, actionWriter.toByteArray());
    return packageWith(
      EvenAiCmd.EVENT,
      magic,
      10,
      eventWriter.toByteArray(),
      sessionId,
    );
  }

  static skillActionConfirmTimeout(
    magic: number,
    sessionId: number,
    skillInstanceId: number,
  ): Uint8Array {
    const eventWriter = new ProtoWriter();
    eventWriter.intAlways(1, EvenAiEventType.SKILL_ACTION_CONFIRM_TIMEOUT);
    const instanceWriter = new ProtoWriter();
    instanceWriter.intAlways(1, skillInstanceId);
    eventWriter.message(5, instanceWriter.toByteArray());
    return packageWith(
      EvenAiCmd.EVENT,
      magic,
      10,
      eventWriter.toByteArray(),
      sessionId,
    );
  }

  static skillActionCancel(
    magic: number,
    sessionId: number,
    skillInstanceId: number,
  ): Uint8Array {
    const eventWriter = new ProtoWriter();
    eventWriter.intAlways(1, EvenAiEventType.SKILL_ACTION_CANCEL);
    const instanceWriter = new ProtoWriter();
    instanceWriter.intAlways(1, skillInstanceId);
    eventWriter.message(6, instanceWriter.toByteArray());
    return packageWith(
      EvenAiCmd.EVENT,
      magic,
      10,
      eventWriter.toByteArray(),
      sessionId,
    );
  }

  static suggestionConfirm(
    magic: number,
    sessionId: number,
    suggestionId: number,
  ): Uint8Array {
    const eventWriter = new ProtoWriter();
    eventWriter.intAlways(1, EvenAiEventType.SUGGESTION_CONFIRM);
    const suggestionWriter = new ProtoWriter();
    suggestionWriter.intAlways(1, suggestionId);
    eventWriter.message(7, suggestionWriter.toByteArray());
    return packageWith(
      EvenAiCmd.EVENT,
      magic,
      10,
      eventWriter.toByteArray(),
      sessionId,
    );
  }

  static parseSkillInfo(reader: ProtoReader): EvenAiSkillInfo {
    return parseSkillInfo(reader);
  }

  static parse(payload: Uint8Array): EvenAiPacket {
    const reader = new ProtoReader(payload);
    const cmd = reader.int(1) ?? 0;
    const magic = reader.int(2) ?? 0;
    // Firmware session IDs span the full uint32 range.
    const sessionId = (reader.int(14) ?? 0) >>> 0;

    const ctrlMessage = reader.message(3);
    const ctrl = ctrlMessage === null ? null : parseCtrlInfo(ctrlMessage);

    const vadMessage = reader.message(4);
    const vad: EvenAiVadInfo | null =
      vadMessage === null
        ? null
        : {
            vadStatus: vadMessage.int(1) ?? 0,
            errorCode: vadMessage.int(2) ?? 0,
          };

    const askMessage = reader.message(5);
    const ask = askMessage === null ? null : parseAskInfo(askMessage);

    const analyseMessage = reader.message(6);
    const analyseError = analyseMessage === null ? null : analyseMessage.int(1) ?? 0;

    const replyMessage = reader.message(7);
    const reply = replyMessage === null ? null : parseReplyInfo(replyMessage);

    const eventMessage = reader.message(10);
    const event = eventMessage === null ? null : parseEventInfo(eventMessage);

    const heartbeatMessage = reader.message(11);
    const heartbeat: EvenAiHeartbeat | null =
      heartbeatMessage === null
        ? null
        : {
            hbCnt: heartbeatMessage.int(1) ?? 0,
            errorCode: heartbeatMessage.int(2) ?? 0,
          };

    const commMessage = reader.message(12);
    const commError = commMessage === null ? null : commMessage.int(1) ?? 0;

    const configMessage = reader.message(13);
    const disableVoiceWakeupDuringFeatures = configMessage?.int(7) ?? null;
    const config: EvenAiConfig | null =
      configMessage === null
        ? null
        : {
            voiceSwitch: configMessage.int(1) ?? 0,
            streamSpeed: configMessage.int(2) ?? 0,
            errorCode: configMessage.int(3) ?? 0,
            duplexMode: configMessage.int(4) ?? 0,
            streamEnable: configMessage.int(5) ?? 0,
            autoExitTimeoutS: configMessage.int(6) ?? 0,
            ...(disableVoiceWakeupDuringFeatures === null
              ? {}
              : { disableVoiceWakeupDuringFeatures: disableVoiceWakeupDuringFeatures >>> 0 }),
          };

    const promptMessage = reader.message(9);
    const prompt: EvenAiPromptInfo | null =
      promptMessage === null
        ? null
        : {
            promptType: promptMessage.int(1) ?? 0,
            errorCode: promptMessage.int(2) ?? 0,
            turnId: promptMessage.varint(3) ?? 0n,
            id: promptMessage.varint(4) ?? 0n,
            text: optionalString(promptMessage, 5) ?? '',
          };

    const homeMessage = reader.message(15);
    const home: EvenAiHomeInfo | null =
      homeMessage === null
        ? null
        : {
            greeting: optionalString(homeMessage, 1) ?? '',
            suggestions: homeMessage.messages(2).map((suggestion): [number, string] => [
              suggestion.int(1) ?? 0,
              optionalString(suggestion, 2) ?? '',
            ]),
          };

    const agentMenuMessage = reader.message(17);
    const agentMenu: EvenAiAgentMenuInfo | null =
      agentMenuMessage === null
        ? null
        : {
            revision: agentMenuMessage.int(1) ?? 0,
            currentAgentId: agentMenuMessage.int(2) ?? 0,
            items: agentMenuMessage.messages(3).map((item) => ({
              agentId: item.int(1) ?? 0,
              name: stringOrEmpty(item, 2),
            })),
          };

    const agentSwitchRequestMessage = reader.message(19);
    const agentSwitchReq: EvenAiAgentSwitchRequest | null =
      agentSwitchRequestMessage === null
        ? null
        : {
            requestId: agentSwitchRequestMessage.int(1) ?? 0,
            revision: agentSwitchRequestMessage.int(2) ?? 0,
            agentId: agentSwitchRequestMessage.int(3) ?? 0,
          };

    const agentSwitchResponseMessage = reader.message(20);
    const agentSwitchRsp: EvenAiAgentSwitchResponse | null =
      agentSwitchResponseMessage === null
        ? null
        : {
            requestId: agentSwitchResponseMessage.int(1) ?? 0,
            result: agentSwitchResponseMessage.int(2) ?? 0,
            revision: agentSwitchResponseMessage.int(3) ?? 0,
            currentAgentId: agentSwitchResponseMessage.int(4) ?? 0,
          };

    const agentSwitchInfoMessage = reader.message(21);
    const agentSwitchInfo: EvenAiAgentSwitchInfo | null =
      agentSwitchInfoMessage === null
        ? null
        : {
            id: agentSwitchInfoMessage.varint(1) ?? 0n,
            primaryText: optionalString(agentSwitchInfoMessage, 2) ?? '',
            secondaryText: optionalString(agentSwitchInfoMessage, 3) ?? '',
            anchorId: agentSwitchInfoMessage.varint(4) ?? 0n,
          };

    const skillMessage = reader.message(8);
    const skill = skillMessage === null ? null : parseSkillInfo(skillMessage);
    const historyMessage = reader.message(16);
    const history = historyMessage === null ? null : parseHistory(historyMessage);

    return {
      commandId: cmd,
      magic,
      sessionId,
      ctrl,
      vad,
      ask,
      analyseError,
      reply,
      event,
      heartbeat,
      prompt,
      home,
      commError,
      config,
      agentMenu,
      agentMenuReq: reader.has(18),
      agentSwitchReq,
      agentSwitchRsp,
      agentSwitchInfo,
      skill,
      history,
      raw: payload,
    };
  }
}
