# even-audio

Local Expo module that captures the phone microphone as 16 kHz mono S16LE PCM. It has no Kotlin-example counterpart; the Even AI owner uses it for optional phone capture, separate from the glasses LC3 stream.

## API

`evenAudio` from `index.ts` wraps the native module. Every call resolves to a typed result and never throws, except `stop()`, which throws only on a malformed native reply.

- `getPermission()` / `requestPermission()` resolve to `{ ok: true, permission: 'granted' | 'denied' | 'undetermined' }`.
- `start()` resolves to `{ ok: true }` or `{ ok: false, code, message }`.
- `stop()` resolves to `{ wasRunning }`. It is idempotent.
- `subscribe(listener)` delivers `{ type: 'pcm', sequence, pcm }` (100 ms, 3200 bytes) and `{ type: 'ended', code, message }`. After `ended` the native side has already released the recorder.

Error codes: `permission_denied`, `unavailable` (no module, no input, unsupported format, or a malformed native reply), `already_running`, and `interrupted` (audio session interruption, route change, read failure, or Android silencing the client).

## Native

- Android: `AudioRecord` (`VOICE_RECOGNITION`, 16 kHz mono PCM16) on a reader thread. The module manifest declares `RECORD_AUDIO`, and permission goes through Expo's permissions service. On Android 10+, an `AudioRecordingCallback` turns client silencing into `interrupted` instead of letting zeros through.
- iOS: `AVAudioEngine` input tap, converted with `AVAudioConverter` to 16 kHz mono Int16. The session is `playAndRecord` with `mixWithOthers`. `NSMicrophoneUsageDescription` comes from `app.json`; without it `requestPermission` returns `unavailable` instead of crashing.

One capture runs at a time. Stop, interruption, read failure, and module destroy each stop and release the recorder before reporting.
