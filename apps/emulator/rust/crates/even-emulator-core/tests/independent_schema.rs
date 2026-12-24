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
