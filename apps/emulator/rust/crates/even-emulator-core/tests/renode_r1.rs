//! R1 Renode firmware-boundary tests.
//! Verifies that the shipped R1 firmware emits protocol notifications through
//! the SoftDevice/GATT shim and that GATT value_get serves shim-stored values.
//! Tests skip cleanly when Renode or the shipped firmware assets are unavailable.

use even_emulator_core::backend::renode::R1ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::create_private_temp_dir;
use serde_json::json;

mod common;

fn start_session(tag: &str) -> Option<EmulatorSession> {
    let context = format!("R1 Renode test {tag}");
    let app = common::r1_app_fixture(&context)?;
    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: common::r1_dat_if_present(),
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail(format!("{context}: renode executable not found"));
        return None;
    }
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("start R1 Renode backend");
    Some(session)
}

fn hex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

fn outgoing_hex(result: &serde_json::Value) -> Vec<String> {
    result["outgoing"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item["channel"].as_str() == Some("r1"))
        .filter_map(|item| item["hex"].as_str().map(|h| h.to_ascii_lowercase()))
        .collect()
}

/// Sends pairAuth then deviceStatus and checks that firmware notifications arrive.
fn device_status_notification_and_gatt_value_get(session: &mut EmulatorSession) {

    // Explicit connected injection must also subscribe the phone notify characteristic so
    // subsequent send_wire calls deliver firmware notifications.
    session
        .inject("r1", "connected", json!({}))
        .expect("inject connected");

    // Pair auth tells the firmware this connection is the phone.
    let seq = session.last_event_seq();
    assert!(session.send_wire("unknown", "r1", &[0]).is_err());
    let pair = session
        .send_wire("r1", "r1", &hex("00cd13d2fa64016434120200080d00632701"))
        .expect("send pairAuth wire");
    let pair_tx = outgoing_hex(&pair);
    assert!(
        pair_tx
            .iter()
            .any(|h| h == "00a28e2f0364016434120300080d00632b00"),
        "missing pairAuth firmware ack notification, got {pair_tx:?}"
    );
    let pair_hex = "00a28e2f0364016434120300080d00632b00";
    let events = session.events_since(seq, Some("r1"), 500);
    let incoming: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "wire_in")
        .collect();
    assert_eq!(incoming.len(), 1, "R1 Renode input once: {events:?}");
    assert_eq!(
        incoming[0]["data"]["hex"],
        "00cd13d2fa64016434120200080d00632701"
    );
    assert_eq!(incoming[0]["data"]["peer"], "r1");
    assert_eq!(incoming[0]["data"]["service"], "BAE80001");
    assert_eq!(incoming[0]["data"]["characteristic"], "BAE80012");
    let matching: Vec<_> = events
        .iter()
        .filter(|event| event["kind"] == "wire_out" && event["data"]["hex"] == pair_hex)
        .collect();
    assert_eq!(matching.len(), 1, "R1 Renode notification once: {events:?}");
    assert_eq!(matching[0]["data"]["channel"], "r1");
    assert_eq!(matching[0]["data"]["peer"], "r1");
    assert_eq!(matching[0]["data"]["service"], "BAE80001");
    assert_eq!(matching[0]["data"]["characteristic"], "BAE80013");
    assert!(incoming[0]["seq"].as_u64() < matching[0]["seq"].as_u64());

    let binding = even_emulator_core::r1::frame::encode_v2(
        1, 0, 10, &hex("010200764502020200764502"), 0x1235, 2, "firmware",
    ).expect("encode linkToGlasses");
    let reply = session.send_wire("r1", "r1", &binding).expect("send linkToGlasses");
    let packets = outgoing_hex(&reply);
    assert!(packets.iter().any(|packet| {
        even_emulator_core::r1::frame::decode_lenient(&hex(packet), Some("firmware"))
            .is_ok_and(|frame| frame.module == 1 && frame.cmd == 0
                && frame.sub == 10 && frame.serial == 0x1235 && frame.status == 3)
    }), "missing firmware linkToGlasses acknowledgement: {packets:?}");

    // deviceStatus request: wrapper should deliver firmware's notification response. Its
    // battery byte (0x54, 84 %) is what the firmware makes of the modelled 4.11 V cell, and the
    // byte after it (2) says the ring is off the charger.
    let res = session
        .send_wire("r1", "r1", &hex("00565c87ff64016434120000010c008b5e"))
        .expect("send deviceStatus wire");
    let tx = outgoing_hex(&res);
    assert!(
        tx.iter()
            .any(|h| h == "00a81c09d164016434120300011300784654020100000000"),
        "missing firmware deviceStatus response notification, got {tx:?}"
    );

    // The firmware read the CCCD through sd_ble_gatts_value_get (0xAD) and the
    // shim returned the stored `0100`; this is what enables EUS notifications.
    let snap = session.snapshot();
    let shim = &snap["r1"]["executor"]["shim"];
    assert_eq!(
        shim["gattValues"]["0043"], "0100",
        "CCCD value not stored: {shim}"
    );
    let ad = shim["svcCounts"]["0xAD"].as_u64().unwrap_or(0);
    assert!(
        ad >= 2,
        "firmware should call sd_ble_gatts_value_get during connect, got {ad}"
    );

    let events = session
        .command("events", &json!({"limit": 5000}))
        .expect("events command")
        .to_string();
    assert!(events.contains("is_eus_notification_enabled = 1"));
    assert!(!events.contains("phone conn handle is invalid"));

    // Boot-time sensor probes now reach the virtual I2C devices: NFC init succeeds
    // and the GXT310 temperature chips respond with ID 0x50.
    assert!(events.contains("nfc_st25dvxxkc_init success"));
    assert!(!events.contains("GXT310"), "GXT310 probe failed: {events}");

    for (kind, payload) in [
        ("gh3_push", json!({"hex": "00\"\nquit"})),
        ("at", json!({"cmd": "AT^TEMP\"\nquit"})),
        ("gatt_write", json!({"hex": "zz\"\nquit"})),
        ("ble_evt", json!({"hex": "00\"\nquit"})),
    ] {
        assert!(
            session.inject("r1", kind, payload).is_err(),
            "monitor-breaking {kind} payload must be rejected"
        );
    }
}

/// The ring firmware sleeps in sd_app_evt_wait between events, as on the nRF52840, so idle
/// device time costs almost no host time. Before the board model let it sleep, the idle loop
/// spun at the full emulated MIPS and 2 s of ring time took about 22 s.
fn an_idle_ring_sleeps(session: &EmulatorSession) {
    let executed = || {
        session.snapshot()["r1"]["executor"]["executed_instructions"]
            .as_u64()
            .expect("instruction count")
    };
    let before = executed();
    session.advance(2000).expect("advance idle ring");
    let ran = executed() - before;
    // It runs about 160,000. The spinning loop ran tens of millions.
    assert!(ran < 1_000_000, "an idle ring ran {ran} instructions in 2 s");
}

#[test]
fn r1_suite() {
    let Some(mut session) = start_session("suite") else {
        return;
    };
    an_idle_ring_sleeps(&session);
    device_status_notification_and_gatt_value_get(&mut session);
    session.stop();
}

/// Another firmware build need not have the WFE-until-pending loop where 2.5.0.0005 has it.
/// The board model then returns from sd_app_evt_wait as before instead of jumping into
/// unknown code. The test puts a branch-to-self where the WFE was and pairs the phone.
#[test]
fn r1_evt_wait_returns_when_the_wfe_loop_is_elsewhere() {
    let context = "R1 Renode test r1_evt_wait_returns_when_the_wfe_loop_is_elsewhere";
    let Some(app) = common::r1_app_fixture(context) else {
        return;
    };
    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: common::r1_dat_if_present(),
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail(format!("{context}: renode executable not found"));
        return;
    };
    let tmp = create_private_temp_dir("even-r1-evt-wait").expect("temp dir");
    let mut adapter = R1ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create R1 executor");
    adapter.start().expect("start R1 Renode firmware");
    // Patch once just before the SVC, so the CPU is never inside the loop being replaced.
    adapter
        .proc
        .borrow_mut()
        .as_mut()
        .expect("R1 Renode process")
        .cmd(
            if common::r1_version() == "2.5.1.0007" {
                "cpu AddHook 0x9be40 \"machine.SystemBus.WriteWord(0x9be50, 0xe7fe); self.RemoveHooksAt(0x9be40)\""
            } else {
            "cpu AddHook 0x9ac10 \"machine.SystemBus.WriteWord(0x9ac20, 0xe7fe); self.RemoveHooksAt(0x9ac10)\""
            },
            None,
        )
        .expect("hook sd_app_evt_wait");

    adapter
        .inject("connected", &json!({}))
        .expect("inject connected");
    let replies = adapter
        .send_wire("r1", &hex("00cd13d2fa64016434120200080d00632701"))
        .expect("send pairAuth wire");
    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    assert!(
        replies
            .iter()
            .any(|(_, data)| data == &hex("00a28e2f0364016434120300080d00632b00")),
        "missing pairAuth firmware ack notification, got {replies:02x?}"
    );
}

/// The ring measures its battery on SAADC channel AIN5 and powers itself off after ten low
/// readings, about 60 s after boot. The board model reports a charged battery, so the ring
/// stays up.
#[test]
fn r1_reads_a_charged_battery_and_stays_on() {
    let Some(session) = start_session("r1_reads_a_charged_battery_and_stays_on") else {
        return;
    };
    // The firmware decides a power-off from ten battery readings taken over about 60 s.
    session
        .advance(61_000)
        .expect("advance through the battery readings that decide a power-off");
    assert_eq!(session.snapshot()["r1"]["battery"], 84);
    let lines: Vec<String> = session
        .events_since(0, Some("r1"), 20_000)
        .iter()
        .filter_map(|event| event["data"]["line"].as_str().map(str::to_string))
        .collect();
    session.stop();

    let reported: Vec<u32> = lines
        .iter()
        .filter_map(|line| line.split("battery:").nth(1))
        .filter_map(|rest| rest.split("voltage:").nth(1))
        .filter_map(|rest| rest.split(',').next()?.trim().parse().ok())
        .collect();
    assert!(
        !reported.is_empty() && reported.iter().all(|&mv| mv >= 3_600),
        "firmware battery voltage reports {reported:?} mV"
    );
    let low: Vec<_> = lines
        .iter()
        .filter(|line| line.contains("battery voltage low") || line.contains("[power] request"))
        .collect();
    assert!(low.is_empty(), "the ring saw a low battery: {low:?}");
}

/// The stock RTC model let the FreeRTOS tick count overtake the RTC counter about 30 s in, and the
/// tick handler then stepped 2^24 ticks and starved every task.
#[test]
fn r1_reads_every_write_across_tickless_sleeps() {
    let Some(session) = start_session("tickless sleeps") else {
        return;
    };
    session.advance_ms(250).expect("shift the writes");
    let mut unread = Vec::new();
    for write in 0..220 {
        let since = session.last_event_seq();
        session.send_wire("r1", "r1", &[1, 2, 3]).expect("write");
        let read = session
            .events_since(since, Some("r1"), 1000)
            .iter()
            .any(|event| event.to_string().contains("too short"));
        if !read {
            unread.push(write);
        }
    }
    assert!(unread.is_empty(), "the firmware never logged writes {unread:?}");
}

/// A 24-bit RTC at 32768 Hz wraps after 512 s. With the stock model the ring reset itself there
/// when it had gone on its charger.
#[test]
fn r1_keeps_running_when_its_rtc_wraps() {
    let Some(session) = start_session("RTC wrap") else {
        return;
    };
    let since = session.last_event_seq();
    for step in 0..53 {
        if step == 26 {
            session
                .inject("r1", "charging", json!({"charging": true}))
                .expect("put the ring on its charger");
        }
        session.advance_ms(10_000).expect("advance");
    }
    let events = session.events_since(since, Some("r1"), 100_000);
    let kinds: std::collections::BTreeSet<_> = events
        .iter()
        .filter_map(|event| event["kind"].as_str())
        .collect();
    println!("event kinds over 530 s: {kinds:?}");
    let restarts: Vec<_> = events
        .iter()
        .map(|event| event.to_string())
        .filter(|event| event.contains("reboot") || event.contains("reset"))
        .collect();
    assert!(restarts.is_empty(), "the ring restarted: {restarts:?}");
    let since = session.last_event_seq();
    session.send_wire("r1", "r1", &[1, 2, 3]).expect("write");
    assert!(
        session
            .events_since(since, Some("r1"), 1000)
            .iter()
            .any(|event| event.to_string().contains("too short")),
        "the firmware no longer reads writes after 530 s"
    );
}
