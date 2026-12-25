use even_emulator_core::g2::{frame as fr, hub, ota, services as svc};
use even_emulator_core::util::bytes_to_hex;
use serde_json::{Value, json};

mod common;

fn hook_bytes() -> Vec<u8> {
    (0..256u32).map(|v| v as u8).collect()
}

fn write_u32le(buf: &mut [u8], offset: usize, value: u32) {
    buf[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

fn write_u32be(buf: &mut [u8], offset: usize, value: u32) {
    buf[offset..offset + 4].copy_from_slice(&value.to_be_bytes());
}

fn make_component_header(name: &str, payload: &[u8], type_id: u32) -> Vec<u8> {
    let mut h = vec![0u8; 128];
    write_u32le(&mut h, 8, payload.len() as u32);
    write_u32le(&mut h, 12, ota::crc32c(payload));
    write_u32le(&mut h, 0x24, type_id);
    h[0x14..0x18].copy_from_slice(b"EVEN");
    let encoded = name.as_bytes();
    h[0x30..0x30 + encoded.len()].copy_from_slice(encoded);
    h
}

fn make_valid_bundle() -> Vec<u8> {
    use even_emulator_core::crc::{crc32_ieee_default, crc32c_default};
    let mut main = vec![0u8; 0x100];
    write_u32le(&mut main, 0, 0x100u32 | (0x04u32 << 24));
    write_u32le(&mut main, 0x10, 0xCB);
    write_u32le(&mut main, 0x14, ota::APOLLO_APPLICATION_BASE);
    write_u32le(&mut main, 0x20, 0x2002_0000);
    write_u32le(&mut main, 0x24, ota::APOLLO_APPLICATION_BASE + 1);
    let crc = crc32_ieee_default(&main[8..]);
    write_u32le(&mut main, 4, crc);

    let mut boot = vec![0u8; 0x100];
    write_u32le(&mut boot, 0, 0x2002_0000);
    write_u32le(&mut boot, 4, ota::APOLLO_BOOTLOADER_BASE + 1);

    let mut raw_case = vec![0u8; 0x40];
    write_u32le(&mut raw_case, 0, 0x2000_0000);
    write_u32le(&mut raw_case, 4, 0x0000_0101);
    raw_case[16..24].copy_from_slice(b"v2.1.0.0");
    let mut case_words: u32 = 0;
    let mut i = 0;
    while i < raw_case.len() {
        let word = u32::from_be_bytes([
            raw_case[i],
            raw_case[i + 1],
            raw_case[i + 2],
            raw_case[i + 3],
        ]);
        case_words = case_words.wrapping_add(word);
        i += 4;
    }
    let mut case = vec![0u8; 0x20 + raw_case.len()];
    case[0..4].copy_from_slice(b"EVEN");
    write_u32be(&mut case, 8, raw_case.len() as u32);
    write_u32be(&mut case, 12, case_words);
    case[0x20..].copy_from_slice(&raw_case);

    let payloads: Vec<(&str, u32, Vec<u8>)> = vec![
        ("firmware/codec.bin", 4, b"codec-payload".to_vec()),
        ("firmware/ble_em9305.bin", 5, b"ble-payload".to_vec()),
        ("firmware/touch.bin", 3, b"touch-payload".to_vec()),
        ("firmware/box.bin", 6, case),
        ("ota/s200_bootloader.bin", 1, boot),
        ("ota/s200_firmware_ota.bin", 0, main),
    ];
    let count = payloads.len();
    let toc_size = 0x40 + count * 16;
    let first_offset = toc_size + 16;
    let mut offsets = Vec::new();
    let mut blobs = Vec::new();
    let mut cursor = first_offset;
    for (idx, (name, type_id, payload)) in payloads.iter().enumerate() {
        let header = make_component_header(name, payload, *type_id);
        let mut blob = header;
        blob.extend_from_slice(payload);
        offsets.push((
            (idx + 1) as u32,
            cursor as u32,
            blob.len() as u32,
            crc32c_default(payload),
        ));
        blobs.push(blob);
        cursor += payloads[idx].2.len() + 128;
    }
    let mut out = vec![0u8; cursor];
    out[0..8].copy_from_slice(ota::EVENOTA_MAGIC);
    write_u32le(&mut out, 8, count as u32);
    out[0x10..0x20].copy_from_slice(b"build-date\0\0\0\0\0\0");
    out[0x20..0x30].copy_from_slice(b"build-time\0\0\0\0\0\0");
    out[0x30..0x40].copy_from_slice(b"s200_v2.2.3.4\0\0\0");
    for (i, (entry_id, off, size, crc)) in offsets.iter().enumerate() {
        write_u32le(&mut out, 0x40 + i * 16, *entry_id);
        write_u32le(&mut out, 0x44 + i * 16, *off);
        write_u32le(&mut out, 0x48 + i * 16, *size);
        write_u32le(&mut out, 0x4C + i * 16, *crc);
    }
    out[toc_size..toc_size + 16].copy_from_slice(ota::EVENOTA_TRAILER);
    let mut pos = first_offset;
    for blob in &blobs {
        out[pos..pos + blob.len()].copy_from_slice(blob);
        pos += blob.len();
    }
    out
}

// ---- Frame -----------------------------------------------------------------

#[test]
fn frame_crc16_vectors() {
    assert_eq!(fr::crc16(b"123456789"), 0x29B1);
    assert_eq!(fr::crc16(b"\x00"), 0xE1F0);
    assert_eq!(fr::crc16(&[0x02, 0x07]), 0x0B8A);
}

#[test]
fn frame_golden_single_frame_vector() {
    let payload = [0x08, 0x0c, 0x10, 0x4f, 0x72, 0x00];
    let frames = fr::encode_frame(&payload, 0xE0, 0x20, 247, 7, 1, 2);
    assert_eq!(frames.len(), 1);
    let raw = &frames[0];
    assert_eq!(&raw[..8], &[0xAA, 0x21, 0x07, 0x08, 0x01, 0x01, 0xE0, 0x20]);
    assert_eq!(&raw[raw.len() - 2..], &[0x79, 0xCC]);
    let parsed = fr::parse_frame(raw).unwrap();
    assert_eq!(parsed.payload, payload);
    assert_eq!(parsed.total, 1);
    assert_eq!(parsed.serial, 1);
    assert_eq!(parsed.crc, Some(0xCC79));
    assert!(parsed.sync_both);
    assert!(!parsed.notify);
    assert_eq!(fr::decode_frame(raw).unwrap(), parsed);
}

#[test]
fn frame_231_byte_mtu247_fragmentation_is_2_229() {
    let payload = vec![0x5A; 231];
    let frames = fr::encode_frame(&payload, 0x80, 0x20, 247, 1, 1, 2);
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0][5], 1);
    assert_eq!(frames[1][5], 2);
    assert_eq!(frames[0][3], 2);
    assert_eq!(frames[1][3], 231);
    assert_eq!(fr::parse_frame(&frames[0]).unwrap().payload, payload[..2]);
    let last = fr::parse_frame(&frames[1]).unwrap();
    assert_eq!(last.payload, payload[2..]);
    assert_eq!(last.crc, Some(fr::crc16(&payload)));
    let mut r = fr::G2Reassembler::default();
    let mut msg = None;
    for f in frames.iter().rev() {
        if let Some(m) = r.feed(f, Some(0)) {
            msg = Some(m);
        }
    }
    let msg = msg.unwrap();
    assert_eq!(msg.payload, payload);
    assert!(msg.crc_ok);
}

#[test]
fn frame_mtu23_fragmentation_and_max_payload() {
    let payload: Vec<u8> = (0..60u8).collect();
    let frames = fr::encode_frame(&payload, 0x09, 0x20, 23, 2, 1, 2);
    assert!(frames.len() > 1);
    for f in &frames[..frames.len() - 1] {
        assert!(f[3] <= 8);
    }
    assert_eq!(
        fr::parse_frame(frames.last().unwrap())
            .unwrap()
            .payload
            .last(),
        payload.last()
    );
    let mut r = fr::G2Reassembler::default();
    let mut msg = None;
    for f in &frames {
        if let Some(m) = r.feed(f, Some(0)) {
            msg = Some(m);
        }
    }
    assert_eq!(msg.unwrap().payload, payload);
    let ten = fr::encode_frame(&vec![0u8; 10], 1, 0x20, 23, 1, 1, 2);
    assert_eq!(ten.iter().map(|f| f[3]).collect::<Vec<_>>(), vec![4, 8]);
}

#[test]
fn frame_flags_helpers() {
    let flags = fr::encode_flags(true, 5, true, 2);
    let d = fr::decode_flags(flags);
    assert!(d.notify);
    assert_eq!(d.result_code, 5);
    assert!(d.sync_both);
    assert_eq!(d.version, 2);
    assert_eq!(
        fr::set_result_code(fr::encode_flags(true, 0, true, 0), 8) & 0x1E,
        8 << 1
    );
    let default_flags = fr::FrameFlags::default();
    assert!(default_flags.sync_both);
    assert_eq!(default_flags.encode(), 0x20);
}

#[test]
fn frame_reassembler_out_of_order_duplicate_expiry_slots_crc() {
    let payload: Vec<u8> = (0..=255u8).collect::<Vec<_>>().repeat(2);
    let frames = fr::encode_frame(&payload, 0xE0, 0x20, 23, 5, 1, 2);
    assert!(frames.len() > 4);
    let mut r = fr::G2Reassembler::default();
    assert!(r.feed(frames.last().unwrap(), Some(0)).is_none());
    assert!(r.feed(frames.last().unwrap(), Some(0)).is_none());
    assert_eq!(r.dropped_duplicate_frames, 1);
    let mut msg = None;
    for f in frames[..frames.len() - 1].iter().rev() {
        if let Some(m) = r.feed(f, Some(0)) {
            msg = Some(m);
        }
    }
    let msg = msg.unwrap();
    assert_eq!(msg.payload, payload);
    assert!(msg.crc_ok);
    assert_eq!(msg.packet_count, frames.len());
    assert_eq!(r.pending_count(), 0);

    let good = fr::encode_frame(b"hello", 0x01, 0x20, 247, 1, 1, 2)[0].clone();
    let mut bad = good.clone();
    let last = bad.len() - 1;
    bad[last] ^= 0xFF;
    let msg = r.feed(&bad, Some(2000)).unwrap();
    assert!(!msg.crc_ok);
    assert!(r.dropped_bad_crc >= 1);

    let mut r2 = fr::G2Reassembler::default();
    let pframes = fr::encode_frame(&vec![0u8; 100], 0xE0, 0x20, 23, 9, 1, 2);
    r2.feed(&pframes[0], Some(0));
    assert_eq!(r2.pending_count(), 1);
    r2.feed(b"not-a-frame", Some(1500));
    assert_eq!(r2.pending_count(), 0);
    assert_eq!(r2.expired_count, 1);

    let mut r3 = fr::G2Reassembler::default();
    for i in 0..4 {
        let ff = fr::encode_frame(&vec![0u8; 30], 0xE0, 0x20, 23, i + 1, 1, 2);
        assert!(r3.feed(&ff[0], Some(0)).is_none());
    }
    assert_eq!(r3.pending_count(), 4);
    let ff = fr::encode_frame(&vec![0u8; 30], 0xE0, 0x20, 23, 99, 1, 2);
    assert!(r3.feed(&ff[0], Some(0)).is_none());
    assert_eq!(r3.pending_count(), 4);
    assert_eq!(r3.dropped_slots, 1);
    r3.expire(1500);
    assert_eq!(r3.pending_count(), 0);
}

#[test]
fn frame_malformed_frames_are_ignored() {
    assert!(fr::parse_frame_opt(b"").is_none());
    assert!(fr::parse_frame_opt(b"\xaa\x21").is_none());
    assert!(fr::parse_frame_opt(&vec![0u8; 20]).is_none());
    assert!(fr::parse_frame(b"").is_err());
    let good = fr::encode_frame(b"abc", 1, 0x20, 247, 1, 1, 2)[0].clone();
    assert!(fr::parse_frame_opt(&good[..good.len() - 1]).is_none());
    assert!(fr::parse_frames(b"junk").unwrap().is_empty());
    let frames = fr::parse_frames(&good).unwrap();
    assert_eq!(frames.len(), 1);
}

// ---- Hub -------------------------------------------------------------------

#[test]
fn hub_build_bmp4_header_palette_and_bottom_up() {
    let mut pixels = vec![0u8; 8];
    pixels[0] = 15;
    let bmp = hub::build_bmp4(4, 2, &pixels);
    assert_eq!(&bmp[..2], b"BM");
    let file_size = u32::from_le_bytes([bmp[2], bmp[3], bmp[4], bmp[5]]) as usize;
    assert_eq!(file_size, bmp.len());
    assert_eq!(
        u32::from_le_bytes([bmp[10], bmp[11], bmp[12], bmp[13]]),
        118
    );
    assert_eq!(bmp.len(), 14 + 40 + 64 + 8);
    assert_eq!(u16::from_le_bytes([bmp[28], bmp[29]]), 4);
    assert_eq!(u32::from_le_bytes([bmp[46], bmp[47], bmp[48], bmp[49]]), 16);
    assert_eq!(&bmp[54..58], &[0, 0, 0, 0]);
    assert_eq!(&bmp[54 + 15 * 4..54 + 16 * 4], &[0xff, 0xff, 0xff, 0]);
    assert_eq!(bmp[118 + 4], 0xF0);
    let (w, h, decoded) = hub::decode_bmp4(&bmp).unwrap();
    assert_eq!((w, h), (4, 2));
    assert_eq!((decoded[0], decoded[1], decoded[4]), (15, 0, 0));
    let hdr = hub::bmp4_header(4, 2);
    assert_eq!(hdr.off_bits, 118);
    assert_eq!(hdr.stride, 4);
    assert_eq!(hdr.palette.len(), 64);
}

#[test]
fn hub_argb_grey_conversion_and_tiles() {
    assert_eq!(hub::luma_index(0xFFFF_FFFF), 15);
    assert_eq!(hub::luma_index(0xFF00_0000), 0);
    let pixels: Vec<u32> = (0..16 * 8)
        .map(|i| if i % 3 == 0 { 0xFFFF_FFFF } else { 0xFF00_0000 })
        .collect();
    let tiles = hub::argb_to_tiles(&pixels, 16, 8).unwrap();
    assert_eq!(tiles.len(), 4);
    assert_eq!(
        tiles.iter().map(|t| t.id.as_str()).collect::<Vec<_>>(),
        vec!["t0-0", "t1-0", "t0-1", "t1-1"]
    );
    assert_eq!(tiles[0].width, 288);
    assert_eq!(tiles[0].height, 144);
    assert_eq!(
        tiles[0].bmp.len(),
        hub::build_bmp4_from_fn(288, 144, |_, _| 15).len()
    );
    let gray = [0u8, 255]
        .iter()
        .copied()
        .cycle()
        .take(288 * 144)
        .collect::<Vec<_>>();
    let gray_tiles = hub::gray_to_tiles(&gray, 288, 144, true).unwrap();
    assert_eq!(gray_tiles.len(), 4);
    let page_tiles = hub::argb_to_page_tiles(&pixels, 16, 8).unwrap();
    assert_eq!(page_tiles.len(), 4);
    assert_eq!(page_tiles[0].bmp.len(), 118 + 128 * 144);
}

#[test]
fn hub_fragments_and_reconstruction() {
    let pixels: Vec<u8> = (0..32 * 20)
        .map(|i| {
            let x = i % 32;
            let y = i / 32;
            if (x + y) % 3 == 0 { 15 } else { 2 }
        })
        .collect();
    let bmp = hub::build_bmp4(32, 20, &pixels);
    assert_eq!(hub::plan_fragments("t", &bmp, 200, None).unwrap().len(), 3);
    let frags = hub::plan_fragments("t0-0", &bmp, 4096, None).unwrap();
    assert_eq!(frags.len(), 1);
    let full_tile = hub::build_bmp4_from_fn(288, 144, |_, _| 1);
    assert_eq!(
        hub::plan_fragments("t", &full_tile, 4096, None)
            .unwrap()
            .len(),
        6
    );
    let big = hook_bytes().repeat(48);
    let frag_iter = hub::iter_fragments(7, &big, 4096, "tile").unwrap();
    assert_eq!(
        frag_iter[..3]
            .iter()
            .map(|f| f.data.len())
            .collect::<Vec<_>>(),
        vec![4096, 4096, 4096]
    );
    assert_eq!(frag_iter[0].session_id, Some(7));
    assert!(frag_iter.last().unwrap().is_last);
    let mut rec = hub::ImageReconstructor::new();
    assert!(
        rec.feed(9, 1, b"world", Some(11), 10, Some("img0"))
            .is_none()
    );
    assert_eq!(
        rec.feed(9, 0, b"hello ", Some(11), 10, Some("img0")),
        Some(b"hello world".to_vec())
    );
    assert_eq!(rec.get(10, 9), Some(b"hello world".to_vec()));
    assert!(rec.feed(9, 0, b"x", Some(99), 10, None).is_none());
    assert!(!rec.errors.is_empty());
}

// ---- OTA -------------------------------------------------------------------

#[test]
fn ota_golden_envelopes_and_ack() {
    assert_eq!(
        bytes_to_hex(&ota::ota_begin(1)[0]),
        "aa2101030101c00000f0e1"
    );
    assert_eq!(
        bytes_to_hex(&ota::ota_heartbeat(2)[0]),
        "aa21020801018000080e10266a00da07"
    );
    assert_eq!(
        bytes_to_hex(&ota::ota_control(ota::OP_BLOCK, &[], 2)[0]),
        "aa2102030101c00002b2c1"
    );
    let payload: Vec<u8> = (0..233u8).collect();
    let frames = ota::ota_envelope(ota::OTA_SID_BLOCK, &payload, 0xFE);
    assert_eq!(frames.len(), 2);
    assert_eq!(frames[0][2], 0xFE);
    assert_eq!(frames[0][3], 232);
    assert_eq!(frames[0][4], 2);
    assert_eq!(frames[0][5], 1);
    assert_eq!(frames[0][6], 0xC1);
    assert_eq!(frames[1][5], 2);
    let block = ota::ota_block(&vec![0u8; 4096], 2);
    assert_eq!(block.len(), 19);
    assert!(block[1..].iter().all(|f| f[2] == 2));
    let ack = ota::parse_ota_ack(&[
        0xaa, 0x12, 0x44, 0x04, 0x01, 0x01, 0xc0, 0x00, 0x02, 0x07, 0x00, 0x00,
    ])
    .unwrap();
    assert_eq!(
        (ack.sequence, ack.sid, ack.opcode, ack.status),
        (0x44, 0xC0, 2, 7)
    );
    assert!(ota::parse_ota_ack(&[1, 2, 3]).is_none());
    let built = ota::ota_ack_frame(0x44, 0xC0, 2, 0, 0);
    let parsed = ota::parse_ota_ack(&built).unwrap();
    assert_eq!(
        (parsed.sequence, parsed.opcode, parsed.status),
        (0x44, 2, 0)
    );
    let blocks = ota::iter_ota_blocks(&vec![0u8; 5000], 4096).unwrap();
    assert_eq!(blocks.len(), 2);
    assert_eq!((blocks[0].0, blocks[0].1, blocks[0].2.len()), (0, 2, 4096));
    assert_eq!(blocks[1].2.len(), 904);
}

#[test]
fn ota_bundle_parse_verify_extract_and_tamper() {
    let data = make_valid_bundle();
    let bundle = ota::parse_bundle_typed(&data).unwrap();
    assert_eq!(bundle.components.len(), 6);
    assert_eq!(
        bundle
            .components
            .iter()
            .map(|c| c.name.as_str())
            .collect::<Vec<_>>(),
        ota::EXPECTED_COMPONENTS.to_vec()
    );
    assert_eq!(
        bundle
            .components
            .iter()
            .map(|c| c.type_id)
            .collect::<Vec<_>>(),
        ota::EXPECTED_TYPES.to_vec()
    );
    assert_eq!(bundle.case_image_size, Some(0x40));
    assert_eq!(bundle.case_version, "2.1.0");
    assert_eq!(bundle.version, "2.2.3.4");
    let main = bundle.main.as_ref().unwrap();
    assert_eq!(main.run_base, ota::APOLLO_APPLICATION_BASE);
    assert_eq!(main.flags, 0x04);
    assert_eq!(main.initial_stack_pointer, 0x2002_0000);
    assert!(main.crc_check_enabled);
    let main_comp = bundle.component("main").unwrap();
    assert_eq!(
        &main_comp.payload[0x20..0x24],
        &0x2002_0000u32.to_le_bytes()
    );
    let boot = ota::extract_component(&data, "bootloader", None).unwrap();
    assert_eq!(
        &boot[4..8],
        &(ota::APOLLO_BOOTLOADER_BASE + 1).to_le_bytes()
    );
    assert!(ota::assert_pinned_latest(&bundle).is_err());

    let mut tampered = data.clone();
    let first_off = u32::from_le_bytes([
        tampered[0x44],
        tampered[0x45],
        tampered[0x46],
        tampered[0x47],
    ]) as usize;
    tampered[first_off + 128] ^= 0x01;
    let err = ota::parse_bundle(&tampered).unwrap_err();
    assert!(err.to_string().contains("CRC-32C"), "{err}");

    let json_bundle = ota::parse_bundle(&data).unwrap();
    assert_eq!(ota::inspect_bundle(&data).unwrap(), json_bundle);
    assert_eq!(json_bundle["version"], "2.2.3.4");
    assert_eq!(json_bundle["image_name"], "s200_v2.2.3.4");
    assert_eq!(json_bundle["build_date"], "build-date");
    assert_eq!(json_bundle["build_time"], "build-time");
    assert_eq!(json_bundle["sha256"], ota::sha256_hex(&data));
    let comps = json_bundle["components"].as_array().unwrap();
    assert_eq!(comps.len(), 6);
    assert_eq!(comps[0]["name"], "firmware/codec.bin");
    assert_eq!(comps[0]["index"], 0);
    assert_eq!(comps[0]["entry_id"], 1);
    assert_eq!(comps[0]["type_id"], 4);
    assert_eq!(comps[0]["main"], Value::Null);
    assert!(comps[0]["crc32c"].as_str().unwrap().starts_with("0x"));
    assert_eq!(comps[4]["bootloader_run_base"], ota::APOLLO_BOOTLOADER_BASE);
    assert_eq!(comps[3]["case_image_size"], 0x40);
    let main_json = &comps[5]["main"];
    assert_eq!(main_json["declared_total_size"], 0x100);
    assert_eq!(main_json["flags"], 4);
    assert_eq!(main_json["run_base"], ota::APOLLO_APPLICATION_BASE);
    assert_eq!(main_json["installed_image_size"], 0x100 - 0x20);
    assert_eq!(main_json["initial_stack_pointer"], 0x2002_0000);
    assert_eq!(main_json["reset_handler"], ota::APOLLO_APPLICATION_BASE + 1);
    assert_eq!(main_json["crc_check_enabled"], true);
}

#[test]
fn ota_efs_start_and_chunks() {
    let data = vec![b'x'; 9000];
    let start = ota::build_efs_start(0, Some(&data), None, None, None);
    assert_eq!(start.len(), 93);
    assert_eq!(start[0], 0);
    assert_eq!(
        u32::from_le_bytes([start[1], start[2], start[3], start[4]]),
        0
    );
    assert_eq!(
        u32::from_le_bytes([start[5], start[6], start[7], start[8]]),
        data.len() as u32
    );
    assert_eq!(
        u32::from_le_bytes([start[9], start[10], start[11], start[12]]),
        ota::crc32c(&data)
    );
    assert_eq!(
        std::str::from_utf8(&start[13..13 + ota::EFS_NOTIFICATION_PATH.len()]).unwrap(),
        ota::EFS_NOTIFICATION_PATH
    );
    let meta = ota::parse_efs_start(&start).unwrap();
    assert_eq!(meta["file_type"], 0);
    assert_eq!(meta["file_size"], data.len());
    assert_eq!(meta["path"], ota::EFS_NOTIFICATION_PATH);
    assert_eq!(meta["crc"], ota::crc32c(&data));
    let chunks = ota::efs_chunks(&data, ota::EFS_CHUNK_SIZE).unwrap();
    assert_eq!(
        chunks.iter().map(|c| c.len()).collect::<Vec<_>>(),
        vec![4096, 4096, 808]
    );
    let rsp = ota::parse_efs_send_response(&[2, 0]).unwrap();
    assert_eq!(rsp, json!({"cid": 2, "rsp": 0, "ok": true, "extra": []}));
    assert!(ota::EFS_RSP.contains(&(2, "DATA_CRC_ERR")));
    assert_eq!(ota::UPDATE_FLAG, 0x5555_5555);
    assert_eq!(ota::build_efs_send_data_header(), vec![1]);
    assert_eq!(ota::build_efs_result_check(), vec![2]);
    assert_eq!(ota::efs_response(2, 0, &[9]), vec![2, 0, 9]);
    assert_eq!(ota::build_efs_export_command(3, &[1, 2]), vec![3, 1, 2]);
}

#[test]
fn ota_shipped_bundle_inspect_and_extract_main() {
    let Some(path) = common::g2_bundle_fixture("ota_shipped_bundle_inspect_and_extract_main")
    else {
        return;
    };
    let data = std::fs::read(&path).unwrap();
    let bundle = ota::parse_bundle(&data).unwrap();
    assert_eq!(bundle["version"], "2.5.0.14");
    assert_eq!(bundle["image_name"], "s200_v2.5.0.14");
    assert_eq!(bundle["build_date"], "2026-12-01");
    assert_eq!(bundle["build_time"], "16:27:49");
    assert_eq!(bundle["sha256"], ota::PREVIOUS_BUNDLE_SHA256);
    let comps = bundle["components"].as_array().unwrap();
    assert_eq!(comps.len(), 6);
    for (i, comp) in comps.iter().enumerate() {
        assert_eq!(comp["index"], i);
        assert_eq!(comp["name"], ota::EXPECTED_COMPONENTS[i]);
        assert_eq!(comp["type_id"], ota::EXPECTED_TYPES[i]);
        assert!(comp["crc32c"].as_str().unwrap().starts_with("0x"));
    }
    assert_eq!(comps[0]["crc32c"], "0x92771122");
    assert_eq!(comps[3]["case_image_size"], 55752);
    assert_eq!(comps[4]["bootloader_run_base"], ota::APOLLO_BOOTLOADER_BASE);
    assert_eq!(comps[5]["main"]["run_base"], ota::APOLLO_APPLICATION_BASE);
    assert_eq!(comps[5]["main"]["installed_image_size"], 3_808_084);
    assert_eq!(comps[5]["main"]["flags"], 4);
    assert_eq!(comps[5]["main"]["crc_check_enabled"], true);

    let typed = ota::parse_bundle_typed(&data).unwrap();
    assert_eq!(typed.version, "2.5.0.14");
    assert!(ota::assert_pinned(&typed, ota::PREVIOUS_VERSION).is_ok());
    let main = ota::extract_main_from_bundle(&data).unwrap();
    assert_eq!(main.len(), 3_808_084);
    assert_eq!(
        ota::sha256_hex(&main),
        "5cb266685333d6dd69f0ca7c5c60b1a8592fe346a3ee8918e1335b8006e79904"
    );
    let main_component = ota::extract_component(&data, "main", None).unwrap();
    assert_eq!(main_component.len(), ota::PREVIOUS_MAIN_SIZE);
    assert_eq!(ota::sha256_hex(&main_component), ota::PREVIOUS_MAIN_SHA256);

    // 1-bit flip in the first component payload at 0x140 must fail verification.
    let mut tampered = data.clone();
    tampered[0x140] ^= 0x01;
    let err = ota::parse_bundle(&tampered).unwrap_err();
    assert!(err.to_string().contains("CRC-32C"), "{err}");
}

#[test]
fn ota_latest_and_previous_bundle_pins_are_version_specific() {
    let cache = common::cache_root();
    for version in [ota::PREVIOUS_VERSION, ota::VERSION] {
        let path = cache.join("g2").join(version).join("bundle.bin");
        if !path.is_file() {
            eprintln!("Skipping missing firmware fixture {}", path.display());
            continue;
        }
        let bundle = ota::parse_bundle_typed(&std::fs::read(path).unwrap()).unwrap();
        ota::assert_pinned(&bundle, version).unwrap();
        let other = if version == ota::VERSION {
            ota::PREVIOUS_VERSION
        } else {
            ota::VERSION
        };
        assert!(ota::assert_pinned(&bundle, other).is_err());
        let mut modified = bundle.clone();
        modified.components[0].payload[0] ^= 1;
        assert!(ota::assert_pinned(&modified, version).is_err());
        let mut modified = bundle.clone();
        modified.bytes[0] ^= 1;
        assert!(ota::assert_pinned(&modified, version).is_err());
    }
}

// ---- Services: catalog / DevCfg / G2Setting / EvenHub / EvenAI / Notification

#[test]
fn services_catalog_and_helpers() {
    let expected = [
        (0x01, "Dashboard"),
        (0x03, "Menu"),
        (0x04, "Notification"),
        (0x05, "Translate"),
        (0x06, "Teleprompt"),
        (0x07, "EvenAI"),
        (0x08, "Navigation"),
        (0x09, "G2Setting"),
        (0x0A, "Transcribe"),
        (0x0B, "Conversate"),
        (0x0C, "Quicklist"),
        (0x0D, "SyncInfo"),
        (0x0E, "Health"),
        (0x0F, "Logger"),
        (0x10, "Onboarding"),
        (0x11, "Tracepoint"),
        (0x12, "Note"),
        (0x13, "AudioReport"),
        (0x1F, "DashboardExt"),
        (0x20, "ModuleConfig"),
        (0x30, "Terminal"),
        (0x80, "DevCfg"),
        (0x81, "GlassesCase"),
        (0x91, "RingRelay"),
        (0xC0, "OtaControl"),
        (0xC1, "OtaBlock"),
        (0xC2, "Ota2"),
        (0xC3, "Ota3"),
        (0xC4, "EfsCommand"),
        (0xC5, "EfsData"),
        (0xC6, "EfsExport"),
        (0xC7, "EfsCancel"),
        (0xE0, "EvenHub"),
    ];
    assert_eq!(svc::SERVICE_CATALOG.len(), expected.len());
    assert_eq!(svc::SID_NAMES.len(), expected.len());
    for (sid, name) in expected {
        let spec = svc::SERVICE_CATALOG.iter().find(|s| s.sid == sid).unwrap();
        assert_eq!(spec.sid, sid);
        assert_eq!(spec.name, name);
        assert_eq!(
            svc::SID_NAMES.iter().find(|(id, _)| *id == sid).unwrap().1,
            name
        );
        assert!(!spec.package.is_empty());
        assert_eq!(svc::get_service(sid).unwrap().sid, sid);
        assert_eq!(svc::sid_name(sid), Some(name));
    }
    assert_eq!(svc::Sid::EvenHub.value(), 0xE0);
    assert_eq!(svc::DevCfgCmd::Authentication.value(), 4);
    assert_eq!(svc::DevCfgCmd::HeartbeatCfgGet.value(), 131);
    assert_eq!(svc::EvenHubCmd::OpenImu.value(), 19);
    assert_eq!(svc::EvenAiCmd::History.value(), 12);
    assert_eq!(svc::command_name(0x80, 4), Some("AUTHENTICATION"));
    assert_eq!(svc::command_value(0x80, "AUTHENTICATION"), Some(4));
    assert_eq!(
        svc::message_for_sid(0x01).as_deref(),
        Some("DashboardDataPackage")
    );
    assert_eq!(
        svc::message_for_sid(0xE0).as_deref(),
        Some("evenhub_main_msg_ctx")
    );
    assert_eq!(svc::message_for_sid(0xC0).as_deref(), Some("ota_transmit"));
    assert_eq!(svc::message_for_sid(0x99), None);
    assert_eq!(svc::sid_by_name("g2_setting"), Some(0x09));
    assert_eq!(svc::sid_by_name("G2Setting"), Some(0x09));
    assert_eq!(svc::sid_by_name("even-hub"), Some(0xE0));
    assert_eq!(svc::sid_by_name("devcfg"), Some(0x80));
    assert_eq!(svc::sid_for_message("DevCfgDataPackage"), Some(0x80));
    assert_eq!(svc::sid_for_message("devcfgdatapackage"), Some(0x80));
    assert_eq!(svc::sid_for_message("evenhub_main_msg_ctx"), Some(0xE0));
    let catalog = svc::service_catalog_json().unwrap();
    let arr = catalog.as_array().unwrap();
    assert_eq!(arr.len(), expected.len());
    let devcfg = arr.iter().find(|v| v["sid"] == 0x80).unwrap();
    assert_eq!(devcfg["name"], "DevCfg");
    assert_eq!(devcfg["message"], "DevCfgDataPackage");
    assert_eq!(devcfg["package"], "DevCfgDataPackage");
    assert_eq!(devcfg["commands"]["4"], "AUTHENTICATION");
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_devcfg_builders_and_parser() {
    let p = svc::devcfg_auth(7, true, 4, 0);
    assert_eq!(bytes_to_hex(&p), "080410071a06080110041800");
    let ev = svc::parse_devcfg(&p);
    assert_eq!(ev["command_id"], 4);
    assert_eq!(ev["magic"], 7);
    assert_eq!(
        ev["auth_mgr"],
        json!({"sec_auth": true, "phone_type": 4, "result": 0})
    );

    let ev = svc::parse_devcfg(&svc::devcfg_role_change(8, 2, 0));
    assert_eq!(ev["role_change"], json!({"as_cmd_role": 2, "result": 0}));
    let ev = svc::parse_devcfg(&svc::devcfg_ring_info(
        9,
        true,
        &[0x11, 0x22, 0x33, 0x44, 0x55, 0x66],
        "R1",
        1,
        0,
    ));
    assert_eq!(ev["ring_info"]["connect_ring"], true);
    assert_eq!(
        ev["ring_info"]["ring_mac"],
        json!([0x11, 0x22, 0x33, 0x44, 0x55, 0x66])
    );
    assert_eq!(ev["ring_info"]["ring_name"], "R1");
    let ev = svc::parse_devcfg(&svc::devcfg_unpair(
        10,
        0,
        &[0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff],
        0,
    ));
    assert_eq!(ev["unpair_info"]["dev"], 0);
    assert_eq!(
        ev["unpair_info"]["ring_mac"],
        json!([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff])
    );
    assert_eq!(
        svc::parse_devcfg(&svc::devcfg_restore_factory(11, 0))["restore_factory"]["result"],
        0
    );
    assert_eq!(
        svc::parse_devcfg(&svc::devcfg_quick_restart(12, 0))["quick_restart"]["result"],
        0
    );
    assert_eq!(
        svc::parse_devcfg(&svc::devcfg_time_sync(13, 1_700_000_000, 9, 0))["time_sync"]["timestamp"],
        1_700_000_000
    );
    assert_eq!(
        svc::parse_devcfg(&svc::devcfg_aud_control(14, 1, 0, 0))["aud_control"]["result"],
        0
    );
    assert_eq!(
        svc::parse_devcfg(&svc::devcfg_heartbeat_cfg_set(15, true, 30, 0))["heartbeat_cfg"]["interval_s"],
        30
    );
    assert_eq!(
        svc::parse_devcfg(&svc::devcfg_heartbeat_report(16, 123, 80, 70))["heartbeat_report"]["right_soc"],
        80
    );
    let exc = svc::parse_devcfg(&svc::devcfg_command_exception(17, 99, 8));
    assert_eq!(
        exc["command_exception"],
        json!({"command_id": 99, "result": 8})
    );
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_g2setting_builders_parser_and_explicit_zero() {
    let info = svc::G2SettingInfo {
        brightness: Some(json!({
            "auto_adjust": 1, "brightness_level": 77,
            "left_calibration": 3, "right_calibration": 4
        })),
        y_coordinate: Some(json!(2)),
        x_coordinate: Some(json!(5)),
        head_up: Some(json!({
            "switch": 1, "angle": 45, "calibration_switch": 1, "calibration": 9
        })),
        wear_detection: Some(json!(1)),
        silent_mode: Some(json!(0)),
        app_page: Some(json!(2)),
        advanced: None,
        universe: Some(json!({
            "unit_format": 1, "distance_unit": 2, "time_format": 1,
            "date_format": 2, "temperature_unit": 1
        })),
        gestures: Some(json!([
            {"screen_on": 1, "operation_type": 2, "app_type": 3}
        ])),
        dominant_hand: Some(json!(1)),
        ring_mac: Some(vec![1, 2, 3, 4, 5, 6]),
        control_device: None,
        shortcut_glasses: Some(json!({
            "target": 1, "application": 5,
            "evenhubWidgetId": 10000, "evenhubName": "Even"
        })),
        shortcut_ring: Some(json!({"application": 3, "displayOffEnable": true})),
        shortcut: None,
    };
    let payload = svc::g2setting_info(21, &info);
    assert_eq!(
        bytes_to_hex(&payload),
        "0a080801104d18032004120208021a02080522080801102d180120092a020801320208003a0208024a0a0801100218012002280152080a060801100218035a0a080112060102030405066a190a0d0801100518904e22044576656e12080803100118002200"
    );
    let set_pkg = svc::g2setting_set_info(21, Some(&payload));
    assert_eq!(
        bytes_to_hex(&set_pkg),
        "080110151a650a080801104d18032004120208021a02080522080801102d180120092a020801320208003a0208024a0a0801100218012002280152080a060801100218035a0a080112060102030405066a190a0d0801100518904e22044576656e12080803100118002200"
    );
    let ev = svc::parse_g2setting(&set_pkg);
    assert_eq!(ev["command_id"], 1);
    assert_eq!(ev["magic"], 21);
    let info_json = &ev["info"];
    assert_eq!(info_json["deviceReceiveBrightness"]["brightnessLevel"], 77);
    assert_eq!(info_json["deviceReceiveBrightness"]["autoAdjust"], 1);
    assert_eq!(info_json["deviceReceiveHeadUpSetting"]["headUpAngle"], 45);
    assert_eq!(info_json["appSendUniverseSetting"]["distanceUnit"], 2);
    assert_eq!(
        info_json["appSendDominantHand"]["ringMac"],
        json!([1, 2, 3, 4, 5, 6])
    );
    assert_eq!(
        info_json["appSendShortcutSetting"]["glasses"]["evenhubWidgetId"],
        10000
    );
    assert_eq!(
        info_json["appSendShortcutSetting"]["ring"]["displayOffEnable"],
        true
    );
    let ack = svc::parse_g2setting(&svc::g2setting_respond(22, 21, 0));
    assert_eq!(ack["command_id"], 4);
    assert_eq!(
        ack["device_respond"],
        json!({"package_id": 21, "receive_flag": 0})
    );
    let report_fields = json!({
        "setting_info_type": 1, "auto_brightness_level": 77,
        "y_coordinate_level": 0, "x_coordinate_level": 0,
        "left_software_version": "2.5.0.14", "right_software_version": "2.5.0.14",
        "head_up_switch": 0, "head_up_angle": 0, "head_up_angle_calibration": 0,
        "wear_detection_switch": 0, "device_running_status": 1, "battery": 84,
        "charging_status": 0, "silent_mode_switch": 0, "left_calibration": 0,
        "right_calibration": 0, "head_up_recalibration_success": 0,
        "auto_brightness_switch": 0, "unread_message_count": 0
    });
    let report = svc::g2setting_report(23, &report_fields);
    assert_eq!(
        bytes_to_hex(&report),
        "08021017223a0801104d180020002a08322e352e302e31343208322e352e302e3134380040004800500058016054680070007800800100880100900100980100"
    );
    let rep = &svc::parse_g2setting(&report)["report"];
    assert_eq!(rep["autoBrightnessLevel"], 77);
    assert!(rep.get("headUpRecalibrationSuccess").is_some());
    assert_eq!(rep["headUpRecalibrationSuccess"], 0);
    assert!(rep.get("unreadMessageCount").is_some());
    assert_eq!(rep["unreadMessageCount"], 0);
    assert_eq!(
        svc::parse_g2setting(&svc::g2setting_request(24, 1))["report"]["settingInfoType"],
        1
    );
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_evenhub_builders_and_parser() {
    let page = svc::create_page("Title", "Body", 7, 3, svc::PAGE_WIDGET_ID);
    assert_eq!(
        bytes_to_hex(&page),
        "080010071a4e08021a210800100018c004202c2800300038004004480152036e6176580062055469746c651a220800102c18c00420f401280030003800400848025204626f647958016204426f647928904e3803"
    );
    let ev = svc::parse_evenhub(&page);
    assert_eq!(ev["cmd"], 0);
    assert_eq!(ev["magic"], 7);
    assert_eq!(ev["containers"]["total"], 2);
    assert_eq!(ev["containers"]["widget_id"], svc::PAGE_WIDGET_ID);
    assert_eq!(ev["containers"]["session_id"], 3);
    let texts = ev["containers"]["text"].as_array().unwrap();
    assert_eq!(texts[0]["Content"], "Title");
    assert_eq!(texts[1]["Content"], "Body");
    let captures: i64 = texts
        .iter()
        .map(|t| t["IsEventCapture"].as_i64().unwrap_or(0))
        .sum();
    assert_eq!(captures, 1);

    let ev = svc::parse_evenhub(&svc::evenhub_text_update(
        "Hello", 8, 2, "body", 0, None, None,
    ));
    assert_eq!(ev["cmd"], 5);
    assert_eq!(ev["text_update"]["Content"], "Hello");
    let ev = svc::parse_evenhub(&svc::evenhub_menu_item_click(100, 9));
    assert_eq!(ev["menu_click_item_id"], 100);
    let ev = svc::parse_evenhub(&svc::evenhub_list_event(3, "list", "Item", 1, 0, 10));
    assert_eq!(ev["list_event"]["CurrentSelectItemName"], "Item");
    let ev = svc::parse_evenhub(&svc::evenhub_sys_event(
        8,
        Some(1),
        Some((1.5, -2.0, 0.25)),
        None,
        Some(10000),
        Some(4),
        11,
        None,
    ));
    assert_eq!(ev["sys_event"]["event_type"], 8);
    assert_eq!(ev["sys_event"]["event_source"], 1);
    assert_eq!(ev["sys_event"]["imu"]["x"], 1.5);
    let data = vec![b'x'; 200];
    let raw = svc::evenhub_image_raw_data(12, 10, "img0", 9, 500, 0, 0, 200, &data);
    let ev = svc::parse_evenhub(&raw);
    assert_eq!(
        (
            ev["image_raw"]["container_id"].clone(),
            ev["image_raw"]["session_id"].clone(),
            ev["image_raw"]["total_size"].clone(),
            ev["image_raw"]["packet_size"].clone(),
        ),
        (json!(10), json!(9), json!(500), json!(200))
    );
    let extra = json!({"1": 10, "2": "img0", "3": 9, "4": 500});
    let ack = svc::parse_evenhub(&svc::evenhub_ack(4, 13, 6, 4, Some(&extra)).unwrap());
    assert_eq!(
        bytes_to_hex(&svc::evenhub_ack(4, 13, 6, 4, Some(&extra)).unwrap()),
        "0804100d320f080a1204696d6730180920f4034004"
    );
    assert_eq!(ack["response_field"], 6);
    assert_eq!(ack["response_error"], 4);
    assert_eq!(ack["is_success"], true);
    let ack =
        svc::parse_evenhub(&svc::evenhub_ack(13, 14, 15, 12, Some(&json!({"1": 5}))).unwrap());
    assert_eq!(ack["is_success"], true);
    let ack = svc::parse_evenhub(&svc::evenhub_ack(20, 15, 23, 1, None).unwrap());
    assert_eq!(ack["is_success"], true);
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_evenai_builders_and_parser() {
    let raw = svc::evenai_ctrl(1, 1, 3, Some(1), Some(1), 0);
    assert_eq!(bytes_to_hex(&raw), "080110011a0808011a04080110017003");
    let p = svc::parse_evenai(&raw);
    assert_eq!(
        (
            p["command_id"].clone(),
            p["magic"].clone(),
            p["session_id"].clone()
        ),
        (json!(1), json!(1), json!(3))
    );
    assert_eq!(p["ctrl"]["status"], 1);
    assert_eq!(p["ctrl"]["trigger_source"], 1);
    let p = svc::parse_evenai(&svc::evenai_ask(2, 3, "hello", 0, 0, 0, 0, 0, 0, 0));
    assert_eq!(p["ask"]["text"], "hello");
    let p = svc::parse_evenai(&svc::evenai_reply(3, 3, "world", 0, 1, 0, 1, 5, 6, 0));
    assert_eq!(p["reply"]["text"], "world");
    assert_eq!(p["reply"]["fTextEnd"], 1);
    let p = svc::parse_evenai(&svc::evenai_config(4, 1, 1, 0, 1, 30, 3));
    assert_eq!(p["config"]["autoExitTimeoutS"], 30);

    let skill_info = json!({
        "stream_enable": 1, "skill_id": 4, "skill_param": 2, "text": "Calendar",
        "error_code": 0, "f_text_end": 1, "skill_instance_id": 555,
        "action_ui": {
            "primary_text": "Check calendar", "secondary_text": "Today",
            "actions": [{"action_id": 1, "text": "Open"}],
            "focused_action_id": 1, "selection_mode": 0,
            "selected_action_ids": [1], "min_selection_count": 1, "max_selection_count": 1
        },
        "item_list_ui": {
            "result_text": "2 events",
            "text_list": {"items": ["Meeting", "Lunch"], "secondary_texts": ["10:00", "12:30"]},
            "todo_list": [{"title": "Drink water", "due_time_text": "Today", "completed": false}],
            "calendar_list": [{"title": "Design", "time_text": "10:00", "location_text": "Room A"}]
        },
        "value_ui": {"brightness_percent": 70, "distance": 0, "height_level": 2, "result_text": "Brightness 70%"},
        "feature_ui": {"feature": 1, "primary_text": "Translate", "secondary_text": "Real-time"},
        "turn_id": 9, "id": 10
    });
    let raw = svc::evenai_skill(5, 2, &skill_info);
    assert_eq!(
        bytes_to_hex(&raw),
        "0806100542db01080110041802220843616c656e6461722800300138ab04422b0a0e436865636b2063616c656e6461721205546f6461791a08080112044f70656e200128003001380140014a5f0a0832206576656e7473121e0a074d656574696e670a054c756e6368120531303a3030120531323a33301a180a160a0b4472696e6b2077617465721205546f646179180022190a170a0644657369676e120531303a30301a06526f6f6d20415216084610001802220e4272696768746e657373203730255a18080112095472616e736c6174651a095265616c2d74696d656809700a7002"
    );
    let p = svc::parse_evenai(&raw);
    assert_eq!(p["command_id"], 6);
    let s = &p["skill"];
    assert_eq!(s["skillId"], 4);
    assert_eq!(s["skillInstanceId"], 555);
    assert_eq!(s["actionUi"]["primaryText"], "Check calendar");
    assert_eq!(
        s["itemListUi"]["textList"]["items"],
        json!(["Meeting", "Lunch"])
    );
    assert_eq!(s["valueUi"]["brightnessPercent"], 70);
    assert_eq!(s["featureUi"]["feature"], 1);

    let req = svc::evenai_history_page_request(7, 3, 12, 1, 1_700_000_000, 15);
    let h = svc::parse_evenai(&req)["history"].clone();
    assert_eq!(h["packetType"], 1);
    assert_eq!(h["pageRequest"]["requestId"], 12);
    assert_eq!(h["pageRequest"]["anchorId"], 1_700_000_000);
    let rec = json!({
        "created_at_utc_s": 1500,
        "ask": {"text": "How's the weather?", "turn_id": 5, "id": 1},
        "reply": {"text": "It's sunny", "f_text_end": 1, "turn_id": 5, "id": 2}
    });
    let topic = json!({
        "topic_id": 1, "anchor_id": 99, "title": "Topic",
        "start_at_utc_s": 1000, "end_at_utc_s": 2000,
        "record_count": 1, "time_text": "12-15 10:00"
    });
    let item = svc::parse_evenai(&svc::evenai_history_page_item(
        1,
        1,
        4,
        0,
        0,
        &rec,
        Some(&topic),
    ))["history"]["pageItem"]
        .clone();
    assert_eq!(item["record"]["ask"]["text"], "How's the weather?");
    assert_eq!(item["record"]["reply"]["text"], "It's sunny");
    assert_eq!(item["topic"]["title"], "Topic");
    let end =
        svc::parse_evenai(&svc::evenai_history_page_end(1, 1, 4, 0, 0, 1, true, false))["history"]
            ["pageEnd"]
            .clone();
    assert_eq!(
        (
            end["itemCount"].clone(),
            end["hasOlder"].clone(),
            end["hasNewer"].clone()
        ),
        (json!(1), json!(true), json!(false))
    );
    let menu = svc::parse_evenai(&svc::evenai_agent_menu(
        1,
        2,
        1,
        1,
        &json!([{"agent_id": 1, "name": "Even AI"}]),
        13,
    ))["agent_menu"]
        .clone();
    assert_eq!(menu["items"][0]["name"], "Even AI");
    let switch_req =
        svc::parse_evenai(&svc::evenai_agent_switch_request(2, 2, 9, 1, 2))["agent_switch_req"]
            .clone();
    assert_eq!(
        (
            switch_req["requestId"].clone(),
            switch_req["revision"].clone(),
            switch_req["agentId"].clone()
        ),
        (json!(9), json!(1), json!(2))
    );
    let switch_rsp =
        svc::parse_evenai(&svc::evenai_agent_switch_response(3, 2, 9, 0, 1, 2))["agent_switch_rsp"]
            .clone();
    assert_eq!(switch_rsp["result"], 0);
    let event =
        svc::parse_evenai(&svc::evenai_skill_action_confirm(4, 2, 777, &[1, 3], 0))["event"]
            .clone();
    assert_eq!(event["event"], 6);
    assert_eq!(event["skillActionInfo"]["skillInstanceId"], 777);
    assert_eq!(event["skillActionInfo"]["selectedActionIds"], json!([1, 3]));
    let home = svc::parse_evenai(&svc::evenai_home(
        5,
        2,
        "Hi",
        Some(&json!([[1, "Question"]])),
        0,
    ))["home"]
        .clone();
    assert_eq!(home["greeting"], "Hi");
    assert_eq!(home["suggestions"][0]["text"], "Question");
    let parts = svc::split_utf8(&"\u{ac00}".repeat(400), 512);
    assert!(parts[0].len() <= 512);
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_notification_and_json() {
    let wl_json = svc::whitelist_json(
        true,
        true,
        true,
        true,
        true,
        Some(&json!([{"id": "com.a", "name": "A"}])),
    );
    let parsed = svc::parse_whitelist_json(&wl_json).unwrap();
    assert_eq!(parsed["calendar_enable"], true);
    assert_eq!(parsed["app"]["list"], json!([{"id": "com.a", "name": "A"}]));
    let n_json = svc::notification_json(
        12,
        "com.a",
        "Title",
        "Line1\nLine2",
        1_700_000_000,
        None,
        "A",
        "",
        0,
        None,
    );
    let n = svc::parse_notification_json(n_json.as_bytes()).unwrap();
    assert_eq!(n["msg_id"], 12);
    assert_eq!(n["message"], "Line1|Line2");
    assert_eq!(svc::date_text(0, true), "19700101T000000");
    let p = svc::parse_notification(&svc::notification_control(5, true, true, 5, false, 0));
    assert_eq!(p["command_id"], 1);
    assert_eq!(p["ctrl"]["dispTime"], 5);
    let p = svc::parse_notification(&svc::notification_whitelist_ctrl(6, true, 0));
    assert_eq!(p["whitelist_ctrl"]["whitelist_disable"], 1);
    let p = svc::parse_notification(&svc::notification_whitelist_check(
        7,
        0x1234_5678,
        Some(2),
        0,
    ));
    assert_eq!(p["whitelist_check"]["whitelist_crc"], 0x1234_5678);
    assert_eq!(p["whitelist_check"]["check_status"], 2);
    let p = svc::parse_notification(&svc::notification_comm_response(8, 1, 0));
    assert_eq!(
        p["comm_response"],
        json!({"command_id": 1, "error_code": 0})
    );
    let apps = svc::parse_whitelist_apps(Some("com.a\tA\ncom.b\tB")).unwrap();
    assert_eq!(apps[0], json!({"id": "com.a", "name": "A"}));
    assert_eq!(
        svc::encode_whitelist_apps(&Value::Array(apps)),
        "com.a\tA\ncom.b\tB"
    );
    assert!(svc::parse_whitelist_apps(Some("")).is_none());
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_translate_teleprompt_navigation_transcribe_conversate() {
    let t = svc::parse_translate(&svc::translate_open(1, "ko-en", true));
    assert_eq!(t["ctrl"]["language_pair"], "ko-en");
    assert_eq!(t["ctrl"]["cmd"], 1);
    let raw_result = svc::translate_result(2, "\u{c548}\u{b155}", "Hello", 0, 1, "speaker");
    assert_eq!(
        bytes_to_hex(&raw_result),
        "08021002221c0a06ec9588eb8595120548656c6c6f180020012a07737065616b6572"
    );
    let t = svc::parse_translate(&raw_result);
    assert_eq!(t["result"]["src_text"], "\u{c548}\u{b155}");
    assert_eq!(t["result"]["dst_text"], "Hello");
    assert_eq!(t["result"]["end_flag"], 1);
    let t = svc::parse_translate(&svc::translate_lang_switch_request(3, "ja"));
    assert_eq!(t["lang_switch_key"], "ja");
    assert_eq!(
        svc::parse_translate(&svc::translate_heartbeat(4))["heartbeat"],
        true
    );

    let tp = svc::parse_teleprompt(&svc::teleprompt_start(
        5,
        Some(&json!({"total_pages": 3, "total_lines": 12})),
        1,
    ));
    assert_eq!(tp["ctrl"]["cmd"], 1);
    assert_eq!(tp["ctrl"]["startSettings"]["totalPages"], 3);
    let tp = svc::parse_teleprompt(&svc::teleprompt_file_list(
        6,
        &json!([{"file_id": "a", "filename": "A"}]),
        1,
        2,
    ));
    assert_eq!(tp["file_list"]["files"][0]["fileId"], "a");
    let tp = svc::parse_teleprompt(&svc::teleprompt_file_select(7, "a", 163));
    assert_eq!(tp["file_select"], "a");
    let tp = svc::parse_teleprompt(&svc::teleprompt_page_data(8, 1, 2, "line1\nline2", 3));
    assert_eq!(tp["page_data"]["pageId"], 1);
    let tp = svc::parse_teleprompt(&svc::teleprompt_page_data_request(9, 1, 164));
    assert_eq!(tp["page_data_req"]["pageId"], 1);
    assert_eq!(
        svc::parse_teleprompt(&svc::teleprompt_file_list_request(10, 162))["file_list_req"],
        true
    );
    assert_eq!(
        svc::parse_teleprompt(&svc::teleprompt_scroll_sync(11, 1, 2, 165))["scroll_sync"]["lineId"],
        2
    );
    assert_eq!(
        svc::parse_teleprompt(&svc::teleprompt_status_notify(12, 2, 0, 161))["status_notify"]["cmd"],
        2
    );
    assert_eq!(
        svc::parse_teleprompt(&svc::teleprompt_mode_switch_response(13, 0, 169))["mode_switch_rsp"]
            ["errCode"],
        0
    );
    assert_eq!(
        svc::parse_teleprompt(&svc::teleprompt_end_session_request(14, 170))["end_session_req"],
        true
    );

    let nav = svc::parse_navigation(&svc::navigation_start(1));
    assert_eq!(nav["command_id"], 5);
    let nav = svc::parse_navigation(&svc::navigation_favorite_list(
        2,
        &json!([{"name": "Home", "icon": 2}]),
        0,
        2,
    ));
    assert_eq!(nav["raw"]["list"]["locationName"], json!(["Home"]));
    let nav_basic = svc::navigation_basic_info(
        3,
        Some(&json!({"distance": "20m", "road_name": "Main", "remain_distance": "120m"})),
        2,
        7,
    );
    assert_eq!(
        bytes_to_hex(&nav_basic),
        "080710032a1f0800120332306d1a044d61696e22002a043132306d32003a00400048005002"
    );
    let nav = svc::parse_navigation(&nav_basic);
    assert_eq!(nav["raw"]["info"]["distance"], "20m");
    assert_eq!(nav["raw"]["info"]["basicInfoIndex"], 2);
    let nav = svc::parse_navigation(&svc::navigation_switch_transport_response(4, 3));
    assert_eq!(nav["raw"]["responseInfoMsg"]["status"], 3);

    let tr = svc::parse_transcribe(&svc::transcribe_start(1, 0, 1));
    assert_eq!(tr["ctrl"]["cmd"], 1);
    let tr_raw = svc::transcribe_result(2, "hello", 1, 0, "spk", 2);
    assert_eq!(
        bytes_to_hex(&tr_raw),
        "0802100222100a0568656c6c6f10001801220373706b"
    );
    let tr = svc::parse_transcribe(&tr_raw);
    assert_eq!(tr["result"]["text"], "hello");
    assert_eq!(tr["result"]["endFlag"], 1);
    assert_eq!(
        svc::parse_transcribe(&svc::transcribe_heartbeat(3, 0, 255))["heartbeat"]["errorCode"],
        0
    );

    let cv_raw = svc::conversate_start(
        1,
        Some(&json!({"ai_cue": 1, "transcribe": 1, "use_audio": 1})),
        1,
    );
    assert_eq!(
        bytes_to_hex(&cv_raw),
        "080110011a0e0801120a08011001180020012800"
    );
    let cv = svc::parse_conversate(&cv_raw);
    assert_eq!(cv["ctrl"]["cmd"], 1);
    let cv = svc::parse_conversate(&svc::conversate_prep_note_list(
        2,
        &json!([{"id": 1, "title": "Note"}]),
        0,
        None,
        3,
    ));
    assert_eq!(cv["prep_note_list"]["list"][0]["title"], "Note");
    let cv = svc::parse_conversate(&svc::conversate_tag_data(3, 1, "KEY", 7, 5));
    assert_eq!(cv["tag_data"]["tagText"], "KEY");
    let cv = svc::parse_conversate(&svc::conversate_transcribe_data(4, "hi", 1, 6));
    assert_eq!(cv["transcribe_data"]["transcribeEndFlag"], 1);
    let cv = svc::parse_conversate(&svc::conversate_interface_switch_response(5, 0, 1, 1, 165));
    assert_eq!(cv["interface_switch_rsp"]["errCode"], 0);
    let cv = svc::parse_conversate(&svc::conversate_lang_switch_response(6, 0, 167));
    assert_eq!(cv["lang_switch_rsp"]["errCode"], 0);
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_quicklist_health_note_dashboard_menu_dashboard_ext() {
    let q_raw = svc::quicklist_full_update(
        1,
        &json!([{"uid": 1, "index": 0, "title": "Water", "is_completed": false}]),
        2,
    );
    assert_eq!(
        bytes_to_hex(&q_raw),
        "080210012213080110011a0d0801100018002a055761746572"
    );
    let q = svc::parse_quicklist(&q_raw);
    assert_eq!(q["command_id"], 2);
    assert_eq!(q["mult_items"]["items"][0]["title"], "Water");
    let q = svc::parse_quicklist(&svc::quicklist_item(
        2,
        &json!({"uid": 2, "index": 1, "title": "Walk", "is_completed": true}),
    ));
    assert_eq!(q["item"]["isCompleted"], 1);
    let q = svc::parse_quicklist(&svc::quicklist_event(3, 1, 2, None, 3));
    assert_eq!(q["event"]["event"], 1);
    let q = svc::parse_quicklist(&svc::quicklist_comm_resp(4, 2, 0, 3));
    assert_eq!(q["comm_resp"]["ackedCommand"], 2);
    let q = svc::parse_quicklist(&svc::quicklist_foreground_result(
        5, 2, 0, None, "Done", 0, 6,
    ));
    assert_eq!(q["foreground_result"]["createdCount"], 2);

    let h_raw = svc::health_single(1, &json!({"data_type": 2, "value": 4321.5, "goal": 8000}));
    assert_eq!(bytes_to_hex(&h_raw), "080110011a0a080210c03e1d000c8745");
    let h = svc::parse_health(&h_raw);
    assert_eq!(h["single"]["dataType"], 2);
    assert_eq!(h["single"]["value"], 4321.5);
    let h = svc::parse_health(&svc::health_mult(
        2,
        2,
        &json!([{"data_type": 2, "value": 100}]),
        None,
        None,
        None,
    ));
    assert_eq!(h["mult"]["dataSet"][0]["value"].as_f64(), Some(100.0));
    let h = svc::parse_health(&svc::health_single_highlight(3, 2, "Great", 0));
    assert_eq!(h["single_highlight"]["text"], "Great");
    let h = svc::parse_health(&svc::health_sleep_detail(
        4,
        "Good",
        1,
        2,
        Some(&json!([{"state": 1, "duration_sec": 60}])),
        0,
    ));
    assert_eq!(h["sleep"]["gradeText"], "Good");

    let n_raw = svc::note_list_item(
        1,
        1,
        1,
        0,
        1,
        &json!([{"note_id": "n1", "title": "T", "summary": "S"}]),
        0,
        None,
        7,
        1,
    );
    let n = svc::parse_note(&n_raw);
    assert_eq!(n["list_item"]["items"][0]["title"], "T");
    assert_eq!(n["list_item"]["requestId"], 7);
    let n = svc::parse_note(&svc::note_detail_meta(
        2, b"n1", "Title", "10:00", false, 3, 12, 0, 5, 2,
    ));
    assert_eq!(n["detail_meta"]["totalPages"], 3);
    let n = svc::parse_note(&svc::note_detail_page(
        3,
        b"n1",
        0,
        2,
        "line1\nline2",
        0,
        0,
        0,
        3,
    ));
    assert_eq!(n["detail_page"]["pageText"], "line1\nline2");
    let n = svc::parse_note(&svc::note_control(4, 2, None, 0, Some(b"n1"), 4));
    assert_eq!(n["ctrl"]["noteId"], json!([110, 49]));
    let n = svc::parse_note(&svc::note_list_request(5, 0, None, 42, 162));
    assert_eq!(n["list_req"]["requestId"], 42);
    let n = svc::parse_note(&svc::note_detail_page(6, b"n1", 0, 2, "text", 0, 3, 0, 3));
    assert_eq!(n["detail_page"]["requestId"], 3);
    let n = svc::parse_note(&svc::note_draft_asr_result(7, 0, "draft", 1, false, 5));
    assert_eq!(n["draft_asr"]["text"], "draft");
    let n = svc::parse_note(&svc::note_comm_resp(8, 1, 0, 166));
    assert_eq!(n["comm_resp"]["ackedCommand"], 1);

    let d_raw = svc::dashboard_weather(
        2,
        Some(&json!({"temperature": 22.0, "status_string": "Clear"})),
        4,
        1,
    );
    assert_eq!(
        bytes_to_hex(&d_raw),
        "08041002222208011a1e0a1c0a1a0d0000b0411001180120002a05436c65617230003a0040004a00"
    );
    let d = svc::parse_dashboard(&d_raw);
    assert_eq!(d["command_id"], 4);
    assert_eq!(
        d["dashboard_receive"]["bashboardConfig"]["statusComponents"]["weather"]["temperature"],
        22.0
    );
    let d = svc::parse_dashboard(&svc::dashboard_schedules(
        3,
        &json!([{"schedule_id": 1, "title": "Review", "time": "10:00"}]),
        4,
        2,
    ));
    assert_eq!(
        d["dashboard_receive"]["bashboardConfig"]["widgetComponents"]["schedule"]["schedule"]["title"],
        "Review"
    );
    let d = svc::parse_dashboard(&svc::dashboard_status_push(
        4,
        Some(2),
        Some(80.0),
        Some(75.0),
        false,
        2,
    ));
    assert_eq!(d["status"]["unread_count"], 2);
    let m_raw = svc::menu_send_info(
        4,
        &json!([{"item_type": 0, "icon_num": 1, "item_name": "Translate", "item_app_id": 5}]),
        0,
    );
    assert_eq!(
        bytes_to_hex(&m_raw),
        "080010041a1508011211080010011a095472616e736c6174652005"
    );
    let m = svc::parse_menu(&m_raw);
    assert_eq!(m["items"][0]["itemName"], "Translate");
    assert_eq!(
        svc::parse_menu(&svc::menu_response(5, 0, 1))["resp_value"],
        0
    );
    let de = svc::parse_dashboard_ext(&svc::dashboard_ext_response_info(1, true, "2.1.0", "abc"));
    assert_eq!(de["pb_info"]["isPbFileExist"], 1);
    assert_eq!(de["pb_info"]["pbFileVersion"], "2.1.0");
    let layout = svc::dashboard_ext_layout_encode(
        "2.1.0",
        "hash",
        1,
        Some(&[0, 2, 3]),
        None,
        Some(&json!([{"name": "U", "widget_position_index": 1, "user_ext_index": 0}])),
    );
    assert_eq!(
        bytes_to_hex(&layout),
        "0a05322e312e301204686173681801200330003002300342180a0155120f08011000180020002800302038900128003001"
    );
    let parsed = svc::dashboard_ext_layout_parse(&layout);
    assert_eq!(parsed["version"], "2.1.0");
    assert_eq!(parsed["hash"], "hash");
    assert_eq!(parsed["widget_seq"], json!([0, 2, 3]));
    assert_eq!(parsed["user_ext"][0]["userExtObjName"], "U");
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_remaining_and_generic_escape_hatch() {
    let p = svc::parse_onboarding(&svc::onboarding_event(1, 1, 1, 0, 3));
    assert_eq!(p["event"]["event"], 1);
    let p = svc::parse_logger(&svc::logger_set_level(1, 2, 2));
    assert_eq!(p["raw"]["levelMsg"]["bleTransLevel"], 2);
    let p = svc::parse_tracepoint(&svc::tracepoint_delete_file(2, "tp_0.bin", 2));
    assert_eq!(p["raw"]["delMsg"]["fileName"], "tp_0.bin");
    let p = svc::parse_audio_report(&svc::audio_report_status_notify(3, 1, 161));
    assert_eq!(p["status_notify"]["result"], 1);
    let p = svc::parse_module_config(&svc::module_config_dashboard(4, 123, 2));
    assert_eq!(p["auto_close_value"], 123);
    let p = svc::parse_syncinfo(&svc::syncinfo_notify(5, 0xE0, 0x01));
    assert_eq!(
        (
            p["background_app_id"].clone(),
            p["foreground_app_id"].clone()
        ),
        (json!(0xE0), json!(0x01))
    );
    let p = svc::parse_glasses_case(&svc::glasses_case_info(6, 90, 1, 0, 1, 0, 1));
    assert_eq!(p["case_info"]["soc"], 90);
    let raw = svc::ring_relay_raw_data(7, 2, &json!({"hr": 72, "steps": 1234, "battery": 88}));
    assert_eq!(bytes_to_hex(&raw), "0802100722070858184878d209");
    let p = svc::parse_ring_relay(&raw);
    assert_eq!(p["raw_data"]["hr"], 72);
    let t_raw = svc::terminal_open(
        8,
        &json!([{"agent_id": 1, "display_name": "Even AI"}]),
        None,
        1,
    );
    assert_eq!(
        bytes_to_hex(&t_raw),
        "080110081a110a0b080112074576656e20414912020800"
    );
    let p = svc::parse_terminal(&t_raw);
    assert_eq!(p["command_id"], 1);
    assert_eq!(p["raw"]["open"]["agents"][0]["displayName"], "Even AI");
    let p = svc::parse_terminal(&svc::terminal_asr_result(9, "hello", true, true, 3));
    assert_eq!(p["raw"]["asrResult"]["text"], "hello");
    let p = svc::parse_terminal(&svc::terminal_session_state(10, 3, 2, 4));
    assert_eq!(p["raw"]["sessionStateUpdate"]["state"], 2);
    let p = svc::parse_terminal(&svc::terminal_query_reply(11, 4, 1, 163));
    assert_eq!(p["raw"]["queryReply"]["optionId"], 1);

    assert!(even_emulator_core::proto::schema().messages.len() >= 360);
    let encoded = svc::encode_any("AuthMgr", json!({"1": 1, "2": 4, "3": 0})).unwrap();
    assert_eq!(
        svc::decode_any("AuthMgr", &encoded).unwrap()["phoneType"],
        4
    );
    let pkg = svc::build_generic_package("DevCfgDataPackage", 4, 9, Some(3), Some(&encoded), None)
        .unwrap();
    assert_eq!(
        svc::decode_any("DevCfgDataPackage", &pkg).unwrap()["magicRandom"],
        9
    );
    assert_eq!(
        svc::parse_generic_package("DevCfgDataPackage", &pkg).unwrap()["command_id"],
        4
    );
    assert!(svc::encode_any("DoesNotExist", json!({"1": 1})).is_err());
    assert_eq!(
        svc::parse_package(0x99, &[1, 2, 3]),
        json!({"sid": 0x99, "payload": [1, 2, 3]})
    );
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn services_extra_golden_wire_vectors() {
    let hx = |v: Vec<u8>| bytes_to_hex(&v);
    assert_eq!(
        hx(svc::evenhub_create_menu_page(
            "T",
            &json!([{"name":"A","item_id":1,"sub_items":[{"name":"S","item_id":2}]}]),
            10000,
            0,
            0,
        )),
        "080010001a3608011a1d0800100018c004202c2800300038004004480152036e6176580162015428904e32100a0e0a01411001180022050a01531002"
    );
    assert_eq!(
        hx(svc::evenhub_create_image_page(
            "T",
            &json!([{"x":1,"y":2,"width":288,"height":128,"id":10,"name":"img0"}]),
            10000,
            0,
            0,
        )
        .unwrap()),
        "080010001a3808021a1d0800100018c00420202800300038004002480152036e6176580162015422120801100218a002208001280a3204696d673028904e"
    );
    assert_eq!(
        hx(svc::evenhub_create_list_page(
            "T",
            &json!([{"items":["a"]}]),
            None,
            0,
            0,
            10000,
        )),
        "080010001a4d080212270800102c18c00420f4012800300038004000480352046c6973745a0908011000180022016160011a1d0800100018c004202c2800300038004004480152036e6176580062015428904e"
    );
    assert_eq!(
        hx(svc::evenhub_rebuild_page("T", None, None, None, None, 3)),
        "080710033a2108011a1d0800100018c00420202800300038004002480152036e61765801620154"
    );
    assert_eq!(hx(svc::evenhub_shutdown(1, 2)), "080910015a020802");
    assert_eq!(
        hx(svc::evenhub_menu_startup_response(2, 1, "bad")),
        "08121002aa010708011203626164"
    );
    assert_eq!(
        hx(svc::evenhub_text_event(2, "body", 1, 3)),
        "080210036a0c120a08021204626f64791801"
    );
    assert_eq!(
        hx(svc::evenhub_private_event(2, "x", 3, 4, 5)),
        "080b1005820109080212017818032004"
    );
    assert_eq!(
        hx(svc::evenhub_private_system_event(1, 2, 3)),
        "080e10038a010408011002"
    );
    assert_eq!(
        hx(svc::evenhub_ack(18, 9, 21, 0, Some(&json!({"2": "oops"}))).unwrap()),
        "08121009aa0108080012046f6f7073"
    );
    assert_eq!(
        hx(svc::evenai_prompt(1, 2, 3, 4, 5, "hello", 0)),
        "080710014a0d0803180420052a0568656c6c6f7002"
    );
    assert_eq!(
        hx(svc::evenai_event(1, 2, 8, 1, Some(3), None)),
        "080810015208080810011a0208037002"
    );
    assert_eq!(
        hx(svc::evenai_skill_action_confirm_timeout(1, 2, 777)),
        "08081001520708072a030889067002"
    );
    assert_eq!(
        hx(svc::evenai_suggestion_confirm(1, 2, 99)),
        "08081001520608093a0208637002"
    );
    assert_eq!(
        hx(svc::evenai_comm_response(1, 2, 3)),
        "08a1011001620208037002"
    );
    assert_eq!(
        hx(svc::evenai_agent_switch_info(1, 2, 3, "P", "S", 4)),
        "081110017002aa010a08031201501a01532004"
    );
    assert_eq!(
        hx(svc::notification_ios(1, "com.a", "A", 0)),
        "08021001220c0a05636f6d2e611201411800"
    );
    assert_eq!(
        hx(svc::translate_ctrl(
            1,
            1,
            "ko-en",
            false,
            Some(2),
            Some(&json!([{"key":"ko","text":"Korean"}])),
            Some("src"),
            Some("dst"),
        )),
        "080110011a25080112056b6f2d656e180020022a0c0a026b6f12064b6f7265616e32037372633a03647374"
    );
    assert_eq!(hx(svc::translate_notify(1, 2, 3)), "08a10110012a0408021003");
    assert_eq!(hx(svc::translate_mode_switch(1, 2)), "08a301100132020802");
    assert_eq!(
        hx(svc::translate_lang_switch_response(1, 2)),
        "08a501100152020802"
    );
    assert_eq!(hx(svc::translate_response(1, 2)), "080210013a020802");
    assert_eq!(
        hx(svc::teleprompt_ai_sync(1, 2, 3, 4, 4)),
        "080410013206080210031804"
    );
    assert_eq!(
        hx(svc::teleprompt_page_load_done(1, 2, 3, 167)),
        "08a7011001720408021003"
    );
    assert_eq!(
        hx(svc::teleprompt_mode_switch_request(1, 2, 168)),
        "08a80110017a020802"
    );
    assert_eq!(
        hx(svc::teleprompt_global_mode_update(1, 2, 5)),
        "080510019201020802"
    );
    assert_eq!(
        hx(svc::navigation_start_error(1, 2, "bad", 3)),
        "080610011a09080212036261641803"
    );
    assert_eq!(
        hx(svc::navigation_select_location(1, "Home", 2, 3, 0, 4)),
        "08041001420c0a04486f6d65100018022003"
    );
    assert_eq!(
        hx(svc::navigation_max_map(1, 2, 300, 4, b"abc", 5, 9)),
        "080910013a10080210ac021805200428033203616263"
    );
    assert_eq!(
        hx(svc::navigation_mini_map(1, 300, b"abc", 2, 3, 4, None, 8)),
        "08081001321208ac0210021a036162632000380340044803"
    );
    assert_eq!(hx(svc::navigation_view(1, 2, 0)), "080010014a020802");
    assert_eq!(
        hx(svc::navigation_switch_transport(1, 2, 0)),
        "080010015a020802"
    );
    assert_eq!(
        hx(svc::transcribe_notify(1, 2, 3, 161)),
        "08a10110012a0408021003"
    );
    assert_eq!(
        hx(svc::transcribe_response(1, 2, 162)),
        "08a201100132020802"
    );
    assert_eq!(
        hx(svc::conversate_config(
            1,
            Some(&json!({"ai_cue":2,"transcribe":0})),
            1
        )),
        "080110011a0e0805120a08021000180020012800"
    );
    assert_eq!(
        hx(svc::conversate_control(
            1,
            1,
            None,
            1,
            Some(&json!({"title":"N","total_packets":3})),
            Some(4),
            Some(5),
        )),
        "080110011a0d08011a050a014e100320043805"
    );
    assert_eq!(
        hx(svc::conversate_prep_note_select(1, 1, 2, 4)),
        "08041001320408011002"
    );
    assert_eq!(
        hx(svc::conversate_prep_note_packet(1, 2, "txt", 7)),
        "080710016a0708021203747874"
    );
    assert_eq!(
        hx(svc::conversate_interface_switch_request(1, 2, 3, 164)),
        "08a4011001720408021003"
    );
    assert_eq!(
        hx(svc::conversate_status_notify(1, 2, 3, 161)),
        "08a10110014a0408021003"
    );
    assert_eq!(
        hx(svc::quicklist_foreground_control(1, 2, 4)),
        "0804100132020802"
    );
    assert_eq!(
        hx(svc::quicklist_foreground_asr(1, 2, "hi", true, 0, 5)),
        "080510013a0a08021202686918012000"
    );
    assert_eq!(
        hx(svc::health_mult_highlight(
            1,
            &json!([{"data_type":2,"text":"Great","error_code":0}]),
            0,
            1,
        )),
        "0804100132110a0b080212054772656174180010001801"
    );
    assert_eq!(
        hx(svc::dashboard_receive_display(
            1,
            1,
            &json!({"status_display_order":[1,2],"widget_display_order":[0,2]}),
            4,
        )),
        "08041001221608011212080010001801180220002800280230003800"
    );
    assert_eq!(
        hx(svc::dashboard_app_request(1, true, 4)),
        "080410012206080022020801"
    );
    assert_eq!(hx(svc::dashboard_respond(1, 2, 3)), "080110011a0408021003");
    assert_eq!(
        hx(svc::dashboard_send_news_data(
            1,
            2,
            &json!({"news_id":3,"title":"T"}),
            0,
            1,
            0,
            9,
        )),
        "080910015a1308021000180120002803320154380042004a00"
    );
    assert_eq!(
        hx(svc::dashboard_news_response(1, 2, 3, 4, 5, 6, 10)),
        "080a1001620a08021003180420052806"
    );
    assert_eq!(
        hx(svc::dashboard_news_info(1, 2, &[3, 4], 8)),
        "080810015206080210031004"
    );
    assert_eq!(
        hx(svc::terminal_content_upsert(1, 2, 3, 4, "txt", 5)),
        "080510013a0b0802100318042203747874"
    );
    assert_eq!(
        hx(svc::terminal_query(
            1,
            2,
            "Q?",
            &json!([{"id":1,"text":"A"}]),
            3,
            6
        )),
        "08061001420f08021202513f1a0508011201412003"
    );
    assert_eq!(hx(svc::terminal_error_msg(1, 2, 7)), "080710017a020802");
    assert_eq!(
        hx(svc::terminal_operation_result(1, 9, 0)),
        "080910015a020800"
    );
    assert_eq!(
        hx(svc::terminal_operation_result(1, 10, 1)),
        "080a10016a020801"
    );
    assert_eq!(
        hx(svc::terminal_voice_input(1, 2, 162)),
        "08a2011001b201020802"
    );
    assert_eq!(
        hx(svc::terminal_session_switch_request(1, 2, true, 165)),
        "08a5011001ca010408021001"
    );
    assert_eq!(
        hx(svc::terminal_display_state(1, 2, 3, 4, 167)),
        "08a7011001e20106080210031804"
    );
    assert_eq!(
        hx(svc::terminal_thinking_word(1, 2, "...", 174)),
        "08ae0110018a0207080212032e2e2e"
    );
    assert_eq!(
        hx(svc::onboarding_config(1, 2, Some(3), 1)),
        "080110011a0608021a020803"
    );
    assert_eq!(hx(svc::logger_set_switch(1, 2, 1)), "080110011802");
    assert_eq!(
        hx(svc::logger_delete_file(1, "a.log", 5)),
        "080510013a070a05612e6c6f67"
    );
    assert_eq!(hx(svc::tracepoint_response(1, 0)), "080110012a020800");
    assert_eq!(
        hx(svc::audio_report_start(1, "Even audio report")),
        "080110011a15080112114576656e20617564696f207265706f7274"
    );
    assert_eq!(
        hx(svc::note_close(1, Some(b"n1"))),
        "080410013206080222026e31"
    );
    assert_eq!(
        hx(svc::note_status_notify(1, 2, Some(3), 0, 161)),
        "08a10110015a0408021003"
    );
    assert_eq!(
        hx(svc::note_detail_request(1, b"n1", 2, 163)),
        "08a301100142060a026e311002"
    );
    assert_eq!(
        hx(svc::note_page_request(1, b"n1", 2, 3, 164)),
        "08a40110014a080a026e3110021803"
    );
    assert_eq!(
        hx(svc::note_page_load_done(1, b"n1", 2, 3, 165)),
        "08a501100152080a026e3110021803"
    );
    assert_eq!(
        hx(svc::note_draft_control(1, 2, Some(3), 167)),
        "08a7011001720408021003"
    );
    assert_eq!(
        hx(svc::note_draft_voice_control(1, 2, 168)),
        "08a80110017a020802"
    );
    assert_eq!(
        hx(svc::note_network_status(1, true, 6)),
        "080610018201020801"
    );
    assert_eq!(
        hx(svc::dashboard_ext_request_info(1, 2)),
        "080010011a020802"
    );
    assert_eq!(
        hx(svc::dashboard_ext_send_file(1, 2, 300, 4, b"abc", 5, None)),
        "080510014210080210ac021805200428033203616263"
    );
    assert_eq!(
        hx(svc::dashboard_ext_file_response(1, 2, 300, 4, 100, 5, 6)),
        "080610014a0d080210ac021805200428643006"
    );
    assert_eq!(
        hx(svc::dashboard_ext_widget_ctx_response(1, 2, 3, 4, 5, 6, 7)),
        "08091001620c080210031804200528063007"
    );
    assert_eq!(hx(svc::module_config_system(1, 2, 0)), "080010011a020802");
    assert_eq!(hx(svc::syncinfo_request(1)), "08001001");
    assert_eq!(
        hx(svc::ring_relay_event(1, &[1, 2], 2, 3, 0, 1)),
        "080110011a0a0a020102100218032000"
    );
    assert_eq!(
        hx(svc::devcfg_ble_connect_param(1, 247, 2, 3, true, 0)),
        "08071001320b08f7011002180320012800"
    );
    assert_eq!(
        hx(svc::devcfg_disconnect(1, 2, &[1, 2], 0)),
        "080810013a080802120201021800"
    );
    assert_eq!(
        hx(svc::devcfg_set_device_info(
            1,
            Some(&json!([97, 98, 99])),
            0
        )),
        "080b100152070a036162631000"
    );
    assert_eq!(
        hx(svc::g2setting_brightness(1, 60, 1, Some(2), Some(3))),
        "080110011a0a0a080801103c18022003"
    );
    assert_eq!(
        hx(svc::g2setting_head_up(1, 1, 45, Some(1), Some(9))),
        "080110011a0a22080801102d18012009"
    );
    assert_eq!(
        hx(svc::g2setting_shortcut(
            1,
            Some(&json!({"target":1,"application":5,"evenhubWidgetId":10000,"evenhubName":"Even"})),
            Some(&json!({"application":3,"displayOffEnable":true})),
        )),
        "080110011a1b6a190a0d0801100518904e22044576656e12080803100118002200"
    );
}

/// The firmware decodes a dashboard temperature as a 32-bit float and a market cap as a double.
#[test]
fn floating_fields_use_the_width_the_firmware_decodes() {
    use even_emulator_core::proto::{encode_message, schema};
    let weather = encode_message(
        &json!({"temperature": 21.5}),
        Some("rWeatherStatus"),
        schema(),
    );
    assert_eq!(bytes_to_hex(&weather.unwrap()), "0d0000ac41");
    let stock = encode_message(&json!({"marketCap": 1.0}), Some("Stock"), schema());
    assert_eq!(bytes_to_hex(&stock.unwrap()), "19000000000000f03f");
}

/// Lens references are keyed by this version, so a wrong one would compare or bless the wrong
/// frame.
#[test]
fn a_test_report_names_the_firmware_version_that_runs() {
    use even_emulator_core::config::EmulatorConfig;
    use even_emulator_core::harness::report::Firmware;

    let dir = even_emulator_core::util::create_private_temp_dir("even-firmware-of").unwrap();
    let file = |name: &str, bytes: &[u8]| {
        std::fs::write(dir.join(name), bytes).unwrap();
        Some(dir.join(name))
    };
    let data = make_valid_bundle();
    let main = ota::extract_component(&data, "main", None).unwrap();
    let mut other = main.clone();
    other[0x40] ^= 1;
    let bundle = file("bundle.bin", &data);
    let of = |g2_main| {
        let config = EmulatorConfig {
            g2_bundle: bundle.clone(),
            g2_main,
            ..Default::default()
        };
        Firmware::of(&config)
    };

    let running = of(None);
    assert_eq!(running.lens_version().as_deref(), Some("2.2.3.4"));
    assert_eq!(running.r1, None);
    assert_eq!(
        of(file("same.bin", &main)).lens_version().as_deref(),
        Some("2.2.3.4"),
        "the bundle's own main image"
    );
    let replaced = of(file("other.bin", &other));
    assert_eq!(replaced.lens_version(), None, "a different main image");
    assert_eq!(replaced.g2.unwrap().sha256, ota::sha256_hex(&other));
    std::fs::remove_dir_all(&dir).unwrap();
}
