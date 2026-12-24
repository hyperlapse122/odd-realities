# Development

Use Node 26, pnpm 12.29.0, Python 3.12+, OpenSSL, Git and Rust 1.100.1 for the GPUI workbench.
Run these commands at the repository root. Keep external inputs outside the checkout.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --filter @hyperlapse122/odd-realities-protocol typecheck
pnpm --filter @hyperlapse122/odd-realities-protocol test
pnpm --filter @odd-realities/example typecheck
pnpm --filter @odd-realities/example test
pnpm test:scripts
python3 -m unittest discover -s knowledge/tools/update/tests
python3 -m unittest discover -s scripts
python3 scripts/compatibility.py
python3 knowledge/tools/update/verify_assets.py
python3 scripts/public-check.py
python3 scripts/licenses.py
cargo test --locked -p even-emulator-core -p even-emulator-bridge --lib
bash scripts/consumer.sh
```

Use BUILD_ANDROID=1 for a debug APK with Android SDK 37, JDK 17 and
NDK 27.1.12297006. The script prints its temporary directory so you can
inspect the installed packages, native registration and bundles. Use BUILD_IOS=1 on macOS
with Xcode and CocoaPods for native iOS verification. Run the
[example smoke tests](apps/example/README.md) separately. Firmware-backed
checks require authorized inputs and the [emulator prerequisites](apps/emulator/README.md).
With the external cache prepared, run
`pnpm --filter @hyperlapse122/odd-realities-protocol test:firmware` and
`cargo test --locked -p even-emulator-core -p even-emulator-bridge -p even-emulator-cli`.

For a contribution, describe the observed behavior, version, environment and
reproduction steps. Include a synthetic regression case and update the matrix.
Distinguish inferred wire meanings from hardware observations. Use the public
imports in examples. Keep private device identifiers, logs, recordings, firmware,
official packages, extracts and decompiled text out of patches and issues.
Document source, license and changes for every new third-party asset.
Run the current-tree checks on the proposed merge result. Review provenance
even when checks pass.

By submitting a contribution you agree to license your original work under
the terms for its file type in [NOTICE](NOTICE). Identify third-party material
and its terms separately. Do not submit work you lack authority to license.
Follow the [code of conduct](CODE_OF_CONDUCT.md).

For a registry smoke test, authenticate with GitHub Packages as in the README,
then set `FROM_REGISTRY=1` when running the consumer script. It creates a
new project and a separate package store. Never commit tokens or local registry
configuration with credentials.

For a release, update both package versions, the protocol peer requirement,
the compatibility record, README and changelog together. Run CI on main.
Create a signed v-prefixed tag at the tested tip, push that tag and dispatch
Release SDK on that tag. Protect the release environment and tag creation.
Check each package's repository link and visibility, verify SHA256SUMS and run
both native consumer builds from the registry before announcing availability.

## Pull request titles

Use `type: description` or `type(scope): description`. The scope must be
nonempty and contain no whitespace or parentheses. Add `!` before the
colon for a breaking change, as in `feat(sdk)!: replace the session API`.

Choose a lowercase type from `build`, `chore`, `ci`, `docs`, `feat`, `fix`,
`perf`, `refactor`, `revert`, `style` or `test`. The title check runs again
when you edit the PR. Squash merges use the PR title as the default commit
subject and the PR description as the body.
