# Health, GoMore, and firmware features (R1 + G2)

This directory owns the `'health-firmware'` feature slot. It contains:

- `R1HealthOwner` — R1 health/sport commands, Config 1/2, GoMore key status/set, G2 MAC binding,
  notification parsing, offline health data, RAW TSV persistence, ready JSON export.
- `G2OtaOwner` / `G2OtaTransfer` — Even G2 EVENOTA OTA state machine.
- `R1DfuOwner` / `R1DfuTransfer` — Even R1 Nordic Secure DFU state machine.
- `createHealthFirmwarePresenter`, read by the Apps tab (Health & device, Firmware sections) and the
  Status R1 card.

Feature code never talks to a platform filesystem or BLE stack directly. It uses the narrow ports
listed below and is tested with fake protocol peers (no firmware blobs live in git or tests).

## R1 health / GoMore coverage

### Central protocol delegation

`retryR1Pair()` and `syncR1Time()` call `R1CentralDelegate` (backed by the session's central
`R1Protocol`). This feature does not reimplement pair/time packets. Pair/time display is read from
the central session snapshot (`snapshot.r1.pair`, `snapshot.r1.timeSync`). All other R1 commands
share the session's `R1Link` sequence allocator so sequence ids stay serialized with the rest of
the session.

### Commands

ACKs are matched only by exact `(moduleWire, cmdWire, subWire, seq)` plus ACK bit. Wrong-sequence
or wrong-field packets are ignored; timeout/rejection surfaces explicit error codes
(`r1_ack_timeout`, `r1_ack_cancelled`, `r1_ack_rejected`) and host `errorState`.

| Action / operation | Protocol helper | Wire (module/cmd/sub) |
| --- | --- | --- |
| Config 1 get | `RingProtocol.config1Get` | system `1/0/14` |
| Config 2 get | `RingProtocol.config2Get` | system `1/0/15` |
| GoMore key status | `RingProtocol.algoKeyRequest` | system `1/0/11` |
| GoMore pkey set | `RingProtocol.setAlgoKey` | system `1/0/12` |
| Bind G2 right+left MACs | `RingProtocol.linkToGlasses` | system `1/0/10` |
| Daily activity / sleep / temperature | `R1HealthProtocol.{activity,sleep,temperature}Daily` | health `2/5/1`, `2/6/1`, `2/3/1` |
| Daily heart rate / SpO2 | `RingProtocol.buildCommand(..., SUB_DAILY, ...)` | health `2/1/1`, `2/2/1` |
| Daily HRV | `R1HealthProtocol.hrvDaily` | health `2/4/1` |
| All-day activity | `R1HealthProtocol.allDayActivity` | health `2/5/2` |
| Module history | daily + all-day wrappers above | health `2/{1,2,4,5,6,3}/1`, `2/5/2` |
| HR test open/close | `R1HealthProtocol.heartRateTestOpen/Close` | health `2/1/4`, `2/1/5` |
| HRV test open | `R1HealthProtocol.hrvTestOpen` | health `2/4/4` |
| SpO2 test open | `R1HealthProtocol.spo2TestOpen` | health `2/2/4` |
| Vivo test open | `R1HealthProtocol.vivoTestOpen` | health `2/9/2` |
| Force awake sleep | `R1HealthProtocol.forceAwakeSleep` | health `2/6/2` |
| Sport run start/stop | `R1HealthProtocol.sportRunStart/Stop` | sport `3/7/0`, `3/7/1` |

### GoMore key handling

- `requestGoMoreStatus()` queries system sub 11; status `0` means already set, status `1` means not
  set. `activateLocalGoMore()` / auto-on-status-1 sends the stored manual key if there is one,
  otherwise the built-in key from `GoMoreLocal.localKeyForDevice(ringUuid, serial)`.
- `setManualGoMorePkey(pkey)` validates `RingProtocol.isValidGoMorePKey` (64 ASCII bytes) before
  any write.
- Whichever key the ring acks, built-in or manual, is written to `gomore_pkey.txt` and preferred on
  the next start, as Kotlin stores `lastGoMorePkeySent` on an OK ack
  (`pkeyOverride ?: storedKey ?: generateLocalKey(uuid)`). A rejected key is not stored.
- Deliberate divergence: Kotlin `ringActivateGoMoreLocal` and `ringSetGoMorePkey` also store the
  key when it is prepared, before any ack, even with R1 disconnected. This owner stores a key only
  after the ack. A built-in key prepared offline, from the serial or `offline-r1` seed, is therefore
  derived again from the ring UUID once the ring reports one, instead of being locked in.
- After a set-key ACK or status `0`, the owner recomputes local health and requests daily activity,
  sleep, and temperature (Kotlin `refreshHealthAfterGoMore`). These requests are best effort; the
  sync text reports how many were acked.
- `applied`/`localActive` become true only after an OK set-key ACK; rejected/timeout remains
  false and unconfirmed.
- pkey bytes are never logged. The TX log entry is marked `redacted: true` with `hex: '[redacted]'`,
  summaries omit the key, and UI state exposes only a short masked preview (first/last 4 chars).
- `observeSystemPacket` also applies unsolicited Config 1/2 and key-status responses received
  while no waiter is pending.

### Binding guard (`bindG2ToR1`)

`evaluateG2Binding(snapshot)` allows modeled binding on the emulator after R1 pairAuth succeeds and the app has both synthetic G2 lens addresses. The emulator runs the stock R1 firmware and binding requires its acknowledgement. OS bonding remains skipped. On iOS, CoreBluetooth identifiers cannot supply lens MAC addresses. Android hardware binding requires all of the following:

1. transport capabilities report `backend === 'hardware'`, `macAddress === true`, `bondControl === true`;
2. `snapshot.r1.osBond.status === 'bonded'` (confirmed OS bond);
3. both G2 right and left devices exist in the snapshot with valid MAC addresses.

Otherwise the action fails with `binding_unavailable` / `R1_G2_BIND_UNAVAILABLE`, writes nothing,
and leaves `binding.status = 'unavailable'`. On success the reversed 6-byte right MAC and reversed
6-byte left MAC are sent in the `linkToGlasses` payload, and the TX log is redacted
(`R1_LINK_GLASSES`).

### Notification parser and local data

- `buildHealthFrame(packet, {epochMs, offsetMinutes})` uses `R1HealthProtocol.parse` for generic
  base fields plus documented layouts: activity daily (7-byte items), narrow/wide common daily
  (including an 8-bit or 16-bit latest byte), all-day activity, sleep (stages + field 97 + nested
  HR/HRV/SpO2 period series), and point frames. Signed values are normalized to Kotlin-style
  signed 32-bit numbers (`| 0`, `s16`/`s32`). Raw payload hex is preserved uppercase.
- ACK frames are still stored as RAW frames but with `values = {}` and an `ACK ...` summary.
- Truncated/inconsistent payloads add no invented structured values and never throw.
- `GoMoreLocal.buildObservedHealth` reports only received R1 frames. Unknown measurements remain null.
  `buildOfflineHealth` is a separate synthetic demonstration with explicitly labeled output.
  Hardware, Renode and unknown-backend frames use separate files. Legacy unscoped frames stay on
  disk and are not imported because their origin cannot be determined.
- Presenters use `doubleToInt`/`formatFixedDecimal` semantics (truncating Kotlin-style integers,
  fixed decimal formatting) for vitals, sleep/sport lines, and series text.

### RAW persistence / storage injection

`GoMoreRawRepository` serializes load/append/export/clear/ready JSON through an internal queue and
uses a generation counter so an in-flight initial load cannot resurrect cleared data and frames
captured during load are merged. If the initial read fails, the next append or export reads and
merges the file before writing; if that read also fails, the write is skipped, the frame stays in
memory, and `storageError` stays set. `GoMoreRawStore` owns TSV format and the 2000-line cap.

Injected port:

```ts
interface TextFileStorage {
  read(file: string): Promise<string | null>;
  write(file: string, content: string): Promise<void>;
  remove(file: string): Promise<void>;
}
```

- `MemoryTextFileStorage` — tests.
- The app passes `createDocumentStorage(...).health` from `src/storage/document-storage.ts`, which
  keeps each file in the app Document directory and replaces it atomically.
- Files: `go_more_raw.hardware.tsv`, `go_more_raw.renode.tsv`, `go_more_raw.unknown.tsv`, transport-scoped `go_more_raw_export.<backend>.tsv`, `health_ready.json`, `gomore_pkey.txt`.
- `exportReadyJson()` writes the local health snapshot (no key material) and sets
  `readyJsonReady`.

## Firmware pinning and provisioning

`DEFAULT_FIRMWARE_PINS` pins official artifacts from protocol constants:

- G2 EVENOTA `EvenOta.VERSION` (`2.5.1.12`), whole-bundle SHA-256, 6 components, and Apollo main
  component SHA-256/size.
- R1 `R1DfuProto.VERSION` (`2.5.1.0007`), `application.dat` hash/size and `application.bin`
  hash/size, signed init packet, application version 3, hardware version 52.

`PinnedFirmwareVerifier` parses/validates the EVENOTA bundle, parses the signed Nordic init packet
(`parseR1InitPacket` / `validateR1InitPacket`), verifies `application.dat` / `application.bin`
sizes and hashes, and checks firmware size, versions, hash type 3, and 64-byte signature presence. It does not authenticate the signer. Any
mismatch surfaces `FirmwareVerifyError` codes (`invalid_g2_bundle`, `g2_pin_mismatch`,
`r1_pin_mismatch`, malformed init packet) before BLE connect.

For archived R1 2.5.0.0005, select `R1DfuProto.PREVIOUS`, `FIRMWARE_R1_PREVIOUS_SPEC` and `PREVIOUS_R1_FIRMWARE_PINS` explicitly. The Example keeps hardware R1 DFU unavailable until the signer and transfer behavior can be verified.

### `FirmwareCachePort` wiring contract

```ts
type FirmwareCacheRead<T> =
  | { status: 'hit'; value: T }
  | { status: 'miss' }
  | { status: 'error'; message: string };

interface FirmwareCachePort {
  readG2Bundle(version: string, signal?: AbortSignal): Promise<FirmwareCacheRead<Uint8Array>>;
  readR1Package(
    version: string,
    signal?: AbortSignal,
  ): Promise<FirmwareCacheRead<{ dat: Uint8Array; bin: Uint8Array }>>;
}
```

The app backs this port with the verified cache in [`src/firmware`](../../firmware/README.md):

```ts
const cache = createVerifiedFirmwareCache(firmwareCache, readFirmwareFile);
```

`createVerifiedFirmwareCache(service, readFile)` calls `service.ensure(device, { signal })` with the
transfer's signal, so cancelling a transfer aborts a stalled download. `ensure` downloads on
demand and checks the pinned size and SHA-256, then reads `bundle.bin` or
`application.dat`/`application.bin` from `files[].uri` through the `FirmwareFileReader` port.
`readFirmwareFile` is the Expo reader. An `ensure` failure, a version other than the pinned one, or
an unreadable file is a cache error.

`FirmwareProvisioner` reads the cache and verifies the bytes. A miss fails with `cache_miss` and a
cache error with `cache_error`.

### `FirmwareTransportPort` wiring contract

```ts
interface FirmwareConnection {
  readonly role: Exclude<DeviceRole, 'unknown'>;
  readonly generation: number;
  readonly mtu: number;
  readonly connected: boolean;
  readonly capabilities?: TransportCapabilities;
  write(characteristic: string, data: Uint8Array, withResponse?: boolean): Promise<Outcome<void>>;
  subscribe(characteristic: string): Promise<Outcome<void>>;
  requestMtu(bytes: number): Promise<Outcome<number>>;
  onNotification(listener: (n: GattNotification) => void): () => void;
  onDisconnected?(listener: () => void): () => void;
  disconnect(): Promise<void>;
}

type FirmwareLinkProfile = 'g2_ota' | 'r1_dfu_buttonless' | 'r1_dfu_bootloader';

interface FirmwareTransportPort {
  connectFirmware(
    device: ScannedDevice,
    profile: FirmwareLinkProfile,
    signal: AbortSignal,
  ): Promise<Outcome<FirmwareConnection>>;
}
```

A real `GattConnection` already satisfies `FirmwareConnection` structurally, and a `GattTransport`
satisfies `FirmwareTransportPort`: each `connectFirmware` opens a fresh connection with its own MTU
and characteristic discovery, separate from the session's R1/G2 links.

The profile names the service set the link must discover, as Kotlin `FirmwareGatt.connectConfigured`
does (`packages/react-native/src/firmware-profiles.ts`); the role's application services are not required.
A missing service fails with `service_not_found`, a missing characteristic with
`characteristic_not_found`, and the link is closed.

| Profile | Roles | Required |
|---|---|---|
| `g2_ota` | `g2_r`, `g2_l` | OTA data `1001` (`0001`, `0002`) and control `5450` (`5401`, `5402`) |
| `r1_dfu_buttonless` | `r1` | FE59 with buttonless `8EC90003` |
| `r1_dfu_bootloader` | `r1` | FE59 with control `8EC90001` and packet `8EC90002` |

The app passes the session's own `GattTransport` (ble-plx on hardware, the raw GATT bridge on the
emulator). A session without a transport (config error) gets a port that fails every connect with
`firmware_transport_unavailable`.

The bootloader peer is the same device id, as in Kotlin, which reconnects to the same
`BluetoothDevice`. A ring already in its bootloader advertises as `DfuTarg`, which the classifier
scans as R1, so DFU can start from that device and takes the bootloader-mode path. Unverified on
hardware: a bootloader that advertises a different address (Nordic without bond sharing) is a
different ble-plx device id, so DFU must then be started from the scanned `DfuTarg` device.

### `ReleaseSessionRole` wiring contract

```ts
type ReleaseSessionRole = (role: 'g2_r' | 'g2_l' | 'r1') => Promise<void>;
```

Before a transfer connects, the owners release the session's own link, as Kotlin calls
`disconnectG2()` / `disconnectRing()`: G2 OTA releases `g2_r` then `g2_l`, R1 DFU releases `r1`.
If the release throws, the update fails with `session_release_failed` and never connects. A
transfer owns its `FirmwareConnection`, so `cancelWaitersForRole` does not stop it; only
`cancel()`, `dispose()`, and session dispose (`cancelAllWaiters`) do. An owner holds its run from
the session release through the end of the transfer: a second `start()` in that window is rejected
as busy, and a cancel or dispose during the release ends the run as `cancelled` before it connects.

## G2 OTA state machine (`G2OtaTransfer`)

- Input validation: side/role match (`g2_r` for RIGHT, `g2_l` for LEFT), device name classification
  must confirm the same side (`wrong_g2_side`, `g2_side_unverified`). A corrupt cached bundle fails
  as `invalid_g2_bundle` before any connect.
- Fresh connection, `DATA_NOTIFY` + `CTRL_NOTIFY` subscriptions, MTU request; MTU below 243 fails
  `g2_ota_mtu_low` before any OTA frame. Capability `g2Ota: false` fails `g2_ota_unsupported`.
- Frames use the G2 EVENOTA envelope (`0xAA 0x21`, 232-byte chunks) with CRC16 per message.
  Heartbeat frames go to `CTRL_WRITE` without response; OTA control/blocks go to `DATA_WRITE`
  without response.
- ACK matching follows Kotlin `FirmwareUpdater.kt` `awaitAck`: notifications that arrive while no
  ACK is awaited are dropped (Kotlin drains them before each send), and the awaited ACK is matched
  by opcode only. The ACK frame carries a sequence, but whether the glasses echo the request
  sequence has not been verified on hardware, so the sequence is not used for matching.
- BEGIN failures retry with a fresh connection up to `beginAttempts` and reset sequence counters.
  Ack timeout/rejection is surfaced.
- Each component: `FILE_CHECK` with its 128-byte header, then 4096-byte blocks (last block
  partial). Each block first sends the control marker (`SID_CONTROL`/`BLOCK`) then the fragmented
  block (`SID_BLOCK`) in 232-byte chunks. ACK status `0` succeeds; NAK (`CRC_ERR` etc.) retries the
  same block with a new sequence after `nakRetryDelayMs`; an ACK timeout never resends the same
  block — it restarts the component from `FILE_CHECK`. Component attempts are bounded
  (`componentAttempts`).
- Each component waits up to 300 seconds for `END` acknowledgement. A missing response
  stops the transfer without replaying the component. A final `UPDATING` or `SYS_RESTART`
  enters `restarting` and waits `rebootWaitMs`. Completion records protocol acceptance.
  It does not verify the installed version.
- `cancel()`/`dispose()` abort waits, clean up subscriptions/timers, and disconnect. ACKs whose
  opcode does not match the awaited one are ignored.

## R1 DFU state machine (`R1DfuTransfer`)

- Input validation: device role must be `r1`, name family R1 (or unknown), package verified from
  cache before BLE. Capability `r1Dfu: false` and wrong connected role fail early.
- Application-mode path: connect with `r1_dfu_buttonless` and subscribe buttonless, write
  `ENTER_BOOTLOADER` (`0x01`) with response, wait for disconnect (short fallback timeout on the emulator
  backend), then reconnect with `r1_dfu_bootloader`. If the buttonless connect or subscribe fails
  with a non-security error, assume the ring already runs the bootloader; security/bond errors
  are surfaced with pairing guidance.
- Bootloader connection: subscribe `DFU_CONTROL`, request MTU 23, reject MTU <23. Control writes
  (`SELECT`, `CREATE`, `SET_PRN`, `CALC_CRC`, `EXECUTE`) use write-with-response and await a
  response matching opcode; packet writes use write-without-response in 20-byte fragments.
- Init object (`application.dat`): `SET_PRN(0)`, `SELECT(COMMAND)`, resume if offset/CRC match
  (execute already-complete; otherwise write remaining + CALC_CRC + EXECUTE), else CREATE, write
  fragments, CALC_CRC, verify exact offset + CRC32, EXECUTE. Selective object size limit is
  surfaced as `r1_dfu_max_size`.
- App objects (`application.bin`): `SET_PRN(12)`, `SELECT(DATA)` with max object size (a reported
  size of 0 falls back to 4096, as in Kotlin), resume rules:
  - offset == app length with matching CRC -> EXECUTE resent, already complete;
  - offset at exact object boundary with matching CRC -> EXECUTE resent, continue from there;
  - offset mid-object with matching CRC -> write remaining fragments to object boundary, CALC_CRC
    verify, EXECUTE, continue;
  - offset CRC mismatch -> rewind to the last object boundary (`R1_DFU_REWIND`) and transfer
    complete objects from there.
  Each object uses CREATE at the current offset, fragments, PRN receipts every 12 packets
  (offset + CRC validated against source prefix), final CALC_CRC verified against full source
  prefix, then EXECUTE. CRC/PRN mismatches retry the object from CREATE up to `objectAttempts`;
  exhausting retries fails without executing that object.
- Security/bond failures from connect, buttonless write/subscribe, or packet/control write are
  detected (`bond|auth|sec|encrypt|pair|smp|not paired`) and reported with an actionable
  OS-bond/encrypted-ring message. No fabricated flash-complete state: only a successful final
  EXECUTE plus all object ACKs marks transfer `completed`.

## Integration

```ts
const feature = createHealthFirmwareFeature(host, r1Link, {
  storage: myTextFileStorage,              // explicit real adapter
  r1Delegate: { retryPair, syncTime },     // central R1Protocol methods
  firmware: {
    releaseSessionRole: myReleaseSessionRole, // disconnects the session link for a role
    transport: myFirmwareTransport,        // fresh FirmwareConnection per connect
    cache: createVerifiedFirmwareCache(firmwareCache, readFirmwareFile),
  },
});
```

- Register `feature` itself as one `CompanionSession` feature (see `src/features/app-features.ts`).
  The app factory takes `releaseSessionRole` and `transport` from the session's
  `SessionFeatureContext` (`releaseRole` disconnects that role's link through the session), and
  `src/runtime.ts` supplies the verified cache.
  The session routes decoded R1 packets to health and DFU, G2 messages to OTA (which ignores normal
  app frames and uses dedicated firmware GATT connections), and runs `onR1Ready` after R1 pairing.
- The UI follows the Kotlin app: health and firmware live in the Apps tab sections, whose
  `action.glassapps.*` buttons call `feature.actions` through `src/features/apps-delegates.ts`.
  That file also maps `createHealthFirmwarePresenter(healthFirmwareStateOf(snapshot), snapshot)`
  into the sections' state rows.
- Feature cleanup: call `feature.dispose()` (cancels waits/transfers, awaits repository init).

## Unsupported / intentionally out of scope

- Background completion and suspended-JS execution. Transfers require the app to stay foregrounded;
  force-quit/backgrounding aborts or loses the transfer. The UI shows this note.
- Automatic/background network firmware download. `ensure` downloads only when the user starts an
  update, and the bytes still go through pin verification.
- Physical firmware flashing on real hardware is not exercised by tests; tests use fake
  protocol peers and tiny fabricated valid-structure fixtures in an in-memory fake cache.
- G2 normal app-message handling inside the OTA state machine (OTA uses dedicated channels).
- R1 DFU over main R1 notification characteristics (DFU uses FE59 control/packet channels).
- No firmware blobs are stored in the repository or tests.
- The health owner probes R1 device info on first use of a firmware-dependent command and caches
  the version for that connection. For stock `2.5.0.0005`, test open/close and sleep force-awake
  use status `0x02`. Force-awake and all-day activity complete after the GATT write because the
  firmware emits no ACK. Temperature and sport run control are unavailable on this version.
  Daily refresh and module history skip temperature on that firmware.

## Tests

```bash
pnpm --filter @odd-realities/example typecheck
pnpm --filter @odd-realities/example test
```

Feature tests live in `apps/example-react-native/tests/features/health/`:

- `raw-storage.test.ts` — persistence/clear/merge.
- `frame-parser.test.ts` — daily/sleep/point layouts, signed values, corrupt/truncated payloads, ACKs.
- `health-owner.test.ts` — local offline health, Config/key flows, redaction, binding guard, exact
  ACK matching, command wire coverage, central delegation, cancel.
- `firmware-cache.test.ts` — pins/init packet/verifier, cache miss/error, verified cache adapter.
- `g2-ota.test.ts` — BEGIN retry, fragment scheduling, NAK vs timeout behavior, retries, restart,
  stale ACKs, MTU/transport/side guards, heartbeat, cancel/dispose.
- `r1-dfu.test.ts` — buttonless/fallback, fragmentation, PRN/CRC checks, resume/rewind/complete,
  retries/exhaustion, security/bond errors, timeout/cancel/dispose/guards.
- `firmware-owners.test.ts` — feature integration, cross-device independence (health + G2 OTA +
  R1 DFU concurrent), guards, session release, cancellation hooks, error-state surfaces.
