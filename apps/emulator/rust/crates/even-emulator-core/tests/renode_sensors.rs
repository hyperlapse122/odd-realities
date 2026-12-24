//! The workbench's sensor controls drive the unmodified G2 2.5.0.14 and R1 2.5.0.0005 firmware:
//! each control changes what a chip on the board measures, and the firmware's own log lines and
//! phone replies show that it reacted.
//! Tests skip cleanly when Renode or the firmware is unavailable (EVEN_REQUIRE_RENODE=1 makes a
//! skip fail).

use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::g2::frame;
use even_emulator_core::r1::frame as ring;
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::{create_private_temp_dir, hex_to_bytes};
use serde_json::{Value, json};
use std::path::PathBuf;

mod common;

const G2_SETTING: u8 = 0x09;
const REPORT_BATTERY: u32 = 12;
const REPORT_CHARGING: u32 = 13;

struct Glasses {
    adapter: G2ExecutorAdapter,
    dir: PathBuf,
}

impl Drop for Glasses {
    fn drop(&mut self) {
        self.adapter.stop();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

impl Glasses {
    fn boot(tag: &str, dual: bool) -> Option<Self> {
        let label = format!("G2 sensors {tag}");
        let bundle = common::g2_bundle_fixture(&label)?;
        let config = EmulatorConfig {
            g2_bundle: Some(bundle),
            g2_delay_patch: true,
            g2_dual_firmware: dual,
            ..Default::default()
        };
        let Some(renode) = config.find_renode() else {
            common::skip_or_fail(format!("{label}: Renode executable not found"));
            return None;
        };
        let dir = create_private_temp_dir(&format!("sensors-{tag}")).unwrap();
        let mut adapter = G2ExecutorAdapter::new(&config, &renode, &dir).unwrap();
        adapter.start().unwrap();
        Some(Self { adapter, dir })
    }

    fn inject(&mut self, kind: &str, payload: Value) {
        self.adapter
            .inject(kind, &payload)
            .unwrap_or_else(|err| panic!("inject {kind} {payload}: {err}"));
    }

    fn rejects(&mut self, kind: &str, payload: Value, reason: &str) {
        let err = self.adapter.inject(kind, &payload).unwrap_err().to_string();
        assert!(err.contains(reason), "{kind} {payload}: {err}");
    }

    /// Length of the lens log, to look only at what the firmware logs later.
    fn mark(&self, lens: &str) -> usize {
        self.log(lens).len()
    }

    fn log(&self, lens: &str) -> String {
        let path = match lens {
            "left" => self.dir.join("left/uart1.txt"),
            _ => self.dir.join("uart1.txt"),
        };
        String::from_utf8_lossy(&std::fs::read(path).unwrap()).into_owned()
    }

    fn wait_for_log(&mut self, lens: &str, after: usize, timeout_ms: i64, needle: &str) {
        let dir = self.dir.clone();
        let path = match lens {
            "left" => dir.join("left/uart1.txt"),
            _ => dir.join("uart1.txt"),
        };
        common::wait_until(&mut self.adapter, needle, timeout_ms, 100, |_| {
            let text = String::from_utf8_lossy(&std::fs::read(&path).unwrap()).into_owned();
            text.get(after..).is_some_and(|new| new.contains(needle))
        });
    }

    fn send(&mut self, payload: &[u8], sid: u8, flags: u8, sync_id: u8) {
        let request = frame::encode_single(payload, sid, flags, 247, sync_id, 1, 2).unwrap();
        self.adapter.send_wire("g2_r", &request).unwrap();
    }

    fn connect_phone(&mut self) {
        self.send(&hex_to_bytes("080410651a0408011004").unwrap(), 0x80, 0, 1);
    }

    /// Level and charging state in the last settings report the firmware sent the phone.
    fn phone_battery(&mut self) -> Option<(u64, bool)> {
        self.adapter.pump_wire_out().unwrap();
        self.adapter
            .events
            .iter()
            .rev()
            .filter(|event| event.kind == "wire_out")
            .filter_map(|event| hex_to_bytes(event.data["hex"].as_str()?).ok())
            .filter_map(|raw| frame::parse_frame(&raw).ok())
            .filter(|sent| sent.sid == G2_SETTING)
            .find_map(|sent| message(&sent.payload, 4))
            .map(|report| {
                (
                    varint(&report, REPORT_BATTERY).unwrap_or(0),
                    varint(&report, REPORT_CHARGING).unwrap_or(0) == 1,
                )
            })
    }

    /// Waits for the settings report the firmware sends the phone when its battery changes.
    fn wait_for_phone_battery(&mut self, percent: u64, charging: bool) {
        let mut last = None;
        for _ in 0..40 {
            last = self.phone_battery();
            if last == Some((percent, charging)) {
                return;
            }
            self.adapter.advance(500).unwrap();
        }
        panic!("the phone last heard {last:?}, not {percent} % charging {charging}");
    }
}

enum Field {
    Varint(u64),
    Bytes(Vec<u8>),
}

fn field(mut data: &[u8], wanted: u32) -> Option<Field> {
    fn take(data: &mut &[u8]) -> Option<u64> {
        let mut value = 0;
        for shift in (0..64).step_by(7) {
            let (&byte, rest) = data.split_first()?;
            *data = rest;
            value |= u64::from(byte & 0x7f) << shift;
            if byte & 0x80 == 0 {
                return Some(value);
            }
        }
        None
    }
    while !data.is_empty() {
        let key = take(&mut data)?;
        let value = take(&mut data)?;
        let field = if key & 7 == 2 {
            let (bytes, rest) = data.split_at_checked(value as usize)?;
            data = rest;
            Field::Bytes(bytes.to_vec())
        } else {
            Field::Varint(value)
        };
        if key >> 3 == u64::from(wanted) {
            return Some(field);
        }
    }
    None
}

fn message(data: &[u8], wanted: u32) -> Option<Vec<u8>> {
    match field(data, wanted)? {
        Field::Bytes(bytes) => Some(bytes),
        Field::Varint(_) => None,
    }
}

fn varint(data: &[u8], wanted: u32) -> Option<u64> {
    match field(data, wanted)? {
        Field::Varint(value) => Some(value),
        Field::Bytes(_) => None,
    }
}

#[test]
fn ambient_light_drives_the_firmware_auto_brightness() {
    let Some(mut g2) = Glasses::boot("als", false) else {
        return;
    };
    g2.inject("als", json!({"lux": 1500}));
    g2.wait_for_log("right", 0, 5_000, "als_value:1500");
    g2.wait_for_log("right", 0, 5_000, "recv brightness_level:100");

    let mark = g2.mark("right");
    g2.inject("als", json!({"lux": 0}));
    g2.wait_for_log("right", mark, 5_000, "als_value:0");
    g2.wait_for_log(
        "right",
        mark,
        10_000,
        "ALSSyncHandler, recv brightness_level:",
    );
    g2.rejects("als", json!({"lux": 5000}), "0 to 4095");
}

#[test]
fn head_up_wakes_the_dashboard_and_head_down_is_noticed() {
    let Some(mut g2) = Glasses::boot("head", false) else {
        return;
    };
    common::wait_until(
        &mut g2.adapter,
        "the dashboard to time out",
        30_000,
        500,
        |adapter| adapter.snapshot()["display_on"] == false,
    );
    let mark = g2.mark("right");
    g2.inject("head_up", json!({"angle": 30}));
    g2.wait_for_log(
        "right",
        mark,
        3_000,
        "Check head-up event,euler_data[1]=31.00,threshold=30",
    );
    g2.wait_for_log("right", mark, 3_000, "start up dashboard app");
    common::wait_until(
        &mut g2.adapter,
        "the display to turn on",
        3_000,
        100,
        |adapter| adapter.snapshot()["display_on"] == true,
    );

    let mark = g2.mark("right");
    g2.inject("head_down", json!({"angle": -45}));
    g2.wait_for_log(
        "right",
        mark,
        3_000,
        "Check head-down event,euler_data[1]=-45.00",
    );
}

#[test]
fn imu_pitch_is_the_head_angle_the_firmware_measures() {
    let Some(mut g2) = Glasses::boot("imu", false) else {
        return;
    };
    // At or below its 30 degree setting the firmware sees no head-up.
    g2.inject("imu", json!({"pitch": 29}));
    g2.adapter.advance(1_000).unwrap();
    assert!(!g2.log("right").contains("Check head-up event"));

    g2.inject("imu", json!({"pitch": 42.5}));
    g2.wait_for_log(
        "right",
        0,
        3_000,
        "Check head-up event,euler_data[1]=42.50,threshold=30",
    );
    g2.inject("imu", json!({"pitch": 5}));
    g2.wait_for_log(
        "right",
        0,
        3_000,
        "Check head-down event,euler_data[1]=5.00",
    );
    g2.rejects("imu", json!({"x": 0.0}), "requires pitch");
    g2.rejects("imu", json!({"pitch": 91}), "-90 to 90");
}

#[test]
fn battery_level_reaches_the_phone_in_both_directions() {
    let Some(mut g2) = Glasses::boot("battery", false) else {
        return;
    };
    g2.connect_phone();
    for percent in [20, 80, 55] {
        g2.inject(
            "battery",
            json!({"left": percent, "right": percent, "soc": percent}),
        );
        g2.wait_for_phone_battery(percent, false);
    }
    // The glasses report their emptier lens.
    g2.inject("battery", json!({"left": 35}));
    g2.wait_for_phone_battery(35, false);
    g2.rejects("battery", json!({"soc": 101}), "0 to 100");
}

#[test]
fn charging_reaches_both_lenses_and_the_phone() {
    let Some(mut g2) = Glasses::boot("charging", true) else {
        return;
    };
    g2.connect_phone();
    g2.inject("battery", json!({"left": 35, "right": 62}));
    g2.wait_for_log("right", 0, 10_000, "to 35");
    g2.wait_for_log("left", 0, 10_000, "to 35");
    g2.wait_for_phone_battery(35, false);

    g2.inject("charging", json!({"charging": true}));
    for lens in ["right", "left"] {
        g2.wait_for_log(lens, 0, 15_000, "charging state changed from 0 to 1");
    }
    g2.wait_for_phone_battery(35, true);

    let mark = g2.mark("right");
    g2.inject("charging", json!({"charging": false}));
    g2.wait_for_log("right", mark, 15_000, "charging state changed from 1 to 0");
    g2.wait_for_phone_battery(35, false);
}

#[test]
fn docked_glasses_charge_and_the_phone_hears_it() {
    let Some(mut g2) = Glasses::boot("dock", false) else {
        return;
    };
    g2.connect_phone();
    g2.wait_for_phone_battery(84, false);
    g2.inject(
        "case_insert",
        json!({"soc": 100, "charging": false, "lid_status": 0}),
    );
    // The modelled case charges 1 % a second, too fast for the gauge, which reports the full cell.
    g2.wait_for_phone_battery(85, true);
    g2.adapter.advance(16_000).unwrap();
    assert_eq!(g2.adapter.snapshot()["battery"]["soc"], 100);
    g2.wait_for_phone_battery(100, true);

    g2.inject("case_remove", json!({}));
    for _ in 0..3 {
        g2.adapter.advance(4_000).unwrap();
        let shown = g2.adapter.snapshot()["battery"]["soc"].as_u64().unwrap();
        assert_eq!(g2.phone_battery(), Some((shown, false)));
    }
}

/// Only the left lens streams its microphone, so `auto` must not reach the right one.
#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn auto_mic_audio_leaves_through_the_left_lens() {
    let Some(mut g2) = Glasses::boot("mic", true) else {
        return;
    };
    g2.connect_phone();
    let page = even_emulator_core::proto::encode_message(
        &json!({
            "Cmd": 0, "MagicRandom": 7,
            "CreateMessage": {"ContainerTotalNum": 1, "TextObject": [{
                "ContainerID": 1, "ContainerName": "text1", "IsEventCapture": 1, "Content": "Audio",
                "XPosition": 0, "YPosition": 0, "Width": 300, "Height": 100
            }], "widgetId": 10000}
        }),
        Some("evenhub_main_msg_ctx"),
        even_emulator_core::proto::schema(),
    )
    .unwrap();
    g2.send(&page, 0xe0, 0x20, 2);
    g2.send(&hex_to_bytes("080f10669201020801").unwrap(), 0xe0, 0x20, 3);

    let before = g2.adapter.events.len();
    g2.inject(
        "mic_pcm",
        json!({"lens": "auto", "data": "002400dc".repeat(12_000)}),
    );
    g2.adapter.advance(500).unwrap();
    g2.adapter.pump_wire_out().unwrap();
    let events = &g2.adapter.events[before..];
    assert!(
        events
            .iter()
            .any(|event| event.kind == "mic_injected" && event.data["peer"] == "g2_l"),
        "the audio did not go to the left codec"
    );
    let audio: Vec<_> = events
        .iter()
        .filter(|event| event.kind == "wire_out" && event.data["characteristic"] == "6402")
        .collect();
    assert!(!audio.is_empty(), "no firmware audio notification");
    assert!(audio.iter().all(|event| event.data["peer"] == "g2_l"));
}

struct Ring(EmulatorSession);

impl Ring {
    fn boot(tag: &str) -> Option<Self> {
        let label = format!("R1 sensors {tag}");
        let config = EmulatorConfig {
            r1_app: Some(common::r1_app_fixture(&label)?),
            ..Default::default()
        };
        if config.find_renode().is_none() {
            common::skip_or_fail(format!("{label}: Renode executable not found"));
            return None;
        }
        let session = EmulatorSession::new(config).unwrap();
        session.start().unwrap();
        Some(Self(session))
    }

    fn inject(&self, kind: &str, payload: Value) {
        self.0
            .inject("r1", kind, payload.clone())
            .unwrap_or_else(|err| panic!("inject {kind} {payload}: {err}"));
    }

    /// Battery percentage and charging state in the firmware's deviceStatus reply.
    fn status(&self) -> (u8, bool) {
        let send = |hex: &str| {
            let request = hex_to_bytes(hex).unwrap();
            self.0.send_wire("r1", "r1", &request).unwrap()
        };
        // The ring drops an unauthenticated link, so each request pairs first.
        send("00cd13d2fa64016434120200080d00632701");
        let reply = send("00565c87ff64016434120000010c008b5e");
        let status = reply["outgoing"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|packet| hex_to_bytes(packet["hex"].as_str()?).ok())
            .filter_map(|raw| ring::decode_lenient(&raw, Some("firmware")).ok())
            .find(|frame| (frame.module, frame.cmd, frame.sub) == (1, 0, 1))
            .unwrap_or_else(|| panic!("no deviceStatus in {reply}"));
        (status.payload[0], status.payload[1] == 1)
    }

    /// The firmware polls the charger and counts the level on its own timers, so the moment
    /// differs from run to run.
    fn wait_for(&self, label: &str, seconds: u32, ready: impl Fn() -> bool) {
        for _ in 0..seconds / 10 {
            if ready() {
                return;
            }
            self.0.advance(10_000).unwrap();
        }
        assert!(ready(), "{label} took more than {seconds} s of ring time");
    }

    fn logged(&self, needle: &str) -> bool {
        self.0
            .events_since(0, Some("r1"), 20_000)
            .iter()
            .any(|event| {
                event["data"]["line"]
                    .as_str()
                    .is_some_and(|line| line.contains(needle))
            })
    }
}

#[test]
fn ring_battery_falls_to_the_injected_level() {
    let Some(ring) = Ring::boot("battery") else {
        return;
    };
    assert_eq!(ring.status(), (84, false));
    ring.inject("battery", json!({"percent": 40}));
    // The firmware averages eight readings, 30 s apart, twice.
    ring.0.advance(480_000).unwrap();
    assert_eq!(ring.status(), (40, false));
    ring.0.stop();
}

#[test]
fn ring_reports_the_charger_and_charges_up() {
    let Some(ring) = Ring::boot("charging") else {
        return;
    };
    ring.inject("charging", json!({"charging": true}));
    ring.wait_for("the charger state", 60, || {
        ring.logged("charge report settled: 2")
    });
    assert_eq!(ring.status(), (84, true));
    // On the charger the firmware counts the level up by time.
    ring.wait_for("the level to rise", 600, || ring.status().0 > 84);

    ring.inject("charging", json!({"charging": false}));
    ring.wait_for("the charger to leave", 60, || {
        ring.logged("charge report settled: 1")
    });
    assert!(!ring.status().1);
    ring.0.stop();
}
