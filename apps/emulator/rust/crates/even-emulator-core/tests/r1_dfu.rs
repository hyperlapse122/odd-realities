use even_emulator_core::crc::crc32_ieee_default;
use even_emulator_core::r1::dfu;
use serde_json::Value;

mod common;

fn init_cfg() -> dfu::InitPacketConfig {
    dfu::InitPacketConfig {
        application_version: 3,
        hardware_version: 52,
        softdevice_firmware_ids: vec![256],
        firmware_size: 619252,
        fw_hash: Some(vec![0xaa; 32]),
        signature: Some(vec![0xbb; 64]),
        ..Default::default()
    }
}

#[test]
fn build_and_parse_signed() {
    use sha2::{Digest, Sha256};
    let mut firmware = vec![0u8; 619252];
    let hash: Vec<_> = Sha256::digest(&firmware).iter().rev().copied().collect();
    let raw = dfu::build_init_packet(&dfu::InitPacketConfig {
        fw_hash: Some(hash.clone()),
        ..init_cfg()
    });
    let parsed = dfu::parse_init_packet(&raw).unwrap();
    assert_eq!(parsed.application_version, 3);
    assert_eq!(parsed.hardware_version, 52);
    assert_eq!(parsed.softdevice_firmware_ids, vec![256]);
    assert_eq!(parsed.firmware_size, 619252);
    assert_eq!(parsed.fw_hash, hash);
    assert_eq!(parsed.signature, vec![0xbb; 64]);
    assert!(parsed.signed);
    assert_eq!(parsed.packet_type, Some(1));
    assert_eq!(parsed.signature_type, Some(0));
    assert_eq!(
        dfu::validate_init_packet(&parsed, Some(&firmware), true, Some(3), Some(52)),
        Vec::<String>::new()
    );
    firmware[0] ^= 1;
    assert!(!dfu::is_valid_init_packet(
        &parsed,
        Some(&firmware),
        true,
        None,
        None
    ));
    assert!(dfu::is_valid_init_packet(&parsed, None, false, None, None));
    let dict = parsed.to_dict();
    assert_eq!(dict["signed"].as_bool(), Some(true));
    assert_eq!(
        dict["fw_hash"].as_str().unwrap(),
        even_emulator_core::util::bytes_to_hex(&hash)
    );
    assert_eq!(dict["softdevice_firmware_ids"], serde_json::json!([256]));
    assert_eq!(dfu::inspect_init_packet(&raw).unwrap(), dict);
}

#[test]
fn unsigned_and_validation_errors() {
    let cfg = dfu::InitPacketConfig {
        application_version: 4,
        hardware_version: 52,
        softdevice_firmware_ids: vec![256, 512],
        firmware_size: 10,
        signature: None,
        signed: Some(false),
        ..Default::default()
    };
    let raw = dfu::build_init_packet(&cfg);
    let parsed = dfu::parse_init_packet(&raw).unwrap();
    assert!(!parsed.signed);
    assert_eq!(parsed.softdevice_firmware_ids, vec![256, 512]);
    let errors = dfu::validate_init_packet(&parsed, Some(b"short"), true, None, None);
    assert!(errors.iter().any(|e| e.contains("not signed")));
    assert!(errors.iter().any(|e| e.contains("firmware size mismatch")));
    let errors2 = dfu::validate_init_packet(&parsed, None, false, Some(3), Some(51));
    assert!(errors2.iter().any(|e| e.contains("applicationVersion")));
    assert!(errors2.iter().any(|e| e.contains("hardwareVersion")));
    let byte_errors = dfu::validate_init_packet_bytes(&[0, 1], None, false, None, None);
    assert!(!byte_errors.is_empty());
    assert!(dfu::parse_init_packet(&[]).is_err());
}

#[test]
fn bad_signature_length() {
    let cfg = dfu::InitPacketConfig {
        firmware_size: 10,
        signature: Some(vec![0x01; 8]),
        ..Default::default()
    };
    let raw = dfu::build_init_packet(&cfg);
    let parsed = dfu::parse_init_packet(&raw).unwrap();
    let errors = dfu::validate_init_packet(&parsed, None, false, None, None);
    assert!(errors.iter().any(|e| e.contains("signature length")));
}

#[test]
fn constants_and_helpers() {
    assert_eq!(
        dfu::DFU_SERVICE_UUID,
        "0000fe59-0000-1000-8000-00805f9b34fb"
    );
    assert!(dfu::DFU_CONTROL_UUID.contains("8ec90001"));
    assert!(dfu::DFU_PACKET_UUID.contains("8ec90002"));
    assert!(dfu::DFU_BUTTONLESS_UUID.contains("8ec90003"));
    assert_eq!(dfu::OBJECT_TYPE_INIT, 1);
    assert_eq!(dfu::OBJECT_TYPE_COMMAND, 1);
    assert_eq!(dfu::OBJECT_TYPE_DATA, 2);
    assert_eq!(dfu::dfu_crc32(b"123456789", None), 0xCBF43926);
    assert_eq!(dfu::enter_bootloader_payload(), vec![1]);
}

#[test]
fn request_and_response_codec() {
    assert_eq!(
        dfu::encode_create(2, 300),
        vec![0x01, 0x02, 0x2c, 0x01, 0x00, 0x00]
    );
    assert_eq!(dfu::encode_select(1), vec![0x06, 0x01]);
    assert_eq!(dfu::encode_set_prn(12), vec![0x02, 0x0c, 0x00]);
    assert_eq!(dfu::encode_calc_crc(), vec![0x03]);
    assert_eq!(dfu::encode_execute(), vec![0x04]);
    assert_eq!(dfu::encode_request_receipt(), vec![0x05]);
    let mut payload = Vec::new();
    payload.extend_from_slice(&4096u32.to_le_bytes());
    payload.extend_from_slice(&0u32.to_le_bytes());
    payload.extend_from_slice(&0u32.to_le_bytes());
    let resp = dfu::encode_response(dfu::OP_SELECT, dfu::STATUS_SUCCESS, &payload);
    let parsed = dfu::parse_response(&resp).unwrap();
    assert!(parsed.ok());
    assert_eq!(parsed.op, dfu::OP_SELECT);
    let sel = dfu::parse_select_response(&parsed).unwrap();
    assert_eq!(sel.max_size, 4096);
    assert_eq!(sel.offset, 0);
    assert_eq!(sel.crc, 0);
    // accept raw bytes too
    assert_eq!(dfu::parse_select_response(&resp).unwrap().max_size, 4096);
    let mut crc_payload = Vec::new();
    crc_payload.extend_from_slice(&10u32.to_le_bytes());
    crc_payload.extend_from_slice(&0x12345678u32.to_le_bytes());
    let crc_resp =
        dfu::parse_response(&dfu::encode_response(dfu::OP_CALC_CRC, 1, &crc_payload)).unwrap();
    assert_eq!(
        dfu::parse_calc_crc_response(&crc_resp),
        Some((10, 0x12345678))
    );
    assert!(dfu::parse_response(&[0x00, 0x01, 0x02]).is_none());
    let create_resp = dfu::parse_response(&dfu::encode_response(dfu::OP_CREATE, 1, &[])).unwrap();
    assert!(dfu::parse_select_response(&create_resp).is_none());
}

#[test]
fn packets_and_receipt() {
    let data: Vec<u8> = (0..45).collect();
    let pkts = dfu::packets_default(&data);
    let sizes: Vec<usize> = pkts.iter().map(|p| p.len()).collect();
    assert_eq!(sizes, vec![20, 20, 5]);
    let joined: Vec<u8> = pkts.iter().flatten().copied().collect();
    assert_eq!(joined, data);
    assert_eq!(
        dfu::packets(&data, 10, Some(25), 20),
        vec![data[10..25].to_vec()]
    );
    let mut payload = Vec::new();
    payload.extend_from_slice(&240u32.to_le_bytes());
    payload.extend_from_slice(&0xDEADBEEFu32.to_le_bytes());
    let receipt = dfu::encode_response(dfu::OP_CALC_CRC, 1, &payload);
    assert_eq!(dfu::parse_receipt(&receipt), Some((240, 0xDEADBEEF)));
}

fn setup_target(firmware_size: usize) -> (Vec<u8>, Vec<u8>, dfu::DfuTarget) {
    let firmware: Vec<u8> = (0..firmware_size).map(|i| ((i * 7) & 0xFF) as u8).collect();
    let cfg = dfu::InitPacketConfig {
        application_version: 3,
        hardware_version: 52,
        softdevice_firmware_ids: vec![256],
        firmware_size: firmware.len() as i64,
        fw_hash: Some(vec![0x11; 32]),
        signature: Some(vec![0x22; 64]),
        ..Default::default()
    };
    let dat = dfu::build_init_packet(&cfg);
    let target = dfu::DfuTarget::new_with(
        Some(firmware.clone()),
        Some(dat.clone()),
        4096,
        false,
        Some("2.5.0.0005".to_string()),
        0,
    );
    (firmware, dat, target)
}

#[test]
fn full_transfer_success_and_prn() {
    let (firmware, dat, mut target) = setup_target(300);
    let resp = target.handle_control(&dfu::encode_set_prn(0))[0].clone();
    assert!(dfu::parse_response(&resp).unwrap().ok());
    let sel_resp = target.handle_control(&dfu::encode_select(1))[0].clone();
    let sel = dfu::parse_select_response(&sel_resp).unwrap();
    assert!(sel.max_size as usize >= dat.len());
    assert_eq!((sel.offset, sel.crc), (0, 0));
    assert!(
        dfu::parse_response(&target.handle_control(&dfu::encode_create(1, dat.len() as u32))[0])
            .unwrap()
            .ok()
    );
    for pkt in dfu::packets_default(&dat) {
        assert!(target.handle_packet(&pkt).is_empty());
    }
    let crc_resp = target.handle_control(&dfu::encode_calc_crc())[0].clone();
    assert_eq!(
        dfu::parse_calc_crc_response(&crc_resp),
        Some((dat.len() as u32, dfu::dfu_crc32(&dat, None)))
    );
    let exec_resp = target.handle_control(&dfu::encode_execute());
    assert!(dfu::parse_response(&exec_resp[0]).unwrap().ok());
    // data object with PRN 12
    assert!(
        dfu::parse_response(&target.handle_control(&dfu::encode_set_prn(12))[0])
            .unwrap()
            .ok()
    );
    let sel2_resp = target.handle_control(&dfu::encode_select(2))[0].clone();
    let sel2 = dfu::parse_select_response(&sel2_resp).unwrap();
    assert_eq!((sel2.offset, sel2.crc), (0, 0));
    assert!(
        dfu::parse_response(
            &target.handle_control(&dfu::encode_create(2, firmware.len() as u32))[0]
        )
        .unwrap()
        .ok()
    );
    let mut receipts = Vec::new();
    for (idx, pkt) in dfu::packets_default(&firmware).iter().enumerate() {
        let out = target.handle_packet(pkt);
        if idx + 1 == 12 {
            assert_eq!(out.len(), 1);
            receipts.push(dfu::parse_receipt(&out[0]).unwrap());
        } else {
            assert!(out.is_empty());
        }
    }
    assert_eq!(
        receipts,
        vec![(240, dfu::dfu_crc32(&firmware[..240], None))]
    );
    let crc_resp2 = target.handle_control(&dfu::encode_calc_crc())[0].clone();
    assert_eq!(
        dfu::parse_calc_crc_response(&crc_resp2),
        Some((firmware.len() as u32, dfu::dfu_crc32(&firmware, None)))
    );
    let exec_resp = dfu::parse_response(&target.handle_control(&dfu::encode_execute())[0]).unwrap();
    assert!(exec_resp.ok());
    assert!(target.completed);
    assert!(target.reboot_pending);
    assert_eq!(target.version.as_deref(), Some("2.5.0.0005"));
    assert_eq!(target.progress(), 1.0);
    // Idempotent EXECUTE after completion (lost ACK resume path)
    assert!(
        dfu::parse_response(&target.handle_control(&dfu::encode_execute())[0])
            .unwrap()
            .ok()
    );
}

#[test]
fn crc_failure_and_resume_select() {
    let (firmware, dat, mut target) = setup_target(100);
    target.handle_control(&dfu::encode_create(1, dat.len() as u32));
    for pkt in dfu::packets_default(&dat) {
        target.handle_packet(&pkt);
    }
    let crc_resp = target.handle_control(&dfu::encode_calc_crc())[0].clone();
    let (off, crc) = dfu::parse_calc_crc_response(&crc_resp).unwrap();
    assert_eq!(off as usize, dat.len());
    assert_eq!(crc, dfu::dfu_crc32(&dat, None));
    // corrupt a byte by changing the object data and confirm CALC_CRC mismatch
    target.object_data[0] ^= 0xFF;
    let crc_resp2 = target.handle_control(&dfu::encode_calc_crc())[0].clone();
    let (off2, crc2) = dfu::parse_calc_crc_response(&crc_resp2).unwrap();
    assert_eq!(off2 as usize, dat.len());
    assert_ne!(crc2, dfu::dfu_crc32(&dat, None));
    target.object_data[0] ^= 0xFF;
    assert!(
        dfu::parse_response(&target.handle_control(&dfu::encode_execute())[0])
            .unwrap()
            .ok()
    );
    let sel_resp = target.handle_control(&dfu::encode_select(1))[0].clone();
    let sel = dfu::parse_select_response(&sel_resp).unwrap();
    assert_eq!(
        (sel.offset, sel.crc),
        (dat.len() as u32, dfu::dfu_crc32(&dat, None))
    );
    // creating data before init? init already validated. Create > remaining rejected.
    let resp = dfu::parse_response(&target.handle_control(&dfu::encode_create(2, 101))[0]).unwrap();
    assert_eq!(resp.status, dfu::STATUS_INVALID_PARAMETER);
    target.handle_control(&dfu::encode_create(2, 100));
    for pkt in dfu::packets_default(&firmware) {
        target.handle_packet(&pkt);
    }
    target.handle_control(&dfu::encode_execute());
    assert!(target.completed);
    // firmware mismatch against expected runtime bytes causes final EXECUTE error
    let bad_fw: Vec<u8> = firmware.iter().map(|b| b ^ 0xFF).collect();
    let mut target2 =
        dfu::DfuTarget::new_with(Some(bad_fw), Some(dat.clone()), 4096, false, None, 0);
    target2.handle_control(&dfu::encode_create(1, dat.len() as u32));
    for pkt in dfu::packets_default(&dat) {
        target2.handle_packet(&pkt);
    }
    target2.handle_control(&dfu::encode_execute());
    target2.handle_control(&dfu::encode_create(2, firmware.len() as u32));
    for pkt in dfu::packets_default(&firmware) {
        target2.handle_packet(&pkt);
    }
    let resp = dfu::parse_response(&target2.handle_control(&dfu::encode_execute())[0]).unwrap();
    assert_eq!(resp.status, dfu::STATUS_INTERNAL_ERROR);
    assert!(!target2.completed);
}

#[test]
fn gating_and_bad_init() {
    let (_fw, dat, mut target) = setup_target(10);
    // data object before init is rejected
    let resp = dfu::parse_response(&target.handle_control(&dfu::encode_create(2, 10))[0]).unwrap();
    assert_eq!(resp.status, dfu::STATUS_OPERATION_NOT_PERMITTED);
    // bad init packet rejected at EXECUTE
    target.handle_control(&dfu::encode_create(1, 3));
    for pkt in dfu::packets_default(&[1, 2, 3]) {
        target.handle_packet(&pkt);
    }
    let resp = dfu::parse_response(&target.handle_control(&dfu::encode_execute())[0]).unwrap();
    assert_eq!(resp.status, dfu::STATUS_INVALID_OBJECT);
    assert!(!target.init_validated);
    // unsupported object type
    let resp = dfu::parse_response(&target.handle_control(&dfu::encode_select(9))[0]).unwrap();
    assert_eq!(resp.status, dfu::STATUS_UNSUPPORTED_TYPE);
    // operation not permitted when no object selected
    target.reset_with(false);
    let resp = dfu::parse_response(&target.handle_control(&dfu::encode_calc_crc())[0]).unwrap();
    assert_eq!(resp.status, dfu::STATUS_OPERATION_NOT_PERMITTED);
    let _ = dat;
}

#[test]
fn shipped_asset_init_packet_parse_and_validate() {
    let Some(app_path) = common::r1_app_fixture("shipped_asset_init_packet_parse_and_validate")
    else {
        return;
    };
    let Some(dat_path) = common::r1_dat_fixture("shipped_asset_init_packet_parse_and_validate")
    else {
        return;
    };
    let dat = std::fs::read(dat_path).unwrap();
    let bin = std::fs::read(app_path).unwrap();
    assert_eq!(dat.len(), 141);
    assert_eq!(bin.len(), 619252);
    let pkt = dfu::parse_init_packet(&dat).unwrap();
    assert_eq!(pkt.application_version, 3);
    assert_eq!(pkt.hardware_version, 52);
    assert_eq!(pkt.softdevice_firmware_ids, vec![256]);
    assert_eq!(pkt.firmware_size, 619252);
    assert_eq!(
        pkt.fw_hash,
        [
            0x1c, 0xbc, 0xa7, 0x44, 0x13, 0x3b, 0x35, 0xc6, 0x5d, 0x08, 0xba, 0x08, 0xb3, 0xc9,
            0x68, 0x7e, 0x2c, 0x72, 0xaf, 0x90, 0xe4, 0xb6, 0xf1, 0x00, 0xc3, 0xde, 0x13, 0x54,
            0xe0, 0x44, 0xb5, 0x2c,
        ]
    );
    assert_eq!(pkt.hash_type, Some(3));
    assert_eq!(pkt.signed, true);
    assert_eq!(pkt.signature.len(), 64);
    assert_eq!(pkt.packet_type, Some(1));
    assert_eq!(pkt.signature_type, Some(0));
    assert_eq!(pkt.boot_validation_types, vec![1]);
    assert_eq!(pkt.raw_size, 141);
    assert_eq!(
        dfu::validate_init_packet(&pkt, Some(&bin), false, Some(3), Some(52)),
        Vec::<String>::new()
    );
    let inspected = dfu::inspect_init_packet(&dat).unwrap();
    assert_eq!(inspected["application_version"].as_i64(), Some(3));
    assert_eq!(inspected["hardware_version"].as_i64(), Some(52));
    assert_eq!(inspected["firmware_size"].as_i64(), Some(619252));
    assert_eq!(inspected["signed"].as_bool(), Some(true));
    assert_eq!(
        inspected["fw_hash"].as_str().unwrap(),
        "1cbca744133b35c65d08ba08b3c9687e2c72af90e4b6f100c3de1354e044b52c"
    );
    assert_eq!(inspected, pkt.to_dict());
    assert!(inspected.is_object());
}

#[test]
fn target_snapshot_and_progress_intermediate() {
    let (_firmware, dat, mut target) = setup_target(100);
    let snap = target.snapshot();
    assert_eq!(snap["active"].as_bool(), Some(true));
    assert_eq!(snap["init_validated"].as_bool(), Some(false));
    assert_eq!(snap["init_packet"], Value::Null);
    assert_eq!(snap["progress"].as_f64(), Some(0.0));
    target.handle_control(&dfu::encode_create(1, dat.len() as u32));
    for pkt in dfu::packets_default(&dat) {
        target.handle_packet(&pkt);
    }
    let progress_before = target.progress();
    assert_eq!(progress_before, 0.0);
    target.handle_control(&dfu::encode_execute());
    assert!(target.init_validated);
    assert_eq!(target.init_packet.as_ref().unwrap().application_version, 3);
    assert!(target.snapshot()["init_packet"].is_object());
    assert_eq!(target.snapshot()["firmware_crc32"].as_u64(), Some(0));
    let _ = crc32_ieee_default(&dat);
}

#[test]
fn malformed_varint_and_length_do_not_panic() {
    let mut bad_varint = vec![0x08u8];
    bad_varint.extend(std::iter::repeat_n(0x80u8, 24));
    assert!(even_emulator_core::r1::dfu::inspect_init_packet(&bad_varint).is_err());
    let length_overflow = [0x0au8, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f];
    assert!(even_emulator_core::r1::dfu::inspect_init_packet(&length_overflow).is_err());
    let packed_overflow = [0x22u8, 0x02, 0x80, 0x80];
    let _ = even_emulator_core::r1::dfu::inspect_init_packet(&packed_overflow);
}

#[test]
fn replacing_expected_firmware_clears_a_previous_simulated_version_label() {
    let (firmware, _, mut target) = setup_target(300);
    assert_eq!(target.version.as_deref(), Some("2.5.0.0005"));
    target.set_expected_firmware(Some(firmware), None);
    assert_eq!(target.version, None);
    target.set_expected_firmware(Some(vec![0; 300]), Some("simulated-build"));
    assert_eq!(target.version.as_deref(), Some("simulated-build"));
}

#[test]
fn known_firmware_identity_takes_priority_over_a_simulated_label() {
    let root = common::cache_root().join("r1/2.5.1.0007");
    let (app, init) = match (
        std::fs::read(root.join("application.bin")),
        std::fs::read(root.join("application.dat")),
    ) {
        (Ok(app), Ok(init)) => (app, init),
        _ => {
            common::skip_or_fail("R1 2.5.1.0007 fixtures unavailable");
            return;
        }
    };
    let mut target = dfu::DfuTarget::new_with(
        Some(app.clone()),
        Some(init.clone()),
        4096,
        false,
        Some("simulated-label".into()),
        0,
    );
    for (object_type, data) in [(1, init.as_slice()), (2, app.as_slice())] {
        for object in data.chunks(4096) {
            assert!(
                dfu::parse_response(
                    &target.handle_control(&dfu::encode_create(object_type, object.len() as u32))
                        [0]
                )
                .unwrap()
                .ok()
            );
            for packet in dfu::packets(object, 0, None, 244) {
                target.handle_packet(&packet);
            }
            assert!(
                dfu::parse_response(&target.handle_control(&dfu::encode_execute())[0])
                    .unwrap()
                    .ok()
            );
        }
    }
    assert_eq!(target.version.as_deref(), Some("2.5.1.0007"));
}
