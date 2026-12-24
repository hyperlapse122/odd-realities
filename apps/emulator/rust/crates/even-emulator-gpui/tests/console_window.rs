mod support;

use even_emulator_core::config::EmulatorConfig;
use even_emulator_gpui::device_host::DeviceHost;
use gpui_kit::test::TestWindowExt as _;
use gpui_kit::{AnyWindowHandle, App, AppContext as _, Entity, TestAppContext, Window, point, px};
use support::common::{both_config, g2_config};
use support::{launch, settle};

/// Boots the devices and opens the Protocol Console from the device window.
fn open_console(
    cx: &mut TestAppContext,
    config: EmulatorConfig,
) -> (AnyWindowHandle, Entity<DeviceHost>) {
    let (device, host) = launch(cx, config);
    cx.update_window(device, |_, window, cx| window.press("secondary-2", cx))
        .unwrap();
    cx.run_until_parked();
    let console = cx
        .update(|cx| cx.windows())
        .into_iter()
        .find(|handle| {
            cx.update_window(*handle, |_, window, cx| {
                window.render_frame(cx);
                window.try_find("console-composer").is_some()
            })
            .unwrap_or(false)
        })
        .expect("the shortcut opens the console");
    (console, host)
}

fn on_console<R>(
    cx: &mut TestAppContext,
    console: AnyWindowHandle,
    f: impl FnOnce(&mut Window, &mut App) -> R,
) -> R {
    cx.update_window(console, |_, window, cx| f(window, cx))
        .unwrap()
}

/// Renders the console and waits for an element.
fn wait_for(cx: &mut TestAppContext, console: AnyWindowHandle, id: &'static str) {
    settle(cx, |cx| {
        on_console(cx, console, |window, cx| {
            window.render_frame(cx);
            window.try_find(id).is_some()
        })
    });
}

fn text(cx: &mut TestAppContext, console: AnyWindowHandle, id: &'static str) -> String {
    on_console(cx, console, |window, cx| {
        window.render_frame(cx);
        window.find(id).value().unwrap_or_default().to_string()
    })
}

#[gpui_kit::test]
fn a_command_shows_its_request_then_the_reply_from_the_glasses(cx: &mut TestAppContext) {
    let Some(config) = g2_config("a_command_shows_its_request_then_the_reply_from_the_glasses")
    else {
        return;
    };
    let (console, _host) = open_console(cx, config);
    on_console(cx, console, |window, cx| {
        assert!(window.try_find("console-history-empty").is_some());
        window.click("g2-auth", cx);
        window.render_frame(cx);
        assert!(
            window.try_find("exchange:1").is_some(),
            "the request is listed at once"
        );
    });

    // The session's answer, then the glasses' DevCfg reply on SID 0x80.
    wait_for(cx, console, "exchange-result:1");
    wait_for(cx, console, "reply-head:1-0");
    assert_eq!(text(cx, console, "exchange-label:1"), "Authenticate");
    assert!(
        text(cx, console, "reply-head:1-0").starts_with("0x80 DevCfgDataPackage"),
        "{}",
        text(cx, console, "reply-head:1-0")
    );

    on_console(cx, console, |window, cx| {
        window.click("console-history-clear", cx)
    });
    wait_for(cx, console, "console-history-empty");
}

#[gpui_kit::test]
fn a_form_that_cannot_be_sent_says_why_and_sends_nothing(cx: &mut TestAppContext) {
    let Some(config) = g2_config("a_form_that_cannot_be_sent_says_why_and_sends_nothing") else {
        return;
    };
    let (console, _host) = open_console(cx, config);
    on_console(cx, console, |window, cx| {
        window.within("console-composers").click(1usize, cx);
        window.click("g2-message", cx);
        window.press("secondary-a", cx);
        window.press("backspace", cx);
        window.click("console-g2-send", cx);
        window.render_frame(cx);
        assert!(window.try_find("exchange:1").is_none());
    });
    assert_eq!(
        text(cx, console, "console-form-error"),
        "Enter a message name."
    );

    on_console(cx, console, |window, cx| {
        window.click("g2-message", cx);
        window.input("DevCfgDataPackage", cx);
        window.click("console-g2-send", cx);
        window.render_frame(cx);
        assert!(window.try_find("console-form-error").is_none());
    });
    wait_for(cx, console, "exchange-result:1");
}

#[gpui_kit::test]
fn the_schema_fills_the_composers(cx: &mut TestAppContext) {
    let Some(config) = both_config("the_schema_fills_the_composers") else {
        return;
    };
    let (console, _host) = open_console(cx, config);

    on_console(cx, console, |window, cx| {
        window.within("console-pages").click(1usize, cx)
    });
    wait_for(cx, console, "message-index");
    on_console(cx, console, |window, cx| {
        // The search field heads the message list.
        window.click_at("message-index", point(px(80.), px(16.)), cx);
        window.input("DevCfgData", cx);
    });
    wait_for(cx, console, "message-DevCfgDataPackage");
    on_console(cx, console, |window, cx| {
        window.click("message-DevCfgDataPackage", cx)
    });
    wait_for(cx, console, "message-fields");
    assert_eq!(text(cx, console, "message-name"), "DevCfgDataPackage");
    on_console(cx, console, |window, cx| {
        window.click("message-compose", cx)
    });
    wait_for(cx, console, "console-g2-send");
    assert_eq!(text(cx, console, "g2-message"), "DevCfgDataPackage");
    assert_eq!(text(cx, console, "g2-sid"), "0x80");

    on_console(cx, console, |window, cx| {
        window.within("console-pages").click(2usize, cx)
    });
    wait_for(cx, console, "r1-command-index");
    on_console(cx, console, |window, cx| {
        window.click_at("r1-command-index", point(px(80.), px(16.)), cx);
        window.input("deviceStatus", cx);
    });
    wait_for(cx, console, "r1-command-deviceStatus");
    on_console(cx, console, |window, cx| {
        window.click("r1-command-deviceStatus", cx)
    });
    wait_for(cx, console, "r1-command-compose");
    on_console(cx, console, |window, cx| {
        window.click("r1-command-compose", cx)
    });
    wait_for(cx, console, "console-r1-send");
    assert_eq!(text(cx, console, "r1-sub"), "deviceStatus");
    on_console(cx, console, |window, cx| {
        window.click("console-r1-send", cx)
    });
    wait_for(cx, console, "exchange-result:1");
}
