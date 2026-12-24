//! The G2 board's STIMER keeps the firmware's idle cost close to the glasses'.
//!
//! The FreeRTOS tick sets an STIMER compare every millisecond through
//! am_hal_stimer_compare_delta_set, which spins until the STTMR counter moves two counts. On
//! silicon that is at most 61 us at 32768 Hz. A counter that only moved in 1 ms steps made the
//! firmware spin about half of every millisecond, so the CPU never got to idle.
//! Skips cleanly when Renode or the shipped bundle is missing, unless EVEN_REQUIRE_RENODE=1.

use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::util::create_private_temp_dir;

mod common;

fn executed_instructions(adapter: &G2ExecutorAdapter) -> u64 {
    let out = adapter
        .runner
        .cmd("cpu ExecutedInstructions", None)
        .expect("read instruction count");
    u64::from_str_radix(out.trim().trim_start_matches("0x"), 16)
        .unwrap_or_else(|e| panic!("instruction count {out:?}: {e}"))
}

#[test]
fn g2_idle_dashboard_uses_a_fraction_of_the_cpu() {
    let Some(bundle) = common::g2_bundle_fixture("G2 STIMER Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 STIMER Renode test: renode executable not found");
        return;
    };
    let tmp = create_private_temp_dir("even-g2-timer").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create G2 executor");
    adapter.start().expect("start G2 Renode firmware");
    // The only boot that runs without the delay patch, which also skips the STIMER
    // compare-delta spins, so it checks the boot the display suite checks with the patch.
    let status = adapter.status();
    assert_eq!(
        status["boot_stage"], "first_frame",
        "the unpatched boot drew no frame: {status}"
    );
    let stages: Vec<&str> = adapter
        .events
        .iter()
        .filter(|e| e.kind == "boot_stage")
        .filter_map(|e| e.data["stage"].as_str())
        .collect();
    assert_eq!(
        stages,
        [
            "launching",
            "firmware_boot",
            "ble_ready",
            "ui_start",
            "first_frame"
        ],
        "the unpatched boot went through its stages out of order"
    );
    let mut last_kicks = adapter.runner.nema_kicks().expect("read Nema kicks");
    let mut stable = 0;
    let mut waited = 0;
    while stable < 3 && waited < 2000 {
        adapter.advance(100).expect("settle the dashboard");
        waited += 100;
        let kicks = adapter.runner.nema_kicks().expect("read Nema kicks");
        if kicks == last_kicks {
            stable += 1;
        } else {
            stable = 0;
            last_kicks = kicks;
        }
    }

    let before = executed_instructions(&adapter);
    adapter.advance(2000).expect("run the dashboard");
    let per_second = (executed_instructions(&adapter) - before) / 2;

    // After the measurement, so a connected phone does not change what the dashboard costs.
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
    let status = adapter.status();
    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    // The board runs the CPU at 200 MIPS. The idle dashboard needs about 25 M instructions per
    // second; the stepped counter pushed it past 100 M.
    assert!(
        per_second < 60_000_000,
        "the idle dashboard executed {per_second} instructions per device second"
    );
    assert_eq!(
        status["auth"], true,
        "the unpatched firmware did not authorize a phone with the UI running: {status}"
    );
}

const STCFG: u64 = 0x4000_8800;
const STTMR: u64 = 0x4000_8804;

/// STTMR runs at 32768 Hz however often the firmware rewrites STCFG. A write between two 1 ms
/// service ticks once let the next tick add a full millisecond, so the counter ran ahead.
#[test]
fn g2_sttmr_keeps_time_across_stcfg_writes() {
    let Some(bundle) = common::g2_bundle_fixture("G2 STTMR Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 STTMR Renode test: renode executable not found");
        return;
    };
    let tmp = create_private_temp_dir("even-g2-sttmr").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create G2 executor");
    adapter.start().expect("start G2 Renode firmware");
    adapter.advance(1000).expect("settle the dashboard");

    let stcfg = adapter.runner.read_u32(STCFG).expect("read STCFG");
    let before = adapter.runner.read_u32(STTMR).expect("read STTMR");
    // 1.5 ms steps put every other write half way between two service ticks.
    let (writes, step) = (40, 0.0015);
    for _ in 0..writes {
        adapter.runner.run_for(step).expect("run");
        adapter
            .runner
            .write_u32(STCFG, stcfg)
            .expect("rewrite STCFG");
    }
    let counted = adapter
        .runner
        .read_u32(STTMR)
        .expect("read STTMR")
        .wrapping_sub(before);
    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    let expected = (f64::from(writes) * step * 32768.0) as u32;
    assert!(
        counted.abs_diff(expected) <= 2,
        "STTMR counted {counted} over {expected} counts of virtual time"
    );
}

const STMINTSTAT: u64 = 0x4000_8904;
const STMINTCLR: u64 = 0x4000_8908;
const SCMPR1: u64 = 0x4000_8824;
const STCFG_COMPAREB_EN: u32 = 1 << 9;

/// Writing SCMPRn sets a compare that many counts after the current STTMR, as on Apollo
/// silicon. The firmware's tickless idle writes the counts it wants to sleep, so a model that
/// took the write as an absolute count matched at once and woke the CPU every millisecond.
/// Uses compare B, which the firmware leaves off, with its interrupt left masked.
#[test]
fn g2_stimer_compare_fires_the_written_delta_later() {
    let Some(bundle) = common::g2_bundle_fixture("G2 STIMER compare Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 STIMER compare Renode test: renode executable not found");
        return;
    };
    let tmp = create_private_temp_dir("even-g2-scmpr").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create G2 executor");
    adapter.start().expect("start G2 Renode firmware");
    let r = &mut adapter.runner;

    let stcfg = r.read_u32(STCFG).expect("read STCFG");
    r.write_u32(STCFG, stcfg | STCFG_COMPAREB_EN).expect("enable compare B");
    r.write_u32(STMINTCLR, 0b10).expect("clear compare B status");
    let delta = 3277; // 100 ms at 32768 Hz
    let now = r.read_u32(STTMR).expect("read STTMR");
    r.write_u32(SCMPR1, delta).expect("write SCMPR1");
    let target = r.read_u32(SCMPR1).expect("read SCMPR1");
    r.run_for(0.095).expect("run to just before the compare");
    let early = r.read_u32(STMINTSTAT).expect("read STMINTSTAT") & 0b10;
    r.run_for(0.010).expect("run past the compare");
    let late = r.read_u32(STMINTSTAT).expect("read STMINTSTAT") & 0b10;
    r.write_u32(STCFG, stcfg).expect("restore STCFG");
    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    assert!(
        target.wrapping_sub(now).abs_diff(delta) <= 2,
        "SCMPR1 reads {target} after writing {delta} at STTMR {now}"
    );
    assert_eq!(early, 0, "compare B matched before its delta elapsed");
    assert_ne!(late, 0, "compare B did not match after its delta elapsed");
}

const TICK_COUNT: u64 = 0x2007_86EC;
const TICK_STAMP: u64 = 0x2007_84BC;

/// Once the dashboard closes the display, the firmware's 1 kHz CTIMER0 stops and only the
/// FreeRTOS tickless idle wakes the CPU, so the glasses sleep most of each second. Every tick
/// still counts: the port keeps the STTMR count of the last tick boundary, which stays 32
/// counts per tick behind the tick count when no tick is lost.
#[test]
fn g2_closed_display_sleeps_without_losing_ticks() {
    let Some(bundle) = common::g2_bundle_fixture("G2 tickless idle Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 tickless idle Renode test: renode executable not found");
        return;
    };
    let tmp = create_private_temp_dir("even-g2-tickless").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create G2 executor");
    adapter.start().expect("start G2 Renode firmware");
    adapter.advance(15000).expect("let the dashboard close the display");

    let lag = |adapter: &G2ExecutorAdapter| {
        let ticks = adapter.runner.read_u32(TICK_COUNT).expect("read tick count");
        let stamp = adapter.runner.read_u32(TICK_STAMP).expect("read tick stamp");
        ticks.wrapping_mul(32).wrapping_sub(stamp)
    };
    let lag_before = lag(&adapter);
    let ticks_before = adapter.runner.read_u32(TICK_COUNT).expect("read tick count");
    let insns_before = executed_instructions(&adapter);
    adapter.advance(3000).expect("run with the display closed");
    let per_second = (executed_instructions(&adapter) - insns_before) / 3;
    let ticks = adapter
        .runner
        .read_u32(TICK_COUNT)
        .expect("read tick count")
        .wrapping_sub(ticks_before);
    let lag_after = lag(&adapter);
    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    // Waking every millisecond costs about 11 M instructions per second here.
    assert!(
        per_second < 2_000_000,
        "the closed display executed {per_second} instructions per device second"
    );
    assert!(ticks > 0, "the FreeRTOS tick did not advance");
    assert_eq!(
        lag_after, lag_before,
        "the tick count drifted from STTMR over {ticks} ticks"
    );
}
