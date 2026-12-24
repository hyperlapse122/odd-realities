mod support;

use even_emulator_gpui::device_host::DeviceHost;
use even_emulator_gpui::host::{DeviceInput, RingGesture, TouchGesture};
use even_emulator_gpui::wake::WakeOutcome;
use gpui_kit::test::{TestEventExt as _, TestWindowExt as _};
use gpui_kit::{AppContext as _, Entity, MouseButton, TestAppContext, point, px};
use std::time::Duration;
use support::common::{both_config, g2_config};
use support::{authenticate, launch, settle};

fn last_input(host: &Entity<DeviceHost>, cx: &mut TestAppContext) -> Option<DeviceInput> {
    host.read_with(cx, |host, _| host.last_input().map(|report| report.input))
}

fn wait_for_input(host: &Entity<DeviceHost>, expected: DeviceInput, cx: &mut TestAppContext) {
    settle(cx, |cx| last_input(host, cx) == Some(expected));
}

#[gpui_kit::test]
fn boots_into_the_device_window_with_a_live_lens(cx: &mut TestAppContext) {
    let Some(config) = both_config("boots_into_the_device_window_with_a_live_lens") else {
        return;
    };
    let (window, host) = launch(cx, config);
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        for id in ["device-lens", "touchpad", "ring-surface", "status-backend"] {
            assert!(window.try_find(id).is_some(), "{id} is rendered");
        }
    })
    .unwrap();
    let time = host.read_with(cx, |host, _| host.clock().time_ms);
    settle(cx, |cx| {
        host.read_with(cx, |host, _| host.clock().time_ms > time)
    });
}

#[gpui_kit::test]
fn the_lens_centers_the_framebuffer_in_the_projector_area_at_each_zoom(cx: &mut TestAppContext) {
    let Some(config) =
        g2_config("the_lens_centers_the_framebuffer_in_the_projector_area_at_each_zoom")
    else {
        return;
    };
    let (window, _host) = launch(cx, config);
    for (button, zoom, canvas, offset) in [
        ("zoom-1", 1., (640., 350.), (32., 31.)),
        ("zoom-2", 2., (1280., 700.), (64., 62.)),
    ] {
        cx.update_window(window, |_, window, cx| window.click(button, cx))
            .unwrap();
        cx.run_until_parked();
        cx.update_window(window, |_, window, cx| {
            window.render_frame(cx);
            let lens = window.find("device-lens").bounds();
            let frame = window.find("device-lens-frame").bounds();
            assert_eq!(
                (lens.size.width, lens.size.height),
                (px(canvas.0), px(canvas.1))
            );
            assert_eq!(
                (frame.size.width, frame.size.height),
                (px(576. * zoom), px(288. * zoom))
            );
            assert_eq!(
                (frame.left() - lens.left(), frame.top() - lens.top()),
                (px(offset.0), px(offset.1)),
                "the framebuffer is centered at {zoom}x"
            );
        })
        .unwrap();
    }
}

#[gpui_kit::test]
fn gesture_buttons_and_the_touchpad_reach_the_devices(cx: &mut TestAppContext) {
    let Some(config) = both_config("gesture_buttons_and_the_touchpad_reach_the_devices") else {
        return;
    };
    let (window, host) = launch(cx, config);

    cx.update_window(window, |_, window, cx| window.click("touch-double", cx))
        .unwrap();
    wait_for_input(&host, DeviceInput::Touchpad(TouchGesture::Double), cx);

    cx.update_window(window, |_, window, cx| window.click("ring-tap", cx))
        .unwrap();
    wait_for_input(&host, DeviceInput::Ring(RingGesture::Tap), cx);

    // A single click is sent once the click run ends.
    cx.update_window(window, |_, window, cx| {
        let center = window.find("touchpad").bounds().center();
        window.pointer_down(center, MouseButton::Left, cx);
        window.pointer_up(center, MouseButton::Left, cx);
    })
    .unwrap();
    wait_for_input(&host, DeviceInput::Touchpad(TouchGesture::Click), cx);

    // Dragging forward along the strip scrolls down.
    cx.update_window(window, |_, window, cx| {
        let bounds = window.find("touchpad").bounds();
        let y = bounds.center().y;
        let start = point(bounds.left() + px(20.), y);
        let end = point(bounds.right() - px(20.), y);
        window.pointer_down(start, MouseButton::Left, cx);
        window.pointer_move(end, Some(MouseButton::Left), cx);
        window.pointer_up(end, MouseButton::Left, cx);
    })
    .unwrap();
    wait_for_input(&host, DeviceInput::Touchpad(TouchGesture::ScrollDown), cx);

    let events = host.read_with(cx, |host, cx| host.feed().read(cx).events().len());
    assert!(events > 0, "applied input shows up in the event feed");
}

fn wake_outcome(host: &Entity<DeviceHost>, cx: &mut TestAppContext) -> Option<WakeOutcome> {
    host.read_with(cx, |host, _| host.wake_outcome().cloned())
}

#[gpui_kit::test]
fn the_hey_even_button_wakes_the_glasses(cx: &mut TestAppContext) {
    let Some(config) = g2_config("the_hey_even_button_wakes_the_glasses") else {
        return;
    };
    let (window, host) = launch(cx, config);
    assert_eq!(wake_outcome(&host, cx), None);
    authenticate(&host, cx);

    cx.update_window(window, |_, window, cx| window.click("hey-even", cx))
        .unwrap();
    wait_for_input(&host, DeviceInput::HeyEven, cx);
    settle(cx, |cx| wake_outcome(&host, cx) == Some(WakeOutcome::Woke));
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.try_find("status-input").is_some());
    })
    .unwrap();
}

#[gpui_kit::test]
fn the_hey_even_key_wakes_the_glasses(cx: &mut TestAppContext) {
    let Some(config) = g2_config("the_hey_even_key_wakes_the_glasses") else {
        return;
    };
    let (window, host) = launch(cx, config);
    authenticate(&host, cx);
    cx.update_window(window, |_, window, cx| window.press("h", cx))
        .unwrap();
    wait_for_input(&host, DeviceInput::HeyEven, cx);
    settle(cx, |cx| wake_outcome(&host, cx) == Some(WakeOutcome::Woke));
}

#[gpui_kit::test]
fn pausing_stops_the_clock_and_step_advances_it(cx: &mut TestAppContext) {
    let Some(config) = g2_config("pausing_stops_the_clock_and_step_advances_it") else {
        return;
    };
    let (window, host) = launch(cx, config);
    cx.update_window(window, |_, window, cx| window.click("run-pause", cx))
        .unwrap();
    settle(cx, |cx| host.read_with(cx, |host, _| !host.clock().running));

    let paused_at = host.read_with(cx, |host, _| host.clock().time_ms);
    for _ in 0..10 {
        cx.executor().advance_clock(Duration::from_millis(20));
        cx.run_until_parked();
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        host.read_with(cx, |host, _| host.clock().time_ms),
        paused_at
    );

    cx.update_window(window, |_, window, cx| window.click("step", cx))
        .unwrap();
    settle(cx, |cx| {
        host.read_with(cx, |host, _| host.clock().time_ms > paused_at)
    });
}

#[gpui_kit::test]
fn window_shortcuts_open_each_panel_once(cx: &mut TestAppContext) {
    let Some(config) = g2_config("window_shortcuts_open_each_panel_once") else {
        return;
    };
    let (window, _host) = launch(cx, config);
    for shortcut in ["secondary-1", "secondary-3", "secondary-1"] {
        cx.update_window(window, |_, window, cx| window.press(shortcut, cx))
            .unwrap();
        cx.run_until_parked();
    }
    assert_eq!(
        cx.update(|cx| cx.windows().len()),
        3,
        "device, Events and Logs"
    );
}
