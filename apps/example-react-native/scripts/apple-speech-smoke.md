# Apple Speech smoke test

Run `apps/example-react-native/scripts/apple-speech-smoke.sh` on macOS 26 or newer with
English dictation assets installed and the Samantha voice available. The script
generates speech, converts it to 16 kHz mono PCM, runs the PCM conversion shared
with iOS, and transcribes the buffer with Apple's on-device DictationTranscriber.
It does not request or change Speech Recognition permission. Exit status 3 means
the English assets are unavailable or require a different audio format.

The expected transcript contains “quick brown fox”. This exercises the shared
PCM conversion and native dictation on macOS. It does not exercise the iOS Expo
module, iOS permissions, or microphone capture.
