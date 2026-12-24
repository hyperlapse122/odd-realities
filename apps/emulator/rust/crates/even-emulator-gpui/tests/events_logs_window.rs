//! The Events (Cmd-1) and Logs (Cmd-3) windows on the shipped firmware.
//!
//! A write too short to be a frame gives three feed events: the session's `rx` `wire_in` and
//! two ring firmware log lines, one of them "length is too short". The tests make both kinds
//! on demand that way. A ring on its own logs nothing else worth a wait, so the tests that
//! need no glasses run without them.

mod support;

use even_emulator_gpui::device_host::DeviceHost;
use gpui_kit::test::{ElementSnapshot, TestQueryExt as _, TestWindowExt as _};
use gpui_kit::{
    AnyWindowHandle, AppContext as _, Entity, Role, ScrollDelta, TestAppContext, point, px,
};
use serde_json::Value;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use support::common::{both_config, r1_config};
use support::{launch, settle};

const REJECTED: &str = "length is too short";

/// Opens a panel with its shortcut and returns the window that shows `marker`.
fn open(
    cx: &mut TestAppContext,
    device: AnyWindowHandle,
    shortcut: &str,
    marker: &'static str,
) -> AnyWindowHandle {
    cx.update_window(device, |_, window, cx| window.press(shortcut, cx))
        .unwrap();
    cx.run_until_parked();
    let windows = cx.update(|cx| cx.windows());
    windows
        .into_iter()
        .find(|&handle| {
            cx.update_window(handle, |_, window, cx| {
                window.render_frame(cx);
                window.try_find(marker).is_some()
            })
            .unwrap_or(false)
        })
        .unwrap_or_else(|| panic!("{shortcut} opens the window with {marker}"))
}

/// Makes `count` short writes to the ring. Reports the number of completed writes.
fn send_short(
    host: &Entity<DeviceHost>,
    count: usize,
    cx: &mut TestAppContext,
) -> Arc<AtomicUsize> {
    let done = Arc::new(AtomicUsize::new(0));
    let flag = done.clone();
    // The call runs on the host thread whether or not its reply is awaited.
    drop(host.read_with(cx, |host, _| {
        host.call(move |session| {
            for written in 1..=count {
                session
                    .send_wire("r1", "r1", &[1, 2, 3])
                    .expect("the ring takes the write");
                flag.store(written, Ordering::SeqCst);
            }
        })
    }));
    done
}

fn rejected_lines(host: &Entity<DeviceHost>, cx: &mut TestAppContext) -> usize {
    host.read_with(cx, |host, cx| {
        let feed = host.feed().read(cx);
        feed.events()
            .iter()
            .filter(|event| {
                event["data"]["message"]
                    .as_str()
                    .is_some_and(|message| message.contains(REJECTED))
            })
            .count()
    })
}

/// Makes `count` short writes and waits until the feed holds the ring's log line for every
/// one of them.
fn send_short_and_wait(host: &Entity<DeviceHost>, count: usize, cx: &mut TestAppContext) {
    let before = rejected_lines(host, cx);
    send_short(host, count, cx);
    settle(cx, |cx| rejected_lines(host, cx) == before + count);
}

/// The feed position of the newest event that passes `keep`.
fn newest(host: &Entity<DeviceHost>, keep: fn(&Value) -> bool, cx: &mut TestAppContext) -> u64 {
    host.read_with(cx, |host, cx| {
        let feed = host.feed().read(cx);
        let index = feed
            .events()
            .iter()
            .rposition(keep)
            .expect("the feed holds a match");
        feed.dropped() + index as u64
    })
}

fn is_log_line(event: &Value) -> bool {
    event["channel"] == "log"
}

/// Whether the Events window lists `event`, rather than the Logs window.
fn is_structured(event: &Value) -> bool {
    !(is_log_line(event)
        || event["channel"] == "uart"
        || (event["channel"] == "display" && event["kind"] == "nema"))
}

fn rows(cx: &mut TestAppContext, window: AnyWindowHandle) -> Vec<ElementSnapshot> {
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        window.find_all_by_role(Role::Row)
    })
    .unwrap()
}

fn text(cx: &mut TestAppContext, window: AnyWindowHandle, id: &'static str) -> String {
    cx.update_window(window, |_, window, cx| {
        window.render_frame(cx);
        window.find(id).value().unwrap_or_default().to_string()
    })
    .unwrap()
}

fn act(
    cx: &mut TestAppContext,
    window: AnyWindowHandle,
    f: impl FnOnce(&mut gpui_kit::Window, &mut gpui_kit::App),
) {
    cx.update_window(window, |_, window, cx| f(window, cx))
        .unwrap();
    cx.run_until_parked();
}

fn row_id(row: &ElementSnapshot) -> String {
    row.path()
        .last()
        .map(ToString::to_string)
        .unwrap_or_default()
}

/// The feed position a row's id ends in.
fn row_pos(row: &ElementSnapshot) -> u64 {
    let id = row_id(row);
    id.rsplit('-')
        .next()
        .and_then(|pos| pos.parse().ok())
        .unwrap_or_else(|| panic!("{id} ends in a feed position"))
}

#[gpui_kit::test]
fn events_window_lists_filters_and_shows_the_selected_event(cx: &mut TestAppContext) {
    let Some(config) = both_config("events_window_lists_filters_and_shows_the_selected_event")
    else {
        return;
    };
    let (device, host) = launch(cx, config);
    let events = open(cx, device, "secondary-1", "events-count");
    // The running glasses log all the time; a paused clock keeps the feed still.
    host.update(cx, |host, cx| host.set_running(false, cx));
    settle(cx, |cx| host.read_with(cx, |host, _| !host.clock().running));
    send_short_and_wait(&host, 3, cx);

    let shown = rows(cx, events);
    assert_eq!(
        shown.last().map(row_pos),
        Some(newest(&host, is_structured, cx)),
        "the newest structured event is at the bottom"
    );
    assert!(
        shown
            .iter()
            .all(|row| row.label().is_some_and(|label| !label.contains(" log "))),
        "log lines stay out of the Events window"
    );
    let ours = shown
        .iter()
        .rfind(|row| row.label() == Some("R1 rx wire_in"))
        .expect("the write's rx event is listed")
        .clone();

    act(cx, events, |window, cx| {
        window.click(("event-row", row_pos(&ours)), cx)
    });
    let selected = rows(cx, events);
    let selected = selected
        .iter()
        .find(|row| row_id(row) == row_id(&ours))
        .unwrap();
    assert_eq!(selected.selected(), Some(true));
    let json = text(cx, events, "event-json");
    assert!(
        json.contains("\n  \"channel\": \"rx\""),
        "the detail pane pretty-prints {json}"
    );
    assert!(
        cx.update_window(events, |_, window, _| window
            .find("events-follow")
            .checked())
            .unwrap()
            == Some(false),
        "selecting an event stops following the tail"
    );

    act(cx, events, |window, cx| {
        window.click("events-device-g2", cx)
    });
    let glasses = rows(cx, events);
    assert!(!glasses.is_empty(), "the glasses' boot events are listed");
    assert!(
        glasses
            .iter()
            .all(|row| row.label().is_some_and(|label| label.starts_with("G2 "))),
        "the G2 filter hides R1 events"
    );
    assert!(
        text(cx, events, "events-count").contains(" of "),
        "a filter shows the share"
    );

    act(cx, events, |window, cx| {
        window.click("events-device-r1", cx)
    });
    act(cx, events, |window, cx| {
        window.click("events-search", cx);
        window.input("wire_in", cx);
    });
    let found = rows(cx, events);
    let labels: Vec<_> = found.iter().filter_map(ElementSnapshot::label).collect();
    assert!(
        labels.len() >= 3 && labels.iter().all(|&label| label == "R1 rx wire_in"),
        "{labels:?}"
    );

    act(cx, events, |window, cx| window.click("events-clear", cx));
    assert_eq!(text(cx, events, "events-count"), "0 of 0 events");
    cx.update_window(events, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.try_find("events-empty").is_some());
        assert!(
            window.try_find("events-dropped-count").is_some(),
            "cleared events count as dropped"
        );
    })
    .unwrap();
}

#[gpui_kit::test]
fn logs_window_shows_filters_and_copies_lines(cx: &mut TestAppContext) {
    let Some(config) = r1_config("logs_window_shows_filters_and_copies_lines") else {
        return;
    };
    let (device, host) = launch(cx, config);
    let logs = open(cx, device, "secondary-3", "logs-count");
    send_short_and_wait(&host, 3, cx);

    let lines = rows(cx, logs);
    let ignored = lines
        .iter()
        .filter(|row| row.label().is_some_and(|label| label.contains(REJECTED)))
        .count();
    assert!(ignored >= 3, "the ring's log lines are listed");

    act(cx, logs, |window, cx| window.click("logs-source-uart", cx));
    assert!(
        rows(cx, logs).is_empty(),
        "no glasses run, so there are no UART lines"
    );
    assert_eq!(
        cx.update_window(logs, |_, window, _| window
            .find("logs-empty")
            .value()
            .map(str::to_string))
            .unwrap()
            .as_deref(),
        Some("No lines match the filters.")
    );

    act(cx, logs, |window, cx| window.click("logs-source-r1", cx));
    act(cx, logs, |window, cx| {
        window.click("logs-search", cx);
        window.input(REJECTED, cx);
    });
    let found = rows(cx, logs);
    assert!(found.len() >= 3);
    assert!(
        found
            .iter()
            .all(|row| row.label().is_some_and(|label| label.contains(REJECTED)))
    );
    let count = text(cx, logs, "logs-count");
    assert!(
        count.starts_with(&format!("{} of ", found.len())),
        "{count}"
    );

    act(cx, logs, |window, cx| window.click("logs-copy", cx));
    let copied = cx
        .read_from_clipboard()
        .and_then(|item| item.text())
        .expect("Copy writes the shown lines");
    assert_eq!(copied.lines().count(), found.len());
    assert!(
        copied
            .lines()
            .all(|line| line.contains("R1") && line.contains(REJECTED)),
        "{copied}"
    );
}

#[gpui_kit::test]
fn logs_follow_the_tail_until_scrolled_up(cx: &mut TestAppContext) {
    let Some(config) = r1_config("logs_follow_the_tail_until_scrolled_up") else {
        return;
    };
    let (device, host) = launch(cx, config);
    let logs = open(cx, device, "secondary-3", "logs-count");
    send_short_and_wait(&host, 200, cx);

    let shown = rows(cx, logs);
    assert_eq!(
        shown.last().map(row_pos),
        Some(newest(&host, is_log_line, cx)),
        "following keeps the newest line at the bottom"
    );

    let line = ("log-line", row_pos(&shown[shown.len() / 2]));
    act(cx, logs, |window, cx| {
        window.scroll(line, ScrollDelta::Pixels(point(px(0.), px(400.))), cx)
    });
    let follow = |cx: &mut TestAppContext| {
        cx.update_window(logs, |_, window, cx| {
            window.render_frame(cx);
            window.find("logs-follow").checked()
        })
        .unwrap()
    };
    assert_eq!(follow(cx), Some(false), "scrolling up stops following");
    let top = rows(cx, logs).first().map(row_id);

    send_short_and_wait(&host, 100, cx);
    assert_eq!(
        rows(cx, logs).first().map(row_id),
        top,
        "new lines leave the view in place"
    );

    act(cx, logs, |window, cx| window.click("logs-follow", cx));
    assert_eq!(follow(cx), Some(true));
    let shown = rows(cx, logs);
    assert_eq!(
        shown.last().map(row_pos),
        Some(newest(&host, is_log_line, cx)),
        "Follow jumps to the newest line"
    );
}

/// More events than the feed holds: the oldest fall off the front and both windows keep
/// their rows and counts in step with what the feed still holds.
#[gpui_kit::test]
fn both_windows_keep_up_when_the_feed_drops_old_events(cx: &mut TestAppContext) {
    let Some(config) = r1_config("both_windows_keep_up_when_the_feed_drops_old_events") else {
        return;
    };
    let (device, host) = launch(cx, config);
    let events = open(cx, device, "secondary-1", "events-count");
    let logs = open(cx, device, "secondary-3", "logs-count");
    // Three feed events per write: past the feed's 20,000 the oldest are dropped.
    // The uninterrupted producer advances 1,050 virtual seconds. Bound each
    // progress interval independently, then require the entire feed to arrive.
    let written = send_short(&host, 7_000, cx);
    for milestone in (1_000..=7_000).step_by(1_000) {
        settle(cx, |_| written.load(Ordering::SeqCst) >= milestone);
        eprintln!("completed {milestone} writes");
    }
    settle(cx, |cx| {
        host.read_with(cx, |host, cx| {
            let feed = host.feed().read(cx);
            feed.events().len() == 20_000 && feed.total_dropped() >= 1_000
        })
    });

    let (held, log_lines) = host.read_with(cx, |host, cx| {
        let feed = host.feed().read(cx);
        let lines = feed
            .events()
            .iter()
            .filter(|event| is_log_line(event))
            .count();
        (feed.events().len(), lines)
    });
    // The counts group thousands with commas.
    let count = |cx: &mut TestAppContext, window, id| text(cx, window, id).replace(',', "");
    assert_eq!(count(cx, logs, "logs-count"), format!("{log_lines} lines"));
    assert_eq!(
        count(cx, events, "events-count"),
        format!("{} events", held - log_lines)
    );
    cx.update_window(logs, |_, window, cx| {
        window.render_frame(cx);
        assert!(window.try_find("logs-dropped").is_some());
    })
    .unwrap();
    assert!(!rows(cx, logs).is_empty());
    assert!(!rows(cx, events).is_empty());
}
