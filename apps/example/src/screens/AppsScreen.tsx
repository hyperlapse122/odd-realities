import { NativeText as Text } from './ui';
import { createContext, useContext, useState } from 'react';
import { View } from 'react-native';

import {
  featureState,
  canSendG2Commands,
  type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { G2AppsPresenter } from '../features/g2-apps/presenter';
import {
  createEmptyG2AppsState,
  G2_APPS_SECTIONS,
  type G2AppsSectionId,
  type G2AppsState,
  type LocalAppsData,
} from '../features/g2-apps/types';
import type { TabSpec } from '../tabs';

import { ConversateSection } from '../features/g2-apps/ui/sections/ConversateSection';
import { DashboardSection } from '../features/g2-apps/ui/sections/DashboardSection';
import { FirmwareSection } from '../features/g2-apps/ui/sections/FirmwareSection';
import { HealthDeviceSection } from '../features/g2-apps/ui/sections/HealthDeviceSection';
import { ImageHubSection } from '../features/g2-apps/ui/sections/ImageHubSection';
import { NavigationSection } from '../features/g2-apps/ui/sections/NavigationSection';
import { NoteSection } from '../features/g2-apps/ui/sections/NoteSection';
import { QuicklistSection } from '../features/g2-apps/ui/sections/QuicklistSection';
import { TelepromptSection } from '../features/g2-apps/ui/sections/TelepromptSection';
import { TerminalSection } from '../features/g2-apps/ui/sections/TerminalSection';
import { TranscribeSection } from '../features/g2-apps/ui/sections/TranscribeSection';
import { TranslateSection } from '../features/g2-apps/ui/sections/TranslateSection';
import { AccessibleScrollView, ActionButton, PanelCard, ScreenHeader } from './ui';

export const AppSection = createContext<G2AppsSectionId | null>(null);

export interface AppsScreenProps {
  readonly tab: TabSpec;
  readonly snapshot: CompanionSnapshot;
  readonly presenter: G2AppsPresenter;
}

const EMPTY_LOCAL: LocalAppsData = {
  locale: 'en-US',
  timezoneOffsetMinutes: 0,
  nowMs: 0,
  timeText: '',
  notes: [],
  quicklist: [],
  weather: { city: 'Seoul', tempC: 22, condition: 'Sunny', icon: 1 },
  events: [],
};

function SectionContent({
  section,
  state,
  snapshot,
  presenter,
}: {
  readonly section: G2AppsSectionId;
  readonly state: G2AppsState;
  readonly snapshot: CompanionSnapshot;
  readonly presenter: G2AppsPresenter;
}) {
  const props = {
    state,
    snapshot,
    presenter,
    g2Ready: canSendG2Commands(snapshot),
  };
  switch (section) {
    case 'translate':
      return <TranslateSection {...props} />;
    case 'note':
      return <NoteSection {...props} />;
    case 'quicklist':
      return <QuicklistSection {...props} />;
    case 'teleprompt':
      return <TelepromptSection {...props} />;
    case 'transcribe':
      return <TranscribeSection {...props} />;
    case 'conversate':
      return <ConversateSection {...props} />;
    case 'navigation':
      return <NavigationSection {...props} />;
    case 'terminal':
      return <TerminalSection {...props} />;
    case 'dashboard':
      return <DashboardSection {...props} />;
    case 'image-hub':
      return <ImageHubSection {...props} />;
    case 'health-device':
      return <HealthDeviceSection {...props} />;
    case 'firmware':
      return <FirmwareSection {...props} />;
  }
}

export function AppsScreen({ tab, snapshot, presenter }: AppsScreenProps) {
  const route = useContext(AppSection);
  const [choice, setSection] = useState<G2AppsSectionId>('translate');
  const section = route ?? choice;
  const state = featureState<G2AppsState>(snapshot, 'g2-apps')
    ?? createEmptyG2AppsState(EMPTY_LOCAL);
  const g2Ready = canSendG2Commands(snapshot);
  return (
    <AccessibleScrollView tab={tab}>
      {route === null && (
        <>
          <ScreenHeader tab={tab} />
          <View>
            {G2_APPS_SECTIONS.map((candidate) => {
              const selected = candidate.id === section;
              return (
                <ActionButton
                  key={candidate.id}
                  testID={`apps-section-tab-${candidate.id}`}
                  label={`${candidate.label} section`}
                  text={candidate.label}
                  selected={selected}
                  onPress={() => setSection(candidate.id)}
                />
              );
            })}
          </View>
        </>
      )}
      {!g2Ready ? (
        <PanelCard tone="amber" testID="apps-g2-not-ready">
          <Text>
            Connect your G2 to send changes to the glasses.
          </Text>
        </PanelCard>
      ) : null}
      <SectionContent
        section={section}
        state={state}
        snapshot={snapshot}
        presenter={presenter}
      />
    </AccessibleScrollView>
  );
}
