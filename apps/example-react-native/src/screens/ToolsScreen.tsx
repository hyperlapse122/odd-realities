import { NativeText as Text, NativeField as TextInput, NativeSwitch } from './ui';
import { useState } from 'react';
import { Platform, View } from 'react-native';

import type { ToolsScreenProps } from '../features/tools/contract';

import { AccessibleScrollView, ActionButton, ButtonRow, TaskSection, PanelCard, ScreenHeader, StateText } from './ui';

type ConfirmAction = 'g2_factory' | 'g2_unpair' | 'g2_restart' | 'r1_unpair';

function Field({
  label,
  value,
  onChangeText,
  testID,
  multiline = false,
  keyboardType = 'default',
}: {
  readonly label: string;
  readonly value: string;
  readonly onChangeText: (text: string) => void;
  readonly testID: string;
  readonly multiline?: boolean;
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
        multiline={multiline}
        keyboardType={keyboardType}
        autoCapitalize="none"
        autoCorrect={false}
      />
    </View>
  );
}

function ToggleRow({
  label,
  detail,
  value,
  testID,
  disabled = false,
  onPress,
}: {
  readonly label: string;
  readonly detail?: string;
  readonly value: boolean;
  readonly testID: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <View style={{ width: '100%', flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 0, minWidth: 0 }}>
        <Text>{label}</Text>
        {detail !== undefined ? <Text>{detail}</Text> : null}
      </View>
      <NativeSwitch
        testID={testID}
        accessibilityLabel={label}
        value={value}
        disabled={disabled}
        onValueChange={onPress}
      />
    </View>
  );
}

function ErrorCard({ errors, testID }: { readonly errors: readonly string[]; readonly testID: string }) {
  if (errors.length === 0) return null;
  return (
    <PanelCard tone="amber" testID={testID}>
      <Text>Errors</Text>
      {errors.map((error, index) => (
        <StateText
          key={`${index}:${error}`}
          testID={`${testID}-item-${index}`}
          text={error}
          tone="warn"
        />
      ))}
    </PanelCard>
  );
}

export function ToolsScreen({ tab, presenter, actions }: ToolsScreenProps) {
  const [notifApp, setNotifApp] = useState('Messages');
  const [notifTitle, setNotifTitle] = useState('Sample notification');
  const [notifMessage, setNotifMessage] = useState(
    'This is a sample notification from Even Companion.',
  );
  const [translateInput, setTranslateInput] = useState('How is the weather today?');
  const [noteTitle, setNoteTitle] = useState('New note');
  const [noteBody, setNoteBody] = useState('');
  const [quickInput, setQuickInput] = useState('');
  const [textTitle, setTextTitle] = useState('Even Companion');
  const [textBody, setTextBody] = useState('Hello from the companion app.');
  const [whitelistId, setWhitelistId] = useState('');
  const [whitelistName, setWhitelistName] = useState('');
  const [weatherCity, setWeatherCity] = useState(presenter.weather.city);
  const [weatherTemp, setWeatherTemp] = useState(String(presenter.weather.tempC));
  const [weatherCondition, setWeatherCondition] = useState(presenter.weather.condition);
  const [weatherIcon, setWeatherIcon] = useState(String(presenter.weather.icon));
  const [eventTitle, setEventTitle] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [eventLocation, setEventLocation] = useState('');
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);

  const prefs = presenter.notificationPrefs;
  const setDuration = (durationSec: number): void => {
    void actions.updateNotificationPrefs({ durationSec });
  };

  const runConfirmed = (): void => {
    if (confirmAction === 'g2_factory') void actions.g2RestoreFactory();
    if (confirmAction === 'g2_unpair') void actions.g2UnpairGlasses();
    if (confirmAction === 'g2_restart') void actions.g2QuickRestart();
    if (confirmAction === 'r1_unpair') void actions.ringUnpair();
    setConfirmAction(null);
  };

  return (
    <AccessibleScrollView tab={tab}>
      <ScreenHeader tab={tab} />

      <ErrorCard errors={presenter.errors} testID="tools-errors" />
        {presenter.feedback !== null && presenter.feedback.ok ? (
          <StateText
            testID="tools-feedback-ok"
            text={presenter.feedback.message}
            tone="ok"
          />
        ) : null}
      <TaskSection testID="tools-notifications-card" title="Send a notification">
        <Text>
          {presenter.g2Ready ? 'G2 ready.' : 'Finish G2 pairing to show notifications on glasses.'}
        </Text>
        <Field label="App name" value={notifApp} onChangeText={setNotifApp} testID="tools-notif-app" />
        <Field label="Title" value={notifTitle} onChangeText={setNotifTitle} testID="tools-notif-title" />
        <Field
          label="Message"
          value={notifMessage}
          onChangeText={setNotifMessage}
          testID="tools-notif-message"
          multiline
        />
        <ActionButton
          testID="action-tools-send-sample-notification"
          label="Send sample notification"
          text="Send sample notification"
          tone="primary"
          onPress={() => {
            void actions.sendSampleNotification(notifApp, notifTitle, '', notifMessage);
          }}
        />
        <ButtonRow>
          <ActionButton
            testID="tools-quick-notif-delivery"
            label="Delivery notification"
            text="Delivery notification"
            onPress={() => {
              void actions.sendSampleNotification(
                'Delivery',
                'Shipment started',
                '',
                'Your order has started shipping.',
              );
            }}
          />
          <ActionButton
            testID="tools-quick-notif-kakao"
            label="KakaoTalk notification"
            text="KakaoTalk notification"
            onPress={() => {
              void actions.sendSampleNotification(
                'KakaoTalk',
                'Alex Kim',
                '',
                'Are you free this evening?',
              );
            }}
          />
          <ActionButton
            testID="tools-quick-notif-calendar"
            label="Calendar notification"
            text="Calendar notification"
            onPress={() => {
              void actions.sendSampleNotification(
                'Calendar',
                'Design review 10:00',
                '',
                'Starts at 10:00 in meeting room A.',
              );
            }}
          />
          <ActionButton
            testID="tools-quick-notif-weather"
            label="Weather notification"
            text="Weather notification"
            onPress={() => {
              void actions.sendSampleNotification(
                'Weather',
                'Clear today 22°C',
                '',
                'It will be cool this evening.',
              );
            }}
          />
        </ButtonRow>
      </TaskSection>

      <TaskSection title="Notification preferences" testID="tools-notification-settings-card">
        <ToggleRow
          label="Enable notifications"
          detail="When off, notifications are not sent to the glasses"
          value={prefs.enabled}
          testID="action-tools-update-notification-prefs"
          onPress={() => {
            void actions.updateNotificationPrefs({ enabled: !prefs.enabled });
          }}
        />
        <ToggleRow
          label="Auto-display G2 notifications"
          detail="Send official file notification"
          value={prefs.autoDisplay}
          testID="tools-pref-auto-display"
          onPress={() => {
            void actions.updateNotificationPrefs({ autoDisplay: !prefs.autoDisplay });
          }}
        />
        {Platform.OS === 'android' && <ToggleRow
          label="Do not disturb"
          detail="Follow the Android interruption filter while enabled"
          value={prefs.avoidDisturb}
          testID="tools-pref-avoid-disturb"
          onPress={() => {
            void actions.updateNotificationPrefs({ avoidDisturb: !prefs.avoidDisturb });
          }}
        />}
        <View>
          <View>
            <Text>Notification display time</Text>
            <Text>{prefs.durationSec}s (3..30)</Text>
          </View>
          <ButtonRow>
            <ActionButton
              testID="tools-pref-duration-minus"
              label="Decrease notification display time"
              text="−"
              disabled={prefs.durationSec <= 3}
              onPress={() => setDuration(Math.max(3, prefs.durationSec - 1))}
            />
            <ActionButton
              testID="tools-pref-duration-plus"
              label="Increase notification display time"
              text="+"
              disabled={prefs.durationSec >= 30}
              onPress={() => setDuration(Math.min(30, prefs.durationSec + 1))}
            />
          </ButtonRow>
        </View>
        {Platform.OS !== 'android' ? (
          <StateText testID="action-tools-is-notification-listener-enabled"
            text="Automatic forwarding from other apps is unavailable here. Send a sample notification to preview delivery." />
        ) : <>
          <ToggleRow
            label="Forward Android notifications to the glasses"
            detail="Android listener → G2 notification file (falls back to EvenHub on failure)"
            value={prefs.forwardIncoming}
            testID="tools-pref-forward-incoming"
            onPress={() => {
              void actions.updateNotificationPrefs({ forwardIncoming: !prefs.forwardIncoming });
            }}
          />
          <StateText
            testID="action-tools-is-notification-listener-enabled"
            text={presenter.listenerText}
            tone={presenter.listenerTone}
          />
          <StateText testID="tools-notification-permission" text={presenter.notificationPermissionText} tone="muted" />
          <StateText testID="tools-dnd-state" text={presenter.dndText} tone="muted" />
          <StateText testID="tools-notification-queue" text={presenter.notificationQueueText} tone="muted" />
          <ButtonRow>
            <ActionButton
              testID="tools-refresh-notification-access"
              label="Refresh notification access"
              text="Refresh access"
              onPress={() => {
                void actions.refreshNotificationAccess();
              }}
            />
            <ActionButton
              testID="tools-open-notification-access"
              label="Open notification access settings"
              text="Open access settings"
              onPress={() => {
                void actions.openNotificationAccessSettings();
              }}
            />
            <ActionButton
              testID="tools-request-notification-permission"
              label="Request notification permission"
              text="Request permission"
              onPress={() => {
                void actions.requestNotificationPermission();
              }}
            />
          </ButtonRow>
        </>}
      </TaskSection>

      <TaskSection title="Allowed apps" testID="tools-whitelist-card">
        <StateText testID="tools-whitelist-label" text={`Whitelist: ${presenter.whitelistLabel}`} tone="muted" />
        <StateText testID="tools-file-status" text={presenter.fileStatusText} tone="muted" />
        <StateText testID="tools-whitelist-crc" text={`Whitelist CRC: ${presenter.whitelistCrcText}`} tone="muted" />
        <ButtonRow>
          <ActionButton
            testID="tools-toggle-whitelist-disabled"
            label="Toggle whitelist disabled"
            text={presenter.whitelistDisabled ? 'Enable whitelist' : 'Disable whitelist'}
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2SetWhitelistDisabled(!presenter.whitelistDisabled);
            }}
          />
          <ActionButton
            testID="action-tools-g2-reset-whitelist-apps"
            label="Reset app whitelist"
            text="Reset app whitelist"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2ResetWhitelistApps();
            }}
          />
          <ActionButton
            testID="tools-push-notification-settings"
            label="Send notification settings and whitelist"
            text="Push settings + whitelist"
            tone="primary"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2PushNotificationSettings(true);
            }}
          />
          <ActionButton
            testID="tools-request-whitelist-info"
            label="Request whitelist info"
            text="Request whitelist info"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2PushNotificationSettings(false);
            }}
          />
        </ButtonRow>
        <Field
          label="Whitelist app ID"
          value={whitelistId}
          onChangeText={setWhitelistId}
          testID="tools-whitelist-id-input"
        />
        <Field
          label="Whitelist app name"
          value={whitelistName}
          onChangeText={setWhitelistName}
          testID="tools-whitelist-name-input"
        />
        <ActionButton
          testID="tools-whitelist-add"
          label="Add whitelist app"
          text="Add app"
          disabled={!presenter.g2Ready}
          onPress={() => {
            void actions.g2AddWhitelistApp(whitelistId, whitelistName);
            setWhitelistId('');
            setWhitelistName('');
          }}
        />
        <View testID="action-tools-g2-whitelist-apps">
          {presenter.whitelistApps.map((app) => (
            <View key={app.id}>
              <View>
                <Text>{app.name}</Text>
                <Text>{app.id}</Text>
              </View>
              <ActionButton
                testID={`tools-whitelist-remove-${app.id}`}
                label={`Remove ${app.name} from whitelist`}
                text="Remove"
                tone="danger"
                disabled={!presenter.g2Ready}
                onPress={() => {
                  void actions.g2RemoveWhitelistApp(app.id);
                }}
              />
            </View>
          ))}
        </View>
      </TaskSection>

      <TaskSection title="Recent notifications" testID="tools-recent-notifications-card">
        <Text>
          Recent notifications ({presenter.recentNotifications.length})
        </Text>
        {presenter.recentNotifications.length === 0 ? (
          <Text>No recent notifications sent.</Text>
        ) : (
          presenter.recentNotifications.map((entry, index) => (
            <View key={entry.id}>
              <View>
                <Text>
                  {entry.appName} · {entry.at}
                </Text>
                <Text>{entry.title.length > 0 ? entry.title : '(Untitled)'}</Text>
                <Text>{entry.message.slice(0, 90)}</Text>
              </View>
              <ActionButton
                testID={
                  index === 0
                    ? 'action-tools-dismiss-notification'
                    : `tools-dismiss-notification-${entry.id}`
                }
                label={`Dismiss notification ${entry.id}`}
                text="Dismiss"
                onPress={() => {
                  void actions.dismissNotification(entry.id);
                }}
              />
            </View>
          ))
        )}
        <ActionButton
          testID="action-tools-clear-recent-notifications"
          label="Clear notification list"
          text="Clear list"
          disabled={presenter.recentNotifications.length === 0}
          onPress={() => {
            void actions.clearRecentNotifications();
          }}
        />
      </TaskSection>

      <TaskSection title="Translation demo" testID="tools-translate-card">
        <Field
          label="Text to translate"
          value={translateInput}
          onChangeText={setTranslateInput}
          testID="tools-translate-input"
          multiline
        />
        <ButtonRow>
          <ActionButton
            testID="action-tools-mock-translate"
            label="Translate to English"
            text="→ English"
            onPress={() => {
              void actions.mockTranslate(translateInput, 'en');
            }}
          />
          <ActionButton
            testID="tools-translate-ja"
            label="Translate to Japanese"
            text="→ 日本語"
            onPress={() => {
              void actions.mockTranslate(translateInput, 'ja');
            }}
          />
          <ActionButton
            testID="tools-translate-ko"
            label="Translate to Korean"
            text="→ Korean"
            onPress={() => {
              void actions.mockTranslate(translateInput, 'ko');
            }}
          />
        </ButtonRow>
        {presenter.lastTranslation !== null ? (
          <>
            <StateText
              testID="tools-translation-result"
              text={`${presenter.lastTranslation.target.toUpperCase()}: ${presenter.lastTranslation.output}`}
              tone="muted"
            />
            <ActionButton
              testID="tools-translation-show-glasses"
              label="Show translation on glasses"
              text="Show on glasses"
              disabled={!presenter.g2Ready}
              onPress={() => {
                if (presenter.lastTranslation !== null) {
                  void actions.sendTextToGlasses(
                    `Translate (${presenter.lastTranslation.target})`,
                    presenter.lastTranslation.output,
                  );
                }
              }}
            />
          </>
        ) : null}
      </TaskSection>

      <TaskSection title="Notes demo" testID="tools-notes-card">
        <Field label="Note title" value={noteTitle} onChangeText={setNoteTitle} testID="tools-note-title" />
        <Field
          label="Note body"
          value={noteBody}
          onChangeText={setNoteBody}
          testID="tools-note-body"
          multiline
        />
        <ActionButton
          testID="action-tools-mock-add-note"
          label="Save note (mock)"
          text="Save note (mock)"
          tone="primary"
          onPress={() => {
            void actions.mockAddNote(noteTitle, noteBody);
            setNoteBody('');
          }}
        />
        {presenter.notes.map((note, index) => (
          <View key={note.id}>
            <View>
              <Text>{note.title}</Text>
              <Text>{note.body.slice(0, 80)}</Text>
            </View>
            <ButtonRow>
              <ActionButton
                testID={index === 0 ? 'action-tools-mock-show-note' : `tools-show-note-${note.id}`}
                label={`Show note ${note.title} on glasses`}
                text="Show"
                disabled={!presenter.g2Ready}
                onPress={() => {
                  void actions.mockShowNote(note.id);
                }}
              />
              <ActionButton
                testID={index === 0 ? 'action-tools-mock-delete-note' : `tools-delete-note-${note.id}`}
                label={`Delete note ${note.title}`}
                text="Delete"
                tone="danger"
                onPress={() => {
                  void actions.mockDeleteNote(note.id);
                }}
              />
            </ButtonRow>
          </View>
        ))}
      </TaskSection>

      <TaskSection title="Quick list demo" testID="tools-quicklist-card">
        <View>
          <View>
            <Field
              label="Add to-do"
              value={quickInput}
              onChangeText={setQuickInput}
              testID="tools-quick-input"
            />
          </View>
          <ActionButton
            testID="action-tools-mock-add-quick-item"
            label="Add quick list item"
            text="Add"
            onPress={() => {
              void actions.mockAddQuickItem(quickInput);
              if (quickInput.trim().length > 0) setQuickInput('');
            }}
          />
        </View>
        {presenter.quicklist.length === 0 ? (
          <Text>No to-dos.</Text>
        ) : (
          presenter.quicklist.map((item, index) => (
            <View key={item.id}>
              <ActionButton
                testID={
                  index === 0 ? 'action-tools-mock-toggle-quick-item' : `tools-toggle-quick-item-${item.id}`
                }
                label={`Toggle quick list item ${item.text}`}
                text={item.done ? 'Done' : 'Not done'}
                tone={item.done ? 'primary' : 'secondary'}
                onPress={() => {
                  void actions.mockToggleQuickItem(item.id);
                }}
              />
              <Text>
                {item.text}
              </Text>
            </View>
          ))
        )}
        <ActionButton
          testID="action-tools-mock-show-quicklist"
          label="Show quick list on glasses"
          text="Show quick list on glasses"
          disabled={!presenter.g2Ready}
          onPress={() => {
            void actions.mockShowQuicklist();
          }}
        />
      </TaskSection>

      <TaskSection title="Weather and calendar demo" testID="tools-briefing-card">
        <StateText
          testID="tools-weather-summary"
          text={`Weather: ${presenter.weather.city} · ${presenter.weather.condition} · ${presenter.weather.tempC}°C`}
          tone="muted"
        />
        <Field label="City" value={weatherCity} onChangeText={setWeatherCity} testID="tools-weather-city" />
        <Field
          label="Temperature °C"
          value={weatherTemp}
          onChangeText={setWeatherTemp}
          testID="tools-weather-temp"
          keyboardType="numeric"
        />
        <Field
          label="Condition"
          value={weatherCondition}
          onChangeText={setWeatherCondition}
          testID="tools-weather-condition"
        />
        <Field
          label="Weather icon code (advanced)"
          value={weatherIcon}
          onChangeText={setWeatherIcon}
          testID="tools-weather-icon"
          keyboardType="numeric"
        />
        <ActionButton
          testID="tools-set-weather"
          label="Save weather"
          text="Save weather"
          onPress={() => {
            void actions.setWeather({
              city: weatherCity,
              tempC: Number(weatherTemp),
              condition: weatherCondition,
              icon: Number(weatherIcon),
            });
          }}
        />
        {presenter.events.map((event, index) => (
          <View key={`${index}:${event.title}:${event.time}`}>
            <View>
              <Text>{event.time} · {event.title}</Text>
              <Text>{event.location}</Text>
            </View>
            <ActionButton
              testID={`tools-remove-event-${index}`}
              label={`Remove calendar event ${event.title}`}
              text="Remove"
              tone="danger"
              onPress={() => {
                void actions.removeCalendarEvent(index);
              }}
            />
          </View>
        ))}
        <Field label="Event title" value={eventTitle} onChangeText={setEventTitle} testID="tools-event-title" />
        <Field label="Event time" value={eventTime} onChangeText={setEventTime} testID="tools-event-time" />
        <Field
          label="Event location"
          value={eventLocation}
          onChangeText={setEventLocation}
          testID="tools-event-location"
        />
        <ActionButton
          testID="tools-add-event"
          label="Add calendar event"
          text="Add calendar event"
          onPress={() => {
            void actions.addCalendarEvent({
              title: eventTitle,
              time: eventTime,
              location: eventLocation,
            });
            setEventTitle('');
            setEventTime('');
            setEventLocation('');
          }}
        />
        <ButtonRow>
          <ActionButton
            testID="action-tools-mock-refresh-briefing"
            label="Refresh briefing (mock)"
            text="Refresh (mock)"
            onPress={() => {
              void actions.mockRefreshBriefing();
            }}
          />
          <ActionButton
            testID="action-tools-mock-show-briefing"
            label="Show briefing on glasses"
            text="Show briefing on glasses"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.mockShowBriefing();
            }}
          />
          <ActionButton
            testID="tools-reset-g2-screen"
            label="Reset G2 screen"
            text="Reset G2 screen"
            disabled={!presenter.evenHubCloseEnabled}
            onPress={() => {
              void actions.g2EvenHubClose();
            }}
          />
        </ButtonRow>
      </TaskSection>

      <TaskSection title="Send text" testID="tools-send-text-card">
        <Field label="Title" value={textTitle} onChangeText={setTextTitle} testID="tools-text-title" />
        <Field
          label="Body"
          value={textBody}
          onChangeText={setTextBody}
          testID="tools-text-body"
          multiline
        />
        <ActionButton
          testID="action-tools-send-text-to-glasses"
          label="Send text to glasses"
          text="Send text to glasses"
          tone="primary"
          disabled={!presenter.g2Ready}
          onPress={() => {
            void actions.sendTextToGlasses(textTitle, textBody);
          }}
        />
      </TaskSection>

      <TaskSection title="Transfer status" testID="tools-storage-card">
        <StateText testID="tools-storage-status" text={presenter.storageText} tone="muted" />

        <StateText
          testID="tools-image-status"
          text={`G2 image: ${presenter.imageStatusText}${presenter.imageTitle !== null ? ` (${presenter.imageTitle})` : ''}`}
          tone="muted"
        />
      </TaskSection>

      <TaskSection title="Developer bridge" testID="tools-bridge-card">
        <StateText testID="tools-bridge-state" text={presenter.bridgeText} tone="muted" />
        <StateText testID="tools-bridge-shared" text={presenter.bridgeSharedText} tone="muted" />
        {Platform.OS === 'ios' ? (
          <Text testID="tools-bridge-unavailable">The ADB BLE bridge needs Android. Use the emulator connection on iOS.</Text>
        ) : (
          <ButtonRow>
            <ActionButton
              testID="action-tools-start-ble-bridge"
              label="Start ADB BLE bridge"
              text="Start bridge"
              onPress={() => {
                void actions.startBleBridge();
              }}
            />
            <ActionButton
              testID="action-tools-stop-ble-bridge"
              label="Stop ADB BLE bridge"
              text="Stop bridge"
              onPress={() => {
                void actions.stopBleBridge();
              }}
            />
          </ButtonRow>
        )}
      </TaskSection>

      <TaskSection title="Pairing and reset" testID="tools-pairing-card">
        <StateText testID="tools-pairing-status" text={presenter.pairingStatusText} tone="muted" />
        <StateText
          testID="tools-binding-detail"
          text={presenter.bindingAvailable ? presenter.bindingDetail : `Binding unavailable: ${presenter.bindingDetail}`}
          tone={presenter.bindingAvailable ? 'ok' : 'muted'}
        />
        {presenter.offlinePairing.active && <StateText
          testID="tools-offline-pairing-status"
          text={presenter.offlinePairing.step}
          tone="default"
        />}
        <ButtonRow>
          <ActionButton
            testID="action-tools-start-offline-pairing"
            label="Start G2+R1 offline pairing"
            text="Start G2+R1 offline pairing"
            tone="primary"
            disabled={presenter.offlinePairing.active}
            onPress={() => {
              void actions.startOfflinePairing();
            }}
          />
          <ActionButton
            testID="action-tools-cancel-offline-pairing"
            label="Cancel offline pairing"
            text="Cancel offline pairing"
            disabled={!presenter.offlinePairing.active}
            onPress={() => {
              void actions.cancelOfflinePairing();
            }}
          />
        </ButtonRow>
        <Text>Even G2</Text>
        <ButtonRow>
          <ActionButton
            testID="action-tools-g2-send-ring-info"
            label="Send RING_INFO"
            text="Send RING_INFO"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2SendRingInfo();
            }}
          />
          <ActionButton
            testID="action-tools-g2-unpair-ring"
            label="Unpair R1 (G2)"
            text="Unpair R1 (G2)"
            tone="danger"
            disabled={!presenter.g2Ready}
            onPress={() => setConfirmAction('r1_unpair')}
          />
          <ActionButton
            testID="action-tools-g2-restore-factory"
            label="Factory reset"
            text="Factory reset"
            tone="danger"
            disabled={!presenter.g2Ready}
            onPress={() => setConfirmAction('g2_factory')}
          />
          <ActionButton
            testID="action-tools-g2-unpair-glasses"
            label="Unpair G2"
            text="Unpair G2"
            tone="danger"
            disabled={!presenter.g2Ready}
            onPress={() => setConfirmAction('g2_unpair')}
          />
        </ButtonRow>
        <ButtonRow>
          <ActionButton
            testID="action-tools-g2-retry-auth"
            label="Retry G2 auth"
            text="Retry G2 auth"
            disabled={!presenter.g2Connected}
            onPress={() => {
              void actions.g2RetryAuth();
            }}
          />
          <ActionButton
            testID="action-tools-g2-quick-restart"
            label="Quick restart"
            text="Quick restart"
            tone="danger"
            disabled={!presenter.g2Ready}
            onPress={() => setConfirmAction('g2_restart')}
          />
          <ActionButton
            testID="action-tools-disconnect-g2"
            label="Disconnect G2"
            text="Disconnect G2"
            disabled={!presenter.g2Connected}
            onPress={() => {
              void actions.disconnectG2();
            }}
          />
          <ActionButton
            testID="action-tools-g2-refresh-config"
            label="Reload settings"
            text="Reload settings"
            disabled={!presenter.g2Ready}
            onPress={() => {
              void actions.g2RefreshConfig();
            }}
          />
        </ButtonRow>
        <Text>Even R1</Text>
        <ButtonRow>
          <ActionButton
            testID="action-tools-ring-bind-to-glasses"
            label="Bind ring to G2"
            text="Bind ring to G2"
            disabled={!presenter.bindingAvailable}
            onPress={() => {
              void actions.ringBindToGlasses();
            }}
          />
          <ActionButton
            testID="action-tools-disconnect-r1"
            label="Disconnect R1 locally"
            text="Disconnect locally"
            disabled={!presenter.r1Connected}
            onPress={() => {
              void actions.disconnectR1();
            }}
          />
          <ActionButton
            testID="action-tools-ring-unpair"
            label="Unpair R1"
            text="Unpair R1"
            tone="danger"
            onPress={() => setConfirmAction('r1_unpair')}
          />
        </ButtonRow>
        <Text>
          R1 initial pairing completes in the app with Android SMP bonding + pairAuth + config/time/HRV,
          without the Even app, server, or internet. Unpairing clears the local connection, binding, and OS
          bonding, and sends UNPAIR to G2.
        </Text>
      </TaskSection>

      {confirmAction !== null ? (
        <PanelCard tone="amber" testID="tools-confirm-card">
          <Text>
            {confirmAction === 'g2_factory'
              ? 'Run G2 factory reset?'
              : confirmAction === 'g2_unpair'
                ? 'Unpair G2?'
                : confirmAction === 'g2_restart'
                  ? 'Quick restart G2?'
                  : 'Unpair R1?'}
          </Text>
          <Text>
            {confirmAction === 'g2_factory'
              ? 'The restore command resets glasses settings and pairing information.'
              : confirmAction === 'g2_unpair'
                ? 'Sends DevCfg UNPAIR(GLASSES).'
                : confirmAction === 'g2_restart'
                  ? 'Sends DevCfg QUICK_RESTART.'
                  : 'Disconnects R1 and unpairs R1 from G2.'}
          </Text>
          <ButtonRow>
            <ActionButton
              testID="tools-confirm-run"
              label="Confirm action"
              text="Run"
              tone="danger"
              onPress={runConfirmed}
            />
            <ActionButton
              testID="tools-confirm-cancel"
              label="Cancel confirmation"
              text="Cancel"
              onPress={() => setConfirmAction(null)}
            />
          </ButtonRow>
        </PanelCard>
      ) : null}
    </AccessibleScrollView>
  );
}
