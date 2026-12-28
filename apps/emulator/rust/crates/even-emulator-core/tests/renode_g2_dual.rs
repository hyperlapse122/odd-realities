use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::g2::frame;
use even_emulator_core::util::{create_private_temp_dir, hex_to_bytes};

mod common;

/// ID of the first TinyFrame that is not an acknowledgement (type 0), which repeats its request's
/// ID: start, ID, length, type, header checksum, data, data checksum.
fn first_request(mut wire: &[u8]) -> Option<[u8; 2]> {
    while wire.len() > 9 && wire[0] == 0x01 {
        if wire[5..7] != [0, 0] {
            return Some([wire[1], wire[2]]);
        }
        let length = usize::from(u16::from_be_bytes([wire[3], wire[4]]));
        wire = wire.get(9 + length + 2..)?;
    }
    None
}

fn authorize_phone(adapter: &mut G2ExecutorAdapter) {
    let auth = hex_to_bytes("080410651a0408011004").unwrap();
    let auth = frame::encode_single(&auth, 0x80, 0, 247, 1, 1, 2).unwrap();
    let replies = adapter.send_wire("g2_r", &auth).unwrap();
    assert!(replies.iter().any(|(peer, value)| {
        peer == "g2_r"
            && frame::parse_frame(value)
                .is_ok_and(|f| f.payload.starts_with(&[0x08, 0x04, 0x10, 0x65]))
    }));
}

fn open_left_mic(adapter: &mut G2ExecutorAdapter) {
    let page = serde_json::json!({
        "Cmd": 0, "MagicRandom": 7,
        "CreateMessage": {"ContainerTotalNum": 1, "TextObject": [{
            "ContainerID": 1, "ContainerName": "text1", "IsEventCapture": 1, "Content": "Audio",
            "XPosition": 0, "YPosition": 0, "Width": 300, "Height": 100
        }], "widgetId": 10000}
    });
    let page = even_emulator_core::proto::encode_message(
        &page,
        Some("evenhub_main_msg_ctx"),
        even_emulator_core::proto::schema(),
    )
    .unwrap();
    let page = frame::encode_single(&page, 0xe0, 0x20, 247, 2, 1, 2).unwrap();
    adapter.send_wire("g2_r", &page).unwrap();

    let audio = hex_to_bytes("080f10669201020801").unwrap();
    let audio = frame::encode_single(&audio, 0xe0, 0x20, 247, 3, 1, 2).unwrap();
    let replies = adapter.send_wire("g2_r", &audio).unwrap();
    assert!(
        replies.iter().any(|(peer, value)| {
            peer == "g2_r"
                && frame::parse_frame(value).is_ok_and(|f| {
                    f.sid == 0xe0 && f.payload == [0x08, 0x10, 0x10, 0x66, 0x9a, 1, 2, 8, 1]
                })
        }),
        "{replies:?}"
    );
}

#[test]
fn paired_firmware_exchanges_uart_and_delivers_left_mic_notifications() {
    let label = "G2 dual firmware";
    let Some(bundle) = common::g2_bundle_fixture(label) else {
        return;
    };
    let config = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        g2_dual_firmware: true,
        ..Default::default()
    };
    let Some(renode) = config.find_renode() else {
        common::skip_or_fail(format!("{label}: Renode executable not found"));
        return;
    };
    let dir = create_private_temp_dir("g2-pair").unwrap();
    let mut adapter = G2ExecutorAdapter::new(&config, &renode, &dir).unwrap();
    adapter.start().unwrap();

    authorize_phone(&mut adapter);

    let wear = std::fs::read_to_string(dir.join("uart1.txt")).unwrap();
    assert!(wear.contains("recv sensor data sync, role=1, state=2"));
    assert!(wear.contains("recv sensor data sync, role=2, state=2"));
    assert!(wear.contains("WEAR!!!"), "both sensors must confirm wear");

    let right_uart = std::fs::read(dir.join("uart0.bin")).unwrap();
    let left_uart = std::fs::read(dir.join("left/uart0.bin")).unwrap();
    // TinyFrame assigns opposite high bits to the lens request IDs.
    assert_eq!(first_request(&right_uart), Some([0x80, 0x00]));
    assert_eq!(first_request(&left_uart), Some([0x00, 0x00]));
    assert_eq!(adapter.runner.read_u32(0x40039F10).unwrap(), 0);
    open_left_mic(&mut adapter);
    let audio_start = adapter.events.len();
    let pcm = [0x00, 0x24, 0x00, 0xdc].repeat(24_000);
    adapter
        .inject(
            "mic_pcm",
            &serde_json::json!({
                "lens": "left", "path": "i2s0", "format": "pcm16le", "clear": true, "data": pcm,
            }),
        )
        .unwrap();
    let injection = adapter
        .events
        .iter()
        .rev()
        .find(|event| event.kind == "mic_injected")
        .expect("left mic injection event");
    assert_eq!(injection.data["peer"], "g2_l");
    assert_eq!(injection.data["route"], "i2s0");
    assert_eq!(injection.data["format"], "pcm16le");
    assert_eq!(injection.data["hardware"]["queued_bytes"], 96_000);

    adapter.advance(500).unwrap();
    adapter.pump_wire_out().unwrap();

    let left_hci = std::fs::read_to_string(dir.join("left/em9305_capture.log")).unwrap();
    let mic_cccd = "INJECT 02 40 20 09 00 05 00 04 00 12 65 08 01 00";
    let (_, after_subscribe) = left_hci.split_once(mic_cccd).expect("left mic CCCD write");
    assert!(
        after_subscribe.contains("ACL_TX 02 40 00 05 00 01 00 04 00 13"),
        "{left_hci}"
    );

    let packets: Vec<_> = left_mic_packets(&adapter, audio_start).collect();
    assert!(
        !packets.is_empty(),
        "missing left firmware audio notification"
    );
    assert_firmware_mic_packets(&packets, &left_hci);

    adapter.stop();
    std::fs::remove_dir_all(dir).unwrap();
}

fn left_mic_packets(adapter: &G2ExecutorAdapter, since: usize) -> impl Iterator<Item = &str> {
    adapter.events[since..]
        .iter()
        .filter(|event| {
            event.kind == "wire_out"
                && event.data["peer"] == "g2_l"
                && event.data["service"] == "6450"
                && event.data["characteristic"] == "6402"
        })
        .map(|event| event.data["hex"].as_str().expect("hex in mic wire event"))
}

fn assert_firmware_mic_packets(packets: &[&str], left_hci: &str) {
    let mut acl_payloads = left_hci.lines().filter_map(|line| {
        let packet = hex_to_bytes(line.strip_prefix("ACL_TX ")?).ok()?;
        (packet.get(9..12) == Some(&[0x1b, 0x64, 0x08])).then(|| packet[12..].to_vec())
    });
    for packet in packets {
        let payload = hex_to_bytes(packet).unwrap();
        assert_eq!(payload.len(), 205);
        assert!(
            acl_payloads.any(|captured| captured == payload),
            "wire event must match the complete firmware ACL payload in capture order"
        );
    }
}

#[test]
#[ignore = "requires external synthetic PCM and writes a local packet capture"]
fn capture_left_mic_speech() {
    use std::io::Write;
    use std::path::PathBuf;

    let input = std::env::var_os("EVEN_G2_SPEECH_PCM").expect("set EVEN_G2_SPEECH_PCM");
    let output = std::env::var_os("EVEN_G2_SPEECH_PACKETS").expect("set EVEN_G2_SPEECH_PACKETS");
    let mut pcm = std::fs::read(input).expect("read 16 kHz mono PCM16LE");
    assert!(
        (32_000..=128_000).contains(&pcm.len()) && pcm.len() % 2 == 0,
        "expected one to four seconds of 16 kHz mono PCM16LE"
    );
    const PCM_BYTES_PER_PACKET: usize = 1_600;
    pcm.resize(
        pcm.len().next_multiple_of(PCM_BYTES_PER_PACKET) + 3 * PCM_BYTES_PER_PACKET,
        0,
    );
    let queued_bytes = pcm.len();
    let expected_packets = queued_bytes / PCM_BYTES_PER_PACKET;

    let mut config = common::g2_config("G2 dual speech capture").expect("G2 firmware and Renode");
    config.g2_dual_firmware = true;
    let dir = create_private_temp_dir("g2-speech").unwrap();
    struct Cleanup(PathBuf);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = Cleanup(dir.clone());
    let mut adapter =
        G2ExecutorAdapter::new(&config, &config.find_renode().unwrap(), &dir).unwrap();
    adapter.start().unwrap();
    authorize_phone(&mut adapter);
    open_left_mic(&mut adapter);

    let since = adapter.events.len();
    adapter
        .inject(
            "mic_pcm",
            &serde_json::json!({
                "lens": "left", "path": "i2s0", "format": "pcm16le", "clear": true, "data": pcm,
            }),
        )
        .unwrap();
    let injection = adapter.events[since..]
        .iter()
        .find(|event| event.kind == "mic_injected" && event.data["peer"] == "g2_l")
        .expect("left mic injection event");
    assert_eq!(injection.data["hardware"]["queued_bytes"], queued_bytes);

    let timeout_ms = queued_bytes / 32 + 1_000;
    for _ in 0..timeout_ms.div_ceil(100) {
        adapter.advance(100).unwrap();
        adapter.pump_wire_out().unwrap();
        if left_mic_packets(&adapter, since).count() >= expected_packets {
            break;
        }
    }
    let packets: Vec<_> = left_mic_packets(&adapter, since).collect();
    assert!(
        packets.len() >= expected_packets,
        "received {} of at least {expected_packets} packets",
        packets.len()
    );
    let left_hci = std::fs::read_to_string(dir.join("left/em9305_capture.log")).unwrap();
    assert_firmware_mic_packets(&packets, &left_hci);

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&output)
        .expect("create a new packet output file");
    for packet in &packets {
        file.write_all(&hex_to_bytes(packet).unwrap()).unwrap();
    }
    println!("Captured {} ordered 205-byte notifications", packets.len());
}

#[test]
fn case_power_reaches_each_lens_pmic_and_clears_on_reset() {
    use serde_json::json;

    let label = "G2 dual case power";
    let Some(bundle) = common::g2_bundle_fixture(label) else {
        return;
    };
    let config = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_dual_firmware: true,
        ..Default::default()
    };
    let Some(renode) = config.find_renode() else {
        common::skip_or_fail(format!("{label}: Renode executable not found"));
        return;
    };
    let dir = create_private_temp_dir("g2-case-power").unwrap();
    let mut adapter = G2ExecutorAdapter::new(&config, &renode, &dir).unwrap();
    adapter.start().unwrap();

    let read = |adapter: &mut G2ExecutorAdapter, lens, reg| {
        adapter
            .inject("i2c_reg", &json!({"lens": lens, "addr": 0x6b, "reg": reg}))
            .unwrap();
        adapter.events.last().unwrap().data["readback"]
            .as_u64()
            .unwrap()
    };
    let dock = |adapter: &mut G2ExecutorAdapter, lens, contact| {
        adapter
            .inject(
                "case_insert",
                &json!({
                    "lens": lens, "soc": 1, "charging": false, "lid_status": 0,
                    "return_contact": contact
                }),
            )
            .unwrap();
    };

    let initial_vbat = read(&mut adapter, "left", 0x0511);
    dock(&mut adapter, "left", false);
    assert_eq!(read(&mut adapter, "left", 0x0207), 0);
    assert_eq!(read(&mut adapter, "left", 0x0510), 0x04);
    adapter
        .inject("case_remove", &json!({"lens": "left"}))
        .unwrap();
    dock(&mut adapter, "left", true);
    assert_eq!(read(&mut adapter, "left", 0x0207), 1);
    assert_eq!(read(&mut adapter, "right", 0x0207), 0);
    assert_eq!(read(&mut adapter, "left", 0x0510), 0x0f);

    dock(&mut adapter, "right", false);
    adapter.advance(501).unwrap();
    assert_eq!(read(&mut adapter, "left", 0x0207), 1);
    assert_eq!(read(&mut adapter, "right", 0x0207), 0);
    adapter.inject("case_remove", &json!({})).unwrap();

    dock(&mut adapter, "right", true);
    adapter.advance(249).unwrap();
    assert_eq!(read(&mut adapter, "left", 0x0207), 1);
    assert_eq!(read(&mut adapter, "right", 0x0207), 1);
    adapter.advance(1).unwrap();
    assert_eq!(read(&mut adapter, "left", 0x0207), 0);
    assert_eq!(read(&mut adapter, "right", 0x0207), 0);
    assert_eq!(read(&mut adapter, "left", 0x0510), 0x04);
    assert_eq!(read(&mut adapter, "right", 0x0510), 0x04);
    assert_eq!(read(&mut adapter, "left", 0x0511), initial_vbat);
    adapter.inject("case_remove", &json!({})).unwrap();
    dock(&mut adapter, "right", true);
    assert_eq!(read(&mut adapter, "right", 0x0207), 0);

    adapter.reboot().unwrap();
    assert_eq!(read(&mut adapter, "left", 0x0511), initial_vbat);
    assert_eq!(read(&mut adapter, "left", 0x0207), 0);
    assert_eq!(read(&mut adapter, "right", 0x0207), 0);

    for lens in ["right", "left"] {
        adapter
            .inject(
                "case_insert",
                &json!({"lens": lens, "soc": 34, "charging": false, "lid_status": 0}),
            )
            .unwrap();
    }
    for (ms, voltage, status, current, vbus) in [
        (15_999, 897, 0x0f, 10, 682),
        (1, 899, 0x08, 0, 682),
        (999, 899, 0x08, 0, 682),
        (1, 895, 0x04, 10, 0),
        (1, 893, 0x04, 10, 0),
    ] {
        adapter.advance(ms).unwrap();
        for lens in ["right", "left"] {
            let low = read(&mut adapter, lens, 0x051a);
            for (reg, shift, expected) in [
                (0x0516, 0, voltage),
                (0x0517, 2, voltage),
                (0x0518, 4, current),
                (0x0519, 6, vbus),
            ] {
                let code = (read(&mut adapter, lens, reg) << 2) | ((low >> shift) & 3);
                assert_eq!(code, expected, "{lens} register {reg:#x} after {ms} ms");
            }
            assert_eq!(read(&mut adapter, lens, 0x0510), status, "{lens}");
        }
    }
    adapter.stop();
}

#[test]
#[ignore = "headless dual firmware benchmark"]
fn dual_advance_trace() {
    let config = EmulatorConfig {
        g2_bundle: Some(common::g2_bundle_fixture("dual benchmark").unwrap()),
        g2_delay_patch: true,
        g2_dual_firmware: true,
        ..Default::default()
    };
    let dir = create_private_temp_dir("dual-bench").unwrap();
    let mut adapter =
        G2ExecutorAdapter::new(&config, &config.find_renode().unwrap(), &dir).unwrap();
    adapter.start().unwrap();
    let lengths = || (
        dir.join("uart0.bin").metadata().unwrap().len(),
        dir.join("left/uart0.bin").metadata().unwrap().len(),
    );
    let mut previous = lengths();
    for sample in 0..8 {
        let auth = [8, 4, 16, 101 + sample, 26, 4, 8, 1, 16, 4];
        let wire = frame::encode_single(&auth, 0x80, 0x20, 247, sample, 1, 2).unwrap();
        adapter.write_wire("g2_r", &wire).unwrap();
        let before = adapter.runner.virtual_ms();
        let start = std::time::Instant::now();
        adapter.advance(1000).unwrap();
        let wall_us = start.elapsed().as_micros();
        let elapsed = adapter.runner.virtual_ms() - before;
        assert!((elapsed - 1000.0).abs() < 0.001);
        let (right, left) = lengths();
        assert!(right > previous.0 && left > previous.1);
        previous = (right, left);
        println!(
            "sample={sample} wall_us={wall_us} virtual_ms={elapsed:.0} right={right} left={left}"
        );
    }
    adapter.stop();
}

/// The phone sends a restart to both lenses. They restart a few milliseconds apart.
#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn both_lenses_restart_together_and_answer_the_phone_again() {
    use even_emulator_core::g2::services;

    let label = "G2 dual restart";
    let Some(bundle) = common::g2_bundle_fixture(label) else {
        return;
    };
    let config = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        g2_dual_firmware: true,
        ..Default::default()
    };
    let Some(renode) = config.find_renode() else {
        common::skip_or_fail(format!("{label}: Renode executable not found"));
        return;
    };
    let dir = create_private_temp_dir("g2-restart").unwrap();
    let mut adapter = G2ExecutorAdapter::new(&config, &renode, &dir).unwrap();
    adapter.start().unwrap();

    const BOTH: u8 = 0x20;
    let auth = hex_to_bytes("080410651a0408011004").unwrap();
    let auth = frame::encode_single(&auth, 0x80, BOTH, 247, 1, 1, 2).unwrap();
    let authorized = |adapter: &mut G2ExecutorAdapter| {
        adapter.write_wire("g2_r", &auth).unwrap();
        for _ in 0..50 {
            adapter.advance(100).unwrap();
            adapter.pump_wire_out().unwrap();
            if adapter.snapshot()["auth"] == true {
                return;
            }
        }
        panic!("the glasses never accepted the phone");
    };
    authorized(&mut adapter);
    let restart = services::devcfg_quick_restart(9, 0);
    let restart = frame::encode_single(&restart, 0x80, BOTH, 247, 2, 1, 2).unwrap();
    adapter.write_wire("g2_r", &restart).unwrap();
    for lens in ["left", "right"] {
        common::wait_until(&mut adapter, lens, 10_000, 100, |adapter| {
            adapter
                .events
                .iter()
                .any(|event| event.kind == "reboot" && event.data["lens"] == lens)
        });
    }
    authorized(&mut adapter);
    let uart = std::fs::read_to_string(dir.join("uart1.txt")).unwrap();
    assert!(!uart.contains("Dual-Glasses Communication ERROR"), "{uart}");
    adapter.stop();
    std::fs::remove_dir_all(dir).unwrap();
}
