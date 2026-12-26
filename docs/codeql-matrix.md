# Action matrix CodeQL findings

## Alert 10, regular expression supplied to `--only`

The CLI accepts a JavaScript regular expression intentionally. The documented examples in
`apps/example-react-native/README.md` include substring and anchored matches. `matrix-parallel.mjs`
passes its own `--only` argument as an individual child-process argument. No workflow under
`.github/workflows` currently supplies this flag. A caller can nevertheless supply a pattern
that takes excessive time to match.

The selector now runs the same JavaScript regular expression against the action names in a worker.
The host terminates that worker after two seconds and reports an error. Invalid expressions also
fail. This keeps lookaheads, alternation and existing patterns while placing a time bound on the
whole filtering operation. Selection occurs before the output directory is cleared. The tests in
`apps/example-react-native/tests/matrix/filter-driver.test.ts` cover selection, invalid syntax and a pattern
that does not finish within its limit.

## Alert 6, result sequence used to select a callback

`DriverChannel.send` creates every callback stored in `pending`. Each callback closes over a
local timer and its own Promise resolver. The driver result's `seq` is checked as a positive safe
integer, then used solely as a Map key. Result data cannot supply a function or choose an arbitrary
method to invoke. A matching result can complete its pending request, while an unknown or
duplicate sequence finds no callback. The channel listens on loopback.

The result-routing test sends malformed, unknown, duplicate and valid sequences over HTTP and
checks that the two pending requests receive their own values. This finding is an individually
reviewable disposition of the callback-selection warning. It does not establish authentication of
local clients or assess other uses of the returned result.

## Alert 11, child executable and path arguments

The reported paths start at the script module URLs in action-matrix.mjs and
matrix-parallel.mjs. They identify the checkout, not an executable override.
The parallel runner passes the script path as one argument to Node. The workbench
runs the checked-in matrix-gpui.sh with the checkout's target/debug/even-emu-gpui
as its first argument. MATRIX_OUT and MATRIX_BUILD_DIR select output and build
locations. Neither selects the program passed to spawnGroup.

Previously the child environment's PATH selected Node and Bash. The helper now
uses the current Node executable, system Bash (/bin/bash or the NixOS system
profile) and /bin/sh for the shell test. The driver tools `pnpm`, `python3` and
`xcodebuild` are still found on PATH. It rejects other names and keeps shell
expansion off. The checkout and toolchain must still be trusted. The child-group
tests exercise both production commands with an empty PATH, an unsupported
absolute path, failed startup and process-group shutdown.

## Alert 7, lock holder fixture

The test now starts a static module with the directory, lock name and mode as
separate arguments. The lock tests run in a path containing whitespace, a quote,
a dollar sign and Korean text. SIGTERM must still exit with status 143, the
prepended listener must see the lock, and the file must be gone after exit.
