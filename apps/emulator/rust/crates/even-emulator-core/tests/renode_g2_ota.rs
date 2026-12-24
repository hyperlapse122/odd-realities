use even_emulator_core::backend::renode::{assets_root, process::RenodeProcess};
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::g2::ota::{self, OtaAck};
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::hex_to_bytes;
use serde_json::Value;
use std::{fs, path::Path, time::Duration};

mod common;

#[test]
fn original_g2_firmware_receives_ota_data_and_rejects_incomplete_image() {
    let Some((session, image)) = start_ota_session() else {
        return;
    };
    let main = image
        .components
        .iter()
        .find(|part| part.type_id == 0)
        .unwrap();
    assert!(exchange(&session, "g2_r_ota", ota::ota_begin(1), ota::OP_BEGIN).ok());
    assert!(
        exchange(
            &session,
            "g2_r_ota",
            ota::ota_file_check(&main.header, 2).unwrap(),
            ota::OP_FILE_CHECK,
        )
        .ok()
    );
    assert!(
        exchange(
            &session,
            "g2_r_ota",
            ota::ota_block(&main.payload[..ota::OTA_BLOCK_BYTES], 3),
            ota::OP_BLOCK,
        )
        .ok()
    );
    let end = exchange(&session, "g2_r_ota", ota::ota_end(4), ota::OP_END);
    assert!(!ota::OTA_END_OK.contains(&end.status), "{end:?}");
}

#[test]
#[ignore = "transfers the complete 3.8 MB main image through Renode"]
fn original_g2_firmware_accepts_complete_main_image() {
    let Some((session, image)) = start_ota_session() else {
        return;
    };
    transfer(
        &session,
        std::slice::from_ref(image.main_component().unwrap()),
        "g2_r_ota",
    );
}

fn transfer(session: &EmulatorSession, components: &[ota::Component], channel: &str) -> OtaAck {
    assert!(exchange(session, channel, ota::ota_begin(1), ota::OP_BEGIN).ok());
    let mut sequence = 1u8;
    let mut last = None;
    for component in components {
        eprintln!("{} {}", channel, component.name);
        sequence = sequence.wrapping_add(1);
        assert!(
            exchange(
                session,
                channel,
                ota::ota_file_check(&component.header, sequence).unwrap(),
                ota::OP_FILE_CHECK,
            )
            .ok()
        );
        let mut transmitted = Vec::new();
        for (index, block) in component.payload.chunks(ota::OTA_BLOCK_BYTES).enumerate() {
            if index % 100 == 0 {
                eprintln!("Sending component at byte {}", index * ota::OTA_BLOCK_BYTES);
                sequence = sequence.wrapping_add(1);
                session
                    .send_wire("g2", "g2_r", &ota::ota_heartbeat(sequence).concat())
                    .unwrap();
            }
            sequence = sequence.wrapping_add(1);
            let frames = ota::ota_block(block, sequence);
            let mut assembled = Vec::new();
            for frame in frames.iter().filter(|frame| frame[6] == ota::OTA_SID_BLOCK) {
                assert_eq!(frame.len(), 8 + frame[3] as usize);
                assembled.extend_from_slice(&frame[8..]);
            }
            assert!(assembled.len() >= 2);
            assembled.truncate(assembled.len() - 2);
            transmitted.extend_from_slice(&assembled);
            let ack = exchange(session, channel, frames, ota::OP_BLOCK);
            assert!(ack.ok(), "component block {index}: {ack:?}");
        }
        assert!(
            transmitted == component.payload,
            "transmitted component {}",
            component.name
        );
        sequence = sequence.wrapping_add(1);

        let mut cursor = session.last_event_seq();
        session
            .send_wire("g2", channel, &ota::ota_end(sequence).concat())
            .unwrap();
        const EVENT_PAGE_SIZE: usize = 200;
        let deadline = session.time_ms() + 300_000;
        let end = loop {
            let events = session.events_since(cursor, Some("g2"), EVENT_PAGE_SIZE);
            if let Some(ack) = events
                .iter()
                .filter(|event| event["kind"] == "wire_out")
                .filter_map(|event| parse_ack(&event["data"], channel))
                .find(|ack| ack.sequence == sequence && ack.opcode == ota::OP_END)
            {
                break ack;
            }
            if let Some(last) = events.last() {
                cursor = last["seq"].as_u64().unwrap();
            }
            if events.len() == EVENT_PAGE_SIZE {
                continue;
            }
            assert!(
                session.time_ms() < deadline,
                "timed out waiting for OTA END ACK"
            );
            session.advance(50).unwrap();
        };
        assert!(ota::OTA_END_OK.contains(&end.status), "{end:?}");
        eprintln!("Component END: {end:?}");
        last = Some(end.clone());
        if channel == "g2_r_ota" && component.type_id == 0 && matches!(end.status, 8 | 9) {
            session.advance(10_000).unwrap();
        }
        if component.type_id == 0 {
            return end;
        }
    }
    last.expect("at least one component")
}

fn start_ota_session() -> Option<(EmulatorSession, ota::Bundle)> {
    let bundle = common::g2_bundle_fixture("G2 OTA data service")?;
    let image = ota::parse_bundle_typed(&std::fs::read(&bundle).unwrap()).unwrap();
    let config = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_start_ui: false,
        ..Default::default()
    };
    if config.find_renode().is_none() {
        common::skip_or_fail("G2 OTA data service: Renode executable not found");
        return None;
    }
    let session = EmulatorSession::new(config).unwrap();
    session.start().unwrap();
    authenticate(&session);
    Some((session, image))
}

fn authenticate(session: &EmulatorSession) {
    session
        .g2_send(
            &serde_json::json!("0x80"),
            Some("080410651a0408011004"),
            0,
            None,
            247,
            "g2_r",
        )
        .unwrap();
}

fn exchange(session: &EmulatorSession, channel: &str, frames: Vec<Vec<u8>>, opcode: u8) -> OtaAck {
    let sequence = frames[0][2];
    let reply = session.send_wire("g2", channel, &frames.concat()).unwrap();
    reply["outgoing"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|n| parse_ack(n, channel))
        .find(|ack| ack.sequence == sequence && ack.opcode == opcode)
        .unwrap_or_else(|| panic!("missing OTA ACK for opcode {opcode}: {reply}"))
}

fn parse_ack(notification: &Value, channel: &str) -> Option<OtaAck> {
    if notification["channel"] != channel {
        return None;
    }
    ota::parse_ota_ack(&hex_to_bytes(notification["hex"].as_str()?).ok()?)
}

fn previous_bundle() -> std::path::PathBuf {
    let path = common::cache_root().join("g2/2.4.1.4/bundle.bin");
    let data = std::fs::read(&path).expect("fetch G2 2.4.1.4 as described in docs/renode-g2.md");
    assert_eq!(
        ota::sha256_hex(&data),
        "1706cf2fecf787a101a97e0abeb7646b55a5964cbcf1cb1c2015564d48bbe306"
    );
    path
}

#[test]
#[ignore = "requires the previous official G2 release"]
fn previous_release_boots_without_version_specific_patches() {
    let session = EmulatorSession::new(EmulatorConfig {
        g2_bundle: Some(previous_bundle()),
        g2_start_ui: false,
        g2_delay_patch: true,
        ..Default::default()
    })
    .unwrap();
    session.start().unwrap();
    let log = session.get_file("g2/uart1.txt").unwrap();
    assert!(String::from_utf8_lossy(&log).contains("software version: V2.4.1.4"));
}

#[test]
#[ignore = "requires both official G2 releases and full transfer"]
fn g2_upgrade_installs_then_cold_boots_new_version() {
    upgrade(false);
}

#[test]
#[ignore = "requires both official releases and dual Renode firmware"]
fn left_g2_upgrade_installs_then_cold_boots_new_version() {
    upgrade(true);
}

fn upgrade(left: bool) {
    let version = std::env::var("EVEN_TEST_G2_TARGET").unwrap_or_else(|_| ota::PREVIOUS_VERSION.into());
    let baseline = common::g2_bundle_fixture("G2 upgrade").expect("missing baseline bundle");
    let (source, source_version, target) = match version.as_str() {
        ota::PREVIOUS_VERSION => (previous_bundle(), "2.4.1.4", baseline),
        ota::VERSION => {
            let previous = ota::parse_bundle_typed(&fs::read(&baseline).unwrap()).unwrap();
            ota::assert_pinned(&previous, ota::PREVIOUS_VERSION).unwrap();
            (baseline, ota::PREVIOUS_VERSION, common::cache_root().join("g2").join(ota::VERSION).join("bundle.bin"))
        }
        _ => panic!("unsupported G2 upgrade target"),
    };
    let image = ota::parse_bundle_typed(&fs::read(target).unwrap()).unwrap();
    ota::assert_pinned(&image, &version).unwrap();
    let dir = even_emulator_core::util::create_private_temp_dir("g2-install").unwrap();
    eprintln!("Storage: {}", dir.display());
    let session = EmulatorSession::new(EmulatorConfig {
        g2_bundle: Some(source.clone()),
        g2_start_ui: false,
        storage_dir: Some(dir.clone()),
        g2_dual_firmware: left,
        g2_ota_reboot: left,
        ..Default::default()
    })
    .unwrap();
    session.start().unwrap();
    if left {
        session.advance(1500).unwrap();
    }
    let log = fs::read(dir.join(if left {
        "g2/left/uart1.txt"
    } else {
        "g2/uart1.txt"
    }))
    .unwrap();
    assert!(String::from_utf8_lossy(&log).contains(&format!("software version: V{source_version}")));
    authenticate(&session);
    let channel = if left { "g2_l_ota" } else { "g2_r_ota" };
    let end = transfer(&session, &image.components, channel);
    assert!(matches!(end.status, 8 | 9));
    session
        .inject(
            "g2",
            "ota_storage_capture",
            serde_json::json!({"lens": if left {"left"} else {"right"}}),
        )
        .unwrap();
    let capture = dir.join(if left { "g2/left" } else { "g2" });
    let staged = fs::read(capture.join("ota-mram.bin")).unwrap();
    let side = serde_json::json!({"lens": if left {"left"} else {"right"}});
    let offset = fs::metadata(capture.join("uart1.txt")).unwrap().len() as usize;
    if left {
        session.advance(1000).unwrap();
    } else {
        session.inject("g2", "ota_reboot", side.clone()).unwrap();
    }
    let fresh = fs::read(capture.join("uart1.txt")).unwrap();
    assert!(
        String::from_utf8_lossy(&fresh[offset..])
            .contains(&format!("software version: V{}", image.version))
    );
    session
        .inject("g2", "ota_storage_capture", side.clone())
        .unwrap();
    assert!(session.inject("g2", "ota_reboot", side).is_err());
    session.stop();
    verify_install(&source, &capture, &image, &dir, left, &staged);
    std::fs::remove_dir_all(dir).unwrap();
}

fn verify_install(source_path: &Path, capture: &Path, image: &ota::Bundle, dir: &Path, left: bool, staged: &[u8]) {
    let previous = fs::read(source_path).unwrap();
    let old = ota::extract_main_from_bundle(&previous).unwrap();
    let boot = image.component_by_name("bootloader").unwrap();
    let installed = fs::read(capture.join("ota-mram.bin")).unwrap();
    let loader = &installed[0x10000..0x10000 + boot.payload.len()];
    assert_eq!(ota::sha256_hex(loader), ota::sha256_hex(&boot.payload));
    let start = (ota::APOLLO_APPLICATION_BASE - 0x400000) as usize;
    assert_eq!(&staged[0x3fe000..0x3fe004], &[0x55; 4]);
    assert!(&staged[start..start + old.len()] == old);

    let target = ota::extract_main_from_bundle(&image.bytes).unwrap();
    let cold = dir.join("cold");
    run_bootloader(capture, loader, &image.version, &cold, left);
    for output in [capture, cold.as_path()] {
        let mram = fs::read(output.join("ota-mram.bin")).unwrap();
        assert_eq!(&mram[0x3fe000..0x3fe004], &[0xff; 4]);
        assert_eq!(
            ota::sha256_hex(&mram[start..start + target.len()]),
            ota::sha256_hex(&target)
        );
    }
}

fn run_bootloader(capture: &Path, boot: &[u8], version: &str, out: &Path, left: bool) {
    let renode = EmulatorConfig::default().find_renode().unwrap();
    fs::create_dir(out).unwrap();
    fs::write(out.join("boot.bin"), boot).unwrap();
    // Restore the captured MRAM over the recipe's initial application, then load
    // only the captured installed bootloader. No target application bytes enter this script.
    let script = format!(
        r#"$fw_boot = "{out}/boot.bin"
$fw_main = "{main}"
$nor_image = "{input}/ota-nor.bin"
include @{assets}/g2/boot-bootloader.resc
sysbus LoadBinary @{capture}/rom.bin 0x02000000
sysbus LoadBinary @{input}/ota-mram.bin 0x400000
sysbus LoadBinary $fw_boot 0x410000
emulation SetAdvanceImmediately true"#,
        out = out.display(),
        main = if left {
            capture.parent().unwrap()
        } else {
            capture
        }
        .join("g2_main.bin")
        .display(),
        capture = capture.display(),
        input = capture.display(),
        assets = assets_root().display()
    );
    let env = [("G2_CAPTURE_OUT".to_string(), out.display().to_string())];
    let mut proc = RenodeProcess::new(&renode, &script, out, &env, "g2").unwrap();
    proc.start(&env, Duration::from_secs(45)).unwrap();
    if left {
        proc.write_u32(0x40010810, 1 << 28).unwrap();
        proc.write_u32(0x40039F14, 1).unwrap();
    }
    check_boot(&mut proc, version, out, 0);
    {
        let offset = fs::metadata(out.join("uart1.txt")).unwrap().len() as usize;
        for command in [
            "machine Reset",
            "cpu VectorTableOffset 0x410000",
            "cpu SP 0x2007fb00",
            "cpu PC 0x432cb2",
        ] {
            let r = proc.cmd(command, None).unwrap();
            assert!(r.trim().is_empty(), "{command}: {r}");
        }
        if left {
            proc.write_u32(0x40010810, 1 << 28).unwrap();
            proc.write_u32(0x40039F14, 1).unwrap();
        }
        check_boot(&mut proc, version, out, offset);
    }
    proc.cmd("sysbus.mspi SaveOtaStorage", Some(Duration::from_secs(60)))
        .unwrap();
    proc.stop();
}

fn check_boot(proc: &mut RenodeProcess, version: &str, out: &Path, offset: usize) {
    let expected = format!("software version: V{version}");
    let mut log = String::new();
    let mut enabled = false;
    for _ in 0..1000 {
        proc.run_for(0.01).unwrap();
        log =
            String::from_utf8_lossy(&fs::read(out.join("uart1.txt")).unwrap_or_default()[offset..])
                .into_owned();
        if !enabled && log.contains("BLE FW Ver:") {
            for byte in b"AT^LOGTYPE UART -d/STORE_UART\r" {
                proc.write_u32(0x4003_aff0, u32::from(*byte)).unwrap();
            }
            enabled = true;
        }
        if log.contains(&expected) || log.contains("fault is caused") || log.contains("ota fail") {
            break;
        }
    }
    assert!(
        log.lines()
            .any(|line| line.trim_end_matches("\x1b[0m").ends_with(&expected)),
        "Missing {expected} in {}",
        out.display()
    );
    assert!(!log.contains("updata firmware success"));
    assert!(log.contains("DO NOT need updata firmware"));
    eprintln!("{} (UART offset {offset}): {expected}", out.display());
}

#[test]
fn ota_service_uses_bundle_even_when_the_directory_contains_a_main_image() {
    let dir = even_emulator_core::util::create_private_temp_dir("g2-ota-config").unwrap();
    fs::write(dir.join("main.bin"), []).unwrap();
    fs::write(dir.join("bundle.bin"), []).unwrap();
    let mut cfg = EmulatorConfig {
        firmware_dir: Some(dir.clone()),
        g2_ota_reboot: true,
        ..Default::default()
    };
    let resolved = cfg.resolve_firmware();
    assert_eq!(resolved.g2_bundle, Some(dir.join("bundle.bin")));
    assert_eq!(resolved.g2_main, None);
    cfg.g2_ota_reboot = false;
    assert_eq!(cfg.resolve_firmware().g2_main, Some(dir.join("main.bin")));
    fs::remove_dir_all(dir).unwrap();
}

#[test]
#[ignore = "requires the official G2 bundle and Renode"]
fn original_g2_firmware_accepts_complete_auxiliary_components() {
    let Some((session, image)) = start_ota_session() else {
        return;
    };
    let parts: Vec<_> = image
        .components
        .into_iter()
        .filter(|part| part.type_id != 0)
        .collect();
    assert_eq!(parts.len(), 5);
    assert!(ota::OTA_END_OK.contains(&transfer(&session, &parts, "g2_r_ota").status));
}
