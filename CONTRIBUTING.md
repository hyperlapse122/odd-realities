# Development

Use Node 26, pnpm 12.31.0, Python 3.12+, OpenSSL, Git and Rust 1.100.1 for the GPUI workbench.
With mise activated, run `mise install` at the repository root to install
the versions in [mise.toml](mise.toml), including cargo-nextest. Its install
hook then runs `pnpm install --frozen-lockfile`. If that fails, mise prints only
a warning, so run the command again yourself. Install OpenSSL and Git
separately. Without shell activation, prefix commands with `mise exec --`.
[t3.json](t3.json) makes T3 Code run this setup when it creates a worktree.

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

For the full parallel test run, prepare the emulator prerequisites below,
then run `pnpm --filter @hyperlapse122/odd-realities-emulator build` after `pnpm build`.
The emulator tests load the native Node addon from that build. Run
`pnpm test:parallel` for all four suites or `pnpm test:parallel protocol example`
for the SDK and example without the emulator.

Use BUILD_ANDROID=1 for a debug APK with Android SDK 37, JDK 17 and
NDK 27.1.12297006. The script prints its temporary directory so you can
inspect the installed packages, native registration and bundles. Use BUILD_IOS=1 on macOS
with Xcode and CocoaPods for native iOS verification. Run the
[example smoke tests](apps/example-react-native/README.md) separately. Firmware-backed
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

## Agent skills

`pnpm install` links the Expo agent skills into `.agents/skills` for Codex and
`.claude/skills` for Claude Code. If you set `skills.dirs` in your global pnpm
configuration, that list replaces these directories. Git ignores the links.

[package.json](package.json) pins the skill repository to a full commit SHA.
`permissions` in [pnpm-workspace.yaml](pnpm-workspace.yaml) lists the skills to
link. To add or remove a skill, edit that list. To update the skills, change the
SHA. Then run `pnpm install` and commit the changed files with `pnpm-lock.yaml`.
If `python3 scripts/licenses.py` then reports `expo-skills`, review its new
`LICENSE` file and update the hash in that script.
See [Agent Skills](https://pnpm.io/agent-skills) in the pnpm documentation.

## SDK changesets

For a releasable SDK change, run `pnpm changeset` and commit the new file
under `.changeset/` with your change. Select the affected packages and choose
a bump for each. Before 1.0, use a minor bump for breaking changes and a
patch bump for compatible fixes. Write the summary for package consumers.
Changesets adds the matching protocol peer pin and a React Native release
when a protocol bump moves outside that pin. App, emulator, and repository
tooling changes need a changeset when they change a published SDK package.

## Prepare and publish an SDK release

1. Open a release PR from main. Run `pnpm changeset status` to review the
   pending releases. To start a preview series, run `pnpm changeset pre enter next`.
   For the stable release after a preview series, run `pnpm changeset pre exit`.
2. Run `pnpm changeset version` and review the versions, protocol peer pin,
   and package changelogs. Commit the generated updates, including any change
   to `.changeset/pre.json`. Run `pnpm install` to refresh the lockfile if needed.
   Add a compatibility inventory record for each new package version.
3. Run `pnpm build`, `pnpm test:scripts`, and `bash scripts/consumer.sh` to verify
   package archives and exact peer installation locally. Merge the release PR
   and wait for SDK CI on main to pass.
4. Create and push one signed `v`-prefixed batch tag at the tested main tip.
   Use a unique SemVer tag such as `v0.1.0-next.2` or `v0.1.0`. Calendar
   versions are forbidden, even when they parse as SemVer. Increment the
   prerelease number for each preview in the series. The tag identifies the
   release batch. Package versions come from their manifests.
   Run `gh api --paginate repos/{owner}/{repo}/releases --jq '.[] | select(.draft == false) | .tag_name' > /tmp/sdk-tags`
   and `python3 scripts/sdk_release.py --tag <tag> --published /tmp/sdk-tags` to inspect the batch before
   dispatching **Release SDK** on that tag.
5. Check the GitHub release and verify `SHA256SUMS`. Run both native consumer
   builds with `FROM_REGISTRY=1` before announcing availability.
   For an emulator release, run `bash scripts/emulator-consumer.sh` with the published
   versions and the prerequisites in the [emulator installation guide](apps/emulator/docs/consumer.md).

The workflow compares package versions with the nearest previous published release tag
on main and publishes the changed packages in dependency order. During a
preview series, the Changesets tag controls the npm dist-tag and the GitHub
release is marked as a prerelease. After `pre exit` and `version`, the workflow
uses `latest` and creates a stable GitHub release. Protect the release
environment and release tag creation.

An emulator release builds the Linux x64 glibc and macOS arm64 addons on their
respective CI runners and assembles them into one archive. For a local archive
test, run `pnpm --dir apps/emulator build:prebuilt` and
`bash scripts/emulator-pack-smoke.sh` on either platform.

## Pull request titles

Use `type: description` or `type(scope): description`. The scope must be
nonempty and contain no whitespace or parentheses. Add `!` before the
colon for a breaking change, as in `feat(sdk)!: replace the session API`.

Choose a lowercase type from `build`, `chore`, `ci`, `docs`, `feat`, `fix`,
`perf`, `refactor`, `revert`, `style` or `test`. The title check runs again
when you edit the PR. Squash merges use the PR title as the default commit
subject and the PR description as the body.
