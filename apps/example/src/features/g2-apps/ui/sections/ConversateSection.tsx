import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { ActionButton, PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[5];

export function ConversateSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const c = state.conversate;
  const [transcript, setTranscript] = useState('');
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <InfoRow label="Status" value={c.status} />
      <InfoRow label="Mode" value={c.mode?.toString() ?? '-'} />
      {c.error !== null && c.error !== c.op.error ? <InfoRow label="Error" value={c.error} /> : null}
      <OpLine testID="apps-conversate-op" op={c.op} fallback="Idle" />
      {presenter.usesAppleInference ? (
        <TextInput
          accessibilityLabel="Conversation transcript"
          placeholder="Paste a transcript to summarize without speech"
          multiline
          value={transcript}
          onChangeText={setTranscript}
        />
      ) : null}
      {presenter.usesAppleInference && c.op.status === 'failed' ? (
        <ActionButton testID="conversate-demo-recovery" text="Start conversation demo"
          disabled={!g2Ready} onPress={() => { void presenter.actions.g2ConversateStart(undefined, true); }} />
      ) : null}
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-conversate-start"
          text={presenter.usesAppleInference ? "Start conversation and summarize" : "Start conversation + demo transcription"}
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2ConversateStart(transcript);
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-conversate-control"
          text="Pause"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2ConversateControl(3);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-conversate-control"
          suffix="resume"
          text="Resume"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2ConversateControl(4);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-conversate-control"
          suffix="config"
          text="Update settings"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2ConversateControl(5);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-conversate-control"
          suffix="close"
          text="Stop"
          tone="danger"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2ConversateControl(2);
          }}
        />
      </ActionGroup>
      <InfoRow label="Transcript" value={`${c.turns.length} turns`} />
      {c.turns.slice(-6).map((turn, index) => (
        <Text key={`${index}:${turn.text.slice(0, 8)}`}>
          {`${turn.speaker}: ${turn.text}`}
        </Text>
      ))}
      {c.tags.length > 0 ? <InfoRow label="Tags" value={c.tags.slice(-5).join(', ')} /> : null}
      {c.summary !== null ? (
        <Text testID="apps-conversate-summary">
          {c.summary}
        </Text>
      ) : null}
    </PanelCard>
  );
}
