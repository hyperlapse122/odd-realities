#!/usr/bin/env python3
"""Measure the G2 + R1 firmware workload through even-emu stdio."""

import argparse
from contextlib import suppress
import hashlib
import json
import os
from pathlib import Path
import platform
import signal
from statistics import median
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic


ROOT = Path(__file__).resolve().parents[3]
ADVANCE_STEP_MS = 200
ADVANCE_STEPS = 10
CLOCK_ROUNDING_MS = 1
FRAME_POLL_STEP_MS = 50
FRAME_POLL_LIMIT_MS = 2_000
SEED = 1


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def deadline_elapsed(_signal, _frame):
    raise TimeoutError("trial exceeded the wall-clock deadline")


def frame_bytes(frame):
    require(
        (frame["width"], frame["height"]) == (576, 288),
        "G2 returned unexpected framebuffer dimensions",
    )
    pixels = bytes.fromhex(frame["bpp_hex"])
    require(len(pixels) == 576 * 288 // 2, "G2 returned an incomplete 4bpp frame")
    return pixels


def trial(binary, timeout):
    with TemporaryDirectory(prefix="even-benchmark-") as storage:
        started_at = monotonic()
        child = subprocess.Popen(
            [
                binary, "--seed", str(SEED),
                "--storage-dir", storage, "stdio",
            ],
            cwd=ROOT,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            start_new_session=True,
            text=True,
        )
        request_id = 0

        def call(method, **params):
            nonlocal request_id
            request_id += 1
            child.stdin.write(json.dumps(dict(id=request_id, method=method, params=params)) + "\n")
            child.stdin.flush()
            line = child.stdout.readline()
            require(line, f"{method}: emulator closed stdout")
            reply = json.loads(line)
            require(reply.get("id") == request_id, f"{method}: unexpected response ID")
            require(reply.get("ok") is True, f"{method}: {reply.get('message', reply)}")
            return reply["result"]

        try:
            signal.alarm(timeout)
            status = call("status")
            startup_ms = (monotonic() - started_at) * 1000
            require(
                status["backend"] == "renode" and status["executes_firmware"]
                and set(status["devices"]) == {"g2", "r1"},
                "benchmark requires both G2 and R1 firmware",
            )
            initial_time = status["time_ms"]
            advance_started_at = monotonic()
            for step in range(1, ADVANCE_STEPS + 1):
                advanced = call("advance", ms=ADVANCE_STEP_MS)
                require(
                    advanced["advanced_ms"] == ADVANCE_STEP_MS
                    and abs(advanced["time_ms"] - initial_time - step * ADVANCE_STEP_MS)
                    <= CLOCK_ROUNDING_MS,
                    f"advance returned unexpected virtual time: {advanced}",
                )
            advance_seconds = monotonic() - advance_started_at

            before_scroll = call("status")
            expected_ms = ADVANCE_STEP_MS * ADVANCE_STEPS
            device_advances = {}
            for device in ("g2", "r1"):
                device_advances[device] = before_scroll[device]["time_ms"] - status[device]["time_ms"]
                require(
                    before_scroll[device]["running"]
                    and abs(device_advances[device] - expected_ms) <= CLOCK_ROUNDING_MS,
                    f"{device} advanced {device_advances[device]} ms, expected {expected_ms} ms",
                )
            virtual_ms = min(device_advances.values())
            before = call("frame", device="g2")
            before_pixels = frame_bytes(before)
            require(
                before_scroll["g2"]["ui_started"] and before["frame_seq"] > 0
                and any(before_pixels),
                "G2 dashboard did not render a lit firmware frame",
            )

            frame_started_at = monotonic()
            call("inject", device="g2", kind="gesture", payload={"gesture": "scroll_down"})
            for polled_ms in range(0, FRAME_POLL_LIMIT_MS + 1, FRAME_POLL_STEP_MS):
                if polled_ms:
                    call("advance", ms=FRAME_POLL_STEP_MS)
                after = call("frame", device="g2", since=before["frame_seq"])
                if not after["changed"]:
                    continue
                frame_received_at = monotonic()
                after_pixels = frame_bytes(after)
                if (
                    after["frame_seq"] > before["frame_seq"]
                    and any(after_pixels) and after_pixels != before_pixels
                ):
                    break
            else:
                raise RuntimeError(
                    f"G2 scroll did not produce a different lit frame within {FRAME_POLL_LIMIT_MS} virtual ms"
                )

            call("shutdown")
            _, wait_status, usage = os.wait4(child.pid, 0)
            child.returncode = os.waitstatus_to_exitcode(wait_status)
            signal.alarm(0)
            require(child.returncode == 0, f"emulator exited with status {child.returncode}")
        finally:
            signal.alarm(0)
            if child.returncode is None:
                # Each Renode supervisor also kills its own group when the CLI lifeline closes.
                with suppress(ProcessLookupError):
                    os.killpg(child.pid, signal.SIGKILL)
                child.wait()
            with suppress(BrokenPipeError):
                child.stdin.close()
            child.stdout.close()

    return {
        "startup_ms": startup_ms,
        "advance_wall_ms": advance_seconds * 1000,
        "advanced_virtual_ms": virtual_ms,
        "virtual_seconds_per_wall_second": virtual_ms / 1000 / advance_seconds,
        "scroll_to_frame_ms": (frame_received_at - frame_started_at) * 1000,
        "scroll_advance_virtual_ms": polled_ms,
        "cpu_seconds": usage.ru_utime + usage.ru_stime,
        "peak_rss_mib": usage.ru_maxrss / (2**20 if sys.platform == "darwin" else 1024),
    }, {
        "firmware": status["config"]["firmware_resolved"],
        "renode_path": status["renode"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", type=Path, default=ROOT / "target/release/even-emu")
    parser.add_argument("--runs", type=int, default=5, help="fresh sessions (default: 5)")
    parser.add_argument("--timeout", type=int, default=180, help="seconds per session (default: 180)")
    args = parser.parse_args()
    if sys.platform not in ("darwin", "linux"):
        parser.error("the benchmark supports macOS and Linux")
    if args.runs < 1 or args.timeout < 1:
        parser.error("--runs and --timeout must be positive")
    if args.timeout > 2**31 - 1:
        parser.error("--timeout is too large")
    binary = args.binary.resolve()
    if not binary.is_file() or not os.access(binary, os.X_OK):
        parser.error(f"executable not found: {binary}; build with cargo build --release -p even-emulator-cli")
    signal.signal(signal.SIGALRM, deadline_elapsed)

    samples = []
    errors = []
    inputs = None
    for run in range(1, args.runs + 1):
        try:
            sample, resolved = trial(binary, args.timeout)
            require(inputs is None or resolved == inputs, "firmware or Renode path changed between trials")
            inputs = resolved
            samples.append({"run": run, **sample})
        except (OSError, ValueError, TypeError, KeyError, RuntimeError) as error:
            errors.append({"run": run, "message": str(error)})
        print(f"Trial {run}/{args.runs} complete", file=sys.stderr)

    summary = {}
    if samples:
        for metric in samples[0].keys() - {"run"}:
            values = [sample[metric] for sample in samples]
            summary[metric] = {"median": median(values), "min": min(values), "max": max(values)}

    print(json.dumps({
        "benchmark": "g2-r1-firmware-scroll",
        "schema_version": 1,
        "host": platform.platform(),
        "logical_cpus": os.cpu_count(),
        "binary": str(binary),
        "binary_sha256": hashlib.sha256(binary.read_bytes()).hexdigest(),
        "inputs": inputs,
        "seed": SEED,
        "requested_runs": args.runs,
        "failed_runs": len(errors),
        "errors": errors,
        "samples": samples,
        "summary": summary,
    }, indent=2, sort_keys=True))
    return int(bool(errors))


if __name__ == "__main__":
    sys.exit(main())
