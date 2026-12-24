import { useSyncExternalStore } from 'react';

import { DestinationGroup, DestinationPage } from '../../../screens/DestinationPage';
import { NativeText } from '../../../screens/ui';
import { backendText, capabilitiesText, executesFirmwareText, logEntryText, sessionDiagnostics } from '@hyperlapse122/odd-realities-react-native/session';
import { useSessionContext, type AppSession } from '../../../session-provider';

function ConnectionDetails({ session }: { session: AppSession }) {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const report = sessionDiagnostics(snapshot);
  return (
    <DestinationPage id="diagnostics" title="Diagnostics">
      <DestinationGroup title="Connection">
        <NativeText testID="backend-value">{backendText(snapshot)}</NativeText>
        <NativeText testID="executes-firmware-value">{executesFirmwareText(snapshot)}</NativeText>
        <NativeText testID="capabilities-value">{capabilitiesText(snapshot)}</NativeText>
      </DestinationGroup>
      {report.links.map(link => (
        <DestinationGroup key={link.role} title={{ g2_r: 'G2 right', g2_l: 'G2 left', r1: 'R1 ring' }[link.role]}>
          <NativeText testID={`diagnostics-${link.role}`}>{link.phase} · MTU {link.mtu ?? 'unknown'}</NativeText>
          <NativeText>Ignored notifications: {link.ignoredNotifications}</NativeText>
          {link.discoveredGatt === null && <NativeText>GATT inventory unavailable</NativeText>}
          {link.discoveredGatt?.length === 0 && <NativeText>No services discovered</NativeText>}
          {link.discoveredGatt?.map((service, index) => (
            <NativeText key={index}>{`Service ${service.uuid}\nCharacteristics: ${service.characteristics.join('\n') || 'none'}`}</NativeText>
          ))}
        </DestinationGroup>
      ))}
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
