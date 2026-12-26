import { NativeText as Text, NativeField as TextInput } from './ui';
import { useEffect, useReducer, useRef, useState } from 'react';
import { View } from 'react-native';

import {
  EMULATOR_SERVICE_TYPE,
  INITIAL_DISCOVERY,
  reduceDiscovery,
  type DiscoveredEmulator,
} from '../connection/discovery';
import type { ConnectionServices } from '../connection/services';
import {
  HARDWARE_TARGET,
  bridgeHostPort,
  parseBridgeAddress,
  parsePairingCode,
  targetLabel,
  type ConnectionSelection,
  type UserTarget,
} from '../connection/target';

import { AccessibleScrollView, ActionButton, ButtonRow, PanelCard, StateText, type ScreenSpec } from './ui';

const SCREEN: ScreenSpec = {
  id: 'connection',
  title: 'Connection',
  subtitle: 'Use real G2/R1 hardware over BLE, or an emulator bridge found on this network or typed in. Switching restarts the session.',
};

export interface ConnectionScreenProps {
  readonly selection: ConnectionSelection;
  readonly services: ConnectionServices;
  /** Switches the session to the target; the shell saves the pick and reports a failed save. */
  readonly onSelect: (target: UserTarget) => void;
  readonly onClose: () => void;
}

/**
 * The emulator the form will connect to. A pick keeps its instance name and advertised URL until the address
 * is edited, and follows the instance when discovery re-resolves it to a new address.
 */
type EmulatorDraft =
  | { readonly kind: 'picked'; readonly id: string; readonly url: string }
  | { readonly kind: 'typed'; readonly address: string };

/** Starts the form on the emulator in use, so a target gone stale after a workbench restart is quick to fix. */
function initialDraft(current: UserTarget): EmulatorDraft {
  if (current.kind === 'hardware') return { kind: 'typed', address: '' };
  if (current.source === 'mdns') return { kind: 'picked', id: current.label, url: current.url };
  return { kind: 'typed', address: bridgeHostPort(current.url) };
}

/** What the address field shows and the URL Connect probes; a pick connects to its advertised URL, path included. */
function resolveDraft(draft: EmulatorDraft, emulators: readonly DiscoveredEmulator[]) {
  if (draft.kind === 'typed') return { address: draft.address, url: parseBridgeAddress(draft.address) };
  const url = emulators.find((emulator) => emulator.id === draft.id)?.url ?? draft.url;
  return { address: bridgeHostPort(url), url };
}

type ConnectState =
  | { readonly phase: 'idle' }
  | { readonly phase: 'probing' }
  | { readonly phase: 'failed'; readonly message: string };

function Field({
  label,
  value,
  onChangeText,
  testID,
  placeholder,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly testID: string;
  readonly placeholder: string;
}) {
  return (
    <View>
      <Text>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
      />
    </View>
  );
}

function LockedConnection({ selection, onClose }: Pick<ConnectionScreenProps, 'selection' | 'onClose'>) {
  return (
    <PanelCard tone="amber" testID="connection-locked">
      <Text>Locked by the build</Text>
      <StateText testID="connection-current" text={targetLabel(selection.target)} tone="ok" />
      <Text>
        This build embeds EVEN_EMULATOR_* values, so it always uses that emulator. Build without them to pick a
        connection here.
      </Text>
      <ActionButton testID="connection-close" text="Close" onPress={onClose} />
    </PanelCard>
  );
}

export function ConnectionScreen({ selection, services, onSelect, onClose }: ConnectionScreenProps) {
  const [discovery, dispatch] = useReducer(reduceDiscovery, INITIAL_DISCOVERY);
  const [draft, setDraft] = useState<EmulatorDraft>(() =>
    selection.locked ? { kind: 'typed', address: '' } : initialDraft(selection.target),
  );
  const [code, setCode] = useState(() =>
    !selection.locked && selection.target.kind === 'emulator' ? selection.target.token : '',
  );
  const [connect, setConnect] = useState<ConnectState>({ phase: 'idle' });
  const probe = useRef<AbortController | null>(null);

  useEffect(() => {
    if (selection.locked) return undefined;
    return services.discovery.browse(EMULATOR_SERVICE_TYPE, dispatch);
  }, [selection.locked, services]);

  // Leaving the screen cancels a running probe, so its result can never switch the session afterwards.
  useEffect(() => () => probe.current?.abort(), []);

  if (selection.locked) {
    return (
      <AccessibleScrollView tab={SCREEN}>
        <LockedConnection selection={selection} onClose={onClose} />
      </AccessibleScrollView>
    );
  }

  const current = selection.target;
  const { address, url } = resolveDraft(draft, discovery.emulators);
  const pairingCode = parsePairingCode(code);
  const probing = connect.phase === 'probing';

  const connectEmulator = async (): Promise<void> => {
    if (url === null || pairingCode === null) return;
    const controller = new AbortController();
    probe.current = controller;
    setConnect({ phase: 'probing' });
    const result = await services.probe(url, pairingCode, controller.signal);
    if (controller.signal.aborted) return;
    if (!result.ok) {
      setConnect({ phase: 'failed', message: result.message });
      return;
    }
    setConnect({ phase: 'idle' });
    onSelect({
      kind: 'emulator',
      url,
      token: pairingCode,
      label: draft.kind === 'picked' ? draft.id : bridgeHostPort(url),
      source: draft.kind === 'picked' ? 'mdns' : 'manual',
    });
  };

  const discoveryText = discovery.error !== null
    ? `Discovery failed: ${discovery.error}`
    : discovery.emulators.length === 0
      ? 'Searching this network for emulators…'
      : `${discovery.emulators.length} emulator${discovery.emulators.length === 1 ? '' : 's'} found`;

  return (
    <AccessibleScrollView tab={SCREEN}>
      <PanelCard tone="mint" testID="connection-current-card">
        <Text>Current</Text>
        <StateText testID="connection-current" text={targetLabel(current)} tone="ok" />
        <ActionButton testID="connection-close" text="Close" onPress={onClose} />
      </PanelCard>

      <PanelCard testID="connection-hardware-card">
        <Text>Real device</Text>
        <Text>Even G2 and R1 over Bluetooth LE.</Text>
        <ActionButton
          testID="connection-use-hardware"
          text={current.kind === 'hardware' ? 'In use' : 'Use real device'}
          tone="primary"
          disabled={current.kind === 'hardware' || probing}
          onPress={() => onSelect(HARDWARE_TARGET)}
        />
      </PanelCard>

      <PanelCard testID="connection-discovered-card">
        <Text>Emulators on this network</Text>
        <StateText
          testID="connection-discovery-status"
          text={discoveryText}
          tone={discovery.error !== null ? 'warn' : 'muted'}
        />
        {discovery.emulators.map((emulator, index) => (
          <View key={emulator.id}>
            <View>
              <Text>{emulator.id}</Text>
              <Text>{bridgeHostPort(emulator.url)}</Text>
            </View>
            <ActionButton
              testID={`connection-discovered-${index}`}
              label={`Use ${emulator.id}`}
              text={draft.kind === 'picked' && draft.id === emulator.id ? 'Picked' : 'Pick'}
              onPress={() => setDraft({ kind: 'picked', id: emulator.id, url: emulator.url })}
            />
          </View>
        ))}
      </PanelCard>

      <PanelCard testID="connection-emulator-card">
        <Text>Emulator bridge</Text>
        <Text>
          Pick an emulator above or type its address. The pairing code is the 8 characters the workbench shows.
        </Text>
        <Field
          testID="connection-address"
          label="Address (host:port)"
          placeholder="192.168.1.20:47811"
          value={address}
          onChangeText={(text) => setDraft({ kind: 'typed', address: text })}
        />
        <Field
          testID="connection-pairing-code"
          label="Pairing code"
          placeholder="XXXX-XXXX"
          value={code}
          onChangeText={setCode}
        />
        {connect.phase !== 'idle' ? (
          <StateText
            testID="connection-probe-status"
            text={connect.phase === 'probing' ? 'Checking the bridge…' : connect.message}
            tone={connect.phase === 'failed' ? 'warn' : 'muted'}
          />
        ) : null}
        <ButtonRow>
          <ActionButton
            testID="connection-connect"
            label="Connect to the emulator"
            text={probing ? 'Connecting…' : 'Connect'}
            tone="primary"
            disabled={probing || url === null || pairingCode === null}
            onPress={() => {
              void connectEmulator();
            }}
          />
        </ButtonRow>
      </PanelCard>
    </AccessibleScrollView>
  );
}
