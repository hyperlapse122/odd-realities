//! A reset in a running Renode process must look like a fresh boot: device time starts at zero
//! on both sides of the monitor, memory written before the reset is gone, and the firmware boots
//! the same way it did the first time. Tests share one Renode process per suite and reset it
//! between scenarios, and the workbench and Node callers reset the same way.
//! Skips cleanly when Renode or the firmware is missing, unless EVEN_REQUIRE_RENODE=1.

use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::backend::renode::r1::R1ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::util::create_private_temp_dir;
use std::time::Duration;

mod common;

/// Milliseconds in Renode's `machine ElapsedVirtualTime` answer.
fn elapsed_ms(answer: &str) -> i64 {
    let stamp = answer
        .split("Elapsed Virtual Time: ")
        .nth(1)
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap_or_else(|| panic!("no virtual time in {answer:?}"));
    let parts: Vec<f64> = stamp
        .split(':')
        .map(|p| p.parse().unwrap_or_else(|e| panic!("{stamp}: {e}")))
        .collect();
    ((parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]) * 1000.0).round() as i64
}

const NOR_PROBE: u64 = 0x8000_1000;

fn g2_renode_ms(adapter: &G2ExecutorAdapter) -> i64 {
    elapsed_ms(
        &adapter
            .runner
            .cmd("machine ElapsedVirtualTime", Some(Duration::from_secs(10)))
            .expect("read G2 virtual time"),
    )
}

fn g2_uart(adapter: &G2ExecutorAdapter) -> String {
    String::from_utf8_lossy(&std::fs::read(adapter.run_dir.join("uart1.txt")).unwrap_or_default())
        .into_owned()
}

#[test]
fn g2_reset_boots_like_a_fresh_process() {
    let Some(bundle) = common::g2_bundle_fixture("G2 reset Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 reset Renode test: renode executable not found");
        return;
    };
    let tmp = create_private_temp_dir("even-g2-reset").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create G2 executor");
    adapter.start().expect("start G2 Renode firmware");
    let boot_ms = adapter.time_ms;
    let boot_uart = g2_uart(&adapter);
    assert_eq!(g2_renode_ms(&adapter), boot_ms, "fresh boot clocks disagree");
    assert_eq!(adapter.runner.read_u32(NOR_PROBE).expect("read NOR"), 0xFFFF_FFFF);

    // Scenario 1 leaves NOR written and device time advanced.
    adapter
        .runner
        .write_u32(NOR_PROBE, 0x1234_5678)
        .expect("write NOR");
    adapter.advance(1000).expect("run scenario 1");

    adapter.reboot().expect("reset G2");
    let renode_ms = g2_renode_ms(&adapter);
    let nor = adapter.runner.read_u32(NOR_PROBE).expect("read NOR after reset");
    let uart = g2_uart(&adapter);
    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    assert_eq!(nor, 0xFFFF_FFFF, "NOR written before the reset survived it");
    assert_eq!(adapter.time_ms, boot_ms, "reset boot took a different device time");
    assert_eq!(renode_ms, boot_ms, "Renode kept device time across the reset");
    assert_eq!(uart, boot_uart, "the firmware booted differently after the reset");
}

fn r1_cmd(adapter: &R1ExecutorAdapter, command: &str) -> String {
    adapter
        .proc
        .borrow_mut()
        .as_mut()
        .expect("R1 monitor")
        .cmd(command, Some(Duration::from_secs(10)))
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}

/// Ends the Renode process behind the adapter's back and waits until it has exited.
fn crash_renode(adapter: &R1ExecutorAdapter) {
    let mut guard = adapter.proc.borrow_mut();
    let proc = guard.as_mut().expect("R1 monitor");
    let _ = proc.cmd("quit", Some(Duration::from_secs(5)));
    let deadline = std::time::Instant::now() + Duration::from_secs(10);
    while proc.is_running() {
        assert!(
            std::time::Instant::now() < deadline,
            "Renode did not exit on quit"
        );
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn r1_boot_logs(adapter: &mut R1ExecutorAdapter) -> Vec<String> {
    adapter
        .drain_events()
        .into_iter()
        .filter_map(|event| {
            let value = serde_json::to_value(&event).ok()?;
            let message = value["data"]["message"].as_str()?.to_string();
            Some(format!("{} {message}", value["time_ms"]))
        })
        .collect()
}

/// The slot the ring's event store wrote this boot. Every boot appends one record to flash,
/// so the slot counts boots over the same flash file.
fn event_store_slot(logs: &[String]) -> u64 {
    logs.iter()
        .find_map(|line| line.split("[ep] scan done, write_idx=").nth(1))
        .and_then(|rest| rest.split_whitespace().next())
        .and_then(|n| n.parse().ok())
        .unwrap_or_else(|| panic!("no event store scan in the boot logs: {logs:?}"))
}

/// The boot logs with the event store lines, which differ by the slot, left out.
fn without_event_store(logs: &[String]) -> Vec<&String> {
    logs.iter().filter(|line| !line.contains("[ep] ")).collect()
}

#[test]
fn r1_reset_boots_like_a_fresh_process() {
    let Some(app) = common::r1_app_fixture("R1 reset Renode test") else {
        return;
    };
    let cfg = EmulatorConfig {
        r1_app: Some(app),
        r1_dat: common::r1_dat_if_present(),
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("R1 reset Renode test: renode executable not found");
        return;
    };
    let tmp = create_private_temp_dir("even-r1-reset").expect("temp dir");
    let mut adapter = R1ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create R1 executor");
    // The first boot over an empty flash file takes longer, so the reference is a second
    // process over the flash the first one wrote. Renode exits under the adapter first, so
    // the reset that starts that process is the one that recovers from a crashed Renode.
    adapter.start().expect("start R1 Renode firmware");
    adapter.advance(1000).expect("run the first boot");
    crash_renode(&adapter);
    adapter.reboot().expect("reset R1 after Renode exited");
    let boot_ms = adapter.time_ms;
    let boot_logs = r1_boot_logs(&mut adapter);
    assert!(!boot_logs.is_empty(), "fresh boot logged nothing");
    assert_eq!(
        elapsed_ms(&r1_cmd(&adapter, "machine ElapsedVirtualTime")),
        boot_ms,
        "fresh boot clocks disagree"
    );

    adapter.advance(1000).expect("run scenario 1");
    adapter.reboot().expect("reset R1");
    let renode_ms = elapsed_ms(&r1_cmd(&adapter, "machine ElapsedVirtualTime"));
    let reset_ms = adapter.time_ms;
    let logs = r1_boot_logs(&mut adapter);

    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    assert_eq!(reset_ms, boot_ms, "reset boot took a different device time");
    assert_eq!(renode_ms, boot_ms, "Renode kept device time across the reset");
    assert_eq!(
        without_event_store(&logs),
        without_event_store(&boot_logs),
        "the firmware booted differently after the reset"
    );
    // Flash is non-volatile: the reset boot sees the record the boot before it wrote, as it
    // did when a reset started a new Renode process over the same flash file.
    assert_eq!(
        event_store_slot(&logs),
        event_store_slot(&boot_logs) + 1,
        "the reset boot lost the flash the boot before it wrote"
    );
}
