import { useMemo } from 'react';
import { View } from 'react-native';

import type { AppFeatureOwners } from './features/app-features';
import { appsDelegatedState, createAppsDelegatedActions } from './features/apps-delegates';
import {
  featureState,
  type CompanionSession,
  type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';
import { createAiScreenPresenter, initialEvenAiState, type EvenAiState } from './features/even-ai';
import { pickGalleryImage } from './features/g2-apps/gallery-picker';
import { createG2AppsPresenter } from './features/g2-apps/presenter';
import { AIScreen } from './screens/AIScreen';
import { AppsScreen } from './screens/AppsScreen';
import { ConsoleScreen } from './screens/ConsoleScreen';
import { DevicesScreen } from './screens/DevicesScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { StatusScreen } from './screens/StatusScreen';
import { ToolsScreen } from './screens/ToolsScreen';
import { AccessibleScrollView, NativeText, PanelCard, ScreenHeader } from './screens/ui';
import type { TabSpec } from './tabs';

export interface ScreenContentProps {
  readonly tab: TabSpec;
  readonly session: CompanionSession<AppFeatureOwners>;
  readonly snapshot: CompanionSnapshot;
}

function AiTab({ tab, session, snapshot }: ScreenContentProps) {
  const state = featureState<EvenAiState>(snapshot, 'ai') ?? initialEvenAiState(false);
  const presenter = createAiScreenPresenter({
    snapshot,
    state,
    actions: session.featureOwners.ai,
    decoderSupported: state.decoderAvailable,
  });
  return <AIScreen tab={tab} presenter={presenter} />;
}

function AppsTab({ tab, session, snapshot }: ScreenContentProps) {
  const external = useMemo(
    () => createAppsDelegatedActions(session.featureOwners),
    [session],
  );
  const presenter = createG2AppsPresenter(session.featureOwners.apps, {
    external,
    externalState: appsDelegatedState(snapshot),
    pickEvenHubImage: pickGalleryImage,
  });
  return <AppsScreen tab={tab} snapshot={snapshot} presenter={presenter} />;
}

type InfoRowProps = {
  readonly label: string;
  readonly value: string;
};

function InfoRow({ label, value }: InfoRowProps) {
  return (
    <View>
      <NativeText>{label}</NativeText>
      <NativeText>{value}</NativeText>
    </View>
  );
}

function InfoScreen({ tab }: { readonly tab: TabSpec }) {
  return (
    <AccessibleScrollView tab={tab}>
      <ScreenHeader tab={tab} />
      <PanelCard tone="mint">
        <NativeText accessibilityRole="header">Odd Realities Example</NativeText>
        <NativeText>
          Expo React Native client for the Even G2/R1 companion app: scan, per-device connect, G2 right/left
          links, G2 auth/time sync/settings, R1 pairing/time sync, and an emulator transport you pick at
          runtime from Home or Gear. Talk, Library, and Gear share a device session.
        </NativeText>
        <View>
          <InfoRow label="Application ID" value="com.oddrealities.example" />
          <InfoRow label="Navigation" value="Home, Talk, Library and Gear" />
          <InfoRow label="Persistence" value="Feature data in the Document directory" />
        </View>
      </PanelCard>
      <PanelCard tone="amber" testID="info-firmware-card">
        <NativeText accessibilityRole="header">Firmware</NativeText>
        <NativeText
          testID="info-firmware-note"
          accessibilityLabel="Firmware is not bundled in this app. It is fetched on demand from the official pinned URLs, and nothing is downloaded at launch."

        >
          Firmware is not bundled in this app. It is fetched on demand from the official pinned URLs, and
          nothing is downloaded at launch.
        </NativeText>
      </PanelCard>
      <PanelCard testID="info-native-card">
        <NativeText accessibilityRole="header">Native BLE module</NativeText>
        <NativeText>
          react-native-ble-plx and the EvenBond module are linked in native builds. Hardware BLE is the
          default transport when no emulator config is embedded. Link state is not persisted; an Android OS bond
          survives through the operating system. Physical G2/R1 radio behavior is unverified on this host.
        </NativeText>
      </PanelCard>
      <PanelCard testID="info-emulator-card">
        <NativeText accessibilityRole="header">Emulator transport</NativeText>
        <NativeText testID="info-emulator-note">
          Tap the connection bar to switch between real hardware and an emulator bridge found over mDNS
          (_even-emu._tcp) or typed as host:port with its pairing code; the pick is saved in the Document directory.
          Native evidence builds embed EVEN_EMULATOR_WS_URL and EVEN_EMULATOR_TOKEN through Expo Constants extra;
          such a build is locked to that emulator, and partial or invalid values show a visible error instead of
          falling back to hardware. The app accepts only a bridge that runs the original firmware on Renode.
        </NativeText>
      </PanelCard>
    </AccessibleScrollView>
  );
}

export function ScreenContent(props: ScreenContentProps) {
  const { tab, session, snapshot } = props;
  const tools = session.featureOwners.tools;
  switch (tab.id) {
    case 'devices':
      return (
        <DevicesScreen
          tab={tab}
          session={session}
          snapshot={snapshot}
          offlinePairing={tools.presentTools(snapshot).offlinePairing}
          pairingActions={tools.actions}
        />
      );
    case 'status':
      return <StatusScreen tab={tab} session={session} snapshot={snapshot} />;
    case 'ai':
      return <AiTab {...props} />;
    case 'apps':
      return <AppsTab {...props} />;
    case 'tools':
      return <ToolsScreen tab={tab} presenter={tools.presentTools(snapshot)} actions={tools.actions} />;
    case 'settings':
      return <SettingsScreen tab={tab} presenter={tools.presentSettings(snapshot)} actions={tools.actions} />;
    case 'console':
      return <ConsoleScreen tab={tab} presenter={tools.presentConsole(snapshot)} actions={tools.actions} />;
    case 'info':
      return <InfoScreen tab={tab} />;
  }
}
