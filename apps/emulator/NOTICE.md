# Third-party notices

This emulator includes no firmware images. Firmware images are supplied locally by the user at runtime.

Renode board models in `renode_assets/` adapt ideas and API usage from these open-source projects:

- **g2emu** (`https://github.com/ithinkthisiscool/g2emu`), MIT License. Peripheral model structure and Apollo510 platform layout for G2 were used as a starting point and adapted for 2.5.0.14 and the emulator interface. The upstream notice uses a copyright holder placeholder. See `renode_assets/licenses/g2emu-MIT.txt`.
- **Renode** (`https://github.com/renode/renode`), MIT License. Runtime and peripheral interfaces. See `renode_assets/licenses/renode-MIT.txt`.

Rust crates used by the workspace retain their own licenses in `Cargo.lock`/crate metadata:

- **gpui** (`https://github.com/zed-industries/gpui`), Apache License 2.0. Blazing-fast, GPU-accelerated UI framework used by the headed workbench.
- **gpui-kit** (`https://github.com/longbridge/gpui-kit`), Apache License 2.0 (documentation prose and original illustrations are additionally offered under CC BY 4.0). Component library, theme tokens, design/coding guides and driver used by the GPUI workbench.
- **napi-rs** (`https://github.com/napi-rs/napi-rs`), MIT License. Node.js N-API bindings.

Reference projects consulted for behavior and design without copying code:

- Blackwall (`hmmhmmhm/blackwall`, no license file present; only public documentation facts referenced).
- Even-G1-Simulator (`JohnRThomas/Even-G1-Simulator`, no license file present; consulted for protocol/emulation concepts).
- even-g2-rs (`kenh0u/even-g2-rs`, consulted for protocol/UI concepts).
