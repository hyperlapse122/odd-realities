#!/bin/bash
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
say -v Samantha -o "$tmp/fixture.aiff" 'The quick brown fox jumps over the lazy dog.'
afconvert -f WAVE -d LEI16@16000 -c 1 "$tmp/fixture.aiff" "$tmp/fixture.wav"
xcrun swiftc "$root/modules/even-foundation-models/ios/EvenSpeechPCM.swift" "$root/modules/even-foundation-models/ios/EvenDictation.swift" "$root/scripts/apple-speech-smoke.swift" -o "$tmp/smoke"
"$tmp/smoke" "$tmp/fixture.wav"
