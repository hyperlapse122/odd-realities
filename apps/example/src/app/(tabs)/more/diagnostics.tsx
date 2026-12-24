import { useSyncExternalStore } from 'react';

import { DestinationGroup, DestinationPage } from '../../../screens/DestinationPage';
import { NativeText } from '../../../screens/ui';
import { backendText, capabilitiesText, executesFirmwareText, logEntryText } from '@hyperlapse122/odd-realities-react-native/session';
import { useSessionContext, type AppSession } from '../../../session-provider';

function ConnectionDetails({ session }: { session: AppSession }) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  return (
    <DestinationPage id="diagnostics" title="Diagnostics">
      <DestinationGroup title="Connection">
        <NativeText testID="backend-value">{backendText(snapshot)}</NativeText>
        <NativeText testID="executes-firmware-value">{executesFirmwareText(snapshot)}</NativeText>
        <NativeText testID="capabilities-value">{capabilitiesText(snapshot)}</NativeText>
      </DestinationGroup>
      <DestinationGroup title="Latest activity">
        {snapshot.logs.length === 0 && <NativeText>No log entries yet.</NativeText>}
        {snapshot.logs.slice(0, 12).map(entry => (
          <NativeText key={entry.id} testID={`raw-log-${entry.id}`}>{logEntryText(entry)}</NativeText>
        ))}
      </DestinationGroup>
    </DestinationPage>
  );
}

export default function DiagnosticsRoute() {
  const { session } = useSessionContext();
  return session ? <ConnectionDetails session={session} /> : <NativeText>Starting session…</NativeText>;
}
