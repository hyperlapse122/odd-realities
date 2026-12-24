# @hyperlapse122/odd-realities-protocol

Pure TypeScript codecs and domain helpers migrated from the Kotlin protocol and
app utilities. Modules in `src/` do not read the wall clock, the ambient time
zone, the filesystem, or the network.

## Scope and distribution

This package provides platform-independent codecs and data helpers. It does not
connect to a device or supply React Native native bindings. The `transport`
entry point describes messages used by the emulator bridge and GATT metadata.
The public exports are the package root and `@hyperlapse122/odd-realities-protocol/transport`.
Exports currently include legacy application helpers as well as protocol codecs.
Their presence does not establish that every operation has been verified against
all firmware versions. The API may change before the first stable release.

To create a local test archive, run the following from the repository
root. Both workspace and archive imports use the JavaScript and declarations
in `dist`. Rebuild after editing the source. Packing runs the build automatically.

```sh
pnpm --filter @hyperlapse122/odd-realities-protocol build
pnpm --dir packages/protocol pack --pack-destination /tmp
```

## Provenance and verification

The TypeScript implementation was migrated from this repository's Kotlin
implementation. The golden test fixture was captured with
`scripts/capture-kotlin-vectors.mjs` from the Kotlin code in `examples/android`.
The fixture records the Kotlin source digest used by that process. Matching that
implementation establishes parity for the captured cases, not independent
proof of correctness or permission to redistribute upstream material. The
origin and rights of underlying protocol constants, codecs, fixtures and their
Kotlin predecessors require a separate provenance review before publication.
No manufacturer software or firmware is required to build this package. Some
firmware integration tests are opt-in. Run `pnpm test:firmware` from this
package after caching both official G2 bundles. From the repository root, run
`python3 knowledge/tools/update/fetch_firmware.py ensure --device g2` and repeat
with `--version 2.5.1.12`. The latest pin is 2.5.1.12. For a previous capture,
call `EvenOta.assertPinned(bundle, '2.5.0.14')`. The normal suite skips this test, and the opt-in command fails if the
fixture is unavailable.

## Controller obligations

The package does not choose local time or timestamps for callers.

- `RingProtocol.timeSync(seq, unixSec, timezoneHours)` requires both the Unix
  second and the ring timezone offset in whole hours. Protocol code never reads
  the system time zone.
- `systemTime(dateProvider, timeZoneProvider)` is the caller-facing adapter for
  that call. It requires an injected date provider (`now(): Date`) and time zone
  provider (`offsetMinutesAt(epochMs): number`, east-positive minutes). The
  controller supplies the device's current date and local offset for that
  instant, then passes the returned `unixSec` and `timezoneHours` to `timeSync`.
  `timezoneHours` truncates toward zero like Kotlin's offset-millis division.
- Civil date formatters (`formatDay`, `formatMonthDayTime`, `formatHourMinute`,
  `formatMonthDayWeekday`) take an explicit `offsetMinutes` argument, east of
  UTC. The default is `0` (UTC) so tests and golden vectors stay deterministic;
  controllers pass the local offset for user-facing dates and times.
- `GoMoreLocal.buildOfflineHealth(nowSec, seed, rawFrames, offsetMinutes)` takes
  an explicit current second and optional local offset. `GoMoreLocal.readyJson`
  requires `generatedAtMs`. `MockBackend.aiAnswer` requires `nowMs`. Controllers
  pass `Date.now()` (or `Math.floor(Date.now() / 1000)` for `nowSec`) explicitly.

## Numeric semantics

- `GoMoreLocal` uses JVM-compatible conversions: `doubleToInt` saturates and
  maps `NaN` to `0`, and `roundToInt` rounds ties toward positive infinity with
  the same saturation. Decimal fields use JVM `Formatter`-compatible fixed
  formatting on the shortest JVM decimal representation. For example, `36.15`
  at one decimal is `36.2`, and `2.675` at two decimals is `2.68`, including
  negative ties. `readyJson` rejects non-finite decimal values with a
  `RangeError` instead of writing invalid JSON tokens. Kotlin's formatter would
  write `NaN` or `Infinity` into the JSON text.
- `formatJavaDouble` decodes IEEE-754 bits and uses exact `BigInt` rational
  comparisons. It selects the shortest decimal that round-trips, then selects
  the closest candidate with JVM tie rules. It covers every finite double,
  including subnormal values such as `Number.MIN_VALUE`, which formats as
  `4.9E-324`. The outer formatter handles signed zero, `NaN`, and infinities.
  Production formatting does not invoke Java or native code, and it does not
  derive digits from `String(number)`.
- `isKotlinBlank` matches Kotlin `Char.isWhitespace`, including U+001C through
  U+001F and the Unicode line and paragraph separators. U+00A0, U+2007,
  U+202F, and U+FEFF are not blank.
- `R1HealthFrameUi.epochMs`, `MockNote.id`, and `MockQuickItem.id` hold signed
  64-bit values as a safe `number` or a `bigint`. `GoMoreRawStore` parses and
  writes the full signed range and returns `null` for invalid or out-of-range
  TSV values. `append` returns `false` instead of writing an unrepresentable
  frame. `GoMoreLocal` sorts legacy records by exact 64-bit timestamp and uses
  the current timestamp only when a record's timestamp is outside its safe
  display range, rather than dropping the record.

The optional differential check compares 2,000 deterministic bit patterns with
`Double.toString` on the local JDK. It needs Node.js with TypeScript stripping
and a JDK, but it changes no fixture or source file:

```sh
node --experimental-strip-types packages/protocol/scripts/differential-jvm-double.mjs
```

Pass `--count N` to select a larger deterministic sample, up to 1,000,000.

## MiniJson notes

`MiniJson` is a bridge helper, not a strict JSON validator. It accepts the
ASCII digit forms used by the bridge (including Kotlin's lenient leading-zero
and trailing-dot forms) and rejects non-ASCII digits everywhere. Kotlin's
`Char.isDigit()` scanner admits some Unicode digit spellings for integers; this
TypeScript port intentionally does not, so do not present it as full Kotlin
`MiniJson` parity or as a general valid-JSON validator.

Integers stay in the signed 64-bit range, returned as a safe `number` or
`bigint`. Parsed real numbers use Kotlin/Java `Double.toString` text on
stringify: `1.0` stays `1.0`, `-0.0` stays `-0.0`, `1e+21` becomes `1.0E21`,
`0.0001` becomes `1.0E-4`, and `2.5` stays a plain number and `2.5`. A real
value that would otherwise be indistinguishable from an integer is returned as
`MiniJsonReal`; `stringify` accepts that wrapper for explicit real output.
Non-finite values serialize as `null`. `__proto__` is parsed and stringified as
an ordinary own key without changing object prototypes.

### R1 init packets

`R1DfuProto.VERSION` identifies the 2.5.1.0007 pin. `R1DfuProto.PREVIOUS` retains the 2.5.0.0005 hashes and sizes for explicit archived-package validation. Package pins verify bytes and do not authenticate a signer or establish hardware compatibility.

`parseR1InitPacket(dat)` reads the signed command's `signatureType` separately from `bootValidationTypes`. Call `assertValidR1InitPacket(packet, { firmware: bin, requireSigned: true })` to compare the declared length and Nordic SHA-256 with the actual application bytes. The check covers the digest and signature structure only. Keep the original signed pair and verify independent release pins. See the [inspection procedure](../../knowledge/docs/analysis/release-251.md).

### R1 health frames

`R1HealthProtocol.parse(packet, { allowHeuristics: false })` keeps the metric and frame summary but skips heuristic sensor values and the zero fallback for truncated sport calories. The Example uses this mode before decoding the individual daily and point layouts. Omitting the option preserves legacy parsing. Do not treat daily headers as point measurements.
