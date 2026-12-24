//! The Inspector and Scenarios windows on the shipped firmware.

mod support;

use even_emulator_core::config::EmulatorConfig;
use even_emulator_gpui::device_host::DeviceHost;
use gpui_kit::test::TestWindowExt as _;
use gpui_kit::{AnyWindowHandle, AppContext as _, Entity, ScrollDelta, TestAppContext, point, px};
use serde_json::Value;
use std::time::Duration;
use support::common::{both_config, g2_config};
use support::{launch, on_host, settle};

/// Presses `shortcut` in the device window and returns the window it opens.
fn open(device: AnyWindowHandle, shortcut: &str, cx: &mut TestAppContext) -> AnyWindowHandle {
    let before = cx.update(|cx| cx.windows());
    cx.update_window(device, |_, window, cx| window.press(shortcut, cx))
        .unwrap();
    cx.run_until_parked();
    cx.update(|cx| cx.windows())
        .into_iter()
        .find(|window| !before.contains(window))
        .expect("the shortcut opens a window")
}

/// The text of the label `id`, if it is on screen.
fn text(window: AnyWindowHandle, id: &str, cx: &mut TestAppContext) -> Option<String> {
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        window
            .try_find(id.to_string())
            .and_then(|label| label.value().map(str::to_string))
    })
    .unwrap()
}

fn click(window: AnyWindowHandle, id: &str, cx: &mut TestAppContext) {
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        window.click(id.to_string(), cx);
    })
    .unwrap();
}

/// The devices' own state, read on the host thread.
fn device_snapshot(host: &Entity<DeviceHost>, cx: &mut TestAppContext) -> Value {
    on_host(host, cx, |session| session.snapshot())
}

fn open_inspector(
    cx: &mut TestAppContext,
    config: EmulatorConfig,
) -> (AnyWindowHandle, Entity<DeviceHost>) {
    let (device, host) = launch(cx, config);
    let inspector = open(device, "secondary-4", cx);
    settle(cx, |cx| text(inspector, "json:/g2", cx).is_some());
    (inspector, host)
}

#[gpui_kit::test]
fn the_inspector_shows_the_backend_and_a_browsable_snapshot(cx: &mut TestAppContext) {
    let Some(config) = g2_config("the_inspector_shows_the_backend_and_a_browsable_snapshot") else {
        return;
    };
    let (inspector, _host) = open_inspector(cx, config);
    settle(cx, |cx| {
        text(inspector, "fact:backend-Backend", cx)
            .is_some_and(|backend| backend.starts_with("renode"))
    });
    assert!(
        text(inspector, "snapshot-meta", cx).is_some_and(|meta| meta.starts_with("At ")),
        "the snapshot says when it was read"
    );
    assert!(
        text(inspector, "json-value:/g2", cx).is_some_and(|preview| preview.ends_with(" fields}")),
        "a folded object row counts its fields"
    );

    click(inspector, "/g2", cx);
    settle(cx, |cx| text(inspector, "json:/g2/device", cx).is_some());
}

#[gpui_kit::test]
fn the_inspector_refreshes_the_snapshot_only_when_asked(cx: &mut TestAppContext) {
    let Some(config) = g2_config("the_inspector_refreshes_the_snapshot_only_when_asked") else {
        return;
    };
    let (inspector, _host) = open_inspector(cx, config);
    let first = text(inspector, "snapshot-meta", cx);
    for _ in 0..100 {
        cx.executor().advance_clock(Duration::from_millis(20));
        cx.run_until_parked();
    }
    assert_eq!(
        text(inspector, "snapshot-meta", cx),
        first,
        "no reads while auto-refresh is off"
    );

    click(inspector, "snapshot-auto", cx);
    let second = text(inspector, "snapshot-meta", cx);
    settle(cx, |cx| text(inspector, "snapshot-meta", cx) != second);
}

#[gpui_kit::test]
fn the_inspector_applies_case_lid_mic_gain_and_pitch(cx: &mut TestAppContext) {
    let Some(config) = g2_config("the_inspector_applies_case_lid_mic_gain_and_pitch")
    else {
        return;
    };
    let (inspector, host) = open_inspector(cx, config);
    click(inspector, "g2-case-lid", cx);
    settle(cx, |cx| {
        device_snapshot(&host, cx)["g2"]["case"]["lid_status"] == 1
    });
    assert_eq!(device_snapshot(&host, cx)["g2"]["case"]["in_case"], 0);
    click(inspector, "g2-case-lid", cx);
    settle(cx, |cx| {
        device_snapshot(&host, cx)["g2"]["case"]["lid_status"] == 0
    });

    cx.update_window(inspector, |_, window, cx| {
        window.render_frame(cx);
        let id = "level:g2-mic-gain";
        let size = window.find(id).bounds().size;
        window.click_at(id, point(size.width - px(1.), size.height / 2.), cx);
    })
    .unwrap();
    settle(cx, |cx| {
        device_snapshot(&host, cx)["g2"]["mic"]["gain"]
            .as_f64()
            .is_some_and(|value| (58.0..=60.0).contains(&value))
    });

    cx.update_window(inspector, |_, window, cx| {
        window.render_frame(cx);
        let id = "level:g2-pitch";
        let size = window.find(id).bounds().size;
        window.click_at(id, point(size.width - px(1.), size.height / 2.), cx);
    })
    .unwrap();
    settle(cx, |cx| {
        device_snapshot(&host, cx)["g2"]["imu"]["angle"]
            .as_f64()
            .is_some_and(|value| (87.0..=90.0).contains(&value))
    });
}

#[gpui_kit::test]
fn the_inspector_controls_reach_the_devices(cx: &mut TestAppContext) {
    let Some(config) = both_config("the_inspector_controls_reach_the_devices") else {
        return;
    };
    let (inspector, _host) = open_inspector(cx, config);

    for (id, outcome) in [
        ("g2-head-up", "Head up: applied"),
        ("g2-head-down", "Head down: applied"),
        ("g2-charging", "Charging on: applied"),
    ] {
        click(inspector, id, cx);
        settle(cx, |cx| {
            text(inspector, "activity:g2", cx).is_some_and(|activity| activity.starts_with(outcome))
        });
    }

    // A click just inside the slider's far end sets nearly the most light.
    cx.update_window(inspector, |_, window, cx| {
        window.render_frame(cx);
        let size = window.find("level:g2-light").bounds().size;
        window.click_at(
            "level:g2-light",
            point(size.width - px(1.), size.height / 2.),
            cx,
        );
    })
    .unwrap();
    settle(cx, |cx| {
        text(inspector, "activity:g2", cx).is_some_and(|activity| {
            activity.starts_with("Ambient light 39") && activity.contains(" lux: applied")
        })
    });

    // The backend's notes follow the devices and are long, so scroll only as far as the ring.
    cx.update_window(inspector, |_, window, cx| {
        for _ in 0..100 {
            window.render_frame(cx);
            if window.find("r1-sleep-start").visible() {
                break;
            }
            window.scroll(
                "inspector-devices",
                ScrollDelta::Pixels(point(px(0.), px(-100.))),
                cx,
            );
        }
    })
    .unwrap();
    click(inspector, "r1-sleep-start", cx);
    settle(cx, |cx| {
        text(inspector, "activity:r1", cx)
            .is_some_and(|activity| activity.starts_with("Start sleep: applied"))
    });
}

#[gpui_kit::test]
fn a_scenario_run_shows_running_then_its_outcome(cx: &mut TestAppContext) {
    let Some(config) = g2_config("a_scenario_run_shows_running_then_its_outcome") else {
        return;
    };
    let (device, host) = launch(cx, config);
    let scenarios = open(device, "secondary-5", cx);

    click(scenarios, "scenario-run:g2_boot_touch", cx);
    assert_eq!(
        text(scenarios, "run-status:1", cx).as_deref(),
        Some("Running")
    );
    assert!(
        text(scenarios, "scenarios-blocked", cx).is_some(),
        "one scenario runs at a time"
    );

    settle(cx, |cx| {
        text(scenarios, "run-status:1", cx).as_deref() == Some("Finished")
    });
    let saved = text(scenarios, "screenshot-path:0", cx).expect("the screenshot step saved a file");
    assert!(std::path::Path::new(&saved).is_file(), "{saved} exists");
    assert_eq!(
        text(scenarios, "step-result:0", cx).as_deref(),
        Some(r#"{"reset":"g2"}"#)
    );

    // The device clock resumes once the scenario has finished.
    settle(cx, |cx| host.read_with(cx, |host, _| host.clock().running));
    let time = host.read_with(cx, |host, _| host.clock().time_ms);
    settle(cx, |cx| {
        host.read_with(cx, |host, _| host.clock().time_ms > time)
    });
}

#[gpui_kit::test]
fn a_scenario_waits_for_the_clock_to_run(cx: &mut TestAppContext) {
    let Some(config) = g2_config("a_scenario_waits_for_the_clock_to_run") else {
        return;
    };
    let (device, host) = launch(cx, config);
    let scenarios = open(device, "secondary-5", cx);
    host.update(cx, |host, cx| host.set_running(false, cx));
    cx.run_until_parked();

    click(scenarios, "scenario-run:g2_boot_touch", cx);
    assert_eq!(text(scenarios, "run-status:1", cx), None, "no run starts");
    assert_eq!(
        text(scenarios, "scenarios-blocked", cx).as_deref(),
        Some("Scenarios run while the device clock runs.")
    );
}
