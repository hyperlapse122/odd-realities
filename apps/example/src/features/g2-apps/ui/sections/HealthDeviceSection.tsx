import { NativeText as Text, NativeField as TextInput } from '../../../../screens/ui';
import { useState } from 'react';

import { AudioReportProto } from '@hyperlapse122/odd-realities-protocol';

import { PanelCard } from '../../../../screens/ui';
import { G2_APPS_SECTIONS } from '../../types';
import { ActionGroup, ExternalActionNotice, ExternalSectionAction, InfoRow, OpLine, SectionAction, SectionActionVariant, type AppsSectionProps } from '../section-support';

const SECTION = G2_APPS_SECTIONS[10];

export function HealthDeviceSection({ state, g2Ready, presenter }: AppsSectionProps) {
  const health = state.health;
  const audio = state.audioReport;
  const glassesCase = state.glassesCase;
  const fs = state.fileService;
  const ext = presenter.external;
  const extState = presenter.externalState;
  const [manualPkey, setManualPkey] = useState('');
  return (
    <PanelCard testID={`apps-section-${SECTION.id}`}>
      <Text>Health (G2 0x0E / R1) & Device services</Text>
      <InfoRow label="Last update" value={health.lastUpdated ?? '-'} />
      {health.single !== null ? (
        <InfoRow
          label={`Single ${health.single.label}`}
          value={`${health.single.value} / goal ${health.single.goal ?? '-'}`}
        />
      ) : null}
      {health.multi.map((metric) => (
        <InfoRow
          key={metric.type}
          label={metric.label}
          value={`${metric.value} (avg ${metric.avgValue ?? '-'})`}
        />
      ))}
      {health.highlight !== null ? <InfoRow label="Highlight" value={health.highlight} /> : null}
      {health.sleepGrade !== null ? <InfoRow label="Sleep grade" value={health.sleepGrade} /> : null}
      {health.sleepSegments.map((segment, index) => (
        <InfoRow key={`${segment.state}:${index}`} label={segment.label} value={`${segment.durationSec}s`} />
      ))}
      {health.lastRingRelay !== null ? <InfoRow label="G2 relay" value={health.lastRingRelay} /> : null}
      {health.lastSent !== null ? <InfoRow label="Last push" value={health.lastSent} /> : null}
      {health.error !== null ? <InfoRow label="Health error" value={health.error} /> : null}
      <OpLine testID="apps-health-op" op={health.op} fallback="Idle" />
      <Text>R1 Ring</Text>
      <InfoRow label="R1 summary" value={extState?.r1Summary ?? 'Not injected (health/firmware owner)'} />
      {extState?.sportErrors?.map((error, index) => <InfoRow key={index} label="R1 sport" value={error} />)}
      <InfoRow label="G2 ring binding" value={extState?.ringBindingSummary ?? 'Delegated to health/firmware owner'} />
      <ActionGroup>
        <ExternalSectionAction
          actionId="action.console.ring-time-sync"
          handler={ext.ringTimeSync}
        />
        <ExternalSectionAction
          actionId="action.console.ring-read-config"
          handler={ext.ringReadConfig}
        />
        <ExternalSectionAction
          actionId="action.console.ring-start-hrv"
          handler={ext.ringStartHrv}
        />
        <ExternalSectionAction
          actionId="action.glassapps.ring-send-offline-algo-key"
          handler={ext.ringSendOfflineAlgoKey}
        />
        <ExternalSectionAction
          actionId="action.glassapps.g2-retry-ring-bind"
          handler={ext.g2RetryRingBind}
        />
      </ActionGroup>
      <ExternalActionNotice owner="health/firmware" injected={ext.ringTimeSync !== undefined} />
      <Text>R1 health time series & GoMore local</Text>
      <Text>R1 firmware 2.5.0.0005 does not support daily temperature history.</Text>
      <InfoRow label="GoMore" value={extState?.goMoreState ?? 'Delegated to health/firmware owner'} />
      <InfoRow
        label="Local activation"
        value={extState?.goMoreActive === true ? 'Active' : extState?.goMoreActive === false ? 'Inactive' : '-'}
      />
      <InfoRow label="RAW storage" value={`${extState?.goMoreRawCount ?? 0} frames`} />
      <InfoRow label="RAW export path" value={extState?.goMoreRawExportPath ?? '-'} />
      <InfoRow label="Ready data JSON" value={extState?.goMoreReadyExportPath ?? '-'} />
      <InfoRow label="pkey preview" value={extState?.goMorePkeyPreview ?? '-'} />
      <ActionGroup>
        <ExternalSectionAction actionId="action.glassapps.go-more-ready-export" handler={ext.goMoreReadyExport} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-request-daily" handler={ext.r1HealthRequestDaily} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-analyze-raw" handler={ext.r1HealthAnalyzeRaw} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-heart-rate-test" handler={ext.r1HealthHeartRateTest} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-heart-rate-stop" handler={ext.r1HealthHeartRateStop} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-spo2-test" handler={ext.r1HealthSpo2Test} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-hrv-test" handler={ext.r1HealthHrvTest} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-vivo-test" handler={ext.r1HealthVivoTest} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-force-awake-sleep" handler={ext.r1HealthForceAwakeSleep} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-sport-start" handler={ext.r1HealthSportStart} />
        <ExternalSectionAction actionId="action.glassapps.r1-health-sport-stop" handler={ext.r1HealthSportStop} />
      </ActionGroup>
      <ActionGroup>
        <ExternalSectionAction
          actionId="action.glassapps.ring-activate-go-more-local"
          handler={ext.ringActivateGoMoreLocal}
        />
        <ExternalSectionAction
          actionId="action.glassapps.ring-request-go-more-status"
          handler={ext.ringRequestGoMoreStatus}
        />
        <ExternalSectionAction actionId="action.glassapps.go-more-raw-export" handler={ext.goMoreRawExport} />
        <ExternalSectionAction actionId="action.glassapps.go-more-raw-clear" handler={ext.goMoreRawClear} />
      </ActionGroup>
      <TextInput
        testID="apps-health-manual-pkey"
        accessibilityLabel="Manual pkey (64 ASCII chars, debug)"
        value={manualPkey}
        onChangeText={setManualPkey}
      />
      <ExternalSectionAction
        actionId="action.glassapps.ring-set-go-more-pkey"
        handler={ext.ringSetGoMorePkey === undefined ? undefined : () => ext.ringSetGoMorePkey?.(manualPkey)}
      />
      <Text>
        GoMore and R1 health actions are owned by the health/firmware feature. Local built-in data and
        GoMore pkey generation live in @hyperlapse122/odd-realities-protocol; no GoMore API or account is used.
      </Text>

      <Text>Audio report (0x13)</Text>
      <InfoRow label="Status" value={audio.status} />
      {audio.error !== null ? <InfoRow label="Error" value={audio.error} /> : null}
      <OpLine testID="apps-audio-report-op" op={audio.op} fallback="Idle" />
      <ActionGroup>
        <SectionAction
          actionId="action.glassapps.g2-audio-report-start"
          text="Start recording (START)"
          tone="primary"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2AudioReportStart('Recording Even feedback.');
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-audio-report-stop"
          text="Stop recording (STOP)"
          disabled={!g2Ready}
          onPress={() => {
            presenter.actions.g2AudioReportStop();
          }}
        />
        <SectionAction
          actionId="action.glassapps.g2-simulate-audio-report-end"
          text="Simulate result (completed)"
          onPress={() => {
            presenter.actions.g2SimulateAudioReportEnd(AudioReportProto.Result.COMPLETED);
          }}
        />
        <SectionActionVariant
          actionId="action.glassapps.g2-simulate-audio-report-end"
          suffix="canceled"
          text="Simulate result (canceled)"
          onPress={() => {
            presenter.actions.g2SimulateAudioReportEnd(AudioReportProto.Result.CANCELED);
          }}
        />
      </ActionGroup>
      <Text>Glasses case (0x81)</Text>
      <InfoRow label="Last update" value={glassesCase.lastAt ?? 'No data received'} />
      <InfoRow
        label="SOC/charge/lid/case"
        value={`${glassesCase.soc ?? '-'} / ${glassesCase.chargeStatus ?? '-'} / ${glassesCase.lidStatus ?? '-'} / ${glassesCase.inCase ?? '-'}`}
      />
      <Text>File service (0xC4/0xC5/0xC6)</Text>
      <InfoRow label="Status" value={extState?.fileServiceStatus ?? fs.status} />
      <InfoRow label="Recent file" value={`${fs.lastFileName ?? '-'} (${fs.lastSize ?? 0}B)`} />
      <InfoRow
        label="Whitelist CRC"
        value={`0x${(extState?.whitelistCrc ?? fs.whitelistCrc ?? 0).toString(16)}`}
      />
      <InfoRow
        label="Whitelist status"
        value={`${extState?.whitelistStatus ?? fs.whitelistStatus ?? '-'} / disabled=${String(extState?.whitelistDisabled ?? fs.whitelistDisabled)}`}
      />
      {fs.lastError !== null ? <InfoRow label="File error" value={fs.lastError} /> : null}
      <ActionGroup>
        <ExternalSectionAction
          actionId="action.glassapps.g2-push-notification-settings"
          handler={ext.g2PushNotificationSettings}
        />
        <ExternalSectionAction
          actionId="action.glassapps.g2-set-whitelist-disabled"
          handler={ext.g2SetWhitelistDisabled === undefined
            ? undefined
            : () => ext.g2SetWhitelistDisabled?.(!(extState?.whitelistDisabled ?? fs.whitelistDisabled))}
        />
      </ActionGroup>
      <ExternalActionNotice owner="tools-settings" injected={ext.g2PushNotificationSettings !== undefined} />
      {extState?.hardwareNotice !== undefined ? (
        <Text testID="apps-health-hardware-notice">
          {extState.hardwareNotice}
        </Text>
      ) : null}
    </PanelCard>
  );
}
