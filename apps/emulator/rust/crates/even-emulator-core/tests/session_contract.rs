//! The session's capability, status and frame endpoints, and the adapter input guards that
//! need no booted Renode process. Firmware-sensitive checks stay in the renode_* suites.

use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::errors::EmulatorError;
use even_emulator_core::util::create_private_temp_dir;
use serde_json::json;

mod common;

#[test]
fn session_contract_and_frame_endpoints() {
    let Some(config) = common::both_config("session contract") else {
        return;
    };
    let session = common::started(config);
    let caps = session.capabilities();
    assert_eq!(caps["name"], "renode");
    assert_eq!(caps["executes_firmware"], true);
    assert_eq!(caps["deterministic"], true);
    assert_eq!(caps["devices"], json!(["g2", "r1"]), "{caps}");
    assert_eq!(caps["display"], true);
    assert_eq!(caps["touch"], true);
    assert_eq!(caps["mic"], true);
    assert_eq!(caps["ble"], true);

    let status = session.start().expect("status after start");
    assert_eq!(status["backend"], "renode");
    assert_eq!(status["started"], true);
    let cli_status = session
        .command("status", &json!({}))
        .expect("status command");
    assert_eq!(cli_status["backend"], "renode");
    let cli_snapshot = session
        .command("snapshot", &json!({}))
        .expect("snapshot command");
    assert_eq!(cli_snapshot["backend"], "renode");

    let png = session.screenshot_png("g2", 1).expect("G2 frame png");
    assert!(png.len() > 100);
    assert_eq!(&png[..8], &[0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a]);
    let fb = session.screenshot_4bpp("g2").expect("G2 frame 4bpp");
    assert_eq!(fb.len(), 576 * 288 / 2);
    let r1_png = session.screenshot_png("r1", 1).expect("R1 frame png");
    assert!(r1_png.starts_with(b"\x89PNG"));
    let r1_fb = session.screenshot_4bpp("r1").expect("R1 frame 4bpp");
    assert_eq!(r1_fb.len(), 576 * 288 / 2);

    let first = session.frame_since("g2", 0).expect("first frame read");
    let again = session
        .frame_since("g2", first.seq)
        .expect("second frame read");
    if first.seq != 0 {
        assert_eq!(again.fb4, None, "no advance, no frame change");
    }
    assert!(
        session.frame_since("r1", 0).is_err(),
        "R1 has no firmware framebuffer"
    );
    let error = session
        .send_wire("unknown", "nope", &[0x01])
        .expect_err("unknown device must error");
    assert!(matches!(error, EmulatorError::Other(_)), "{error:?}");
    assert!(error.to_string().contains("unknown device"));
    session.stop();
}

#[test]
fn g2_adapter_rejects_bad_inputs_without_booting_renode() {
    let Some(bundle) = common::g2_bundle_fixture("G2 adapter guards") else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail("G2 adapter guards: renode executable not found");
        return;
    };
    let tmp = create_private_temp_dir("even-g2-contract").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create G2 adapter");

    let err = adapter
        .inject("not_a_real_inject_kind", &json!({}))
        .expect_err("unsupported G2 inject kind must error");
    assert!(
        err.to_string().contains("no verified hardware hook"),
        "unexpected unsupported inject error: {err}"
    );

    let err = adapter
        .inject("mic", &json!({"data": [1, 2, 3]}))
        .expect_err("odd-length PCM16LE must fail explicitly");
    assert!(
        matches!(err, EmulatorError::BackendUnavailable(_))
            && err.to_string().contains("even byte length"),
        "unexpected mic boundary error: {err}"
    );

    let err = adapter
        .send_wire("nope", &[0xAA])
        .expect_err("unsupported G2 wire channel must error");
    assert!(
        err.to_string()
            .contains("unsupported G2 phone wire channel"),
        "unexpected wire channel error: {err}"
    );

    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);
}
