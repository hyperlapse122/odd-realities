# SDK codec measurements, 2026-12-24

This benchmark measures synchronous JavaScript codec work on synthetic strings and packets. It does not measure Bluetooth, firmware execution, display refresh, gesture detection, audio transcription, server inference, WER or CER. A decoded synthetic ring packet does not establish a device gesture's latency or behavior. Captions model three text revisions, with only the final revision marked complete. The benchmark does not model ordering, retries, duplication or concurrent network streams.

The baseline was commit `c14ca708c1baae406b39f756dc887405a503197a`. The comparison used the working tree, including the G2 frame safety changes and the CRC16 lookup table. The measured CRC file had SHA-256 `14c1808cdd40931bb5569de1a39f1b0f6bdc540e10a74ca6bc60aee6b0f411b1`. Both sides were compiled with the same TypeScript configuration and executed by Node v24.22.3 on Linux x64, an Intel i7-13700F with 24 logical CPUs. Load average was about 19–26 on a shared machine during preparation and measurement. Five alternating runs per side each warmed up 500 operations and then timed 1,000 operations per case. Node processes started separately for each run. Latency values include correctness assertions and JavaScript clock overhead.

Each table cell contains the median of five per-run percentiles in microseconds. Parentheses show the range of per-run p50 values. These percentiles describe individual in-process operations, not requests sent to a device.

| Operation | Baseline p50 / p95 / p99 | Working tree p50 / p95 / p99 |
| --- | --- | --- |
| CRC16, 840 bytes | 8.62 / 11.05 / 33.60 (7.69–11.24) | 3.04 / 4.07 / 8.58 (2.99–3.47) |
| Notification JSON, UTF-8, frame encode and reassembly, 1,172 bytes | 59.69 / 148.08 / 784.23 (57.10–75.67) | 49.62 / 86.86 / 735.74 (43.23–60.49) |
| Synthetic ring packet decode, 18 bytes | 2.73 / 3.69 / 8.70 (1.70–3.28) | 1.91 / 3.76 / 7.16 (0.81–2.87) |
| Three transcription revisions, 264 encoded bytes total | 28.24 / 53.78 / 788.42 (26.91–31.85) | 29.78 / 55.98 / 526.61 (25.08–32.00) |
| Three conversation revisions, 264 encoded bytes total | 32.03 / 74.32 / 847.65 (20.98–35.29) | 27.81 / 41.82 / 383.94 (24.25–29.61) |

The CRC-only p50 ranges do not overlap. The notification p50 ranges overlap, so a notification latency improvement is inconclusive under this load. The code for the synthetic ring and caption cases did not change, and their variation shows scheduling and runtime noise. High p99 values also limit comparisons. An unreported baseline CPU profile showed the bitwise CRC update as the largest named hot function. An unreported working-tree profile showed garbage collection, frame processing and JSON escaping among the leading named costs. Profiling and the timed runs were separate.

An additional baseline-versus-baseline control used the same procedure. Median CRC p50 was 8.46 and 8.77 microseconds, and its per-run ranges were 6.97–10.84 and 7.69–12.28 microseconds. Median notification p50 was 71.43 and 66.73 microseconds. These same-code differences show the level of noise in this environment. The [control samples](measurements/sdk-codec-control-2026-12-24.json) contain all observations.

Every operation validates its result. The notification traverses JSON serialization, UTF-8 encoding, fragmentation at MTU 247, reassembly, CRC checking, UTF-8 decoding and JSON parsing. Its text mixes Korean, English, Japanese, Chinese, a ZWJ emoji, a flag and a combining mark. Ring decoding checks both checksums and payload. Caption codecs check each returned text and final flag. All 50,000 measured operations completed with zero errors. The test uses public synthetic inputs and stores every individual duration in the [raw results](measurements/sdk-codec-2026-12-24.json).

To reproduce, compile the baseline and working tree into separate directories without changing the working tree, then run the benchmark. Both output directories need a parent `package.json` containing `{"type":"module"}`.

```sh
mkdir -p /tmp/odd-sdk-bench-base /tmp/odd-sdk-bench-current
git archive c14ca708c1baae406b39f756dc887405a503197a packages/protocol | tar -x -C /tmp/odd-sdk-bench-base
ln -s "$PWD/packages/protocol/node_modules" /tmp/odd-sdk-bench-base/packages/protocol/node_modules
packages/protocol/node_modules/.bin/tsc -p /tmp/odd-sdk-bench-base/packages/protocol/tsconfig.build.json --outDir /tmp/odd-sdk-bench-base/dist
packages/protocol/node_modules/.bin/tsc -p packages/protocol/tsconfig.build.json --outDir /tmp/odd-sdk-bench-current/dist
printf '{"type":"module"}' > /tmp/odd-sdk-bench-base/package.json
printf '{"type":"module"}' > /tmp/odd-sdk-bench-current/package.json
node scripts/benchmark-sdk.mjs /tmp/odd-sdk-bench-base/dist /tmp/odd-sdk-bench-current/dist > /tmp/odd-sdk-bench-results.json
```

Latency on an actual phone or glasses requires measurements at transport and display boundaries. Official caption accuracy requires the official service, an authorized fixed audio corpus and its transcript. Neither is inferred from these codec measurements.
