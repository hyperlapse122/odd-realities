import type { CompanionSnapshot } from '@hyperlapse122/odd-realities-react-native/session';
import type { TransportBackend } from '@hyperlapse122/odd-realities-react-native/transport';
import {
  EVEN_AI_BUSY_KEYS,
  type EvenAiSkillView,
  type EvenAiState,
  type EvenAiBusyKey,
  type EvenAiHistoryRecordView,
} from './model';

export interface AiScreenActions {
  simulateHeyEven(): Promise<void>;
  exit(): Promise<void>;
  setVoiceWake(enable: boolean): Promise<void>;
  sendEvent(event: number): Promise<void>;
  sendAgentMenu(): Promise<void>;
  selectAgent(agentId: number, agentName: string): Promise<void>;
  home(): Promise<void>;
  sendDemoSkill(skillId: number): Promise<void>;
  confirmSkill(instanceId: number, selectedActionIds: readonly number[]): Promise<void>;
  cancelSkill(instanceId: number): Promise<void>;
  skillTimeout(instanceId: number): Promise<void>;
  suggestionConfirm(suggestionId: number): Promise<void>;
  requestHistory(direction: number, anchorId?: bigint): Promise<void>;
  serveLocalHistory(): Promise<void>;
  askMock(question: string): Promise<void>;
  audioStart(): Promise<void>;
  audioStop(): Promise<void>;
  resetMicPcm(): Promise<void>;
  phoneMicStart(): Promise<void>;
  phoneMicStop(): Promise<void>;
  askG2Recording(): Promise<void>;
  askPhoneRecording(): Promise<void>;
}

export interface AiScreenLeftLink {
  readonly connected: boolean;
  readonly ready: boolean;
  readonly mtu: number | null;
  readonly stage: string;
  readonly address: string | null;
}

export const PHONE_MICROPHONE_UNAVAILABLE_REASON =
  'The EvenAudio native module is not in this build. Even AI questions use the text field (mock ASR); no recorded sample is substituted.';

export type AiPhoneMicrophoneCapability =
  | { readonly available: true }
  | { readonly available: false; readonly reason: string };

export interface AiScreenCapabilities {
  readonly backend: TransportBackend | null;
  readonly executesFirmware: boolean | null;
  readonly glassesMicTransport: boolean;
  readonly lc3Decoder: boolean;
  readonly phoneMicrophone: AiPhoneMicrophoneCapability;
}

export interface AiScreenPresenter {
  readonly state: EvenAiState;
  readonly g2Ready: boolean;
  readonly g2Connected: boolean;
  readonly left: AiScreenLeftLink;
  readonly capabilities: AiScreenCapabilities;
  readonly disposed: boolean;
  readonly notReadyReason: string | null;
  readonly audioDisabledReason: string | null;
  readonly busyKeys: readonly EvenAiBusyKey[];
  readonly actions: AiScreenActions;
}

export interface AiScreenPresenterInput {
  readonly snapshot: CompanionSnapshot;
  readonly state: EvenAiState;
  readonly actions: AiScreenActions;
  readonly decoderSupported: boolean;
}

function busyKeysOf(state: EvenAiState): EvenAiBusyKey[] {
  return EVEN_AI_BUSY_KEYS.filter((key) => state.busy[key]);
}

export function createAiScreenPresenter(input: AiScreenPresenterInput): AiScreenPresenter {
  const { snapshot, state, actions, decoderSupported } = input;
  const disposed = snapshot.disposed;
  const g2Ready =
    !disposed
    && snapshot.g2.right.ready
    && snapshot.g2.right.connected
    && snapshot.g2.auth.status === 'ok';
  const glassesMicTransport = snapshot.capabilities?.g2LeftMic === true;
  const phoneMicrophone: AiPhoneMicrophoneCapability = state.phoneMic.supported
    ? { available: true }
    : { available: false, reason: PHONE_MICROPHONE_UNAVAILABLE_REASON };
  let notReadyReason: string | null = null;
  if (disposed) notReadyReason = 'Session is disposed.';
  else if (snapshot.configError !== null) notReadyReason = snapshot.configError;
  else if (!g2Ready) notReadyReason = 'Connect and authenticate the G2 right lens to use Even AI controls.';

  let audioDisabledReason: string | null = null;
  if (disposed) audioDisabledReason = 'Session is disposed.';
  else if (!g2Ready) audioDisabledReason = 'G2 right lens is not ready.';
  else if (!glassesMicTransport) {
    audioDisabledReason = 'Left-lens microphone transport is unsupported on this backend (g2LeftMic=false).';
  } else if (!decoderSupported) {
    audioDisabledReason = 'EvenLc3 native decoder is unavailable on this build.';
  }

  return {
    state,
    g2Ready,
    g2Connected: snapshot.g2.right.connected,
    left: {
      connected: snapshot.g2.left.connected,
      ready: snapshot.g2.left.ready,
      mtu: snapshot.g2.left.mtu,
      stage: snapshot.g2.left.phase,
      address: snapshot.g2.left.device?.address ?? null,
    },
    capabilities: {
      backend: snapshot.backend,
      executesFirmware: snapshot.executesFirmware,
      glassesMicTransport,
      lc3Decoder: decoderSupported,
      phoneMicrophone,
    },
    disposed,
    notReadyReason,
    audioDisabledReason,
    busyKeys: busyKeysOf(state),
    actions,
  };
}

export function skillIsMultiSelect(skill: EvenAiSkillView): boolean {
  return skill.selectionMode !== 0 || skill.maxSelectionCount > 1;
}

export function defaultSkillSelection(skill: EvenAiSkillView): number[] {
  if (skill.selectedActionIds.length > 0) return [...skill.selectedActionIds];
  if (skill.focusedActionId !== 0) return [skill.focusedActionId];
  return [];
}

export function toggleSkillActionSelection(
  skill: EvenAiSkillView,
  current: readonly number[],
  actionId: number,
): number[] {
  if (!skillIsMultiSelect(skill)) return [actionId];
  const next = [...current];
  const existing = next.indexOf(actionId);
  if (existing >= 0) next.splice(existing, 1);
  else next.push(actionId);
  const max = skill.maxSelectionCount;
  if (max > 0 && next.length > max) next.splice(0, next.length - max);
  return next;
}

export function isSkillActionSelected(
  skill: EvenAiSkillView,
  current: readonly number[],
  actionId: number,
): boolean {
  if (skillIsMultiSelect(skill)) return current.includes(actionId);
  const selected = current[0] ?? skill.focusedActionId;
  return selected === actionId;
}

export function resolveSkillConfirmIds(
  skill: EvenAiSkillView,
  current: readonly number[],
): number[] {
  if (current.length > 0) return [...current];
  if (skill.focusedActionId !== 0) return [skill.focusedActionId];
  return [];
}

export function selectedHistoryRecord(
  records: readonly EvenAiHistoryRecordView[],
  selectedKey: string | null,
): EvenAiHistoryRecordView | null {
  if (selectedKey === null) return null;
  return records.find((record) => record.stableId.toString() === selectedKey) ?? null;
}
