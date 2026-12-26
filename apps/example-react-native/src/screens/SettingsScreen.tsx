import { NativeText as Text, NativeField as TextInput, NativeSwitch } from './ui';
import { useContext, useEffect, useState } from 'react';
import { View } from 'react-native';

import { OptionField } from './OptionField';
import {
  dashboardOptions, dateOptions, distanceOptions, languageOptions, temperatureOptions, timeOptions, unitOptions,
} from '../features/tools/setting-options';
import type { SettingsScreenProps } from '../features/tools/contract';

import { ActiveTask, AccessibleScrollView, ActionButton, ButtonRow, TaskSection, PanelCard, ScreenHeader, StateText } from './ui';

type Choices = readonly (readonly [number, string])[];

function SettingChoice({ label, testID, value, options, enabled, onChange }: {
  label: string;
  testID: string;
  value: number | null;
  options: Choices;
  enabled: boolean;
  onChange: (value: number) => void;
}) {
  const current = value === null ? 'Choose' : `Firmware code ${value}`;
  const choices: Choices = options.some(([code]) => code === value)
    ? options : [[value ?? -1, current], ...options];
  return (
    <OptionField label={label} testID={testID} value={value ?? -1}
      options={choices} enabled={enabled} onChange={(next) => {
        if (options.some(([code]) => code === next)) onChange(next);
      }} />
  );
}

const formatFields = [
  ['unitFormat', 'Unit system', 'unit', unitOptions],
  ['distanceUnit', 'Distance unit', 'distance', distanceOptions],
  ['timeFormat', 'Time format', 'time', timeOptions],
  ['dateFormat', 'Date format', 'date', dateOptions],
  ['temperatureUnit', 'Temperature', 'temperature', temperatureOptions],
] as const;

function UnitsEditor({ presenter, actions }: Pick<SettingsScreenProps, 'presenter' | 'actions'>) {
  const { settings, g2Ready } = presenter;
  const [language, setLanguage] = useState<number | null>(null);
  const [dashboard, setDashboard] = useState<number | null>(null);
  const [draft, setDraft] = useState<Partial<Record<(typeof formatFields)[number][0], number>>>({});
  useEffect(() => {
    if (settings.lastAck?.label === 'G2_UNIVERSE_TX' && settings.lastAck.ok) {
      setDraft((previous) => {
        const next = { ...previous };
        for (const [field] of formatFields) {
          if (next[field] === settings[field]) delete next[field];
        }
        return Object.keys(next).length === Object.keys(previous).length ? previous : next;
      });
    }
  }, [settings.lastAck, settings]);
  const values = { ...settings, ...draft };
  const { unitFormat, distanceUnit, timeFormat, dateFormat, temperatureUnit } = values;
  const complete = unitFormat !== null && distanceUnit !== null && timeFormat !== null
    && dateFormat !== null && temperatureUnit !== null;
  return (
    <>
      <SettingChoice label="Glasses language" testID="settings-language"
        value={language ?? settings.languageIndex} options={languageOptions} enabled={g2Ready}
        onChange={setLanguage} />
      <ActionButton testID="action-settings-g2-apply-language" text="Apply language"
        disabled={!g2Ready || language === null} onPress={() => {
          if (language !== null) void actions.g2SetLanguageIndex(language);
          setLanguage(null);
        }} />
      {!complete && <Text>Choose a value for each format the glasses haven’t reported.</Text>}
      {formatFields.map(([field, label, id, options]) => (
        <SettingChoice key={field} label={label} testID={`settings-${id}`}
          value={values[field]} options={options} enabled={g2Ready}
          onChange={(value) => setDraft((previous) => ({ ...previous, [field]: value }))} />
      ))}
      <ActionButton
        testID="action-settings-g2-set-universe"
        text="Apply units and formats"
        tone="primary"
        disabled={!g2Ready || !complete}
        onPress={() => {
          if (complete) {
            void actions.g2SetUniverse(unitFormat, distanceUnit, timeFormat, dateFormat, temperatureUnit);
          }
        }}
      />
      <SettingChoice label="Dashboard auto-off" testID="settings-dashboard-autoclose"
        value={dashboard ?? settings.dashboardAutoClose} options={dashboardOptions} enabled={g2Ready}
        onChange={setDashboard} />
      <ActionButton testID="action-settings-g2-set-dashboard-auto-close" text="Apply dashboard auto-off"
        disabled={!g2Ready || dashboard === null} onPress={() => {
          if (dashboard !== null) void actions.g2SetDashboardAutoClose(dashboard);
          setDashboard(null);
        }} />
    </>
  );
}

type ConfirmAction = 'quick' | 'factory' | 'unpair' | 'unpair-ring';

function Field({
  label,
  value,
  onChangeText,
  testID,
  keyboardType = 'numeric',
}: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly testID: string;
  readonly keyboardType?: 'default' | 'numeric';
}) {
  return (
    <View>
      <Text>{label}</Text>
      <TextInput
        testID={testID}
        accessibilityLabel={label}
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        autoCapitalize="none"
        autoCorrect={false}
      />
    </View>
  );
}

function ManualLanguage({ presenter, actions }: Pick<SettingsScreenProps, 'presenter' | 'actions'>) {
  const [languageText, setLanguageText] = useState<string | null>(null);
  return (
    <>
      <Field
        label={`Firmware language code (0..255), current ${presenter.settings.languageIndex ?? 'Unavailable'}`}
        testID="settings-language-input"
        value={languageText ?? String(presenter.settings.languageIndex ?? '')}
        onChangeText={setLanguageText}
      />
      <ActionButton
        testID="action-settings-g2-set-language-index"
        text="Set language code"
        disabled={!presenter.g2Ready || !/^\d{1,3}$/.test(languageText ?? '') || Number(languageText) > 255}
        onPress={() => {
          void actions.g2SetLanguageIndex(Number(languageText));
        }}
      />
    </>
  );
}

function ToggleRow({
  title,
  detail,
  checked,
  disabled,
  testID,
  onChange,
}: {
  readonly title: string;
  readonly detail?: string;
  readonly checked: boolean;
  readonly disabled: boolean;
  readonly testID: string;
  readonly onChange: (next: boolean) => void;
}) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text>{title}</Text>
        {detail !== undefined ? <Text>{detail}</Text> : null}
      </View>
      <NativeSwitch
        testID={testID}
        accessibilityLabel={title}
        value={checked}
        disabled={disabled}
        onValueChange={onChange}
      />
    </View>
  );
}

const ackTasks: Record<string, string> = {
  G2_BRIGHTNESS_TX: 'brightness', G2_AUTO_BRIGHTNESS_TX: 'brightness',
  G2_X_COORD_TX: 'display', G2_Y_COORD_TX: 'display', G2_APP_PAGE_TX: 'display',
  G2_HEADUP_TX: 'head', G2_HEADUP_CAL_TX: 'head',
  G2_SILENT_TX: 'wear', G2_WEAR_TX: 'wear',
  G2_SHORTCUT_GLASSES_TX: 'button', G2_SHORTCUT_RING_TX: 'button', G2_DOMINANT_HAND_TX: 'button',
  G2_UNIVERSE_TX: 'units', G2_MODULE_LANGUAGE_TX: 'units', G2_MODULE_AUTOCLOSE_TX: 'units',
};

export function SettingsScreen({ tab, presenter, actions }: SettingsScreenProps) {
  const settings = presenter.settings;
  const toggles = presenter.toggles;
  const enabled = presenter.g2Ready;
  const [brightnessText, setBrightnessText] = useState(String(settings.brightness ?? 50));
  const [headUpAngleText, setHeadUpAngleText] = useState(String(settings.headUpAngle ?? 30));
  const activeTask = useContext(ActiveTask);
  const ack = settings.lastAck;
  const showAck = activeTask === null || (ack && activeTask === `settings-${ackTasks[ack.label] ?? 'advanced'}`);
  const visibleErrors = presenter.errors.filter((error) =>
    !ack || !showAck || !(error.startsWith(ack.label + ':') || (ack.error && error.endsWith(ack.error))),
  );
  const [calibrationText, setCalibrationText] = useState(String(settings.headUpCalibration ?? 0));
  const [xText, setXText] = useState(String(settings.xCoordinate ?? 0));
  const [yText, setYText] = useState(String(settings.yCoordinate ?? 0));
  const [appPageText, setAppPageText] = useState(String(settings.appPage ?? 0));
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [reload, setReload] = useState(0);
  const settingsKey = JSON.stringify([presenter.deviceName, enabled, reload]);

  const runConfirmed = (): void => {
    if (confirmAction === 'quick') void actions.g2QuickRestart();
    if (confirmAction === 'factory') void actions.g2RestoreFactory();
    if (confirmAction === 'unpair') void actions.g2UnpairGlasses();
    setConfirmAction(null);
  };

  return (
    <AccessibleScrollView tab={tab}>
      <ScreenHeader tab={tab} />

      {visibleErrors.length > 0 ? (
        <PanelCard tone="amber" testID="settings-errors">
          <Text>Errors</Text>
          {visibleErrors.map((error, index) => (
            <StateText
              key={`${index}:${error}`}
              testID={`settings-error-${index}`}
              text={error}
              tone="warn"
            />
          ))}
        </PanelCard>
      ) : null}

      {!presenter.hasG2 ? (
        <PanelCard testID="settings-no-device-card">
          <Text>No devices connected</Text>
          <Text>
            Connect Even G2 in Gear → Devices to see settings.
          </Text>
        </PanelCard>
      ) : null}

      {presenter.feedback?.ok && (
        presenter.feedback.area === 'settings' ||
        ((activeTask === null || activeTask === 'settings-advanced') &&
          ['RING_INFO sent', 'G2 unpair command sent', 'R1 unpair requested'].includes(presenter.feedback.message))
      ) && !presenter.feedback.message.startsWith('G2_') ? (
        <StateText testID="settings-feedback-ok" text={presenter.feedback.message} tone="ok" />
      ) : null}

      {presenter.hasG2 ? (
        <PanelCard tone="mint" testID="settings-g2-card">
          {activeTask === null && <>
            <Text>Even G2 settings</Text>
            <Text>{presenter.deviceName ?? 'Unknown G2 device'}</Text>
            <StateText
              testID="settings-ready-state"
              text={
                presenter.pending
                  ? 'Awaiting device acknowledgement'
                  : presenter.g2Ready
                    ? 'Ready'
                    : 'Idle'
              }
              tone={presenter.g2Ready ? 'ok' : 'warn'}
            />
            {!enabled ? (
              <Text>
                Settings can be sent once authentication and the command channel are ready. Check
                authentication status in the Status tab.
              </Text>
            ) : null}
            <StateText testID="settings-battery" text={presenter.batteryText} tone="muted" />
            <StateText testID="settings-charging" text={presenter.chargingText} tone="muted" />
            <StateText testID="settings-firmware" text={presenter.firmwareText} tone="muted" />
          </>}
          {showAck && <StateText
            testID="settings-last-ack"
            text={presenter.lastAckText}
            tone={presenter.lastAckTone}
          />}

          <TaskSection title="Brightness" testID="settings-brightness">
            <Field
              label={`Brightness (2..100), current ${settings.brightness ?? '-'}`}
              value={brightnessText}
              onChangeText={setBrightnessText}
              testID="settings-brightness-input"
            />
            <ActionButton
              testID="action-settings-g2-set-brightness"
              label="Set brightness"
              text="Set brightness"
              tone="primary"
              disabled={!enabled}
              onPress={() => {
                void actions.g2SetBrightness(Number(brightnessText), null);
              }}
            />
            <ToggleRow
              title="Auto brightness"
              detail="Adjust to ambient light"
              checked={toggles.autoBrightness}
              disabled={!enabled}
              testID="action-settings-g2-set-auto-brightness"
              onChange={(next) => {
                void actions.g2SetAutoBrightness(next);
              }}
            />

          </TaskSection>
          <TaskSection title="Wear and silent mode" testID="settings-wear">
            <ToggleRow
              title="Silent mode"
              detail="Turns off notifications and vibration"
              checked={toggles.silentMode}
              disabled={!enabled}
              testID="action-settings-g2-set-silent-mode"
              onChange={(next) => {
                void actions.g2SetSilentMode(next);
              }}
            />
            <ToggleRow
              title="Wear detection"
              detail="Turns off the display and saves power when removed"
              checked={toggles.wearDetection}
              disabled={!enabled}
              testID="action-settings-g2-set-wear-detection"
              onChange={(next) => {
                void actions.g2SetWearDetection(next);
              }}
            />

          </TaskSection>
          <TaskSection title="Head gestures" testID="settings-head">
            <ToggleRow
              title="Head-up display"
              detail="Shows when you look up"
              checked={toggles.headUp}
              disabled={!enabled}
              testID="action-settings-g2-set-head-up"
              onChange={(next) => {
                void actions.g2SetHeadUp(next, null);
              }}
            />
            <Field
              label={`Head-up angle (0..60), current ${settings.headUpAngle ?? '-'}`}
              value={headUpAngleText}
              onChangeText={setHeadUpAngleText}
              testID="settings-headup-angle-input"
            />
            <ActionButton
              testID="settings-headup-angle-apply"
              label="Set head-up angle"
              text="Set head-up angle"
              disabled={!enabled}
              onPress={() => {
                void actions.g2SetHeadUp(null, Number(headUpAngleText));
              }}
            />
            <ToggleRow
              title="Head-up calibration mode"
              detail="Calibrates the current pose as the reference angle"
              checked={toggles.headUpCalibration}
              disabled={!enabled}
              testID="action-settings-g2-set-head-up-calibration"
              onChange={(next) => {
                void actions.g2SetHeadUpCalibration(next, null);
              }}
            />
            <Field
              label={`Calibration value (0..255), current ${settings.headUpCalibration ?? '-'}`}
              value={calibrationText}
              onChangeText={setCalibrationText}
              testID="settings-headup-calibration-input"
            />
            <ActionButton
              testID="settings-headup-calibration-apply"
              label="Apply head-up calibration value"
              text="Apply calibration"
              disabled={!enabled}
              onPress={() => {
                void actions.g2SetHeadUpCalibration(null, Number(calibrationText));
              }}
            />

          </TaskSection>
          <TaskSection title="Display position" testID="settings-display">
            <Field
              label={`X coordinate level (0..10), current ${settings.xCoordinate ?? '-'}`}
              value={xText}
              onChangeText={setXText}
              testID="settings-x-input"
            />
            <ActionButton
              testID="action-settings-g2-set-x-coordinate"
              label="Set X coordinate"
              text="Set X coordinate"
              disabled={!enabled}
              onPress={() => {
                void actions.g2SetXCoordinate(Number(xText));
              }}
            />
            <Field
              label={`Y coordinate level (0..10), current ${settings.yCoordinate ?? '-'}`}
              value={yText}
              onChangeText={setYText}
              testID="settings-y-input"
            />
            <ActionButton
              testID="action-settings-g2-set-y-coordinate"
              label="Set Y coordinate"
              text="Set Y coordinate"
              disabled={!enabled}
              onPress={() => {
                void actions.g2SetYCoordinate(Number(yText));
              }}
            />
            <Field
              label={`App page (0..10), current ${settings.appPage ?? '-'}`}
              value={appPageText}
              onChangeText={setAppPageText}
              testID="settings-app-page-input"
            />
            <ActionButton
              testID="action-settings-g2-set-app-page"
              label="Set app page"
              text="Set app page"
              disabled={!enabled}
              onPress={() => {
                void actions.g2SetAppPage(Number(appPageText));
              }}
            />

          </TaskSection>
          <TaskSection title="Button shortcuts" testID="settings-button">
            <Text>Right glasses button shortcut app</Text>
            {settings.shortcutGlassesApp !== null && !presenter.shortcutOptions.some(([code]) => code === settings.shortcutGlassesApp) ? (
              <Text>Current firmware code: {settings.shortcutGlassesApp}</Text>
            ) : null}
            <ButtonRow>
              {presenter.shortcutOptions.map(([value, label]) => (
                <ActionButton
                  key={`glasses-${value}`}
                  testID={
                    value === 1
                      ? 'action-settings-g2-set-shortcut-glasses'
                      : `settings-shortcut-glasses-${value}`
                  }
                  label={`Right glasses shortcut ${label}`}
                  text={label}
                  tone={settings.shortcutGlassesApp === value ? 'primary' : 'secondary'}
                  disabled={!enabled}
                  onPress={() => {
                    void actions.g2SetShortcutGlasses(value);
                  }}
                />
              ))}
            </ButtonRow>
            <Text>Ring button shortcut app</Text>
            {settings.shortcutRingApp !== null && !presenter.shortcutOptions.some(([code]) => code === settings.shortcutRingApp) ? (
              <Text>Current firmware code: {settings.shortcutRingApp}</Text>
            ) : null}
            <ButtonRow>
              {presenter.shortcutOptions.map(([value, label]) => (
                <ActionButton
                  key={`ring-${value}`}
                  testID={
                    value === 1
                      ? 'action-settings-g2-set-shortcut-ring'
                      : `settings-shortcut-ring-${value}`
                  }
                  label={`Ring shortcut ${label}`}
                  text={label}
                  tone={settings.shortcutRingApp === value ? 'primary' : 'secondary'}
                  disabled={!enabled}
                  onPress={() => {
                    void actions.g2SetShortcutRing(value, settings.shortcutRingDisplayOff);
                  }}
                />
              ))}
            </ButtonRow>
            <ToggleRow
              title="Turn off display when running shortcut"
              detail={settings.shortcutRingApp === null ? 'Select a ring shortcut app first' : undefined}
              checked={toggles.shortcutRingDisplayOff}
              disabled={!enabled || settings.shortcutRingApp === null}
              testID="settings-shortcut-ring-display-off"
              onChange={(next) => {
                if (settings.shortcutRingApp !== null) {
                  void actions.g2SetShortcutRing(settings.shortcutRingApp, next);
                }
              }}
            />
            <Text>Dominant hand</Text>
            {settings.dominantHand !== null && settings.dominantHand !== 0 && settings.dominantHand !== 1 ? (
              <Text>Current firmware code: {settings.dominantHand}</Text>
            ) : null}
            <ButtonRow>
              <ActionButton
                testID="settings-dominant-hand-left"
                label="Left hand"
                text="Left hand"
                tone={settings.dominantHand === 0 ? 'primary' : 'secondary'}
                disabled={!enabled}
                onPress={() => {
                  void actions.g2SetDominantHand(0);
                }}
              />
              <ActionButton
                testID="action-settings-g2-set-dominant-hand"
                label="Right hand"
                text="Right hand"
                tone={settings.dominantHand === 1 ? 'primary' : 'secondary'}
                disabled={!enabled}
                onPress={() => {
                  void actions.g2SetDominantHand(1);
                }}
              />
            </ButtonRow>

          </TaskSection>
          <TaskSection title="Language, units and formats" testID="settings-units">
            <UnitsEditor key={settingsKey} presenter={presenter} actions={actions} />
          </TaskSection>
          <TaskSection title="Advanced" testID="settings-advanced">
            <ManualLanguage key={settingsKey} presenter={presenter} actions={actions} />

            <ButtonRow>
              <ActionButton
                testID="action-settings-g2-refresh-config"
                label="Reload settings"
                text="Reload settings"
                disabled={!enabled}
                onPress={() => {
                  setReload((revision) => revision + 1);
                  void actions.g2RefreshConfig();
                }}
              />
              <ActionButton
                testID="action-settings-g2-send-ring-info"
                label="Send RING_INFO"
                text="Send ring information"
                disabled={!enabled}
                onPress={() => {
                  void actions.g2SendRingInfo();
                }}
              />
              <ActionButton
                testID="action-settings-g2-quick-restart"
                label="Quick restart"
                text="Quick restart"
                tone="danger"
                disabled={!enabled}
                onPress={() => setConfirmAction('quick')}
              />
            </ButtonRow>
            <Text accessibilityRole="header">Reset and unpair</Text>
            <Text>These actions can erase settings or disconnect a device. You will be asked to confirm.</Text>
            <ButtonRow>
              <ActionButton
                testID="action-settings-g2-restore-factory"
                label="Factory reset"
                text="Factory reset"
                tone="danger"
                disabled={!enabled}
                onPress={() => setConfirmAction('factory')}
              />
              <ActionButton
                testID="action-settings-g2-unpair-glasses"
                label="Unpair glasses"
                text="Unpair glasses"
                tone="danger"
                disabled={!enabled}
                onPress={() => setConfirmAction('unpair')}
              />
              <ActionButton
                testID="action-settings-ring-unpair"
                label="Unpair ring R1"
                text="Unpair R1"
                tone="danger"
                onPress={() => setConfirmAction('unpair-ring')}
              />
            </ButtonRow>
          </TaskSection>
        </PanelCard>
      ) : null}

      {confirmAction !== null ? (
        <PanelCard tone="amber" testID="settings-confirm-card">
          <Text>
            {confirmAction === 'quick'
              ? 'Quickly restart the glasses?'
              : confirmAction === 'factory'
                ? 'Run factory reset?'
                : confirmAction === 'unpair'
                  ? 'Unpair the glasses?'
                  : 'Unpair ring R1?'}
          </Text>
          <Text>
            {confirmAction === 'quick'
              ? 'Sends the DevCfg QuickRestart command.'
              : confirmAction === 'factory'
                ? "The glasses' user settings will be reset."
                : confirmAction === 'unpair'
                  ? 'Saved pairing information on the glasses will be deleted.'
                  : 'Disconnects R1 and unpairs R1 from G2.'}
          </Text>
          <ButtonRow>
            <ActionButton
              testID="settings-confirm-run"
              label="Confirm settings action"
              text="Run"
              tone="danger"
              onPress={() => {
                if (confirmAction === 'unpair-ring') {
                  void actions.ringUnpair();
                  setConfirmAction(null);
                } else {
                  runConfirmed();
                }
              }}
            />
            <ActionButton
              testID="settings-confirm-cancel"
              label="Cancel settings action"
              text="Cancel"
              onPress={() => setConfirmAction(null)}
            />
          </ButtonRow>
        </PanelCard>
      ) : null}
    </AccessibleScrollView>
  );
}
