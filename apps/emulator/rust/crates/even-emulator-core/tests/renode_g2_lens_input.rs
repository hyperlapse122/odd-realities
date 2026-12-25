//! Touchpad input reaches the original G2 firmware UI through the master/slave lens sync link.
//!
//! The shipped firmware runs as the master lens. It sends every input event and display
//! command to the slave lens over UART0 (TinyFrame) and acts on it only after the slave
//! acknowledges. The board model plays the slave, so a double click on the idle firmware starts
//! the dashboard the way it does on the glasses, and a scroll changes the lens picture.
//! Skips cleanly when Renode or the shipped bundle is missing, unless EVEN_REQUIRE_RENODE=1.

use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::util::create_private_temp_dir;
use serde_json::json;
use std::path::PathBuf;

mod common;

struct TempDirGuard(PathBuf);

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn inject_gesture(adapter: &mut G2ExecutorAdapter, name: &str) {
    adapter
        .inject("gesture", &json!({ "gesture": name }))
        .unwrap_or_else(|e| panic!("inject {name}: {e}"));
}

#[track_caller]
fn wait_for_lit_frame(adapter: &mut G2ExecutorAdapter, label: &str) {
    common::wait_until(adapter, label, 2000, 50, |a| {
        let snap = a.snapshot();
        snap["executor"]["capture"]["source"] == "framebuffer"
            && a.frame_4bpp().map(|fb| lit(&fb)).unwrap_or(false)
    });
}

#[track_caller]
fn wait_for_frame_change(adapter: &mut G2ExecutorAdapter, before: &[u8], label: &str) {
    common::wait_until(adapter, label, 2000, 50, |a| {
        a.frame_4bpp().map(|fb| fb != before).unwrap_or(false)
    });
}

/// The `on` value of each `display`/`power` event since the last drain.
fn power_events(adapter: &mut G2ExecutorAdapter) -> Vec<serde_json::Value> {
    adapter
        .drain_events()
        .into_iter()
        .filter(|e| e.channel == "display" && e.kind == "power")
        .map(|e| e.data["on"].clone())
        .collect()
}

fn lit(fb4: &[u8]) -> bool {
    fb4.iter().any(|&b| b != 0)
}

/// Boot the shipped firmware without starting the UI, so it idles like glasses
/// that were just switched on.
fn start_idle_g2(label: &str) -> Option<(G2ExecutorAdapter, TempDirGuard)> {
    let bundle = common::g2_bundle_fixture(label)?;
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        g2_start_ui: false,
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail(format!("{label}: renode executable not found"));
        return None;
    };
    let tmp = TempDirGuard(create_private_temp_dir("even-g2-lens-input").expect("temp dir"));
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp.0).expect("create G2 executor");
    adapter.start().expect("start G2 Renode firmware");
    Some((adapter, tmp))
}

fn touchpad_double_click_wakes_dashboard_and_scroll_changes_lens(
    adapter: &mut G2ExecutorAdapter,
) {
    let idle = adapter.snapshot();
    assert_ne!(
        idle["executor"]["capture"]["source"], "framebuffer",
        "idle firmware should not draw before any input: {}",
        idle["executor"]["capture"]
    );

    inject_gesture(adapter, "double_click");
    wait_for_lit_frame(adapter, "G2 dashboard frame after double click");
    let woken = adapter.snapshot();
    assert!(
        woken["fault"].is_null(),
        "firmware fault: {}",
        woken["fault"]
    );
    assert_eq!(
        woken["executor"]["capture"]["source"], "framebuffer",
        "double click should start the dashboard: {}",
        woken["executor"]["capture"]
    );
    let dashboard = adapter.frame_4bpp().expect("dashboard frame");

    inject_gesture(adapter, "scroll_down");
    wait_for_frame_change(adapter, &dashboard, "G2 lens changes after scroll");
    let scrolled = adapter.frame_4bpp().expect("scrolled frame");
    assert!(
        lit(&dashboard) && lit(&scrolled),
        "the display closed too early"
    );
    assert_ne!(dashboard, scrolled, "scroll should change the lens picture");
}

fn lens_goes_dark_when_the_firmware_closes_the_display(adapter: &mut G2ExecutorAdapter) {
    inject_gesture(adapter, "double_click");
    wait_for_lit_frame(adapter, "G2 dashboard frame after double click");
    let dashboard = adapter.frame_4bpp().expect("dashboard frame");
    inject_gesture(adapter, "scroll_down");
    wait_for_frame_change(adapter, &dashboard, "G2 lens changes after scroll");
    assert_eq!(adapter.status()["display_on"], true);
    assert!(lit(&adapter.frame_4bpp().expect("dashboard frame")));

    // The dashboard closes the display about 11 s after it opens; scrolling does not extend it.
    common::wait_until(adapter, "G2 display powers off", 15_000, 200, |a| {
        a.status()["display_on"] == false
    });
    assert_eq!(
        adapter.status()["display_on"],
        false,
        "the display never closed"
    );
    assert!(
        !lit(&adapter.frame_4bpp().expect("closed frame")),
        "a closed display must show a dark lens, not the last picture"
    );
    let power = power_events(adapter);
    assert_eq!(power.last(), Some(&json!(false)), "power events: {power:?}");

    // A restart (what a reset does) clears the closed display without a log line, and must
    // still report it, or a client that follows the events keeps showing it closed.
    adapter.reboot().expect("restart G2 Renode firmware");
    assert_eq!(adapter.status()["display_on"], true);
    let power = power_events(adapter);
    assert_eq!(power, [json!(true)], "power events after restart");

    inject_gesture(adapter, "double_click");
    wait_for_lit_frame(adapter, "G2 woken dashboard frame");
    assert_eq!(
        adapter.status()["display_on"],
        true,
        "a double click wakes it"
    );
    assert!(lit(&adapter.frame_4bpp().expect("woken frame")));

    // The woken dashboard stays open like the first one. With an empty battery reading the
    // firmware's once-a-second battery poll closed it again within a second.
    let mut waited = 0;
    while waited < 3000 {
        adapter.advance(200).expect("run the woken dashboard");
        waited += 200;
        assert_eq!(
            adapter.status()["display_on"],
            true,
            "the woken dashboard closed again after {waited}ms"
        );
    }
}

fn panel_status_check_passes_while_dashboard_runs(adapter: &mut G2ExecutorAdapter) {
    inject_gesture(adapter, "double_click");
    wait_for_lit_frame(adapter, "G2 dashboard frame after double click");
    // The a6n-g driver checks the panel about every 2 s while the display is on and
    // power-cycles it when the check fails. Run across the check window and fail as soon
    // as a recovery cycle appears.
    let mut waited = 0;
    while waited < 5000 {
        adapter.advance(500).expect("run the dashboard");
        waited += 500;
        let log = String::from_utf8_lossy(
            &adapter.get_file("g2/uart1.txt").expect("uart1 log"),
        )
        .to_string();
        let recoveries: Vec<&str> = log
            .lines()
            .filter(|l| l.contains("panel abnormal"))
            .collect();
        assert!(
            recoveries.is_empty(),
            "panel recovery cycles after {waited}ms: {recoveries:?}"
        );
    }
    let log =
        String::from_utf8_lossy(&adapter.get_file("g2/uart1.txt").expect("uart1 log")).to_string();
    assert!(
        log.contains("received touch bar double click event"),
        "dashboard did not start; log tail: {}",
        &log[log.len().saturating_sub(2000)..]
    );
}

#[test]
fn g2_lens_input_suite() {
    let Some((mut adapter, _tmp)) = start_idle_g2("G2 lens input Renode suite") else {
        return;
    };
    touchpad_double_click_wakes_dashboard_and_scroll_changes_lens(&mut adapter);
    adapter.reboot().expect("reset G2 between lens scenarios");
    lens_goes_dark_when_the_firmware_closes_the_display(&mut adapter);
    adapter.reboot().expect("reset G2 between lens scenarios");
    panel_status_check_passes_while_dashboard_runs(&mut adapter);
    adapter.stop();
}
