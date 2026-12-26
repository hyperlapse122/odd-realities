import {
  EvenAiSkill,
  EvenAiSkillFeature,
  EvenAiHistoryDirection,
  formatMonthDayTime,
  type EvenAiHistoryRecord,
  type EvenAiHistoryTopic,
  type EvenAiSkillInfo,
} from '@hyperlapse122/odd-realities-protocol';

import { idlePhoneMicState, type EvenAiPhoneMicState } from './phone-mic';

export type EvenAiSkillAction = readonly [id: number, text: string];

export interface EvenAiSkillView {
  readonly instanceId: number;
  readonly skillId: number;
  readonly skillName: string;
  readonly text: string;
  readonly primaryText: string;
  readonly secondaryText: string;
  readonly actions: readonly EvenAiSkillAction[];
  readonly focusedActionId: number;
  readonly selectionMode: number;
  readonly selectedActionIds: readonly number[];
  readonly minSelectionCount: number;
  readonly maxSelectionCount: number;
  readonly resultText: string;
  readonly textItems: readonly string[];
  readonly secondaryTexts: readonly string[];
  readonly todoItems: readonly (readonly [text: string, completed: boolean])[];
  readonly calendarItems: readonly string[];
  readonly featureId: number | null;
  readonly featureName: string | null;
  readonly featurePrimary: string;
  readonly featureSecondary: string;
  readonly brightnessPercent: number | null;
  readonly distance: number | null;
  readonly heightLevel: number | null;
  readonly valueResultText: string;
  readonly fTextEnd: number;
  readonly active: boolean;
  readonly updatedAt: string;
  readonly turnId: bigint;
  readonly id: bigint;
}

export interface EvenAiHistoryRecordView {
  readonly stableId: bigint;
  readonly createdAtUtcS: bigint;
  readonly ask: string;
  readonly reply: string;
  readonly timeText: string;
  readonly topicTitle: string;
  readonly topicId: bigint | null;
  readonly anchorId: bigint | null;
  readonly skillName: string | null;
  readonly skillId: number | null;
  readonly skillInstanceId: number | null;
  readonly agentName: string | null;
  readonly directionText: string;
  readonly askId: bigint | null;
  readonly replyId: bigint | null;
  readonly promptText: string;
}

export interface EvenAiAgentView {
  readonly agentId: number;
  readonly name: string;
}

export interface EvenAiMicState {
  readonly streaming: boolean;
  readonly armed: boolean;
  readonly packets: number;
  readonly bytes: number;
  readonly lastSeq: number | null;
  readonly dropped: number;
  readonly resets: number;
  readonly lastHex: string;
  readonly lastAt: string | null;
  readonly lastMarker: number | null;
  readonly lastPacketLength: number | null;
  readonly metadataLength: number | null;
  readonly metadataHex: string;
  readonly pcmBytes: number;
  readonly pcmFrames: number;
  readonly pcmRingBytes: number;
  readonly pcmLastHex: string;
  readonly pcmError: string | null;
  readonly pcmSha256: string | null;
  readonly waveform: readonly number[];
  readonly decoder: 'unavailable' | 'idle' | 'open' | 'error' | 'closed';
}

export const EVEN_AI_BUSY_KEYS = [
  'wake',
  'exit',
  'voiceWake',
  'event',
  'agentMenu',
  'selectAgent',
  'home',
  'skill',
  'skillConfirm',
  'skillCancel',
  'skillTimeout',
  'suggestion',
  'ask',
  'history',
  'serveHistory',
  'audioStart',
  'audioStop',
  'resetMic',
] as const;

export type EvenAiBusyKey = (typeof EVEN_AI_BUSY_KEYS)[number];
export type EvenAiBusyState = Readonly<Record<EvenAiBusyKey, boolean>>;

export interface EvenAiState {
  readonly appleInference?: boolean;
  readonly inferenceMode?: 'local' | 'apple';
  readonly inferenceStatus?: string;
  readonly speechDisabled?: boolean;
  readonly speechSource?: 'apple';
  readonly sessionId: number;
  readonly turnId: bigint;
  readonly heartbeatCount: number;
  readonly voiceEnabled: boolean;
  readonly active: boolean;
  readonly status: string;
  readonly trigger: string | null;
  readonly lastEvent: string | null;
  readonly lastQuestion: string | null;
  readonly lastAnswer: string | null;
  readonly lastReplyTurnId: bigint | null;
  readonly error: string | null;
  readonly agents: readonly string[];
  readonly agentItems: readonly EvenAiAgentView[];
  readonly currentAgent: string | null;
  readonly historyRecords: readonly EvenAiHistoryRecordView[];
  readonly historyStatus: string | null;
  readonly historyPageInfo: string | null;
  readonly lastHistoryRequestId: number | null;
  readonly skills: readonly EvenAiSkillView[];
  readonly selectedSkill: EvenAiSkillView | null;
  readonly skillEvent: string | null;
  readonly lastSuggestionId: number | null;
  readonly busy: EvenAiBusyState;
  readonly mic: EvenAiMicState;
  readonly phoneMic: EvenAiPhoneMicState;
  readonly pageOpen: boolean;
  readonly decoderAvailable: boolean;
}

export function createEmptyBusyState(): EvenAiBusyState {
  return {
    wake: false,
    exit: false,
    voiceWake: false,
    event: false,
    agentMenu: false,
    selectAgent: false,
    home: false,
    skill: false,
    skillConfirm: false,
    skillCancel: false,
    skillTimeout: false,
    suggestion: false,
    ask: false,
    history: false,
    serveHistory: false,
    audioStart: false,
    audioStop: false,
    resetMic: false,
  };
}

export function setBusy(
  state: EvenAiState,
  key: EvenAiBusyKey,
  value: boolean,
): EvenAiState {
  if (state.busy[key] === value) return state;
  return { ...state, busy: { ...state.busy, [key]: value } };
}

export function clearBusy(state: EvenAiState): EvenAiState {
  return { ...state, busy: createEmptyBusyState() };
}

export function emptyMicState(decoderAvailable: boolean): EvenAiMicState {
  return {
    streaming: false,
    armed: false,
    packets: 0,
    bytes: 0,
    lastSeq: null,
    dropped: 0,
    resets: 0,
    lastHex: '',
    lastAt: null,
    lastMarker: null,
    lastPacketLength: null,
    metadataLength: null,
    metadataHex: '',
    pcmBytes: 0,
    pcmFrames: 0,
    pcmRingBytes: 0,
    pcmLastHex: '',
    pcmError: null,
    pcmSha256: null,
    waveform: [],
    decoder: decoderAvailable ? 'idle' : 'unavailable',
  };
}

export function initialEvenAiState(decoderAvailable: boolean, phoneMicSupported = false): EvenAiState {
  return {
    sessionId: 1,
    turnId: 0n,
    heartbeatCount: 0,
    voiceEnabled: false,
    active: false,
    status: 'Idle',
    trigger: null,
    lastEvent: null,
    lastQuestion: null,
    lastAnswer: null,
    lastReplyTurnId: null,
    error: null,
    agents: [],
    agentItems: [],
    currentAgent: null,
    historyRecords: [],
    historyStatus: null,
    historyPageInfo: null,
    lastHistoryRequestId: null,
    skills: [],
    selectedSkill: null,
    skillEvent: null,
    lastSuggestionId: null,
    busy: createEmptyBusyState(),
    mic: emptyMicState(decoderAvailable),
    phoneMic: idlePhoneMicState(phoneMicSupported),
    pageOpen: false,
    decoderAvailable,
  };
}

export function formatClockTime(epochMs: number, offsetMinutes: number): string {
  if (!Number.isFinite(epochMs) || !Number.isFinite(offsetMinutes)) return '-';
  const date = new Date(epochMs + offsetMinutes * 60_000);
  const hh = String(date.getUTCHours()).padStart(2, '0');
  const mm = String(date.getUTCMinutes()).padStart(2, '0');
  const ss = String(date.getUTCSeconds()).padStart(2, '0');
  const ms = String(date.getUTCMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

export function formatHistoryTimestamp(
  createdAtUtcS: bigint,
  offsetMinutes: number,
  fallback: string,
): string {
  if (createdAtUtcS <= 0n) return fallback;
  const ms = Number(createdAtUtcS * 1000n);
  if (!Number.isFinite(ms)) return fallback;
  return formatMonthDayTime(ms, offsetMinutes);
}

export function formatHistoryDirection(direction: number): string {
  switch (direction) {
    case EvenAiHistoryDirection.LATEST:
      return 'LATEST';
    case EvenAiHistoryDirection.OLDER:
      return 'OLDER';
    case EvenAiHistoryDirection.NEWER:
      return 'NEWER';
    default:
      return '';
  }
}

export function triggerSourceLabel(triggerSource: number | null): string {
  switch (triggerSource ?? 0) {
    case 1:
      return 'Hey Even (voice)';
    case 2:
      return 'Long press';
    case 3:
      return 'Menu';
    default:
      return 'Unknown';
  }
}

export function evenAiEventLabel(event: number): string {
  switch (event) {
    case 1:
      return 'SCROLL';
    case 2:
      return 'STREAM_COMPLETE';
    case 4:
      return 'DOUBLE_CLICK';
    case 5:
      return 'LONG_PRESS';
    case 6:
      return 'SKILL_ACTION_CONFIRM';
    case 7:
      return 'SKILL_ACTION_CONFIRM_TIMEOUT';
    case 8:
      return 'SKILL_ACTION_CANCEL';
    case 9:
      return 'SUGGESTION_CONFIRM';
    case 10:
      return 'HOME_REQUEST';
    default:
      return `EVENT_${event}`;
  }
}

export function promptErrorLabel(promptType: number): string {
  switch (promptType) {
    case 1:
      return 'Network error';
    case 4:
      return 'Not understood';
    case 7:
      return 'ASR server error';
    case 8:
      return 'AI server error';
    case 10:
      return 'Agent disconnected';
    default:
      return `Prompt ${promptType}`;
  }
}

export function skillViewFromInfo(
  info: EvenAiSkillInfo,
  updatedAt: string,
): EvenAiSkillView {
  const actionUi = info.actionUi;
  const itemListUi = info.itemListUi;
  const valueUi = info.valueUi;
  const featureUi = info.featureUi;
  return {
    instanceId: info.skillInstanceId,
    skillId: info.skillId,
    skillName: EvenAiSkill.name(info.skillId),
    text: info.text,
    primaryText: actionUi?.primaryText ?? '',
    secondaryText: actionUi?.secondaryText ?? '',
    actions: actionUi?.actions.map((action) => [action.actionId, action.text] as const) ?? [],
    focusedActionId: actionUi?.focusedActionId ?? 0,
    selectionMode: actionUi?.selectionMode ?? 0,
    selectedActionIds: actionUi?.selectedActionIds ? [...actionUi.selectedActionIds] : [],
    minSelectionCount: actionUi?.minSelectionCount ?? 0,
    maxSelectionCount: actionUi?.maxSelectionCount ?? 0,
    resultText: itemListUi?.resultText ?? '',
    textItems: itemListUi?.textList ? [...itemListUi.textList.items] : [],
    secondaryTexts: itemListUi?.textList ? [...itemListUi.textList.secondaryTexts] : [],
    todoItems:
      itemListUi?.todoList.map((todo) => [todo.title, todo.completed] as const) ?? [],
    calendarItems:
      itemListUi?.calendarList.map(
        (item) => `${item.title} / ${item.timeText} / ${item.locationText}`,
      ) ?? [],
    featureId: featureUi?.feature ?? null,
    featureName: featureUi ? EvenAiSkillFeature.name(featureUi.feature) : null,
    featurePrimary: featureUi?.primaryText ?? '',
    featureSecondary: featureUi?.secondaryText ?? '',
    brightnessPercent: valueUi?.brightnessPercent ?? null,
    distance: valueUi?.distance ?? null,
    heightLevel: valueUi?.heightLevel ?? null,
    valueResultText: valueUi?.resultText ?? '',
    fTextEnd: info.fTextEnd,
    active: true,
    updatedAt,
    turnId: info.turnId,
    id: info.id,
  };
}

function pickText(oldValue: string, nextValue: string): string {
  return nextValue.length === 0 ? oldValue : nextValue;
}

function pickArray<T>(oldValue: readonly T[], nextValue: readonly T[]): readonly T[] {
  return nextValue.length === 0 ? oldValue : nextValue;
}

export function mergeSkillView(
  oldValue: EvenAiSkillView | undefined,
  incoming: EvenAiSkillView,
): EvenAiSkillView {
  if (oldValue === undefined) return incoming;
  return {
    ...incoming,
    skillId: incoming.skillId === EvenAiSkill.NONE ? oldValue.skillId : incoming.skillId,
    skillName:
      incoming.skillId === EvenAiSkill.NONE ? oldValue.skillName : incoming.skillName,
    text: pickText(oldValue.text, incoming.text),
    primaryText: pickText(oldValue.primaryText, incoming.primaryText),
    secondaryText: pickText(oldValue.secondaryText, incoming.secondaryText),
    actions: pickArray(oldValue.actions, incoming.actions),
    focusedActionId:
      incoming.focusedActionId === 0 ? oldValue.focusedActionId : incoming.focusedActionId,
    selectionMode:
      incoming.selectionMode === 0 ? oldValue.selectionMode : incoming.selectionMode,
    selectedActionIds: pickArray(oldValue.selectedActionIds, incoming.selectedActionIds),
    minSelectionCount:
      incoming.minSelectionCount === 0
        ? oldValue.minSelectionCount
        : incoming.minSelectionCount,
    maxSelectionCount:
      incoming.maxSelectionCount === 0
        ? oldValue.maxSelectionCount
        : incoming.maxSelectionCount,
    resultText: pickText(oldValue.resultText, incoming.resultText),
    textItems: pickArray(oldValue.textItems, incoming.textItems),
    secondaryTexts: pickArray(oldValue.secondaryTexts, incoming.secondaryTexts),
    todoItems: pickArray(oldValue.todoItems, incoming.todoItems),
    calendarItems: pickArray(oldValue.calendarItems, incoming.calendarItems),
    featureId: incoming.featureId ?? oldValue.featureId,
    featureName: incoming.featureName ?? oldValue.featureName,
    featurePrimary: pickText(oldValue.featurePrimary, incoming.featurePrimary),
    featureSecondary: pickText(oldValue.featureSecondary, incoming.featureSecondary),
    brightnessPercent: incoming.brightnessPercent ?? oldValue.brightnessPercent,
    distance: incoming.distance ?? oldValue.distance,
    heightLevel: incoming.heightLevel ?? oldValue.heightLevel,
    valueResultText: pickText(oldValue.valueResultText, incoming.valueResultText),
    fTextEnd: Math.max(oldValue.fTextEnd, incoming.fTextEnd),
    active: oldValue.active && incoming.active,
    turnId: incoming.turnId !== 0n ? incoming.turnId : oldValue.turnId,
    id: incoming.id !== 0n ? incoming.id : oldValue.id,
  };
}

export function upsertSkill(
  skills: readonly EvenAiSkillView[],
  incoming: EvenAiSkillView,
): { readonly skills: readonly EvenAiSkillView[]; readonly merged: EvenAiSkillView } {
  const oldValue = skills.find((skill) => skill.instanceId === incoming.instanceId);
  const merged = mergeSkillView(oldValue, incoming);
  const without = skills.filter((skill) => skill.instanceId !== incoming.instanceId);
  return { skills: [...without, merged].slice(-20), merged };
}

export function historyRecordViewFromProtocol(
  record: EvenAiHistoryRecord,
  direction: number,
  topic: EvenAiHistoryTopic | null,
  offsetMinutes: number,
): EvenAiHistoryRecordView {
  const replyId = record.reply?.id ?? null;
  const askId = record.ask?.id ?? null;
  const stableId =
    replyId !== null && replyId > 0n
      ? replyId
      : askId !== null && askId > 0n
        ? askId + 1n
        : record.createdAtUtcS;
  const ask = record.ask?.text ?? record.prompt?.text ?? '';
  const reply = record.reply?.text ?? '';
  const skill = record.skill;
  return {
    stableId,
    createdAtUtcS: record.createdAtUtcS,
    ask,
    reply,
    timeText: formatHistoryTimestamp(
      record.createdAtUtcS,
      offsetMinutes,
      topic?.timeText ?? '',
    ),
    topicTitle: topic?.title ?? '',
    topicId: topic?.topicId ?? null,
    anchorId: topic?.anchorId ?? null,
    skillName: skill === null ? null : EvenAiSkill.name(skill.skillId),
    skillId: skill?.skillId ?? null,
    skillInstanceId: skill?.skillInstanceId ?? null,
    agentName: record.agentSwitchInfo?.primaryText ?? null,
    directionText: formatHistoryDirection(direction),
    askId,
    replyId,
    promptText: record.prompt?.text ?? '',
  };
}

export function mergeHistoryRecord(
  records: readonly EvenAiHistoryRecordView[],
  incoming: EvenAiHistoryRecordView,
): readonly EvenAiHistoryRecordView[] {
  const filtered = records.filter(
    (record) =>
      !(record.stableId === incoming.stableId && record.createdAtUtcS === incoming.createdAtUtcS),
  );
  const merged = [...filtered, incoming];
  merged.sort((left, right) => {
    if (left.createdAtUtcS === right.createdAtUtcS) {
      return left.stableId === right.stableId
        ? 0
        : left.stableId < right.stableId
          ? 1
          : -1;
    }
    return left.createdAtUtcS < right.createdAtUtcS ? 1 : -1;
  });
  return merged.slice(0, 500);
}
