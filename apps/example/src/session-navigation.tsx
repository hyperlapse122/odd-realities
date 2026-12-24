import { useSyncExternalStore } from 'react';
import { View } from 'react-native';

import { targetLabel, type ConnectionSelection } from './connection/target';
import { connectionServices } from './runtime';
import { ScreenContent } from './screen-content';
import { ConnectionScreen } from './screens/ConnectionScreen';
import { useSessionContext, type AppSession } from './session-provider';
import { canSendG2Commands, canSyncRingTime } from '@hyperlapse122/odd-realities-react-native/session';
import { TABS, type TabId } from './tabs';
import { NativeText, TaskRow } from './screens/ui';

function ConnectionBar({
  selection,
  saveError,
  onPress,
}: {
  readonly selection: ConnectionSelection;
  readonly saveError: string | null;
  readonly onPress: () => void;
}) {
  const label = targetLabel(selection.target);
  return (
    <>
      <TaskRow
        testID="connection-bar"
        symbol="antenna.radiowaves.left.and.right"
        label={`Connection: ${label}. ${selection.locked ? 'View build configuration' : 'Change connection'}`}
        text="Connection"
        detail={selection.locked && selection.target.kind === 'emulator' ? 'Emulator · Set by build' : label}
        onPress={onPress}
      />
      {saveError !== null ? (
        <NativeText testID="connection-save-error">{saveError}</NativeText>
      ) : null}
    </>
  );
}

export function SessionConnectionBar({ onPress }: { readonly onPress: () => void }) {
  const { selection, saveError } = useSessionContext();
  if (selection === null) return null;
  return <ConnectionBar selection={selection} saveError={saveError} onPress={onPress} />;
}

export function SessionGearShortcut({ onPress }: { readonly onPress: () => void }) {
  const { session } = useSessionContext();
  if (session === null) {
    return <TaskRow testID="home-devices" symbol="eyeglasses" text="Connect glasses or ring" onPress={onPress} />;
  }
  return <GearShortcut session={session} onPress={onPress} />;
}

function GearShortcut({ session, onPress }: { readonly session: AppSession; readonly onPress: () => void }) {
  const status = useSyncExternalStore(session.subscribe, () => {
    const snapshot = session.getSnapshot();
    const glasses = canSendG2Commands(snapshot);
    const ring = canSyncRingTime(snapshot);
    if (glasses && ring) return 'Glasses and ring ready';
    if (glasses) return 'Glasses ready';
    if (ring) return 'Ring ready';
    return 'No device ready';
  });

  return <TaskRow testID="home-devices" symbol="eyeglasses" text="Manage connections" detail={status} onPress={onPress} />;
}

export function ConnectionChooser({ onClose }: { readonly onClose: () => void }) {
  const { selection, select } = useSessionContext();
  if (selection === null) return <StartingSession />;
  return (
    <ConnectionScreen
      selection={selection}
      services={connectionServices}
      onSelect={(target) => {
        select(target);
        onClose();
      }}
      onClose={onClose}
    />
  );
}

function StartingSession() {
  return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
      <NativeText>Starting session…</NativeText>
    </View>
  );
}

function ConnectedScreen({ id, session }: { readonly id: TabId; readonly session: AppSession }) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const tab = TABS.find((item) => item.id === id)!;
  return <ScreenContent tab={tab} session={session} snapshot={snapshot} />;
}

export function SessionScreen({ id }: { readonly id: TabId }) {
  const { session } = useSessionContext();
  return session === null ? <StartingSession /> : <ConnectedScreen id={id} session={session} />;
}
