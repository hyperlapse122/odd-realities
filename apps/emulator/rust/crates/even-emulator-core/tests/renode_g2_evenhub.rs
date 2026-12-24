//! An EvenHub page from the phone reaches the original G2 firmware and draws on the lens.
//!
//! The app sends EvenHub with flags bit 0x20 (sync both lenses). The master firmware forwards
//! such a message to the slave lens over UART0 and decodes it only after the slave answers,
//! which the board model does. MagicRandom must stay in 1..=255: the firmware decodes it into
//! one byte and rejects larger values with "integer too large".
//! Skips cleanly when Renode or the shipped bundle is missing, unless EVEN_REQUIRE_RENODE=1.

use even_emulator_core::backend::renode::G2ExecutorAdapter;
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::crc::crc16_modbus;
use even_emulator_core::g2::frame as fr;
use even_emulator_core::g2::services;
use even_emulator_core::proto::{encode_message, schema};
use even_emulator_core::session::EmulatorSession;
use even_emulator_core::util::{create_private_temp_dir, hex_to_bytes};
use serde_json::json;

mod common;

const SYNC_BOTH: u64 = 0x20;
const EVENHUB_SID: u8 = 0xE0;
const LENS_W: usize = 576;
/// The text container the test page asks for: x, y, width, height.
const CONTAINER: (usize, usize, usize, usize) = (12, 12, 280, 80);

/// Lit pixels of a 576x288 4bpp frame inside and outside `rect`.
fn lit_pixels_by_region(fb4: &[u8], rect: (usize, usize, usize, usize)) -> (usize, usize) {
    let (rx, ry, rw, rh) = rect;
    let mut counts = (0, 0);
    for (i, byte) in fb4.iter().enumerate() {
        for (half, level) in [byte >> 4, byte & 0x0f].into_iter().enumerate() {
            if level == 0 {
                continue;
            }
            let (x, y) = ((i * 2 + half) % LENS_W, (i * 2 + half) / LENS_W);
            if (rx..rx + rw).contains(&x) && (ry..ry + rh).contains(&y) {
                counts.0 += 1;
            } else {
                counts.1 += 1;
            }
        }
    }
    counts
}

/// Boots the firmware and authenticates the phone, or returns None when the test must skip.
fn start_authed_session(label: &str) -> Option<EmulatorSession> {
    let bundle = common::g2_bundle_fixture(label)?;
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    if cfg.find_renode().is_none() {
        common::skip_or_fail(format!("{label}: renode executable not found"));
        return None;
    }
    let mut session = EmulatorSession::new(cfg).expect("create Renode session");
    session.start().expect("start G2 Renode backend");
    authenticate(&mut session);
    Some(session)
}

fn authenticate(session: &mut EmulatorSession) {
    session
        .g2_send(
            &json!("0x80"),
            Some("080410651a0408011004"),
            0,
            None,
            247,
            "g2_r",
        )
        .expect("DevCfg auth");
    common::wait_until(session, "G2 DevCfg auth reply", 1000, 50, |s| {
        s.status()["g2"]["auth"] == true
    });
}

/// Sends an EvenHub CreateMessage with one text container per entry of `contents`, stacked
/// down from `CONTAINER`, synced to both lenses. Returns the EvenHub payloads the firmware
/// sent back.
fn create_page(session: &mut EmulatorSession, magic: u8, contents: &[&str]) -> Vec<Vec<u8>> {
    let seq = session.last_event_seq();
    let texts: Vec<_> = contents
        .iter()
        .enumerate()
        .map(|(i, content)| {
            json!({
                "ContainerID": i + 1,
                "ContainerName": format!("text{}", i + 1),
                "IsEventCapture": u8::from(i == 0),
                "Content": content,
                "XPosition": CONTAINER.0,
                "YPosition": CONTAINER.1 + i * CONTAINER.3,
                "Width": CONTAINER.2,
                "Height": CONTAINER.3
            })
        })
        .collect();
    let fields = json!({
        "Cmd": 0,
        "MagicRandom": magic,
        "CreateMessage": {
            "ContainerTotalNum": contents.len(),
            "TextObject": texts,
            "widgetId": 10000
        }
    });
    session
        .g2_message(
            "evenhub_main_msg_ctx",
            &fields,
            Some(&json!("0xE0")),
            SYNC_BOTH,
            None,
            247,
            "g2_r",
        )
        .expect("send EvenHub CreateMessage");
    common::wait_until(session, "G2 EvenHub CREATE_PAGE_ACK", 3000, 50, |s| {
        s.events_since(seq, Some("g2"), 100_000)
            .iter()
            .filter(|e| e["kind"] == "wire_out")
            .filter_map(|e| hex_to_bytes(e["data"]["hex"].as_str()?).ok())
            .filter_map(|raw| fr::parse_frame(&raw).ok())
            .filter(|f| f.sid == EVENHUB_SID)
            .any(|f| f.payload.starts_with(&[0x08, 0x01, 0x10, magic]))
    });
    session
        .events_since(seq, Some("g2"), 100_000)
        .iter()
        .filter(|e| e["kind"] == "wire_out")
        .filter_map(|e| hex_to_bytes(e["data"]["hex"].as_str()?).ok())
        .filter_map(|raw| fr::parse_frame(&raw).ok())
        .filter(|f| f.sid == EVENHUB_SID)
        .map(|f| f.payload)
        .collect()
}

const IMAGE: (usize, usize) = (288, 128);

/// Gray level of the test image. No two columns or rows of blocks look alike, so a stretched,
/// shifted or missing part shows.
fn image_level(x: usize, y: usize) -> u8 {
    (1 + (x / 24 + 5 * (y / 32)) % 15) as u8
}

/// A 4bpp BMP of `image_level` with a gray palette, rows bottom up.
fn image_bmp() -> Vec<u8> {
    let (width, height) = IMAGE;
    let pixels = 14 + 40 + 64;
    let size = pixels + width / 2 * height;
    let mut bmp = b"BM".to_vec();
    for value in [size as u32, 0, pixels as u32, 40, width as u32, height as u32] {
        bmp.extend(value.to_le_bytes());
    }
    bmp.extend([1, 0, 4, 0]);
    for value in [0, (size - pixels) as u32, 0, 0, 16, 0] {
        bmp.extend(value.to_le_bytes());
    }
    for level in 0..16u8 {
        bmp.extend([level * 17, level * 17, level * 17, 0]);
    }
    for y in (0..height).rev() {
        for x in (0..width).step_by(2) {
            bmp.push(image_level(x, y) << 4 | image_level(x + 1, y));
        }
    }
    bmp
}

/// Sends one EvenHub message and waits for the reply that repeats its magic.
fn send_evenhub(session: &mut EmulatorSession, magic: u8, payload: &[u8]) {
    let seq = session.last_event_seq();
    let hex: String = payload.iter().map(|b| format!("{b:02x}")).collect();
    session
        .g2_send(&json!("0xE0"), Some(&hex), SYNC_BOTH, None, 247, "g2_r")
        .expect("send EvenHub message");
    common::wait_until(session, "the EvenHub reply", 5000, 50, |s| {
        s.events_since(seq, Some("g2"), 100_000)
            .iter()
            .filter(|e| e["kind"] == "wire_out")
            .filter_map(|e| hex_to_bytes(e["data"]["hex"].as_str()?).ok())
            .filter_map(|raw| fr::parse_frame(&raw).ok())
            .any(|f| f.sid == EVENHUB_SID && f.payload.get(2..4) == Some(&[0x10, magic]))
    });
}

/// Draws the test image at `at` and checks every pixel of it on the lens.
fn draw_image(session: &mut EmulatorSession, at: (usize, usize)) {
    let page = services::evenhub_create_image_page(
        "Image",
        &json!([{"x": at.0, "y": at.1, "width": IMAGE.0, "height": IMAGE.1, "id": 10, "name": "img0"}]),
        10000,
        1,
        21,
    )
    .expect("image page");
    send_evenhub(session, 21, &page);
    let bmp = image_bmp();
    for (i, part) in bmp.chunks(4096).enumerate() {
        let magic = 22 + i as u8;
        let update = services::evenhub_image_raw_data(
            i64::from(magic),
            10,
            "img0",
            2,
            bmp.len() as i64,
            0,
            i as i64,
            part.len() as i64,
            part,
        );
        send_evenhub(session, magic, &update);
    }
    session.advance(1000).expect("draw the image");
    let lens = session.screenshot_4bpp("g2").expect("lens");
    let wrong = (0..IMAGE.1)
        .flat_map(|y| (0..IMAGE.0).map(move |x| (x, y)))
        .filter(|&(x, y)| {
            let i = (at.1 + y) * LENS_W + at.0 + x;
            let level = if i % 2 == 0 { lens[i / 2] >> 4 } else { lens[i / 2] & 0x0f };
            level != image_level(x, y)
        })
        .count();
    assert_eq!(wrong, 0, "pixels that differ from the image the phone sent");
}

/// CREATE_PAGE_ACK: Cmd=1, MagicRandom echoed.
fn has_create_ack(acks: &[Vec<u8>], magic: u8) -> bool {
    acks.iter()
        .any(|p| p.starts_with(&[0x08, 0x01, 0x10, magic]))
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_evenhub_pages_are_acked_and_drawn() {
    let Some(mut session) = start_authed_session("G2 EvenHub Renode suite") else {
        return;
    };
    let before = session.screenshot_4bpp("g2").expect("lens before");
    let magic = 7;
    let acks = create_page(&mut session, magic, &["hello from the phone"]);
    assert!(
        has_create_ack(&acks, magic),
        "no EvenHub CREATE_PAGE_ACK for magic {magic}: {acks:02x?}"
    );
    common::wait_until(&mut session, "G2 EvenHub page text reaches the lens", 2000, 50, |s| {
        let frame = s.screenshot_4bpp("g2").expect("lens");
        lit_pixels_by_region(&frame, CONTAINER).0 > 0
    });
    let first = session.frame_since("g2", 0).expect("lens after");
    let after = first.fb4.clone().expect("pixels on the first read");
    let again = session.frame_since("g2", first.seq).expect("second read");
    assert_eq!(
        (again.seq, again.fb4),
        (first.seq, None),
        "no advance, no change"
    );
    assert_ne!(
        before, after,
        "the EvenHub page should replace the dashboard"
    );
    let (inside, outside) = lit_pixels_by_region(&after, CONTAINER);
    assert!(inside > 0, "the page's text container is empty");
    assert_eq!(
        outside, 0,
        "the lens shows more than the page's one text container"
    );

    session.reset(Some("g2")).expect("reset G2");
    authenticate(&mut session);

    let magic = 9;
    let line = "the quick brown fox jumps over the lazy dog ".repeat(7);
    let contents = [line.as_str(); 4];
    assert!(contents.iter().map(|c| c.len()).sum::<usize>() > 1024);
    let acks = create_page(&mut session, magic, &contents);
    assert!(
        has_create_ack(&acks, magic),
        "no EvenHub CREATE_PAGE_ACK for a page of four {}-byte texts: {acks:02x?}",
        line.len()
    );

    session.reset(Some("g2")).expect("reset G2");
    authenticate(&mut session);
    draw_image(&mut session, (288, 160));
    session.stop();
}

const UART0_DR: u64 = 0x4003_9000;

/// TinyFrame header bytes that pass the header CRC but announce `len` payload bytes.
fn tinyframe_header(len: u16) -> Vec<u8> {
    let mut head = vec![0x01, 0x80, 0x00];
    head.extend_from_slice(&len.to_be_bytes());
    head.extend_from_slice(&[0x00, 0x00]);
    let crc = crc16_modbus(&head, 0);
    head.extend_from_slice(&crc.to_be_bytes());
    head
}

/// A UART0 byte run can match a TinyFrame header by chance. The firmware never syncs more than
/// 0x2800 bytes in one frame, so the slave-lens model must not wait for a longer one and hold
/// back the acks of the real sync frames behind it.
#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_sync_acks_survive_a_false_header() {
    let label = "G2 sync false header Renode test";
    let Some(bundle) = common::g2_bundle_fixture(label) else {
        return;
    };
    let cfg = EmulatorConfig {
        g2_bundle: Some(bundle),
        g2_delay_patch: true,
        ..Default::default()
    };
    let Some(renode) = cfg.find_renode() else {
        common::skip_or_fail(format!("{label}: renode executable not found"));
        return;
    };
    let tmp = create_private_temp_dir("even-g2-sync-header").expect("temp dir");
    let mut adapter = G2ExecutorAdapter::new(&cfg, &renode, &tmp).expect("create G2 executor");
    adapter.start().expect("start G2 Renode firmware");
    let auth = hex_to_bytes("080410651a0408011004").expect("auth payload");
    for raw in fr::encode_frame(&auth, 0x80, 0, 247, 0, 1, 2) {
        adapter.send_wire("g2_r", &raw).expect("DevCfg auth");
    }
    adapter.advance(300).expect("advance after auth");

    for byte in tinyframe_header(0x2801) {
        adapter
            .runner
            .write_u32(UART0_DR, u32::from(byte))
            .expect("transmit on UART0");
    }

    let magic = 11;
    let fields = json!({
        "Cmd": 0,
        "MagicRandom": magic,
        "CreateMessage": {
            "ContainerTotalNum": 1,
            "TextObject": [{
                "ContainerID": 1,
                "ContainerName": "text1",
                "IsEventCapture": 1,
                "Content": "after a false header",
                "XPosition": CONTAINER.0,
                "YPosition": CONTAINER.1,
                "Width": CONTAINER.2,
                "Height": CONTAINER.3
            }],
            "widgetId": 10000
        }
    });
    let page = encode_message(&fields, Some("evenhub_main_msg_ctx"), schema()).expect("page");
    let mut replies = Vec::new();
    for raw in fr::encode_frame(&page, EVENHUB_SID, SYNC_BOTH as u8, 247, 0, 1, 2) {
        let out = adapter.send_wire("g2_r", &raw).expect("send EvenHub page");
        replies.extend(out.into_iter().map(|(_, data)| data));
    }
    adapter.advance(1500).expect("advance for the page");
    replies.extend(
        adapter
            .drain_events()
            .into_iter()
            .filter(|e| e.kind == "wire_out")
            .filter_map(|e| hex_to_bytes(e.data["hex"].as_str()?).ok()),
    );
    adapter.stop();
    let _ = std::fs::remove_dir_all(&tmp);

    let acks: Vec<_> = replies
        .iter()
        .filter_map(|raw| fr::parse_frame(raw).ok())
        .filter(|f| f.sid == EVENHUB_SID)
        .map(|f| f.payload)
        .collect();
    assert!(
        has_create_ack(&acks, magic),
        "no EvenHub CREATE_PAGE_ACK after a false sync header: {acks:02x?}"
    );
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn cjk_glyphs_reach_the_firmware_framebuffer() {
    let Some(mut session) = start_authed_session("G2 Fusion Pixel") else {
        return;
    };
    let acks = create_page(&mut session, 7, &["Sample \u{d14c}\u{c2a4}\u{d2b8} 日本語 中文"]);
    assert!(has_create_ack(&acks, 7));
    common::wait_until(&mut session, "CJK glyphs", 2000, 50, |s| {
        let frame = s.screenshot_4bpp("g2").unwrap();
        lit_pixels_by_region(&frame, (193, 24, 12, 12)).0 > 0
            && lit_pixels_by_region(&frame, CONTAINER).1 == 0
    });
    let fb = session.screenshot_4bpp("g2").unwrap();
    let ink_bounds = |x, width| {
        let mut rows = (12..60).filter(|&y| lit_pixels_by_region(&fb, (x, y, width, 1)).0 > 0);
        let top = rows.next().expect("visible glyph");
        (top, rows.next_back().unwrap_or(top))
    };
    let (cap_top, cap_bottom) = ink_bounds(12, 10);
    for x in [81, 99, 117] {
        let (top, bottom) = ink_bounds(x, 18);
        assert!(top.abs_diff(cap_top) <= 1 && bottom.abs_diff(cap_bottom) <= 1,
            "Hangul at {x}: {top}..{bottom}, Latin S: {cap_top}..{cap_bottom}");
    }
    let row = |x: usize, y: usize, width: usize| -> u32 {
        (x..x + width).fold(0, |bits, col| {
            let byte = fb[(y * LENS_W + col) / 2];
            let pixel = if col % 2 == 0 { byte >> 4 } else { byte & 15 };
            bits * 2 + u32::from(pixel != 0)
        })
    };
    for (x, first, middle) in [
        (81, 0x3fcd8, 0x307d8),
        (99, 0x00600, 0x06030),
        (117, 0x1fff8, 0x18000),
    ] {
        assert_eq!((row(x, 18, 18), row(x, 26, 18)), (first, middle), "Hangul at x={x}");
    }
    for (x, first, middle) in [
        (140, 0x7fc, 0x7fc),
        (152, 0x040, 0x150),
        (164, 0x6fe, 0x1fe),
        (181, 0x040, 0x842),
        (193, 0x040, 0x110),
    ] {
        assert_eq!((row(x, 25, 12), row(x, 30, 12)), (first, middle), "glyph at x={x}");
    }
}
