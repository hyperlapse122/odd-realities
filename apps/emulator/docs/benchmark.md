# Measure emulator performance

Run the benchmark on macOS or Linux with Python 3, Renode, and the original G2 and R1 firmware. Run the following commands from the repository root.

```sh
python3 knowledge/tools/update/fetch_firmware.py ensure --device all
cargo build --release -p even-emulator-cli
python3 apps/emulator/scripts/benchmark.py > benchmark.json
```

The script starts five independent sessions with a fixed seed and a fresh storage directory for each session. It boots G2 and R1 through the CLI's stdio protocol. It advances both firmware clocks by two seconds in ten 200 ms steps, then scrolls the G2 dashboard. It polls for a newer, lit framebuffer with different pixels every 50 ms of virtual time. Each trial has a 180 second wall-clock deadline.

The script writes JSON to stdout and trial progress to stderr. The JSON contains individual samples, the median and range, and details for every failed trial. A run with any failed trial exits with status 1. Use `--runs 1` for a quick check, `--binary /path/to/even-emu` for another build, or `--timeout SECONDS` for a slower host. The emulator uses its usual Renode and firmware discovery.

## Read the metrics

| Field | Measurement |
| --- | --- |
| `startup_ms` | Wall time from launching the CLI to receiving the first status response after firmware boot. |
| `advance_wall_ms` | Wall time for the ten advance requests and responses after startup. |
| `virtual_seconds_per_wall_second` | The smaller of the G2 and R1 reported clock advances divided by the wall time for those requests. The script allows 1 ms of rounding in the reported clocks. |
| `scroll_to_frame_ms` | Wall time from submitting the scroll input to receiving the first different lit framebuffer. It includes stdio, emulator work, and polling. |
| `scroll_advance_virtual_ms` | Virtual time requested by the polling loop. This has 50 ms resolution and excludes work inside the injection request. |
| `cpu_seconds` | Total user and system CPU time for the CLI and reaped descendants, including boot and shutdown. |
| `peak_rss_mib` | Highest individual process RSS reported by the host for the same lifetime. Shared and concurrent memory across processes cannot be inferred from this value. |

Compare release binaries on the same idle host with the same Renode build, board assets, firmware, and environment variables. Keep the JSON from each run, and record `renode --version`, the firmware versions, and the checkout alongside it. For a before-and-after comparison, alternate the binaries with `--runs 1` until you have at least five trials per build. Compare the medians and ranges. The benchmark covers the CLI and firmware path through delivery of lens pixels. A native window's presentation time requires a measurement in the workbench.
