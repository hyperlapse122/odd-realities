# Example navigation and action inventory

The 42 existing routes keep their URLs. Home opens connection setup, Talk, voice tools, lens delivery and device controls. Library details return to Library. Gear details return to Gear. Settings and Tools tasks return to their own menu. Connection setup dismisses to its caller. Gear adds `/more/diagnostics` for raw messages. Status shows recent event names without payloads.

The table maps the 154 action IDs in [the matrix](../e2e/action-matrix.mjs) using the [iOS driver](../e2e/ios/UITests/ActionMatrixUITests.swift). Each ID links a route to its expected UI or transport evidence in the matrix. Android release builds succeeded for both revisions. The device was busy, so no native screenshots were captured. A dash marks a route with no direct matrix action.

| Route | Matrix action IDs |
| --- | --- |
| `/` | – |
| `/ai` | `action-ai-g2-even-ai-set-voice-wake`<br>`action-ai-g2-even-ai-simulate-hey-even`<br>`action-ai-g2-even-ai-send-event`<br>`action-ai-g2-even-ai-home`<br>`action-ai-g2-even-ai-ask-mock`<br>`action-ai-g2-even-ai-send-agent-menu`<br>`action-ai-g2-even-ai-select-agent`<br>`action-ai-g2-even-ai-send-demo-skill`<br>`action-ai-g2-even-ai-skill-timeout`<br>`action-ai-g2-even-ai-confirm-skill`<br>`action-ai-g2-even-ai-cancel-skill`<br>`action-ai-g2-even-ai-suggestion-confirm`<br>`action-ai-g2-even-ai-request-history`<br>`action-ai-g2-even-ai-serve-local-history`<br>`action-ai-g2-audio-stop`<br>`action-ai-g2-audio-start`<br>`action-ai-g2-even-ai-exit`<br>`action-ai-g2-reset-mic-pcm` |
| `/apps` | – |
| `/more` | – |
| `/connection` | – |
| `/more/devices` | `action-devices-refresh-system-state`<br>`action-devices-required-permissions`<br>`action-devices-start-scan`<br>`action-devices-connect-g2`<br>`action-devices-connect-ring`<br>`action-devices-stop-scan`<br>`action-devices-start-offline-pairing`<br>`action-devices-cancel-offline-pairing` |
| `/more/status` | `action-dashboard-g2-retry-auth`<br>`action-dashboard-g2-send-time-sync`<br>`action-dashboard-disconnect-ring`<br>`action-dashboard-disconnect-g2` |
| `/more/settings` | – |
| `/more/tools` | – |
| `/more/console` | `action-console-g2-even-hub-show`<br>`action-console-g2-even-hub-update`<br>`action-console-g2-even-hub-close`<br>`action-console-g2-refresh-config`<br>`action-console-g2-send-heartbeat-now`<br>`action-console-g2-send-raw`<br>`action-console-ring-send-raw`<br>`action-console-ring-time-sync`<br>`action-console-ring-read-config`<br>`action-console-ring-start-hrv`<br>`action-console-ring-bind-to-glasses`<br>`action-console-clear-logs` |
| `/more/info` | – |
| `/more/tools/storage` | – |
| `/apps/translate` | `action-glassapps-g2-translate-control`<br>`action-glassapps-g2-translate-set-language-pair`<br>`action-glassapps-g2-translate-mode-switch`<br>`action-glassapps-g2-translate-send-result` |
| `/apps/note` | `action-glassapps-g2-note-simulate-list-request`<br>`action-glassapps-g2-note-simulate-detail-request`<br>`action-glassapps-g2-note-simulate-page-request`<br>`action-glassapps-g2-note-simulate-draft-save`<br>`action-glassapps-g2-note-refresh`<br>`action-glassapps-g2-note-close` |
| `/apps/quicklist` | `action-glassapps-g2-quicklist-sync`<br>`action-glassapps-g2-quicklist-add`<br>`action-glassapps-g2-quicklist-toggle` |
| `/apps/teleprompt` | `action-glassapps-g2-teleprompt-present`<br>`action-glassapps-g2-teleprompt-request-file-list`<br>`action-glassapps-g2-teleprompt-control` |
| `/apps/transcribe` | `action-glassapps-g2-transcribe-start`<br>`action-glassapps-g2-transcribe-control`<br>`action-glassapps-g2-transcribe-stop` |
| `/apps/conversate` | `action-glassapps-g2-conversate-start`<br>`action-glassapps-g2-conversate-control` |
| `/apps/navigation` | `action-glassapps-g2-navigation-start`<br>`action-glassapps-g2-navigation-recalc`<br>`action-glassapps-g2-navigation-switch-transport`<br>`action-glassapps-g2-navigation-arrive`<br>`action-glassapps-g2-navigation-stop` |
| `/apps/terminal` | `action-glassapps-g2-terminal-open-demo`<br>`action-glassapps-g2-terminal-ask`<br>`action-glassapps-g2-terminal-close` |
| `/apps/dashboard` | `action-glassapps-g2-push-dashboard-demo`<br>`action-glassapps-g2-push-health-snapshot`<br>`action-glassapps-g2-push-menu-info`<br>`action-glassapps-g2-request-sync-info`<br>`action-glassapps-g2-set-language-index`<br>`action-glassapps-g2-set-dashboard-auto-close`<br>`action-glassapps-g2-send-onboarding`<br>`action-glassapps-g2-request-dashboard-ext-info`<br>`action-glassapps-g2-dashboard-ext-set-pos`<br>`action-glassapps-g2-dashboard-ext-toggle-widget`<br>`action-glassapps-g2-dashboard-ext-move-widget`<br>`action-glassapps-g2-dashboard-ext-set-user-ext`<br>`action-glassapps-g2-preview-dashboard-ext-layout`<br>`action-glassapps-g2-upload-dashboard-ext-layout` |
| `/apps/image-hub` | `action-glassapps-g2-even-hub-show-sample-image`<br>`action-glassapps-g2-even-hub-rebuild-image`<br>`action-glassapps-g2-even-hub-set-imu`<br>`action-glassapps-g2-even-hub-show-menu`<br>`action-glassapps-g2-even-hub-show-bitmap` |
| `/apps/health-device` | `action-glassapps-g2-audio-report-start`<br>`action-glassapps-g2-audio-report-stop`<br>`action-glassapps-g2-simulate-audio-report-end`<br>`action-glassapps-g2-push-notification-settings`<br>`action-glassapps-g2-set-whitelist-disabled`<br>`action-glassapps-g2-retry-ring-bind`<br>`action-glassapps-r1-health-request-daily`<br>`action-glassapps-r1-health-heart-rate-test`<br>`action-glassapps-r1-health-heart-rate-stop`<br>`action-glassapps-r1-health-spo2-test`<br>`action-glassapps-r1-health-hrv-test`<br>`action-glassapps-r1-health-vivo-test`<br>`action-glassapps-r1-health-force-awake-sleep`<br>`action-glassapps-r1-health-sport-start`<br>`action-glassapps-r1-health-sport-stop`<br>`action-glassapps-r1-health-analyze-raw`<br>`action-glassapps-go-more-raw-export`<br>`action-glassapps-go-more-raw-clear`<br>`action-glassapps-go-more-ready-export`<br>`action-glassapps-ring-request-go-more-status`<br>`action-glassapps-ring-activate-go-more-local`<br>`action-glassapps-ring-send-offline-algo-key`<br>`action-glassapps-ring-set-go-more-pkey` |
| `/more/tools/notifications` | `action-tools-send-sample-notification` |
| `/more/tools/recent-notifications` | `action-tools-dismiss-notification`<br>`action-tools-clear-recent-notifications` |
| `/more/tools/notification-settings` | `action-tools-update-notification-prefs`<br>`action-tools-is-notification-listener-enabled` |
| `/more/tools/whitelist` | `action-tools-g2-reset-whitelist-apps`<br>`action-tools-g2-whitelist-apps` |
| `/more/tools/notes` | `action-tools-mock-add-note`<br>`action-tools-mock-show-note`<br>`action-tools-mock-delete-note` |
| `/more/tools/quicklist` | `action-tools-mock-add-quick-item`<br>`action-tools-mock-toggle-quick-item`<br>`action-tools-mock-show-quicklist` |
| `/more/tools/briefing` | `action-tools-mock-refresh-briefing`<br>`action-tools-mock-show-briefing` |
| `/more/tools/translate` | `action-tools-mock-translate` |
| `/more/tools/send-text` | `action-tools-send-text-to-glasses` |
| `/more/tools/bridge` | `action-tools-start-ble-bridge`<br>`action-tools-stop-ble-bridge` |
| `/more/settings/brightness` | `action-settings-g2-set-brightness`<br>`action-settings-g2-set-auto-brightness` |
| `/more/settings/wear` | `action-settings-g2-set-silent-mode`<br>`action-settings-g2-set-wear-detection` |
| `/more/settings/head` | `action-settings-g2-set-head-up`<br>`action-settings-g2-set-head-up-calibration` |
| `/more/settings/display` | `action-settings-g2-set-x-coordinate`<br>`action-settings-g2-set-y-coordinate`<br>`action-settings-g2-set-app-page` |
| `/more/settings/button` | `action-settings-g2-set-shortcut-glasses`<br>`action-settings-g2-set-shortcut-ring`<br>`action-settings-g2-set-dominant-hand` |
| `/more/settings/units` | `action-settings-g2-set-universe` |
| `/more/settings/advanced` | `action-settings-g2-send-ring-info`<br>`action-settings-ring-unpair`<br>`action-settings-g2-quick-restart`<br>`action-settings-g2-unpair-glasses`<br>`action-settings-g2-restore-factory` |
| `/more/tools/pairing` | `action-tools-g2-unpair-ring` |
| `/apps/firmware` | `action-glassapps-r1-firmware-update-latest`<br>`action-glassapps-g2-firmware-update-latest`<br>`action-glassapps-clear-ota-state` |
| `/more/diagnostics` | New route for connection details and raw traffic |

## Native screen boundaries

Home, Library and Gear share DestinationPage. Connection, Devices, Apps, Talk,
Settings, Tools, Status and Console use AccessibleScrollView. Both render the
same Expo UI Host, vertical ScrollView and Column on iOS and Android. Each
direct child gets the available width and reports its height through RNHostView.

Home and Library retain wrapping React Native columns for wide layouts.
Settings and Tools retain route filtering and field state. Talk, Devices,
Connection, Status and Console retain wrapping button rows and conditional
details. Apps retains lens previews. These subtrees use Yoga layout and their
existing controls own separate native hosts. Web and renderer tests use a
React Native scroll view. Those tests cannot verify native sizing, keyboard
avoidance or screen reader focus.

### iOS Release verification, 2026-12-23

The [154-action run](ios/full-matrix.tsv) with GPUI and original G2/R1 firmware
passed 132 actions. The driver verified the expected limitations for 18
emulator cases and four platform cases. No actions failed. The first run
left the keyboard over Note. After dismissing it with
Done, Refresh and Close both received acknowledgements.
The Duo run also applied all five formats and refreshed
the configuration from Console.
