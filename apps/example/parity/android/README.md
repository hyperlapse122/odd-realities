# Android navigation checks

Pixel 6 AVD, Android 16 (API 36), 1080 × 2400 portrait, release builds. Captures compare two builds before the subsequent protocol and language picker update. The device was disconnected for the settings captures. They show navigation, not a successful settings write.

| Destination | Earlier build | Later build |
| --- | --- | --- |
| Home | Checked | Checked |
| Library | Checked | Checked |
| Gear | Checked | Checked |
| Device status | Checked | Checked |
| Settings | Checked | Checked |
| Units | Checked | Checked |

Also checked diagnostics, dark appearance with enlarged text and address entry. Text entry worked. The automation input method did not show a soft keyboard, so the capture cannot establish keyboard clearance.

## Session recovery

A continuous Android run on the virtual backend, since removed, sent ring information (#27401), displayed (#27486), updated (#27542) and closed (#27603) an Even Hub page, then refreshed the settings (#27660). The numbers are right-lens event sequence numbers. All 12 console actions passed in that session. The run used the pre-picker release. It does not establish the original cause of a delayed write on a physical phone.

## 2.5.1 settings follow-up

Language selection, dashboard timeout and connected settings show the revised release with the virtual G2 that has since been removed. Android selected Korean (8), Never (65365), brightness 37 and Imperial (1). The matrix checked the payloads. A separate Node run against Renode checked both ModuleConfig events, the five Universe fields (1, 1, 1, 2, 2) and settings refresh. This does not prove persistence on physical glasses.

[Action results](checks.tsv) keep the original Android run separate from the retries. A dash means the action was outside the selected set.

- Initial release with launch and Library navigation fixes. 125 passed, 28 failed and the permission prompt was unavailable on the bridge.
- Input retry on the settings release. The note passed. The last language option was below the popup viewport, blocking the remaining four actions. All four passed after scrolling within the popup.
- Batch retry. The other 26 initial failures passed, as did the transport switch. An additional OTA cancellation check tried to reconnect to an active bootloader. The first follow-up still failed when it relied on visible text to detect an active transfer.
- OTA retry. The runner checked active transfers in the virtual device state before reconnecting. Both transfers and cancellation passed together. The final assertions still require both disconnects and idle state.

The combined Android result is 153 distinct passes and one unsupported action across builds and runs. The Node column is a separate continuous 154-action run with the revised app.

Two additional Android iterations with a 100 ms notification delay passed all five steps each time. The sequence sent ring information, opened a page, updated it, closed it and refreshed settings. Notification delay does not simulate a stalled native write.

### Android 17 Release with GPUI, 2026-12-23

Run 3eeb3a9d on emulator-5558 exercised [154 actions](full-matrix.tsv).
135 passed, 18 verified emulator limitations and one verified a platform
limitation. No actions failed. Each row has a phone capture, a GPUI capture,
a lens frame and a device snapshot in the run output.

The old driver sent Back when Android reported an input session, even
when the keyboard window was hidden. This left the editor
before saving. Checking window visibility kept Note open.
The runs used different emulator profiles. The format selection
also passed against the original firmware.

The Android UIAutomator and iOS XCTest drivers exercise accessibility trees
and keyboard input. They do not verify spoken VoiceOver or TalkBack output,
or cover every appearance and text size.
