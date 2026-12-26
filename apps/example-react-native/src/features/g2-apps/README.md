# G2 Apps feature (`features/g2-apps`)

Owns the G2 applications, local app engines, EvenHub/Dashboard extension flows, and the parity
action inventory for the Apps tab. The feature reads and writes the
`'g2-apps'` slot in `CompanionSnapshot.features` through `@hyperlapse122/odd-realities-react-native/session`, and uses the shared
`SessionHost`, `G2Link`, operation queue and response waiters. It does not own transport, session
lifecycle, native evidence, or the app root shell.

`src/screen-content.tsx` mounts the Apps tab with the session's owner and the delegated actions
from `src/features/apps-delegates.ts`:

```ts
const presenter = createG2AppsPresenter(session.featureOwners.apps, {
  external: createAppsDelegatedActions(session.featureOwners),
  externalState: appsDelegatedState(snapshot),
  pickEvenHubImage: pickGalleryImage,
});
<AppsScreen tab={tab} snapshot={snapshot} presenter={presenter} />
```

`G2AppsOwner` implements `G2FeatureOwner` (`handleG2Message`, `cancelWaitersForRole`,
`cancelAllWaiters`, `dispose`). Session integration should call
`owner.cancelWaitersForRole('g2_r', code, message)` when the right-lens link is replaced or
disconnected and `owner.dispose()` on teardown.

## Module layout

| File | Responsibility |
| --- | --- |
| `types.ts` | 12 section inventory, operation confirmation states (`local`/`write`/`ack`/`response`), full feature state and empty-state factory. |
| `actions.ts` | All 74 `glassapps` parity actions plus the 5 shared console actions used by this tab (79 total), with stable testIDs, labels, section, owner, wiring and constraints. |
| `local-engine.ts` | Deterministic offline app engine using injected `SessionClock` and locale: notes, quicklist, teleprompt scripts, translation/transcribe/conversate samples, health/menu/weather/calendar mock domain data, pagination keys and persistence boundary. |
| `packets.ts` | Protocol packet builders/parsers built on `@hyperlapse122/odd-realities-protocol` (`G2Package`, `ProtoWriter`, protocol proto classes). No codecs are reimplemented. |
| `png.ts` | Dependency-free PNG encoder/decoder, 4bpp EvenHub BMP decoder, image normalization/scaling, 4-tile page layout and grayscale preview data URI. |
| `owner.ts` | `G2AppsOwner`: all wired actions, `G2Link` writes, scoped waiter correlation, retries/timeouts/cancellation/reconnect/dispose, inbound dispatch, EvenHub image transfer, DashboardExt scripted upload, bounded inbound push buffer and redacted logs. |
| `presenter.ts` | Presentation adapter between `AppsScreen` sections and the owner; delegated actions and external summaries are injected explicitly. |
| `ui/sections/*.tsx` | Typed section components for each app family (no single giant screen); all action buttons pull labels/testIDs from `actions.ts`. |
| `ui/section-support.tsx` | Shared section primitives, readiness gating and external action notice. |
| `screens/AppsScreen.tsx` | Tab shell with 12 section chips and presenter/state/snapshot injection. |

## Wired actions (52, `owner: g2-apps`)

All use protocol packets, `G2Link` writes and scoped waiters where the protocol defines a response.
Where a legacy app is an intentional write-only stream (for example teleprompt start/page, mock
transcription, mock conversation, navigation start/ticks, terminal demo, dashboard/health/menu
pushes), state is marked `sent` with an explicit "no protocol ACK" detail and never `confirmed`.

| Section | Wired actions |
| --- | --- |
| Translate | `g2-translate-set-language-pair`, `g2-translate-control`, `g2-translate-mode-switch`, `g2-translate-send-result` (`ack` waiter on control/mode switch; mock results sent after OPEN or on demand). |
| Note | `g2-note-simulate-list-request`, `g2-note-simulate-detail-request`, `g2-note-simulate-page-request`, `g2-note-simulate-draft-save`, `g2-note-close`, `g2-note-refresh` (ACK waiter on close/refresh; local draft save + write-only commResp/list refresh). |
| Quicklist | `g2-quicklist-sync`, `g2-quicklist-add`, `g2-quicklist-toggle` (ACK waiter on full sync/add and item+commResp on toggle; local persistence updates first, failure is reported as sync failure without undoing local data). |
| Teleprompt | `g2-teleprompt-present`, `g2-teleprompt-request-file-list`, `g2-teleprompt-control` (control status ACK; heartbeat loop stopped on close/cancel/dispose). |
| Transcribe | `g2-transcribe-start`, `g2-transcribe-stop`, `g2-transcribe-control` (mock result stream for start; ACK waiter for control/stop). |
| Conversate | `g2-conversate-start`, `g2-conversate-control` (mock transcript/tag stream; ACK waiter for control). |
| Navigation | `g2-navigation-start`, `g2-navigation-stop`, `g2-navigation-arrive`, `g2-navigation-recalc`, `g2-navigation-switch-transport` (transport switch sent without ACK, as in Kotlin; tick loop writes basic info/compass/arrive and stops on stop/arrive/cancel/dispose; a start after an arrival waits until the glasses have closed the arrival page). |
| Terminal | `g2-terminal-open-demo`, `g2-terminal-ask`, `g2-terminal-close` (local demo answer stream; write-only protocol statuses documented as no ACK). The app waits for the glasses' display-state notify before it sends lines, answers new-session and session-switch requests from the glasses, and sends a heartbeat every 5 s while the terminal is open (see [communication](../../../../../knowledge/docs/protocols/communication.md)). |
| Dashboard | `g2-push-dashboard-demo`, `g2-push-health-snapshot`, `g2-push-menu-info`, `g2-request-sync-info`, `g2-set-language-index`, `g2-set-dashboard-auto-close`, `g2-send-onboarding`, `g2-dashboard-ext-set-pos`, `g2-dashboard-ext-toggle-widget`, `g2-dashboard-ext-move-widget`, `g2-dashboard-ext-set-user-ext`, `g2-request-dashboard-ext-info`, `g2-preview-dashboard-ext-layout`, `g2-upload-dashboard-ext-layout` (sync info response waiter; DashboardExt file info response + upgrade/fragment/update flow; pushes are write-only). |
| Image / EvenHub | `g2-even-hub-show-sample-image`, `g2-even-hub-show-bitmap`, `g2-even-hub-rebuild-image`, `g2-even-hub-set-imu`, `g2-even-hub-show-menu`, shared console `g2-even-hub-show` (text page) and `g2-even-hub-close` (ACK correlation on create/rebuild/fragment/text/shutdown/IMU/menu fields; image transfer requires ACK per 4096-byte fragment). |
| Health & device | `g2-audio-report-start`, `g2-audio-report-stop`, plus local-only `g2-simulate-audio-report-end` (AudioReport control response corrrelated on the audio waiter set; end notify simulated locally with explicit label). |
| Firmware | None wired in this owner; all three actions are delegated (see below). |

## Delegated, local-only, and hardware/OS-bound actions (27)

These actions are rendered with stable testIDs and accessibility labels in the section components.
The app injects every handler in `G2AppsExternalActions` from `src/features/apps-delegates.ts`; a
section without a handler shows its button disabled with a notice instead of claiming success.
On iOS hardware the Health section also shows why R1-to-G2 binding and notification forwarding are
unavailable (no MAC addresses, no notification listener API); the owners reject those calls with
the same reason.

| Action(s) | Owner | Binding / why not wired here |
| --- | --- | --- |
| `action.console.ring-time-sync`, `action.console.ring-read-config`, `action.console.ring-start-hrv` | `r1-session` | R1 session/link owner owns R1 writes; feature only receives relayed data. |
| `action.glassapps.ring-send-offline-algo-key`, `g2-retry-ring-bind` | `health-firmware` | The emulator uses modeled pairing and synthetic lens addresses, and waits for the R1 firmware acknowledgement. Hardware binding requires an Android OS bond and both lens MAC addresses. |
| `action.glassapps.go-more-ready-export`, `ring-activate-go-more-local`, `ring-request-go-more-status`, `go-more-raw-export`, `go-more-raw-clear`, `ring-set-go-more-pkey` | `health-firmware` | GoMore local state/RAW export and R1 pkey handling live in the health/firmware owner (using `@hyperlapse122/odd-realities-protocol` gomore modules); this feature has no GoMore account/cloud or raw R1 stream. |
| `action.glassapps.r1-health-request-daily`, `r1-health-analyze-raw`, `r1-health-heart-rate-test`, `r1-health-heart-rate-stop`, `r1-health-spo2-test`, `r1-health-hrv-test`, `r1-health-vivo-test`, `r1-health-force-awake-sleep`, `r1-health-sport-start`, `r1-health-sport-stop` | `health-firmware` | Require the R1 health test/measurement owner and physical R1 hardware responses; not G2 app packets. |
| `action.glassapps.g2-push-notification-settings`, `g2-set-whitelist-disabled` | `tools-settings` | Notification whitelist settings are owned by the tools/settings feature. Inbound notification whitelist events are still parsed and published in `fileService`. |
| `action.glassapps.g2-firmware-update-latest`, `r1-firmware-update-latest`, `clear-ota-state` | `health-firmware` | Firmware bundles are not bundled in this app; G2 EVENOTA (`2.5.1.12`) and R1 DFU (`2.5.1.0007`) execution on physical hardware is unverified. CoreBluetooth UUIDs also prevent MAC-addressed flows on iOS. |
| `action.glassapps.g2-simulate-audio-report-end` | `g2-apps` (local-only) | Explicit local simulation control, labelled "Glasses ended (simulated)"; not a hardware result. |

Additional platform bounds:

- **DashboardExt upload** requires G2 firmware `2.5.0.14` DashboardExt (`0x1F`). The action matrix
  checks the wire messages and app confirmation. Unit tests feed the raw fixtures in
  `tests/features/g2-apps/inbound-fixtures.ts`.
- **Gallery picker**: `gallery-picker.ts` opens the system photo picker (`expo-image-picker`), lets
  the OS decode any image format, scales it to the 576x256 lens box and re-encodes it as PNG
  (`expo-image-manipulator`), then hands it to `png.ts`. `screen-content.tsx` passes it to the
  presenter as `pickEvenHubImage`; cancelling the picker sends nothing.
- **Native phone execution**: `tests/app/app-integration.test.tsx` mounts the real App on the fake
  transport and presses Apps actions through to raw GATT writes. Physical G2/R1 behavior is not
  verified by these fixtures.

## Protocol, correlation, queues and logs

- Packets come from `@hyperlapse122/odd-realities-protocol` (services 0x01–0xE0, `EvenHubImage` 4bpp BMP tiles,
  `DashboardExtLayout`, `MockBackend`, etc.). No protocol codec is rebuilt.
- Waiters are scoped by `(role, epoch, generation, magic, kind, expected cmd/field/session/fragment)`.
  `ResponseWaiterSet` instances are separate for app, EvenHub, DashboardExt and AudioReport flows.
- A silent `G2Link` write completion never confirms an operation. Actions with protocol responses
  wait for the correlated ACK/response; malformed fields, wrong magic/command/session/fragment
  indices, explicit rejection codes and missing payload fields fail with typed error codes.
- Retryable errors (`timeout`, disconnected/replaced queue errors, transient DashboardExt upgrade or
  fragment rejection) retry within the action's attempt budget. Explicit protocol rejections and
  malformed ACKs do not retry. Cancellation settles waiters, clears timers/stream loops and marks
  pending operations `cancelled`.
- Each role uses `RoleOperationQueue` (max 3 pending); the fourth concurrent action fails with
  `operation_busy` and is reported through the session failure path.
- Inbound DashboardExt transmit-start/update-success pushes are buffered in a bounded buffer (16)
  and validated against the active upload; stale link/generation messages and bad-CRC messages are
  ignored and logged.
- Logs redact text/audio/EvenHub/token-like payloads: redacted entries carry `[redacted]` hex and
  summaries contain lengths/counts only, never note bodies, quicklist text, audio prompts, chat text
  or image bytes.
- EvenHub image transfer sends `createImagePage` then one `imageRawData` packet per 4bpp BMP
  fragment (max 4096 bytes), waits for the field-6 ACK code 4 per fragment, exposes progress and
  cancel/reconnect behavior, and produces a PNG preview data URI from the byte-exact encoder.
- Persistence boundary (`G2AppsPersistedDataV1`) allows only `version`, `notes` and `quicklist`.
  Session/device/auth/token/log/settings fields are rejected on load, unsupported objects are never
  overwritten with session data, text is control-character-sanitized and bounded, counts and total
  persisted bytes are capped, and note/quicklist ids remain 64-bit strings/wire bytes.

## Harness-only inbound raw fixtures

`tests/features/g2-apps/inbound-fixtures.ts` defines exact raw `G2Message.payload` bytes for the
inbound packets that unit tests feed to the feature. Feeding these fixtures proves feature behavior,
not firmware or hardware support. They cover:

- EvenHub ACKs/device events (`emulatorEvenHubAck`, create/fragment/rebuild/text/shutdown/heartbeat/
  IMU/menu startup/system exit/IMU event builders).
- DashboardExt command responses/pushes 0..7 and widget context response.
- AudioReport control response (field 5) and end notify (field 4).
- Health/sleep inbound packets via `HealthProto`.
- Glasses case field 3, R1 ring relay field 3, SyncInfo notify field 3.
- Note list request field 7 and comm response field 12.

Tests for this feature live in `apps/example-react-native/tests/features/g2-apps/`:

- `actions.test.ts` — 79/79 parity action coverage, unique stable testIDs, typed section rendering.
- `local-engine.test.ts` — pagination keys, 64-bit note/quicklist values, explicit clock/locale,
  persistence boundary and sanitization, malformed persisted payload rejection.
- `packets.test.ts` — packet bytes/structures, 64-bit timestamps, EvenHub image container/fragment
  fields, DashboardExt layout hash/fragments, service-id table.
- `png.test.ts` — 4bpp BMP decode, PNG encode/decode round trip, raw image normalization/scaling,
  page tiles and preview output bytes.
- `owner.test.ts` — ACK correlation, retry/timeout/rejection, malformed ACK, image fragment byte
  reassembly, cancellation/reconnect/dispose, DashboardExt scripted retry/error flow, audio sync,
  inbound note/health/case/ring parsing, bounded queue, redacted logs and emulator gap assertions.
- `test-host.ts` — minimal `SessionHost` test double with fixed clock, fake G2 link, responder hook
  and reconnect helper.

Run the feature suite and typecheck from the repo/worktree:

```bash
pnpm --filter @odd-realities/example typecheck
pnpm --filter @odd-realities/example exec vitest run tests/features/g2-apps
```

## Local speech and AI providers

Pass `providers: { mode: 'local', ai, asr }` to `createAppCompanionSession` to
use your on-device implementations of `LocalAiProvider` and `LocalAsrProvider`.
Use `providers: { mode: 'mock' }` for the deterministic demo. The bundled app
defaults to mock mode and ships without a model runtime.

Local Translate, Transcribe, and Conversate process a snapshot of the existing
G2 mic ring when the action runs. Capture decoded audio before running the
action. The ASR provider receives mono 16 kHz signed 16-bit little-endian PCM.
An empty ring reports an error. The ring holds up to eight seconds of audio.
