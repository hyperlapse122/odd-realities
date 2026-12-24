"""Feed an offline keyword match into the emulator's G2 codec wake hook."""

import argparse
import json
from pathlib import Path
import sys
from urllib.request import Request, urlopen
import wave

SAMPLE_RATE = 16_000
MAX_SECONDS = 30


def file_pcm(path: Path) -> bytes:
    with wave.open(str(path), "rb") as source:
        if (source.getframerate(), source.getnchannels(), source.getsampwidth()) != (
            SAMPLE_RATE, 1, 2
        ):
            raise ValueError("expected a 16 kHz mono PCM16 WAV")
        frames = source.getnframes()
        if not 0 < frames <= MAX_SECONDS * SAMPLE_RATE:
            raise ValueError(f"WAV must contain audio and be at most {MAX_SECONDS} seconds")
        pcm = source.readframes(frames)
        if len(pcm) != frames * 2:
            raise ValueError("WAV audio is truncated")
        return pcm


def microphone_pcm(seconds: int, device: int | None) -> bytes:
    from sounddevice import RawInputStream

    with RawInputStream(
        samplerate=SAMPLE_RATE, channels=1, dtype="int16", device=device
    ) as stream:
        pcm, overflow = stream.read(seconds * SAMPLE_RATE)
        if overflow:
            raise RuntimeError("host microphone input overflowed")
        return bytes(pcm)


def detect(decoder, pcm: bytes) -> bool:
    decoder.start_utt()
    decoder.process_raw(pcm, full_utt=True)
    decoder.end_utt()
    return decoder.hyp() is not None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--file", type=Path, help="16 kHz mono PCM16 WAV")
    source.add_argument("--mic", action="store_true", help="capture one clip from the host microphone")
    source.add_argument("--mock", action="store_true", help="inject a keyword event directly")
    parser.add_argument("--seconds", type=int, choices=range(1, MAX_SECONDS + 1), default=4, metavar="1..30")
    parser.add_argument("--device", type=int, help="host microphone device index")
    parser.add_argument("--keyword", choices=["hey_even", "hi_even"], default="hey_even")
    parser.add_argument("--detect-only", action="store_true", help="report the match without contacting the emulator")
    parser.add_argument("--port", type=int, default=8765, help="local emulator HTTP API port")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")
    if args.device is not None and not args.mic:
        parser.error("--device requires --mic")
    if args.mock and args.detect_only:
        parser.error("--detect-only requires audio input")

    if not args.mock:
        from pocketsphinx import Decoder

        decoder = Decoder(keyphrase=args.keyword.replace("_", " "), kws_threshold=1e-20)
        pcm = microphone_pcm(args.seconds, args.device) if args.mic else file_pcm(args.file)
        matched = detect(decoder, pcm)
        if args.detect_only or not matched:
            print(json.dumps({"matched": matched, "keyword": args.keyword if matched else None}))
            return 0

    body = {"device": "g2", "kind": "wake_word", "payload": {"keyword": args.keyword}}
    request = Request(
        f"http://127.0.0.1:{args.port}/api/inject",
        data=json.dumps(body).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urlopen(request, timeout=30) as response:
        result = json.load(response)
    print(json.dumps(result))
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (ImportError, OSError, RuntimeError, ValueError, EOFError, wave.Error) as error:
        sys.exit(f"wake input: {error}")
