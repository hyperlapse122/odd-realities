use std::thread;
use std::time::{Duration, Instant};

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use serde_json::json;

mod common;

fn config() -> Option<EmulatorConfig> {
    let config = EmulatorConfig {
        g2_bundle: Some(common::g2_bundle_fixture("G2 recovery")?),
        g2_delay_patch: true,
        g2_start_ui: false,
        ..Default::default()
    };
    if config.find_renode().is_none() {
        common::skip_or_fail("G2 recovery: renode executable not found");
        return None;
    }
    Some(config)
}

fn start(config: EmulatorConfig) -> EmulatorSession {
    let session = EmulatorSession::new(config).expect("create G2 session");
    session.start().expect("cold-start G2");
    session
}

fn assert_ready(session: &EmulatorSession) {
    let snapshot = session.snapshot();
    assert_eq!(snapshot["g2"]["fault"], serde_json::Value::Null);
    assert_eq!(
        snapshot["g2"]["executor"]["checkpoints"]["hci_reset_complete"],
        true
    );
}

fn open_codec(session: &mut EmulatorSession) {
    session
        .inject("g2", "shell", json!({"line": "codec open"}))
        .expect("open codec");
    common::wait_until(session, "codec UART output", 1500, 50, |session| {
        session
            .get_file("g2/uart3.bin")
            .is_some_and(|bytes| bytes.starts_with(b"BUXX"))
    });
}

#[test]
fn g2_snapshot_recovery_preserves_session_isolation() {
    let Some(config) = config() else {
        return;
    };
    let (mut a, mut b) = thread::scope(|scope| {
        let other = config.clone();
        let a = scope.spawn(move || start(config));
        let b = scope.spawn(move || start(other));
        (a.join().unwrap(), b.join().unwrap())
    });
    assert_ne!(a.status()["run_dir"], b.status()["run_dir"]);
    assert_ready(&a);
    assert_ready(&b);

    open_codec(&mut a);
    assert!(b.get_file("g2/uart3.bin").unwrap_or_default().is_empty());

    open_codec(&mut b);
    let b_capture = b.get_file("g2/uart3.bin").unwrap();
    let b_time = b.status()["g2"]["time_ms"].as_i64().unwrap();

    for _ in 0..2 {
        a.reset(Some("g2")).expect("restore G2 boot snapshot");
        assert_ready(&a);
        assert!(a.get_file("g2/uart3.bin").unwrap_or_default().is_empty());
        assert_eq!(b.get_file("g2/uart3.bin").unwrap(), b_capture);
        assert_eq!(b.status()["g2"]["time_ms"], b_time);
        open_codec(&mut a);
    }
    b.advance(50).expect("advance peer after G2 recovery");
    assert!(b.status()["g2"]["time_ms"].as_i64().unwrap() > b_time);
}

fn measure_session(config: EmulatorConfig) -> (Duration, Duration, Duration) {
    let start_at = Instant::now();
    let session = start(config);
    let cold = start_at.elapsed();
    assert_ready(&session);
    let before = session.time_ms();
    let advance_at = Instant::now();
    session
        .advance_ms(500)
        .expect("advance G2 by 500 virtual ms");
    let advance = advance_at.elapsed();
    let elapsed_ms = session.time_ms() - before;
    assert!(
        (499..=501).contains(&elapsed_ms),
        "advanced {elapsed_ms} virtual ms"
    );
    let reset_at = Instant::now();
    session.reset(Some("g2")).expect("restore G2 boot snapshot");
    let reset = reset_at.elapsed();
    assert_ready(&session);
    (cold, advance, reset)
}

#[test]
#[ignore = "wall-clock benchmark with real firmware"]
fn benchmark_g2_cold_start_snapshot_recovery_and_parallel_sessions() {
    let Some(config) = config() else {
        return;
    };
    for sample in 0..5 {
        let serial = || {
            [
                measure_session(config.clone()),
                measure_session(config.clone()),
            ]
        };
        let parallel = || {
            thread::scope(|scope| {
                let a = scope.spawn(|| measure_session(config.clone()));
                let b = scope.spawn(|| measure_session(config.clone()));
                [a.join().unwrap(), b.join().unwrap()]
            })
        };
        for concurrent in [sample % 2 != 0, sample % 2 == 0] {
            let started = Instant::now();
            let (mode, timings) = if concurrent {
                ("parallel", parallel())
            } else {
                ("serial", serial())
            };
            eprintln!(
                "sample={} {mode} pair_wall={:?} (cold, advance_500ms, reset)={timings:?}",
                sample + 1,
                started.elapsed()
            );
        }
    }
}
