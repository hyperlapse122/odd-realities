import { NativeText as Text } from '../../../../screens/ui';

import { ActionButton, PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[4];

export function TranscribeSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const tr = state.transcribe;
  const canControl = g2Ready && tr.active && tr.op.status !== 'pending';
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <InfoRow label="Status" value={tr.status} />
      <InfoRow label="Last event" value={tr.lastEvent ?? '-'} />
      {tr.error !== null && tr.error !== tr.op.error ? <InfoRow label="Error" value={tr.error} /> : null}
      <OpLine testID="apps-transcribe-op" op={tr.op} fallback="Idle" />
      {presenter.usesAppleInference && tr.op.status === 'failed' ? (
        <ActionButton testID="transcribe-demo-recovery" text="Send sample transcript"
          disabled={!g2Ready} onPress={() => { void presenter.actions.g2TranscribeStart(true); }} />
      ) : null}
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-transcribe-start"
          text={presenter.usesAppleInference ? 'Transcribe speech' : 'Start transcription demo'}
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TranscribeStart();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-transcribe-stop"
          text="Stop"
          tone="danger"
          disabled={!g2Ready || !tr.active}
          onPress={() => {
            presenter.actions.g2TranscribeStop();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-transcribe-control"
          text="Pause"
          disabled={!canControl || tr.paused}
          onPress={() => {
            presenter.actions.g2TranscribeControl(2);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-transcribe-control"
          suffix="resume"
          text="Resume"
          disabled={!canControl || !tr.paused}
          onPress={() => {
            presenter.actions.g2TranscribeControl(3);
          }}
        />
      </ActionGroup>
      <Text testID="apps-transcribe-text">
        {tr.text.length === 0 ? 'No transcription results yet.' : tr.text}
      </Text>
    </PanelCard>
  );
}
