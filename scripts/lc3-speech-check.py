# /// script
# requires-python = ">=3.10"
# dependencies = ["faster-whisper==1.2.1", "numpy", "scipy"]
# ///
"""Decode a dual G2 speech capture and compare it against the injected phrase."""

import argparse
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import wave

from faster_whisper import WhisperModel
import numpy as np
from scipy.signal import correlate

SAMPLE_RATE = 16_000
MIN_CORRELATION = 0.90


def decode(packets: Path) -> bytes:
    scripts = Path(__file__).resolve().parent
    core = scripts.parent / "packages/lc3/cpp"
    codec = core / "liblc3"
    with tempfile.TemporaryDirectory(prefix="lc3-speech-decode-") as work:
        binary = Path(work) / "decode"
        subprocess.run(
            [
                os.getenv("CC", "cc"), "-std=c11", "-O2", "-ffp-contract=off", "-U__ARM_NEON",
                "-pthread", "-I", core, "-I", codec,
                scripts / "lc3-speech-decode.c", core / "even_lc3.c",
                *sorted(codec.glob("*.c")), "-lm", "-o", binary,
            ],
            check=True,
        )
        with packets.open("rb") as stream:
            return subprocess.run(
                [binary], stdin=stream, stdout=subprocess.PIPE, check=True
            ).stdout


def samples(pcm: bytes) -> np.ndarray:
    return np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768


def transcribe(model: WhisperModel, audio: np.ndarray) -> str:
    segments, _ = model.transcribe(
        audio, language="en", beam_size=5, condition_on_previous_text=False
    )
    return " ".join(segment.text.strip() for segment in segments)


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", text.lower())


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path, help="the injected raw 16 kHz mono PCM16LE")
    parser.add_argument("packets", type=Path, help="the unmodified 205-byte firmware notifications")
    parser.add_argument("decoded_wav", type=Path, help="path for the decoded audio")
    parser.add_argument("--phrase", required=True, help="the English text synthesized for input")
    parser.add_argument("--model", default="small", help="local faster-whisper model name or path")
    args = parser.parse_args()

    pcm = decode(args.packets)
    with args.decoded_wav.open("xb") as destination, wave.open(destination, "wb") as writer:
        writer.setparams((1, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        writer.writeframes(pcm)
    print(f"Decoded PCM SHA-256 {hashlib.sha256(pcm).hexdigest()}")

    source, decoded = samples(args.reference.read_bytes()), samples(pcm)
    denominator = np.linalg.norm(source) * np.linalg.norm(decoded)
    if denominator == 0:
        raise SystemExit("Source and decoded PCM must both contain audio")
    correlation = correlate(decoded, source, method="fft")
    best = int(correlation.argmax())
    lag = best - len(source) + 1
    similarity = correlation[best] / denominator
    print(f"Waveform correlation {similarity:.5f} at {lag} samples ({1000 * lag / SAMPLE_RATE:.2f} ms)")
    if similarity < MIN_CORRELATION:
        raise SystemExit(f"Waveform correlation below {MIN_CORRELATION}")

    model = WhisperModel(args.model, device="cpu", compute_type="int8", local_files_only=True)
    source_text = transcribe(model, source)
    decoded_text = transcribe(model, decoded)
    print(f"Source transcript   {source_text}\nDecoded transcript  {decoded_text}")
    expected = words(args.phrase)
    if not expected or words(source_text) != expected or words(decoded_text) != expected:
        raise SystemExit("Both transcripts must match the synthesized phrase")


if __name__ == "__main__":
    main()
