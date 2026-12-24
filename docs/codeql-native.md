# Native binding CodeQL investigation

The Rust analysis on commit `c14ca708c1baae406b39f756dc887405a503197a` reported two `rust/access-invalid-pointer` alerts. These dispositions concern the locked versions and should be revisited when napi-rs changes. A successful lifecycle test does not prove the absence of undefined behavior.

## Alert 12, GattBridge

The SARIF code flow begins at `wrapped_val = null_mut()` and ends at the reference conversion generated for `#[napi] GattBridge`. Both shared and mutable conversion paths are reported. In `napi-derive-backend` 9.0.0, the generated code calls `napi_unwrap`, checks its status, validates the class type tag, and registers a native borrow before producing the reference. In `napi` 3.17.0 that borrow acquisition rejects null and conflicting borrows. With the enabled `napi9` feature, the class tag also rejects another class. The null initialization is an out-parameter and is not itself evidence that the dereference receives null. The generated conversion can be inspected with `RUSTC_BOOTSTRAP=1 cargo rustc -p even-emulator-node --lib -- -Zunpretty=expanded`.

The bridge stores its own `Arc<Mutex<Option<Bridge>>>`. `close()` clones that Arc into an async task, atomically takes the bridge under the mutex, and closes it at most once. `Bridge::start` retains an `Arc` to the session. `apps/emulator/tests/native/lifecycle.mjs` exercises three start/close cycles, concurrent duplicate closes, wrong-class arguments, bridge collection without an explicit close, and explicit emulator close with a bridge outstanding. The Vitest wrapper runs it in a Node process with `--expose-gc`.

## Alert 13, Emulator

The second SARIF flow names the separate `#[napi] Emulator` class and follows the same generated shared and mutable conversions. `Emulator` owns an `Arc<EmulatorSession>`. The bridge clones that Arc during synchronous `GattBridge.start`, and does not retain the generated borrowed `&Emulator`. `Emulator::drop` stops a started session while the bridge's clone keeps its allocation alive. napi-rs defers finalization while a registered native borrow is held.

The same lifecycle test releases the JavaScript emulator wrapper while the bridge remains reachable, forces garbage collection until its `WeakRef` clears, calls bridge service and then closes the bridge. This checks the observable ownership path with actual firmware and Renode. It does not exercise every Node runtime, finalization schedule, or upstream unsafe implementation.

## Dependency and evidence

`Cargo.lock` pins `napi` 3.17.0, `napi-derive` 3.8.0 and `napi-derive-backend` 9.0.0. The first and last crates identify upstream commit `3aec61ffbbb72d9da45dbd2a7b84dfb8aef3836b`. See the [generated conversion source](https://github.com/napi-rs/napi-rs/blob/3aec61ffbbb72d9da45dbd2a7b84dfb8aef3836b/crates/backend/src/codegen/struct.rs) and [borrow validation](https://github.com/napi-rs/napi-rs/blob/3aec61ffbbb72d9da45dbd2a7b84dfb8aef3836b/crates/napi/src/bindgen_runtime/native_borrow.rs). Crates.io listed `napi` 3.18.0 and `napi-derive` 3.9.0 on 2026-12-24. The latter still depends on backend 9.0.0, so upgrading it alone does not change the generated conversion implicated by these alerts. No upstream patch or scanner model change has been established here. Independent review and the post-merge CodeQL reconciliation remain necessary before closing either alert.
