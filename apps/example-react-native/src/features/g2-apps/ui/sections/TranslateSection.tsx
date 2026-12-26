import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[0];

const languagePairs: Record<string, string> = {
  'en-ja': 'English to Japanese',
  'en-zh': 'English to Chinese',
  'en-en': 'English to English',
};

export function TranslateSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const t = state.translate;
  const [source, setSource] = useState('How is the weather today');
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <InfoRow label="Glass connection" value={g2Ready ? 'Ready' : 'Not connected'} />
      <InfoRow label="Session" value={t.status} />
      <InfoRow label="Language pair" value={languagePairs[t.languagePair] ?? t.languagePair} />
      <InfoRow label="Source" value={t.lastSrc ?? '-'} />
      <InfoRow label="Translation" value={t.lastDst ?? '-'} />
      {t.lastError !== null ? <InfoRow label="Error" value={t.lastError} /> : null}
      <OpLine testID="apps-translate-op" op={t.op} fallback="Idle" />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-translate-set-language-pair"
          text="English to Japanese"
          onPress={() => presenter.actions.g2TranslateSetLanguagePair('en-ja')}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-translate-set-language-pair"
          suffix="en-zh"
          text="English to Chinese"
          onPress={() => presenter.actions.g2TranslateSetLanguagePair('en-zh')}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-translate-set-language-pair"
          suffix="en-en"
          text="English to English"
          onPress={() => presenter.actions.g2TranslateSetLanguagePair('en-en')}
        />
      </ActionGroup>
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-translate-control"
          text="Start translation"
          tone="primary"
          disabled={!g2Ready}
          onPress={() => presenter.actions.g2TranslateControl(1)}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-translate-control"
          suffix="close"
          text="Stop translation"
          disabled={!g2Ready}
          onPress={() => presenter.actions.g2TranslateControl(2)}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-translate-control"
          suffix="pause"
          text="Pause"
          disabled={!g2Ready}
          onPress={() => presenter.actions.g2TranslateControl(3)}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-translate-control"
          suffix="resume"
          text="Resume"
          disabled={!g2Ready}
          onPress={() => presenter.actions.g2TranslateControl(4)}
        />
        <SectionAction
          actionId="action.glassapps.g2-translate-mode-switch"
          text="Firmware mode code 0"
          disabled={!g2Ready}
          onPress={() => presenter.actions.g2TranslateModeSwitch(0)}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-translate-mode-switch"
          suffix="mode-1"
          text="Firmware mode code 1"
          disabled={!g2Ready}
          onPress={() => presenter.actions.g2TranslateModeSwitch(1)}
        />
      </ActionGroup>
      <Text>Source text (offline mock translation)</Text>
      <TextInput
        testID="apps-translate-source-input"
        accessibilityLabel="Translation source text"
        value={source}
        onChangeText={setSource}
      />
      <SectionAction
        actionId="action.glassapps.g2-translate-send-result"
        text="Send translation to glasses"
        tone="primary"
        disabled={!g2Ready}
        onPress={() => {
          presenter.actions.g2TranslateSendResult(source);
        }}
      />
    </PanelCard>
  );
}
