import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[3];
const DEFAULT_SCRIPT =
  'Hello. This is Odd Realities teleprompt.\nThis is the second line.\nThis is the third line.\nThis is the fourth line.\nThis is the fifth line.\nThis is the sixth line.';

export function TelepromptSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const tp = state.teleprompt;
  const [title, setTitle] = useState('Presentation script');
  const [text, setText] = useState(DEFAULT_SCRIPT);
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <InfoRow label="Status" value={tp.status} />
      <InfoRow label="Title" value={tp.title || '-'} />
      <InfoRow
        label="Page"
        value={tp.totalPages > 0 ? `${tp.page + 1}/${tp.totalPages}` : '-'}
      />
      {tp.error !== null ? <InfoRow label="Error" value={tp.error} /> : null}
      <OpLine testID="apps-teleprompt-op" op={tp.op} fallback="Idle" />
      <Text>Script title</Text>
      <TextInput
        testID="apps-teleprompt-title-input"
        accessibilityLabel="Script title"
        value={title}
        onChangeText={setTitle}
      />
      <Text>Script body (4-line pages)</Text>
      <TextInput
        testID="apps-teleprompt-body-input"
        accessibilityLabel="Script body"
        multiline
        value={text}
        onChangeText={setText}
      />
      <SectionAction
        actionId="action.glassapps.g2-teleprompt-present"
        text="Send file list + start selection"
        tone="primary"
        disabled={!g2Ready}
        onPress={() => {
          presenter.actions.g2TelepromptPresent(title, text);
        }}
      />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-teleprompt-request-file-list"
          text="Respond to file list request"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TelepromptRequestFileList();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-teleprompt-control"
          text="Start"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TelepromptControl(1);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-teleprompt-control"
          suffix="pause"
          text="Pause"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TelepromptControl(2);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-teleprompt-control"
          suffix="resume"
          text="Resume"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TelepromptControl(3);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-teleprompt-control"
          suffix="close"
          text="Stop"
          tone="danger"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2TelepromptControl(4);
          }}
        />
      </ActionGroup>
      <InfoRow label="File count" value={`${tp.files.length} items`} />
    </PanelCard>
  );
}
