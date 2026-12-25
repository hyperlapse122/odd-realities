//! Headed GPUI device workbench for the Even G2/R1 emulator. See `apps/emulator/docs/gpui.md`.

pub mod attend;
pub mod cli;
pub mod device_host;
pub mod host;
pub mod lens;
#[cfg(feature = "driver")]
mod matrix;
pub mod model;
pub mod stroke;
pub mod token_store;
pub mod wake;
pub mod windows;

/// Installs the key bindings, menus and app-level commands, then starts the devices and opens
/// the device window. With `attended`, a person drives that test scenario in the window.
pub fn run(config: host::HostConfig, attended: Option<attend::Setup>, cx: &mut gpui_kit::App) {
    gpui_kit::init(cx);
    windows::bind_keys(cx);
    windows::set_menus(cx);
    windows::register_actions(cx);
    windows::launch(config, attended, cx);
}

#[cfg(test)]
#[path = "../../even-emulator-core/tests/common/mod.rs"]
mod common;
