//! Runs the workbench on the shipped firmware for the window tests.

#![allow(dead_code)]

#[path = "../../../even-emulator-core/tests/common/mod.rs"]
pub mod common;

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use even_emulator_gpui::device_host::DeviceHost;
use even_emulator_gpui::host::{BridgeMode, DEFAULT_SLICE_MS, HostConfig, Lifecycle};
use even_emulator_gpui::windows;
use gpui_kit::{AnyWindowHandle, Entity, TestAppContext};
use serde_json::json;
use std::cell::RefCell;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// The longest wait is a few thousand ring writes on a loaded machine.
const WAIT: Duration = Duration::from_secs(600);

/// Lets the host thread run in real time while the test clock drives the UI's timers.
pub fn settle(cx: &mut TestAppContext, until: impl Fn(&mut TestAppContext) -> bool) {
    let deadline = Instant::now() + WAIT;
    while Instant::now() < deadline {
        cx.executor().advance_clock(Duration::from_millis(20));
        cx.run_until_parked();
        if until(cx) {
            return;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    panic!("the workbench did not reach the expected state");
}

/// Starts the workbench on `emulator`'s firmware and waits until the devices are ready.
pub fn launch(
    cx: &mut TestAppContext,
    emulator: EmulatorConfig,
) -> (AnyWindowHandle, Entity<DeviceHost>) {
    // The host thread boots the firmware and answers `DeviceHost::call` from outside the test
    // scheduler.
    cx.executor().allow_parking();
    let has_g2 = emulator.g2_bundle.is_some();
    let config = HostConfig {
        emulator,
        bridge: BridgeMode::Off,
        slice_ms: DEFAULT_SLICE_MS,
        realtime: false,
    };
    cx.update(|cx| even_emulator_gpui::run(config, None, cx));
    cx.run_until_parked();
    let host = cx
        .update(|cx| windows::host(cx))
        .expect("launch sets the device host");
    let window = cx.update(|cx| cx.windows()[0]);
    settle(cx, |cx| {
        host.read_with(cx, |host, _| {
            if let Lifecycle::Failed(message) = host.lifecycle() {
                panic!("the devices failed to start: {message}");
            }
            host.is_ready() && (!has_g2 || host.lens().is_some())
        })
    });
    (window, host)
}

/// Runs `call` on the host thread and pumps the UI until it answers. Blocking here instead
/// would leave the host's event queue full, and the host would never reach the call.
pub fn on_host<R: Send + 'static>(
    host: &Entity<DeviceHost>,
    cx: &mut TestAppContext,
    call: impl FnOnce(&EmulatorSession) -> R + Send + 'static,
) -> R {
    let reply = host.read_with(cx, |host, _| host.call(call));
    let slot = Rc::new(RefCell::new(None));
    let filled = slot.clone();
    cx.foreground_executor()
        .spawn(async move { *filled.borrow_mut() = Some(reply.await) })
        .detach();
    settle(cx, |_| slot.borrow().is_some());
    slot.take().flatten().expect("the devices run")
}

/// Authenticates to the G2 the way a phone does; the firmware sends the phone nothing before.
pub fn authenticate(host: &Entity<DeviceHost>, cx: &mut TestAppContext) {
    on_host(host, cx, |session| {
        session
            .g2_send(
                &json!("0x80"),
                Some("080410651a0408011004"),
                0,
                None,
                247,
                "g2_r",
            )
            .expect("the glasses take the authentication");
    });
}
