use even_emulator_core::proto::{Schema, decode_message, encode_message};
use serde_json::json;

fn independent_schema() -> Schema {
    Schema::from_json(include_str!("../src/wire-independent.json")).unwrap()
}

#[test]
fn auth_vector_matches_sdk_codec() {
    let schema = independent_schema();
    let payload = json!({"commandId": 4, "magicRandom": 0x65,
        "authMgr": {"secAuth": true, "phoneType": 4}});
    let encoded = encode_message(&payload, Some("DevCfgDataPackage"), &schema).unwrap();
    assert_eq!(
        encoded,
        [0x08, 0x04, 0x10, 0x65, 0x1a, 0x04, 0x08, 0x01, 0x10, 0x04]
    );
    let decoded = decode_message(&encoded, Some("DevCfgDataPackage"), &schema, true).unwrap();
    assert_eq!(decoded["authMgr"]["secAuth"], true);
    assert_eq!(decoded["authMgr"]["phoneType"]["value"], 4);
}

#[test]
fn independent_fields_preserve_zero_and_repeated_values() {
    let schema = independent_schema();
    let payload = json!({"ItemCount": 0, "ItemName": ["a", "b"]});
    let encoded = encode_message(&payload, Some("List_ItemContainerProperty"), &schema).unwrap();
    let decoded =
        decode_message(&encoded, Some("List_ItemContainerProperty"), &schema, true).unwrap();
    assert_eq!(decoded, payload);
}

#[test]
fn named_messages_outside_the_subset_fail_explicitly() {
    let schema = independent_schema();
    assert!(encode_message(&json!({"1": 1}), Some("MissingMessage"), &schema).is_err());
    assert!(decode_message(&[8, 1], Some("MissingMessage"), &schema, true).is_err());
    assert_eq!(
        decode_message(&[8, 1], None, &schema, true).unwrap()["1"],
        1
    );
}

#[test]
fn evenai_wake_mask_preserves_absence_zero_and_high_bit() {
    use even_emulator_core::g2::services::{evenai_config, evenai_config_with_wake_mask};
    let schema = independent_schema();
    let old = evenai_config(8, 0, 1, 0, 1, 30, 0);
    for mask in [None, Some(0), Some(0x8000_0000), Some(u32::MAX)] {
        let bytes = evenai_config_with_wake_mask(8, 0, 1, 0, 1, 30, 0, mask);
        assert_eq!(bytes == old, mask.is_none());
        let decoded = decode_message(&bytes, Some("EvenAIDataPackage"), &schema, true).unwrap();
        assert_eq!(
            decoded["config"]
                .get("disableVoiceWakeupDuringFeatures")
                .cloned(),
            mask.map(|n| json!(n))
        );
    }
}

#[test]
fn missing_evenai_bodies_do_not_produce_empty_envelopes() {
    use even_emulator_core::g2::services::{evenai_ask, evenai_vad};
    use even_emulator_core::proto::schema;
    if !schema().messages.contains_key("EvenAIAskInfo") {
        assert!(evenai_ask(1, 2, "hello", 1, 1, 0, 0, 1, 1, 0).is_empty());
    }
    if !schema().messages.contains_key("EvenAIVADInfo") {
        assert!(evenai_vad(1, 1, 2, 0).is_empty());
    }
}

#[test]
fn embedded_role_time_and_repeated_text_use_sdk_tags() {
    let schema = independent_schema();
    for (name, payload, bytes) in [
        (
            "DevCfgDataPackage",
            json!({"roleChange": {"asCmdRole": 1}}),
            vec![0x22, 2, 8, 1],
        ),
        (
            "DevCfgDataPackage",
            json!({"timeSync": {"timestamp": 128, "timezone": 0}}),
            vec![0x82, 8, 5, 8, 0x80, 1, 0x10, 0],
        ),
        (
            "evenhub_main_msg_ctx",
            json!({"CreateMessage": {"TextObject": [{"Content": "\u{d55c}"}, {"Content": "B"}]}}),
            vec![
                0x1a, 12, 0x1a, 5, 0x62, 3, 0xed, 0x95, 0x9c, 0x1a, 3, 0x62, 1, 66,
            ],
        ),
    ] {
        assert_eq!(
            encode_message(&payload, Some(name), &schema).unwrap(),
            bytes
        );
        assert_eq!(
            decode_message(&bytes, Some(name), &schema, true).unwrap(),
            payload
        );
    }
}

#[test]
fn unavailable_page_children_never_create_partial_pages() {
    use even_emulator_core::g2::services::*;
    if std::env::var_os("ODD_EMULATOR_WIRE_SCHEMA").is_some() {
        return;
    }
    let children = json!([{"name": "entry"}]);
    assert!(evenhub_create_menu_page("title", &children, 10000, 0, 1).is_empty());
    assert!(evenhub_create_image_page("title", &children, 10000, 0, 1).is_err());
    assert!(evenhub_create_list_page("title", &children, None, 1, 0, 10000).is_empty());
    assert!(!evenhub_create_page("title", "body", 1, 0, 10000).is_empty());
}
