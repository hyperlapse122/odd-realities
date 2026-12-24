//! Even G2 real display framebuffer capture through Renode firmware execution.
//!
//! Runs the original shipped G2 2.5.0.14 bundle. `start()` itself starts the firmware
//! UI with a touchpad double click, so the first snapshot after start already shows
//! Nema command lists rasterized into the real 576x288 4bpp firmware framebuffer, and
//! the frame endpoints return it. Skips cleanly when Renode or the shipped bundle is missing,
//! unless EVEN_REQUIRE_RENODE=1 is set, in which case the test fails.

use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::render::LensCanvas;
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::create_private_temp_dir;
use std::collections::BTreeSet;
use std::path::PathBuf;

mod common;

const LENS_W: usize = 576;
const LENS_H: usize = 288;
const FB4_LEN: usize = LENS_W * LENS_H / 2;
const PNG_MAGIC: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new() -> Self {
        Self(create_private_temp_dir("even-g2-display").expect("create private temp dir"))
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn tail_lines(text: &str, n: usize) -> String {
    let lines: Vec<&str> = text.lines().collect();
    let start = lines.len().saturating_sub(n);
    lines[start..].join("\n")
}

fn firmware_nema_rasterizes_real_display_framebuffer(adapter: &mut G2ExecutorAdapter) {
    let boot = adapter.snapshot();
    assert!(
        boot["fault"].is_null(),
        "G2 firmware faulted during boot: {}",
        boot["fault"]
    );
    assert_eq!(
        boot["executor"]["fault"],
        serde_json::Value::Null,
        "G2 executor fault after boot: {}",
        boot["executor"]["fault"]
    );
    assert_eq!(
        boot["executor"]["capture"]["source"], "framebuffer",
        "start() should leave the firmware drawing: {}",
        boot["executor"]["capture"]
    );
    assert_eq!(boot["boot_stage"], "first_frame");
    assert_eq!(boot["ui_started"], true);
    let lists_before = boot["executor"]["nema"]["lists"].as_u64().unwrap_or(0);
    let kicks_before = boot["executor"]["nema"]["kicks"].as_u64().unwrap_or(0);

    common::wait_until(adapter, "G2 UI Nema draw activity", 3000, 50, |a| {
        let snap = a.snapshot();
        let nema = &snap["executor"]["nema"];
        nema["kicks"].as_u64().unwrap_or(0) > kicks_before
            || nema["lists"].as_u64().unwrap_or(0) > lists_before
    });

    let snap = adapter.snapshot();
    assert!(
        snap["fault"].is_null(),
        "G2 firmware faulted while running UI: {}",
        snap["fault"]
    );
    assert_eq!(
        snap["executor"]["fault"],
        serde_json::Value::Null,
        "G2 executor fault while running UI: {}",
        snap["executor"]["fault"]
    );
    let checkpoints = &snap["executor"]["checkpoints"];
    assert_eq!(
        checkpoints["fault"], false,
        "G2 fault checkpoint should remain false: {checkpoints}"
    );

    let nema = &snap["executor"]["nema"];
    let lists_after = nema["lists"].as_u64().unwrap_or(0);
    let kicks_after = nema["kicks"].as_u64().unwrap_or(0);
    assert!(
        lists_after >= lists_before,
        "Nema command-list count went backwards: before={lists_before} after={lists_after} kicks={kicks_after}"
    );
    assert!(
        lists_after > 0,
        "Nema command lists were not submitted: lists={lists_after} kicks={kicks_after}"
    );

    let capture = &snap["executor"]["capture"];
    assert_eq!(
        capture["source"], "framebuffer",
        "capture source should be framebuffer when real pixels exist: {capture}"
    );
    assert_eq!(
        capture["fb_a4_non_empty"], true,
        "capture fb_a4_non_empty should be true: {capture}"
    );
    let fb_meta = &capture["frames"]["fb_a4.bin"];
    assert_eq!(fb_meta["size"], FB4_LEN as u64, "fb_a4.bin size mismatch");
    assert_eq!(
        fb_meta["non_empty"], true,
        "fb_a4.bin metadata should be non-empty: {fb_meta}"
    );
    assert_eq!(
        capture["frame"]["source"], "framebuffer",
        "frame source metadata mismatch: {}",
        capture["frame"]
    );
    assert_eq!(
        capture["frame"]["bytes"], FB4_LEN as u64,
        "frame bytes metadata mismatch: {}",
        capture["frame"]
    );
    assert_eq!(
        capture["frame"]["sha256"], fb_meta["sha256"],
        "frame sha256 should match frames.fb_a4.bin sha256"
    );
    assert_eq!(
        capture["counters"]["nema_lists"], lists_after,
        "capture counters.nema_lists should match nema.lists"
    );
    assert_eq!(
        capture["counters"]["fb_a4_bytes"], FB4_LEN as u64,
        "capture counters.fb_a4_bytes mismatch"
    );

    let fb_path = adapter.run_dir.join("fb_a4.bin");
    let fb = std::fs::read(&fb_path).expect("read captured fb_a4.bin");
    assert_eq!(fb.len(), FB4_LEN, "captured fb_a4.bin length mismatch");
    let nonzero = fb.iter().filter(|&&b| b != 0).count();
    assert!(
        nonzero > 0,
        "captured firmware framebuffer is empty (all zero); nema lists={lists_after} kicks={kicks_after}"
    );
    let unique_bytes: BTreeSet<u8> = fb.iter().copied().collect();
    assert!(
        unique_bytes.len() > 1,
        "captured firmware framebuffer does not vary: unique bytes={}",
        unique_bytes.len()
    );
    let unique_hi: BTreeSet<u8> = fb.iter().map(|b| b >> 4).collect();
    let unique_lo: BTreeSet<u8> = fb.iter().map(|b| b & 0x0f).collect();
    assert!(
        unique_hi.len() > 1 || unique_lo.len() > 1,
        "captured firmware framebuffer nibbles are constant: hi={unique_hi:?} lo={unique_lo:?}"
    );

    let frame4 = adapter.frame_4bpp().expect("frame_4bpp");
    assert_eq!(frame4.len(), FB4_LEN, "frame_4bpp length mismatch");
    assert_eq!(
        frame4, fb,
        "frame_4bpp does not match captured fb_a4.bin firmware framebuffer"
    );

    let png = adapter.frame_png(1).expect("frame_png");
    assert!(png.len() > 32, "PNG too short: {}", png.len());
    assert_eq!(
        &png[..8],
        &PNG_MAGIC,
        "frame_png does not start with PNG signature"
    );
    let png_w = u32::from_be_bytes([png[16], png[17], png[18], png[19]]);
    let png_h = u32::from_be_bytes([png[20], png[21], png[22], png[23]]);
    assert_eq!(png_w as usize, LENS_W, "PNG width mismatch");
    assert_eq!(png_h as usize, LENS_H, "PNG height mismatch");
    let mut expected_canvas = LensCanvas::default();
    for y in 0..LENS_H {
        for x in 0..LENS_W {
            let byte = fb[y * (LENS_W / 2) + x / 2];
            let v = if x % 2 == 0 { byte >> 4 } else { byte & 0x0f };
            expected_canvas.pixels[y * LENS_W + x] = v;
        }
    }
    let expected_png = expected_canvas
        .to_png_default(1)
        .expect("encode expected png from fb_a4.bin");
    assert_eq!(
        png, expected_png,
        "frame_png does not encode the captured fb_a4.bin firmware framebuffer"
    );

    let uart = std::fs::read_to_string(adapter.run_dir.join("uart1.txt")).unwrap_or_default();
    if let Some(line) = uart
        .lines()
        .find(|l| l.contains("display buffer transfer timer out!"))
    {
        panic!(
            "remaining firmware buffer-lock timeout log line: {line:?}\nUART tail:\n{}",
            tail_lines(&uart, 40)
        );
    }

    println!(
        "G2 display evidence: nema lists {lists_before}->{lists_after} kicks={kicks_after}, \
         fb_a4 nonzero_bytes={nonzero} unique_bytes={} sha256={}, frame_4bpp={} bytes matches, \
         frame_png={} bytes valid {}x{}, no display-buffer timeout",
        unique_bytes.len(),
        fb_meta["sha256"].as_str().unwrap_or(""),
        frame4.len(),
        png.len(),
        png_w,
        png_h
    );

    let mspi1 = 0x4006_1000u64;
    adapter.runner.write_u32(mspi1 + 0x208, 0x3FFF).unwrap();
    adapter.runner.write_u32(mspi1 + 0x200, 0x1FFF).unwrap();
    adapter.runner.write_u32(mspi1 + 0x00C, 0x9F).unwrap();
    adapter
        .runner
        .write_u32(mspi1, (8u32 << 16) | (1 << 10) | 1)
        .unwrap();
    let intstat = adapter.runner.read_u32(mspi1 + 0x204).unwrap();
    assert_eq!(
        intstat & 0x18C1,
        0x18C1,
        "MSPI1 PIO completion status bits missing: 0x{intstat:X}"
    );
    let nvic_isp = adapter.runner.read_u32(0xE000_E200).unwrap();
    assert_ne!(
        nvic_isp & (1 << 21),
        0,
        "MSPI1 completion did not pend IRQ21: ISPR0=0x{nvic_isp:X}"
    );

}

fn boot_to_frame_with_stage_events(
    adapter: &mut G2ExecutorAdapter,
    progress: &even_emulator_core::backend::BootProgress,
) {
    assert_eq!(progress.get().as_str(), "stopped");
    adapter.start().expect("start G2 Renode backend");
    assert_eq!(progress.get().as_str(), "first_frame");

    let snap = adapter.snapshot();
    let g2 = &snap;
    assert_eq!(g2["executor"]["capture"]["source"], "framebuffer", "{g2}");
    assert_eq!(g2["ui_started"], true);
    assert_eq!(g2["connected"], false, "no phone has written yet");
    assert_eq!(g2["auth"], false);
    let status = adapter.status();
    assert_eq!(status["boot_stage"], "first_frame");

    let stages: Vec<String> = adapter
        .events
        .iter()
        .filter(|e| e.kind == "boot_stage")
        .filter_map(|e| e.data["stage"].as_str().map(str::to_string))
        .collect();
    assert_eq!(
        stages,
        [
            "launching",
            "firmware_boot",
            "ble_ready",
            "ui_start",
            "first_frame"
        ]
    );

    let auth = even_emulator_core::g2::frame::encode_single(
        &even_emulator_core::util::hex_to_bytes("080410651a0408011004").unwrap(),
        0x80,
        0x00,
        247,
        1,
        1,
        2,
    )
    .expect("encode phone auth frame");
    adapter
        .send_wire("g2_r", &auth)
        .expect("phone auth with the UI running");
    let g2 = adapter.status();
    assert_eq!(g2["connected"], true, "{g2}");
    assert_eq!(g2["auth"], true, "firmware auth reply marks auth ok: {g2}");
}

#[test]
fn g2_display_suite() {
    let Some(bundle) = common::g2_bundle_fixture("G2 display Renode suite") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 display Renode suite: renode executable not found");
        return;
    };
    let tmp = TempDirGuard::new();
    let mut adapter =
        G2ExecutorAdapter::new(&cfg, &renode, &tmp.0).expect("create G2 executor");
    let progress = adapter.boot.clone();
    boot_to_frame_with_stage_events(&mut adapter, &progress);
    adapter.reboot().expect("reset G2 between display scenarios");
    firmware_nema_rasterizes_real_display_framebuffer(&mut adapter);
    adapter.stop();
    assert_eq!(progress.get().as_str(), "stopped");
}

/// Bottom-left status corner of the dashboard, where the firmware draws its crossed-out
/// phone icon while `UX_GetSystemBLEStatus` (0x484570) reports the phone link down.
fn phone_icon_corner(fb4: &[u8]) -> Vec<u8> {
    let canvas = LensCanvas::from_4bpp(fb4);
    (262..284)
        .flat_map(|y| canvas.pixels[y * canvas.width..][..24].to_vec())
        .collect()
}

#[test]
fn dashboard_drops_the_disconnected_icon_once_the_phone_connects() {
    let Some(bundle) = common::g2_bundle_fixture("G2 dashboard phone-link Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail("G2 dashboard phone-link Renode test: renode executable not found");
        return;
    }
    let session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("start G2 Renode backend");
    session.advance(2000).expect("let the dashboard settle");
    let before = phone_icon_corner(&session.screenshot_4bpp("g2").expect("dashboard frame"));
    assert!(
        before.iter().filter(|&&p| p != 0).count() > 40,
        "the dashboard should show the disconnected icon before any phone connects: {before:?}"
    );

    let auth = even_emulator_core::g2::frame::encode_single(
        &even_emulator_core::util::hex_to_bytes("080410651a0408011004").unwrap(),
        0x80,
        0x00,
        247,
        1,
        1,
        2,
    )
    .expect("encode phone auth frame");
    session
        .send_wire("g2", "g2_r", &auth)
        .expect("phone auth with the UI running");
    session
        .advance(3000)
        .expect("advance past pairing and the lens status sync");

    let uart =
        String::from_utf8_lossy(&session.get_file("g2/uart1.txt").expect("uart1 log")).into_owned();
    assert!(
        uart.contains("BleConnectStatusNotifyCallback _data = 1"),
        "the dashboard never learned that both lenses reach the phone: {}",
        tail_lines(&uart, 40)
    );
    let after = phone_icon_corner(&session.screenshot_4bpp("g2").expect("dashboard frame"));
    assert_ne!(after, before, "the disconnected icon is still drawn");
    session.stop();
}
