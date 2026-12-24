import { NativeText as Text, NativeField as TextInput } from './ui';
import { useState } from 'react';
import { View } from 'react-native';

import type {
  ConsoleScreenProps,
  LogFilter,
} from '../features/tools/contract';

import { AccessibleScrollView, ActionButton, ButtonRow, PanelCard, ScreenHeader, StateText } from './ui';

function Field({
  label,
  value,
  onChangeText,
  testID,
  multiline = false,
}: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly testID: string;
  readonly multiline?: boolean;
}) {
  return (
    <View>
      <Text>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        multiline={multiline}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
      />
    </View>
  );
}

function formatDirectionLabel(direction: LogFilter['direction']): string {
  if (direction === 'ALL') return 'All';
  return direction;
}

export function ConsoleScreen({ tab, presenter, actions }: ConsoleScreenProps) {
  const [title, setTitle] = useState('Even Companion');
  const [message, setMessage] = useState('Hello!\nThis is a message from Even Companion.');
  const [hexInput, setHexInput] = useState('');
  const [query, setQuery] = useState('');
  const [format, setFormat] = useState<LogFilter['format']>('hex');
  const [direction, setDirection] = useState<LogFilter['direction']>('ALL');

  const logs = presenter.formatLogs({ query, format, direction });
  const directions: readonly LogFilter['direction'][] = ['ALL', 'TX', 'RX', 'SYS'];

  return (
    <AccessibleScrollView tab={tab}>
      <ScreenHeader tab={tab} />

      {presenter.errors.length > 0 ? (
        <PanelCard tone="amber" testID="console-errors">
          <Text>Errors</Text>
          {presenter.errors.map((error, index) => (
            <StateText
              key={`${index}:${error}`}
              testID={`console-error-${index}`}
              text={error}
              tone="warn"
            />
          ))}
        </PanelCard>
      ) : null}
      {presenter.feedback?.area === 'console' && presenter.feedback.ok ? (
        <StateText testID="console-feedback-ok" text={presenter.feedback.message} tone="ok" />
      ) : null}

      {!presenter.hasG2 && !presenter.hasR1 ? (
        <PanelCard testID="console-no-device-card">
          <Text>No devices connected</Text>
          <Text>
            Connect G2 or R1 from Gear → Devices to use display text and raw frame sending.
          </Text>
        </PanelCard>
      ) : null}

      <PanelCard testID="console-display-card">
        <Text>Glasses display text</Text>
        {presenter.hasG2 ? (
          <Field
            label="Header title (G2 EvenHub)"
            value={title}
            onChangeText={setTitle}
            testID="console-display-title"
          />
        ) : null}
        <Field
          label="Body (multiline)"
          value={message}
          onChangeText={setMessage}
          testID="console-display-body"
          multiline
        />
        <ButtonRow>
          <ActionButton
            testID="action-console-g2-even-hub-show"
            label="Show on G2 glasses"
            text="Show on G2 glasses"
            tone="primary"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2EvenHubShow(title, message);
            }}
          />
          <ActionButton
            testID="action-console-g2-even-hub-update"
            label="Update body"
            text="Update body"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2EvenHubUpdate(message);
            }}
          />
          <ActionButton
            testID="action-console-g2-even-hub-close"
            label="Close display"
            text="Close display"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2EvenHubClose();
            }}
          />
        </ButtonRow>
        <StateText
          testID="console-page-state"
          text={presenter.pageOpen ? 'EvenHub page open' : 'EvenHub page closed'}
          tone={presenter.pageOpen ? 'ok' : 'muted'}
        />
        {presenter.evenHubError !== null ? (
          <StateText testID="console-evenhub-error" text={presenter.evenHubError} tone="warn" />
        ) : null}
        <StateText
          testID="console-image-status"
          text={`Image: ${presenter.imageStatusText}${presenter.imageTitle !== null ? ` (${presenter.imageTitle})` : ''}`}
          tone="muted"
        />
        <ButtonRow>
          <ActionButton
            testID="action-console-show-sample-image"
            label="Show sample image on G2"
            text="Show sample image"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.showSampleImage();
            }}
          />
          <ActionButton
            testID="action-console-rebuild-image"
            label="Rebuild image page"
            text="Rebuild image"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.rebuildImage();
            }}
          />
        </ButtonRow>
      </PanelCard>

      <PanelCard testID="console-raw-card">
        <Text>Send raw frame</Text>
        <Field
          label="HEX bytes"
          value={hexInput}
          onChangeText={setHexInput}
          testID="console-raw-hex-input"
          multiline
        />
        <Text>
          G2 sends a complete AA frame as-is, including CRC. R1 sends the ring frame as-is. Enter
          even-length hexadecimal bytes; whitespace and line breaks are ignored.
        </Text>
        {presenter.rawError !== null ? (
          <StateText testID="console-raw-error" text={presenter.rawError} tone="warn" />
        ) : null}
        {presenter.rawStatus !== null ? (
          <StateText testID="console-raw-status" text={presenter.rawStatus} tone="muted" />
        ) : null}
        <ButtonRow>
          <ActionButton
            testID="action-console-g2-send-raw"
            label="Send raw frame to G2"
            text="Send to G2"
            tone="primary"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2SendRaw(hexInput);
            }}
          />
          <ActionButton
            testID="action-console-ring-send-raw"
            label="Send raw frame to R1"
            text="Send to R1"
            tone="primary"
            disabled={!presenter.r1Ready}
            onPress={() => {
              void actions.ringSendRaw(hexInput);
            }}
          />
        </ButtonRow>
        <Text>Quick commands</Text>
        <ButtonRow>
          <ActionButton
            testID="action-console-g2-refresh-config"
            label="G2 settings request"
            text="G2 settings request"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.refreshConsoleConfig();
            }}
          />
          <ActionButton
            testID="action-console-g2-send-heartbeat-now"
            label="G2 heartbeat"
            text="G2 heartbeat"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2SendHeartbeatNow();
            }}
          />
          <ActionButton
            testID="action-console-ring-time-sync"
            label="R1 time sync"
            text="R1 time sync"
            disabled={!presenter.r1Ready}
            onPress={() => {
              void actions.ringTimeSync();
            }}
          />
          <ActionButton
            testID="action-console-ring-read-config"
            label="R1 read settings"
            text="R1 read settings"
            disabled={!presenter.r1Ready}
            onPress={() => {
              void actions.ringReadConfig();
            }}
          />
          <ActionButton
            testID="action-console-ring-start-hrv"
            label="R1 start HRV"
            text="R1 start HRV"
            disabled={!presenter.r1Ready}
            onPress={() => {
              void actions.ringStartHrv();
            }}
          />
          <ActionButton
            testID="action-console-ring-bind-to-glasses"
            label="Bind R1 to G2"
            text="R1 bind to G2"
            disabled={!presenter.r1Ready || !presenter.bindingAvailable}
            onPress={() => {
              void actions.ringBindToGlasses();
            }}
          />
        </ButtonRow>
        <StateText
          testID="console-binding-detail"
          text={
            presenter.bindingAvailable
              ? `Ring binding: ${presenter.bindingDetail}`
              : `Ring binding unavailable: ${presenter.bindingDetail}`
          }
          tone={presenter.bindingAvailable ? 'ok' : 'muted'}
        />
      </PanelCard>

      <PanelCard testID="console-logs-card">
        <Text>Communication logs</Text>
        <StateText
          testID="console-log-count"
          text={`Latest ${logs.length} / total ${presenter.totalLogs}`}
          tone="muted"
        />
        <Field
          label="Filter logs (text)"
          value={query}
          onChangeText={setQuery}
          testID="console-log-query"
        />
        <View>
          <Text>Format</Text>
          <ButtonRow>
            <ActionButton
              testID="console-log-format-hex"
              label="Show logs as hex"
              text="HEX"
              tone={format === 'hex' ? 'primary' : 'secondary'}
              onPress={() => setFormat('hex')}
            />
            <ActionButton
              testID="console-log-format-utf8"
              label="Show logs as UTF-8"
              text="UTF-8"
              tone={format === 'utf8' ? 'primary' : 'secondary'}
              onPress={() => setFormat('utf8')}
            />
          </ButtonRow>
        </View>
        <View>
          <Text>Direction</Text>
          <ButtonRow>
            {directions.map((value) => (
              <ActionButton
                key={value}
                testID={`console-log-direction-${value.toLowerCase()}`}
                label={`Show ${formatDirectionLabel(value)} logs`}
                text={formatDirectionLabel(value)}
                tone={direction === value ? 'primary' : 'secondary'}
                onPress={() => setDirection(value)}
              />
            ))}
          </ButtonRow>
        </View>
        <ActionButton
          testID="action-console-clear-logs"
          label="Clear logs"
          text="Clear logs"
          tone="danger"
          disabled={presenter.totalLogs === 0}
          onPress={() => {
            actions.clearLogs();
          }}
        />
        {logs.length === 0 ? (
          <Text>No matching logs.</Text>
        ) : (
          <View testID="console-log-list" style={{ gap: 16 }}>
            {logs.map((entry) => (
              <View key={entry.id} testID={`console-log-${entry.id}`}>
                <Text selectable>
                  {entry.time} · {entry.dir} · {entry.tag} · {entry.label}
                </Text>
                <Text selectable>
                  {entry.summary}
                </Text>
                {entry.payload !== null && entry.payload.length > 0 ? (
                  <Text selectable>
                    {entry.redacted ? '[redacted]' : entry.payload}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        )}
      </PanelCard>
    </AccessibleScrollView>
  );
}
