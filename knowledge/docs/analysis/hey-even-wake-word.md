# Even G2 `Hey Even` invocation path and wake word recognition accuracy improvement research

Related documents: [communication protocol](../protocols/communication.md), [firmware OTA](../protocols/firmware-ota.md), [rebuild guide](../implementation/rebuild-guide.md), [G2 2.5.0.14 firmware assets](../../specs/firmware/README.md), [open questions](../reference/open-questions.md).

This document verifies which chip and firmware handle `Hey Even` voice invocation in Even Realities G2 2.5.0.14 firmware, summarizes causes of missed invocations due to accent, pronunciation, and speaking habits, and presents accuracy improvement methods that can actually be verified. Because this environment has no physical-device microphone or GX8002 hardware, facts confirmed from firmware and app artifacts are distinguished from proposals based on public documents and papers. Physical-device false rejection rate (FRR) and false acceptance rate (FAR) have not been measured yet.

## Summary

- `Hey Even` detection runs not on the phone or cloud but on the **GX8002 low-power voice coprocessor** inside G2. G2 main firmware gates and debounces the detection result and forwards it, and the app can reject an invocation with its own state (`wakeup_rejected reason=input_owned`/`full_duplex_asr`). Sessions, ASR, and AI responses are handled by the app and server after the invocation is accepted.
- GX8002 `firmware/codec.bin` includes the NationalChip LVP (Low-Power Voice) and BunKws models. The 2.5.0.14 keyword table has two **major invocation words (major=1)**, `hey_even` and `hi_even`, with event IDs 100 and 101 and thresholds 567 and 460.
- Both keyword table values are the same in G2 builds from 2.0.1.14 to 2.5.0.14 confirmed in the public archive. Codec firmware builds and code changed several times, but keyword names, labels, thresholds, event IDs, and major values stayed the same. Whether the acoustic model weights changed overall requires separate verification.
- The only voice invocation setting the app can change is `EvenAIConfig.voiceSwitch` on or off. No BLE command or UI has been confirmed for thresholds, adding keywords, speaker adaptation, or pronunciation enrollment.
- Failed invocations are not only due to KWS model accent sensitivity. Main firmware input state, page transitions, BLE prompts, background start gates, codec UART invocation event query timeouts and retries, and app microphone stream and ASR input trimming are also failure points.
- Improvement priority is establishing a measurement baseline, retraining with real data containing accent and pronunciation variation and style-compensated synthetic data, multiple pronunciation keywords and per-keyword threshold tuning, front-end and microphone environment validation, personalized adaptation research, and product fallbacks such as manual invocation and continuous listening.

## 1. Analysis scope and evidence

The main analysis materials are the G2 2.5.0.14 EVENOTA bundle `bundle.bin` from the external firmware cache and the official app `com.even.sg` 2.5.0 blutter asm/strings. Firmware binaries remain Even Realities property and are not committed or redistributed here; download the bundle on demand from the pinned official URL after hash verification with `python3 knowledge/tools/update/fetch_firmware.py ensure --device g2`. Components were extracted from the bundle and `firmware/codec.bin` and `ota/s200_firmware_ota.bin` were inspected.

| Material | Identifier | Confirmed contents |
|---|---|---|
| G2 EVENOTA bundle | `bundle.bin`, 4,591,169 B, SHA-256 `f6a55cd1826634830cf054897c9e8dbfa56705054db7e71bafaef1af608b652e` | 6 components, `s200_v2.5.0.14` |
| G2 codec firmware | `firmware/codec.bin` typeId 4, 329,884 B, SHA-256 `e5991247f9119b3f18d79af71f38c7ec744b323adea8ae01853fe3debaa0d4eb` | GX8002 LVP/BunKws, `hey_even`/`hi_even` configuration |
| G2 main firmware | `ota/s200_firmware_ota.bin` typeId 0, 3,808,116 B, SHA-256 `9cdff7b287143c97ab47defa8f39a13b9aa5899c0b2847420770861d28ebffd9` | `codec.host` invocation control, invocation gates and debounce, BLE `WAKE_UP` |
| Reproducible extract | `$RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json`, 3,884 B, SHA-256 `28e06be628af8f72ed1011e4dde280544a4a76ad4ddd169f937a0a65c2c4fa32` | all component hashes, LVP build information, keyword offsets and values, marker offsets |
| Official app 2.5.0 | blutter `pp.txt`, asm, schema | `EvenAIConfig.voiceSwitch`, `EvenAIControl WAKE_UP`, session, ASR trimming, manual invocation |

All offsets in this document are **payload file offsets** of each component. The reproduction commands are as follows.

```bash
python3 knowledge/tools/update/fetch_firmware.py ensure --device g2
python3 knowledge/tools/analysis/inspect_g2_hey_even.py \
  $HOME/.cache/odd-realities/firmware/g2/2.5.0.14/bundle.bin \
  $RESEARCH_DIR/knowledge/specs/firmware/g2-hey-even.json
python3 knowledge/tools/update/verify_assets.py
```

## 2. G2 invocation path

### 2.1 Chip and firmware role split

The G2 EVENOTA bundle is divided into main firmware, codec firmware, BLE chip firmware, touch firmware, and charging case firmware. `Hey Even` keyword recognition runs not in the main component but in typeId 4 `firmware/codec.bin`.

- Codec firmware contains `[LVP]Low-Power Voice Preprocess`, `[LVP]Copyright (C) 2001-2020 NationalChip Co., Ltd`, the board model `grus_gx8002b_dev_1v`, and the build time `2026-11-16, 16:47:44`.
- `firmware/codec.bin` is an FWPK 0x0206 container split into 2 sections (offset `0x30` 38,236 B, offset `0x958c` 291,600 B). Main firmware contains `[codec.dfu]Codec version is different from package version, starting upgrade ...`, so it starts an upgrade if the codec component version in EVENOTA differs from the installed codec version.
- LVP is a low-power voice processing framework provided by the NationalChip GX8002 SDK. According to public SDK documentation, LVP performs noise reduction, wake word recognition, raw audio capture, playback, latency statistics, and dynamic frequency scaling on the MCU and NPU.
- Codec firmware contains strings such as `[LVP_KWS ]Kws Use:%d ms`, `[LVP_MAX_DECODE]`, `[ST]bunkws threshold_offset`, and `[ST] Kws:%s[%d],th:%d,S:%d,D:%d`. `bunkws` matches the name of NationalChip's public BunKws keyword training and deployment pipeline.
- Codec firmware contains the names `hey_even` and `hi_even`, the sample app output strings `wake up hey even` and `wake up hi even`, and the UART command strings `voice event query`, `open vad reporting`, `close vad reporting`, and `switch wakeup cmd`.
- Main firmware contains GX8002 host driver strings. `gx8002_host_init`, `GX8002_SwitchWakeupMode`, `GX8002_DMICCtrl`, `GX8002_QueryMicState`, `GX8002_SwitchBFMode`, `gx8002_wake_start`, `gx8002_wake_send_query`, `gx8002_wake_process_rx`, `gx8002_wake_on_timeout`, `codec wakeup: count %u -> %u, word=0x%02X`, and others are confirmed.

Therefore the invocation behavior can be summarized as a structure where "G2 main firmware puts GX8002 in wake mode, GX8002 detects locally with LVP/BunKws, and main firmware reads the detection result over UART and sends a BLE event." The exact byte format of UART messages between codec and main has not been fully decoded and is confirmed only through logs, function names, and strings.

### 2.2 Activation and settings

The official app sends `EvenAIDataPackage` `CONFIG` (commandId 10, field 13 `EvenAIConfig`) to G2. The schema fields are `voiceSwitch=1, streamSpeed=2, errorCode=3, duplexMode=4, streamEnable=5, autoExitTimeoutS=6`. The official app's Even AI settings screen has a `voice_wake_up` item, and the internal settings key is `even_ai.settings.switch.hey_even`. Turning the toggle on makes `AIAgentContext.synchronizeDeviceSettings()` synchronize `EvenAIConfig`.

Main firmware gates voice invocation with the `voice_switch` value. The string `[service.evenAI]warn: can not wake evenai, source = %d, product_mode = %d, ota_status = %d, voice_switch = %d` shows this gate. The same firmware has `GX8002_SwitchWakeupMode`, `SwitchWakeupMode attempt %d failed`, `SwitchWakeupMode success`, and `Wakeup mode switch status: 0x%02X`, and this command appears to turn GX8002 wake mode on and off. The exact meaning of the command payload and response codes has not been confirmed yet.

The app UI text is `Say "Hey Even" to activate. Using this feature may increase battery usage.` Turning on voice invocation makes GX8002 keep monitoring in low-power wake mode, which increases battery consumption, showing that accuracy tuning and battery cost trade off against each other.

The only value adjustable from BLE and the app is this `voiceSwitch`. The 2.5.0 app EvenAI protocol and schema have no fields for keyword sensitivity, threshold, pronunciation enrollment, speaker model, or per-language keyword switching. The app's `Speech language` setting is the language used for ASR after invocation and is no basis for changing the local KWS model.

### 2.3 Detection and main firmware event handling

GX8002 detects `hey_even` and `hi_even` with the LVP/BunKws model in codec firmware. When detected, the codec updates its internal invocation counter and last keyword value, and main firmware queries this over UART `voice event query`. The codec log strings are `Query cmd: 0x%x, count = %u, last_kws = %u` and `Wakeup detected: count = %u, last_kws = %u`.

Main firmware processes the invocation result as follows.

- It manages the query timer and retries with `gx8002_wake_start`, `gx8002_wake_send_query`, `gx8002_wake_process_rx`, and `gx8002_wake_on_timeout`.
- When a response arrives, it logs `codec wakeup: count %u -> %u, word=0x%02X`. `wake count unchanged`, `wake query timeout, retry %u`, `wake: drop unexpected data`, `wake: interrupted by codec command`, and `drop late wake query response` are exception paths.
- Before accepting an invocation, the main firmware `SVC_EvenAIWakeup` related handling path checks state. The following logs are confirmed.
  - `ignore wakeup source=%u while EvenAI input is active, visual_state=%u`
  - `ignore EvenAI wakeup source=%u during page exit, context=%u`
  - `ignore EvenAI wakeup during background startup`
  - `ignore wake while BLE disconnect prompt is active`
  - `ignore synchronized wake while BLE disconnect prompt is active`
  - `[thread.audio]input event check failed, ignore voice wakeup`
- Duplicate or consecutive invocations are suppressed by `[service.evenAI]evenai wake up debounced`.
- When accepted, it displays `Even AI wake up, showing listening text` and G2 sends `EvenAIControl WAKE_UP` over BLE. The app trigger source enum is `1=VOICE, 2=LONG_PRESS, 3=MENU`, and voice invocation is the `VOICE` path.
- Main firmware also has a separate manual invocation path. There is the string `launch evenai via manual wake up (dev %d)` and the long press/menu trigger source in `EvenAIControl`. According to official support documentation, from 2.4.0 you can invoke by long-pressing the TouchPad at the end of the glasses temple, and there is also a path to select Even AI from the menu. On R1 from 2.3.2 or later, `Wake Even AI` must be assigned to long press through gesture customization; by default it works when Dashboard is active or the glasses screen is off. If another function is running, R1 long press performs that function's default action.

`VAD_INFO` is a different path from wake word detection. The codec reports speech start and end with `recv vad status = %d` and `open vad reporting`/`close vad reporting`, and main firmware delivers this to the app as G2 `EvenAIVADInfo`. KWS handles wake word recognition, and VAD handles speech segment detection of the question after invocation.

### 2.4 App session and ASR

When an invocation is accepted, the app's `AIAgentContext` transitions to `WakeUpState` and prepares an ASR session. The app uses an EvenHub page and `AudioCtl` to use the G2 microphone, receives LC3 packets from the left lens microphone stream, and decodes them to PCM.

If the glasses microphone is already on at invocation time, the app trims the wake word segment from the start of ASR input. The default for `EvenAiWakeWordAudioTrimConfig` is 200 ms and can be set from 0 to 2000 ms; 0 disables it. The settings key is `debug_even_ai_wake_word_trim_duration_ms` and the debug UI text is "Wake-word prefix trimming". This trimming is post-processing to keep "Hey Even" out of ASR after invocation, not wake word recognition itself.

The app flow is receiving `WAKE_UP`, starting the session, microphone stream, sending the ASR result as `ASK_INFO`, displaying `ANALYSE_INFO`, and streaming `REPLY_INFO`. When app continuous listening (`allow_follow_up_questions`) is enabled, the user can continue asking after the answer without saying `Hey Even` again. The official app's `Speech language` setting selects the ASR language.

The official app has `/v2/g/hotword/create`, `delete`, `get`, `get_batch`, `list`, `update`, and the Soniox `PersonalHotword` family code. These are ASR transcription accuracy hotword dictionaries for names and terms and are a different feature from the `Hey Even` wake word model. Frequent missed wake words cannot be solved with a hotword dictionary.

### 2.5 Invocation path summary

```
User says "Hey Even"
  -> G2 microphones x4
  -> GX8002 codec: LVP preprocessing + BunKws KWS model (hey_even / hi_even)
  -> UART voice event query: count increments, last_kws (word ID) returned
  -> G2 main: gate check and debounce, then sends EvenAIControl WAKE_UP (voice)
  -> Even app: WakeUpState, starts microphone stream/ASR session, 200 ms default trim
  -> G2 VAD: reports speech start/end
  -> app: ASK_INFO -> ANALYSE_INFO -> REPLY_INFO
```

## 3. Firmware KWS model configuration

### 3.1 Keyword table

The `hey_even` and `hi_even` entries in `firmware/codec.bin` are at offsets `0x1954c` and `0x195a4` in 2.5.0.14, with an entry stride of 88 bytes (0x58). The `VUI_KWS_PARAM` format in NationalChip public documentation is `keyword, label array, label length, sensitivity threshold, event ID, major` order. Compared with this format, the extracted values are as follows.

| Keyword | Offset | 16-bit values that look like labels | Label length | Threshold | Event ID | Major |
|---|---|---|---|---|---|---|
| `hey_even` | `0x1954c` | 54, 54 | 2 | 567 | 100 | 1 |
| `hi_even` | `0x195a4` | 54, 54 | 2 | 460 | 101 | 1 |

Both entries have major=1. NationalChip documentation describes major=1 as marking the main wake word, so `hey_even` and `hi_even` are both deployed as wake word candidates. Since the UI shows only `Hey Even`, `hi_even` appears to be an auxiliary wake word to catch pronunciation variation, but this is an inference because no design document exists on why Even added it.

Whether `word` in the main firmware log `codec wakeup: ... word=0x%02X` is the event ID (100/101) or the keyword ordinal (0/1), and whether main firmware handles both keywords as the same invocation, must be confirmed with physical-device logs. Given that both entries have major=1, both are inferred to generate invocations.

### 3.2 Build version comparison

G2 `firmware_codec.bin` was compared by version in the public firmware archive (`AM-Guru/evenRealities-webflasher`, commit `946d619ddd25633956f41ffcfd81289a6746a8e8`). The table below groups only distinct codec builds, and in every G2 version included in each group both keywords had the same name, label, length, threshold, event ID, and major value.

| First 12 chars of codec SHA-256 | Included G2 versions | LVP build date |
|---|---|---|
| `1c1462aff542` | 2.0.1.14, 2.0.3.20, 2.0.5.12, 2.0.6.14, 2.0.7.16 | 2025-11-25 |
| `2efc87460484` | 2.0.8.20 | 2026-03-05 |
| `45168da412f0` | 2.0.9.20 | 2026-03-18 |
| `b06dfef7faa2` | 2.1.1.8, 2.1.1.12, 2.2.0.24, 2.2.4.34, 2.2.6.10, 2.2.7.14, 2.2.8.4, 2.2.9.22, 2.2.10.10, 2.3.0.24, 2.3.2.14 | 2026-03-26 |
| `a85dd9988c13` | 2.4.0.24 | 2026-10-14 |
| `657e349272a7` | 2.4.1.4 | 2026-10-22 |
| `e5991247f911` | 2.5.0.14 | 2026-11-16 |

From 2.0.8.20, the sample app output strings `wake up hey even` and `wake up hi even` also appear. This table is evidence that the keyword configuration stayed the same at least from 2.0.1.14 to 2.5.0.14. It does not mean all acoustic model weights are byte-identical, nor that per-keyword thresholds and event IDs were never newly tuned.

### 3.3 Model preprocessing and limitations

Codec firmware contains LVP preprocessing mode strings. Single-mic IMCRA noise reduction, dual-mic GSC beamforming, DRC, VAD, `No noise reduction`, and `ORIGIN_MIC` mode are visible. Main firmware has `GX8002_SwitchBFMode`, `SVC_SwitchBFMode`, `GX8002_SetMicGain`, and `GX8002_MicDelay1Bit`, so the host controls beamforming mode and microphone gain. Which beamforming angle and gain values are actually used in wake mode is not confirmed from log strings alone.

This structure creates both advantages and limitations. Fast wake word candidate detection on the local NPU means KWS computation itself works without an internet connection and uses low power. However final invocation acceptance can depend on gates such as BLE disconnect prompts in main firmware and on app state (for example `wakeup_rejected reason=input_owned`, `reason=full_duplex_asr`), and ASR and AI responses after invocation require the phone and server. In addition, keyword configuration is fixed in codec firmware, and there is no app interface to adjust threshold, pronunciation, or speaker. To reflect new accent data, the codec firmware model and keyword table must be rebuilt and distributed as EVENOTA components.

## 4. How accent and pronunciation differences lead to failures

### 4.1 KWS model and pronunciation variation

The fixed `hey_even`/`hi_even` two keywords and fixed thresholds are matched to a particular pronunciation distribution. English wake words such as `/heɪ ˈiːvən/` produce many variations depending on the speaker's native language and accent.

- The /eɪ/ in `Hey` may be realized close to the monophthong /e/ or /aɪ/, or the first vowel of `Even` may be lengthened or weakened.
- In connected speech, a y-like glide may appear between /eɪ/ and /iː/, making `Hey Even` sound like `Hey Yeven`.
- Some speakers realize /v/ as bilabial /b/ or a non-fricative sound, or the final /ən/ nearly disappears.
- Different word stress and sentence intonation change pitch, duration, and energy distribution even for the same phoneme sequence. Non-native English speakers show larger rhythm and vowel length differences.

A Japanese user review observes that a flat Japanese-style pronunciation (something like "hey, ee-vun") responds well but exaggerated English-like pronunciation overshoots. This is one speaker's experience and cannot be generalized, but it is a useful example that a fixed model may be sensitive to certain pronunciation habits.

Current firmware has no user pronunciation enrollment, speaker embedding, adaptive learning, or pronunciation dictionary addition. `hi_even` appears to be a means of additionally covering one variation distinct from `Hey Even`.

### 4.2 Threshold and false acceptance tradeoff

The thresholds differ between the two keywords, `hey_even` 567 and `hi_even` 460. NationalChip documentation explains that sensitivity can be adjusted by lowering or raising the threshold. In general, lowering the threshold accepts more utterances as invocations, reducing misses (FRR) and increasing false accepts (FAR). Which direction is favorable for `Hey Even` cannot be decided without the actual score distribution and false acceptance logs.

The fact that thresholds differ per keyword means there was room for separate tuning, but adjusting thresholds may increase `hi_even` false accepts, and since both keywords merge into the same invocation event, per-keyword acceptance policy must also be reviewed.

### 4.3 Microphone, preprocessing, wearing conditions

G2 has 4 microphones, and the codec combines single-mic IMCRA, dual-mic GSC beamforming, and DRC. Firmware strings show that dual-mic mode exists, but which combination of the 4 microphone channels is used for `hey_even` invocation has not been confirmed yet. The following factors may affect wake word recognition.

- Glasses wearing position, temple angle, head size, physical occlusion such as mask, hat, or windbreaker
- Wind, traffic, TV/music/surrounding conversation, continuous noise such as air conditioning
- Difference between the installed beamforming angle and the actual mouth position
- Whether microphone gain and DRC overly suppress low-energy cues such as weak /h/, /v/, and final /ən/
- Microphone cover contamination and glasses temple contact state

This area cannot be solved by the model alone. Actual measurement comparison is needed on whether LVP dual-mic GSC mode is favorable for speakers with different accents, and under which conditions it is better than single-mic IMCRA mode.

### 4.4 Post-invocation failures and system gates

Phenomena users feel as "the invocation does not work" also have paths other than KWS misses.

| Stage | Failure mechanism | Current available mitigation | Evidence |
|---|---|---|---|
| Wake word detection | Fixed model scores accent and pronunciation variation low | Only the `hi_even` auxiliary keyword exists | codec keyword table |
| Codec invocation query | UART query timeout/retry, late responses discarded, count unchanged | main firmware retry/debounce | `wake query timeout`, `wake count unchanged`, `drop late wake query response` |
| Main firmware gates | invocation ignored while EvenAI input is active, during page exit, during background startup, during BLE disconnect prompt, or when input event check fails | speak again after the state ends or use manual invocation | `ignore wakeup source`, `ignore EvenAI wakeup`, `ignore wake while` |
| Duplicate invocation | ignored within the debounce window of the previous invocation | retry after a short wait | `evenai wake up debounced` |
| App session | microphone stream/EvenHub page/ASR session preparation fails after invocation | app log and state check needed | `AudioCtl`, EvenHub page, `WakeUpState` |
| ASR input | 200 ms default trim after invocation may cut the first syllable | adjust trim through debug settings | `WakeWordAudioTrimmer`, `debug_even_ai_wake_word_trim_duration_ms` |
| Speech recognition | `Speech language` mismatch, noise, fast speech | change language setting, move to a quiet place | official support documents, app strings |

As the table shows, attributing invocation failure only to KWS sets the wrong improvement priorities. Measurement is needed first to distinguish at which stage the failure occurred.

### 4.5 Available mitigations in the current app

With stock firmware and the official app, accent problems cannot be fundamentally solved. Instead, situations where the user cannot remember the wake word or the pronunciation does not fit can be reduced.

- On 2.4.0 and later, long-press the TouchPad at the end of the glasses temple to invoke Even AI. On R1 from 2.3.2 or later, `Wake Even AI` must be assigned as the long-press gesture; it works when Dashboard is active or the screen is off, and while another function is running that function's default long press takes priority. There is also a path to select Even AI from the menu and invoke it with a single tap.
- With continuous listening enabled, there is no need to repeat `Hey Even` for follow-up questions after one invocation.
- Turning off voice invocation reduces battery consumption and false accepts and allows manual invocation only.
- Voice invocation does not work in Silent Mode. Official support documentation states this.
- Official support documentation guides troubleshooting order: enable voice invocation, check the glasses input source in Translate/Conversate, compare the phone input source, and upload logs.

## 5. Accuracy improvement research

Recommendations in this section combine constraints confirmed in firmware with public research results. Specific numbers are experiments reported by the cited papers, not values measured on G2.

### 5.1 Establish a measurement baseline first

Accent improvement is hard to judge by a sense that it "hears better". The wake word engine is binary classification, so two metrics must be measured separately.

- FRR (False Rejection Rate): the proportion of spoken wake words that are not detected. Break it down by speaker, accent group, and condition.
- FAR (False Acceptance Rate): false accepts per unit time. It is usually reported as false accepts per hour, and reporting only a ratio is insufficient. Picovoice benchmark documentation states that claims such as "99% accuracy" cannot be compared by themselves, and that FRR, FAR per hour, vocabulary corpus, accent inclusion, and noise and reverberation conditions must be considered together.
- ROC/DET curves: compare the FRR/FAR tradeoff across thresholds. In ROC, lower FRR at the same FAR is better; in DET, smaller area under the curve is better.
- Condition matrix: quiet indoor, office, cafe, street, wind, music/TV playback, microphone distance, glasses wearing position, speech rate, and declarative/question/emphatic intonation.
- Samples: fewer speakers widen confidence intervals. Recruit multiple speakers per accent group and do not conclude from repeated samples of one speaker.

On G2, collecting main firmware `codec wakeup: count`/`word` logs, `evenai wake up debounced` logs, and app `wakeup_received`/`wakeup_rejected`/`wakeup_accepted` logs together can separate KWS misses from system gate failures. The app logs `wakeup_rejected reason=input_owned` and `reason=full_duplex_asr` are cases where G2 sent an invocation but the app state rejected it. A measurement tool is needed that combines the ADB BLE bridge and app logs to record invocation time, keyword ID, state transitions, and whether ASR started on the same timeline.

### 5.2 Accent and pronunciation variation data and retraining

The most direct improvement is retraining the BunKws/LVP model with data that varies accent and speaking style. NationalChip BunKws documentation provides data generation, data preparation, model training, test reporting, and board deployment file generation as one pipeline, and describes model sizes for supported chips as roughly 120KB to 500KB. `keyword.txt` records wake word order, event ID, and main keyword flag, and the threshold is chosen from the test report. The NationalChip SDK and toolchain are not included in this repository; only public documentation URLs are recorded.

Items to reflect in training data are as follows.

- Real speakers with different accents and native languages. Prioritize product sales regions, such as Korean, Japanese, Chinese, Indian English, Spanish, German, and French speakers.
- Even for the same speaker, record declarative, question, emphasis, fast speech, slow speech, quiet voice, and connected speech separately.
- Include gender, age group, low and high pitch, mask wearing, and glasses wearing state.
- Mix style-compensated TTS and real recordings. The ISCSLP 2022 study reported FRR 2.68% for a system using only real data, 6.38% (worse) for a system using only synthetic data without style compensation, and 0.53% for a system combining real data and style-compensated synthetic data. The FAR baseline at that time was 0.1 per hour. This is evidence that synthetic data alone is insufficient and style-compensated synthetic data must be added to real data.
- Augmentation mixing speed, pitch, and formant variation, reverberation (RIR), white/music/TV/surrounding conversation noise, and playback interference. A playback interference study reported a relative FRR reduction of 30% to 45% with augmentation mixing movie and music interference. The ICASSP 2020 data efficiency study reported reducing wake word-specific data by 97% while achieving performance close to production-grade models with multi-condition augmentation and semi-supervised learning.
- For accent groups with insufficient data, consider weighted sampling or group loss weights, while checking that total false accepts do not increase.

After retraining, compare not only overall FRR/FAR but also per-group FRR and worst-group FRR on the same test set. If only the average improves and a specific accent group worsens, do not consider it an improvement.

### 5.3 Multiple keywords and threshold tuning

G2 already deploys two keywords, `hey_even` and `hi_even`, with different event IDs. This structure can be extended to add auxiliary keywords covering different pronunciations per accent. For example, train the vowel variation of `hey_even`, the /haɪ/ variation of `hi_even`, and a weak final consonant variation as separate labels, each with a separate threshold and event ID. However each keyword can increase false accepts in reverberation and surrounding conversation, so increasing the keyword count must include multi-keyword evaluation and per-keyword FAR budgets.

Tune thresholds per keyword. The NationalChip public tool example deploys threshold, event ID, and main flag separately per keyword. G2 current values are `hey_even` 567 and `hi_even` 460, both fixed in the keyword table. The recommended order for improvement experiments is as follows.

1. Measure per-keyword FRR and FAR/hour baseline at the current thresholds.
2. Obtain score distributions and ROC/DET for each keyword.
3. Set a target FAR/hour and choose the threshold with the lowest FRR under that constraint.
4. Check that the worst per-accent-group FRR is within the acceptable range.
5. Decide the per-keyword acceptance policy. If the `word` value can distinguish the two keywords, `hi_even` alone can have a separate threshold or debounce policy.

The app and BLE have no command to change thresholds, so this tuning requires rebuilding codec firmware and distributing EVENOTA.

### 5.4 Personalization and adaptation

One way beyond the limitations of a fixed model is adjusting the model or decision boundary to the user's voice. Public research suggests three directions.

- Speaker information conditioning. Beltrán Labrador et al. at ICASSP 2025 reported that injecting speaker information into the KWS model with FiLM improved overall EER by 2.6% relative, by 5.9% for children under 12, and by up to 24% for underrepresented speaker groups. The parameter increase was about 1%.
- Self-learning and on-device threshold calibration. Rusci et al. in IEEE IoT Journal 2024 reported that adapting an ultralow-power KWS model with a few user recordings and similarity-based pseudo-labels improved accuracy by up to +19.2% on HeySnips and +16.0% on HeySnapdragon. They also proposed calibration that adjusts the threshold and smoothing length with 3 user positive and 3 negative samples each.
- On-chip personalized learning. Lee et al. at ISSCC 2025 reported a 28nm KWS system achieving 92.2% average accuracy on 35 keywords and a 9-accent dataset. Inference power was 10.93µW and training power was 13.46µW.

Whether this can be directly put into G2's GX8002 is a separate question. Current codec firmware has no user enrollment UI, storage, training pipeline, or adaptation protocol with the app. There are two realistic paths.

- The vendor adds speaker embedding or few-shot calibration to new codec firmware, and the app adds an enrollment flow such as "Say Hey Even three times".
- Enrollment is done on the phone, and the phone sends a small speaker embedding or calibrated threshold to GX8002 over BLE. In this case new BLE commands and a codec firmware storage area are needed.

Personalization reflects the user's pronunciation directly, so it is expected to help with accent problems, but privacy handling for collecting and storing enrollment data and the risk of increased false accepts from bad enrollment must be designed together.

### 5.5 Front end and microphone environment

Even without changing the model, improving input signal quality changes the recognition rate. LVP has dual-mic GSC beamforming, single-mic IMCRA, DRC, and original microphone mode, and main firmware provides `GX8002_SwitchBFMode`, `GX8002_SetMicGain`, and `GX8002_MicDelay1Bit`.

- Calibrate beamforming angle and microphone delay to the glasses wearing position and mouth direction.
- Compare conservative modes so noise reduction does not erase low-energy cues such as /h/, /v/, and final nasals.
- When raising microphone gain, check that saturation and DRC distortion do not damage vowel length cues.
- Evaluate GSC and IMCRA separately in windy conditions and in conditions with lots of surrounding conversation.
- Include glasses temple microphone covers and wearing state in user guidance.

These items require the ability to read and change firmware beamforming and gain settings, which current public BLE commands do not provide. Custom codec firmware or vendor tuning is needed.

### 5.6 Two-stage verification and app cooperation

A structure is possible where the on-device KWS threshold is lowered to reduce misses and false accept candidates are verified once more with phone ASR or a second model. In this case a short audio buffer from the wake word candidate moment is sent to the phone to verify whether "Hey Even" is actually included.

The advantage is that false accepts can be suppressed even at low thresholds. The disadvantage is that audio transmission and ASR confirmation after invocation increase response latency and battery consumption, and offline independence decreases. The G2 current structure has no path to send pre-invocation audio to the phone, so a new feature is needed where codec firmware keeps a wake candidate buffer and main firmware forwards it over BLE.

Improvements immediately possible at the app level are limited. The ASR hotword dictionary (`/v2/g/hotword/*`) helps transcription accuracy after invocation but cannot change wake word detection itself. The app `Speech language` setting changes the ASR language, not the wake word. What the app can do is manual invocation and continuous listening guidance, invocation status feedback, failure log collection, ASR trim adjustment, and microphone stream checks.

### 5.7 Method comparison

| Method | Expected effect | Evidence level | G2 application condition | Cost and risk |
|---|---|---|---|---|
| Accent and style data retraining | large | multiple papers, public BunKws pipeline | codec firmware rebuild, EVENOTA distribution | data collection cost, regression verification after retraining |
| Style-compensated TTS, noise augmentation | large | experimental numbers from ISCSLP 2022 and others | same retraining pipeline | synthetic bias, need to mix with real data |
| Multiple pronunciation keywords | large | G2 already operates `hi_even` | add keyword table, model, event ID | FAR and compute increase with more keywords |
| Per-keyword threshold tuning | medium | NationalChip documentation, binary classification principle | codec firmware rebuild | FRR/FAR tradeoff, per-keyword policy needed |
| Personalization and speaker adaptation | large | ICASSP 2025, IoT 2024, ISSCC 2025 | new model, storage, enrollment UI, BLE commands | privacy, enrollment failure, memory and power |
| Beamforming and noise reduction tuning | medium | LVP modes and commands exist, measurement needed | codec/main firmware setting changes | optimal values conflict across conditions |
| Two-stage verification | medium | structural proposal, not implemented on G2 | wake candidate buffer, BLE transfer, ASR | latency, battery, offline degradation |
| Manual invocation and continuous listening | immediate workaround | 2.4.0 app/firmware logs, official documentation | app/firmware update | not a root fix, requires user habit |

### 5.8 Recommended sequence

1. **Stage 0, measurement and workarounds.** Document manual invocation, continuous listening, Silent Mode, Speech Language, and glasses input source check procedures on the official app and 2.5.0.14 firmware. First build instrumentation that uses the ADB bridge and app logs to classify whether invocation failures occur in KWS misses, main gates, UART queries, or app sessions.
2. **Stage 1, model and threshold improvement.** Collect per-accent speaker data and style-compensated TTS/noise augmentation data, retrain with BunKws, and tune thresholds for `hey_even`/`hi_even` and additional variation keywords against FRR and FAR/hour criteria. Set the target as improvement in worst per-accent-group FRR, not only average FRR improvement.
3. **Stage 2, preprocessing and productization.** Compare beamforming, gain, and noise reduction modes across conditions, and pursue user enrollment personalization or two-stage verification as separate projects after checking memory, power, and latency budgets.

### 5.9 Proposed acceptance criteria

The numbers are examples, and actual criteria should be set by the product team. When interpreting measurement results, the following format is recommended.

- Report FRR and confidence intervals per speaker and per accent group together. Do not report only averages.
- Report FAR as false accepts per hour, and separate quiet environment and music/TV playback environment.
- Compare the existing keyword configuration and the new configuration on the same test set. Set the target as a relative criterion, for example "overall FRR is lower than baseline and no accent group FRR is worse than baseline".
- Keep results for `hey_even`, `hi_even`, and each added variation, not a merged keyword table.
- Do not ship 2.5.0.14 without physical-device hardware validation. As of the current archive, 2.5.0.14 has `hardwareValidated=false`.

## 6. Unconfirmed items

Items not confirmed in this document are recorded as separate entries in [open-questions.md](../reference/open-questions.md).

- The actual intended pronunciation of the two keywords `hey_even`/`hi_even` and why `hi_even` was added
- Whether the main firmware `word=0x%02X` value is the event ID or keyword index. The main firmware only logs it: `gx8002_wake_count_update` (`0x508E1C`) wakes on any count change and ignores the word, so both keywords produce the same invocation.
- What `EvenAIConfig.voiceSwitch` means to the main firmware. `SVC_EvenAIWakeup` (`0x4B1FB8`) refuses a codec wake (source 1) when `voice_switch` is 1 and accepts it when it is 0, which the Renode board model reproduces. The example app now sends 0 for wake on and 1 for wake off; the Kotlin reference app and older notes send 1 for on. Check on real glasses which value the official app sends with the toggle on.
- Score direction of thresholds 567/460 and the exact LVP score scale
- Training data, model structure, version strings, and weight region of the LVP/BunKws acoustic model
- GSC beamforming angle, microphone gain, IMCRA/DRC parameters used in wake mode, and input channel combination among the 4 microphones
- Per-accent FRR/FAR/hour on physical G2 and the effect of threshold tuning
- Exact meaning of the `SwitchWakeupMode` UART payload and response codes
- App post-invocation microphone stream preparation failure rate and the optimal value of the 200 ms trim

## 7. References

### In-repository evidence

- [Firmware OTA and EVENOTA structure](../protocols/firmware-ota.md)
- [Even AI section of the communication protocol](../protocols/communication.md)
- [G2 2.5.0.14 firmware assets](../../specs/firmware/README.md)
- g2-hey-even.json (external research input)
- [inspect_g2_hey_even.py](../../tools/analysis/inspect_g2_hey_even.py)
- Official app 2.5.0 blutter asm: `proto_ai_ext.dart`, `even_ai_context.dart`, `wake_word_audio_trim_config.dart`, `wake_word_audio_trimmer.dart`, `ai_agent_setting_page.dart`, `ai_agent_setting_controller.dart`, `even_ai.pb.dart`

### External documents and papers

External materials were accessed on 2026-12-16. External repository code was not copied, and only observed facts and public document content are cited.

- Even Support, "Hey Even Does Not Wake Up Even AI", https://support.evenrealities.com/hc/en-us/articles/17144414413071--Hey-Even-Does-Not-Wake-Up-Even-AI
- Even Support, "Even AI", https://support.evenrealities.com/hc/en-us/articles/14274515708559-Even-AI
- Even Support, "Specifications", https://support.evenrealities.com/hc/en-us/articles/13499229138959-Specifications
- Even Support, "Gesture Customization", https://support.evenrealities.com/hc/en-us/articles/17948162341391-Gesture-Customization
- NationalChip, "LVP SDK概述", https://nationalchip.gitlab.io/ai_audio_docs/software/lvp/LVP_SDK%E6%A6%82%E8%BF%B0/
- NationalChip, "kwsModelAutoDeploy工具使用文档", https://nationalchip.gitlab.io/ai_audio_docs/software/lvp/Bunkws%E8%87%AA%E5%8A%A8%E5%8C%96%E8%AE%AD%E7%BB%83%E5%B9%B3%E5%8F%B0/kwsModelAutoDeploy%E5%B7%A5%E5%85%B7%E4%BD%BF%E7%94%A8%E6%96%87%E6%A1%A3/
- NationalChip, "Bunkws中文使用文档 v2.1", https://document.nationalchip.com/software/auto_train/Bunkws%E8%87%AA%E5%8A%A8%E5%8C%96%E8%AE%AD%E7%BB%83%E5%B9%B3%E5%8F%B0/pdf/Bunkws%E4%B8%AD%E6%96%87%E4%BD%BF%E7%94%A8%E6%96%87%E6%A1%A3-v2.1.pdf
- NationalChip, "ai_voice", https://nationalchip.gitlab.io/ai_audio_docs/software/apus/SDK%E5%BC%80%E5%8F%91%E6%8C%87%E5%8D%97/SDK%E5%BF%AB%E9%80%9F%E5%85%A5%E9%97%A8/%E5%B8%B8%E7%94%A8Demo%E4%BD%BF%E7%94%A8%E6%8C%87%E5%8D%97/ai_voice/ai_voice/
- NationalChip, "NPU模型部署指南", https://nationalchip.gitlab.io/ai_audio_docs/software/lvp/SDK%E5%BC%80%E5%8F%91%E6%8C%87%E5%8D%97/SDK%E5%BF%AB%E9%80%9F%E5%85%A5%E9%97%A8/NPU%E6%A8%A1%E5%9E%8B%E9%83%A8%E7%BD%B2%E6%8C%87%E5%8D%97/
- 微ブログ, "Even G2＋R1 レビュー｜発売から1年、25回のアップデートで初期からどこまで進化した？", 2026-11-30, https://viblog.jp/even-g2-review/
- Y. Gao et al., "Towards Data-Efficient Modeling for Wake Word Spotting", ICASSP 2020, DOI 10.1109/icassp40776.2020.9053313
- "Data Augmentation for Robust Keyword Spotting under Playback Interference", arXiv:1808.00563
- "Speaking style compensation on synthetic audio for robust keyword spotting", ISCSLP 2022, https://www.colips.org/conferences/iscslp2022/Proceedings/papers/ISCSLP2022_P085.pdf
- B. Labrador et al., "Personalizing Keyword Spotting with Speaker Information", ICASSP 2025, DOI 10.1109/icassp49660.2025.10890730
- M. Rusci et al., "Self-Learning for Personalized Keyword Spotting on Ultralow-Power Audio Sensors", IEEE IoT Journal 2024, DOI 10.1109/jiot.2024.3515143
- H. Lee et al., "37.8 A 13.5µW 35-Keyword End-to-End Keyword Spotting System Featuring Personalized On-Chip Training in 28nm CMOS", ISSCC 2025, DOI 10.1109/isscc49661.2025.10904744
- Picovoice, "Benchmarking a Wake Word Detection Engine", 2022-09-15, https://picovoice.ai/blog/benchmarking-a-wake-word-detection-engine/
