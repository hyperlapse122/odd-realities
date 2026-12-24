import { useState } from 'react';

import { EvenOta, R1DfuProto } from '@hyperlapse122/odd-realities-protocol';

import { NativeText as Text, NativeField as TextInput, PanelCard } from '../../../../screens/ui';

import { healthFirmwareStateOf } from '../../../health/state';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, ExternalActionNotice, ExternalSectionAction, ExternalSectionActionVariant, InfoRow, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[11];

export function FirmwareSection({ presenter, snapshot }: AppsSectionProps) {
  const ring = healthFirmwareStateOf(snapshot)?.health.ringFirmware;
  const ext = presenter.external;
  const extState = presenter.externalState;
  // Blank, because one prefilled lens address would send the other side's OTA to the wrong lens.
  const [g2Address, setG2Address] = useState('');
  const [r1Address, setR1Address] = useState(snapshot.r1.link.device?.address ?? '');
  const progress = Math.min(100, Math.max(0, extState?.otaProgress ?? 0));
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <Text>Firmware packages</Text>
      <Text>On iOS, Bluetooth devices use identifiers rather than MAC addresses. Firmware updates depend on support from the active connection.</Text>
      <InfoRow label="Transport" value={snapshot.backend ?? 'Not selected'} />
      <InfoRow label="G2 left" value={snapshot.g2.left.connected ? snapshot.g2.settings.firmwareLeft ?? 'Connected · version unknown' : 'Disconnected'} />
      <InfoRow label="G2 right" value={snapshot.g2.right.connected ? snapshot.g2.settings.firmwareRight ?? 'Connected · version unknown' : 'Disconnected'} />
      <InfoRow label="R1" value={!snapshot.r1.link.connected ? 'Disconnected'
        : ring && ring.deviceId === snapshot.r1.link.device?.id && ring.generation === snapshot.r1.link.generation ? ring.version : 'Connected · version unknown'} />
      <InfoRow label="G2 package" value={`${EvenOta.VERSION} · EVENOTA components · pinned`} />
      <InfoRow label="G2 SHA-256" value={`${EvenOta.BUNDLE_SHA256.slice(0, 24)}…`} />
      <InfoRow label="R1 package" value={`${R1DfuProto.VERSION} · Nordic Secure DFU`} />
      <InfoRow label="R1 SHA-256" value={`${R1DfuProto.ARCHIVE_SHA256.slice(0, 24)}…`} />
      <InfoRow
        label="Target/version"
        value={`${extState?.otaTarget ?? '-'} ${extState?.otaVersion ?? ''}`}
      />
      <InfoRow label="Status" value={extState?.otaStatus ?? 'Delegated to health/firmware owner'} />
      <InfoRow label="Progress" value={`${progress}%`} />
      {extState?.otaError !== undefined && extState.otaError !== null ? (
        <InfoRow label="Error" value={extState.otaError} />
      ) : null}
      <Text>G2 device MAC address (left/right separately)</Text>
      <Text>Leave blank to use the connected or scanned lens for each side.</Text>
      <TextInput
        testID="apps-firmware-g2-address"
        accessibilityLabel="G2 device MAC address"
        placeholder="Optional address"
        value={g2Address}
        onChangeText={setG2Address}
      />
      <ActionGroup>
        <ExternalSectionAction
          actionId="action.glassapps.g2-firmware-update-latest"
          handler={ext.g2FirmwareUpdateLatest === undefined
            ? undefined
            : () => ext.g2FirmwareUpdateLatest?.('LEFT', g2Address)}
        />
        <ExternalSectionActionVariant
          actionId="action.glassapps.g2-firmware-update-latest"
          suffix="right"
          text="G2 right OTA"
          handler={ext.g2FirmwareUpdateLatest === undefined
            ? undefined
            : () => ext.g2FirmwareUpdateLatest?.('RIGHT', g2Address)}
        />
      </ActionGroup>
      <Text>R1 ring MAC address</Text>
      <TextInput
        testID="apps-firmware-r1-address"
        accessibilityLabel="R1 ring MAC address"
        value={r1Address}
        onChangeText={setR1Address}
      />
      <ActionGroup>
        <ExternalSectionAction
          actionId="action.glassapps.r1-firmware-update-latest"
          handler={snapshot.backend !== 'renode' || ext.r1FirmwareUpdateLatest === undefined
            ? undefined
            : () => ext.r1FirmwareUpdateLatest?.(r1Address)}
        />
        <ExternalSectionAction actionId="action.glassapps.clear-ota-state" handler={ext.clearOtaState} />
      </ActionGroup>
      <ExternalActionNotice owner="health/firmware" injected={ext.g2FirmwareUpdateLatest !== undefined} />
      <Text testID="apps-firmware-constraints">
        R1 DFU is available only in Renode. The 2.5.1.0007 package has not been verified.
        Firmware downloads are external. Physical updates have not been tested.
      </Text>
    </PanelCard>
  );
}
