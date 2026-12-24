import { NativeText as Text } from './ui';
import { View } from 'react-native';

import { createHealthFirmwarePresenter, healthFirmwareStateOf } from '../features/health';

import {
  canRetryG2Auth,
  canSendG2Commands,
  canSendG2SettingCommands,
  canSyncRingTime,
  errorStateText,
  g2AuthText,
  g2PipeRoleText,
  g2SettingsText,
  g2TimeSyncText,
  hasActiveG2Link,
  hasActiveR1Link,
  lastLogText,
  linkStateText,
  r1BindingText,
  r1OsBondText,
  r1PairText,
  r1TimeSyncText,
  type CompanionSnapshot,
} from '@hyperlapse122/odd-realities-react-native/session';

import { AccessibleScrollView, ActionButton, ButtonRow, DetailSection, PanelCard, ScreenHeader, StateText } from './ui';
import type { ScreenProps } from './DevicesScreen';

function toneForStatus(status: string): 'default' | 'muted' | 'ok' | 'warn' {
  if (status === 'ok' || status === 'ready' || status === 'bonded') return 'ok';
  if (status === 'failed' || status === 'error' || status === 'warn') return 'warn';
  return 'muted';
}

function RecentEvents({ snapshot }: { readonly snapshot: CompanionSnapshot }) {
  const entries = snapshot.logs.slice(0, 12);
  return (
    <DetailSection title="Recent events" testID="log-card">
      <Text testID="log-count">
        {snapshot.logs.length} entries
      </Text>
      {entries.length === 0 ? (
        <Text>No log entries yet.</Text>
      ) : (
        <View>
          {entries.map((entry) => (
            <Text
              key={entry.id}
              testID={`log-entry-${entry.id}`}
            >
              {entry.label}
            </Text>
          ))}
        </View>
      )}
    </DetailSection>
  );
}

export function StatusScreen({ tab, session, snapshot }: ScreenProps) {
  const g2Ready = canSendG2Commands(snapshot);
  const g2SettingsReady = canSendG2SettingCommands(snapshot);
  const health = createHealthFirmwarePresenter(healthFirmwareStateOf(snapshot), snapshot).goMore;
  return (
    <AccessibleScrollView tab={tab}>
      <ScreenHeader tab={tab} />

      <PanelCard tone={snapshot.g2.right.phase === 'error' ? 'amber' : 'neutral'} testID="g2-card">
        <Text>Even G2</Text>
        {snapshot.g2.right.ready && snapshot.g2.settings.battery !== null && (
          <StateText testID="status-battery" text={`Battery: ${snapshot.g2.settings.battery}%`} />
        )}
        <StateText
          testID="state-g2-r"
          text={linkStateText(snapshot.g2.right)}
          tone={toneForStatus(snapshot.g2.right.phase)}
        />
        <StateText
          testID="state-g2-l"
          text={linkStateText(snapshot.g2.left)}
          tone={toneForStatus(snapshot.g2.left.phase)}
        />
        <DetailSection title="Glasses controls" testID="g2-status-details">
          <StateText
            testID="state-g2-auth"
            text={g2AuthText(snapshot)}
            tone={toneForStatus(snapshot.g2.auth.status)}
          />
          <StateText
            testID="state-g2-pipe"
            text={g2PipeRoleText(snapshot)}
            tone={toneForStatus(snapshot.g2.pipeRole.status)}
          />
          <StateText
            testID="state-g2-time"
            text={g2TimeSyncText(snapshot)}
            tone={toneForStatus(snapshot.g2.timeSync.status)}
          />
          <StateText testID="state-g2-settings" text={g2SettingsText(snapshot.g2.settings)} />
          <StateText testID="last-log-g2" text={lastLogText(snapshot)} tone="muted" />
          <ButtonRow>
            <ActionButton
              testID="action-dashboard-g2-send-time-sync"
              label="Send G2 time"
              text="Send G2 time"
              tone="primary"
              disabled={!g2Ready}
              onPress={() => {
                void session.sendG2TimeSync();
              }}
            />
            <ActionButton
              testID="g2-brightness"
              label="Set brightness 80"
              text="Brightness 80"
              disabled={!g2SettingsReady}
              onPress={() => {
                void session.sendG2Brightness(80);
              }}
            />
            <ActionButton
              testID="g2-silent"
              label="Toggle silent mode"
              text="Silent mode"
              disabled={!g2SettingsReady}
              onPress={() => {
                void session.toggleG2SilentMode();
              }}
            />
            <ActionButton
              testID="g2-wear"
              label="Toggle wear detection"
              text="Wear detection"
              disabled={!g2SettingsReady}
              onPress={() => {
                void session.toggleG2WearDetection();
              }}
            />
            <ActionButton
              testID="action-dashboard-g2-retry-auth"
              label="Retry G2 auth"
              text="Retry auth"
              disabled={!canRetryG2Auth(snapshot)}
              onPress={() => {
                void session.retryG2Auth();
              }}
            />
            <ActionButton
              testID="action-dashboard-disconnect-g2"
              label="Disconnect G2"
              text="Disconnect G2"
              tone="danger"
              disabled={!hasActiveG2Link(snapshot)}
              onPress={() => {
                void session.disconnectG2();
              }}
            />
          </ButtonRow>
        </DetailSection>
      </PanelCard>

      <PanelCard tone={snapshot.r1.link.phase === 'error' ? 'amber' : 'neutral'} testID="r1-card">
        <Text>Even R1</Text>
        <StateText
          testID="state-r1"
          text={linkStateText(snapshot.r1.link)}
          tone={toneForStatus(snapshot.r1.link.phase)}
        />
        <StateText testID="state-r1-vitals" text={snapshot.r1.link.phase === 'ready' ? health.vitalsText : 'Ring disconnected. Previous health data is unavailable.'} />
        {snapshot.r1.link.phase === 'ready' ? <StateText testID="state-r1-last-health" text={`Last health sample: ${health.lastUpdatedText}`} tone="muted" /> : null}
        <DetailSection title="Ring controls" testID="r1-status-details">
          <StateText
            testID="state-r1-pair"
            text={r1PairText(snapshot)}
            tone={toneForStatus(snapshot.r1.pair.status)}
          />
          <StateText
            testID="state-r1-time"
            text={r1TimeSyncText(snapshot)}
            tone={toneForStatus(snapshot.r1.timeSync.status)}
          />
          <StateText
            testID="state-r1-bond"
            text={r1OsBondText(snapshot)}
            tone={snapshot.r1.osBond.status === 'failed' ? 'warn' : 'muted'}
          />
          <StateText testID="state-g2-binding" text={r1BindingText(snapshot)} tone="muted" />
          <StateText testID="last-log-r1" text={lastLogText(snapshot)} tone="muted" />
          <ButtonRow>
            <ActionButton
              testID="r1-time-sync"
              label="Sync ring time"
              text="Sync ring time"
              tone="primary"
              disabled={!canSyncRingTime(snapshot)}
              onPress={() => {
                void session.syncR1Time();
              }}
            />
            <ActionButton
              testID="r1-retry-pair"
              label="Retry R1 pair"
              text="Retry R1 pair"
              disabled={!snapshot.r1.link.connected}
              onPress={() => {
                void session.retryR1Pair();
              }}
            />
            <ActionButton
              testID="action-dashboard-disconnect-ring"
              label="Disconnect R1"
              text="Disconnect R1"
              tone="danger"
              disabled={!hasActiveR1Link(snapshot)}
              onPress={() => {
                void session.disconnectR1();
              }}
            />
          </ButtonRow>
        </DetailSection>
      </PanelCard>

      <PanelCard tone={snapshot.errorState !== null ? 'amber' : 'neutral'} testID="error-card">
        <StateText
          testID="error-state"
          text={errorStateText(snapshot)}
          tone={snapshot.errorState !== null ? 'warn' : 'muted'}
        />
        {snapshot.configError !== null ? (
          <StateText testID="config-error" text={`Config error: ${snapshot.configError}`} tone="warn" />
        ) : null}
      </PanelCard>

      <RecentEvents snapshot={snapshot} />
    </AccessibleScrollView>
  );
}
