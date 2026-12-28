# Even AI + LC3 feature owner

Owner paths:

- `apps/example-react-native/src/features/even-ai/**`
- `apps/example-react-native/src/screens/AIScreen.tsx`
- `apps/example-react-native/tests/features/even-ai/**`

The owner replaces the placeholder AI screen with protocol state, mock AI turns, local history, skill UI, agents, EvenHub audio control, and real LC3 RX decoding through the local `EvenLc3` native module. Phone microphone capture goes through the local `EvenAudio` module (`modules/even-audio`).

## Wiring contract (parent session/runtime)

Construct the owner with the shared link, the LC3 decoder, and the phone audio module:

```ts
import { evenAudio } from '../modules/even-audio';
import { evenLc3 } from '@hyperlapse122/odd-realities-lc3';
import { EvenAiOwner } from './features/even-ai';

const aiOwner = new EvenAiOwner(host, link, { decoder: evenLc3, audio: evenAudio });
```

The owner must be registered in the session owner list so the session calls:

- `aiOwner.cancelWaitersForRole(role, code, message)` whenever a role link is replaced, disconnected, or cancelled
- `aiOwner.cancelAllWaiters(code, message)` on session dispose

For each accepted G2 message, route `serviceId === G2Sid.UI_EVEN_AI (0x07)` and `serviceId === G2Sid.UI_EVENHUB (0xe0)` on `g2_r` to:

```ts
aiOwner.handleG2Message({ role, epoch, generation, link, message });
```

For left-lens raw notifications on `GATT_UUIDS.G2_RENDER_NOTIFY` (`00002760-08c2-11e1-9073-0e8ac72e6402`), route to:

```ts
aiOwner.handleG2RawNotification({ role: 'g2_l', epoch, generation, link, notification });
```

After the G2 right session is ready, call `await aiOwner.onG2Ready()` once per link generation. It sends the EvenAI CONFIG that enables the "Hey Even" wake word and streaming responses, idempotently per epoch/generation; `setVoiceWake` updates it explicitly. Firmware 2.5.0.14 refuses a codec wake while `EvenAIConfig.voiceSwitch` is 1, so wire value 0 means wake on and 1 means wake off.

Render the screen by building a presenter from the shared snapshot and the `features.ai` slot:

```ts
const aiState = featureState<EvenAiState>(snapshot, 'ai') ?? initialEvenAiState(evenLc3.isSupported(), evenAudio.isSupported());
const presenter = createAiScreenPresenter({
  snapshot,
  state: aiState,
  actions: aiOwner,
  decoderSupported: evenLc3.isSupported(),
});
return <AIScreen tab={tab} presenter={presenter} />;
```

`EvenAiOwner` implements `AiScreenActions` directly. The parent owns the screen-content swap, native builds, and wiring; this feature does not edit `App.tsx`, `screen-content`, session core, runtime, or evidence scripts.

## Published state

All state is published immutably through `withFeatureState(current, 'ai', next)`. The slot is present immediately after construction with idle/default values. `EvenAiState` contains:

- session: `sessionId`, `turnId`, `heartbeatCount`, `voiceEnabled`, `active`, `status`, `trigger`, `lastEvent`, `lastQuestion`, `lastAnswer`, `lastReplyTurnId`, `error`
- agents and skills: `agents`, `agentItems`, `currentAgent`, `skills`, `selectedSkill`, `skillEvent`, `lastSuggestionId`
- history: `historyRecords`, `historyStatus`, `historyPageInfo`, `lastHistoryRequestId`
- UI control: `busy` (one key per action family), `mic` (glasses LC3), `phoneMic` (phone microphone), `pageOpen`, `decoderAvailable`

No UI reads mutable owner internals. `owner.getMicStreamSnapshot()` is the module API for retained PCM ring bytes, ordered raw packet copies (204/205 metadata preserved), and the ring PCM SHA-256.

## Protocol ownership

- **Magic/session/sequence**: outgoing EvenAI/EvenHub packets allocate magic `1..255` and include session ID. UI wake/ask increments session `1..999`; device CTRL/HEARTBEAT/COMM_RSP session values are adopted. Agent switch waits match `requestId`, `direction`/request payload, and session (zero treated as unspecified). History requests use request ID + direction + session; page items/ends from stale/unknown request IDs are logged and ignored. Mic sequence gaps are counted and `0xCD` resync clears the sequence comparison.
- **Bounded waiters**: `ResponseWaiterSet` with `host.notificationTimeoutMs` bounds EvenHub create-page ack, AudioCtrCmd ack, agent switch response, and history PAGE_END. Timeouts and cancellations surface as state errors/status and clear busy flags; no fake device response is generated.
- **Cancellation/dispose**: new asks cancel the previous ask job; exit/disconnect/dispose abort wake/ask/heartbeat jobs and waiters; `g2_l` cancellation closes the LC3 decoder session while preserving PCM; `g2_r` cancellation/dispose resets page/audio state and owned waiters.
- **Logs**: semantic `SYS`/`RX` logs with bounded summaries; text-bearing G2 writes (ASK/REPLY/SKILL/HISTORY) are marked redacted and never log question/answer text.

## Actions and test IDs

Implemented actions (screen testIDs match `parity/actions.json`):

| Action | Screen testID |
| --- | --- |
| `ai.g2-audio-start` | `action-ai-g2-audio-start` |
| `ai.g2-audio-stop` | `action-ai-g2-audio-stop` |
| `ai.g2-even-ai-ask-mock` | `action-ai-g2-even-ai-ask-mock` |
| `ai.g2-even-ai-cancel-skill` | `action-ai-g2-even-ai-cancel-skill` |
| `ai.g2-even-ai-confirm-skill` | `action-ai-g2-even-ai-confirm-skill` |
| `ai.g2-even-ai-exit` | `action-ai-g2-even-ai-exit` |
| `ai.g2-even-ai-home` | `action-ai-g2-even-ai-home` |
| `ai.g2-even-ai-request-history` | `action-ai-g2-even-ai-request-history` |
| `ai.g2-even-ai-select-agent` | `action-ai-g2-even-ai-select-agent` (plus `-<agentId>` variants) |
| `ai.g2-even-ai-send-agent-menu` | `action-ai-g2-even-ai-send-agent-menu` |
| `ai.g2-even-ai-send-demo-skill` | `action-ai-g2-even-ai-send-demo-skill` (plus `-translate`, `-note`, `-calendar`, `-quicklist` variants) |
| `ai.g2-even-ai-send-event` | `action-ai-g2-even-ai-send-event` |
| `ai.g2-even-ai-serve-local-history` | `action-ai-g2-even-ai-serve-local-history` |
| `ai.g2-even-ai-set-voice-wake` | `action-ai-g2-even-ai-set-voice-wake` |
| `ai.g2-even-ai-simulate-hey-even` | `action-ai-g2-even-ai-simulate-hey-even` |
| `ai.g2-even-ai-skill-timeout` | `action-ai-g2-even-ai-skill-timeout` |
| `ai.g2-even-ai-suggestion-confirm` | `action-ai-g2-even-ai-suggestion-confirm` |
| `ai.g2-reset-mic-pcm` | `action-ai-g2-reset-mic-pcm` |

Additional history buttons use `action-ai-g2-even-ai-request-history-older` and `-newer`.

## Questions and history

The bundled app defaults to mock responses. With [host-local inference enabled](../../../README.md#local-ai-and-speech-on-an-emulator), typed questions go directly to `ai.answer`. During an active Even AI session, voice activity events delimit decoded G2 audio. At speech end, the owner passes that capture to `asr` and asks `ai` to answer the transcript. The phone recorder has a separate buffer and submits it only when you tap **Ask from phone recording**.

- `askMock` sends ASK, then ANALYSE, then one or more REPLY chunks (512-byte UTF-8 split, `cmdCnt`/`fTextEnd`/`turnId`/bigint IDs). In mock mode, answers come from the pure `MockBackend.aiAnswer` with explicit clock injection (`host.clock.date.now()` and `host.clock.timeZone.offsetMinutesAt`) — no hidden wall clock.
- Empty questions normalize to `Hello Even, what can you do?`.
- Local history seeds three mock conversations, records completed turns with bigint IDs, and serves PAGE_ITEM/PAGE_END pages for LATEST/OLDER/NEWER with anchor/topic/hasOlder/hasNewer. Incoming page items/ends are correlated to an in-flight request; deleteRecord/deleteTopic update records. Device PAGE_REQUEST is answered with the same local page format.

## LC3 microphone path and limits

- EvenHub `AudioCtrCmd` (Cmd=18) enables the left-lens stream through the existing shared EvenHub page/ack protocol. The owner waits for create-page ack and AudioCtrCmd ack; rejection (`AudioStat=0`) and timeouts surface errors. Audio stop sends `AudoFuncEn=0` and clears armed/streaming state.
- Raw left-lens packets (204 or 205 bytes; 200-byte wrapper packets are also accepted by the decoder module) use `G2MicCodec.parse` as the packet boundary, preserve the trailing 4/5 metadata bytes on raw packet records, and decode the first 200 bytes as five 40B LC3 frames through `EvenLc3` (`open`/`decodePacket`/`reset`/`close`). PCM is 16 kHz mono S16LE, 160 samples/320 bytes per frame, 1600 bytes/packet.
- `EvenMicStream` retains PCM in a 256 KiB ring and raw packets in a 64-entry ring, tracks counters/sequence drops/0xCD resets/last hex/decoder state/waveform, and exposes last-packet PCM SHA-256 plus snapshot ring SHA-256. Invalid lengths, missing native module, and native decode failures are surfaced without synthetic PCM; next valid packet can recover.
- `resetMicPcm` closes the decoder handle and clears PCM/raw outputs while keeping packet counters; the next packet reopens a fresh handle. `g2_l` reconnect closes the handle and preserves PCM; `g2_r` cancel/dispose resets stream state. No background capture: decoding only happens for received notifications.

## Physical vs simulated limitations

- Phone microphone capture is an addition: the Kotlin example has no phone capture (no `AudioRecord`, no `RECORD_AUDIO`); its only microphone is the glasses LC3 stream. `phoneMicStart` checks the permission, asks once when it is undetermined, and starts `EvenAudio` (16 kHz mono S16LE in 100 ms chunks). `phoneMicStop`, owner dispose, and a stop that lands while start is pending all release the native recorder. Failures and ends publish `phoneMic.error` with `permission_denied`, `unavailable`, `already_running`, or `interrupted`; capture never falls back to silent or recorded audio. Phone PCM lives in its own 256 KiB ring (`getPhoneMicPcm()`), apart from the glasses PCM in `getMicStreamSnapshot()`. Use the text field to ask a question without glasses audio. When the module is not linked, `capabilities.phoneMicrophone` is `{ available: false, reason }` and the screen shows that reason.
- Hardware G2 left-lens microphone streaming, "Hey Even" firmware wake-word behavior, and physical radio/audio fidelity are not exercised by host tests. Host fixture tests compile the real local liblc3 C bridge and decode supplied fixtures through the `EvenLc3` wrapper; LC3 is lossy and the resulting PCM is verified against the fixture's expected SHA-256 boundary.
- Emulator mic packets are encoded by the original lens firmware from injected audio, not from a physical microphone; invalid LC3 data fails honestly and is shown as a decode error. The screen labels backend, `executesFirmware`, `g2LeftMic`, and decoder capability so emulator and unsupported states are visible.
- Mock AI, agent names, and seeded history are local demo behavior, not a cloud AI/ASR service. Reply streaming uses protocol packets and real clock injection; no device response or physical audio is fabricated when acknowledgements, links, or native decoding are unavailable.
