import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[6];

export function NavigationSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const nav = state.navigation;
  const [destination, setDestination] = useState('Seoul Station');
  const [instruction, setInstruction] = useState('Go straight, then turn right');
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <InfoRow label="Status" value={nav.status} />
      <InfoRow label="Destination" value={nav.destination ?? '-'} />
      <InfoRow label="Instruction" value={nav.instruction ?? '-'} />
      <InfoRow label="Distance remaining" value={nav.distance ?? '-'} />
      <InfoRow label="Transport mode" value={nav.transportMode?.toString() ?? '-'} />
      <InfoRow label="Heading (compass)" value={nav.compass?.toString() ?? '-'} />
      {nav.error !== null ? <InfoRow label="Error" value={nav.error} /> : null}
      <OpLine testID="apps-navigation-op" op={nav.op} fallback="Idle" />
      <Text>Destination</Text>
      <TextInput
        testID="apps-navigation-destination-input"
        accessibilityLabel="Navigation destination"
        value={destination}
        onChangeText={setDestination}
      />
      <Text>First instruction</Text>
      <TextInput
        testID="apps-navigation-instruction-input"
        accessibilityLabel="Navigation first instruction"
        value={instruction}
        onChangeText={setInstruction}
      />
      <SectionAction
        actionId="action.glassapps.g2-navigation-start"
        text="Start navigation"
        tone="primary"
        disabled={!g2Ready}
        onPress={() => {
          presenter.actions.g2NavigationStart(destination, instruction, nav.transportMode ?? 1);
        }}
      />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-navigation-recalc"
          text="Recalculate route"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NavigationRecalc();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-navigation-arrive"
          text="Arrive"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NavigationArrive();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-navigation-switch-transport"
          text="Walk (unverified, 1)"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NavigationSwitchTransport(1);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-navigation-switch-transport"
          suffix="transport-2"
          text="Cycle (unverified, 2)"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NavigationSwitchTransport(2);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-navigation-switch-transport"
          suffix="transport-0"
          text="Advanced: transport code 0"
          disabled={!g2Ready}
          onPress={() => presenter.actions.g2NavigationSwitchTransport(0)}
        />
        <SectionAction
          actionId="action.glassapps.g2-navigation-stop"
          text="Stop navigation"
          tone="danger"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2NavigationStop();
          }}
        />
      </ActionGroup>
    </PanelCard>
  );
}
