import { NativeText as Text } from './ui';
import { View } from 'react-native';

import type { ToolsScreenActions } from '../features/tools/contract';
import type { OfflinePairingState } from '../features/tools/types';
import {
  type CompanionSession,
  backendText,
  capabilitiesText,
  deviceCapabilitiesText,
  executesFirmwareText,
  lastLogText,
  linkStateText,
  scanStatusText,
  type ActiveRole,
  type CompanionSnapshot,
  type LinkSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';
import type { TabSpec } from '../tabs';

import type { ScannedDevice } from '@hyperlapse122/odd-realities-react-native/transport';
import { AccessibleScrollView, ActionButton, ButtonRow, DetailSection, PanelCard, ScreenHeader, StateText } from './ui';

export interface ScreenProps {
  readonly tab: TabSpec;
  readonly session: CompanionSession;
  readonly snapshot: CompanionSnapshot;
}

export interface DevicesScreenProps extends ScreenProps {
  readonly offlinePairing: OfflinePairingState;
  readonly pairingActions: Pick<ToolsScreenActions, 'startOfflinePairing' | 'cancelOfflinePairing'>;
}

/** Parity testID of a card's Connect button; the left lens gets the `-left` variant of Kotlin connectG2. */
function connectTestId(role: ActiveRole): string {
  if (role === 'r1') return 'action-devices-connect-ring';
  return role === 'g2_r' ? 'action-devices-connect-g2' : 'action-devices-connect-g2-left';
}

function bluetoothText(snapshot: CompanionSnapshot): string {
  const access = snapshot.bluetooth;
  if (access.status === 'blocked') return `Bluetooth blocked: ${access.message}`;
  if (access.status === 'unchecked') return 'Bluetooth not checked yet';
  return access.status === 'checking' ? 'Checking Bluetooth…' : 'Bluetooth ready';
}

function roleLabel(role: ScannedDevice['role']): string {
  if (role === 'g2_r') return 'G2 right lens';
  if (role === 'g2_l') return 'G2 left lens';
  if (role === 'r1') return 'Ring R1';
  return 'Unknown device';
}

function linkForRole(snapshot: CompanionSnapshot, role: ScannedDevice['role']): LinkSnapshot | null {
  if (role === 'g2_r') return snapshot.g2.right;
  if (role === 'g2_l') return snapshot.g2.left;
  if (role === 'r1') return snapshot.r1.link;
  return null;
}

function linkBusy(link: LinkSnapshot): boolean {
  return (
    link.phase === 'connecting'
    || link.phase === 'subscribing'
    || link.phase === 'negotiating-mtu'
    || link.phase === 'authenticating'
    || link.phase === 'configuring'
    || link.phase === 'pairing'
    || link.phase === 'syncing-time'
  );
}

function DeviceCard({
  device,
  recoverRing,
  snapshot,
  session,
}: {
  readonly device: ScannedDevice;
  readonly recoverRing: (() => Promise<void>) | null;
  readonly snapshot: CompanionSnapshot;
  readonly session: CompanionSession;
}) {
  const activeRole = device.role === 'unknown' ? null : device.role;
  const link = linkForRole(snapshot, device.role);
  const busy = link !== null && linkBusy(link);
  const connected = link?.connected === true;
  const showDisconnect = activeRole !== null && link !== null && (busy || connected);
  const reconnect = link?.phase === 'error' && link.device?.id === device.id;
  const repair = reconnect && activeRole === 'r1' ? recoverRing : null;
  const connectText = repair ? 'Scan and reconnect' : reconnect ? 'Reconnect' : 'Connect';
  const actionLabel = `${showDisconnect ? 'Disconnect' : connectText} ${roleLabel(device.role)}`;
  return (
    <PanelCard testID={`device-card-${device.role}`}>
      <View>
        <Text>{roleLabel(device.role)}</Text>
        <Text testID={`device-name-${device.role}`}>
          {device.name}
        </Text>
      </View>
      {link !== null ? (
        <StateText
          testID={`link-state-${device.role}`}
          text={linkStateText(link)}
          tone={link.phase === 'ready' ? 'ok' : link.phase === 'error' ? 'warn' : 'muted'}
        />
      ) : null}
      {activeRole !== null && link !== null ? (
        showDisconnect ? (
          <ActionButton
            testID={`disconnect-${device.role}`}
            label={actionLabel}
            text="Disconnect"
            tone="danger"
            onPress={() => {
              void session.disconnect(activeRole);
            }}
          />
        ) : (
          <ActionButton
            testID={connectTestId(activeRole)}
            label={actionLabel}
            text={connectText}
            tone="primary"
            disabled={snapshot.configError !== null || snapshot.disposed}
            onPress={() => {
              void (repair ? repair() : session.connectToDevice(activeRole, device));
            }}
          />
        )
      ) : null}
      <DetailSection title="Device information" testID={`device-details-${device.role}`}>
        <Text>
          Address: {device.address ?? 'none (platform UUID only)'}
        </Text>
        <Text>ID: {device.id}</Text>
        {device.rssi !== null ? (
          <Text>RSSI {device.rssi} dBm</Text>
        ) : null}
      </DetailSection>
    </PanelCard>
  );
}

export function DevicesScreen({ tab, session, snapshot, offlinePairing, pairingActions }: DevicesScreenProps) {
  const scanning = snapshot.scan.status === 'scanning';
  const disabled = snapshot.configError !== null || snapshot.disposed;
  const pairingComplete = offlinePairing.status.startsWith('Complete');
  const pairingStatus = pairingComplete && (!snapshot.g2.right.ready || !snapshot.r1.link.ready)
    ? 'Connection lost. Pair again to reconnect.'
    : offlinePairing.status;
  const bluetooth = snapshot.bluetooth;
  const permissionBlocked = bluetooth.status === 'blocked' && bluetooth.code === 'permission_denied';
  return (
    <AccessibleScrollView tab={tab}>
      <ScreenHeader tab={tab} />
      {snapshot.configError !== null ? (
        <StateText testID="config-error" text={`Config error: ${snapshot.configError}`} tone="warn" />
      ) : null}
      <PanelCard tone={bluetooth.status === 'blocked' ? 'amber' : 'neutral'} testID="bluetooth-card">
        <StateText
          testID="bluetooth-state"
          text={bluetoothText(snapshot)}
          tone={bluetooth.status === 'ready' ? 'ok' : bluetooth.status === 'blocked' ? 'warn' : 'muted'}
        />
        <ButtonRow>
          {permissionBlocked ? (
            <ActionButton
              testID="action-devices-required-permissions"
              label="Allow Bluetooth permission"
              text="Allow permission"
              tone="primary"
              disabled={disabled}
              onPress={() => {
                void session.refreshBluetoothAccess();
              }}
            />
          ) : null}
          <ActionButton
            testID="action-devices-refresh-system-state"
            label="Refresh Bluetooth state"
            text="Refresh Bluetooth"
            disabled={disabled || bluetooth.status === 'checking'}
            onPress={() => {
              void session.refreshBluetoothAccess();
            }}
          />
        </ButtonRow>
      </PanelCard>

      <PanelCard testID="scan-card">
        <ActionButton
          testID={scanning ? 'action-devices-stop-scan' : 'action-devices-start-scan'}
          label={scanning ? 'Stop scan' : 'Scan devices'}
          text={scanning ? 'Stop scan' : 'Scan devices'}
          tone={scanning ? 'secondary' : 'primary'}
          disabled={disabled}
          onPress={() => {
            session.toggleScan();
          }}
        />
        <StateText
          testID="scan-status"
          text={scanStatusText(snapshot)}
          tone={snapshot.scan.status === 'error' ? 'warn' : 'muted'}
        />
      </PanelCard>

      {snapshot.scan.devices.length === 0 ? (
        <PanelCard testID="devices-empty">
          <Text>
            {scanning ? 'Searching for nearby Even devices' : 'No devices found'}
          </Text>
          <Text>
            {scanning ? 'Keep your glasses or ring nearby.' : 'Bring your glasses or ring nearby and scan.'}
          </Text>
        </PanelCard>
      ) : (
        snapshot.scan.devices.map((device) => (
          <DeviceCard
            key={`${device.role}:${device.id}`}
            device={device}
            recoverRing={snapshot.backend === 'renode' && snapshot.g2.right.ready && snapshot.g2.left.ready
              ? pairingActions.startOfflinePairing : null}
            snapshot={snapshot}
            session={session}
          />
        ))
      )}

      <DetailSection title="Offline pairing" testID="offline-pairing-card" initiallyOpen={offlinePairing.active}>
        <StateText
          testID="offline-pairing-status"
          text={`Status: ${pairingStatus}${offlinePairing.active && offlinePairing.step.length > 0 ? ` · ${offlinePairing.step}` : ''}`}
          tone={pairingStatus.startsWith('Complete') ? 'ok' : 'muted'}
        />
        <ButtonRow>
          <ActionButton
            testID="action-devices-start-offline-pairing"
            label="Start G2 and R1 offline pairing"
            text={offlinePairing.active ? 'Offline pairing…' : 'Start G2 + R1 offline pairing'}
            tone="primary"
            disabled={disabled || offlinePairing.active}
            onPress={() => {
              void pairingActions.startOfflinePairing();
            }}
          />
          <ActionButton
            testID="action-devices-cancel-offline-pairing"
            label="Cancel offline pairing"
            text="Cancel"
            disabled={!offlinePairing.active}
            onPress={() => {
              void pairingActions.cancelOfflinePairing();
            }}
          />
        </ButtonRow>
      </DetailSection>

      <DetailSection title="Connection diagnostics" testID="backend-card">
        <StateText testID="backend-value" text={backendText(snapshot)} tone="ok" />
        <StateText testID="executes-firmware-value" text={executesFirmwareText(snapshot)} />
        <StateText testID="capabilities-value" text={capabilitiesText(snapshot)} tone="muted" />
        <StateText testID="device-capabilities-value" text={deviceCapabilitiesText(snapshot)} tone="muted" />
        <StateText testID="last-log" text={lastLogText(snapshot)} tone="muted" />
      </DetailSection>

      <DetailSection title="Connection help" testID="devices-guide">
        <Text>
          G2 right is the command channel. G2 left is the auxiliary lens link. Ring R1 is a separate device; on
          Android hardware it requests OS bonding through EvenBond before pairing. iOS exposes CoreBluetooth
          UUIDs, not MAC addresses, so OS bonding and real G2 ring binding stay unavailable there.
        </Text>
      </DetailSection>
    </AccessibleScrollView>
  );
}
