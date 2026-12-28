# Node.js bindings and test SDK

`@hyperlapse122/odd-realities-emulator` exposes the Rust emulator core through a N-API addon plus a
typed TypeScript SDK. The same addon runs under Node.js, Vitest and Bun Test.

## Build and import

From the repository root:

```bash
pnpm --dir apps/emulator build        # cargo build -p even-emulator-node + tsc
pnpm --dir apps/emulator typecheck
```

Node, Vitest, and Bun import the compiled `dist/` output. A source checkout loads
the addon under `apps/emulator/native/` after the build. For a standalone test
project, follow the [npm installation guide](consumer.md).

```ts
import { Emulator, openEmulator } from '@hyperlapse122/odd-realities-emulator';
import { createEmulatorTestFixture } from '@hyperlapse122/odd-realities-emulator/testing';
```

Every session runs the original firmware on Renode. Pass firmware paths (`firmwareDir`,
`g2Bundle`, `g2Main`, `g2Boot`, `r1App`, `r1Dat`, `renode`), or pass none to use the
`EVEN_*` environment variables and the firmware cache. A session without Renode or
firmware fails explicitly.

## Vitest and Bun Test

```ts
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEmulatorTestFixture } from '@hyperlapse122/odd-realities-emulator/testing';

const fixture = createEmulatorTestFixture();
beforeEach(() => fixture.setup());
afterEach(() => fixture.teardown());

describe('G2 lens', () => {
  it('renders an EvenHub page and returns a PNG', () => {
    const { g2 } = fixture.emulator;
    g2.auth(1);
    g2.setRole(1, 2);
    g2.createTextPage('Hello from the lens', { magic: 3 });
    expect(g2.screenshotPng(1).subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  });
});
```

The same source runs under Bun with `import { expect, test } from 'bun:test'`. `withEmulator(options, callback)` opens and always closes a session
for one-off tests.

## API

`Emulator` owns one thread-safe Rust `EmulatorSession`:

| Method | Purpose |
|---|---|
| `status()`, `snapshot()`, `capabilities()`, `features()` | Session/device state and firmware capability catalog |
| `advance(ms)`, `reset(device?)` | Deterministic virtual time step and device reset |
| `events(since?, device?, limit?)` | Event log entries with `seq`, `time_ms`, `device`, `channel`, `kind`, `data` |
| `inject(device, kind, payload?)` | Hardware input injection (touch, I2C registers, mic, case, R1 vitals, sleep, DFU, ...); a kind without a firmware hook returns an error |
| `sendWire(device, channel, hex)` | Raw wire frame at the BLE/GATT boundary |
| `g2Send(sid, payloadHex?, options?)` | Build AA frame(s) for a SID and send them |
| `g2Message(message, fields?, options?)` | Encode a schema message, resolve SID, frame and send |
| `g2Service(sid, fields?, options?)` | Encode using the message registered for a SID |
| `r1Send(module, cmd, sub, payloadHex?, options?)` | Build an R1 v2 frame (firmware/app variant) |
| `command(method, params?)` | Same method surface as CLI/stdio/HTTP |
| `screenshotPng(device?, scale?)`, `screenshot4bpp(device?)` | Lens framebuffer bytes (PNG or packed 4bpp) |
| `files()`, `fileGet(path)`, `filePut(path, hex)`, `fileDelete(path)` | G2 storage; the firmware executor rejects `filePut` and `fileDelete` |
| `scenarioRunFile(file)`, `scenarioRun(scenario)`, `scenarios()` | Bundled or inline deterministic scenarios; a scenario whose steps have an `id` must be a valid [test scenario](../README.md#scenario-tests), and its checks are not judged here |
| `schemaMessages()`, `schemaMessage(name)` | Available protobuf messages and field/enum metadata |
| `close()` / `dispose()` | Stop the session and release Renode processes |

`emulator.g2` is an `EvenG2` facade with `auth`, `setRole`, `timeSync`, `heartbeat`,
`createTextPage`, `message`, `service`, `send`, `inject`, `gesture`, `click`, `headUp`,
`headDown`, `snapshot`, `events`, `advance`, and screenshot helpers. `emulator.r1` is an
`EvenR1` facade with `pairAuth`, `deviceStatus`, `healthSettingsStatus`,
`systemSettingsStatus`, `timeSync`, `linkToGlasses`, `getAlgoKeyStatus`, `setAlgoKey`,
`deleteRingInfo`, `wear`, `setHeartRate`, `setSpO2`, `setHrv`, `setTemperature`,
`setSteps`, `sleepStart`, `sleepEnd`, `send`, `inject`, `snapshot`, `events`, `advance`.

All binary payload arguments accept hex (`"0804..."`, optional `0x` prefix) or
`b64:<base64>`. Every SDK method parses native responses through runtime type guards;
the addon returns JSON values with the same shapes as the CLI/HTTP API.

## Raw-GATT WebSocket bridge

`pnpm --dir apps/emulator gatt-bridge --seed 7` runs `even-emu bridge`, a
loopback raw-GATT WebSocket server (`--lan` for phones on the network), and prints one startup JSON
line with its `url`, per-run `token`, `pairingCode` and `port`. `startGattBridge` runs the same Rust
bridge in-process over an `Emulator`. The shared
protocol contract lives in `@hyperlapse122/odd-realities-protocol/transport`. See
[`gatt-bridge.md`](gatt-bridge.md) for commands, characteristic mapping, proven paths and limits.

## Notes

- The addon is built with `napi` v3 and is not committed; run `pnpm build:native` (or
  `pnpm build`) after Rust changes.
- `status().backend` is `renode` and `executes_firmware` is `true`.
- Scenarios and the independent schema subset are embedded. A separately supplied
  `ODD_EMULATOR_WIRE_SCHEMA` file can provide additional definitions at runtime.
  High-level operations requiring absent definitions are unavailable.
- Hardening bounds: screenshot `scale` is `1..=16`, `advance(ms)` is at most
  `86_400_000` ms (24 h), numeric SIDs must be `0..=255`, R1 `status`/`serial` must fit
  `u8`/`u16`, and hex payloads accept an optional `0x` prefix. Malformed protobuf frames
  and out-of-range values return protocol errors instead of panicking. R1 `inject`
  payload strings are interpreted as hex/base64/text data, never as local file paths;
  explicit state import by path is available only through core `StateSource` path APIs.
