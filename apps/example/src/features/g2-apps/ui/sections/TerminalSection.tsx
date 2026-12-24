import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[7];

export function TerminalSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const term = state.terminal;
  const [prompt, setPrompt] = useState("Show me today's schedule");
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <Text>G2 Terminal demo</Text>
      <Text>For remote access, run even-terminal --cloud (0.20.2) and scan the QR code in Even App 2.5.1. This demo cannot pair with Even Cloud.</Text>
      <InfoRow label="Status" value={term.status} />
      <InfoRow label="Session" value={term.sessionId?.toString() ?? '-'} />
      <InfoRow label="Agents" value={term.agents.join(', ') || '-'} />
      {term.error !== null ? <InfoRow label="Error" value={term.error} /> : null}
      <OpLine testID="apps-terminal-op" op={term.op} fallback="Idle" />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-terminal-open-demo"
          text="Open terminal"
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TerminalOpenDemo();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-terminal-close"
          text="Close terminal"
          tone="danger"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TerminalClose();
          }}
        />
      </ActionGroup>
      <Text>Question (demo agent)</Text>
      <TextInput
        testID="apps-terminal-prompt-input"
        accessibilityLabel="Terminal question"
        value={prompt}
        onChangeText={setPrompt}
      />
      <SectionAction
        actionId="action.glassapps.g2-terminal-ask"
        text="Send question"
        disabled={!g2Ready}
        onPress={() => {
          presenter.actions.g2TerminalAsk(prompt);
        }}
      />
      <InfoRow label="Conversation log" value={`${term.lines.length} items`} />
      {term.lines.slice(-10).map((line, index) => (
        <Text key={`${index}:${line.text.slice(0, 8)}`}>
          {`[${line.kind}] ${line.text}`}
        </Text>
      ))}
    </PanelCard>
  );
}
