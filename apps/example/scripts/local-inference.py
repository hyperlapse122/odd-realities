#!/usr/bin/env python3
"""Loopback bridge for Example's opt-in llama.cpp and whisper.cpp providers."""

import argparse
import base64
import http.client
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import subprocess
import tempfile
from threading import BoundedSemaphore
import wave


class AppleModelUnavailable(Exception):
    pass


def generate(data, port, apple_binary=None):
    instruction, text = data.get("instruction"), data.get("text")
    if not all(isinstance(value, str) and 0 < len(value) <= 8192
               for value in (instruction, text)):
        raise ValueError()
    if apple_binary:
        result = subprocess.run(
            [str(apple_binary)], input=json.dumps({"instruction": instruction, "text": text}),
            text=True, capture_output=True, timeout=90,
        )
        if result.returncode == 2:
            raise AppleModelUnavailable()
        result.check_returncode()
        return json.loads(result.stdout)["text"]
    body = json.dumps({
        "messages": [
            {"role": "system", "content": instruction},
            {"role": "user", "content": text},
        ],
        "max_tokens": 256,
        "stream": False,
    })
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=90)
    try:
        connection.request("POST", "/v1/chat/completions", body,
                           {"Content-Type": "application/json"})
        response = connection.getresponse()
        if response.status != 200:
            raise RuntimeError()
        return json.load(response)["choices"][0]["message"]["content"]
    finally:
        connection.close()


def transcribe(data, model, default_language="auto"):
    encoded, language = data.get("pcm"), data.get("language", default_language)
    if not isinstance(encoded, str) or not isinstance(language, str):
        raise ValueError()
    if not re.fullmatch(r"auto|[a-z]{2,3}", language):
        raise ValueError()
    pcm = base64.b64decode(encoded, validate=True)
    if not 0 < len(pcm) <= 960000 or len(pcm) % 2:
        raise ValueError()
    with tempfile.TemporaryDirectory() as directory:
        source = Path(directory) / "speech.wav"
        output = source.with_suffix("")
        with wave.open(str(source), "wb") as target:
            target.setparams((1, 2, 16000, 0, "NONE", "not compressed"))
            target.writeframes(pcm)
        subprocess.run(
            ["whisper-cli", "-m", str(model), "-f", str(source), "-l", language,
             "-otxt", "-of", str(output)],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, check=True, timeout=90,
        )
        return output.with_suffix(".txt").read_text(encoding="utf-8")


class Handler(BaseHTTPRequestHandler):
    inference_slots = BoundedSemaphore(2)

    def setup(self):
        super().setup()
        self.connection.settimeout(10)

    def log_message(self, *args):
        pass

    def do_POST(self):
        if (self.headers.get("Host") != "127.0.0.1:17865"
                or self.headers.get_content_type() != "application/json"):
            self.reply(400)
            return
        if self.path not in ("/generate", "/transcribe"):
            self.reply(404)
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 1_300_000:
                raise ValueError()
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError()
        except (ValueError, OSError):
            self.reply(400)
            return
        if not self.inference_slots.acquire(blocking=False):
            self.reply(503)
            return
        try:
            if self.path == "/generate":
                text = generate(data, self.server.llama_port, self.server.apple_binary)
            else:
                if self.server.whisper_model is None:
                    raise RuntimeError("Speech recognition is not configured")
                text = transcribe(data, self.server.whisper_model, self.server.whisper_language)
        except AppleModelUnavailable:
            self.reply(503, code="ERR_MODEL_UNAVAILABLE")
            return
        except ValueError:
            self.reply(400)
            return
        except (OSError, subprocess.SubprocessError, RuntimeError, KeyError,
                IndexError, TypeError, http.client.HTTPException):
            self.reply(502)
            return
        finally:
            self.inference_slots.release()
        self.reply(200, text)

    def reply(self, status, text=None, *, code=None):
        body = json.dumps({"code": code} if code else {"text": text}).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except OSError:
            pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--whisper-model", type=Path)
    parser.add_argument("--whisper-language", default="auto", help="default speech language, e.g. ko")
    parser.add_argument("--apple-binary", type=Path, help="compiled macOS Foundation Models helper")
    parser.add_argument("--llama-port", default=17866, type=int)
    args = parser.parse_args()
    if not re.fullmatch(r"auto|[a-z]{2,3}", args.whisper_language):
        parser.error("--whisper-language must be auto or a lowercase language code")
    if args.whisper_model and not args.whisper_model.is_file():
        parser.error("--whisper-model must point to a local Whisper model file")
    if args.apple_binary and not args.apple_binary.is_file():
        parser.error("--apple-binary must point to the compiled Foundation Models helper")
    with ThreadingHTTPServer(("127.0.0.1", 17865), Handler) as server:
        server.llama_port = args.llama_port
        server.whisper_language = args.whisper_language
        server.whisper_model = args.whisper_model.resolve() if args.whisper_model else None
        server.apple_binary = args.apple_binary.resolve() if args.apple_binary else None
        print("Example local inference listening on 127.0.0.1:17865", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
