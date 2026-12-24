import { NativeText as Text, NativeField as TextInput } from './ui';
import { useState } from 'react';
import { Platform, View } from 'react-native';
import { EvenAiHistoryDirection, EvenAiSkill } from '@hyperlapse122/odd-realities-protocol';

import {
  defaultSkillSelection,
  isSkillActionSelected,
  resolveSkillConfirmIds,
  selectedHistoryRecord,
  skillIsMultiSelect,
  toggleSkillActionSelection,
  type AiPhoneMicrophoneCapability,
  type AiScreenActions,
  type AiScreenPresenter,
} from '../features/even-ai';
import type { EvenAiHistoryRecordView, EvenAiPhoneMicState, EvenAiSkillView } from '../features/even-ai';
import type { TabSpec } from '../tabs';

import { AccessibleScrollView, ActionButton, ButtonRow, DetailSection, PanelCard, ScreenHeader, StateText } from './ui';

export interface AIScreenProps {
  readonly tab: TabSpec;
  readonly presenter: AiScreenPresenter;
}

type InfoTone = 'default' | 'muted' | 'ok' | 'warn';

function InfoRow({
  label,
  value,
  tone = 'default',
  testID,
}: {
  readonly label: string;
  readonly value: string;
  readonly tone?: InfoTone;
  readonly testID?: string;
}) {
  return (
    <View testID={testID}>
      <Text>{label}</Text>
      <Text
        accessibilityLabel={`${label}: ${value}`}
      >
        {value}
      </Text>
    </View>
  );
}

function CodeBlock({
  title,
  value,
  testID,
}: {
  readonly title: string;
  readonly value: string;
  readonly testID: string;
}) {
  return (
    <View>
      <Text>{title}</Text>
      <Text testID={testID} selectable>
        {value}
      </Text>
    </View>
  );
}

function ChoiceChip({
  testID,
  text,
  label,
  selected,
  disabled,
  onPress,
}: {
  readonly testID: string;
  readonly text: string;
  readonly label: string;
  readonly selected: boolean;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) {
  return (
    <ActionButton testID={testID} label={label} text={text} selected={selected} disabled={disabled} onPress={onPress} />
  );
}

function Waveform({ values }: { readonly values: readonly number[] }) {
  return (
    <Text testID="ai-mic-waveform" accessibilityLabel="Decoded PCM waveform for the latest packet">
      {values.map((value) => '▁▂▃▄▅▆▇█'[Math.round(Math.min(1, Math.max(0, value)) * 7)]).join('')}
    </Text>
  );
}

function SkillDetails({
  skill,
  chosen,
  g2Ready,
  busyConfirm,
  busyCancel,
  busyTimeout,
  onToggleAction,
  onConfirm,
  onCancel,
  onTimeout,
}: {
  readonly skill: EvenAiSkillView;
  readonly chosen: readonly number[];
  readonly g2Ready: boolean;
  readonly busyConfirm: boolean;
  readonly busyCancel: boolean;
  readonly busyTimeout: boolean;
  readonly onToggleAction: (actionId: number) => void;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly onTimeout: () => void;
}) {
  const multi = skillIsMultiSelect(skill);
  return (
    <>
      <View />
      <InfoRow
        label="Skill"
        value={`${skill.skillName} (id=${skill.skillId}) · ${skill.active ? 'Active' : 'Ended'} / end=${skill.fTextEnd}`}
        tone={skill.active ? 'ok' : 'muted'}
      />
      {skill.text.length > 0 ? <InfoRow label="Prompt text" value={skill.text} /> : null}
      {skill.primaryText.length > 0 ? (
        <InfoRow label="actionUi title" value={skill.primaryText} />
      ) : null}
      {skill.secondaryText.length > 0 ? (
        <InfoRow label="actionUi subtitle" value={skill.secondaryText} />
      ) : null}
      {skill.actions.length > 0 ? (
        <>
          <InfoRow
            label="Actions"
            value={skill.actions.map(([id, text]) => `${id}:${text}`).join(' · ')}
          />
          <View>
            {skill.actions.map(([actionId, actionText]) => (
              <ChoiceChip
                key={actionId}
                testID={`ai-skill-action-${skill.instanceId}-${actionId}`}
                label={`Skill action ${actionText}`}
                text={actionText}
                selected={isSkillActionSelected(skill, chosen, actionId)}
                disabled={!g2Ready || !skill.active || busyConfirm}
                onPress={() => onToggleAction(actionId)}
              />
            ))}
          </View>
        </>
      ) : null}
      <InfoRow
        label={`Selected action${multi ? ` (${chosen.length} selected)` : ''}`}
        value={
          chosen.length === 0
            ? '-'
            : chosen
                .map(
                  (id) =>
                    skill.actions.find(([actionId]) => actionId === id)?.[1] ?? `#${id}`,
                )
                .join(', ')
        }
      />
      <ButtonRow>
        <ActionButton
          testID="action-ai-g2-even-ai-confirm-skill"
          label="Confirm selected action"
          text="Confirm selected action"
          tone="primary"
          disabled={!g2Ready || busyConfirm || !skill.active}
          onPress={onConfirm}
        />
        <ActionButton
          testID="action-ai-g2-even-ai-cancel-skill"
          label="Cancel selection (CANCEL)"
          text="Cancel selection (CANCEL)"
          disabled={!g2Ready || busyCancel}
          onPress={onCancel}
        />
        <ActionButton
          testID="action-ai-g2-even-ai-skill-timeout"
          label="Simulate timeout"
          text="Simulate timeout"
          disabled={!g2Ready || busyTimeout}
          onPress={onTimeout}
        />
      </ButtonRow>
      {!skill.active ? (
        <StateText
          testID="ai-skill-ended-reason"
          text="This skill has ended, so confirm is disabled until a new skill arrives."
          tone="muted"
        />
      ) : null}
      {skill.resultText.length > 0 ? (
        <InfoRow label="itemList result" value={skill.resultText} />
      ) : null}
      {skill.textItems.length > 0 ? (
        <InfoRow
          label="List"
          value={skill.textItems.map((item, index) => `${index + 1}. ${item}`).join('\n')}
        />
      ) : null}
      {skill.secondaryTexts.length > 0 ? (
        <InfoRow label="Secondary text" value={skill.secondaryTexts.join(' / ')} />
      ) : null}
      {skill.todoItems.length > 0 ? (
        <InfoRow
          label="To-dos"
          value={skill.todoItems
            .map(([text, completed]) => `${completed ? '☑' : '☐'} ${text}`)
            .join(' / ')}
        />
      ) : null}
      {skill.calendarItems.length > 0 ? (
        <InfoRow label="Calendar" value={skill.calendarItems.join(' / ')} />
      ) : null}
      {skill.featureName !== null ? (
        <InfoRow
          label="featureUi"
          value={`${skill.featureName} — ${skill.featurePrimary} / ${skill.featureSecondary}`}
        />
      ) : null}
      {skill.brightnessPercent !== null ? (
        <InfoRow
          label="valueUi brightness"
          value={`${skill.brightnessPercent}% · distance=${skill.distance ?? '-'} · height=${skill.heightLevel ?? '-'} · ${skill.valueResultText}`}
        />
      ) : null}
      {skill.selectedActionIds.length > 0 ? (
        <InfoRow
          label="Confirmed actions"
          value={skill.selectedActionIds.join(',')}
        />
      ) : null}
      <InfoRow
        label="Skill IDs"
        value={`instance=${skill.instanceId} · turn=${skill.turnId.toString()} · id=${skill.id.toString()}`}
        tone="muted"
      />
    </>
  );
}

function PhoneMicSection({
  capability,
  phoneMic,
  disposed,
  actions,
}: {
  readonly capability: AiPhoneMicrophoneCapability;
  readonly phoneMic: EvenAiPhoneMicState;
  readonly disposed: boolean;
  readonly actions: AiScreenActions;
}) {
  if (!capability.available) {
    return (
      <Text testID="ai-phone-mic-capability">
        Phone microphone: Unavailable — {capability.reason}
      </Text>
    );
  }
  return (
    <View>
      <Text>Phone microphone (16 kHz mono PCM16, separate from glasses LC3)</Text>
      <InfoRow
        label="Phone mic"
        value={`${phoneMic.status} · permission ${phoneMic.permission ?? 'unknown'} · ${phoneMic.chunks} chunks · ${phoneMic.pcmBytes}B · gaps ${phoneMic.sequenceGaps}`}
        tone={phoneMic.status === 'running' ? 'ok' : 'muted'}
      />
      {phoneMic.error !== null ? (
        <StateText
          testID="ai-phone-mic-error"
          text={`${phoneMic.error.code}: ${phoneMic.error.message}`}
          tone="warn"
        />
      ) : null}
      <ButtonRow>
        <ActionButton
          testID="ai-phone-mic-start"
          label="Start phone mic"
          text="Start phone mic"
          disabled={disposed || phoneMic.status !== 'idle'}
          onPress={() => {
            void actions.phoneMicStart();
          }}
        />
        <ActionButton
          testID="ai-phone-mic-stop"
          label="Stop phone mic"
          text="Stop phone mic"
          disabled={phoneMic.status === 'idle'}
          onPress={() => {
            void actions.phoneMicStop();
          }}
        />
      </ButtonRow>
    </View>
  );
}

function HistoryRecordRow({
  record,
  selected,
  onPress,
}: {
  readonly record: EvenAiHistoryRecordView;
  readonly selected: boolean;
  readonly onPress: () => void;
}) {
  const title = record.topicTitle || record.timeText || `Record #${record.stableId.toString()}`;
  return (
    <View>
      <ActionButton testID={`ai-history-record-${record.stableId.toString()}`} label={`History record ${title}`} text={title} selected={selected} onPress={onPress} />
      <Text numberOfLines={2}>
        Q: {record.ask.slice(0, 60)}
        {'\n'}A: {record.reply.slice(0, 80)}
      </Text>
      {record.skillName !== null ? (
        <Text>[skill={record.skillName}]</Text>
      ) : null}
      {record.directionText.length > 0 ? (
        <Text>[{record.directionText}]</Text>
      ) : null}
    </View>
  );
}

function HistoryDetail({ record }: { readonly record: EvenAiHistoryRecordView }) {
  return (
    <View testID="ai-history-selected">
      <Text>Selected history record</Text>
      <InfoRow label="Stable ID" value={record.stableId.toString()} />
      <InfoRow label="Created (unix s)" value={record.createdAtUtcS.toString()} />
      <InfoRow label="Time" value={record.timeText || '-'} />
      <InfoRow label="Topic" value={record.topicTitle || '-'} />
      <InfoRow label="Ask ID" value={record.askId?.toString() ?? '-'} />
      <InfoRow label="Reply ID" value={record.replyId?.toString() ?? '-'} />
      <InfoRow label="Skill instance" value={record.skillInstanceId?.toString() ?? '-'} />
      <InfoRow label="Skill" value={record.skillName ?? '-'} />
      <InfoRow label="Agent" value={record.agentName ?? '-'} />
      <InfoRow label="Direction" value={record.directionText || '-'} />
      <InfoRow label="Topic ID / anchor" value={`${record.topicId?.toString() ?? '-'} / ${record.anchorId?.toString() ?? '-'}`} />
      <InfoRow label="Question" value={record.ask || record.promptText || '-'} />
      <InfoRow label="Reply" value={record.reply || '-'} />
    </View>
  );
}

export function AIScreen({ tab, presenter }: AIScreenProps) {
  const { state, actions, capabilities } = presenter;
  const g2Ready = presenter.g2Ready;
  const busy = state.busy;
  const [question, setQuestion] = useState('How is the weather today?');
  const [chosenActions, setChosenActions] = useState<
    Readonly<Record<number, readonly number[]>>
  >({});
  const [selectedHistoryKey, setSelectedHistoryKey] = useState<string | null>(null);

  const selectedSkill = state.selectedSkill;
  const chosen = selectedSkill === null
    ? []
    : chosenActions[selectedSkill.instanceId] ?? defaultSkillSelection(selectedSkill);
  const selectedRecord = selectedHistoryRecord(state.historyRecords, selectedHistoryKey);
  const latestHistory = state.historyRecords.slice(0, 8);
  const recentSkills = state.skills.slice(-4).reverse();

  return (
    <AccessibleScrollView tab={tab}>
      <ScreenHeader tab={tab} />

      {!g2Ready ? (
        <PanelCard tone="amber" testID="ai-not-ready-card">
          <Text>Even G2 is not ready</Text>
          <Text testID="ai-not-ready-reason">
            {presenter.notReadyReason ?? 'Open Gear → Devices to connect your glasses.'}
          </Text>
        </PanelCard>
      ) : null}

      <PanelCard tone={state.active ? 'mint' : 'neutral'} testID="ai-session-summary">
        <Text accessibilityRole="header">{state.active ? 'Listening session' : 'Start a session'}</Text>
        <StateText
          testID="ai-session-status"
          text={state.status}
          tone={state.active ? 'ok' : 'muted'}
        />
        {presenter.busyKeys.length > 0 ? (
          <StateText
            testID="ai-busy-state"
            text={`Busy: ${presenter.busyKeys.join(', ')}`}
            tone="warn"
          />
        ) : null}
        {state.error !== null ? (
          <StateText testID="ai-error" text={`Error: ${state.error}`} tone="warn" />
        ) : null}
        {capabilities?.backend === 'renode' ? (
          <Text>
            {!state.active
              ? 'Press Hey Even in the emulator to start listening.'
              : capabilities.glassesMicTransport && state.inferenceMode && !state.speechDisabled && state.speechSource !== 'apple'
                ? 'Send mic audio from the emulator. Your question is submitted automatically after a pause.'
                : 'Even AI is active.'}
          </Text>
        ) : null}
        <ButtonRow>
          <ActionButton
            testID="action-ai-g2-even-ai-simulate-hey-even"
            label="Invoke Hey Even (mock)"
            text="Try Hey Even"
            tone="primary"
            disabled={!g2Ready || busy.wake || state.active || capabilities?.backend === 'renode'}
            onPress={() => {
              void actions.simulateHeyEven();
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-exit"
            label="End session (EVEN_AI_EXIT)"
            text="End session"
            tone="danger"
            disabled={!g2Ready || busy.exit || !state.active}
            onPress={() => {
              void actions.exit();
            }}
          />
        </ButtonRow>
      </PanelCard>

      <PanelCard testID="ai-question-card">
        <Text accessibilityRole="header" style={{ fontSize: 20, fontWeight: '600' }}>Ask Even</Text>
        <TextInput
          testID="ai-question-input"
          accessibilityLabel="Question text"
          value={question}
          onChangeText={setQuestion}
          placeholder="e.g. What's on my schedule today?"
          editable={!busy.ask && !presenter.disposed}
        />
        <ActionButton
          testID="action-ai-g2-even-ai-ask-mock"
          label="Send question (ASK → ANALYSE → REPLY)"
          text="Ask"
          tone="primary"
          disabled={!g2Ready || busy.ask || (capabilities?.backend === 'renode' && !state.active)}
          onPress={() => {
            void actions.askMock(question);
          }}
        />
        {state.inferenceMode && !state.speechDisabled && state.phoneMic.supported ? (
          <ActionButton
            testID="ai-ask-phone-recording"
            label="Ask from phone recording"
            text="Ask from phone recording"
            disabled={!g2Ready || busy.ask || state.phoneMic.status !== 'idle' || state.phoneMic.pcmBytes === 0}
            onPress={() => { void actions.askPhoneRecording(); }}
          />
        ) : null}
        {capabilities?.backend === 'renode' && capabilities.glassesMicTransport ? (
          <ActionButton
            testID="ai-ask-g2-recording"
            label="Ask from glasses microphone"
            text="Ask from glasses microphone"
            disabled={!g2Ready || busy.ask || !state.active}
            onPress={() => { void actions.askG2Recording(); }}
          />
        ) : null}
        <InfoRow label="Question" value={state.lastQuestion ?? '-'} />
        <Text>Reply</Text>
        {state.lastAnswer !== null && state.lastAnswer.length > 0 ? (
          <Text
            testID="ai-last-answer"
            accessibilityLabel={`Reply: ${state.lastAnswer}`}
          >
            {state.lastAnswer}
          </Text>
        ) : (
          <Text testID="ai-no-answer">
            No reply yet.
          </Text>
        )}
      </PanelCard>

      <View testID="ai-session-card">
        <DetailSection title="Session settings" testID="ai-session-settings">
          <Text>
            Questions and replies ({state.inferenceMode === 'apple' ? 'Apple' : state.inferenceMode ?? (state.appleInference && !state.inferenceStatus ? 'checking availability' : 'mock')})
          </Text>
          {state.inferenceStatus && state.inferenceStatus !== 'available' ? (
            <Text>{state.inferenceStatus}</Text>
          ) : null}
          {state.appleInference ? (
            <Text>
              {state.speechDisabled ? 'Voice transcription is off.' : state.speechSource === 'apple'
                ? 'Voice transcription runs on this device.'
                : 'Voice audio is sent to the host speech bridge.'}
            </Text>
          ) : null}
          <InfoRow
            label='Voice wake ("Hey Even")'
            value={state.voiceEnabled ? 'On' : 'Off'}
            tone={state.voiceEnabled ? 'ok' : 'warn'}
          />
          <InfoRow label="Trigger path" value={state.trigger ?? '-'} />
          <InfoRow label="Last event" value={state.lastEvent ?? '-'} />
          <InfoRow
            label="Session / turn / heartbeat"
            value={`${state.sessionId} / ${state.turnId.toString()} / ${state.heartbeatCount}`}
            tone="muted"
          />
          <ButtonRow>
            <ActionButton
              testID="action-ai-g2-even-ai-set-voice-wake"
              label={state.voiceEnabled ? 'Disable wake word' : 'Enable wake word'}
              text={state.voiceEnabled ? 'Disable wake word' : 'Enable wake word'}
              disabled={!g2Ready || busy.voiceWake}
              onPress={() => {
                void actions.setVoiceWake(!state.voiceEnabled);
              }}
            />
            <ActionButton
              testID="action-ai-g2-even-ai-send-event"
              label="Send SCROLL event"
              text="Send SCROLL event"
              disabled={!g2Ready || busy.event}
              onPress={() => {
                void actions.sendEvent(1);
              }}
            />
          </ButtonRow>
        </DetailSection>
      </View>

      <DetailSection title="AI agents" testID="ai-agents-card">
        <StateText
          testID="ai-current-agent"
          text={state.currentAgent ?? 'No selection'}
          tone={state.currentAgent === null ? 'muted' : 'ok'}
        />
        {state.agentItems.length > 0 ? (
          <View>
            {state.agentItems.map((agent, index) => (
              <ChoiceChip
                key={agent.agentId}
                testID={
                  index === 0
                    ? 'action-ai-g2-even-ai-select-agent'
                    : `action-ai-g2-even-ai-select-agent-${agent.agentId}`
                }
                label={`Select agent ${agent.name}`}
                text={agent.name}
                selected={state.currentAgent === agent.name}
                disabled={!g2Ready || busy.selectAgent}
                onPress={() => {
                  void actions.selectAgent(agent.agentId, agent.name);
                }}
              />
            ))}
          </View>
        ) : null}
        <ButtonRow>
          <ActionButton
            testID="action-ai-g2-even-ai-send-agent-menu"
            label={
              state.agentItems.length === 0 ? 'Send demo agent menu' : 'Resend agent menu'
            }
            text={state.agentItems.length === 0 ? 'Send demo agent menu' : 'Resend agent menu'}
            disabled={!g2Ready || busy.agentMenu}
            onPress={() => {
              void actions.sendAgentMenu();
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-home"
            label="Send home screen (HOME)"
            text="Send home screen (HOME)"
            disabled={!g2Ready || busy.home}
            onPress={() => {
              void actions.home();
            }}
          />
        </ButtonRow>
      </DetailSection>

      <DetailSection title="Skills" testID="ai-skill-card">
        <StateText
          testID="ai-skill-selected"
          text={
            selectedSkill === null
              ? 'None received'
              : `${selectedSkill.skillName} #${selectedSkill.instanceId}`
          }
          tone={selectedSkill?.active === true ? 'ok' : 'muted'}
        />
        {selectedSkill !== null ? (
          <SkillDetails
            skill={selectedSkill}
            chosen={chosen}
            g2Ready={g2Ready}
            busyConfirm={busy.skillConfirm}
            busyCancel={busy.skillCancel}
            busyTimeout={busy.skillTimeout}
            onToggleAction={(actionId) => {
              setChosenActions((previous) => ({
                ...previous,
                [selectedSkill.instanceId]: toggleSkillActionSelection(
                  selectedSkill,
                  chosen,
                  actionId,
                ),
              }));
            }}
            onConfirm={() => {
              void actions.confirmSkill(
                selectedSkill.instanceId,
                resolveSkillConfirmIds(selectedSkill, chosen),
              );
            }}
            onCancel={() => {
              void actions.cancelSkill(selectedSkill.instanceId);
            }}
            onTimeout={() => {
              void actions.skillTimeout(selectedSkill.instanceId);
            }}
          />
        ) : null}
        <ButtonRow>
          <ActionButton
            testID="action-ai-g2-even-ai-send-demo-skill"
            label="Brightness skill UI"
            text="Brightness skill UI"
            disabled={!g2Ready || busy.skill}
            onPress={() => {
              void actions.sendDemoSkill(EvenAiSkill.BRIGHTNESS);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-send-demo-skill-translate"
            label="Translate skill UI"
            text="Translate skill UI"
            disabled={!g2Ready || busy.skill}
            onPress={() => {
              void actions.sendDemoSkill(EvenAiSkill.TRANSLATE_CTRL);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-send-demo-skill-note"
            label="Notes skill UI"
            text="Notes skill UI"
            disabled={!g2Ready || busy.skill}
            onPress={() => {
              void actions.sendDemoSkill(EvenAiSkill.NOTE);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-send-demo-skill-calendar"
            label="Calendar skill UI"
            text="Calendar skill UI"
            disabled={!g2Ready || busy.skill}
            onPress={() => {
              void actions.sendDemoSkill(EvenAiSkill.CALENDAR);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-send-demo-skill-quicklist"
            label="Quick list skill UI"
            text="Quick list skill UI"
            disabled={!g2Ready || busy.skill}
            onPress={() => {
              void actions.sendDemoSkill(EvenAiSkill.QUICKLIST);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-suggestion-confirm"
            label="Confirm suggestion event (#1)"
            text="Confirm suggestion event (#1)"
            disabled={!g2Ready || busy.suggestion}
            onPress={() => {
              void actions.suggestionConfirm(1);
            }}
          />
        </ButtonRow>
        {state.skillEvent !== null ? (
          <InfoRow label="Last skill event" value={state.skillEvent} tone="ok" />
        ) : null}
        {recentSkills.length > 0 ? (
          <>
            <Text>Recent skill history</Text>
            {recentSkills.map((skill) => (
              <InfoRow
                key={skill.instanceId}
                label={`#${skill.instanceId} ${skill.skillName}`}
                value={`${skill.active ? 'Active' : 'Ended'} · ${skill.updatedAt}${
                  skill.selectedActionIds.length > 0
                    ? ` · actions=${skill.selectedActionIds.join(',')}`
                    : ''
                }`}
              />
            ))}
          </>
        ) : null}
      </DetailSection>

      <DetailSection title="Conversation history" testID="ai-history-card">
        <StateText
          testID="ai-history-status"
          text={state.historyStatus ?? 'Idle'}
          tone={state.historyStatus?.startsWith('Request failed') || state.historyStatus?.includes('error') ? 'warn' : 'muted'}
        />
        <InfoRow label="Request ID" value={state.lastHistoryRequestId?.toString() ?? '-'} />
        <InfoRow label="Page info" value={state.historyPageInfo ?? '-'} />
        <InfoRow label="Record count" value={state.historyRecords.length.toString()} />
        <ButtonRow>
          <ActionButton
            testID="action-ai-g2-even-ai-request-history"
            label="Latest request (LATEST)"
            text="Latest request (LATEST)"
            tone="primary"
            disabled={!g2Ready || busy.history}
            onPress={() => {
              void actions.requestHistory(EvenAiHistoryDirection.LATEST);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-request-history-older"
            label="Older request (OLDER)"
            text="Older request (OLDER)"
            disabled={!g2Ready || busy.history}
            onPress={() => {
              void actions.requestHistory(EvenAiHistoryDirection.OLDER);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-request-history-newer"
            label="Newer request (NEWER)"
            text="Newer request (NEWER)"
            disabled={!g2Ready || busy.history}
            onPress={() => {
              void actions.requestHistory(EvenAiHistoryDirection.NEWER);
            }}
          />
          <ActionButton
            testID="action-ai-g2-even-ai-serve-local-history"
            label="Send local history to glasses"
            text="Send local history to glasses"
            disabled={!g2Ready || busy.serveHistory}
            onPress={() => {
              void actions.serveLocalHistory();
            }}
          />
        </ButtonRow>
        {latestHistory.length > 0 ? (
          <>
            {latestHistory.map((record) => (
              <HistoryRecordRow
                key={`${record.stableId.toString()}:${record.createdAtUtcS.toString()}`}
                record={record}
                selected={selectedHistoryKey === record.stableId.toString()}
                onPress={() => {
                  setSelectedHistoryKey(record.stableId.toString());
                }}
              />
            ))}
            {selectedRecord !== null ? (
              <HistoryDetail record={selectedRecord} />
            ) : (
              <StateText
                testID="ai-history-select-hint"
                text="Select a conversation to see its details."
                tone="muted"
              />
            )}
          </>
        ) : (
          <Text>
            No history. Sending a question adds a conversation to the history.
          </Text>
        )}
      </DetailSection>

      <DetailSection title="Microphones" testID="ai-mic-card">
        <InfoRow
          label="L lens (6450/6402)"
          value={
            presenter.left.connected
              ? `Ready · MTU ${presenter.left.mtu ?? '-'}`
              : presenter.left.address !== null
                ? presenter.left.stage
                : 'Not connected'
          }
          tone={presenter.left.connected ? 'ok' : 'warn'}
        />
        <InfoRow
          label="Mic stream"
          value={state.mic.streaming ? 'Receiving' : state.mic.armed ? 'Waiting for data' : 'Off'}
          tone={state.mic.streaming ? 'ok' : 'muted'}
        />
        <InfoRow label="Packets / total bytes" value={`${state.mic.packets} / ${state.mic.bytes}B`} />
        <InfoRow label="Last seq" value={state.mic.lastSeq?.toString() ?? '-'} />
        <InfoRow label="Dropped / resync (0xCD)" value={`${state.mic.dropped} / ${state.mic.resets}`} />
        <InfoRow label="Last received" value={state.mic.lastAt ?? '-'} />
        <InfoRow
          label="Last packet"
          value={
            state.mic.lastPacketLength === null
              ? '-'
              : `${state.mic.lastPacketLength}B · marker=${
                  state.mic.lastMarker === null ? '-' : `0x${state.mic.lastMarker.toString(16)}`
                } · metadata=${state.mic.metadataLength ?? '-'}B [${state.mic.metadataHex || '-'}]`
          }
        />
        <InfoRow
          label="LC3→PCM decoding"
          value={`PCM ${state.mic.pcmBytes}B · ${state.mic.pcmFrames} frames (16kHz/10ms/S16LE) · ring ${state.mic.pcmRingBytes}B`}
          tone={state.mic.pcmBytes > 0 ? 'ok' : 'muted'}
        />
        <InfoRow label="Decoder state" value={state.mic.decoder} tone="muted" />
        <InfoRow
          label="PCM SHA-256 (last packet)"
          value={state.mic.pcmSha256 ?? '-'}
          tone="muted"
        />
        {state.mic.pcmError !== null ? (
          <StateText
            testID="ai-mic-error"
            text={`Decoder error: ${state.mic.pcmError}`}
            tone="warn"
          />
        ) : null}
        {state.mic.lastHex.length > 0 ? (
          <CodeBlock
            testID="ai-mic-last-hex"
            title="Last LC3 packet (first 24B)"
            value={state.mic.lastHex}
          />
        ) : null}
        {state.mic.pcmLastHex.length > 0 ? (
          <CodeBlock
            testID="ai-mic-pcm-hex"
            title="Last decoded PCM (first 32B, S16LE)"
            value={state.mic.pcmLastHex}
          />
        ) : null}
        <Text>Decoded PCM waveform (latest packet)</Text>
        {state.mic.waveform.length > 0 ? (
          <Waveform values={state.mic.waveform} />
        ) : (
          <StateText
            testID="ai-mic-waveform-empty"
            text="No decoded PCM waveform yet."
            tone="muted"
          />
        )}
        <ButtonRow>
          <ActionButton
            testID="action-ai-g2-audio-start"
            label="Start mic stream"
            text="Start mic stream"
            tone="primary"
            disabled={!g2Ready || busy.audioStart || presenter.audioDisabledReason !== null}
            onPress={() => {
              void actions.audioStart();
            }}
          />
          <ActionButton
            testID="action-ai-g2-audio-stop"
            label="Stop mic stream"
            text="Stop mic stream"
            disabled={!g2Ready || busy.audioStop}
            onPress={() => {
              void actions.audioStop();
            }}
          />
          <ActionButton
            testID="action-ai-g2-reset-mic-pcm"
            label="Reset LC3 decoder/PCM"
            text="Reset LC3 decoder/PCM"
            disabled={busy.resetMic || presenter.disposed}
            onPress={() => {
              void actions.resetMicPcm();
            }}
          />
        </ButtonRow>
        {presenter.audioDisabledReason !== null ? (
          <StateText
            testID="ai-mic-disabled-reason"
            text={`Start disabled: ${presenter.audioDisabledReason}`}
            tone="warn"
          />
        ) : null}
        <Text testID="ai-transport-capability">
          Transport: {capabilities.backend ?? 'unavailable'} · executesFirmware=
          {String(capabilities.executesFirmware)} · g2LeftMic=
          {String(capabilities.glassesMicTransport)} · EvenLc3 decoder=
          {capabilities.lc3Decoder ? 'available' : 'unavailable'}
        </Text>
        <PhoneMicSection
          capability={capabilities.phoneMicrophone}
          phoneMic={state.phoneMic}
          disposed={presenter.disposed}
          actions={actions}
        />
      </DetailSection>
    </AccessibleScrollView>
  );
}
