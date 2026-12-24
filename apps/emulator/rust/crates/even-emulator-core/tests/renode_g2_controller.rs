use even_emulator_core::backend::renode::g2::G2ExecutorAdapter;
use even_emulator_core::g2::{frame, ota};
use even_emulator_core::util::{create_private_temp_dir, hex_to_bytes};

use serde_json::json;

mod common;

const AUTH: &str = "080410651a0408011004";
/// Dominant hand 1 with a ring address, which makes this lens look for the ring 8 s later.
const DOMINANT_HAND: &str = "080110321a0c5a0a08011206010200764502";

struct Glasses(G2ExecutorAdapter);

impl common::WaitSession for Glasses {
    fn advance_ms(&mut self, ms: i64) -> even_emulator_core::errors::Result<()> {
        self.0.advance(ms)?;
        self.0.pump_wire_out()
    }
}

fn write(glasses: &mut Glasses, service: u8, sequence: u8, payload: &str) {
    let payload = hex_to_bytes(&payload.replace(' ', "")).unwrap();
    let bytes = frame::encode_single(&payload, service, 0x20, 247, sequence, 1, 2).unwrap();
    glasses.0.write_wire("g2_r", &bytes).unwrap();
}

fn authorize(glasses: &mut Glasses, sequence: u8) {
    write(glasses, 0x80, sequence, AUTH);
    common::wait_until(glasses, "phone authorization", 10_000, 100, |glasses| {
        glasses.0.snapshot()["auth"] == true
    });
}

fn with_glasses(label: &str, check: impl FnOnce(&mut Glasses)) {
    with_lenses(label, false, check);
}

fn with_lenses(label: &str, both: bool, check: impl FnOnce(&mut Glasses)) {
    let Some(mut config) = common::g2_config(label) else {
        return;
    };
    config.g2_dual_firmware = both;
    let renode = config.find_renode().unwrap();
    let dir = create_private_temp_dir("g2-controller").unwrap();
    let mut glasses = Glasses(G2ExecutorAdapter::new(&config, &renode, &dir).unwrap());
    glasses.0.start().unwrap();
    check(&mut glasses);
    glasses.0.stop();
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn a_ring_out_of_reach_leaves_the_phone_connected() {
    with_glasses("G2 ring search", |glasses| {
        authorize(glasses, 1);
        write(glasses, 0x09, 2, DOMINANT_HAND);
        common::wait_until(
            glasses,
            "the end of a ring search",
            40_000,
            500,
            |glasses| {
                glasses.0.snapshot()["executor"]["uart_tail"]
                    .as_str()
                    .is_some_and(|log| log.contains("Ring connect attempt failed"))
            },
        );
        assert_eq!(glasses.0.snapshot()["connected"], true);
        let answered = glasses.0.snapshot()["executor"]["uart_tail"].to_string();
        assert!(!answered.contains("cancel-close lost"), "{answered}");
        let before = glasses.0.events.len();
        write(glasses, 0x80, 3, AUTH);
        common::wait_until(
            glasses,
            "an answer after the search",
            10_000,
            100,
            |glasses| {
                glasses.0.events[before..]
                    .iter()
                    .any(|event| event.kind == "wire_out")
            },
        );
    });
}

#[test]
fn a_controller_reset_ends_the_phone_link() {
    with_glasses("G2 controller reset", |glasses| {
        authorize(glasses, 1);
        // Hardware Error: the firmware answers it with a reset of the controller.
        glasses
            .0
            .runner
            .hci_inject(&[0x04, 0x10, 0x01, 0x01])
            .unwrap();
        common::wait_until(
            glasses,
            "the end of the phone link",
            10_000,
            100,
            |glasses| {
                glasses
                    .0
                    .events
                    .iter()
                    .any(|event| event.kind == "phone_link_down")
            },
        );
        assert_eq!(glasses.0.snapshot()["connected"], false);
        assert_eq!(glasses.0.snapshot()["auth"], false);
        authorize(glasses, 2);
        assert_eq!(glasses.0.snapshot()["connected"], true);
    });
}

fn answered_on(glasses: &Glasses, since: usize, channel: &str) -> bool {
    glasses.0.events[since..]
        .iter()
        .any(|event| event.kind == "wire_out" && event.data["channel"] == channel)
}

#[test]
fn a_phone_that_leaves_during_an_update_frees_both_lenses() {
    with_lenses("G2 update left halfway", true, |glasses| {
        let bundle = std::fs::read(common::g2_bundle()).unwrap();
        let image = ota::parse_bundle_typed(&bundle).unwrap();
        let part = &image.components[0];
        authorize(glasses, 1);
        for (what, frames) in [
            ("begin", ota::ota_begin(1)),
            ("header", ota::ota_file_check(&part.header, 2).unwrap()),
            (
                "block",
                ota::ota_block(&part.payload[..ota::OTA_BLOCK_BYTES], 3),
            ),
        ] {
            let before = glasses.0.events.len();
            glasses.0.write_wire("g2_l_ota", &frames.concat()).unwrap();
            common::wait_until(glasses, what, 20_000, 100, |glasses| {
                answered_on(glasses, before, "g2_l_ota")
            });
        }
        common::wait_until(
            glasses,
            "the update to reach the right lens",
            10_000,
            100,
            |glasses| {
                glasses.0.snapshot()["executor"]["uart_tail"]
                    .as_str()
                    .is_some_and(|log| log.contains("OTA status msg: from peer = 1"))
            },
        );
        assert_eq!(glasses.0.readings()["ota"]["active"], true);
        glasses.0.inject("phone_disconnected", &json!({})).unwrap();
        assert_eq!(glasses.0.snapshot()["connected"], false);
        assert_eq!(glasses.0.readings()["ota"]["active"], false);

        let before = glasses.0.events.len();
        write(glasses, 0x80, 4, AUTH);
        common::wait_until(
            glasses,
            "an answer after the update stopped",
            10_000,
            100,
            |glasses| answered_on(glasses, before, "g2_r"),
        );
    });
}

#[test]
fn a_lens_the_phone_left_connects_again_beside_the_other() {
    with_lenses("G2 one lens leaves", true, |glasses| {
        authorize(glasses, 1);
        for (sequence, lens) in [(2, "g2_l"), (3, "g2_r")] {
            glasses
                .0
                .inject("phone_disconnected", &json!({"lens": lens}))
                .unwrap();
            assert_eq!(
                glasses.0.snapshot()["connected"],
                true,
                "the other lens stays"
            );
            let before = glasses.0.events.len();
            let payload = hex_to_bytes(AUTH).unwrap();
            let bytes = frame::encode_single(&payload, 0x80, 0x20, 247, sequence, 1, 2).unwrap();
            glasses.0.write_wire(lens, &bytes).unwrap();
            common::wait_until(glasses, lens, 10_000, 100, |glasses| {
                answered_on(glasses, before, lens)
            });
        }
    });
}
