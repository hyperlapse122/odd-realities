use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::crc::{
    crc16_ccitt_false_default, crc16_modbus_default, crc32_ieee_default, crc32c_default,
};
use even_emulator_core::errors::EmulatorError;
use even_emulator_core::proto::{decode_message, encode_message, schema};
use even_emulator_core::render::LensCanvas;
use even_emulator_core::session::doctor_report;
use even_emulator_core::state::EventLog;
use serde_json::json;

#[test]
fn crc_vectors_match_firmware_checkpoints() {
    assert_eq!(crc16_ccitt_false_default(b"123456789"), 0x29B1);
    assert_eq!(crc16_modbus_default(b"123456789"), 0x4B37);
    assert_eq!(crc32_ieee_default(b"123456789"), 0xCBF4_3926);
    assert_eq!(crc32c_default(b"123456789"), 0xC052_A8C8);
    assert_eq!(crc32c_default(&[b'A'; 64]), 0x405C_3FFE);
    let range: Vec<u8> = (0..64u8).collect();
    assert_eq!(crc32c_default(&range), 0xCF41_BC26);
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn schema_has_all_messages_and_auth_vector() {
    assert_eq!(schema().messages.len(), 362);
    let raw = encode_message(
        &json!({
            "commandId": 4,
            "magicRandom": 0x65,
            "authMgr": {"secAuth": true, "phoneType": 4}
        }),
        Some("DevCfgDataPackage"),
        schema(),
    )
    .unwrap();
    assert_eq!(hex(&raw), "080410651a0408011004");
    let decoded = decode_message(&raw, Some("DevCfgDataPackage"), schema(), true).unwrap();
    assert_eq!(decoded["commandId"]["value"], 4);
    assert_eq!(decoded["authMgr"]["secAuth"], true);
    assert_eq!(decoded["authMgr"]["phoneType"]["value"], 4);
}

#[test]
fn explicit_zero_repeated_and_unknown_fields_roundtrip() {
    let raw = encode_message(
        &json!({"ItemCount": 0, "ItemName": ["a", "b"]}),
        Some("List_ItemContainerProperty"),
        schema(),
    )
    .unwrap();
    let dec = decode_message(&raw, Some("List_ItemContainerProperty"), schema(), true).unwrap();
    assert_eq!(dec["ItemCount"], 0);
    assert_eq!(dec["ItemName"], json!(["a", "b"]));

    let unknown = decode_message(&[0x08, 0x01, 0x98, 0x06, 0x07], None, schema(), true).unwrap();
    assert_eq!(unknown["1"], 1);
    let with_msg = decode_message(
        &[0x08, 0x01, 0x98, 0x06, 0x07],
        Some("DevCfgDataPackage"),
        schema(),
        true,
    )
    .unwrap();
    assert_eq!(with_msg["commandId"]["value"], 1);
    assert_eq!(with_msg["_unknown"][0]["tag"], 99);
}

#[test]
fn canvas_png_and_4bpp() {
    let mut canvas = LensCanvas::default();
    canvas.clear(0);
    canvas.fill_rect(10, 10, 20, 10, 15);
    canvas.draw_text(32, 12, "EVEN G2", 12, 1, None);
    assert_eq!(canvas.pixels.len(), 576 * 288);
    assert_eq!(canvas.to_4bpp().len(), 576 * 288 / 2);
    let png = canvas.to_png_default(1).unwrap();
    assert!(png.starts_with(b"\x89PNG\r\n\x1a\n"));
    assert!(png.windows(4).any(|w| w == b"IHDR"));
}

#[test]
fn event_log_limit_and_sequence() {
    let mut log = EventLog::new(5);
    for i in 0..7 {
        log.add(i, "g2", "test", "k", json!({"i": i}));
    }
    assert_eq!(log.since(0, None, 100).len(), 5);
    assert_eq!(log.since(6, None, 100)[0].data["i"], 6);
    assert_eq!(log.last_seq(), 7);
}

#[test]
fn missing_firmware_is_explicit() {
    let cfg = EmulatorConfig::default();
    match cfg.require_firmware("g2") {
        Err(EmulatorError::FirmwareUnavailable { device, .. }) => assert_eq!(device, "G2"),
        other => panic!("expected FirmwareUnavailable, got {other:?}"),
    }
    let tmp = std::env::temp_dir().join(format!("even-core-test-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    std::fs::write(tmp.join("bundle.bin"), b"EVENOTA\0").unwrap();
    let mut cfg = EmulatorConfig::default();
    cfg.firmware_dir = Some(tmp.clone());
    let fw = cfg.resolve_firmware();
    assert!(fw.has_g2());
    assert_eq!(fw.g2_bundle, Some(tmp.join("bundle.bin")));
    let _ = std::fs::remove_dir_all(tmp);
}

#[test]
fn explicit_firmware_directory_picks_the_newest_versioned_g2_bundle() {
    let root = even_emulator_core::util::create_private_temp_dir("even-fw-dir-test").unwrap();
    let old = root.join("g2/2.5.0.14/bundle.bin");
    let new = root.join("g2/2.5.1.12/bundle.bin");
    for path in [&old, &new] {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, b"x").unwrap();
    }
    let mut config = EmulatorConfig::default();
    config.firmware_dir = Some(root.clone());
    assert_eq!(config.resolve_firmware().g2_bundle, Some(new));
    config.g2_bundle = Some(old.clone());
    assert_eq!(config.resolve_firmware().g2_bundle, Some(old));
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn firmware_cache_supplies_newest_version_only_when_nothing_is_named() {
    let cache = even_emulator_core::util::create_private_temp_dir("even-fw-cache-test").unwrap();
    let put = |rel: &str| {
        let path = cache.join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, b"x").unwrap();
        path
    };
    put("g2/2.5.0.9/bundle.bin");
    let g2_newest = put("g2/2.5.0.14/bundle.bin");
    std::fs::create_dir_all(cache.join("g2/2.6.0.0")).unwrap();
    std::fs::create_dir_all(cache.join("g2/not-a-version")).unwrap();
    let r1_app = put("r1/2.5.0.0005/application.bin");
    let r1_dat = put("r1/2.5.0.0005/application.dat");
    put("r1/2.5.0.0004/application.bin");

    let mut cfg = EmulatorConfig::default();
    cfg.firmware_cache = Some(cache.clone());
    let fw = cfg.resolve_firmware();
    assert_eq!(
        fw.g2_bundle,
        Some(g2_newest),
        "2.5.0.14 sorts above 2.5.0.9; empty 2.6.0.0 is skipped"
    );
    assert_eq!(fw.r1_app, Some(r1_app));
    assert_eq!(fw.r1_dat, Some(r1_dat));
    assert!(cfg.require_firmware("g2").is_ok() && cfg.require_firmware("r1").is_ok());

    let latest = put("r1/2.5.1.0007/application.bin");
    let named = EmulatorConfig {
        firmware_dir: Some(cache.clone()),
        ..EmulatorConfig::default()
    };
    for input in [&named, &cfg] {
        let resolved = input.resolve_firmware();
        assert_eq!(resolved.r1_app.as_ref(), Some(&latest));
        assert_eq!(resolved.r1_dat, None);
    }
    let latest_dat = put("r1/2.5.1.0007/application.dat");
    assert_eq!(named.resolve_firmware().r1_dat, Some(latest_dat));

    let explicit = put("elsewhere/bundle.bin");
    cfg.g2_bundle = Some(explicit.clone());
    let fw = cfg.resolve_firmware();
    assert_eq!(fw.g2_bundle, Some(explicit), "an explicit path wins");
    assert_eq!(fw.r1_app, None, "naming any firmware turns the cache off");

    let report = doctor_report(&EmulatorConfig {
        firmware_cache: Some(cache.clone()),
        ..EmulatorConfig::default()
    });
    assert_eq!(report["firmware"]["g2_available"], true);
    assert_eq!(report["firmware"]["r1_available"], true);
    let _ = std::fs::remove_dir_all(cache);
}

#[test]
fn doctor_report_sees_loaded_schema_and_scenarios() {
    let external = cfg!(feature = "full-schema-tests")
        || std::env::var_os("ODD_EMULATOR_WIRE_SCHEMA").is_some();
    let report = doctor_report(&EmulatorConfig::default());
    assert_eq!(report["schema"]["ok"], true);
    assert_eq!(report["schema"]["messages"], if external { 362 } else { 16 });
    assert_eq!(report["scenarios"].as_array().unwrap().len(), 6);
}

fn hex(data: &[u8]) -> String {
    data.iter().map(|b| format!("{b:02x}")).collect()
}

#[test]
fn malformed_protobuf_and_builder_bounds_return_errors() {
    use even_emulator_core::proto::{decode_message, schema};
    let mut bad = vec![0x80u8; 32];
    assert!(decode_message(&bad, None, schema(), true).is_err());
    bad = vec![0x0a, 0xff, 0xff, 0xff, 0xff, 0x7f];
    assert!(decode_message(&bad, Some("DevCfgDataPackage"), schema(), true).is_err());

    let empty = serde_json::json!([]);
    assert!(
        even_emulator_core::g2::services::evenhub_create_image_page("T", &empty, 1, 0, 0).is_err()
    );
    let five = serde_json::json!([{}, {}, {}, {}, {}]);
    assert!(
        even_emulator_core::g2::services::evenhub_create_image_page("T", &five, 1, 0, 0).is_err()
    );
    assert!(even_emulator_core::g2::services::evenhub_ack(0, 0, 999, 0, None).is_err());
    assert_eq!(
        even_emulator_core::util::hex_to_bytes("0x0102").unwrap(),
        vec![1, 2]
    );
}
