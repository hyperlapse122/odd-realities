use even_emulator_core::crc::{crc16_modbus, crc32_ieee_default, crc32c_default};
use even_emulator_core::r1::frame as f;
use serde_json::json;

fn hex(s: &str) -> Vec<u8> {
    let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    (0..clean.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&clean[i..i + 2], 16).unwrap())
        .collect()
}

#[test]
fn known_crc_vectors() {
    assert_eq!(crc16_modbus(b"123456789", 0xFFFF), 0x4B37);
    assert_eq!(crc32_ieee_default(b"123456789"), 0xCBF43926);
    assert_eq!(crc32c_default(b"123456789"), 0xC052A8C8);
}

#[test]
fn app_and_firmware_roundtrip() {
    let payload: Vec<u8> = (0..20).collect();
    for variant in ["app", "firmware"] {
        let raw = f::encode_v2(2, 1, 2, &payload, 0x4567, 0x02, variant).unwrap();
        let decoded = f::decode_frame_struct(&raw, None, true, true).unwrap();
        assert_eq!(decoded.variant, variant);
        assert_eq!(decoded.module, 2);
        assert_eq!(decoded.cmd, 1);
        assert_eq!(decoded.sub, 2);
        assert_eq!(decoded.serial, 0x4567);
        assert_eq!(decoded.status, 0x02);
        assert_eq!(decoded.payload, payload);
        assert_eq!(decoded.declared_length as usize, 12 + payload.len());
        assert!(decoded.crc16_ok);
        let summary = f::decode_frame(&raw).unwrap();
        assert_eq!(summary["module"], 2);
        assert_eq!(summary["variant"], variant);
        assert_eq!(
            summary["payload_hex"],
            "000102030405060708090a0b0c0d0e0f10111213"
        );
    }
}

#[test]
fn app_and_firmware_outer_layout() {
    let model = f::encode_model(1, 0, 1, &[], 0x1234, 0x00).unwrap();
    let app = f::encode_frame(&model, "app").unwrap();
    let fw = f::encode_frame(&model, "firmware").unwrap();
    assert_eq!(&app[1..5], &crc32_ieee_default(&model).to_be_bytes());
    assert_eq!(&fw[1..5], &crc32c_default(&model).to_le_bytes());
    assert_eq!(
        f::decode_frame_struct(&app, Some("app"), true, true)
            .unwrap()
            .module,
        1
    );
    assert!(f::decode_frame_struct(&app, Some("firmware"), true, true).is_err());
}

#[test]
fn known_fixed_vectors() {
    let model = hex("64016434120000010c008b5e");
    let outer = hex("00565c87ff64016434120000010c008b5e");
    assert_eq!(
        f::encode_command(0, 0, 0, &[], 0x1234, 0, "firmware").unwrap(),
        outer
    );
    assert_eq!(f::encode_model(1, 0, 1, &[], 0x1234, 0).unwrap(), model);
    let dec = f::decode_frame_struct(&outer, None, true, true).unwrap();
    assert_eq!(dec.crc16, 0x5E8B);
    assert_eq!(dec.status, 0x00);
    assert_eq!(dec.serial, 0x1234);

    let resp_model = hex("640164341203000113007d7001010100000000");
    let resp = f::encode_v2(1, 0, 1, &[1, 1, 1, 0, 0, 0, 0], 0x1234, 0x03, "firmware").unwrap();
    assert_eq!(&resp[5..], &resp_model[..]);
    assert_eq!(u16::from_le_bytes([resp_model[10], resp_model[11]]), 0x707D);
    assert_eq!(&resp[1..5], &crc32c_default(&resp_model).to_le_bytes());

    let hs_req_model = hex("640164020000000e0c00202b");
    let hs_req_outer = hex("0053d8aa05640164020000000e0c00202b");
    assert_eq!(
        f::encode_command(0, 0, 12, &[], 2, 0, "firmware").unwrap(),
        hs_req_outer
    );
    assert_eq!(
        &f::encode_v2(1, 0, 0x0E, &[], 2, 0, "firmware").unwrap()[5..],
        &hs_req_model[..]
    );

    let hs_resp_model = hex("640164020003000e1800e598443322110100000000000000");
    let hs_resp = f::encode_v2(
        1,
        0,
        0x0E,
        &hex("443322110100000000000000"),
        2,
        0x03,
        "firmware",
    )
    .unwrap();
    assert_eq!(&hs_resp[5..], &hs_resp_model[..]);
    assert_eq!(
        u16::from_le_bytes([hs_resp_model[10], hs_resp_model[11]]),
        0x98E5
    );

    let ss_resp_model = hex("640164020003000f18000540000000000001000000000000");
    let ss_resp = f::encode_v2(
        1,
        0,
        0x0F,
        &hex("000000000001000000000000"),
        2,
        0x03,
        "firmware",
    )
    .unwrap();
    assert_eq!(&ss_resp[5..], &ss_resp_model[..]);
    assert_eq!(
        u16::from_le_bytes([ss_resp_model[10], ss_resp_model[11]]),
        0x4005
    );

    let mut algo_model = hex("640164020003000b2500f7c7");
    algo_model.extend_from_slice(&[0u8; 25]);
    let algo = f::encode_v2(1, 0, 0x0B, &[0u8; 25], 2, 0x03, "firmware").unwrap();
    assert_eq!(&algo[5..], &algo_model[..]);
    assert_eq!(u16::from_le_bytes([algo_model[10], algo_model[11]]), 0xC7F7);

    let mut set_key_payload = vec![64u8];
    set_key_payload.extend_from_slice(&[b'A'; 64]);
    let set_req = f::encode_command(0, 0, 11, &set_key_payload, 9, 0x02, "firmware").unwrap();
    let dec_key = f::decode_frame_struct(&set_req, None, true, true).unwrap();
    assert_eq!(dec_key.declared_length as usize, 12 + 65);
    let ack = f::encode_ack(&dec_key, &[], 0, "firmware", None).unwrap();
    let ack_frame = f::decode_frame_struct(&ack, None, true, true).unwrap();
    assert_eq!(ack_frame.module, 1);
    assert_eq!(ack_frame.cmd, 0);
    assert_eq!(ack_frame.sub, 0x0C);
    assert_eq!(ack_frame.serial, 9);
    assert_eq!(ack_frame.status, 0x03);
    assert_eq!(ack_frame.declared_length, 12);
}

#[test]
fn command_sub_mapping() {
    assert_eq!(f::module_wire(0), 1);
    assert_eq!(f::module_wire(1), 2);
    assert_eq!(f::module_wire(2), 3);
    assert_eq!(f::module_wire(9), 127);
    assert_eq!(f::cmd_wire(8), 8);
    assert_eq!(f::cmd_wire(9), 8);
    assert_eq!(f::cmd_wire(10), 9);
    assert_eq!(f::cmd_wire(11), 127);
    let expected_system: &[(i64, u8)] = &[
        (0, 1),
        (1, 2),
        (2, 3),
        (3, 4),
        (4, 5),
        (5, 6),
        (6, 7),
        (7, 8),
        (8, 9),
        (9, 10),
        (10, 11),
        (11, 12),
        (12, 14),
        (13, 15),
        (14, 16),
        (15, 17),
        (16, 18),
        (17, 19),
        (18, 126),
        (19, 127),
        (20, 128),
        (21, 129),
        (22, 130),
        (23, 132),
        (41, 133),
        (42, 134),
    ];
    for &(ordinal, wire) in expected_system {
        assert_eq!(f::sub_wire(0, ordinal), Some(wire));
        assert_eq!(f::sub_ordinal(0, wire as i64), Some(ordinal));
    }
    assert_eq!(f::command_spec(1, 1, 24).unwrap().sub_wire, 1);
    assert_eq!(f::command_spec(1, 1, 25).unwrap().sub_wire, 2);
    assert_eq!(f::command_spec(1, 1, 27).unwrap().sub_wire, 3);
    assert_eq!(f::command_spec(1, 1, 37).unwrap().sub_wire, 4);
    assert_eq!(f::command_spec(1, 1, 38).unwrap().sub_wire, 5);
    assert_eq!(f::command_spec(1, 2, 39).unwrap().sub_wire, 4);
    assert_eq!(f::command_spec(1, 3, 27).unwrap().sub_wire, 3);
    assert_eq!(f::command_spec(1, 4, 36).unwrap().sub_wire, 4);
    assert_eq!(f::command_spec(1, 5, 26).unwrap().sub_wire, 2);
    assert_eq!(f::command_spec(1, 6, 29).unwrap().sub_wire, 3);
    assert_eq!(f::command_spec(1, 9, 40).unwrap().sub_wire, 2);
    assert_eq!(f::command_spec(1, 9, 40).unwrap().cmd_wire, 8);
    assert_eq!(f::command_spec(1, 9, 40).unwrap().module_wire, 2);
    assert_eq!(f::command_spec(2, 7, 31).unwrap().sub_wire, 0);
    assert_eq!(f::command_spec(2, 7, 32).unwrap().sub_wire, 1);
    assert_eq!(f::command_spec(2, 8, 33).unwrap().sub_wire, 0);
    assert_eq!(f::command_spec(2, 10, 34).unwrap().sub_wire, 0);
    assert_eq!(f::command_spec(2, 10, 34).unwrap().cmd_wire, 9);
    assert_eq!(f::resolve_command(1, 0, 1).unwrap().name, "deviceStatus");
    assert_eq!(f::resolve_command(1, 0, 10).unwrap().name, "linkToGlasses");
    assert_eq!(f::resolve_command(2, 0x7F, 1).unwrap().name, "reportEnable");
    assert_eq!(f::resolve_command(3, 9, 0).unwrap().name, "sportState");
    assert_eq!(f::resolve_command(2, 8, 2).unwrap().name, "vivoTestOpen");
    assert!(f::command_spec(3, 11, 30).is_err());

    let catalog = f::command_catalog_json().unwrap();
    let arr = catalog.as_array().unwrap();
    assert_eq!(arr.len(), f::commands().len());
    assert!(
        arr.iter()
            .any(|sp| sp["name"] == "linkToGlasses" && sp["sub_wire"] == 10)
    );
    assert!(
        arr.iter()
            .any(|sp| sp["name"] == "reportEnable" && sp["cmd_wire"] == 127)
    );
}

#[test]
fn resolve_args_semantics() {
    // module/cmd/sub names
    assert_eq!(
        f::resolve_args(&json!("system"), &json!(0), &json!("deviceInfo")).unwrap(),
        (1, 0, 2)
    );
    assert_eq!(
        f::resolve_args(&json!("health"), &json!("heartRate"), &json!("daily")).unwrap(),
        (2, 1, 1)
    );
    // implied cmd from module name
    assert_eq!(
        f::resolve_args(&json!("heartRate"), &json!(0), &json!("daily")).unwrap(),
        (2, 1, 1)
    );
    assert_eq!(
        f::resolve_args(&json!("heartRate"), &json!(""), &json!("daily")).unwrap(),
        (2, 1, 1)
    );
    assert_eq!(
        f::resolve_args(&json!("spo2"), &json!(0), &json!("point")).unwrap(),
        (2, 2, 2)
    );
    let (mw, cw, sw) =
        f::resolve_args(&json!("sportState"), &json!(0), &json!("sportState")).unwrap();
    assert_eq!((mw, cw, sw), (3, 9, 0));
    let (mw, cw, sw) =
        f::resolve_args(&json!("sport"), &json!("sportState"), &json!("sportState")).unwrap();
    assert_eq!((mw, cw, sw), (3, 9, 0));
    // aliases
    assert_eq!(
        f::resolve_args(&json!("system"), &json!("system"), &json!("linkToGlasses")).unwrap(),
        (1, 0, 10)
    );
    assert_eq!(
        f::resolve_args(
            &json!("health"),
            &json!("healthSetting"),
            &json!("reportEnable")
        )
        .unwrap(),
        (2, 127, 1)
    );
    // direct COMMANDS lookup by canonical name, including special reportEnable
    let (mw, cw, sw) = f::resolve_args(
        &json!("health"),
        &json!("healthSetting"),
        &json!("reportEnable"),
    )
    .unwrap();
    assert_eq!((mw, cw, sw), (2, 127, 1));
    // numbers and digit strings
    assert_eq!(
        f::resolve_args(&json!("1"), &json!("2"), &json!("24")).unwrap(),
        (2, 2, 1)
    );
    assert_eq!(
        f::resolve_args(&json!(0), &json!(0), &json!(10)).unwrap(),
        (1, 0, 11)
    );
    // errors
    assert!(f::resolve_args(&json!("nope"), &json!(0), &json!(0)).is_err());
    assert!(f::resolve_args(&json!("system"), &json!("nope"), &json!(0)).is_err());
    assert!(f::resolve_args(&json!("system"), &json!(0), &json!("nope")).is_err());
    assert!(f::resolve_args(&json!("testable"), &json!(11), &json!(30)).is_err());
}

#[test]
fn legacy_fallback_roundtrip() {
    let raw = f::encode_legacy(0x08, 0x0D, &hex("3f0101"), 1, 0, 1, &hex("971953f9")).unwrap();
    assert_eq!(raw, hex("00971953f964016401000000080d003f0101"));
    match f::decode(&raw, None, true).unwrap() {
        f::DecodedFrame::Legacy(legacy) => {
            assert_eq!(legacy.cmd, 0x08);
            assert_eq!(legacy.sub, 0x0D);
            assert_eq!(legacy.payload, hex("3f0101"));
            assert_eq!(legacy.seq, 1);
            assert_eq!(legacy.flags, 0);
            assert_eq!(legacy.seq_group, 1);
            assert_eq!(legacy.hash, hex("971953f9"));
            let d = legacy.to_dict();
            assert_eq!(d["v2"], false);
            assert_eq!(d["hash"], "971953f9");
            assert_eq!(d["payload"], "3f0101");
        }
        _ => panic!("expected legacy frame"),
    }
    let v2 = f::encode_command(0, 0, 0, &[], 1, 0, "firmware").unwrap();
    assert!(matches!(
        f::decode(&v2, None, true).unwrap(),
        f::DecodedFrame::V2(_)
    ));
}

#[test]
fn validation_and_lenient_firmware_parser() {
    let raw = f::encode_v2(1, 0, 1, &[], 0x1234, 0, "firmware").unwrap();
    let mut tampered = raw.clone();
    tampered[0] = 0x01;
    assert!(f::decode_frame_struct(&tampered, None, true, true).is_err());

    let mut model = raw[5..].to_vec();
    model[10] ^= 0xFF;
    let mut bad_crc16 = raw[..1].to_vec();
    bad_crc16.extend_from_slice(&crc32c_default(&model).to_le_bytes());
    bad_crc16.extend_from_slice(&model);
    assert!(f::decode_frame_struct(&bad_crc16, None, true, true).is_err());
    assert_eq!(f::decode_lenient(&bad_crc16, None).unwrap().module, 1);

    let mut model2 = raw[5..].to_vec();
    model2[8] = 20;
    let mut bad_len = raw[..1].to_vec();
    bad_len.extend_from_slice(&crc32c_default(&model2).to_le_bytes());
    bad_len.extend_from_slice(&model2);
    assert!(f::decode_frame_struct(&bad_len, None, true, true).is_err());
    let lenient = f::decode_lenient(&bad_len, None).unwrap();
    assert_eq!(lenient.declared_length, 20);
    assert_eq!(lenient.payload_len(), 8);
}

#[test]
fn status_helpers_and_serial_counter() {
    assert_eq!(f::make_status(false, false, 0), 0x00);
    assert_eq!(f::make_status(false, true, 0), 0x02);
    assert_eq!(f::make_status(true, true, 0), 0x03);
    assert_eq!(f::make_status(true, true, 1), 0x07);
    assert!(f::is_ack(0x03));
    assert!(!f::is_ack(0x02));
    assert!(f::is_set(0x02));
    assert!(!f::is_get(0x02));
    assert!(f::is_ok(0x03));
    assert_eq!(f::error_code(0x0F), 3);
    let mut c = f::SerialCounter::new(1);
    assert_eq!(c.next(), 1);
    assert_eq!(c.next(), 2);
    assert_eq!(c.peek(), 3);
    c.reset(1);
    assert_eq!(c.next(), 1);
    // wraps at u16
    let mut w = f::SerialCounter::new(0xFFFF);
    assert_eq!(w.next(), 0xFFFF);
    assert_eq!(w.next(), 0);
}
