use even_emulator_core::firmware::sha256_hex;
use even_emulator_core::g2::services;
use even_emulator_core::render::{LENS_H, LENS_W};
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};

mod common;

const AUTH_SID: u8 = 0x80;
const PAGE_SID: u8 = 0xe0;
const AUTH_MAGIC: u8 = 101;
const PAGE_MAGIC: u8 = 7;
// Packed 576×288 A4 pixels after the page draw on G2 firmware 2.5.0.14.
const PAGE_FRAME_SHA256: &str = "9429b3370747221ab7fa824814c9fd425bf071c2614998dbd78ffdca868fea05";

fn run_phone_commands(session: &EmulatorSession) -> (Value, Value) {
    let since = session.last_event_seq();
    session
        .g2_message(
            "DevCfgDataPackage",
            &json!({
                "commandId": 4,
                "magicRandom": AUTH_MAGIC,
                "authMgr": {"secAuth": true, "phoneType": 4}
            }),
            Some(&json!(AUTH_SID)),
            0,
            None,
            247,
            "g2_r",
        )
        .expect("send auth request");
    let auth = common::wait_for_g2_reply(
        session,
        since,
        "DevCfg auth reply",
        AUTH_SID,
        services::parse_devcfg,
        |reply| reply["command_id"] == 4 && reply["magic"] == AUTH_MAGIC,
    );

    let since = session.last_event_seq();
    session
        .g2_message(
            "evenhub_main_msg_ctx",
            &json!({
                "Cmd": 0,
                "MagicRandom": PAGE_MAGIC,
                "CreateMessage": {
                    "ContainerTotalNum": 1,
                    "TextObject": [{
                        "ContainerID": 1,
                        "ContainerName": "main",
                        "IsEventCapture": 1,
                        "Content": "Even Emulator",
                        "XPosition": 12,
                        "YPosition": 12,
                        "Width": 280,
                        "Height": 80
                    }],
                    "widgetId": 10000
                }
            }),
            Some(&json!(PAGE_SID)),
            0x20,
            None,
            247,
            "g2_r",
        )
        .expect("send synced EvenHub page");
    let page = common::wait_for_g2_reply(
        session,
        since,
        "EvenHub CREATE_PAGE_ACK",
        PAGE_SID,
        services::parse_evenhub,
        |reply| reply["cmd"] == 1 && reply["magic"] == PAGE_MAGIC,
    );
    (auth, page)
}

#[test]
#[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
fn g2_phone_commands_reach_the_firmware_framebuffer() {
    let label = "G2 phone commands";
    let Some(config) = common::g2_config(label) else {
        return;
    };
    let mut firmware = common::started(config);

    let boot = firmware.frame_since("g2", 0).expect("capture boot frame");
    assert!(boot.seq > 0, "firmware did not draw a boot frame");
    let (firmware_auth, firmware_page) = run_phone_commands(&firmware);
    // Firmware omits the request fields phoneType and secAuth in its auth reply.
    assert_eq!(firmware_auth["auth_mgr"]["result"], 0, "auth was rejected");
    assert_eq!(
        firmware_page,
        json!({
            "cmd": 1,
            "command": "CREATE_PAGE_ACK",
            "is_success": true,
            "magic": PAGE_MAGIC,
            "response_error": 0,
            "response_field": 4
        }),
        "EvenHub create ACK changed"
    );

    common::wait_until(&mut firmware, "EvenHub page pixels", 2_000, 50, |session| {
        session.frame_seq("g2").expect("read frame counter") > boot.seq
    });
    firmware.advance_ms(300).expect("settle EvenHub drawing");
    let snapshot = firmware.snapshot();
    let capture = &snapshot["g2"]["executor"]["capture"];
    assert_eq!(capture["source"], "framebuffer", "G2 capture: {capture}");
    let frame = firmware
        .screenshot_4bpp("g2")
        .expect("capture EvenHub page");
    assert_eq!(frame.len(), LENS_W * LENS_H / 2);
    assert_eq!(
        sha256_hex(&frame),
        PAGE_FRAME_SHA256,
        "G2 {} firmware EvenHub page changed",
        common::G2_VERSION
    );
    firmware.stop();
}
