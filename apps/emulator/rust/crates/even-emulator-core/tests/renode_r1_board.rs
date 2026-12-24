//! R1 board-model behavior that the firmware relies on, checked through the Renode monitor.
//! Tests skip cleanly when Renode or the shipped firmware assets are unavailable.

use even_emulator_core::backend::renode::R1ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::r1::frame;
use even_emulator_core::util::{create_private_temp_dir, hex_to_bytes};
use serde_json::json;
use std::path::PathBuf;
use std::time::Instant;

mod common;

const SAADC: u64 = 0x4000_7000;
const NVMC_CONFIG: u64 = 0x4001_E504;
const STORAGE_BASE: u64 = 0xD1000;
/// Above the firmware's initial stack pointer (0x2003B6C8), so nothing else uses it.
const SCRATCH_RAM: u64 = 0x2003_FF00;

struct Ring {
    adapter: R1ExecutorAdapter,
    dir: PathBuf,
}

impl Ring {
    fn boot(context: &str) -> Option<Self> {
        let app = common::r1_app_fixture(context)?;
        let cfg = EmulatorConfig {
            r1_app: Some(app),
            r1_dat: common::r1_dat_if_present(),
            ..Default::default()
        };
        let Some(renode) = cfg.find_renode() else {
            common::skip_or_fail(format!("{context}: renode executable not found"));
            return None;
        };
        let dir = create_private_temp_dir("even-r1-board").expect("temp dir");
        let mut adapter = R1ExecutorAdapter::new(&cfg, &renode, &dir).expect("create R1 executor");
        adapter.start().expect("start R1 Renode firmware");
        Some(Self { adapter, dir })
    }

    fn monitor(&self, command: &str) -> String {
        self.adapter
            .proc
            .borrow_mut()
            .as_mut()
            .expect("R1 Renode process")
            .cmd(command, None)
            .expect(command)
    }

    fn read32(&self, address: u64) -> u32 {
        let text = self.monitor(&format!("sysbus ReadDoubleWord {address:#x}"));
        let token = text
            .split_whitespace()
            .find(|t| t.starts_with("0x"))
            .unwrap_or_else(|| panic!("no value in {text:?}"));
        u32::from_str_radix(&token[2..], 16).expect("hex word")
    }

    fn write32(&self, address: u64, value: u32) {
        self.monitor(&format!("sysbus WriteDoubleWord {address:#x} {value:#x}"));
    }
}

fn hex(s: &str) -> Vec<u8> {
    (0..s.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
        .collect()
}

/// Connects the phone and sends pairAuth; true when the firmware acks it.
fn pair(adapter: &mut R1ExecutorAdapter) -> bool {
    adapter
        .inject("connected", &json!({}))
        .expect("inject connected");
    let replies = adapter
        .send_wire("r1", &hex("00cd13d2fa64016434120200080d00632701"))
        .expect("send pairAuth wire");
    replies
        .iter()
        .any(|(_, data)| data == &hex("00a28e2f0364016434120300080d00632b00"))
}

impl Drop for Ring {
    fn drop(&mut self) {
        self.adapter.stop();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// On the nRF52840, TASKS_SAMPLE converts and writes the result to RESULT.PTR, and TASKS_STOP
/// only raises EVENTS_STOPPED. The firmware's shutdown writes STOP while RESULT.PTR still
/// holds a stack slot from an earlier reading, so a STOP that wrote a sample corrupted RAM.
#[test]
fn r1_saadc_writes_samples_on_sample_and_nothing_on_stop() {
    let Some(ring) =
        Ring::boot("R1 Renode test r1_saadc_writes_samples_on_sample_and_nothing_on_stop")
    else {
        return;
    };
    ring.write32(SAADC + 0x62C, SCRATCH_RAM as u32);
    ring.write32(SAADC + 0x630, 1);
    ring.write32(SCRATCH_RAM, 0xA5A5_A5A5);

    ring.write32(SAADC + 0x114, 0);
    ring.write32(SAADC + 0x008, 1);
    assert_eq!(
        ring.read32(SAADC + 0x114),
        1,
        "TASKS_STOP raises EVENTS_STOPPED"
    );
    assert_eq!(
        ring.read32(SCRATCH_RAM),
        0xA5A5_A5A5,
        "TASKS_STOP wrote to RESULT.PTR"
    );
    assert_eq!(
        ring.read32(SAADC + 0x400),
        0,
        "an idle SAADC reports STATUS Ready"
    );

    ring.write32(SAADC + 0x104, 0);
    ring.write32(SAADC, 1); // TASKS_START
    assert_eq!(
        ring.read32(SAADC + 0x100),
        1,
        "TASKS_START raises EVENTS_STARTED"
    );
    ring.write32(SAADC + 0x004, 1);
    assert_eq!(
        ring.read32(SCRATCH_RAM) & 0xFFFF,
        2350,
        "TASKS_SAMPLE writes the battery reading to RESULT.PTR"
    );
    assert_eq!(ring.read32(SAADC + 0x634), 1, "RESULT.AMOUNT");
    assert_eq!(
        ring.read32(SAADC + 0x104),
        1,
        "a full buffer raises EVENTS_END"
    );
}

/// A page erase is non-volatile like any other flash write: the backing file that a reset or
/// a new process reads must hold 0xFF for the whole page, not only for the erasing word.
#[test]
fn r1_flash_page_erase_reaches_the_backing_file() {
    let Some(mut ring) = Ring::boot("R1 Renode test r1_flash_page_erase_reaches_the_backing_file")
    else {
        return;
    };
    let page = 0xF7000;
    ring.write32(NVMC_CONFIG, 1);
    for offset in (0..0x1000).step_by(0x400) {
        ring.write32(page + offset, 0x1234_5678);
    }
    ring.write32(NVMC_CONFIG, 2);
    ring.write32(page + 0x800, 0xFFFF_FFFF);
    ring.write32(NVMC_CONFIG, 0);
    assert_eq!(ring.read32(page), 0xFFFF_FFFF, "erase in memory");
    ring.adapter.stop();

    let flash = std::fs::read(ring.dir.join("flash.bin")).expect("flash.bin");
    let start = (page - STORAGE_BASE) as usize;
    let kept: Vec<usize> = (start..start + 0x1000)
        .filter(|&i| flash[i] != 0xFF)
        .map(|i| i - start)
        .collect();
    assert!(
        kept.is_empty(),
        "erased page still holds bytes at offsets {kept:x?} in flash.bin"
    );
}

/// pairDelete unpairs the ring and then reboots it with SYSRESETREQ, outside the DFU path. An
/// nRF52840 restarts into its application with flash intact. The emulated ring has no MBR at
/// 0x0, so before the fix its core faulted at 0xFFFFFFFE on every instruction and each 100 ms
/// of ring time cost about 10 s of host time.
#[test]
fn r1_firmware_reboot_restarts_the_ring_with_its_flash() {
    let Some(mut ring) =
        Ring::boot("R1 Renode test r1_firmware_reboot_restarts_the_ring_with_its_flash")
    else {
        return;
    };
    let marker = 0xF7FF0;
    ring.write32(NVMC_CONFIG, 1);
    ring.write32(marker, 0x5A5A_1234);
    ring.write32(NVMC_CONFIG, 0);
    assert!(pair(&mut ring.adapter), "pairAuth ack before the reboot");
    ring.adapter.drain_events();

    let pair_delete = frame::encode_command(
        0,
        0,
        17,
        &[],
        10,
        frame::make_status(false, true, 0),
        "firmware",
    )
    .expect("encode pairDelete");
    ring.adapter
        .send_wire("r1", &pair_delete)
        .expect("send pairDelete");
    let before = ring.adapter.time_ms;
    let started = Instant::now();
    let mut reboot = None;
    for _ in 0..5 {
        ring.adapter
            .advance(300)
            .expect("advance through the reboot");
        reboot = ring
            .adapter
            .drain_events()
            .into_iter()
            .find(|event| event.channel == "dfu" && event.kind == "reboot");
        if reboot.is_some() {
            break;
        }
    }
    let reboot = reboot.unwrap_or_else(|| {
        panic!(
            "no reboot event after pairDelete ({:?} of host time, pc {})",
            started.elapsed(),
            ring.monitor("cpu PC").trim()
        )
    });
    assert_eq!(reboot.data["reason"], "system_reset", "{:?}", reboot.data);
    assert!(
        ring.adapter.time_ms > before,
        "ring time went back from {before} to {}",
        ring.adapter.time_ms
    );
    assert_eq!(
        ring.read32(marker),
        0x5A5A_1234,
        "flash survives the reboot"
    );
    assert!(pair(&mut ring.adapter), "pairAuth ack after the reboot");
}

/// Sends pairDelete, after which the firmware resets with SYSRESETREQ, and advances until the
/// adapter reports the reboot or puts the ring in DFU.
fn pair_delete() -> Vec<u8> {
    frame::encode_command(
        0,
        0,
        17,
        &[],
        10,
        frame::make_status(false, true, 0),
        "firmware",
    )
    .expect("encode pairDelete")
}

fn pair_delete_and_reset(ring: &mut Ring) -> Vec<even_emulator_core::state::DeviceEvent> {
    ring.adapter
        .send_wire("r1", &pair_delete())
        .expect("send pairDelete");
    let mut events = Vec::new();
    for _ in 0..5 {
        ring.adapter
            .advance(300)
            .expect("advance through the reset");
        events.extend(ring.adapter.drain_events());
        if events
            .iter()
            .any(|e| e.channel == "dfu" && matches!(e.kind.as_str(), "reboot" | "dfu_mode"))
        {
            break;
        }
    }
    events
}

/// The link shows a notification only after it left the ring, so one sent just before a reset
/// must not vanish with the ring's RAM.
#[test]
fn r1_notifications_sent_before_a_reset_reach_the_phone() {
    let Some(mut ring) = Ring::boot("R1 Renode test r1_notifications_before_a_reset") else {
        return;
    };
    assert!(pair(&mut ring.adapter), "pairAuth ack before the reset");
    let health_on = [0x44, 0x33, 0x22, 0x11, 1, 0, 0, 0, 0, 0, 0, 0];
    for (module, cmd, sub, payload) in [(1, 0, 14, &health_on[..]), (2, 1, 4, &[])] {
        let open = frame::encode_v2(module, cmd, sub, payload, 9, 0x02, "firmware").unwrap();
        ring.adapter
            .send_wire("r1", &open)
            .expect("open the heart rate test");
    }
    ring.adapter
        .inject("set_hr", &json!({"value": 77}))
        .expect("set_hr");
    let reported = |event: &even_emulator_core::state::DeviceEvent| {
        event.data["message"]
            .as_str()
            .is_some_and(|message| message.contains("ble proto tx:cmd:0x020101"))
    };
    while !ring.adapter.drain_events().iter().any(reported) {
        assert!(ring.adapter.time_ms < 10_000, "no heart rate report");
        ring.adapter.advance(50).expect("wait for a report");
    }
    // The ring reports once a second.
    ring.adapter.advance(800).expect("wait for the next report");
    ring.adapter
        .send_wire("r1", &pair_delete())
        .expect("send pairDelete");
    ring.adapter
        .advance(1500)
        .expect("advance through the reset");
    let events = ring.adapter.drain_events();
    let reset = events
        .iter()
        .position(|event| event.kind == "reboot")
        .expect("pairDelete resets the ring");
    let logged_at = events[..reset]
        .iter()
        .rfind(|event| reported(event))
        .expect("a heart rate report before the reset")
        .time_ms;
    let sent_at = events[..reset]
        .iter()
        .filter(|event| event.kind == "wire_out")
        .filter(|event| {
            hex_to_bytes(event.data["hex"].as_str().unwrap_or_default())
                .ok()
                .and_then(|raw| frame::decode_lenient(&raw, Some("firmware")).ok())
                .is_some_and(|frame| (frame.module, frame.cmd, frame.sub) == (2, 1, 1))
        })
        .map(|event| event.time_ms)
        .next_back();
    assert!(
        sent_at.is_some_and(|sent| sent >= logged_at),
        "the last report was logged at {logged_at} ms, the phone last got one at {sent_at:?}"
    );
}

const GPREGRET: u64 = 0x4000_051C;

/// A soft reset on an nRF52840 keeps RAM and GPREGRET, and RESETREAS gains SREQ (bit 2).
#[test]
fn r1_firmware_reboot_keeps_ram_gpregret_and_reports_sreq() {
    let Some(mut ring) = Ring::boot("R1 Renode test r1_firmware_reboot_keeps_ram_gpregret") else {
        return;
    };
    ring.write32(SCRATCH_RAM, 0x1234_5678);
    ring.write32(GPREGRET, 0x12);
    let events = pair_delete_and_reset(&mut ring);
    assert!(
        events
            .iter()
            .any(|e| e.kind == "reboot" && e.data["reason"] == "system_reset"),
        "no reboot after pairDelete"
    );
    assert_eq!(
        ring.read32(SCRATCH_RAM),
        0x1234_5678,
        "RAM survives a soft reset"
    );
    assert_eq!(
        ring.read32(GPREGRET),
        0x12,
        "GPREGRET survives a soft reset"
    );
    assert!(
        events.iter().any(|e| e.data["message"]
            .as_str()
            .is_some_and(|m| m.contains("RESETREAS raw = 0x00000004"))),
        "the rebooted firmware did not read SREQ in RESETREAS"
    );
}

/// The nRF5 bootloader starts DFU when it finds 0xB1 in GPREGRET after a reset, so a firmware
/// that sets it and resets without logging its shutdown still lands in DFU.
#[test]
fn r1_firmware_reset_with_the_dfu_gpregret_enters_dfu() {
    let Some(mut ring) = Ring::boot("R1 Renode test r1_firmware_reset_with_the_dfu_gpregret")
    else {
        return;
    };
    ring.write32(GPREGRET, 0xB1);
    let events = pair_delete_and_reset(&mut ring);
    let entered = events
        .iter()
        .find(|e| e.kind == "dfu_mode")
        .unwrap_or_else(|| panic!("no DFU entry after the reset: {events:?}"));
    assert_eq!(entered.data["mode"], "bootloader", "{:?}", entered.data);
    assert!(
        !events.iter().any(|e| e.kind == "reboot"),
        "the application booted again instead of the bootloader"
    );
}
