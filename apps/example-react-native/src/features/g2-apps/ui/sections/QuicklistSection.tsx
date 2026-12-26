import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';
import { View } from 'react-native';

import { PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[2];

export function QuicklistSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const q = state.quicklist;
  const [newItem, setNewItem] = useState('');
  const items = state.local.quicklist;
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <Text>Quick list</Text>
      <InfoRow label="Status" value={q.status} />
      {q.lastEvent !== null ? <InfoRow label="Recent event" value={q.lastEvent} /> : null}
      {q.resultText !== null ? <InfoRow label="Result" value={q.resultText} /> : null}
      {q.asrText !== null ? <InfoRow label="ASR" value={q.asrText} /> : null}
      {q.error !== null ? <InfoRow label="Error" value={q.error} /> : null}
      <OpLine testID="apps-quicklist-op" op={q.op} fallback="Idle" />
      {items.map((item, index) => (
        <View key={String(item.id)}>
          <Text>{`${item.done ? '☑' : '☐'} ${item.text}`}</Text>
          <SectionAction
            actionId="action.glassapps.g2-quicklist-toggle"
            suffix={index === 0 ? undefined : `row-${index}`}
            text={item.done ? "Mark incomplete" : "Mark complete"}
            disabled={!g2Ready}
            onPress={() => {
              presenter.actions.g2QuicklistToggle(Number(item.id));
            }}
          />
        </View>
      ))}
      <Text>New quicklist item</Text>
      <TextInput
        testID="apps-quicklist-input"
        accessibilityLabel="New quicklist item"
        value={newItem}
        onChangeText={setNewItem}
      />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-quicklist-sync"
          text="Sync all items"
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2QuicklistSync();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-quicklist-add"
          text="Add item"
          disabled={!g2Ready || !newItem.trim()}
          onPress={() => {
            if (newItem.trim().length > 0) {
              presenter.actions.g2QuicklistAdd(newItem);
              setNewItem('');
            }
          }}
        />
      </ActionGroup>
    </PanelCard>
  );
}
