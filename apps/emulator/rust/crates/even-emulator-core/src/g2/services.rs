//! G2 service catalog, semantic protobuf builders/parsers and generic codec.
//!
//! Port of `even_emulator/g2/services.py`. Every Even service package shares
//! the shape `{1: commandId, 2: magicRandom, <service fields>}`. Builders and
//! parsers use the schema-driven codec in `crate::proto`; decoded binary
//! fields use the crate convention of JSON arrays of byte values.

use crate::errors::{EmulatorError, Result};
use crate::proto::{decode_message, encode_message, schema};
use crate::util::{bytes_to_json, json_bool, json_i64, json_str, value_bytes};
use serde_json::{Map, Value, json};

// ---- generic helpers -------------------------------------------------------

fn txt_value(value: Option<&Value>) -> String {
    match value {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(Value::Array(_)) => {
            let b = value_bytes(value.unwrap()).unwrap_or_default();
            String::from_utf8_lossy(&b).into_owned()
        }
        Some(other) => other.to_string(),
    }
}

fn txt(value: &Value, key: &str) -> String {
    txt_value(value.get(key))
}

fn pick<'a>(value: &'a Value, keys: &[&str]) -> Option<&'a Value> {
    for key in keys {
        if let Some(v) = value.get(*key) {
            if !v.is_null() {
                return Some(v);
            }
        }
    }
    None
}

fn pick_i(value: &Value, keys: &[&str], default: i64) -> i64 {
    pick(value, keys)
        .and_then(|v| json_i64(v).or_else(|| v.as_f64().map(|f| f as i64)))
        .unwrap_or(default)
}

fn pick_f(value: &Value, keys: &[&str], default: f64) -> f64 {
    pick(value, keys)
        .and_then(|v| {
            v.as_f64()
                .or_else(|| json_i64(v).map(|n| n as f64))
                .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
        })
        .unwrap_or(default)
}

fn pick_bool(value: &Value, keys: &[&str], default: bool) -> bool {
    pick(value, keys)
        .map(|v| json_bool(v, default))
        .unwrap_or(default)
}

fn pick_str(value: &Value, keys: &[&str], default: &str) -> String {
    pick(value, keys)
        .map(|v| json_str(v, default))
        .unwrap_or_else(|| default.to_string())
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_f64().map(|f| f != 0.0).unwrap_or(false),
        Value::String(s) => !s.is_empty(),
        Value::Array(a) => !a.is_empty(),
        Value::Object(m) => !m.is_empty(),
    }
}

fn unwrap_value(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            if map.len() == 2 && map.contains_key("value") && map.contains_key("name") {
                return map.get("value").cloned().unwrap_or(Value::Null);
            }
            let mut out = Map::new();
            for (k, v) in map {
                out.insert(k, unwrap_value(v));
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(unwrap_value).collect()),
        other => other,
    }
}

fn enc_msg(message: &str, fields: Value) -> Vec<u8> {
    encode_message(&fields, Some(message), schema()).unwrap_or_default()
}

fn bytes_val(data: &[u8]) -> Value {
    bytes_to_json(data)
}

fn num_obj(entries: Vec<(u32, Value)>) -> Value {
    let mut map = Map::new();
    for (k, v) in entries {
        if !v.is_null() {
            map.insert(k.to_string(), v);
        }
    }
    Value::Object(map)
}

/// Build a service package (`_pkg`), masking magic to one byte.
fn pkg(
    message: &str,
    command_id: i64,
    magic: i64,
    body_field: Option<u32>,
    body: Option<Vec<u8>>,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".to_string(), json!(command_id));
    fields.insert("2".to_string(), json!(magic & 0xFF));
    if let (Some(tag), Some(body)) = (body_field, body) {
        if message == "evenhub_main_msg_ctx" && body.is_empty()
            && schema().messages.get(message).and_then(|m| m.field_by_tag(tag)).is_none()
        {
            return Vec::new();
        }
        fields.insert(tag.to_string(), bytes_val(&body));
    }
    enc_msg(message, Value::Object(fields))
}

fn decode_or_empty(message: &str, payload: &[u8]) -> Value {
    decode_any(message, payload).unwrap_or_else(|_| json!({}))
}

fn insert_extra(map: &mut Map<String, Value>, extra: Option<&Value>) {
    if let Some(Value::Object(extra_map)) = extra {
        for (k, v) in extra_map {
            map.insert(k.clone(), v.clone());
        }
    }
}

// ---- catalog ---------------------------------------------------------------

pub const COMMANDS_DEVCFG: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "CONNECT_PRO"),
    (2, "SERVICE_PRO"),
    (3, "COMMAND_PRO"),
    (4, "AUTHENTICATION"),
    (5, "PIPE_ROLE_CHANGE"),
    (6, "RING_CONNECT_INFO"),
    (7, "BLE_CONNECT_PARAM"),
    (8, "DISCONNECT_INFO"),
    (9, "UNPAIR_INFO"),
    (10, "COMMAND_EXCEPTION"),
    (11, "SET_DEVICE_INFO"),
    (12, "GET_DEVICE_INFO"),
    (13, "RESTORE_TO_FACTORY_SETTINGS"),
    (14, "BASE_CONNECT_HEART_BEAT"),
    (15, "QUICK_RESTART"),
    (128, "TIME_SYNC"),
    (129, "AUD_CONTROL"),
    (130, "HEARTBEAT_CFG_SET"),
    (131, "HEARTBEAT_CFG_GET"),
    (132, "HEARTBEAT_REPORT"),
    (255, "COMMAND_ERROR"),
];

pub const COMMANDS_G2SETTING: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "DEVICE_RECEIVE_INFO"),
    (2, "DEVICE_RECEIVE_REQUEST"),
    (3, "DEVICE_SEND_TO_APP"),
    (4, "DEVICE_RESPOND_TO_APP"),
    (5, "APP_RESPOND_TO_DEVICE"),
];

pub const COMMANDS_EVENHUB: &[(u8, &str)] = &[
    (0, "CREATE_PAGE"),
    (1, "CREATE_PAGE_ACK"),
    (2, "DEVICE_EVENT"),
    (3, "IMAGE_RAW_DATA"),
    (4, "IMAGE_RAW_DATA_ACK"),
    (5, "TEXT_UPDATE"),
    (6, "TEXT_UPDATE_ACK"),
    (7, "REBUILD_PAGE"),
    (8, "REBUILD_PAGE_ACK"),
    (9, "SHUTDOWN"),
    (10, "SHUTDOWN_ACK"),
    (11, "PRIVATE_EVENT"),
    (12, "HEARTBEAT"),
    (13, "HEARTBEAT_ACK"),
    (14, "PRIVATE_SYSTEM_EVENT"),
    (15, "AUDIO_CTR"),
    (16, "AUDIO_CTR_ACK"),
    (17, "MENU_STARTUP_NOTIFY"),
    (18, "MENU_STARTUP_RESPONSE"),
    (19, "OPEN_IMU"),
    (20, "IMU_ACK"),
    (21, "MENU_ITEM_CLICK"),
    (22, "MENU_SUBITEM_SWITCH_REQUEST"),
    (23, "MENU_SUBITEM_SWITCH_RESPONSE"),
];

pub const COMMANDS_EVENAI: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "CTRL"),
    (2, "VAD_INFO"),
    (3, "ASK"),
    (4, "ANALYSE"),
    (5, "REPLY"),
    (6, "SKILL"),
    (7, "PROMPT"),
    (8, "EVENT"),
    (9, "HEARTBEAT"),
    (10, "CONFIG"),
    (11, "HOME"),
    (12, "HISTORY"),
    (13, "AGENT_SYNC"),
    (14, "AGENT_MENU_REQUEST"),
    (15, "AGENT_SWITCH_REQUEST"),
    (16, "AGENT_SWITCH_RESPONSE"),
    (17, "AGENT_SWITCH_INFO"),
    (161, "COMM_RSP"),
];

pub const COMMANDS_DASHBOARD: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "Dashboard_Respond"),
    (2, "Dashboard_Receive"),
    (3, "APP_Respond"),
    (4, "APP_RECEIVE"),
    (5, "REQUEST_NEWS_INFO"),
    (6, "RESPONSE_NEWS_INFO"),
    (7, "APP_REQUEST_NEWS_INFO"),
    (8, "DEV_RESPONSE_NEWS_INFO"),
    (9, "APP_SEND_NEWS_DATA"),
    (10, "DEV_RESPONSE_NEWS_DATA"),
    (11, "DEV_REQUEST_NEWS_UPGRADE"),
    (12, "DEV_NOTIFY_NEWS_EVENT"),
    (13, "APP_REQUEST_CLEAR_ALL_DATA"),
    (14, "DEV_RESPONSE_CLEAR_ALL_DATA"),
];

pub const COMMANDS_MENU: &[(u8, &str)] = &[(0, "APP_SEND_MENU_INFO"), (1, "OS_RESPONSE_MENU_INFO")];

pub const COMMANDS_NOTIFICATION: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "NOTIFICATION_CTRL"),
    (2, "NOTIFICATION_IOS"),
    (3, "NOTIFICATION_WHITELIST_CTRL"),
    (4, "NOTIFICATION_WHITELIST_CHK"),
    (161, "NOTIFICATION_COMM_RSP"),
];

pub const COMMANDS_TRANSLATE: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "TRANSLATE_CTRL"),
    (2, "TRANSLATE_RESULT"),
    (161, "TRANSLATE_NOTIFY"),
    (162, "COMM_RESP"),
    (163, "TRANSLATE_MODE_SWITCH"),
    (164, "TRANSLATE_OS_REQUEST_LANG_SWITCH"),
    (165, "TRANSLATE_APP_RESPONSE_LANG_SWITCH"),
    (255, "TRANSLATE_HEARTBEAT"),
];

pub const COMMANDS_TELEPROMPT: &[(u8, &str)] = &[
    (0, "TELEPROMPT_NONE"),
    (1, "TELEPROMPT_CONTROL"),
    (2, "TELEPROMPT_FILE_LIST"),
    (3, "TELEPROMPT_PAGE_DATA"),
    (4, "TELEPROMPT_PAGE_AI_SYNC"),
    (5, "TELEPROMPT_APP_UPDATE_GLOBAL_MODE"),
    (161, "TELEPROMPT_STATUS_NOTIFY"),
    (162, "TELEPROMPT_FILE_LIST_REQUEST"),
    (163, "TELEPROMPT_FILE_SELECT"),
    (164, "TELEPROMPT_PAGE_DATA_REQUEST"),
    (165, "TELEPROMPT_PAGE_SCROLL_SYNC"),
    (166, "TELEPROMPT_COMM_RESP"),
    (167, "TELEPROMPT_PAGE_LOAD_DONE"),
    (168, "TELEPROMPT_OS_REQUEST_MODE_SWITCH"),
    (169, "TELEPROMPT_APP_RESPONSE_MODE_SWITCH"),
    (170, "TELEPROMPT_OS_REQUEST_END_SESSION"),
    (255, "TELEPROMPT_HEART_BEAT"),
];

pub const COMMANDS_NAVIGATION: &[(u8, &str)] = &[
    (0, "APP_SEND_HEARTBEAT_CMD"),
    (1, "OS_NOTIFY_MENU_STARTUP_REQUEST_LOCATION_LIST"),
    (2, "APP_RESPONSE_LOCATION_LIST"),
    (3, "APP_RESPONSE_LOCATION_NONE"),
    (4, "OS_NOTIFY_LOCATION_SELECTED"),
    (5, "APP_REQUEST_START_UP"),
    (6, "APP_SEND_ERROR_INFO_MSG"),
    (7, "APP_SEND_BASIC_INFO"),
    (8, "APP_SNED_MINI_MAP_FILE"),
    (9, "APP_SEND_MAX_MAP_FILE"),
    (10, "APP_REQUEST_RECALCULATING_LOCATION_START"),
    (11, "APP_REQUEST_NAVIGATION_COMPLETE"),
    (12, "APP_REQUEST_EXIT"),
    (13, "OS_NOTIFY_EXIT"),
    (14, "OS_NOTIFY_REVIEW_CHANGED"),
    (15, "OS_NOTIFY_COMPASS_CHANGED"),
    (16, "OS_NOTIFY_COMPASS_CALIBRATE_STRAT"),
    (17, "OS_NOTIFY_COMPASS_CALIBRATE_COMPLETE"),
    (18, "OS_NOTIFY_REQUEST_SWITCH_TRANSPORT_METHOD"),
    (19, "APP_RESPONSE_SWITCH_TRANSPORT_METHOD"),
    (20, "OS_NOTIFY_REQUEST_END_SESSION"),
];

pub const COMMANDS_TRANSCRIBE: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "TRANSCRIBE_CTRL"),
    (2, "TRANSCRIBE_RESULT"),
    (161, "TRANSCRIBE_NOTIFY"),
    (162, "COMM_RESP"),
    (255, "TRANSCRIBE_HEARTBEAT"),
];

pub const COMMANDS_CONVERSATE: &[(u8, &str)] = &[
    (0, "CONVERSATE_NONE"),
    (1, "CONVERSATE_CONTROL"),
    (2, "CONVERSATE_PREP_NOTE_LIST_REQUEST"),
    (3, "CONVERSATE_PREP_NOTE_LIST"),
    (4, "CONVERSATE_PREP_NOTE_SELECT"),
    (5, "CONVERSATE_TAG_DATA"),
    (6, "CONVERSATE_TRANSCRIBE_DATA"),
    (7, "CONVERSATE_PREP_NOTE_PACKET"),
    (161, "CONVERSATE_STATUS_NOTIFY"),
    (162, "CONVERSATE_COMM_RESP"),
    (163, "CONVERSATE_TAG_TRACKING_DATA"),
    (164, "CONVERSATE_OS_REQUEST_INTERFACE_SWITCH"),
    (165, "CONVERSATE_APP_RESPONSE_INTERFACE_SWITCH"),
    (166, "CONVERSATE_OS_REQUEST_LANG_SWITCH"),
    (167, "CONVERSATE_APP_RESPONSE_LANG_SWITCH"),
    (168, "CONVERSATE_OS_REQUEST_END_SESSION"),
    (255, "CONVERSATE_HEART_BEAT"),
];

pub const COMMANDS_QUICKLIST: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "ITEM"),
    (2, "MULT_ITEMS"),
    (3, "EVENT"),
    (4, "FOREGROUND_CONTROL"),
    (5, "FOREGROUND_ASR_RESULT"),
    (6, "FOREGROUND_RESULT"),
    (161, "COMM_RSP"),
];

pub const COMMANDS_SYNCINFO: &[(u8, &str)] =
    &[(0, "APP_REQUEST_SYNC_INFO"), (1, "OS_NOTIFY_SYNC_INFO")];

pub const COMMANDS_HEALTH: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "SINGLE_DATA"),
    (2, "MULT_DATA"),
    (3, "SINGLE_HIGHLIGHT"),
    (4, "MULT_HIGHLIGHT"),
    (5, "SLEEP_DETAIL"),
];

pub const COMMANDS_LOGGER: &[(u8, &str)] = &[
    (0, "CONNECT_HEART_PACKET"),
    (1, "BLE_LOGGER_SWITCH_SET"),
    (2, "BLE_LOGGER_LEVEL_SET"),
    (3, "DEVICE_SEND_LOGGER_DATA"),
    (4, "REQUEST_FILE_NAME"),
    (5, "DELETE_FILE_NAME"),
    (6, "DELETE_ALL_LOGGER_FILE"),
];

pub const COMMANDS_ONBOARDING: &[(u8, &str)] = &[
    (0, "NONE_COMMAND"),
    (1, "CONFIG"),
    (2, "HEARTBEAT"),
    (3, "EVENT"),
];

pub const COMMANDS_TRACEPOINT: &[(u8, &str)] = &[
    (0, "TRACEPOINT_CONNECT_HEART_PACKET"),
    (1, "TRACEPOINT_REQUEST_FILE_NAME"),
    (2, "TRACEPOINT_DELETE_FILE_NAME"),
    (3, "TRACEPOINT_DELETE_ALL_FILE"),
];

pub const COMMANDS_NOTE: &[(u8, &str)] = &[
    (0, "NOTE_NONE"),
    (1, "NOTE_LIST_ITEM"),
    (2, "NOTE_DETAIL_META"),
    (3, "NOTE_DETAIL_PAGE"),
    (4, "NOTE_CONTROL"),
    (5, "NOTE_DRAFT_ASR_RESULT"),
    (6, "NOTE_NETWORK_STATUS"),
    (161, "NOTE_STATUS_NOTIFY"),
    (162, "NOTE_LIST_REQUEST"),
    (163, "NOTE_DETAIL_REQUEST"),
    (164, "NOTE_DETAIL_PAGE_REQUEST"),
    (165, "NOTE_PAGE_LOAD_DONE"),
    (166, "NOTE_COMM_RESP"),
    (167, "NOTE_DRAFT_CONTROL"),
    (168, "NOTE_DRAFT_VOICE_CONTROL"),
];

pub const COMMANDS_AUDIOREPORT: &[(u8, &str)] = &[
    (0, "AUDIO_REPORT_NONE"),
    (1, "AUDIO_REPORT_CONTROL"),
    (161, "AUDIO_REPORT_STATUS_NOTIFY"),
    (162, "AUDIO_REPORT_COMM_RESP"),
];

pub const COMMANDS_DASHBOARDEXT: &[(u8, &str)] = &[
    (0, "APP_REQUEST_PB_FILE_INFO"),
    (1, "OS_RESPONSE_PB_FILE_INFO"),
    (2, "APP_REQUEST_UPGRADE_PB_FILE"),
    (3, "OS_RESPONSE_UPGRADE_CMD"),
    (4, "OS_NOTIFY_PB_FILE_TRANSMIT_START"),
    (5, "APP_SEND_PB_FILE_DATA"),
    (6, "OS_RECEIVE_PB_FILE_DATA"),
    (7, "OS_NOITFY_PB_FILE_UPDATE_SUCCESS"),
    (8, "APP_UPDATE_WIDGET_CTX"),
    (9, "OS_RESPONSE_WIDGET_CTX"),
];

pub const COMMANDS_MODULECONFIG: &[(u8, &str)] = &[
    (0, "SYSTEM_GENERAL_SETTING_PACKET"),
    (1, "APP_INQUIRE_DASHBOARD_AUTO_CLOSE_VALUE"),
    (2, "APP_SET_DASHBOARD_AUTO_CLOSE_VALUE"),
];

pub const COMMANDS_TERMINAL: &[(u8, &str)] = &[
    (0, "TERMINAL_NONE"),
    (1, "TERMINAL_OPEN"),
    (2, "TERMINAL_CLOSE"),
    (3, "TERMINAL_ASR_RESULT"),
    (4, "TERMINAL_SESSION_STATE_UPDATE"),
    (5, "TERMINAL_CONTENT_UPSERT"),
    (6, "TERMINAL_QUERY"),
    (7, "TERMINAL_ERROR_MSG"),
    (8, "TERMINAL_SESSION_LIST_UPDATE"),
    (9, "TERMINAL_SESSION_SWITCH_RESULT"),
    (10, "TERMINAL_SESSION_CHANGE"),
    (11, "TERMINAL_NEW_SESSION_RESULT"),
    (12, "TERMINAL_CONTENT_SYNC"),
    (13, "TERMINAL_NEW_SESSION_START"),
    (161, "TERMINAL_START_REQUEST"),
    (162, "TERMINAL_VOICE_INPUT"),
    (163, "TERMINAL_QUERY_REPLY"),
    (164, "TERMINAL_AGENT_INTERRUPT"),
    (165, "TERMINAL_SESSION_SWITCH_REQUEST"),
    (166, "TERMINAL_NEW_SESSION_REQUEST"),
    (167, "TERMINAL_DISPLAY_STATE_NOTIFY"),
    (168, "TERMINAL_NEW_SESSION_CANCEL"),
    (169, "TERMINAL_LIST_FOCUS"),
    (170, "TERMINAL_OVERLAY_FOCUS"),
    (171, "TERMINAL_EXIT_NOTIFY"),
    (172, "TERMINAL_AGENT_FILTER_SYNC"),
    (173, "TERMINAL_AWAIT_USER_DISMISS"),
    (174, "TERMINAL_THINKING_WORD_SYNC"),
    (240, "TERMINAL_COMM_RESP"),
    (255, "TERMINAL_HEART_BEAT"),
];

pub const COMMANDS_GLASSESCASE: &[(u8, &str)] = &[(0, "NONE_COMMAND"), (1, "CASE_INFO")];
pub const COMMANDS_RINGRELAY: &[(u8, &str)] = &[(0, "NONE_COMMAND"), (1, "EVENT"), (2, "RAW_DATA")];
pub const COMMANDS_OTA: &[(u8, &str)] = &[
    (0, "BEGIN"),
    (1, "FILE_CHECK"),
    (2, "BLOCK"),
    (3, "END"),
    (4, "NOTIFY"),
];
pub const COMMANDS_EFS_SEND: &[(u8, &str)] = &[
    (0, "SEND_START"),
    (1, "SEND_DATA"),
    (2, "SEND_RESULT_CHECK"),
];
pub const COMMANDS_EFS_EXPORT: &[(u8, &str)] = &[
    (0, "EXPORT_START"),
    (1, "EXPORT_DATA"),
    (2, "EXPORT_RESULT_CHECK"),
    (3, "EXPORT_CANCEL"),
];

#[derive(Debug, Clone, Copy)]
pub struct ServiceSpec {
    pub sid: u8,
    pub name: &'static str,
    pub package: &'static str,
    pub message: &'static str,
    pub commands: &'static [(u8, &'static str)],
    pub raw: bool,
}

impl ServiceSpec {
    pub fn command_names(&self) -> Value {
        let mut map = Map::new();
        for (id, name) in self.commands {
            map.insert(id.to_string(), json!(name));
        }
        Value::Object(map)
    }

    pub fn class_name(&self) -> &'static str {
        if !self.message.is_empty() {
            self.message
        } else {
            self.package
        }
    }
}

pub const SID_NAMES: &[(u8, &str)] = &[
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

pub const SERVICE_CATALOG: &[ServiceSpec] = &[
    ServiceSpec {
        sid: 0x01,
        name: "Dashboard",
        package: "DashboardDataPackage",
        message: "DashboardDataPackage",
        commands: COMMANDS_DASHBOARD,
        raw: false,
    },
    ServiceSpec {
        sid: 0x03,
        name: "Menu",
        package: "meun_main_msg_ctx",
        message: "meun_main_msg_ctx",
        commands: COMMANDS_MENU,
        raw: false,
    },
    ServiceSpec {
        sid: 0x04,
        name: "Notification",
        package: "NotificationDataPackage",
        message: "NotificationDataPackage",
        commands: COMMANDS_NOTIFICATION,
        raw: false,
    },
    ServiceSpec {
        sid: 0x05,
        name: "Translate",
        package: "TranslateDataPackage",
        message: "TranslateDataPackage",
        commands: COMMANDS_TRANSLATE,
        raw: false,
    },
    ServiceSpec {
        sid: 0x06,
        name: "Teleprompt",
        package: "TelepromptDataPackage",
        message: "TelepromptDataPackage",
        commands: COMMANDS_TELEPROMPT,
        raw: false,
    },
    ServiceSpec {
        sid: 0x07,
        name: "EvenAI",
        package: "EvenAIDataPackage",
        message: "EvenAIDataPackage",
        commands: COMMANDS_EVENAI,
        raw: false,
    },
    ServiceSpec {
        sid: 0x08,
        name: "Navigation",
        package: "navigation_main_msg_ctx",
        message: "navigation_main_msg_ctx",
        commands: COMMANDS_NAVIGATION,
        raw: false,
    },
    ServiceSpec {
        sid: 0x09,
        name: "G2Setting",
        package: "G2SettingPackage",
        message: "G2SettingPackage",
        commands: COMMANDS_G2SETTING,
        raw: false,
    },
    ServiceSpec {
        sid: 0x0A,
        name: "Transcribe",
        package: "TranscribeDataPackage",
        message: "TranscribeDataPackage",
        commands: COMMANDS_TRANSCRIBE,
        raw: false,
    },
    ServiceSpec {
        sid: 0x0B,
        name: "Conversate",
        package: "ConversateDataPackage",
        message: "ConversateDataPackage",
        commands: COMMANDS_CONVERSATE,
        raw: false,
    },
    ServiceSpec {
        sid: 0x0C,
        name: "Quicklist",
        package: "QuicklistDataPackage",
        message: "QuicklistDataPackage",
        commands: COMMANDS_QUICKLIST,
        raw: false,
    },
    ServiceSpec {
        sid: 0x0D,
        name: "SyncInfo",
        package: "sync_info_main_msg_ctx",
        message: "sync_info_main_msg_ctx",
        commands: COMMANDS_SYNCINFO,
        raw: false,
    },
    ServiceSpec {
        sid: 0x0E,
        name: "Health",
        package: "HealthDataPackage",
        message: "HealthDataPackage",
        commands: COMMANDS_HEALTH,
        raw: false,
    },
    ServiceSpec {
        sid: 0x0F,
        name: "Logger",
        package: "logger_main_msg_ctx",
        message: "logger_main_msg_ctx",
        commands: COMMANDS_LOGGER,
        raw: false,
    },
    ServiceSpec {
        sid: 0x10,
        name: "Onboarding",
        package: "OnboardingDataPackage",
        message: "OnboardingDataPackage",
        commands: COMMANDS_ONBOARDING,
        raw: false,
    },
    ServiceSpec {
        sid: 0x11,
        name: "Tracepoint",
        package: "tracepoint_main_msg_ctx",
        message: "tracepoint_main_msg_ctx",
        commands: COMMANDS_TRACEPOINT,
        raw: false,
    },
    ServiceSpec {
        sid: 0x12,
        name: "Note",
        package: "NoteDataPackage",
        message: "NoteDataPackage",
        commands: COMMANDS_NOTE,
        raw: false,
    },
    ServiceSpec {
        sid: 0x13,
        name: "AudioReport",
        package: "AudioReportDataPackage",
        message: "AudioReportDataPackage",
        commands: COMMANDS_AUDIOREPORT,
        raw: false,
    },
    ServiceSpec {
        sid: 0x1F,
        name: "DashboardExt",
        package: "DashboardExtPackage",
        message: "DashboardExtPackage",
        commands: COMMANDS_DASHBOARDEXT,
        raw: false,
    },
    ServiceSpec {
        sid: 0x20,
        name: "ModuleConfig",
        package: "module_configure_main_msg_ctx",
        message: "module_configure_main_msg_ctx",
        commands: COMMANDS_MODULECONFIG,
        raw: false,
    },
    ServiceSpec {
        sid: 0x30,
        name: "Terminal",
        package: "TerminalDataPackage",
        message: "TerminalDataPackage",
        commands: COMMANDS_TERMINAL,
        raw: false,
    },
    ServiceSpec {
        sid: 0x80,
        name: "DevCfg",
        package: "DevCfgDataPackage",
        message: "DevCfgDataPackage",
        commands: COMMANDS_DEVCFG,
        raw: false,
    },
    ServiceSpec {
        sid: 0x81,
        name: "GlassesCase",
        package: "GlassesCaseDataPackage",
        message: "GlassesCaseDataPackage",
        commands: COMMANDS_GLASSESCASE,
        raw: false,
    },
    ServiceSpec {
        sid: 0x91,
        name: "RingRelay",
        package: "RingDataPackage",
        message: "RingDataPackage",
        commands: COMMANDS_RINGRELAY,
        raw: false,
    },
    ServiceSpec {
        sid: 0xC0,
        name: "OtaControl",
        package: "ota_transmit",
        message: "",
        commands: COMMANDS_OTA,
        raw: true,
    },
    ServiceSpec {
        sid: 0xC1,
        name: "OtaBlock",
        package: "ota_transmit",
        message: "",
        commands: COMMANDS_OTA,
        raw: true,
    },
    ServiceSpec {
        sid: 0xC2,
        name: "Ota2",
        package: "ota_transmit",
        message: "",
        commands: &[],
        raw: true,
    },
    ServiceSpec {
        sid: 0xC3,
        name: "Ota3",
        package: "ota_transmit",
        message: "",
        commands: &[],
        raw: true,
    },
    ServiceSpec {
        sid: 0xC4,
        name: "EfsCommand",
        package: "efs_transmit",
        message: "",
        commands: COMMANDS_EFS_SEND,
        raw: true,
    },
    ServiceSpec {
        sid: 0xC5,
        name: "EfsData",
        package: "efs_transmit",
        message: "",
        commands: &[],
        raw: true,
    },
    ServiceSpec {
        sid: 0xC6,
        name: "EfsExport",
        package: "efs_transmit",
        message: "",
        commands: COMMANDS_EFS_EXPORT,
        raw: true,
    },
    ServiceSpec {
        sid: 0xC7,
        name: "EfsCancel",
        package: "efs_transmit",
        message: "",
        commands: &[],
        raw: true,
    },
    ServiceSpec {
        sid: 0xE0,
        name: "EvenHub",
        package: "evenhub_main_msg_ctx",
        message: "evenhub_main_msg_ctx",
        commands: COMMANDS_EVENHUB,
        raw: false,
    },
];

pub const SERVICES: &[ServiceSpec] = SERVICE_CATALOG;

pub fn get_service(sid: u8) -> Option<&'static ServiceSpec> {
    SERVICE_CATALOG.iter().find(|spec| spec.sid == sid)
}

pub fn sid_name(sid: u8) -> Option<&'static str> {
    SID_NAMES
        .iter()
        .find(|(id, _)| *id == sid)
        .map(|(_, name)| *name)
}

pub fn message_for_sid(sid: u8) -> Option<String> {
    let spec = get_service(sid)?;
    if spec.message.is_empty() {
        Some(spec.package.to_string())
    } else {
        Some(spec.message.to_string())
    }
}

fn normalize_name(name: &str) -> String {
    name.chars()
        .filter(|c| *c != '_' && *c != '-' && !c.is_whitespace())
        .flat_map(|c| c.to_lowercase())
        .collect()
}

pub fn sid_by_name(name: &str) -> Option<u8> {
    let key = normalize_name(name);
    for (sid, sid_name) in SID_NAMES {
        if normalize_name(sid_name) == key {
            return Some(*sid);
        }
    }
    for spec in SERVICE_CATALOG {
        if normalize_name(spec.name) == key || normalize_name(spec.package) == key {
            return Some(spec.sid);
        }
    }
    None
}

pub fn sid_for_message(message: &str) -> Option<u8> {
    let key = normalize_name(message);
    for spec in SERVICE_CATALOG {
        if !spec.message.is_empty() && normalize_name(spec.message) == key {
            return Some(spec.sid);
        }
    }
    None
}

pub fn command_name(sid: u8, command_id: u8) -> Option<&'static str> {
    let spec = get_service(sid)?;
    spec.commands
        .iter()
        .find(|(id, _)| *id == command_id)
        .map(|(_, name)| *name)
}

pub fn command_value(sid: u8, name: &str) -> Option<u8> {
    let spec = get_service(sid)?;
    spec.commands
        .iter()
        .find(|(_, enum_name)| *enum_name == name)
        .map(|(value, _)| *value)
}

pub fn service_catalog_json() -> Result<Value> {
    let mut items = Vec::with_capacity(SERVICE_CATALOG.len());
    for spec in SERVICE_CATALOG {
        items.push(json!({
            "sid": spec.sid,
            "name": spec.name,
            "message": spec.message,
            "package": spec.package,
            "class_name": spec.class_name(),
            "raw": spec.raw,
            "commands": spec.command_names(),
        }));
    }
    Ok(Value::Array(items))
}

// ---- schema escape hatch ---------------------------------------------------

pub fn encode_any(message: &str, fields: Value) -> Result<Vec<u8>> {
    if schema().message(message).is_none() {
        return Err(EmulatorError::protocol(format!(
            "unknown protobuf message {message:?}"
        )));
    }
    encode_message(&fields, Some(message), schema())
}

pub fn decode_any(message: &str, data: &[u8]) -> Result<Value> {
    if schema().message(message).is_none() {
        return Err(EmulatorError::protocol(format!(
            "unknown protobuf message {message:?}"
        )));
    }
    let raw = decode_message(data, Some(message), schema(), true)?;
    Ok(unwrap_value(raw))
}

pub fn build_generic_package(
    message: &str,
    command_id: i64,
    magic: i64,
    body_field: Option<u32>,
    body: Option<&[u8]>,
    fields: Option<&Value>,
) -> Result<Vec<u8>> {
    if schema().message(message).is_none() {
        return Err(EmulatorError::protocol(format!(
            "unknown protobuf message {message:?}"
        )));
    }
    let mut data = Map::new();
    data.insert("1".to_string(), json!(command_id));
    data.insert("2".to_string(), json!(magic & 0xFF));
    if let (Some(tag), Some(body)) = (body_field, body) {
        data.insert(tag.to_string(), bytes_val(body));
    }
    insert_extra(&mut data, fields);
    encode_message(&Value::Object(data), Some(message), schema())
}

pub fn parse_generic_package(message: &str, payload: &[u8]) -> Result<Value> {
    if schema().message(message).is_none() {
        return Err(EmulatorError::protocol(format!(
            "unknown protobuf message {message:?}"
        )));
    }
    if matches!(
        message,
        "DevCfgDataPackage" | "G2SettingPackage" | "evenhub_main_msg_ctx" | "EvenAIDataPackage"
    ) {
        let raw = decode_any(message, payload)?;
        let mut obj = match raw {
            Value::Object(m) => m,
            other => return Ok(other),
        };
        if let Some(cmd) = obj.get("commandId").cloned() {
            obj.insert("command_id".to_string(), cmd.clone());
            obj.insert("command".to_string(), cmd);
        } else if let Some(cmd) = obj.get("Cmd").cloned() {
            obj.insert("command_id".to_string(), cmd.clone());
            obj.insert("command".to_string(), cmd);
        }
        return Ok(Value::Object(obj));
    }
    let raw = decode_any(message, payload)?;
    let mut obj = match raw {
        Value::Object(m) => m,
        other => return Ok(other),
    };
    let command_id = obj
        .get("command_id")
        .cloned()
        .or_else(|| obj.get("cmd").cloned())
        .or_else(|| obj.get("Cmd").cloned())
        .unwrap_or(json!(0));
    obj.insert("command_id".to_string(), command_id);
    let magic = obj
        .get("magic")
        .cloned()
        .or_else(|| obj.get("magicRandom").cloned())
        .or_else(|| obj.get("MagicRandom").cloned())
        .unwrap_or(json!(0));
    obj.insert("magic".to_string(), magic);
    Ok(Value::Object(obj))
}
// ---- DevCfg (0x80) ---------------------------------------------------------

fn int_field(value: &Value, key: &str, default: i64) -> i64 {
    value
        .get(key)
        .and_then(|v| json_i64(v).or_else(|| v.as_f64().map(|f| f as i64)))
        .unwrap_or(default)
}

fn bool_field(value: &Value, key: &str, default: bool) -> bool {
    value
        .get(key)
        .map(|v| json_bool(v, default))
        .unwrap_or(default)
}

fn bytes_field(value: &Value, key: &str) -> Value {
    let b = value
        .get(key)
        .and_then(|v| value_bytes(v).ok())
        .unwrap_or_default();
    bytes_to_json(&b)
}

pub fn build_devcfg(
    command_id: i64,
    magic: i64,
    field_tag: Option<u32>,
    body: Option<&[u8]>,
) -> Vec<u8> {
    pkg(
        "DevCfgDataPackage",
        command_id,
        magic,
        field_tag,
        body.map(|b| b.to_vec()),
    )
}

pub fn devcfg_auth(magic: i64, sec_auth: bool, phone_type: i64, result: i64) -> Vec<u8> {
    let body = enc_msg(
        "AuthMgr",
        num_obj(vec![
            (1, json!(if sec_auth { 1 } else { 0 })),
            (2, json!(phone_type)),
            (3, json!(result)),
        ]),
    );
    build_devcfg(4, magic, Some(3), Some(&body))
}

pub fn devcfg_role_change(magic: i64, role: i64, result: i64) -> Vec<u8> {
    let body = enc_msg(
        "PipeRoleChange",
        num_obj(vec![(1, json!(role)), (2, json!(result))]),
    );
    build_devcfg(5, magic, Some(4), Some(&body))
}

#[allow(clippy::too_many_arguments)]
pub fn devcfg_ring_info(
    magic: i64,
    connect_ring: bool,
    ring_mac: &[u8],
    ring_name: &str,
    conn_ret: i64,
    result: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(if connect_ring { 1 } else { 0 }));
    fields.insert("5".into(), json!(result));
    if !ring_mac.is_empty() {
        fields.insert("2".into(), bytes_val(ring_mac));
    }
    if !ring_name.is_empty() {
        fields.insert("3".into(), json!(ring_name));
    }
    if conn_ret != 0 {
        fields.insert("4".into(), json!(conn_ret));
    }
    let body = enc_msg("RingInfo", Value::Object(fields));
    build_devcfg(6, magic, Some(5), Some(&body))
}

#[allow(clippy::too_many_arguments)]
pub fn devcfg_ble_connect_param(
    magic: i64,
    mtu: i64,
    conn_interval: i64,
    set_speed: i64,
    set_speed_ret: bool,
    result: i64,
) -> Vec<u8> {
    let fields = num_obj(vec![
        (1, json!(mtu)),
        (2, json!(conn_interval)),
        (3, json!(set_speed)),
        (4, json!(if set_speed_ret { 1 } else { 0 })),
        (5, json!(result)),
    ]);
    let body = enc_msg("BleConnectParam", fields);
    build_devcfg(7, magic, Some(6), Some(&body))
}

pub fn devcfg_disconnect(magic: i64, dev: i64, ring_mac: &[u8], result: i64) -> Vec<u8> {
    let mut fields = num_obj(vec![(1, json!(dev)), (3, json!(result))]);
    if !ring_mac.is_empty() {
        fields
            .as_object_mut()
            .unwrap()
            .insert("2".into(), bytes_val(ring_mac));
    }
    let body = enc_msg("DisconnectInfo", fields);
    build_devcfg(8, magic, Some(7), Some(&body))
}

pub fn devcfg_unpair(magic: i64, dev: i64, ring_mac: &[u8], result: i64) -> Vec<u8> {
    let mut fields = num_obj(vec![(1, json!(dev)), (3, json!(result))]);
    if !ring_mac.is_empty() {
        fields
            .as_object_mut()
            .unwrap()
            .insert("2".into(), bytes_val(ring_mac));
    }
    let body = enc_msg("UnpairInfo", fields);
    build_devcfg(9, magic, Some(8), Some(&body))
}

pub fn devcfg_command_exception(magic: i64, command_id: i64, result: i64) -> Vec<u8> {
    let body = enc_msg(
        "DevCfgCmdException",
        num_obj(vec![(1, json!(command_id)), (2, json!(result))]),
    );
    build_devcfg(10, magic, Some(9), Some(&body))
}

fn device_info_values(values: &Value) -> Value {
    if values.is_string()
        || values
            .as_array()
            .map(|a| !a.is_empty() && a.iter().all(|v| v.is_number()))
            .unwrap_or(false)
    {
        Value::Array(vec![bytes_val(&value_bytes(values).unwrap_or_default())])
    } else {
        values.clone()
    }
}

pub fn devcfg_set_device_info(magic: i64, info_values: Option<&Value>, result: i64) -> Vec<u8> {
    let mut fields = num_obj(vec![(2, json!(result))]);
    if let Some(values) = info_values {
        if truthy(values) {
            fields
                .as_object_mut()
                .unwrap()
                .insert("1".into(), device_info_values(values));
        }
    }
    let body = enc_msg("DeviceInfo", fields);
    build_devcfg(11, magic, Some(10), Some(&body))
}

pub fn devcfg_get_device_info(magic: i64, info_values: Option<&Value>, result: i64) -> Vec<u8> {
    let mut fields = num_obj(vec![(2, json!(result))]);
    if let Some(values) = info_values {
        if truthy(values) {
            fields
                .as_object_mut()
                .unwrap()
                .insert("1".into(), device_info_values(values));
        }
    }
    let body = enc_msg("DeviceInfo", fields);
    build_devcfg(12, magic, Some(11), Some(&body))
}

pub fn devcfg_restore_factory(magic: i64, result: i64) -> Vec<u8> {
    let body = enc_msg("RestoreFactory", num_obj(vec![(1, json!(result))]));
    build_devcfg(13, magic, Some(12), Some(&body))
}

pub fn devcfg_heartbeat(magic: i64, result: i64) -> Vec<u8> {
    let body = enc_msg("BaseConnHeartBeat", num_obj(vec![(1, json!(result))]));
    build_devcfg(14, magic, Some(13), Some(&body))
}

pub fn devcfg_quick_restart(magic: i64, result: i64) -> Vec<u8> {
    let body = enc_msg("QuickRestart", num_obj(vec![(1, json!(result))]));
    build_devcfg(15, magic, Some(14), Some(&body))
}

pub fn devcfg_time_sync(magic: i64, timestamp: i64, timezone: i64, result: i64) -> Vec<u8> {
    let body = enc_msg(
        "TimeSync",
        num_obj(vec![
            (1, json!(timestamp)),
            (2, json!(timezone)),
            (3, json!(result)),
        ]),
    );
    build_devcfg(128, magic, Some(128), Some(&body))
}

pub fn devcfg_aud_control(magic: i64, cmd: i64, status: i64, result: i64) -> Vec<u8> {
    let body = enc_msg(
        "AudControl",
        num_obj(vec![
            (1, json!(cmd)),
            (2, json!(status)),
            (3, json!(result)),
        ]),
    );
    build_devcfg(129, magic, Some(129), Some(&body))
}

pub fn devcfg_heartbeat_cfg_set(magic: i64, enable: bool, interval_s: i64, result: i64) -> Vec<u8> {
    let body = enc_msg(
        "HeartbeatCfg",
        num_obj(vec![
            (1, json!(if enable { 1 } else { 0 })),
            (2, json!(interval_s)),
            (3, json!(result)),
        ]),
    );
    build_devcfg(130, magic, Some(130), Some(&body))
}

pub fn devcfg_heartbeat_cfg_get(magic: i64) -> Vec<u8> {
    build_devcfg(131, magic, None, None)
}

#[allow(clippy::too_many_arguments)]
pub fn devcfg_heartbeat_report(magic: i64, utc: i64, right_soc: i64, left_soc: i64) -> Vec<u8> {
    let body = enc_msg(
        "HeartbeatReport",
        num_obj(vec![
            (1, json!(utc)),
            (2, json!(right_soc)),
            (3, json!(left_soc)),
        ]),
    );
    build_devcfg(132, magic, Some(132), Some(&body))
}

pub fn parse_devcfg(payload: &[u8]) -> Value {
    let raw = decode_or_empty("DevCfgDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let magic = int_field(&raw, "magicRandom", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(magic));
    out.insert(
        "command".into(),
        json!(command_name(0x80, cmd as u8).unwrap_or(&cmd.to_string())),
    );
    if let Some(a) = raw.get("authMgr") {
        out.insert(
            "auth_mgr".into(),
            json!({
                "sec_auth": bool_field(a, "secAuth", false),
                "phone_type": int_field(a, "phoneType", 0),
                "result": int_field(a, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("roleChange") {
        out.insert(
            "role_change".into(),
            json!({
                "as_cmd_role": int_field(r, "asCmdRole", 0),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("ringInfo") {
        out.insert(
            "ring_info".into(),
            json!({
                "connect_ring": bool_field(r, "connectRing", false),
                "ring_mac": bytes_field(r, "ringMac"),
                "ring_name": txt(r, "ringName"),
                "conn_ret": int_field(r, "connRet", 0),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("connParam") {
        out.insert(
            "conn_param".into(),
            json!({
                "mtu": int_field(r, "MTU", 0),
                "conn_interval": int_field(r, "connInterval", 0),
                "set_speed": int_field(r, "setSpeed", 0),
                "set_speed_ret": bool_field(r, "setSpeedRet", false),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("disconnectInfo") {
        out.insert(
            "disconnect_info".into(),
            json!({
                "dev": int_field(r, "dev", 0),
                "ring_mac": bytes_field(r, "ringMac"),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("unpairInfo") {
        out.insert(
            "unpair_info".into(),
            json!({
                "dev": int_field(r, "dev", 0),
                "ring_mac": bytes_field(r, "ringMac"),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("commandException") {
        out.insert(
            "command_exception".into(),
            json!({
                "command_id": int_field(r, "commandId", 0),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("restoreFactory") {
        out.insert(
            "restore_factory".into(),
            json!({"result": int_field(r, "result", 0)}),
        );
    }
    if let Some(r) = raw.get("baseHeartBeat") {
        out.insert(
            "base_heart_beat".into(),
            json!({"result": int_field(r, "result", 0)}),
        );
    }
    if let Some(r) = raw.get("quickRestart") {
        out.insert(
            "quick_restart".into(),
            json!({"result": int_field(r, "result", 0)}),
        );
    }
    if let Some(r) = raw.get("timeSync") {
        out.insert(
            "time_sync".into(),
            json!({
                "timestamp": int_field(r, "timestamp", 0),
                "timezone": int_field(r, "timezone", 0),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("AudControl") {
        out.insert(
            "aud_control".into(),
            json!({
                "cmd": int_field(r, "cmd", 0),
                "status": int_field(r, "status", 0),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("heartbeatCfg") {
        out.insert(
            "heartbeat_cfg".into(),
            json!({
                "enable": bool_field(r, "enable", false),
                "interval_s": int_field(r, "intervalS", 0),
                "result": int_field(r, "result", 0),
            }),
        );
    }
    if let Some(r) = raw.get("heartbeatReport") {
        out.insert(
            "heartbeat_report".into(),
            json!({
                "utc": int_field(r, "utc", 0),
                "right_soc": int_field(r, "rightSoc", 0),
                "left_soc": int_field(r, "leftSoc", 0),
            }),
        );
    }
    Value::Object(out)
}

pub fn parse_devcfg_package(payload: &[u8]) -> Value {
    parse_devcfg(payload)
}

// ---- G2Setting (0x09) ------------------------------------------------------

/// Keyword arguments of Python `g2setting_info(magic, **kwargs)` collected in
/// one struct. Each value accepts either a scalar (number/bool) or the same
/// field dictionary the Python helper accepts; snake_case and camelCase keys
/// are both understood. `ring_mac` is raw bytes.
#[derive(Debug, Clone, Default)]
pub struct G2SettingInfo {
    pub brightness: Option<Value>,
    pub y_coordinate: Option<Value>,
    pub x_coordinate: Option<Value>,
    pub head_up: Option<Value>,
    pub wear_detection: Option<Value>,
    pub silent_mode: Option<Value>,
    pub app_page: Option<Value>,
    pub advanced: Option<Value>,
    pub universe: Option<Value>,
    pub gestures: Option<Value>,
    pub dominant_hand: Option<Value>,
    pub ring_mac: Option<Vec<u8>>,
    pub control_device: Option<Value>,
    pub shortcut_glasses: Option<Value>,
    pub shortcut_ring: Option<Value>,
    pub shortcut: Option<Value>,
}

pub fn g2setting_info(magic: i64, info: &G2SettingInfo) -> Vec<u8> {
    let _ = magic;
    let mut fields = Map::new();
    if let Some(b) = &info.brightness {
        let bd = if b.is_object() {
            num_obj(vec![
                (
                    1,
                    pick(b, &["auto_adjust", "autoAdjust"])
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
                (
                    2,
                    pick(b, &["brightness_level", "brightnessLevel"])
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
                (
                    3,
                    pick(b, &["left_calibration", "leftCalibration"])
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
                (
                    4,
                    pick(b, &["right_calibration", "rightCalibration"])
                        .cloned()
                        .unwrap_or(Value::Null),
                ),
            ])
        } else {
            num_obj(vec![(2, json!(json_i64(b).unwrap_or(0)))])
        };
        fields.insert(
            "1".into(),
            bytes_val(&enc_msg("DeviceReceive_Brightness", bd)),
        );
    }
    if let Some(y) = &info.y_coordinate {
        let v = if y.is_object() {
            pick_i(y, &["level", "yCoordinateLevel"], 0)
        } else {
            json_i64(y).unwrap_or(0)
        };
        let body = enc_msg("DeviceReceive_Y_Coordinate", num_obj(vec![(1, json!(v))]));
        fields.insert("2".into(), bytes_val(&body));
    }
    if let Some(x) = &info.x_coordinate {
        let v = if x.is_object() {
            pick_i(x, &["level", "xCoordinateLevel"], 0)
        } else {
            json_i64(x).unwrap_or(0)
        };
        let body = enc_msg("DeviceReceive_X_Coordinate", num_obj(vec![(1, json!(v))]));
        fields.insert("3".into(), bytes_val(&body));
    }
    if let Some(h) = &info.head_up {
        let hd = num_obj(vec![
            (
                1,
                pick(h, &["switch", "headUpSwitch"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                2,
                pick(h, &["angle", "headUpAngle"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                3,
                pick(h, &["calibration_switch", "headUpCalibrationSwitch"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                4,
                pick(h, &["calibration", "headUpCalibration"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
        ]);
        let body = enc_msg("DeviceReceive_Head_UP_Setting", hd);
        fields.insert("4".into(), bytes_val(&body));
    }
    if let Some(w) = &info.wear_detection {
        let v = if w.is_object() {
            pick_i(w, &["switch", "wearDetectionSwitch"], 0)
        } else {
            json_i64(w).unwrap_or(0)
        };
        let body = enc_msg("Wear_Detection_Setting", num_obj(vec![(1, json!(v))]));
        fields.insert("5".into(), bytes_val(&body));
    }
    if let Some(s) = &info.silent_mode {
        let v = if s.is_object() {
            pick_i(s, &["switch", "silentModeSwitch"], 0)
        } else {
            json_i64(s).unwrap_or(0)
        };
        let body = enc_msg(
            "DeviceReceive_Silent_Mode_Setting",
            num_obj(vec![(1, json!(v))]),
        );
        fields.insert("6".into(), bytes_val(&body));
    }
    if let Some(a) = &info.app_page {
        let v = if a.is_object() {
            pick_i(a, &["appPage", "app_page"], 0)
        } else {
            json_i64(a).unwrap_or(0)
        };
        let body = enc_msg("DeviceReceive_APP_PAGE", num_obj(vec![(1, json!(v))]));
        fields.insert("7".into(), bytes_val(&body));
    }
    if let Some(a) = &info.advanced {
        let v = if a.is_object() {
            pick_i(a, &["kill_all_feature", "killAllFeature"], 0)
        } else {
            json_i64(a).unwrap_or(0)
        };
        let body = enc_msg(
            "DeviceReceive_Advanced_Setting",
            num_obj(vec![(1, json!(v))]),
        );
        fields.insert("8".into(), bytes_val(&body));
    }
    if let Some(u) = &info.universe {
        let ud = num_obj(vec![
            (
                1,
                pick(u, &["unitFormat", "unit_format"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                2,
                pick(u, &["distanceUnit", "distance_unit"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                3,
                pick(u, &["timeFormat", "time_format"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                4,
                pick(u, &["dateFormat", "date_format"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
            (
                5,
                pick(u, &["temperatureUnit", "temperature_unit"])
                    .cloned()
                    .unwrap_or(Value::Null),
            ),
        ]);
        let body = enc_msg("APP_Send_Universe_Setting", ud);
        fields.insert("9".into(), bytes_val(&body));
    }
    if let Some(g) = &info.gestures {
        let items: Vec<Value> = if g.is_array() {
            g.as_array().cloned().unwrap_or_default()
        } else {
            pick(g, &["gestureControlList", "items"])
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default()
        };
        let mut encoded = Vec::new();
        for item in items {
            if item.is_object() {
                encoded.push(num_obj(vec![
                    (1, json!(pick_i(&item, &["screen_on", "screenOn"], 0))),
                    (
                        2,
                        json!(pick_i(&item, &["operation_type", "operationType"], 0)),
                    ),
                    (
                        3,
                        json!(pick_i(&item, &["app_type", "apptype", "appType"], 0)),
                    ),
                ]));
            } else if let Some(arr) = item.as_array() {
                let get = |i: usize| arr.get(i).and_then(json_i64).unwrap_or(0);
                encoded.push(num_obj(vec![
                    (1, json!(get(0))),
                    (2, json!(get(1))),
                    (3, json!(get(2))),
                ]));
            }
        }
        let body = enc_msg(
            "APP_Send_Gesture_Control_List",
            num_obj(vec![(1, Value::Array(encoded))]),
        );
        fields.insert("10".into(), bytes_val(&body));
    }
    if info.dominant_hand.is_some() || info.ring_mac.is_some() {
        let mut hd = Map::new();
        if let Some(d) = &info.dominant_hand {
            if d.is_object() {
                hd.insert("1".into(), json!(pick_i(d, &["dominantHand", "hand"], 0)));
                if let Some(mac) = d.get("ringMac").filter(|v| truthy(v)) {
                    hd.insert("2".into(), bytes_val(&value_bytes(mac).unwrap_or_default()));
                }
            } else if !d.is_null() {
                hd.insert("1".into(), json!(json_i64(d).unwrap_or(0)));
            }
        }
        if let Some(mac) = &info.ring_mac {
            if !mac.is_empty() {
                hd.insert("2".into(), bytes_val(mac));
            }
        }
        let body = enc_msg("APP_Send_Dominant_Hand", Value::Object(hd));
        fields.insert("11".into(), bytes_val(&body));
    }
    if let Some(c) = &info.control_device {
        let v = if c.is_object() {
            pick_i(c, &["turn_on_device", "turnOnDevice"], 0)
        } else {
            json_i64(c).unwrap_or(0)
        };
        let body = enc_msg("APP_Control_Device", num_obj(vec![(1, json!(v))]));
        fields.insert("12".into(), bytes_val(&body));
    }
    let mut shortcut = info.shortcut.clone();
    if shortcut.is_none() && (info.shortcut_glasses.is_some() || info.shortcut_ring.is_some()) {
        let mut map = Map::new();
        if let Some(g) = &info.shortcut_glasses {
            map.insert("glasses".into(), g.clone());
        }
        if let Some(r) = &info.shortcut_ring {
            map.insert("ring".into(), r.clone());
        }
        shortcut = Some(Value::Object(map));
    }
    if let Some(sc) = shortcut {
        let mut settings = Map::new();
        let glasses = pick(&sc, &["glasses"])
            .filter(|v| truthy(v))
            .or_else(|| pick(&sc, &["glasses_setting"]).filter(|v| truthy(v)));
        let ring = pick(&sc, &["ring"])
            .filter(|v| truthy(v))
            .or_else(|| pick(&sc, &["ring_setting"]).filter(|v| truthy(v)));
        if let Some(g) = glasses {
            let gd = num_obj(vec![
                (1, json!(pick_i(g, &["target"], 0))),
                (2, json!(pick_i(g, &["application"], 0))),
                (3, json!(pick_i(g, &["widgetId", "evenhubWidgetId"], 0))),
                (4, json!(pick_str(g, &["evenhubName"], ""))),
            ]);
            settings.insert(
                "1".into(),
                bytes_val(&enc_msg("Shortcut_Glasses_Setting", gd)),
            );
        }
        if let Some(r) = ring {
            let rd = num_obj(vec![
                (1, json!(pick_i(r, &["application"], 0))),
                (
                    2,
                    json!(
                        if pick_bool(r, &["displayOffEnable", "display_off_enable"], false) {
                            1
                        } else {
                            0
                        }
                    ),
                ),
                (3, json!(pick_i(r, &["widgetId", "evenhubWidgetId"], 0))),
                (4, json!(pick_str(r, &["evenhubName"], ""))),
            ]);
            settings.insert("2".into(), bytes_val(&enc_msg("Shortcut_Ring_Setting", rd)));
        }
        let body = enc_msg("APP_Send_Shortcut_Setting", Value::Object(settings));
        fields.insert("13".into(), bytes_val(&body));
    }
    enc_msg("DeviceReceiveInfoFromAPP", Value::Object(fields))
}

pub fn g2setting_set_info(magic: i64, info: Option<&[u8]>) -> Vec<u8> {
    let body = match info {
        Some(b) => b.to_vec(),
        None => g2setting_info(magic, &G2SettingInfo::default()),
    };
    pkg("G2SettingPackage", 1, magic, Some(3), Some(body))
}

pub fn g2setting_set_info_with(magic: i64, info: &G2SettingInfo) -> Vec<u8> {
    let body = g2setting_info(magic, info);
    pkg("G2SettingPackage", 1, magic, Some(3), Some(body))
}

pub fn g2setting_brightness(
    magic: i64,
    level: i64,
    auto_adjust: i64,
    left_calibration: Option<i64>,
    right_calibration: Option<i64>,
) -> Vec<u8> {
    let mut b = Map::new();
    b.insert("auto_adjust".into(), json!(auto_adjust));
    b.insert("brightness_level".into(), json!(level));
    if let Some(v) = left_calibration {
        b.insert("left_calibration".into(), json!(v));
    }
    if let Some(v) = right_calibration {
        b.insert("right_calibration".into(), json!(v));
    }
    let info = G2SettingInfo {
        brightness: Some(Value::Object(b)),
        ..Default::default()
    };
    g2setting_set_info_with(magic, &info)
}

pub fn g2setting_head_up(
    magic: i64,
    switch: i64,
    angle: i64,
    calibration_switch: Option<i64>,
    calibration: Option<i64>,
) -> Vec<u8> {
    let mut h = Map::new();
    h.insert("switch".into(), json!(switch));
    h.insert("angle".into(), json!(angle));
    if let Some(v) = calibration_switch {
        h.insert("calibration_switch".into(), json!(v));
    }
    if let Some(v) = calibration {
        h.insert("calibration".into(), json!(v));
    }
    let info = G2SettingInfo {
        head_up: Some(Value::Object(h)),
        ..Default::default()
    };
    g2setting_set_info_with(magic, &info)
}

pub fn g2setting_wear(magic: i64, on: bool) -> Vec<u8> {
    g2setting_set_info_with(
        magic,
        &G2SettingInfo {
            wear_detection: Some(json!(if on { 1 } else { 0 })),
            ..Default::default()
        },
    )
}

pub fn g2setting_silent(magic: i64, on: bool) -> Vec<u8> {
    g2setting_set_info_with(
        magic,
        &G2SettingInfo {
            silent_mode: Some(json!(if on { 1 } else { 0 })),
            ..Default::default()
        },
    )
}

#[allow(clippy::too_many_arguments)]
pub fn g2setting_universe(
    magic: i64,
    unit_format: i64,
    distance_unit: i64,
    time_format: i64,
    date_format: i64,
    temperature_unit: i64,
) -> Vec<u8> {
    let info = G2SettingInfo {
        universe: Some(json!({
            "unit_format": unit_format,
            "distance_unit": distance_unit,
            "time_format": time_format,
            "date_format": date_format,
            "temperature_unit": temperature_unit,
        })),
        ..Default::default()
    };
    g2setting_set_info_with(magic, &info)
}

pub fn g2setting_gestures(magic: i64, items: &Value) -> Vec<u8> {
    g2setting_set_info_with(
        magic,
        &G2SettingInfo {
            gestures: Some(items.clone()),
            ..Default::default()
        },
    )
}

pub fn g2setting_dominant_hand(magic: i64, hand: i64, ring_mac: &[u8]) -> Vec<u8> {
    g2setting_set_info_with(
        magic,
        &G2SettingInfo {
            dominant_hand: Some(json!(hand)),
            ring_mac: Some(ring_mac.to_vec()),
            ..Default::default()
        },
    )
}

pub fn g2setting_shortcut(magic: i64, glasses: Option<&Value>, ring: Option<&Value>) -> Vec<u8> {
    g2setting_set_info_with(
        magic,
        &G2SettingInfo {
            shortcut_glasses: glasses.cloned(),
            shortcut_ring: ring.cloned(),
            ..Default::default()
        },
    )
}

pub fn g2setting_request(magic: i64, setting_info_type: i64) -> Vec<u8> {
    let body = enc_msg(
        "DeviceReceiveRequestFromAPP",
        num_obj(vec![(1, json!(setting_info_type))]),
    );
    pkg("G2SettingPackage", 2, magic, Some(4), Some(body))
}

/// Port of Python `g2setting_report(magic, **fields)`. `fields` is a JSON
/// object keyed by the Python keyword names (snake_case or camelCase) or by
/// numeric protobuf tags.
pub fn g2setting_report(magic: i64, fields: &Value) -> Vec<u8> {
    let snake_alias = [
        ("setting_info_type", 1),
        ("auto_brightness_level", 2),
        ("y_coordinate_level", 3),
        ("x_coordinate_level", 4),
        ("left_software_version", 5),
        ("right_software_version", 6),
        ("head_up_switch", 7),
        ("head_up_angle", 8),
        ("head_up_angle_calibration", 9),
        ("wear_detection_switch", 10),
        ("device_running_status", 11),
        ("battery", 12),
        ("charging_status", 13),
        ("silent_mode_switch", 14),
        ("left_calibration", 15),
        ("right_calibration", 16),
        ("head_up_recalibration_success", 17),
        ("auto_brightness_switch", 18),
        ("unread_message_count", 19),
    ];
    let camel_alias = [
        ("settingInfoType", 1),
        ("autoBrightnessLevel", 2),
        ("yCoordinateLevelRestored", 3),
        ("xCoordinateLevelRestored", 4),
        ("leftSoftwareVersion", 5),
        ("rightSoftwareVersion", 6),
        ("headUpSwitchRestored", 7),
        ("headUpAngleRestored", 8),
        ("headUpAngleCalibrationRestored", 9),
        ("wearDetectionSwitchRestored", 10),
        ("deviceRunningStatus", 11),
        ("battery", 12),
        ("chargingStatus", 13),
        ("silentModeSwitchRestored", 14),
        ("leftCalibrationRestored", 15),
        ("rightCalibrationRestored", 16),
        ("headUpRecalibrationSuccess", 17),
        ("autoBrightnessSwitchRestored", 18),
        ("unreadMessageCount", 19),
    ];
    let mut data = Map::new();
    if let Value::Object(map) = fields {
        for (key, value) in map {
            let tag = snake_alias
                .iter()
                .find(|(k, _)| *k == key)
                .map(|(_, t)| *t)
                .or_else(|| camel_alias.iter().find(|(k, _)| *k == key).map(|(_, t)| *t))
                .or_else(|| key.parse::<u32>().ok());
            if let Some(tag) = tag {
                data.insert(tag.to_string(), value.clone());
            }
        }
    }
    let body = enc_msg("DeviceReceiveRequestFromAPP", Value::Object(data));
    pkg("G2SettingPackage", 2, magic, Some(4), Some(body))
}

pub fn g2setting_respond(magic: i64, package_id: i64, receive_flag: i64) -> Vec<u8> {
    let body = enc_msg(
        "Device_Respond_To_App",
        num_obj(vec![(1, json!(package_id)), (2, json!(receive_flag))]),
    );
    pkg("G2SettingPackage", 4, magic, Some(6), Some(body))
}

pub fn g2setting_app_respond(magic: i64, package_id: i64, receive_flag: i64) -> Vec<u8> {
    let body = enc_msg(
        "App_Respond_To_Device",
        num_obj(vec![(1, json!(package_id)), (2, json!(receive_flag))]),
    );
    pkg("G2SettingPackage", 5, magic, Some(7), Some(body))
}

pub fn g2setting_send_info(
    magic: i64,
    recalibration_status: i64,
    silent_mode_switch: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "DeviceSendInfoToAPP",
        num_obj(vec![
            (1, json!(recalibration_status)),
            (2, json!(silent_mode_switch)),
        ]),
    );
    pkg("G2SettingPackage", 3, magic, Some(5), Some(body))
}

pub fn parse_g2setting(payload: &[u8]) -> Value {
    let raw = decode_or_empty("G2SettingPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    out.insert(
        "command".into(),
        json!(command_name(0x09, cmd as u8).unwrap_or(&cmd.to_string())),
    );
    if let Some(info) = raw.get("deviceReceiveInfoFromApp") {
        out.insert("info".into(), info.clone());
    }
    if let Some(report) = raw.get("deviceReceiveRequestFromApp") {
        out.insert("report".into(), report.clone());
    }
    if let Some(send_info) = raw.get("deviceSendInfoToApp") {
        out.insert("send_info".into(), send_info.clone());
    }
    if let Some(respond) = raw.get("deviceRespondToApp") {
        out.insert(
            "device_respond".into(),
            json!({
                "package_id": int_field(respond, "packageId", 0),
                "receive_flag": int_field(respond, "receiveFlag", 0),
            }),
        );
    }
    if let Some(app_respond) = raw.get("appRespondToDevice") {
        out.insert(
            "app_respond".into(),
            json!({
                "package_id": int_field(app_respond, "packageId", 0),
                "receive_flag": int_field(app_respond, "receiveFlag", 0),
            }),
        );
    }
    Value::Object(out)
}
// ---- EvenHub (0xE0) --------------------------------------------------------

pub const PAGE_WIDGET_ID: i64 = 10000;
pub const NAV_CONTAINER_ID: i64 = 1;
pub const BODY_CONTAINER_ID: i64 = 2;
pub const EVENHUB_SUCCESS: &[(u8, u8)] = &[(4, 0), (6, 4), (8, 6), (10, 8), (12, 10), (15, 12)];

pub fn evenhub_success_code(field_tag: i64) -> i64 {
    EVENHUB_SUCCESS
        .iter()
        .find(|(tag, _)| *tag as i64 == field_tag)
        .map(|(_, code)| *code as i64)
        .unwrap_or(0)
}

pub fn evenhub_package(
    cmd: i64,
    magic: i64,
    field_tag: Option<u32>,
    body: Option<&[u8]>,
) -> Vec<u8> {
    pkg(
        "evenhub_main_msg_ctx",
        cmd,
        magic,
        field_tag,
        body.map(|b| b.to_vec()),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn text_container(
    x: i64,
    y: i64,
    width: i64,
    height: i64,
    border_width: i64,
    border_color: i64,
    border_radius: i64,
    padding: i64,
    container_id: i64,
    name: &str,
    event_capture: bool,
    content: &str,
    text_color: Option<i64>,
    z_order: Option<i64>,
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(x)),
        (2, json!(y)),
        (3, json!(width)),
        (4, json!(height)),
        (5, json!(border_width)),
        (6, json!(border_color)),
        (7, json!(border_radius)),
        (8, json!(padding)),
        (9, json!(container_id)),
        (10, json!(name)),
        (11, json!(if event_capture { 1 } else { 0 })),
        (12, json!(content)),
    ]);
    let map = fields.as_object_mut().unwrap();
    if let Some(v) = z_order {
        map.insert("13".into(), json!(v));
    }
    if let Some(v) = text_color {
        map.insert("14".into(), json!(v));
    }
    enc_msg("TextContainerProperty", fields)
}

pub fn image_container(
    x: i64,
    y: i64,
    width: i64,
    height: i64,
    container_id: i64,
    name: &str,
    z_order: Option<i64>,
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(x)),
        (2, json!(y)),
        (3, json!(width)),
        (4, json!(height)),
        (5, json!(container_id)),
        (6, json!(name)),
    ]);
    if let Some(v) = z_order {
        fields.as_object_mut().unwrap().insert("7".into(), json!(v));
    }
    enc_msg("ImageContainerProperty", fields)
}

#[allow(clippy::too_many_arguments)]
pub fn list_container(
    x: i64,
    y: i64,
    width: i64,
    height: i64,
    container_id: i64,
    name: &str,
    items: &Value,
    item_width: i64,
    event_capture: bool,
    border_width: i64,
    border_color: i64,
    border_radius: i64,
    padding: i64,
    select_border: i64,
    z_order: Option<i64>,
) -> Vec<u8> {
    let count = items.as_array().map(|a| a.len() as i64).unwrap_or(0);
    let item_body = enc_msg(
        "List_ItemContainerProperty",
        num_obj(vec![
            (1, json!(count)),
            (2, json!(item_width)),
            (3, json!(select_border)),
            (4, items.clone()),
        ]),
    );
    let mut fields = num_obj(vec![
        (1, json!(x)),
        (2, json!(y)),
        (3, json!(width)),
        (4, json!(height)),
        (5, json!(border_width)),
        (6, json!(border_color)),
        (7, json!(border_radius)),
        (8, json!(padding)),
        (9, json!(container_id)),
        (10, json!(name)),
        (11, bytes_val(&item_body)),
        (12, json!(if event_capture { 1 } else { 0 })),
    ]);
    if let Some(v) = z_order {
        fields
            .as_object_mut()
            .unwrap()
            .insert("13".into(), json!(v));
    }
    enc_msg("ListContainerProperty", fields)
}

pub fn menu_container(items: &Value) -> Vec<u8> {
    let mut encoded = Vec::new();
    if let Some(arr) = items.as_array() {
        for item in arr {
            let sub_items = pick(item, &["sub_items", "subItems"])
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            let subs: Vec<Value> = sub_items
                .iter()
                .map(|s| {
                    Value::Object({
                        let mut m = Map::new();
                        m.insert(
                            "ItemName".into(),
                            json!(pick_str(s, &["name", "ItemName"], "")),
                        );
                        m.insert("ItemID".into(), json!(pick_i(s, &["item_id", "ItemID"], 0)));
                        m
                    })
                })
                .collect();
            let mut field = Map::new();
            field.insert("1".into(), json!(pick_str(item, &["name", "ItemName"], "")));
            field.insert("2".into(), json!(pick_i(item, &["item_id", "ItemID"], 0)));
            field.insert(
                "3".into(),
                json!(pick_i(item, &["position", "Position"], 0)),
            );
            if !subs.is_empty() {
                field.insert("4".into(), Value::Array(subs));
            }
            if let Some(checked) = pick(item, &["checked_index", "CheckedIndex"]) {
                field.insert("5".into(), checked.clone());
            }
            encoded.push(Value::Object(field));
        }
    }
    let mut fields = Map::new();
    if !encoded.is_empty() {
        fields.insert("1".into(), Value::Array(encoded));
    }
    enc_msg("MenuContainerProperty", Value::Object(fields))
}

fn optional_i64(value: &Value, key: &str) -> Option<i64> {
    value
        .get(key)
        .filter(|v| !v.is_null())
        .map(|v| json_i64(v).unwrap_or(0))
}

pub fn evenhub_create_page(
    title: &str,
    body: &str,
    magic: i64,
    session_id: i64,
    widget_id: i64,
) -> Vec<u8> {
    let nav = text_container(
        0,
        0,
        576,
        44,
        0,
        0,
        0,
        4,
        NAV_CONTAINER_ID,
        "nav",
        false,
        title,
        None,
        None,
    );
    let content = text_container(
        0,
        44,
        576,
        244,
        0,
        0,
        0,
        8,
        BODY_CONTAINER_ID,
        "body",
        true,
        body,
        None,
        None,
    );
    let mut payload = Map::new();
    payload.insert("1".into(), json!(2));
    payload.insert(
        "3".into(),
        Value::Array(vec![bytes_val(&nav), bytes_val(&content)]),
    );
    payload.insert("5".into(), json!(widget_id));
    if session_id != 0 {
        payload.insert("7".into(), json!(session_id));
    }
    let body_bytes = enc_msg("CreateStartUpPageContainer", Value::Object(payload));
    evenhub_package(0, magic, Some(3), Some(&body_bytes))
}

pub fn create_page(
    title: &str,
    body: &str,
    magic: i64,
    session_id: i64,
    widget_id: i64,
) -> Vec<u8> {
    evenhub_create_page(title, body, magic, session_id, widget_id)
}

pub fn evenhub_create_image_page(
    title: &str,
    images: &Value,
    widget_id: i64,
    session_id: i64,
    magic: i64,
) -> Result<Vec<u8>> {
    if !schema().messages.contains_key("ImageContainerProperty") {
        return Err(crate::errors::EmulatorError::protocol("image page requires image schema"));
    }
    let image_list = images.as_array().cloned().unwrap_or_default();
    if image_list.is_empty() || image_list.len() > 4 {
        return Err(crate::errors::EmulatorError::protocol(
            "1..4 image containers required",
        ));
    }
    let nav = text_container(
        0,
        0,
        576,
        32,
        0,
        0,
        0,
        2,
        NAV_CONTAINER_ID,
        "nav",
        true,
        title,
        None,
        None,
    );
    let mut image_bodies = Vec::new();
    for img in &image_list {
        image_bodies.push(bytes_val(&image_container(
            pick_i(img, &["x"], 0),
            pick_i(img, &["y"], 0),
            pick_i(img, &["width"], 288),
            pick_i(img, &["height"], 128),
            pick_i(img, &["id", "container_id"], 10),
            &pick_str(img, &["name"], "img0"),
            optional_i64(img, "z_order"),
        )));
    }
    let mut payload = Map::new();
    payload.insert("1".into(), json!(1 + image_list.len()));
    payload.insert("3".into(), Value::Array(vec![bytes_val(&nav)]));
    payload.insert("4".into(), Value::Array(image_bodies));
    payload.insert("5".into(), json!(widget_id));
    if session_id != 0 {
        payload.insert("7".into(), json!(session_id));
    }
    let body_bytes = enc_msg("CreateStartUpPageContainer", Value::Object(payload));
    Ok(evenhub_package(0, magic, Some(3), Some(&body_bytes)))
}

pub fn evenhub_create_menu_page(
    title: &str,
    items: &Value,
    widget_id: i64,
    session_id: i64,
    magic: i64,
) -> Vec<u8> {
    if !schema().messages.contains_key("MenuContainerProperty") {
        return Vec::new();
    }
    let nav = text_container(
        0,
        0,
        576,
        44,
        0,
        0,
        0,
        4,
        NAV_CONTAINER_ID,
        "nav",
        true,
        title,
        None,
        None,
    );
    let mut payload = Map::new();
    payload.insert("1".into(), json!(1));
    payload.insert("3".into(), Value::Array(vec![bytes_val(&nav)]));
    payload.insert("6".into(), bytes_val(&menu_container(items)));
    payload.insert("5".into(), json!(widget_id));
    if session_id != 0 {
        payload.insert("7".into(), json!(session_id));
    }
    let body_bytes = enc_msg("CreateStartUpPageContainer", Value::Object(payload));
    evenhub_package(0, magic, Some(3), Some(&body_bytes))
}

pub fn evenhub_create_list_page(
    title: &str,
    lists: &Value,
    texts: Option<&Value>,
    magic: i64,
    session_id: i64,
    widget_id: i64,
) -> Vec<u8> {
    if !schema().messages.contains_key("ListContainerProperty") {
        return Vec::new();
    }
    let nav = text_container(
        0,
        0,
        576,
        44,
        0,
        0,
        0,
        4,
        NAV_CONTAINER_ID,
        "nav",
        false,
        title,
        None,
        None,
    );
    let list_items = lists.as_array().cloned().unwrap_or_default();
    let mut list_bodies = Vec::new();
    for item in &list_items {
        let default_items = json!([]);
        let items_val = item.get("items").unwrap_or(&default_items);
        list_bodies.push(bytes_val(&list_container(
            pick_i(item, &["x"], 0),
            pick_i(item, &["y"], 44),
            pick_i(item, &["width"], 576),
            pick_i(item, &["height"], 244),
            pick_i(item, &["id"], 3),
            &pick_str(item, &["name"], "list"),
            items_val,
            pick_i(item, &["item_width"], 0),
            pick_bool(item, &["event_capture"], true),
            pick_i(item, &["border_width"], 0),
            pick_i(item, &["border_color"], 0),
            pick_i(item, &["border_radius"], 0),
            pick_i(item, &["padding"], 0),
            pick_i(item, &["select_border"], 0),
            optional_i64(item, "z_order"),
        )));
    }
    let text_items: Vec<Value> = texts
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let mut text_objs = vec![bytes_val(&nav)];
    text_objs.extend(text_items.iter().cloned());
    let total = 1 + list_bodies.len() + text_items.len();
    let mut payload = Map::new();
    payload.insert("1".into(), json!(total));
    payload.insert("2".into(), Value::Array(list_bodies));
    payload.insert("3".into(), Value::Array(text_objs));
    payload.insert("5".into(), json!(widget_id));
    if session_id != 0 {
        payload.insert("7".into(), json!(session_id));
    }
    let body_bytes = enc_msg("CreateStartUpPageContainer", Value::Object(payload));
    evenhub_package(0, magic, Some(3), Some(&body_bytes))
}

pub fn evenhub_rebuild_page(
    title: &str,
    images: Option<&Value>,
    lists: Option<&Value>,
    texts: Option<&Value>,
    menus: Option<&Value>,
    magic: i64,
) -> Vec<u8> {
    let mut text_objs: Vec<Value> = texts
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let list_objs: Vec<Value> = lists
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let mut image_objs = Vec::new();
    for img in images
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default()
    {
        image_objs.push(bytes_val(&image_container(
            pick_i(&img, &["x"], 0),
            pick_i(&img, &["y"], 0),
            pick_i(&img, &["width"], 288),
            pick_i(&img, &["height"], 128),
            pick_i(&img, &["id", "container_id"], 10),
            &pick_str(&img, &["name"], "img0"),
            None,
        )));
    }
    if texts.is_none() {
        let nav = text_container(
            0,
            0,
            576,
            32,
            0,
            0,
            0,
            2,
            NAV_CONTAINER_ID,
            "nav",
            true,
            title,
            None,
            None,
        );
        text_objs.push(bytes_val(&nav));
    }
    let total = text_objs.len() + list_objs.len() + image_objs.len();
    let mut payload = Map::new();
    payload.insert("1".into(), json!(total));
    if !list_objs.is_empty() {
        payload.insert("2".into(), Value::Array(list_objs));
    }
    if !text_objs.is_empty() {
        payload.insert("3".into(), Value::Array(text_objs));
    }
    if !image_objs.is_empty() {
        payload.insert("4".into(), Value::Array(image_objs));
    }
    if let Some(menus) = menus {
        payload.insert("5".into(), bytes_val(&menu_container(menus)));
    }
    let body_bytes = enc_msg("RebuildPageContainer", Value::Object(payload));
    evenhub_package(7, magic, Some(7), Some(&body_bytes))
}

#[allow(clippy::too_many_arguments)]
pub fn evenhub_text_update(
    body: &str,
    magic: i64,
    container_id: i64,
    name: &str,
    offset: i64,
    length: Option<i64>,
    text_color: Option<i64>,
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(container_id)),
        (2, json!(name)),
        (3, json!(offset)),
        (5, json!(body)),
    ]);
    let map = fields.as_object_mut().unwrap();
    if let Some(v) = length {
        map.insert("4".into(), json!(v));
    }
    if let Some(v) = text_color {
        map.insert("6".into(), json!(v));
    }
    let body_bytes = enc_msg("TextContainerUpgrade", fields);
    evenhub_package(5, magic, Some(9), Some(&body_bytes))
}

#[allow(clippy::too_many_arguments)]
pub fn evenhub_image_raw_data(
    magic: i64,
    container_id: i64,
    container_name: &str,
    map_session_id: i64,
    map_total_size: i64,
    compress_mode: i64,
    fragment_index: i64,
    fragment_packet_size: i64,
    data: &[u8],
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(container_id)),
        (2, json!(container_name)),
        (3, json!(map_session_id)),
        (4, json!(map_total_size)),
        (6, json!(fragment_index)),
        (7, json!(fragment_packet_size)),
        (8, bytes_val(data)),
    ]);
    if compress_mode != 0 {
        fields
            .as_object_mut()
            .unwrap()
            .insert("5".into(), json!(compress_mode));
    }
    let body = enc_msg("ImageRawDataUpdate", fields);
    evenhub_package(3, magic, Some(5), Some(&body))
}

pub fn evenhub_shutdown(magic: i64, exit_mode: i64) -> Vec<u8> {
    let body = enc_msg("ShutDownContaniner", num_obj(vec![(1, json!(exit_mode))]));
    evenhub_package(9, magic, Some(11), Some(&body))
}

pub fn evenhub_heartbeat(cnt: i64, magic: i64) -> Vec<u8> {
    let body = enc_msg("HeartBeatPacket", num_obj(vec![(1, json!(cnt))]));
    evenhub_package(12, magic, Some(14), Some(&body))
}

pub fn evenhub_audio_ctr(enable: bool, magic: i64) -> Vec<u8> {
    let body = enc_msg(
        "AudioCtrCmd",
        num_obj(vec![(1, json!(if enable { 1 } else { 0 }))]),
    );
    evenhub_package(15, magic, Some(18), Some(&body))
}

pub fn evenhub_imu_ctrl(enable: bool, report_frq_ms: i64, magic: i64) -> Vec<u8> {
    let body = enc_msg(
        "IMU_CtrlCmd",
        num_obj(vec![
            (1, json!(if enable { 1 } else { 0 })),
            (2, json!(report_frq_ms)),
        ]),
    );
    evenhub_package(19, magic, Some(22), Some(&body))
}

pub fn evenhub_menu_startup_response(magic: i64, error_code: i64, error_string: &str) -> Vec<u8> {
    let mut fields = num_obj(vec![(1, json!(error_code))]);
    if !error_string.is_empty() {
        fields
            .as_object_mut()
            .unwrap()
            .insert("2".into(), json!(error_string));
    }
    let body = enc_msg("MenuStartUpResPonse", fields);
    evenhub_package(18, magic, Some(21), Some(&body))
}

pub fn evenhub_menu_subitem_switch_response(
    parent_id: i64,
    sub_id: i64,
    status: i64,
    magic: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "MenuSubItemSwitchResponse",
        num_obj(vec![
            (1, json!(parent_id)),
            (2, json!(sub_id)),
            (3, json!(status)),
        ]),
    );
    evenhub_package(23, magic, Some(26), Some(&body))
}

pub fn evenhub_menu_item_click(item_id: i64, magic: i64) -> Vec<u8> {
    let body = enc_msg("MenuItemClickEvent", num_obj(vec![(1, json!(item_id))]));
    evenhub_package(21, magic, Some(24), Some(&body))
}

pub fn evenhub_menu_subitem_switch_request(
    parent_id: i64,
    sub_id: i64,
    sub_index: i64,
    magic: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "MenuSubItemSwitchRequest",
        num_obj(vec![
            (1, json!(parent_id)),
            (2, json!(sub_id)),
            (3, json!(sub_index)),
        ]),
    );
    evenhub_package(22, magic, Some(25), Some(&body))
}

#[allow(clippy::too_many_arguments)]
pub fn evenhub_sys_event(
    event_type: i64,
    event_source: Option<i64>,
    imu: Option<(f64, f64, f64)>,
    exit_reason: Option<i64>,
    widget_id: Option<i64>,
    session_id: Option<i64>,
    magic: i64,
    source: Option<i64>,
) -> Vec<u8> {
    let event_source = event_source.or(source);
    let mut fields = Map::new();
    fields.insert("1".into(), json!(event_type));
    if let Some(v) = event_source {
        fields.insert("2".into(), json!(v));
    }
    if let Some((x, y, z)) = imu {
        let imu_body = enc_msg(
            "IMU_Report_Data",
            num_obj(vec![(1, json!(x)), (2, json!(y)), (3, json!(z))]),
        );
        fields.insert("3".into(), bytes_val(&imu_body));
    }
    if let Some(v) = exit_reason {
        fields.insert("4".into(), json!(v));
    }
    if let Some(v) = widget_id {
        fields.insert("5".into(), json!(v));
    }
    if let Some(v) = session_id {
        fields.insert("6".into(), json!(v));
    }
    let body = enc_msg("SendDeviceEvent", num_obj(vec![(3, Value::Object(fields))]));
    evenhub_package(2, magic, Some(13), Some(&body))
}

pub fn evenhub_text_event(
    container_id: i64,
    container_name: &str,
    event_type: i64,
    magic: i64,
) -> Vec<u8> {
    let item = enc_msg(
        "Text_ItemEvent",
        num_obj(vec![
            (1, json!(container_id)),
            (2, json!(container_name)),
            (3, json!(event_type)),
        ]),
    );
    let body = enc_msg("SendDeviceEvent", num_obj(vec![(2, bytes_val(&item))]));
    evenhub_package(2, magic, Some(13), Some(&body))
}

#[allow(clippy::too_many_arguments)]
pub fn evenhub_list_event(
    container_id: i64,
    container_name: &str,
    selected_name: &str,
    selected_index: i64,
    event_type: i64,
    magic: i64,
) -> Vec<u8> {
    let item = enc_msg(
        "List_ItemEvent",
        num_obj(vec![
            (1, json!(container_id)),
            (2, json!(container_name)),
            (3, json!(selected_name)),
            (4, json!(selected_index)),
            (5, json!(event_type)),
        ]),
    );
    let body = enc_msg("SendDeviceEvent", num_obj(vec![(1, bytes_val(&item))]));
    evenhub_package(2, magic, Some(13), Some(&body))
}

pub fn evenhub_private_event(
    container_id: i64,
    name: &str,
    event_id: i64,
    event_data: i64,
    magic: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "CommonDevicePrivateEvent",
        num_obj(vec![
            (1, json!(container_id)),
            (2, json!(name)),
            (3, json!(event_id)),
            (4, json!(event_data)),
        ]),
    );
    evenhub_package(11, magic, Some(16), Some(&body))
}

pub fn evenhub_private_system_event(event_cmd: i64, value: i64, magic: i64) -> Vec<u8> {
    let body = enc_msg(
        "CommonDevicePrivateSystemEvent",
        num_obj(vec![(1, json!(event_cmd)), (2, json!(value))]),
    );
    evenhub_package(14, magic, Some(17), Some(&body))
}

pub fn evenhub_ack(
    cmd: i64,
    magic: i64,
    field_tag: u32,
    code: i64,
    extra: Option<&Value>,
) -> Result<Vec<u8>> {
    let (message, base_tag, allow_extra): (&str, u32, bool) = match field_tag {
        4 => ("ResponseCreateStartupCmd", 1, false),
        6 => ("ResponseImageRawDataCmd", 8, true),
        8 => ("ResponseRebuildCmd", 1, false),
        10 => ("ResponseTextUpgradeCmd", 1, false),
        12 => ("ResponseShutDownCmd", 1, false),
        15 => ("ResponseHeartBeatCmd", 2, true),
        19 => ("AudioResCmd", 1, false),
        21 => ("MenuStartUpResPonse", 1, true),
        23 => ("IMU_CtrlCmd_Response", 1, false),
        26 => ("MenuSubItemSwitchResponse", 3, true),
        _ => {
            return Err(crate::errors::EmulatorError::protocol(format!(
                "unsupported EvenHub ack field {field_tag}"
            )));
        }
    };
    let mut fields = Map::new();
    fields.insert(base_tag.to_string(), json!(code));
    if allow_extra {
        insert_extra(&mut fields, extra);
    }
    let body = enc_msg(message, Value::Object(fields));
    Ok(evenhub_package(cmd, magic, Some(field_tag), Some(&body)))
}

fn insert_if_present(out: &mut Map<String, Value>, raw: &Value, key: &str, out_key: &str) {
    if let Some(v) = raw.get(key) {
        out.insert(out_key.to_string(), v.clone());
    }
}

pub fn parse_evenhub(payload: &[u8]) -> Value {
    let raw = decode_or_empty("evenhub_main_msg_ctx", payload);
    let cmd = int_field(&raw, "Cmd", 0);
    let mut out = Map::new();
    out.insert("cmd".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "MagicRandom", 0)));
    let command = command_name(0xE0, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    if let Some(create) = raw.get("CreateMessage") {
        out.insert("create".into(), create.clone());
        out.insert(
            "containers".into(),
            json!({
                "total": int_field(create, "ContainerTotalNum", 0),
                "text": create.get("TextObject").cloned().unwrap_or(json!([])),
                "image": create.get("ImageObject").cloned().unwrap_or(json!([])),
                "list": create.get("ListObject").cloned().unwrap_or(json!([])),
                "menu": create.get("MenuObject").cloned().unwrap_or(Value::Null),
                "widget_id": create.get("widgetId").cloned().unwrap_or(json!(PAGE_WIDGET_ID)),
                "session_id": int_field(create, "sessionId", 0),
            }),
        );
    }
    if let Some(rebuild) = raw.get("RebuildContainer") {
        out.insert("rebuild".into(), rebuild.clone());
        out.insert(
            "containers".into(),
            json!({
                "total": int_field(rebuild, "ContainerTotalNum", 0),
                "text": rebuild.get("TextObject").cloned().unwrap_or(json!([])),
                "image": rebuild.get("ImageObject").cloned().unwrap_or(json!([])),
                "list": rebuild.get("ListObject").cloned().unwrap_or(json!([])),
                "menu": rebuild.get("MenuObject").cloned().unwrap_or(Value::Null),
            }),
        );
    }
    if let Some(m) = raw.get("ImgRawMsg") {
        let data = m
            .get("MapRawData")
            .and_then(|v| value_bytes(v).ok())
            .unwrap_or_default();
        out.insert(
            "image_raw".into(),
            json!({
                "container_id": int_field(m, "ContainerID", 0),
                "container_name": txt(m, "ContainerName"),
                "session_id": int_field(m, "MapSessionId", 0),
                "total_size": int_field(m, "MapTotalSize", 0),
                "compress_mode": int_field(m, "CompressMode", 0),
                "fragment_index": int_field(m, "MapFragmentIndex", 0),
                "packet_size": int_field(m, "MapFragmentPacketSize", 0),
                "data": bytes_to_json(&data),
            }),
        );
    }
    insert_if_present(&mut out, &raw, "TextUpgrade", "text_update");
    insert_if_present(&mut out, &raw, "ShutDownCmd", "shutdown");
    insert_if_present(&mut out, &raw, "HeartPacketCmd", "heartbeat");
    insert_if_present(&mut out, &raw, "AudioCtrCommand", "audio_ctr");
    insert_if_present(&mut out, &raw, "ImuCtrl", "imu_ctrl");
    if let Some(dev_event) = raw.get("DevEvent") {
        if let Some(s) = dev_event.get("SysEvent") {
            out.insert(
                "sys_event".into(),
                json!({
                    "event_type": int_field(s, "EventType", 0),
                    "event_source": s.get("EventSource").cloned().unwrap_or(Value::Null),
                    "imu": s.get("IMUData").cloned().unwrap_or(Value::Null),
                    "exit_reason": s.get("systemExitReasonCode").cloned().unwrap_or(Value::Null),
                    "widget_id": s.get("widgetId").cloned().unwrap_or(Value::Null),
                    "session_id": s.get("sessionId").cloned().unwrap_or(Value::Null),
                }),
            );
        }
        if let Some(v) = dev_event.get("ListEvent") {
            out.insert("list_event".into(), v.clone());
        }
        if let Some(v) = dev_event.get("TextEvent") {
            out.insert("text_event".into(), v.clone());
        }
    }
    let response_specs: [(u8, &str, Option<&str>); 13] = [
        (4, "StartupResCmd", Some("ResCmdMsg")),
        (6, "ImgResCmd", Some("ErrorCode")),
        (8, "RebuildResCmd", Some("ResCmdMsg")),
        (10, "TextResCmd", Some("ResCmdMsg")),
        (12, "ShutDownResCmd", Some("ResCmdMsg")),
        (15, "DevResHeartPacket", Some("ResCmdMsg")),
        (19, "AudioResCommand", Some("AudioStat")),
        (20, "MenuStartEv", None),
        (21, "MenuRes", Some("errorCode")),
        (23, "IMURes", Some("IMUReportEnStatus")),
        (24, "MenuItemClick", None),
        (25, "MenuSubReq", None),
        (26, "MenuSubRes", Some("Status")),
    ];
    let mut response_field: Option<i64> = None;
    let mut response_error: Option<i64> = None;
    for (tag, name, extractor) in response_specs {
        if let Some(m) = raw.get(name) {
            response_field = Some(tag as i64);
            response_error = extractor.map(|key| int_field(m, key, 0));
            match tag {
                19 => {
                    out.insert("audio_enabled".into(), json!(int_field(m, "AudioStat", 0)));
                }
                20 => {
                    out.insert("menu_widget_id".into(), json!(int_field(m, "widgetId", 0)));
                }
                21 => {
                    out.insert("menu_error_string".into(), json!(txt(m, "errorString")));
                }
                23 => {
                    out.insert(
                        "imu_enabled".into(),
                        json!(int_field(m, "IMUReportEnStatus", 0)),
                    );
                }
                24 => {
                    out.insert(
                        "menu_click_item_id".into(),
                        json!(int_field(m, "ItemID", 0)),
                    );
                }
                25 => {
                    out.insert(
                        "menu_sub_parent_id".into(),
                        json!(int_field(m, "ParentItemID", 0)),
                    );
                    out.insert(
                        "menu_sub_item_id".into(),
                        json!(int_field(m, "SubItemID", 0)),
                    );
                    out.insert(
                        "menu_sub_index".into(),
                        json!(int_field(m, "SubItemIndex", 0)),
                    );
                }
                26 => {
                    out.insert(
                        "menu_sub_parent_id".into(),
                        json!(int_field(m, "ParentItemID", 0)),
                    );
                    out.insert(
                        "menu_sub_item_id".into(),
                        json!(int_field(m, "SubItemID", 0)),
                    );
                    out.insert("menu_sub_status".into(), json!(int_field(m, "Status", 0)));
                }
                _ => {}
            }
        }
    }
    out.insert(
        "response_field".into(),
        response_field.map(Value::from).unwrap_or(Value::Null),
    );
    out.insert(
        "response_error".into(),
        response_error.map(Value::from).unwrap_or(Value::Null),
    );
    let is_success = match response_field {
        None => false,
        Some(19) => response_error == Some(1),
        Some(21) => response_error == Some(0),
        Some(23) => response_error != Some(-1),
        Some(26) => response_error == Some(0),
        Some(20) | Some(24) | Some(25) => false,
        Some(field) => response_error == Some(evenhub_success_code(field)),
    };
    out.insert("is_success".into(), json!(is_success));
    insert_if_present(&mut out, &raw, "DevPrivateEvent", "private_event");
    insert_if_present(&mut out, &raw, "DevSysEvent", "private_system_event");
    Value::Object(out)
}

// ---- EvenAI (0x07) ---------------------------------------------------------

pub fn evenai_package(
    command_id: i64,
    magic: i64,
    field_tag: u32,
    body: &[u8],
    session_id: i64,
) -> Vec<u8> {
    if body.is_empty()
        && schema()
            .messages
            .get("EvenAIDataPackage")
            .and_then(|package| package.field_by_tag(field_tag))
            .is_none()
    {
        return Vec::new();
    }
    let mut fields = Map::new();
    fields.insert("1".into(), json!(command_id));
    fields.insert("2".into(), json!(magic));
    fields.insert(field_tag.to_string(), bytes_val(body));
    fields.insert("14".into(), json!(session_id));
    enc_msg("EvenAIDataPackage", Value::Object(fields))
}

pub fn evenai_ctrl(
    magic: i64,
    status: i64,
    session_id: i64,
    trigger_source: Option<i64>,
    display_layer: Option<i64>,
    error_code: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(status));
    if error_code != 0 {
        fields.insert("2".into(), json!(error_code));
    }
    if trigger_source.is_some() || display_layer.is_some() {
        let mut t = Map::new();
        if let Some(v) = trigger_source {
            t.insert("1".into(), json!(v));
        }
        if let Some(v) = display_layer {
            t.insert("2".into(), json!(v));
        }
        fields.insert(
            "3".into(),
            bytes_val(&enc_msg("EvenAITriggerInfo", Value::Object(t))),
        );
    }
    let body = enc_msg("EvenAIControl", Value::Object(fields));
    evenai_package(1, magic, 3, &body, session_id)
}

pub fn evenai_config(
    magic: i64,
    voice_switch: i64,
    stream_speed: i64,
    duplex_mode: i64,
    stream_enable: i64,
    auto_exit_timeout_s: i64,
    session_id: i64,
) -> Vec<u8> {
    evenai_config_with_wake_mask(
        magic, voice_switch, stream_speed, duplex_mode, stream_enable,
        auto_exit_timeout_s, session_id, None,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn evenai_config_with_wake_mask(
    magic: i64,
    voice_switch: i64,
    stream_speed: i64,
    duplex_mode: i64,
    stream_enable: i64,
    auto_exit_timeout_s: i64,
    session_id: i64,
    disable_voice_wakeup_during_features: Option<u32>,
) -> Vec<u8> {
    let mut fields = vec![
        (1, json!(voice_switch)),
        (2, json!(stream_speed)),
        (4, json!(duplex_mode)),
        (5, json!(stream_enable)),
        (6, json!(auto_exit_timeout_s)),
    ];
    if let Some(mask) = disable_voice_wakeup_during_features {
        fields.push((7, json!(mask)));
    }
    let body = enc_msg("EvenAIConfig", num_obj(fields));
    evenai_package(10, magic, 13, &body, session_id)
}

pub fn evenai_vad(magic: i64, vad_status: i64, session_id: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "EvenAIVADInfo",
        num_obj(vec![(1, json!(vad_status)), (2, json!(error_code))]),
    );
    evenai_package(2, magic, 4, &body, session_id)
}

#[allow(clippy::too_many_arguments)]
pub fn evenai_ask(
    magic: i64,
    session_id: i64,
    text: &str,
    cmd_cnt: i64,
    stream_enable: i64,
    text_mode: i64,
    replace_from: i64,
    turn_id: i64,
    id: i64,
    error_code: i64,
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(cmd_cnt)),
        (2, json!(stream_enable)),
        (3, json!(text_mode)),
        (4, json!(text)),
    ]);
    let map = fields.as_object_mut().unwrap();
    if error_code != 0 {
        map.insert("5".into(), json!(error_code));
    }
    if replace_from != 0 {
        map.insert("6".into(), json!(replace_from));
    }
    if turn_id != 0 {
        map.insert("7".into(), json!(turn_id));
    }
    if id != 0 {
        map.insert("8".into(), json!(id));
    }
    let body = enc_msg("EvenAIAskInfo", fields);
    evenai_package(3, magic, 5, &body, session_id)
}

pub fn evenai_analyse(magic: i64, session_id: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg("EvenAIAnalyseInfo", num_obj(vec![(1, json!(error_code))]));
    evenai_package(4, magic, 6, &body, session_id)
}

#[allow(clippy::too_many_arguments)]
pub fn evenai_reply(
    magic: i64,
    session_id: i64,
    text: &str,
    cmd_cnt: i64,
    stream_enable: i64,
    text_mode: i64,
    f_text_end: i64,
    turn_id: i64,
    id: i64,
    error_code: i64,
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(cmd_cnt)),
        (2, json!(stream_enable)),
        (3, json!(text_mode)),
        (4, json!(text)),
        (6, json!(f_text_end)),
    ]);
    let map = fields.as_object_mut().unwrap();
    if error_code != 0 {
        map.insert("5".into(), json!(error_code));
    }
    if turn_id != 0 {
        map.insert("8".into(), json!(turn_id));
    }
    if id != 0 {
        map.insert("9".into(), json!(id));
    }
    let body = enc_msg("EvenAIReplyInfo", fields);
    evenai_package(5, magic, 7, &body, session_id)
}

pub fn evenai_skill_info_dict(info: &Value) -> Value {
    let mut fields = Map::new();
    fields.insert(
        "1".into(),
        json!(pick_i(info, &["stream_enable", "streamEnable"], 0)),
    );
    fields.insert("2".into(), json!(pick_i(info, &["skill_id", "skillId"], 0)));
    fields.insert(
        "3".into(),
        json!(pick_i(info, &["skill_param", "skillParam"], 0)),
    );
    fields.insert("4".into(), json!(pick_str(info, &["text"], "")));
    fields.insert(
        "5".into(),
        json!(pick_i(info, &["error_code", "errorCode"], 0)),
    );
    fields.insert(
        "6".into(),
        json!(pick_i(info, &["f_text_end", "fTextEnd"], 0)),
    );
    fields.insert(
        "7".into(),
        json!(pick_i(info, &["skill_instance_id", "skillInstanceId"], 0)),
    );
    if let Some(v) = pick(info, &["turn_id", "turnId"]) {
        if truthy(v) {
            fields.insert("13".into(), v.clone());
        }
    }
    if let Some(v) = pick(info, &["id"]) {
        if truthy(v) {
            fields.insert("14".into(), v.clone());
        }
    }
    if let Some(action) = pick(info, &["action_ui", "actionUi"]).filter(|v| truthy(v)) {
        let mut af = Map::new();
        af.insert(
            "1".into(),
            json!(pick_str(action, &["primary_text", "primaryText"], "")),
        );
        af.insert(
            "2".into(),
            json!(pick_str(action, &["secondary_text", "secondaryText"], "")),
        );
        af.insert(
            "4".into(),
            json!(pick_i(action, &["focused_action_id", "focusedActionId"], 0)),
        );
        af.insert(
            "5".into(),
            json!(pick_i(action, &["selection_mode", "selectionMode"], 0)),
        );
        af.insert(
            "7".into(),
            json!(pick_i(
                action,
                &["min_selection_count", "minSelectionCount"],
                0
            )),
        );
        af.insert(
            "8".into(),
            json!(pick_i(
                action,
                &["max_selection_count", "maxSelectionCount"],
                0
            )),
        );
        let actions = action
            .get("actions")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if !actions.is_empty() {
            let arr: Vec<Value> = actions
                .iter()
                .map(|a| {
                    num_obj(vec![
                        (1, json!(pick_i(a, &["action_id", "actionId"], 0))),
                        (2, json!(pick_str(a, &["text"], ""))),
                    ])
                })
                .collect();
            af.insert("3".into(), Value::Array(arr));
        }
        let selected = pick(action, &["selected_action_ids", "selectedActionIds"])
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if !selected.is_empty() {
            af.insert("6".into(), Value::Array(selected));
        }
        fields.insert(
            "8".into(),
            bytes_val(&enc_msg("EvenAISkillActionUI", Value::Object(af))),
        );
    }
    if let Some(item_list) = pick(info, &["item_list_ui", "itemListUi"]).filter(|v| truthy(v)) {
        let mut il = Map::new();
        il.insert(
            "1".into(),
            json!(pick_str(item_list, &["result_text", "resultText"], "")),
        );
        if let Some(text_list) = pick(item_list, &["text_list", "textList"]).filter(|v| truthy(v)) {
            let mut tl = Map::new();
            let items = text_list
                .get("items")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            if !items.is_empty() {
                let arr: Vec<Value> = items.iter().map(|x| json!(txt_value(Some(x)))).collect();
                tl.insert("1".into(), Value::Array(arr));
            }
            let secondary = pick(text_list, &["secondary_texts", "secondaryTexts"])
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default();
            if !secondary.is_empty() {
                let arr: Vec<Value> = secondary
                    .iter()
                    .map(|x| json!(txt_value(Some(x))))
                    .collect();
                tl.insert("2".into(), Value::Array(arr));
            }
            il.insert(
                "2".into(),
                bytes_val(&enc_msg("EvenAISkillTextList", Value::Object(tl))),
            );
        }
        let todos = pick(item_list, &["todo_list", "todoList"])
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if !todos.is_empty() {
            let arr: Vec<Value> = todos
                .iter()
                .map(|t| {
                    num_obj(vec![
                        (1, json!(pick_str(t, &["title"], ""))),
                        (2, json!(pick_str(t, &["due_time_text", "dueTimeText"], ""))),
                        (
                            3,
                            json!(if pick_bool(t, &["completed"], false) {
                                1
                            } else {
                                0
                            }),
                        ),
                    ])
                })
                .collect();
            il.insert(
                "3".into(),
                bytes_val(&enc_msg(
                    "EvenAISkillTodoList",
                    num_obj(vec![(1, Value::Array(arr))]),
                )),
            );
        }
        let calendars = pick(item_list, &["calendar_list", "calendarList"])
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if !calendars.is_empty() {
            let arr: Vec<Value> = calendars
                .iter()
                .map(|c| {
                    num_obj(vec![
                        (1, json!(pick_str(c, &["title"], ""))),
                        (2, json!(pick_str(c, &["time_text", "timeText"], ""))),
                        (
                            3,
                            json!(pick_str(c, &["location_text", "locationText"], "")),
                        ),
                    ])
                })
                .collect();
            il.insert(
                "4".into(),
                bytes_val(&enc_msg(
                    "EvenAISkillCalendarList",
                    num_obj(vec![(1, Value::Array(arr))]),
                )),
            );
        }
        fields.insert(
            "9".into(),
            bytes_val(&enc_msg("EvenAISkillItemListUI", Value::Object(il))),
        );
    }
    if let Some(value_ui) = pick(info, &["value_ui", "valueUi"]).filter(|v| truthy(v)) {
        let mut vf = Map::new();
        let aliases: [(&str, u32); 5] = [
            ("brightness_percent", 1),
            ("brightnessPercent", 1),
            ("distance", 2),
            ("height_level", 3),
            ("heightLevel", 3),
        ];
        for (key, tag) in aliases {
            if let Some(v) = value_ui.get(key) {
                if !v.is_null() {
                    vf.insert(tag.to_string(), v.clone());
                }
            }
        }
        vf.insert(
            "4".into(),
            json!(pick_str(value_ui, &["result_text", "resultText"], "")),
        );
        fields.insert(
            "10".into(),
            bytes_val(&enc_msg("EvenAISkillValueUI", Value::Object(vf))),
        );
    }
    if let Some(feature_ui) = pick(info, &["feature_ui", "featureUi"]).filter(|v| truthy(v)) {
        let body = enc_msg(
            "EvenAISkillFeatureUI",
            num_obj(vec![
                (1, json!(pick_i(feature_ui, &["feature"], 0))),
                (
                    2,
                    json!(pick_str(feature_ui, &["primary_text", "primaryText"], "")),
                ),
                (
                    3,
                    json!(pick_str(
                        feature_ui,
                        &["secondary_text", "secondaryText"],
                        ""
                    )),
                ),
            ]),
        );
        fields.insert("11".into(), bytes_val(&body));
    }
    Value::Object(fields)
}

pub fn evenai_skill(magic: i64, session_id: i64, info: &Value) -> Vec<u8> {
    let body = if info.is_array() {
        value_bytes(info).unwrap_or_default()
    } else {
        enc_msg("EvenAISkillInfo", evenai_skill_info_dict(info))
    };
    evenai_package(6, magic, 8, &body, session_id)
}

#[allow(clippy::too_many_arguments)]
pub fn evenai_prompt(
    magic: i64,
    session_id: i64,
    prompt_type: i64,
    turn_id: i64,
    id: i64,
    text: &str,
    error_code: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(prompt_type));
    if error_code != 0 {
        fields.insert("2".into(), json!(error_code));
    }
    if turn_id != 0 {
        fields.insert("3".into(), json!(turn_id));
    }
    if id != 0 {
        fields.insert("4".into(), json!(id));
    }
    if !text.is_empty() {
        fields.insert("5".into(), json!(text));
    }
    let body = enc_msg("EvenAIPromptInfo", Value::Object(fields));
    evenai_package(7, magic, 9, &body, session_id)
}

#[allow(clippy::too_many_arguments)]
pub fn evenai_event(
    magic: i64,
    session_id: i64,
    event: i64,
    error_code: i64,
    long_press_duration_type: Option<i64>,
    extra: Option<&Value>,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(event));
    if error_code != 0 {
        fields.insert("2".into(), json!(error_code));
    }
    if let Some(v) = long_press_duration_type {
        fields.insert(
            "3".into(),
            bytes_val(&enc_msg(
                "EvenAILongPressInfo",
                num_obj(vec![(1, json!(v))]),
            )),
        );
    }
    insert_extra(&mut fields, extra);
    let body = enc_msg("EvenAIEvent", Value::Object(fields));
    evenai_package(8, magic, 10, &body, session_id)
}

pub fn evenai_skill_action_confirm(
    magic: i64,
    session_id: i64,
    skill_instance_id: i64,
    selected_action_ids: &[i64],
    error_code: i64,
) -> Vec<u8> {
    let arr: Vec<Value> = selected_action_ids.iter().map(|v| json!(v)).collect();
    let info = enc_msg(
        "EvenAISkillActionInfo",
        num_obj(vec![(1, json!(skill_instance_id)), (2, Value::Array(arr))]),
    );
    let extra = json!({"4": bytes_val(&info)});
    evenai_event(magic, session_id, 6, error_code, None, Some(&extra))
}

pub fn evenai_skill_action_confirm_timeout(
    magic: i64,
    session_id: i64,
    skill_instance_id: i64,
) -> Vec<u8> {
    let info = enc_msg(
        "EvenAISkillActionConfirmTimeoutInfo",
        num_obj(vec![(1, json!(skill_instance_id))]),
    );
    let extra = json!({"5": bytes_val(&info)});
    evenai_event(magic, session_id, 7, 0, None, Some(&extra))
}

pub fn evenai_skill_action_cancel(magic: i64, session_id: i64, skill_instance_id: i64) -> Vec<u8> {
    let info = enc_msg(
        "EvenAISkillActionCancelInfo",
        num_obj(vec![(1, json!(skill_instance_id))]),
    );
    let extra = json!({"6": bytes_val(&info)});
    evenai_event(magic, session_id, 8, 0, None, Some(&extra))
}

pub fn evenai_suggestion_confirm(magic: i64, session_id: i64, suggestion_id: i64) -> Vec<u8> {
    let info = enc_msg(
        "EvenAISuggestionConfirmInfo",
        num_obj(vec![(1, json!(suggestion_id))]),
    );
    let extra = json!({"7": bytes_val(&info)});
    evenai_event(magic, session_id, 9, 0, None, Some(&extra))
}

pub fn evenai_heartbeat(magic: i64, session_id: i64, hb_cnt: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "EvenAIHeartbeat",
        num_obj(vec![(1, json!(hb_cnt)), (2, json!(error_code))]),
    );
    evenai_package(9, magic, 11, &body, session_id)
}

pub fn evenai_home(
    magic: i64,
    session_id: i64,
    greeting: &str,
    suggestions: Option<&Value>,
    error_code: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(greeting));
    if let Some(sug) = suggestions {
        if truthy(sug) {
            let mut arr = Vec::new();
            if let Some(list) = sug.as_array() {
                for s in list {
                    if s.is_object() {
                        arr.push(num_obj(vec![
                            (1, json!(pick_i(s, &["suggestion_id", "suggestionId"], 1))),
                            (2, json!(pick_str(s, &["text"], ""))),
                        ]));
                    } else if let Some(seq) = s.as_array() {
                        let id = seq.first().and_then(json_i64).unwrap_or(0);
                        let text = seq.get(1).map(|v| txt_value(Some(v))).unwrap_or_default();
                        arr.push(num_obj(vec![(1, json!(id)), (2, json!(text))]));
                    }
                }
            }
            fields.insert("2".into(), Value::Array(arr));
        }
    }
    if error_code != 0 {
        fields.insert("3".into(), json!(error_code));
    }
    let body = enc_msg("EvenAIHomeInfo", Value::Object(fields));
    evenai_package(11, magic, 15, &body, session_id)
}

pub fn evenai_comm_response(magic: i64, session_id: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg("EvenAICommRsp", num_obj(vec![(1, json!(error_code))]));
    evenai_package(161, magic, 12, &body, session_id)
}

fn history_topic_fields(topic: &Value) -> Value {
    num_obj(vec![
        (1, json!(pick_i(topic, &["topic_id", "topicId"], 0))),
        (2, json!(pick_i(topic, &["anchor_id", "anchorId"], 0))),
        (3, json!(pick_str(topic, &["title"], ""))),
        (
            4,
            json!(pick_i(topic, &["start_at_utc_s", "startAtUtcS"], 0)),
        ),
        (5, json!(pick_i(topic, &["end_at_utc_s", "endAtUtcS"], 0))),
        (6, json!(pick_i(topic, &["record_count", "recordCount"], 0))),
        (7, json!(pick_str(topic, &["time_text", "timeText"], ""))),
    ])
}

fn history_record_fields(record: &Value) -> Value {
    let mut fields = Map::new();
    fields.insert(
        "1".into(),
        json!(pick_i(record, &["created_at_utc_s", "createdAtUtcS"], 0)),
    );
    if let Some(ask) = record.get("ask").filter(|v| truthy(v)) {
        let af = num_obj(vec![
            (1, json!(pick_i(ask, &["cmd_cnt", "cmdCnt"], 0))),
            (2, json!(pick_i(ask, &["stream_enable", "streamEnable"], 0))),
            (3, json!(pick_i(ask, &["text_mode", "textMode"], 0))),
            (4, json!(pick_str(ask, &["text"], ""))),
            (5, json!(pick_i(ask, &["error_code", "errorCode"], 0))),
            (6, json!(pick_i(ask, &["replace_from", "replaceFrom"], 0))),
            (7, json!(pick_i(ask, &["turn_id", "turnId"], 0))),
            (8, json!(pick_i(ask, &["id"], 0))),
        ]);
        fields.insert("2".into(), bytes_val(&enc_msg("EvenAIAskInfo", af)));
    }
    if let Some(reply) = record.get("reply").filter(|v| truthy(v)) {
        let rf = num_obj(vec![
            (1, json!(pick_i(reply, &["cmd_cnt", "cmdCnt"], 0))),
            (
                2,
                json!(pick_i(reply, &["stream_enable", "streamEnable"], 0)),
            ),
            (3, json!(pick_i(reply, &["text_mode", "textMode"], 0))),
            (4, json!(pick_str(reply, &["text"], ""))),
            (5, json!(pick_i(reply, &["error_code", "errorCode"], 0))),
            (6, json!(pick_i(reply, &["f_text_end", "fTextEnd"], 0))),
            (8, json!(pick_i(reply, &["turn_id", "turnId"], 0))),
            (9, json!(pick_i(reply, &["id"], 0))),
        ]);
        fields.insert("3".into(), bytes_val(&enc_msg("EvenAIReplyInfo", rf)));
    }
    if let Some(skill) = record.get("skill").filter(|v| truthy(v)) {
        fields.insert(
            "4".into(),
            bytes_val(&enc_msg("EvenAISkillInfo", evenai_skill_info_dict(skill))),
        );
    }
    if let Some(prompt) = record.get("prompt").filter(|v| truthy(v)) {
        let pf = num_obj(vec![
            (1, json!(pick_i(prompt, &["prompt_type", "promptType"], 0))),
            (2, json!(pick_i(prompt, &["error_code", "errorCode"], 0))),
            (3, json!(pick_i(prompt, &["turn_id"], 0))),
            (4, json!(pick_i(prompt, &["id"], 0))),
            (5, json!(pick_str(prompt, &["text"], ""))),
        ]);
        fields.insert("5".into(), bytes_val(&enc_msg("EvenAIPromptInfo", pf)));
    }
    if let Some(sw) = pick(record, &["agent_switch_info", "agentSwitchInfo"]).filter(|v| truthy(v))
    {
        let sf = num_obj(vec![
            (1, json!(pick_i(sw, &["id"], 0))),
            (2, json!(pick_str(sw, &["primary_text", "primaryText"], ""))),
            (
                3,
                json!(pick_str(sw, &["secondary_text", "secondaryText"], "")),
            ),
            (4, json!(pick_i(sw, &["anchor_id", "anchorId"], 0))),
        ]);
        fields.insert("6".into(), bytes_val(&enc_msg("EvenAIAgentSwitchInfo", sf)));
    }
    Value::Object(fields)
}

pub fn evenai_history_page_request(
    magic: i64,
    session_id: i64,
    request_id: i64,
    direction: i64,
    anchor_id: i64,
    max_records: i64,
) -> Vec<u8> {
    let req = enc_msg(
        "EvenAIHistoryPageRequest",
        num_obj(vec![
            (1, json!(request_id)),
            (2, json!(direction)),
            (3, json!(anchor_id)),
            (4, json!(max_records)),
        ]),
    );
    let hist = enc_msg(
        "EvenAIHistory",
        num_obj(vec![(1, json!(1)), (2, bytes_val(&req))]),
    );
    evenai_package(12, magic, 16, &hist, session_id)
}

pub fn evenai_history_page_item(
    magic: i64,
    session_id: i64,
    request_id: i64,
    direction: i64,
    item_index: i64,
    record: &Value,
    topic: Option<&Value>,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(request_id));
    fields.insert("2".into(), json!(direction));
    fields.insert("3".into(), json!(item_index));
    if let Some(t) = topic {
        if truthy(t) {
            fields.insert(
                "4".into(),
                bytes_val(&enc_msg("EvenAIHistoryTopic", history_topic_fields(t))),
            );
        }
    }
    fields.insert(
        "5".into(),
        bytes_val(&enc_msg(
            "EvenAIHistoryRecord",
            history_record_fields(record),
        )),
    );
    let item = enc_msg("EvenAIHistoryPageItem", Value::Object(fields));
    let hist = enc_msg(
        "EvenAIHistory",
        num_obj(vec![(1, json!(2)), (3, bytes_val(&item))]),
    );
    evenai_package(12, magic, 16, &hist, session_id)
}

#[allow(clippy::too_many_arguments)]
pub fn evenai_history_page_end(
    magic: i64,
    session_id: i64,
    request_id: i64,
    direction: i64,
    status: i64,
    item_count: i64,
    has_older: bool,
    has_newer: bool,
) -> Vec<u8> {
    let end = enc_msg(
        "EvenAIHistoryPageEnd",
        num_obj(vec![
            (1, json!(request_id)),
            (2, json!(direction)),
            (3, json!(status)),
            (4, json!(item_count)),
            (5, json!(if has_older { 1 } else { 0 })),
            (6, json!(if has_newer { 1 } else { 0 })),
        ]),
    );
    let hist = enc_msg(
        "EvenAIHistory",
        num_obj(vec![(1, json!(3)), (4, bytes_val(&end))]),
    );
    evenai_package(12, magic, 16, &hist, session_id)
}

pub fn evenai_agent_menu_request(magic: i64, session_id: i64) -> Vec<u8> {
    evenai_package(14, magic, 18, &[], session_id)
}

pub fn evenai_agent_menu(
    magic: i64,
    session_id: i64,
    revision: i64,
    current_agent_id: i64,
    items: &Value,
    command_id: i64,
) -> Vec<u8> {
    let arr: Vec<Value> = items
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|i| {
            num_obj(vec![
                (1, json!(pick_i(i, &["agent_id", "agentId"], 0))),
                (2, json!(pick_str(i, &["name"], ""))),
            ])
        })
        .collect();
    let body = enc_msg(
        "EvenAIAgentMenu",
        num_obj(vec![
            (1, json!(revision)),
            (2, json!(current_agent_id)),
            (3, Value::Array(arr)),
        ]),
    );
    evenai_package(command_id, magic, 17, &body, session_id)
}

pub fn evenai_agent_switch_request(
    magic: i64,
    session_id: i64,
    request_id: i64,
    revision: i64,
    agent_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "EvenAIAgentSwitchRequest",
        num_obj(vec![
            (1, json!(request_id)),
            (2, json!(revision)),
            (3, json!(agent_id)),
        ]),
    );
    evenai_package(15, magic, 19, &body, session_id)
}

pub fn evenai_agent_switch_response(
    magic: i64,
    session_id: i64,
    request_id: i64,
    result: i64,
    revision: i64,
    current_agent_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "EvenAIAgentSwitchResponse",
        num_obj(vec![
            (1, json!(request_id)),
            (2, json!(result)),
            (3, json!(revision)),
            (4, json!(current_agent_id)),
        ]),
    );
    evenai_package(16, magic, 20, &body, session_id)
}

pub fn evenai_agent_switch_info(
    magic: i64,
    session_id: i64,
    item_id: i64,
    primary_text: &str,
    secondary_text: &str,
    anchor_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "EvenAIAgentSwitchInfo",
        num_obj(vec![
            (1, json!(item_id)),
            (2, json!(primary_text)),
            (3, json!(secondary_text)),
            (4, json!(anchor_id)),
        ]),
    );
    evenai_package(17, magic, 21, &body, session_id)
}

pub fn split_utf8(text: &str, max_bytes: usize) -> Vec<String> {
    if text.is_empty() {
        return vec![String::new()];
    }
    if text.len() <= max_bytes {
        return vec![text.to_string()];
    }
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut size = 0usize;
    for ch in text.chars() {
        let len = ch.len_utf8();
        if size + len > max_bytes && !buf.is_empty() {
            out.push(std::mem::take(&mut buf));
            size = 0;
        }
        buf.push(ch);
        size += len;
    }
    if !buf.is_empty() {
        out.push(buf);
    }
    out
}

pub fn split_text(text: &str, max_bytes: usize) -> Vec<String> {
    split_utf8(text, max_bytes)
}

fn normalize_evenai_skill(sk: &mut Value) {
    let Some(obj) = sk.as_object_mut() else {
        return;
    };
    obj.insert("text".into(), json!(txt_value(obj.get("text"))));
    if let Some(au) = obj.get_mut("actionUi").and_then(|v| v.as_object_mut()) {
        au.insert(
            "primaryText".into(),
            json!(txt_value(au.get("primaryText"))),
        );
        au.insert(
            "secondaryText".into(),
            json!(txt_value(au.get("secondaryText"))),
        );
        if let Some(actions) = au.get_mut("actions").and_then(|v| v.as_array_mut()) {
            for act in actions {
                if let Some(ao) = act.as_object_mut() {
                    ao.insert("text".into(), json!(txt_value(ao.get("text"))));
                }
            }
        }
    }
    if let Some(iu) = obj.get_mut("itemListUi").and_then(|v| v.as_object_mut()) {
        iu.insert("resultText".into(), json!(txt_value(iu.get("resultText"))));
        if let Some(tl) = iu.get_mut("textList").and_then(|v| v.as_object_mut()) {
            let items: Vec<Value> = tl
                .get("items")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default()
                .iter()
                .map(|item| json!(txt_value(Some(item))))
                .collect();
            tl.insert("items".into(), Value::Array(items));
            let secondary: Vec<Value> = tl
                .get("secondaryTexts")
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default()
                .iter()
                .map(|item| json!(txt_value(Some(item))))
                .collect();
            tl.insert("secondaryTexts".into(), Value::Array(secondary));
        }
        if let Some(todo) = iu.get_mut("todoList").and_then(|v| v.as_object_mut()) {
            if let Some(items) = todo.get_mut("items").and_then(|v| v.as_array_mut()) {
                for item in items {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("title".into(), json!(txt_value(obj.get("title"))));
                        obj.insert(
                            "dueTimeText".into(),
                            json!(txt_value(obj.get("dueTimeText"))),
                        );
                    }
                }
            }
        }
        if let Some(cal) = iu.get_mut("calendarList").and_then(|v| v.as_object_mut()) {
            if let Some(items) = cal.get_mut("items").and_then(|v| v.as_array_mut()) {
                for item in items {
                    if let Some(obj) = item.as_object_mut() {
                        obj.insert("title".into(), json!(txt_value(obj.get("title"))));
                        obj.insert("timeText".into(), json!(txt_value(obj.get("timeText"))));
                        obj.insert(
                            "locationText".into(),
                            json!(txt_value(obj.get("locationText"))),
                        );
                    }
                }
            }
        }
    }
    if let Some(vu) = obj.get_mut("valueUi").and_then(|v| v.as_object_mut()) {
        vu.insert("resultText".into(), json!(txt_value(vu.get("resultText"))));
    }
    if let Some(fu) = obj.get_mut("featureUi").and_then(|v| v.as_object_mut()) {
        fu.insert(
            "primaryText".into(),
            json!(txt_value(fu.get("primaryText"))),
        );
        fu.insert(
            "secondaryText".into(),
            json!(txt_value(fu.get("secondaryText"))),
        );
    }
}

pub fn parse_evenai(payload: &[u8]) -> Value {
    let raw = decode_or_empty("EvenAIDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    out.insert("session_id".into(), json!(int_field(&raw, "sessionId", 0)));
    let command = command_name(0x07, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    if let Some(c) = raw.get("ctrl") {
        let trigger = c.get("triggerInfo").cloned().unwrap_or(json!({}));
        out.insert(
            "ctrl".into(),
            json!({
                "status": int_field(c, "status", 0),
                "error_code": int_field(c, "errorCode", 0),
                "trigger_source": trigger.get("source").cloned().unwrap_or(Value::Null),
                "display_layer": trigger.get("displayLayer").cloned().unwrap_or(Value::Null),
            }),
        );
    }
    if let Some(v) = raw.get("vadInfo") {
        out.insert("vad".into(), v.clone());
    }
    if let Some(a) = raw.get("askInfo") {
        let mut a = a.clone();
        if let Some(obj) = a.as_object_mut() {
            obj.insert("text".into(), json!(txt_value(obj.get("text"))));
        }
        out.insert("ask".into(), a);
    }
    if let Some(v) = raw.get("analyseInfo") {
        out.insert("analyse".into(), v.clone());
    }
    if let Some(r) = raw.get("replyInfo") {
        let mut r = r.clone();
        if let Some(obj) = r.as_object_mut() {
            obj.insert("text".into(), json!(txt_value(obj.get("text"))));
        }
        out.insert("reply".into(), r);
    }
    if let Some(sk) = raw.get("skillInfo") {
        let mut sk = sk.clone();
        normalize_evenai_skill(&mut sk);
        out.insert("skill".into(), sk);
    }
    if let Some(p) = raw.get("promptInfo") {
        let mut p = p.clone();
        if let Some(obj) = p.as_object_mut() {
            obj.insert("text".into(), json!(txt_value(obj.get("text"))));
        }
        out.insert("prompt".into(), p);
    }
    if let Some(v) = raw.get("event") {
        out.insert("event".into(), v.clone());
    }
    if let Some(v) = raw.get("heartbeat") {
        out.insert("heartbeat".into(), v.clone());
    }
    if let Some(r) = raw.get("resp") {
        out.insert("comm_error".into(), json!(int_field(r, "errorCode", 0)));
    }
    if let Some(v) = raw.get("config") {
        out.insert("config".into(), v.clone());
    }
    if let Some(h) = raw.get("homeInfo") {
        let mut h = h.clone();
        if let Some(obj) = h.as_object_mut() {
            obj.insert("greeting".into(), json!(txt_value(obj.get("greeting"))));
            if let Some(sugs) = obj.get_mut("suggestions").and_then(|v| v.as_array_mut()) {
                for s in sugs {
                    if let Some(so) = s.as_object_mut() {
                        so.insert("text".into(), json!(txt_value(so.get("text"))));
                    }
                }
            }
        }
        out.insert("home".into(), h);
    }
    if let Some(hist) = raw.get("history") {
        let mut hist = hist.clone();
        if let Some(pi) = hist
            .as_object_mut()
            .and_then(|o| o.get_mut("pageItem"))
            .and_then(|v| v.as_object_mut())
        {
            if let Some(topic) = pi.get_mut("topic").and_then(|v| v.as_object_mut()) {
                topic.insert("title".into(), json!(txt_value(topic.get("title"))));
                topic.insert("timeText".into(), json!(txt_value(topic.get("timeText"))));
            }
            if let Some(rec) = pi.get_mut("record").and_then(|v| v.as_object_mut()) {
                for side in ["ask", "reply"] {
                    if let Some(part) = rec.get_mut(side).and_then(|v| v.as_object_mut()) {
                        part.insert("text".into(), json!(txt_value(part.get("text"))));
                    }
                }
                if let Some(skill) = rec.get_mut("skill").and_then(|v| v.as_object_mut()) {
                    skill.insert("text".into(), json!(txt_value(skill.get("text"))));
                }
            }
        }
        out.insert("history".into(), hist);
    }
    if let Some(m) = raw.get("agentMenu") {
        let mut m = m.clone();
        if let Some(items) = m
            .as_object_mut()
            .and_then(|o| o.get_mut("items"))
            .and_then(|v| v.as_array_mut())
        {
            for item in items {
                if let Some(obj) = item.as_object_mut() {
                    obj.insert("name".into(), json!(txt_value(obj.get("name"))));
                }
            }
        }
        out.insert("agent_menu".into(), m);
    }
    if raw.get("agentMenuReq").is_some() {
        out.insert("agent_menu_req".into(), json!(true));
    }
    insert_if_present(&mut out, &raw, "agentSwitchReq", "agent_switch_req");
    insert_if_present(&mut out, &raw, "agentSwitchRsp", "agent_switch_rsp");
    if let Some(a) = raw.get("agentSwitchInfo") {
        let mut a = a.clone();
        if let Some(obj) = a.as_object_mut() {
            obj.insert(
                "primaryText".into(),
                json!(txt_value(obj.get("primaryText"))),
            );
            obj.insert(
                "secondaryText".into(),
                json!(txt_value(obj.get("secondaryText"))),
            );
        }
        out.insert("agent_switch_info".into(), a);
    }
    Value::Object(out)
}
// ---- Notification (0x04) + JSON --------------------------------------------

pub const DEFAULT_WHITELIST_APPS: &[(&str, &str)] = &[
    ("com.android.even_calendar", "Calendar"),
    ("com.android.even_phone", "Phone"),
    ("com.android.even_sms", "Messages"),
    ("com.google.android.gm", "Gmail"),
    ("com.kakao.talk", "KakaoTalk"),
    ("com.oddrealities.example.sample", "Odd Realities"),
];

pub fn json_quote(value: &str) -> String {
    let mut out = String::from("\"");
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{0008}' => out.push_str("\\b"),
            '\u{000c}' => out.push_str("\\f"),
            c if (c as u32) < 0x20 => {
                out.push_str(&format!("\\u{:04x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

pub fn whitelist_json(
    calendar_enable: bool,
    call_enable: bool,
    msg_enable: bool,
    ios_mail_enable: bool,
    app_enable: bool,
    apps: Option<&Value>,
) -> String {
    let items: Vec<(String, String)> = if let Some(apps) = apps {
        apps.as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|app| {
                if app.is_object() {
                    (pick_str(app, &["id"], ""), pick_str(app, &["name"], ""))
                } else if let Some(arr) = app.as_array() {
                    (
                        arr.first().map(|v| txt_value(Some(v))).unwrap_or_default(),
                        arr.get(1).map(|v| txt_value(Some(v))).unwrap_or_default(),
                    )
                } else {
                    (String::new(), String::new())
                }
            })
            .collect()
    } else {
        DEFAULT_WHITELIST_APPS
            .iter()
            .map(|(id, name)| (id.to_string(), name.to_string()))
            .collect()
    };
    let items: Vec<&(String, String)> = items.iter().take(60).collect();
    let apps_json = items
        .iter()
        .map(|(id, name)| {
            format!(
                "{{\"id\":{},\"name\":{}}}",
                json_quote(id),
                json_quote(name)
            )
        })
        .collect::<Vec<_>>()
        .join(",");
    format!(
        "{{\"calendar_enable\":{},\"call_enable\":{},\"msg_enable\":{},\"ios_mail_enable\":{},\"app\":{{\"enable\":{},\"list\":[{}]}}}}",
        calendar_enable, call_enable, msg_enable, ios_mail_enable, app_enable, apps_json
    )
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let mut y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    if m <= 2 {
        y += 1;
    }
    (y, m as u32, d as u32)
}

fn utc_parts(seconds: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = seconds.div_euclid(86_400);
    let secs = seconds.rem_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    let hour = (secs / 3600) as u32;
    let minute = ((secs % 3600) / 60) as u32;
    let second = (secs % 60) as u32;
    (year, month, day, hour, minute, second)
}

#[cfg(unix)]
fn local_parts(seconds: i64) -> Option<(i64, u32, u32, u32, u32, u32)> {
    use std::os::raw::{c_char, c_int, c_long};
    #[repr(C)]
    struct Tm {
        tm_sec: c_int,
        tm_min: c_int,
        tm_hour: c_int,
        tm_mday: c_int,
        tm_mon: c_int,
        tm_year: c_int,
        tm_wday: c_int,
        tm_yday: c_int,
        tm_isdst: c_int,
        tm_gmtoff: c_long,
        tm_zone: *const c_char,
    }
    unsafe extern "C" {
        fn localtime_r(timep: *const c_long, result: *mut Tm) -> *mut Tm;
    }
    let mut tm: Tm = unsafe { std::mem::zeroed() };
    let t = seconds as c_long;
    let res = unsafe { localtime_r(&t, &mut tm) };
    if res.is_null() {
        None
    } else {
        Some((
            tm.tm_year as i64 + 1900,
            (tm.tm_mon + 1) as u32,
            tm.tm_mday as u32,
            tm.tm_hour as u32,
            tm.tm_min as u32,
            tm.tm_sec as u32,
        ))
    }
}

pub fn date_text(time_ms: i64, utc: bool) -> String {
    let seconds = time_ms.div_euclid(1000);
    let (year, month, day, hour, minute, second) = if utc {
        utc_parts(seconds)
    } else {
        #[cfg(unix)]
        {
            local_parts(seconds).unwrap_or_else(|| utc_parts(seconds))
        }
        #[cfg(not(unix))]
        {
            utc_parts(seconds)
        }
    };
    format!("{year:04}{month:02}{day:02}T{hour:02}{minute:02}{second:02}")
}

#[allow(clippy::too_many_arguments)]
pub fn notification_json(
    msg_id: i64,
    app_identifier: &str,
    title: &str,
    message: &str,
    time_s: i64,
    date: Option<&str>,
    display_name: &str,
    subtitle: &str,
    action: i64,
    time_ms: Option<i64>,
) -> String {
    let date_owned;
    let date = match date {
        Some(d) => d,
        None => {
            let tm = time_ms.unwrap_or(time_s * 1000);
            date_owned = date_text(tm, true);
            &date_owned
        }
    };
    let message = message
        .replace("\r\n", "|")
        .replace('\n', "|")
        .replace('\r', "|");
    format!(
        "{{\"android_notification\":{{\"msg_id\":{},\"action\":{},\"app_identifier\":{},\"title\":{},\"subtitle\":{},\"message\":{},\"time_s\":{},\"date\":{},\"display_name\":{}}}}}",
        msg_id,
        action,
        json_quote(app_identifier),
        json_quote(title),
        json_quote(subtitle),
        json_quote(&message),
        time_s,
        json_quote(date),
        json_quote(display_name)
    )
}

pub fn parse_whitelist_json(raw: impl AsRef<[u8]>) -> Result<Value> {
    let text = String::from_utf8_lossy(raw.as_ref());
    Ok(serde_json::from_str(&text)?)
}

pub fn parse_notification_json(raw: impl AsRef<[u8]>) -> Result<Value> {
    let text = String::from_utf8_lossy(raw.as_ref());
    let data: Value = serde_json::from_str(&text)?;
    Ok(data.get("android_notification").cloned().unwrap_or(data))
}

pub fn parse_whitelist_apps(raw: Option<&str>) -> Option<Vec<Value>> {
    let raw = raw?;
    if raw.is_empty() {
        return None;
    }
    let mut apps = Vec::new();
    for line in raw.lines() {
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() >= 2 && !parts[0].trim().is_empty() {
            apps.push(json!({"id": parts[0], "name": parts[1]}));
        }
    }
    Some(apps)
}

pub fn encode_whitelist_apps(apps: &Value) -> String {
    let mut lines = Vec::new();
    for app in apps.as_array().cloned().unwrap_or_default().iter().take(60) {
        if app.is_object() {
            lines.push(format!(
                "{}\t{}",
                pick_str(app, &["id"], ""),
                pick_str(app, &["name"], "")
            ));
        } else if let Some(arr) = app.as_array() {
            lines.push(format!(
                "{}\t{}",
                arr.first().map(|v| txt_value(Some(v))).unwrap_or_default(),
                arr.get(1).map(|v| txt_value(Some(v))).unwrap_or_default()
            ));
        }
    }
    lines.join("\n")
}

pub fn notification_control(
    magic: i64,
    notif_enable: bool,
    auto_disp_enable: bool,
    disp_time: i64,
    avoid_disturb_enable: bool,
    error_code: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "NotificationControl",
        num_obj(vec![
            (1, json!(if notif_enable { 1 } else { 0 })),
            (2, json!(if auto_disp_enable { 1 } else { 0 })),
            (3, json!(disp_time)),
            (4, json!(error_code)),
            (5, json!(if avoid_disturb_enable { 1 } else { 0 })),
        ]),
    );
    pkg("NotificationDataPackage", 1, magic, Some(3), Some(body))
}

pub fn notification_whitelist_ctrl(magic: i64, disable: bool, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "NotificationWhitelistCtrl",
        num_obj(vec![
            (1, json!(if disable { 1 } else { 0 })),
            (2, json!(error_code)),
        ]),
    );
    pkg("NotificationDataPackage", 3, magic, Some(6), Some(body))
}

pub fn notification_whitelist_check(
    magic: i64,
    crc: i64,
    check_status: Option<i64>,
    error_code: i64,
) -> Vec<u8> {
    let mut fields = num_obj(vec![(1, json!(crc & 0xFFFF_FFFF)), (3, json!(error_code))]);
    if let Some(v) = check_status {
        fields.as_object_mut().unwrap().insert("2".into(), json!(v));
    }
    let body = enc_msg("NotificationWhitelistChk", fields);
    pkg("NotificationDataPackage", 4, magic, Some(7), Some(body))
}

pub fn notification_comm_response(magic: i64, command_id: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "NotificationCommRsp",
        num_obj(vec![(1, json!(command_id)), (2, json!(error_code))]),
    );
    pkg("NotificationDataPackage", 161, magic, Some(5), Some(body))
}

pub fn notification_ios(magic: i64, app_id: &str, display_name: &str, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "NotificationIOS",
        num_obj(vec![
            (1, json!(app_id)),
            (2, json!(display_name)),
            (3, json!(error_code)),
        ]),
    );
    pkg("NotificationDataPackage", 2, magic, Some(4), Some(body))
}

pub fn parse_notification(payload: &[u8]) -> Value {
    let raw = decode_or_empty("NotificationDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x04, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    insert_if_present(&mut out, &raw, "ctrl", "ctrl");
    insert_if_present(&mut out, &raw, "IOS", "ios");
    if let Some(r) = raw.get("resp") {
        out.insert(
            "comm_response".into(),
            json!({
                "command_id": int_field(r, "commandId", 0),
                "error_code": int_field(r, "errorCode", 0),
            }),
        );
    }
    if let Some(w) = raw.get("whitelistCtrl") {
        out.insert(
            "whitelist_ctrl".into(),
            json!({
                "whitelist_disable": int_field(w, "whitelistDisable", 0),
                "error_code": int_field(w, "errorCode", 0),
            }),
        );
    }
    if let Some(w) = raw.get("whitelistChk") {
        out.insert(
            "whitelist_check".into(),
            json!({
                "whitelist_crc": int_field(w, "whitelistCrc", 0),
                "check_status": int_field(w, "checkStatus", 0),
                "error_code": int_field(w, "errorCode", 0),
            }),
        );
    }
    Value::Object(out)
}

// ---- Translate (0x05) ------------------------------------------------------

#[allow(clippy::too_many_arguments)]
fn translate_control_body(
    cmd: i64,
    language_pair: Option<&str>,
    use_audio: Option<bool>,
    error_code: Option<i64>,
    lang_list: Option<&Value>,
    src_key: Option<&str>,
    dst_key: Option<&str>,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(cmd));
    if let Some(pair) = language_pair {
        fields.insert("2".into(), json!(pair));
    }
    if let Some(v) = use_audio {
        fields.insert("3".into(), json!(if v { 1 } else { 0 }));
    }
    if let Some(v) = error_code {
        fields.insert("4".into(), json!(v));
    }
    if let Some(list) = lang_list {
        if truthy(list) {
            let mut arr = Vec::new();
            if let Some(items) = list.as_array() {
                for i in items {
                    if i.is_object() {
                        arr.push(num_obj(vec![
                            (1, json!(pick_str(i, &["key"], ""))),
                            (2, json!(pick_str(i, &["text"], ""))),
                        ]));
                    } else if let Some(seq) = i.as_array() {
                        arr.push(num_obj(vec![
                            (
                                1,
                                json!(seq.first().map(|v| txt_value(Some(v))).unwrap_or_default()),
                            ),
                            (
                                2,
                                json!(seq.get(1).map(|v| txt_value(Some(v))).unwrap_or_default()),
                            ),
                        ]));
                    }
                }
            }
            fields.insert("5".into(), Value::Array(arr));
        }
    }
    if let Some(v) = src_key {
        fields.insert("6".into(), json!(v));
    }
    if let Some(v) = dst_key {
        fields.insert("7".into(), json!(v));
    }
    enc_msg("TranslateControl", Value::Object(fields))
}

#[allow(clippy::too_many_arguments)]
pub fn translate_ctrl(
    magic: i64,
    cmd: i64,
    language_pair: &str,
    use_audio: bool,
    error_code: Option<i64>,
    lang_list: Option<&Value>,
    src_key: Option<&str>,
    dst_key: Option<&str>,
) -> Vec<u8> {
    let body = translate_control_body(
        cmd,
        Some(language_pair),
        Some(use_audio),
        error_code,
        lang_list,
        src_key,
        dst_key,
    );
    pkg("TranslateDataPackage", 1, magic, Some(3), Some(body))
}

pub fn translate_open(magic: i64, language_pair: &str, use_audio: bool) -> Vec<u8> {
    translate_ctrl(magic, 1, language_pair, use_audio, None, None, None, None)
}

pub fn translate_close(magic: i64) -> Vec<u8> {
    translate_ctrl(magic, 2, "en-ja", true, None, None, None, None)
}

pub fn translate_pause(magic: i64) -> Vec<u8> {
    translate_ctrl(magic, 3, "en-ja", true, None, None, None, None)
}

pub fn translate_resume(magic: i64) -> Vec<u8> {
    translate_ctrl(magic, 4, "en-ja", true, None, None, None, None)
}

pub fn translate_result(
    magic: i64,
    src_text: &str,
    dst_text: &str,
    error_code: i64,
    end_flag: i64,
    speaker: &str,
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(src_text)),
        (2, json!(dst_text)),
        (3, json!(error_code)),
        (4, json!(end_flag)),
    ]);
    if !speaker.is_empty() {
        fields
            .as_object_mut()
            .unwrap()
            .insert("5".into(), json!(speaker));
    }
    let body = enc_msg("TranslateResult", fields);
    pkg("TranslateDataPackage", 2, magic, Some(4), Some(body))
}

pub fn translate_notify(magic: i64, cmd: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "TranslateNotify",
        num_obj(vec![(1, json!(cmd)), (2, json!(error_code))]),
    );
    pkg("TranslateDataPackage", 161, magic, Some(5), Some(body))
}

pub fn translate_mode_switch(magic: i64, mode: i64) -> Vec<u8> {
    let body = enc_msg("TranslateModeSwitch", num_obj(vec![(1, json!(mode))]));
    pkg("TranslateDataPackage", 163, magic, Some(6), Some(body))
}

pub fn translate_lang_switch_request(magic: i64, lang_key: &str) -> Vec<u8> {
    let body = enc_msg(
        "TranslateLangSwitchRequest",
        num_obj(vec![(1, json!(lang_key))]),
    );
    pkg("TranslateDataPackage", 164, magic, Some(9), Some(body))
}

pub fn translate_lang_switch_response(magic: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "TranslateLangSwitchResponse",
        num_obj(vec![(1, json!(error_code))]),
    );
    pkg("TranslateDataPackage", 165, magic, Some(10), Some(body))
}

pub fn translate_response(magic: i64, error_code: i64) -> Vec<u8> {
    let body = enc_msg("TranslateResp", num_obj(vec![(1, json!(error_code))]));
    pkg("TranslateDataPackage", 2, magic, Some(7), Some(body))
}

pub fn translate_heartbeat(magic: i64) -> Vec<u8> {
    pkg(
        "TranslateDataPackage",
        255,
        magic,
        Some(8),
        Some(Vec::new()),
    )
}

pub fn parse_translate(payload: &[u8]) -> Value {
    let raw = decode_or_empty("TranslateDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x05, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    if let Some(c) = raw.get("ctrl") {
        let lang_list: Vec<Value> = c
            .get("langList")
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default()
            .iter()
            .map(|x| {
                json!({
                    "key": txt(x, "key"),
                    "text": txt(x, "text"),
                })
            })
            .collect();
        out.insert(
            "ctrl".into(),
            json!({
                "cmd": int_field(c, "cmd", 0),
                "language_pair": txt(c, "languagePair"),
                "use_audio": c.get("useAudio").cloned().unwrap_or(Value::Null),
                "error_code": c.get("errorCode").cloned().unwrap_or(Value::Null),
                "lang_list": lang_list,
                "src_key": txt(c, "srcKey"),
                "dst_key": txt(c, "dstKey"),
            }),
        );
    }
    if let Some(r) = raw.get("result") {
        out.insert(
            "result".into(),
            json!({
                "src_text": txt(r, "srcText"),
                "dst_text": txt(r, "dstText"),
                "error_code": int_field(r, "errorCode", 0),
                "end_flag": int_field(r, "endFlag", 0),
                "speaker": txt(r, "speaker"),
            }),
        );
    }
    insert_if_present(&mut out, &raw, "notify", "notify");
    if let Some(m) = raw.get("modeSwitch") {
        out.insert("mode".into(), json!(int_field(m, "mode", 0)));
    }
    if let Some(r) = raw.get("resp") {
        out.insert("resp_error".into(), json!(int_field(r, "errorCode", 0)));
    }
    if raw.get("heartbeat").is_some() {
        out.insert("heartbeat".into(), json!(true));
    }
    if let Some(l) = raw.get("langSwitchReq") {
        out.insert("lang_switch_key".into(), json!(txt(l, "langKey")));
    }
    if let Some(l) = raw.get("langSwitchRsp") {
        out.insert(
            "lang_switch_error".into(),
            json!(int_field(l, "errorCode", 0)),
        );
    }
    Value::Object(out)
}

// ---- Teleprompt (0x06) -----------------------------------------------------

pub fn teleprompt_setting_dict(s: Option<&Value>) -> Vec<u8> {
    let empty = json!({});
    let s = s.unwrap_or(&empty);
    enc_msg(
        "TelepromptSetting",
        num_obj(vec![
            (1, json!(pick_i(s, &["mode"], 1))),
            (2, json!(pick_i(s, &["start_page_id", "startPageId"], 0))),
            (3, json!(pick_i(s, &["start_line_id", "startLineId"], 0))),
            (4, json!(pick_i(s, &["total_pages", "totalPages"], 0))),
            (5, json!(pick_i(s, &["total_lines", "totalLines"], 0))),
            (6, json!(pick_i(s, &["display_width", "displayWidth"], 0))),
            (
                7,
                json!(pick_i(s, &["scroll_interval_ms", "scrollIntervalMs"], 0)),
            ),
            (
                8,
                json!(pick_i(s, &["countdown_seconds", "countdownSeconds"], 0)),
            ),
            (9, json!(pick_i(s, &["display_lines", "displayLines"], 0))),
            (10, json!(pick_i(s, &["scroll_mode", "scrollMode"], 0))),
        ]),
    )
}

pub fn teleprompt_control(
    magic: i64,
    cmd: i64,
    setting: Option<&Value>,
    command_id: i64,
    error_code: Option<i64>,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(cmd));
    if let Some(setting) = setting {
        fields.insert(
            "2".into(),
            bytes_val(&teleprompt_setting_dict(Some(setting))),
        );
    }
    if let Some(v) = error_code {
        fields.insert("3".into(), json!(v));
    }
    let body = enc_msg("TelepromptControl", Value::Object(fields));
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn teleprompt_start(magic: i64, setting: Option<&Value>, command_id: i64) -> Vec<u8> {
    let empty = json!({});
    let setting = setting.unwrap_or(&empty);
    teleprompt_control(magic, 1, Some(setting), command_id, None)
}

pub fn teleprompt_pause(magic: i64, command_id: i64) -> Vec<u8> {
    teleprompt_control(magic, 2, None, command_id, None)
}

pub fn teleprompt_resume(magic: i64, command_id: i64) -> Vec<u8> {
    teleprompt_control(magic, 3, None, command_id, None)
}

pub fn teleprompt_close(magic: i64, command_id: i64) -> Vec<u8> {
    teleprompt_control(magic, 4, None, command_id, None)
}

fn str_or_bytes(value: Option<&Value>) -> Value {
    match value {
        None | Some(Value::Null) => json!(""),
        Some(Value::String(s)) => json!(s),
        Some(Value::Array(_)) => value.unwrap().clone(),
        Some(other) => json!(txt_value(Some(other))),
    }
}

pub fn teleprompt_file_list(magic: i64, files: &Value, menu_mode: i64, command_id: i64) -> Vec<u8> {
    let arr: Vec<Value> = files
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|f| {
            let file_id = pick(f, &["file_id", "fileId"])
                .cloned()
                .unwrap_or_else(|| json!(""));
            let filename = pick(f, &["filename"]).cloned().unwrap_or_else(|| json!(""));
            num_obj(vec![
                (1, str_or_bytes(Some(&file_id))),
                (2, str_or_bytes(Some(&filename))),
            ])
        })
        .collect();
    let menu = enc_msg("TelepromptMenuConfig", num_obj(vec![(1, json!(menu_mode))]));
    let body = enc_msg(
        "TelepromptFileList",
        num_obj(vec![(1, Value::Array(arr)), (2, bytes_val(&menu))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn teleprompt_file_list_request(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(8),
        Some(Vec::new()),
    )
}

pub fn teleprompt_file_select(magic: i64, file_id: &str, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TelepromptFileSelect", num_obj(vec![(1, json!(file_id))]));
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(9),
        Some(body),
    )
}

pub fn teleprompt_page_data(
    magic: i64,
    page_id: i64,
    page_line_count: i64,
    page_text: &str,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptPageData",
        num_obj(vec![
            (1, json!(page_id)),
            (2, json!(page_line_count)),
            (3, json!(page_text)),
        ]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn teleprompt_page_data_request(magic: i64, page_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptPageDataRequest",
        num_obj(vec![(1, json!(page_id))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(10),
        Some(body),
    )
}

pub fn teleprompt_ai_sync(
    magic: i64,
    page_id: i64,
    line_id: i64,
    char_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptAISync",
        num_obj(vec![
            (1, json!(page_id)),
            (2, json!(line_id)),
            (3, json!(char_id)),
        ]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(6),
        Some(body),
    )
}

pub fn teleprompt_status_notify(magic: i64, cmd: i64, err_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptStatusNotify",
        num_obj(vec![(1, json!(cmd)), (2, json!(err_code))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(7),
        Some(body),
    )
}

pub fn teleprompt_scroll_sync(magic: i64, page_id: i64, line_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptScrollSync",
        num_obj(vec![(1, json!(page_id)), (2, json!(line_id))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(11),
        Some(body),
    )
}

pub fn teleprompt_comm_resp(magic: i64, err_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TelepromptCommResp", num_obj(vec![(1, json!(err_code))]));
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(12),
        Some(body),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn teleprompt_heartbeat(
    magic: i64,
    app_page_id: i64,
    app_line_id: i64,
    os_page_id: i64,
    os_line_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptHeartBeat",
        num_obj(vec![
            (1, json!(app_page_id)),
            (2, json!(app_line_id)),
            (3, json!(os_page_id)),
            (4, json!(os_line_id)),
        ]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(13),
        Some(body),
    )
}

pub fn teleprompt_page_load_done(
    magic: i64,
    start_page_id: i64,
    end_page_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptPageLoadDone",
        num_obj(vec![(1, json!(start_page_id)), (2, json!(end_page_id))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(14),
        Some(body),
    )
}

pub fn teleprompt_mode_switch_request(magic: i64, mode: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptModeSwitchRequest",
        num_obj(vec![(1, json!(mode))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(15),
        Some(body),
    )
}

pub fn teleprompt_mode_switch_response(magic: i64, err_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptModeSwitchResponse",
        num_obj(vec![(1, json!(err_code))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(16),
        Some(body),
    )
}

pub fn teleprompt_end_session_request(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(17),
        Some(Vec::new()),
    )
}

pub fn teleprompt_global_mode_update(magic: i64, mode: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TelepromptGlobalModeUpdate",
        num_obj(vec![(1, json!(mode))]),
    );
    pkg(
        "TelepromptDataPackage",
        command_id,
        magic,
        Some(18),
        Some(body),
    )
}

pub fn parse_teleprompt(payload: &[u8]) -> Value {
    let raw = decode_or_empty("TelepromptDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x06, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    insert_if_present(&mut out, &raw, "ctrl", "ctrl");
    let mapping = [
        ("fileList", "file_list"),
        ("pageData", "page_data"),
        ("aiSync", "ai_sync"),
        ("statusNotify", "status_notify"),
        ("pageDataReq", "page_data_req"),
        ("scrollSync", "scroll_sync"),
        ("commResp", "comm_resp"),
        ("heartBeat", "heartbeat"),
        ("loadDone", "load_done"),
        ("modeSwitchReq", "mode_switch_req"),
        ("modeSwitchRsp", "mode_switch_rsp"),
        ("globalModeUpdate", "global_mode"),
    ];
    for (field, key) in mapping {
        insert_if_present(&mut out, &raw, field, key);
    }
    if let Some(fl) = out.get_mut("file_list").and_then(|v| v.as_object_mut()) {
        if let Some(files) = fl.get_mut("files").and_then(|v| v.as_array_mut()) {
            for f in files {
                if let Some(obj) = f.as_object_mut() {
                    let file_id = txt_value(obj.get("fileId"));
                    let filename = txt_value(obj.get("filename"));
                    obj.insert("fileId".into(), json!(file_id));
                    obj.insert("filename".into(), json!(filename));
                }
            }
        }
    }
    if let Some(pd) = out.get_mut("page_data").and_then(|v| v.as_object_mut()) {
        let page_text = txt_value(pd.get("pageText"));
        pd.insert("pageText".into(), json!(page_text));
    }
    if let Some(fs) = raw.get("fileSelect") {
        out.insert("file_select".into(), json!(txt(fs, "fileId")));
    }
    for (field, key) in [
        ("fileListReq", "file_list_req"),
        ("endSessionReq", "end_session_req"),
    ] {
        if raw.get(field).is_some() {
            out.insert(key.into(), json!(true));
        }
    }
    Value::Object(out)
}

// ---- Navigation (0x08) -----------------------------------------------------

pub fn navigation_package(
    cmd: i64,
    magic: i64,
    field_tag: Option<u32>,
    body: Option<&[u8]>,
) -> Vec<u8> {
    pkg(
        "navigation_main_msg_ctx",
        cmd,
        magic,
        field_tag,
        body.map(|b| b.to_vec()),
    )
}

pub fn navigation_heartbeat(magic: i64) -> Vec<u8> {
    navigation_package(0, magic, None, None)
}

pub fn navigation_start(magic: i64) -> Vec<u8> {
    navigation_package(5, magic, None, None)
}

pub fn navigation_start_error(
    magic: i64,
    error_code: i64,
    message: &str,
    error_index: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "extend_info_msg",
        num_obj(vec![
            (1, json!(error_code)),
            (2, json!(message)),
            (3, json!(error_index)),
        ]),
    );
    navigation_package(6, magic, Some(3), Some(&body))
}

pub fn navigation_favorite_list(
    magic: i64,
    locations: &Value,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let locs = locations.as_array().cloned().unwrap_or_default();
    let mut names = Vec::new();
    let mut icons = Vec::new();
    for l in &locs {
        if l.is_object() {
            names.push(json!(pick_str(l, &["name"], "")));
            icons.push(json!(pick_i(l, &["icon"], 0)));
        } else if let Some(arr) = l.as_array() {
            names.push(json!(
                arr.first().map(|v| txt_value(Some(v))).unwrap_or_default()
            ));
            icons.push(json!(arr.get(1).and_then(json_i64).unwrap_or(0)));
        }
    }
    let body = enc_msg(
        "LocationList_msg",
        num_obj(vec![
            (1, json!(locs.len())),
            (2, Value::Array(names)),
            (3, Value::Array(icons)),
            (4, json!(error_code)),
        ]),
    );
    navigation_package(command_id, magic, Some(4), Some(&body))
}

pub fn navigation_select_location(
    magic: i64,
    location_name: &str,
    index: i64,
    navigate_method: i64,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "os_select_location_msg",
        num_obj(vec![
            (1, json!(location_name)),
            (3, json!(index)),
            (4, json!(navigate_method)),
            (2, json!(error_code)),
        ]),
    );
    navigation_package(command_id, magic, Some(8), Some(&body))
}

pub fn navigation_basic_info(
    magic: i64,
    info: Option<&Value>,
    basic_info_index: i64,
    command_id: i64,
) -> Vec<u8> {
    let empty = json!({});
    let info = info.unwrap_or(&empty);
    let body = enc_msg(
        "basic_info_msg",
        num_obj(vec![
            (
                1,
                json!(pick_i(
                    info,
                    &["direction_sign_index", "directionSignIndex"],
                    0
                )),
            ),
            (2, json!(pick_str(info, &["distance"], ""))),
            (3, json!(pick_str(info, &["road_name", "roadName"], ""))),
            (4, json!(pick_str(info, &["spend_time", "spendTime"], ""))),
            (
                5,
                json!(pick_str(info, &["remain_distance", "remainDistance"], "")),
            ),
            (6, json!(pick_str(info, &["eta_time", "etaTime"], ""))),
            (7, json!(pick_str(info, &["speed"], ""))),
            (8, json!(pick_i(info, &["method", "navigateWorkMethod"], 0))),
            (9, json!(pick_i(info, &["error_code", "errorCode"], 0))),
            (10, json!(basic_info_index)),
        ]),
    );
    navigation_package(command_id, magic, Some(5), Some(&body))
}

#[allow(clippy::too_many_arguments)]
pub fn navigation_max_map(
    magic: i64,
    session_id: i64,
    total_size: i64,
    fragment_index: i64,
    data: &[u8],
    compress_mode: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "max_map_msg",
        num_obj(vec![
            (1, json!(session_id)),
            (2, json!(total_size)),
            (3, json!(compress_mode)),
            (4, json!(fragment_index)),
            (5, json!(data.len())),
            (6, bytes_val(data)),
        ]),
    );
    navigation_package(command_id, magic, Some(7), Some(&body))
}

#[allow(clippy::too_many_arguments)]
pub fn navigation_mini_map(
    magic: i64,
    map_size: i64,
    data: &[u8],
    compress_mode: i64,
    session_id: i64,
    fragment_index: i64,
    packet_size: Option<i64>,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "mini_map_msg",
        num_obj(vec![
            (1, json!(map_size)),
            (2, json!(compress_mode)),
            (3, bytes_val(data)),
            (4, json!(0)),
            (7, json!(session_id)),
            (8, json!(fragment_index)),
            (9, json!(packet_size.unwrap_or(data.len() as i64))),
        ]),
    );
    navigation_package(command_id, magic, Some(6), Some(&body))
}

pub fn navigation_view(magic: i64, view_index: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("view_info_msg", num_obj(vec![(1, json!(view_index))]));
    navigation_package(command_id, magic, Some(9), Some(&body))
}

pub fn navigation_compass(magic: i64, compass_index: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("compass_info_msg", num_obj(vec![(1, json!(compass_index))]));
    navigation_package(command_id, magic, Some(10), Some(&body))
}

pub fn navigation_switch_transport(magic: i64, method: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "switch_transport_method_info_msg",
        num_obj(vec![(1, json!(method))]),
    );
    navigation_package(command_id, magic, Some(11), Some(&body))
}

pub fn navigation_switch_transport_response(magic: i64, status: i64) -> Vec<u8> {
    let body = enc_msg(
        "switch_transport_method_response_info_msg",
        num_obj(vec![(1, json!(status))]),
    );
    navigation_package(19, magic, Some(12), Some(&body))
}

pub fn navigation_recalc(magic: i64) -> Vec<u8> {
    navigation_package(10, magic, None, None)
}

pub fn navigation_arrive(magic: i64) -> Vec<u8> {
    navigation_package(11, magic, None, None)
}

pub fn navigation_stop(magic: i64) -> Vec<u8> {
    navigation_package(12, magic, None, None)
}

pub fn parse_navigation(payload: &[u8]) -> Value {
    let raw = decode_or_empty("navigation_main_msg_ctx", payload);
    let cmd = int_field(&raw, "cmd", 0);
    let command = command_name(0x08, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    json!({
        "command_id": cmd,
        "magic": int_field(&raw, "magicRandom", 0),
        "command": command,
        "raw": raw,
    })
}

// ---- Transcribe (0x0A) -----------------------------------------------------

pub fn transcribe_control(
    magic: i64,
    cmd: i64,
    note_idx: i64,
    command_id: i64,
    error_code: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TranscribeControl",
        num_obj(vec![
            (1, json!(cmd)),
            (2, json!(note_idx)),
            (3, json!(error_code)),
        ]),
    );
    pkg(
        "TranscribeDataPackage",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn transcribe_start(magic: i64, note_idx: i64, command_id: i64) -> Vec<u8> {
    transcribe_control(magic, 1, note_idx, command_id, 0)
}

pub fn transcribe_pause(magic: i64, command_id: i64) -> Vec<u8> {
    transcribe_control(magic, 3, 0, command_id, 0)
}

pub fn transcribe_resume(magic: i64, command_id: i64) -> Vec<u8> {
    transcribe_control(magic, 4, 0, command_id, 0)
}

pub fn transcribe_stop(magic: i64, command_id: i64) -> Vec<u8> {
    transcribe_control(magic, 5, 0, command_id, 0)
}

pub fn transcribe_close(magic: i64, command_id: i64) -> Vec<u8> {
    transcribe_control(magic, 2, 0, command_id, 0)
}

pub fn transcribe_result(
    magic: i64,
    text: &str,
    end_flag: i64,
    error_code: i64,
    speaker: &str,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = num_obj(vec![
        (1, json!(text)),
        (2, json!(error_code)),
        (3, json!(end_flag)),
    ]);
    if !speaker.is_empty() {
        fields
            .as_object_mut()
            .unwrap()
            .insert("4".into(), json!(speaker));
    }
    let body = enc_msg("TranscribeResult", fields);
    pkg(
        "TranscribeDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn transcribe_notify(magic: i64, cmd: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TranscribeNotify",
        num_obj(vec![(1, json!(cmd)), (2, json!(error_code))]),
    );
    pkg(
        "TranscribeDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn transcribe_response(magic: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TranscribeResp", num_obj(vec![(1, json!(error_code))]));
    pkg(
        "TranscribeDataPackage",
        command_id,
        magic,
        Some(6),
        Some(body),
    )
}

pub fn transcribe_heartbeat(magic: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TranscribeHeartBeat", num_obj(vec![(1, json!(error_code))]));
    pkg(
        "TranscribeDataPackage",
        command_id,
        magic,
        Some(7),
        Some(body),
    )
}

pub fn parse_transcribe(payload: &[u8]) -> Value {
    let raw = decode_or_empty("TranscribeDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x0A, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    insert_if_present(&mut out, &raw, "ctrl", "ctrl");
    if let Some(r) = raw.get("result") {
        let mut r = r.clone();
        if let Some(obj) = r.as_object_mut() {
            let text = txt_value(obj.get("text"));
            let speaker = txt_value(obj.get("speaker"));
            obj.insert("text".into(), json!(text));
            obj.insert("speaker".into(), json!(speaker));
        }
        out.insert("result".into(), r);
    }
    insert_if_present(&mut out, &raw, "notify", "notify");
    if let Some(r) = raw.get("resp") {
        out.insert("resp_error".into(), json!(int_field(r, "errorCode", 0)));
    }
    insert_if_present(&mut out, &raw, "heartbeat", "heartbeat");
    Value::Object(out)
}
// ---- Conversate (0x0B) -----------------------------------------------------

pub fn conversate_settings_dict(settings: Option<&Value>) -> Vec<u8> {
    let empty = json!({});
    let s = settings.unwrap_or(&empty);
    enc_msg(
        "ConversateSettings",
        num_obj(vec![
            (1, json!(pick_i(s, &["ai_cue", "aiCue"], 1))),
            (2, json!(pick_i(s, &["transcribe"], 1))),
            (3, json!(pick_i(s, &["auto_pop_en", "autoPopEn"], 0))),
            (4, json!(pick_i(s, &["use_audio", "useAudio"], 1))),
            (5, json!(pick_i(s, &["cue_duration", "cueDuration"], 0))),
        ]),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn conversate_control(
    magic: i64,
    cmd: i64,
    settings: Option<&Value>,
    command_id: i64,
    note_info: Option<&Value>,
    error_code: Option<i64>,
    pro_status: Option<i64>,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(cmd));
    if let Some(settings) = settings {
        fields.insert(
            "2".into(),
            bytes_val(&conversate_settings_dict(Some(settings))),
        );
    }
    if let Some(note_info) = note_info {
        let mut nf = Map::new();
        if let Some(title) = note_info.get("title").filter(|v| !v.is_null()) {
            nf.insert("1".into(), str_or_bytes(Some(title)));
        }
        if let Some(v) = pick(note_info, &["total_packets", "totalPackets"]) {
            nf.insert("2".into(), v.clone());
        }
        fields.insert(
            "3".into(),
            bytes_val(&enc_msg("ConversatePrepNote", Value::Object(nf))),
        );
    }
    if let Some(v) = error_code {
        fields.insert("4".into(), json!(v));
    }
    if let Some(v) = pro_status {
        fields.insert("7".into(), json!(v));
    }
    let body = enc_msg("ConversateControl", Value::Object(fields));
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn conversate_start(magic: i64, settings: Option<&Value>, command_id: i64) -> Vec<u8> {
    conversate_control(magic, 1, settings, command_id, None, None, None)
}

pub fn conversate_close(magic: i64, command_id: i64) -> Vec<u8> {
    conversate_control(magic, 2, None, command_id, None, None, None)
}

pub fn conversate_pause(magic: i64, command_id: i64) -> Vec<u8> {
    conversate_control(magic, 3, None, command_id, None, None, None)
}

pub fn conversate_resume(magic: i64, command_id: i64) -> Vec<u8> {
    conversate_control(magic, 4, None, command_id, None, None, None)
}

pub fn conversate_config(magic: i64, settings: Option<&Value>, command_id: i64) -> Vec<u8> {
    conversate_control(magic, 5, settings, command_id, None, None, None)
}

pub fn conversate_comm_resp(magic: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("ConversateCommResp", num_obj(vec![(1, json!(error_code))]));
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(10),
        Some(body),
    )
}

pub fn conversate_heartbeat(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(11),
        Some(Vec::new()),
    )
}

pub fn conversate_status_notify(magic: i64, cmd: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "ConversateStatusNotify",
        num_obj(vec![(1, json!(cmd)), (2, json!(error_code))]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(9),
        Some(body),
    )
}

pub fn conversate_tag_data(
    magic: i64,
    tag_type: i64,
    tag_text: &str,
    tag_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = num_obj(vec![(1, json!(tag_type)), (2, json!(tag_text))]);
    if tag_id != 0 {
        fields
            .as_object_mut()
            .unwrap()
            .insert("4".into(), json!(tag_id));
    }
    let body = enc_msg("ConversateTagData", fields);
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(7),
        Some(body),
    )
}

pub fn conversate_transcribe_data(
    magic: i64,
    text: &str,
    end_flag: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "ConversateTranscribeData",
        num_obj(vec![(1, json!(text)), (2, json!(end_flag))]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(8),
        Some(body),
    )
}

pub fn conversate_prep_note_list(
    magic: i64,
    items: &Value,
    select_id: i64,
    menu_config: Option<&Value>,
    command_id: i64,
) -> Vec<u8> {
    let list: Vec<Value> = items
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|i| {
            num_obj(vec![
                (1, json!(pick_i(i, &["id"], 0))),
                (2, json!(pick_str(i, &["title"], ""))),
            ])
        })
        .collect();
    let mut fields = num_obj(vec![(1, Value::Array(list)), (2, json!(select_id))]);
    if let Some(menu_config) = menu_config.filter(|v| truthy(v)) {
        let mut mc = Map::new();
        mc.insert("1".into(), json!(pick_i(menu_config, &["transcribe"], 1)));
        mc.insert(
            "2".into(),
            json!(pick_i(menu_config, &["ai_cue", "aiCue"], 1)),
        );
        let langs = pick(menu_config, &["lang_list", "langList"])
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        if !langs.is_empty() {
            let arr: Vec<Value> = langs
                .iter()
                .map(|l| {
                    num_obj(vec![
                        (1, json!(pick_str(l, &["key"], ""))),
                        (2, json!(pick_str(l, &["text"], ""))),
                    ])
                })
                .collect();
            mc.insert("3".into(), Value::Array(arr));
        }
        if let Some(cur) = pick(menu_config, &["cur_lang_key", "curLangKey"]) {
            if truthy(cur) {
                mc.insert("4".into(), str_or_bytes(Some(cur)));
            }
        }
        fields.as_object_mut().unwrap().insert(
            "3".into(),
            bytes_val(&enc_msg("ConversateMenuConfig", Value::Object(mc))),
        );
    }
    let body = enc_msg("ConversatePrepNoteList", fields);
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn conversate_prep_note_list_request(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(4),
        Some(Vec::new()),
    )
}

pub fn conversate_prep_note_select(
    magic: i64,
    is_skip: i64,
    select_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "ConversatePrepNoteSelect",
        num_obj(vec![(1, json!(is_skip)), (2, json!(select_id))]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(6),
        Some(body),
    )
}

pub fn conversate_interface_switch_request(
    magic: i64,
    transcribe: i64,
    ai_cue: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "ConversateInterfaceSwitchRequest",
        num_obj(vec![(1, json!(transcribe)), (2, json!(ai_cue))]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(14),
        Some(body),
    )
}

pub fn conversate_lang_switch_request(magic: i64, lang_key: &str, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "ConversateLangSwitchRequest",
        num_obj(vec![(1, json!(lang_key))]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(16),
        Some(body),
    )
}

pub fn conversate_end_session_request(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(18),
        Some(Vec::new()),
    )
}

pub fn conversate_prep_note_packet(
    magic: i64,
    packet_index: i64,
    text: &str,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "ConversatePrepNotePacket",
        num_obj(vec![(1, json!(packet_index)), (2, json!(text))]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(13),
        Some(body),
    )
}

pub fn conversate_interface_switch_response(
    magic: i64,
    error_code: i64,
    transcribe: i64,
    ai_cue: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "ConversateInterfaceSwitchResponse",
        num_obj(vec![
            (1, json!(error_code)),
            (2, json!(transcribe)),
            (3, json!(ai_cue)),
        ]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(15),
        Some(body),
    )
}

pub fn conversate_lang_switch_response(magic: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "ConversateLangSwitchResponse",
        num_obj(vec![(1, json!(error_code))]),
    );
    pkg(
        "ConversateDataPackage",
        command_id,
        magic,
        Some(17),
        Some(body),
    )
}

pub fn parse_conversate(payload: &[u8]) -> Value {
    let raw = decode_or_empty("ConversateDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x0B, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    insert_if_present(&mut out, &raw, "ctrl", "ctrl");
    let mapping = [
        ("prepNoteList", "prep_note_list"),
        ("prepNoteSelect", "prep_note_select"),
        ("tagData", "tag_data"),
        ("transcribeData", "transcribe_data"),
        ("statusNotify", "status_notify"),
        ("commResp", "comm_resp"),
        ("tagTrackingData", "tag_tracking"),
        ("prepNotePacket", "prep_note_packet"),
        ("interfaceSwitchReq", "interface_switch_req"),
        ("interfaceSwitchRsp", "interface_switch_rsp"),
        ("langSwitchReq", "lang_switch_req"),
        ("langSwitchRsp", "lang_switch_rsp"),
    ];
    for (field, key) in mapping {
        insert_if_present(&mut out, &raw, field, key);
    }
    if let Some(pnl) = out
        .get_mut("prep_note_list")
        .and_then(|v| v.as_object_mut())
    {
        if let Some(list) = pnl.get_mut("list").and_then(|v| v.as_array_mut()) {
            for item in list {
                if let Some(obj) = item.as_object_mut() {
                    let title = txt_value(obj.get("title"));
                    obj.insert("title".into(), json!(title));
                }
            }
        }
        if let Some(mc) = pnl.get_mut("menuConfig").and_then(|v| v.as_object_mut()) {
            let cur = txt_value(mc.get("curLangKey"));
            mc.insert("curLangKey".into(), json!(cur));
            if let Some(langs) = mc.get_mut("langList").and_then(|v| v.as_array_mut()) {
                for lang in langs {
                    if let Some(obj) = lang.as_object_mut() {
                        let key = txt_value(obj.get("key"));
                        let text = txt_value(obj.get("text"));
                        obj.insert("key".into(), json!(key));
                        obj.insert("text".into(), json!(text));
                    }
                }
            }
        }
    }
    if let Some(td) = out.get_mut("tag_data").and_then(|v| v.as_object_mut()) {
        let text = txt_value(td.get("tagText"));
        td.insert("tagText".into(), json!(text));
    }
    if let Some(td) = out
        .get_mut("transcribe_data")
        .and_then(|v| v.as_object_mut())
    {
        let text = txt_value(td.get("transcribeText"));
        td.insert("transcribeText".into(), json!(text));
    }
    if let Some(p) = out
        .get_mut("prep_note_packet")
        .and_then(|v| v.as_object_mut())
    {
        let text = txt_value(p.get("text"));
        p.insert("text".into(), json!(text));
    }
    if let Some(l) = out
        .get_mut("lang_switch_req")
        .and_then(|v| v.as_object_mut())
    {
        let key = txt_value(l.get("langKey"));
        l.insert("langKey".into(), json!(key));
    }
    for (field, key) in [
        ("prepNoteListRequest", "prep_note_list_request"),
        ("heartBeat", "heartbeat"),
        ("endSessionReq", "end_session_req"),
    ] {
        if raw.get(field).is_some() {
            out.insert(key.into(), json!(true));
        }
    }
    Value::Object(out)
}

// ---- Quicklist (0x0C) ------------------------------------------------------

pub fn quicklist_item_body(item: &Value) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(pick_i(item, &["uid"], 0)));
    fields.insert("2".into(), json!(pick_i(item, &["index"], 0)));
    fields.insert(
        "3".into(),
        json!(
            if pick_bool(item, &["is_completed", "isCompleted"], false) {
                1
            } else {
                0
            }
        ),
    );
    fields.insert("5".into(), json!(pick_str(item, &["title"], "")));
    if let Some(ts) = item.get("timestamp").filter(|v| truthy(v)) {
        fields.insert("4".into(), ts.clone());
    }
    if let Some(v) = pick(item, &["error_code", "errorCode"]) {
        fields.insert("6".into(), v.clone());
    }
    if let Some(v) = pick(item, &["ts_type", "tsType"]) {
        if truthy(v) {
            fields.insert("7".into(), v.clone());
        }
    }
    enc_msg("QuicklistItem", Value::Object(fields))
}

pub fn quicklist_item(magic: i64, item: &Value) -> Vec<u8> {
    pkg(
        "QuicklistDataPackage",
        1,
        magic,
        Some(3),
        Some(quicklist_item_body(item)),
    )
}

pub fn quicklist_mult_items(
    magic: i64,
    data_type: i64,
    items: &Value,
    error_code: Option<i64>,
    command_id: i64,
) -> Vec<u8> {
    let list = items.as_array().cloned().unwrap_or_default();
    let encoded: Vec<Value> = list
        .iter()
        .map(|i| bytes_val(&quicklist_item_body(i)))
        .collect();
    let mut fields = num_obj(vec![
        (1, json!(data_type)),
        (2, json!(list.len())),
        (3, Value::Array(encoded)),
    ]);
    if let Some(v) = error_code {
        fields.as_object_mut().unwrap().insert("4".into(), json!(v));
    }
    let body = enc_msg("QuicklistMultItems", fields);
    pkg(
        "QuicklistDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn quicklist_full_update(magic: i64, items: &Value, command_id: i64) -> Vec<u8> {
    quicklist_mult_items(magic, 1, items, None, command_id)
}

pub fn quicklist_event(
    magic: i64,
    event: i64,
    uid: i64,
    error_code: Option<i64>,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = num_obj(vec![(1, json!(event)), (2, json!(uid))]);
    if let Some(v) = error_code {
        fields.as_object_mut().unwrap().insert("3".into(), json!(v));
    }
    let body = enc_msg("QuicklistEvent", fields);
    pkg(
        "QuicklistDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn quicklist_comm_resp(
    magic: i64,
    acked_command: i64,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "QuicklistCommResp",
        num_obj(vec![(1, json!(acked_command)), (2, json!(error_code))]),
    );
    pkg(
        "QuicklistDataPackage",
        command_id,
        magic,
        Some(9),
        Some(body),
    )
}

pub fn quicklist_foreground_control(magic: i64, action: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "QuicklistForegroundControl",
        num_obj(vec![(1, json!(action))]),
    );
    pkg(
        "QuicklistDataPackage",
        command_id,
        magic,
        Some(6),
        Some(body),
    )
}

pub fn quicklist_foreground_asr(
    magic: i64,
    replace_from: i64,
    text: &str,
    is_final: bool,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "QuicklistForegroundAsrResult",
        num_obj(vec![
            (1, json!(replace_from)),
            (2, json!(text)),
            (3, json!(if is_final { 1 } else { 0 })),
            (4, json!(error_code)),
        ]),
    );
    pkg(
        "QuicklistDataPackage",
        command_id,
        magic,
        Some(7),
        Some(body),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn quicklist_foreground_result(
    magic: i64,
    created_count: i64,
    outcome: i64,
    preview_items: Option<&Value>,
    result_text: &str,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(created_count));
    fields.insert("2".into(), json!(outcome));
    fields.insert("4".into(), json!(result_text));
    fields.insert("5".into(), json!(error_code));
    if let Some(items) = preview_items.filter(|v| truthy(v)) {
        let arr: Vec<Value> = items
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|p| {
                num_obj(vec![
                    (1, json!(pick_str(p, &["title"], ""))),
                    (2, json!(pick_str(p, &["due_time_text", "dueTimeText"], ""))),
                    (
                        3,
                        json!(if pick_bool(p, &["completed"], false) {
                            1
                        } else {
                            0
                        }),
                    ),
                ])
            })
            .collect();
        fields.insert("3".into(), Value::Array(arr));
    }
    let body = enc_msg("QuicklistForegroundResult", Value::Object(fields));
    pkg(
        "QuicklistDataPackage",
        command_id,
        magic,
        Some(8),
        Some(body),
    )
}

fn norm_quick_item(item: &mut Value) {
    if let Some(obj) = item.as_object_mut() {
        let title = txt_value(obj.get("title"));
        obj.insert("title".into(), json!(title));
    }
}

pub fn parse_quicklist(payload: &[u8]) -> Value {
    let raw = decode_or_empty("QuicklistDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x0C, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    let mapping = [
        ("item", "item"),
        ("multItems", "mult_items"),
        ("event", "event"),
        ("foregroundControl", "foreground_control"),
        ("foregroundAsrResult", "foreground_asr"),
        ("foregroundResult", "foreground_result"),
        ("commResp", "comm_resp"),
    ];
    for (field, key) in mapping {
        insert_if_present(&mut out, &raw, field, key);
    }
    if let Some(item) = out.get_mut("item") {
        norm_quick_item(item);
    }
    if let Some(mi) = out.get_mut("mult_items").and_then(|v| v.as_object_mut()) {
        if let Some(items) = mi.get_mut("items").and_then(|v| v.as_array_mut()) {
            for item in items {
                norm_quick_item(item);
            }
        }
    }
    if let Some(fa) = out
        .get_mut("foreground_asr")
        .and_then(|v| v.as_object_mut())
    {
        let text = txt_value(fa.get("text"));
        fa.insert("text".into(), json!(text));
    }
    if let Some(fr) = out
        .get_mut("foreground_result")
        .and_then(|v| v.as_object_mut())
    {
        let text = txt_value(fr.get("resultText"));
        fr.insert("resultText".into(), json!(text));
        if let Some(items) = fr.get_mut("previewItems").and_then(|v| v.as_array_mut()) {
            for item in items {
                if let Some(obj) = item.as_object_mut() {
                    let title = txt_value(obj.get("title"));
                    let due = txt_value(obj.get("dueTimeText"));
                    obj.insert("title".into(), json!(title));
                    obj.insert("dueTimeText".into(), json!(due));
                }
            }
        }
    }
    Value::Object(out)
}

// ---- Health (0x0E) ---------------------------------------------------------

pub fn health_single_body(data: &Value) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert(
        "1".into(),
        json!(pick_i(data, &["data_type", "dataType"], 0)),
    );
    if let Some(v) = data.get("goal").filter(|v| truthy(v)) {
        fields.insert("2".into(), v.clone());
    }
    if let Some(v) = data.get("value").filter(|v| truthy(v)) {
        fields.insert(
            "3".into(),
            json!(
                v.as_f64()
                    .or_else(|| json_i64(v).map(|n| n as f64))
                    .unwrap_or(0.0)
            ),
        );
    }
    if let Some(v) = pick(data, &["avg_value", "avgValue"]) {
        fields.insert(
            "4".into(),
            json!(
                v.as_f64()
                    .or_else(|| json_i64(v).map(|n| n as f64))
                    .unwrap_or(0.0)
            ),
        );
    }
    if let Some(v) = data.get("duration").filter(|v| truthy(v)) {
        fields.insert("5".into(), v.clone());
    }
    if let Some(v) = pick(data, &["error_code", "errorCode"]) {
        fields.insert("6".into(), v.clone());
    }
    if let Some(v) = pick(data, &["trend"]) {
        fields.insert("7".into(), v.clone());
    }
    if let Some(v) = pick(data, &["min_value", "minValue"]) {
        fields.insert(
            "8".into(),
            json!(
                v.as_f64()
                    .or_else(|| json_i64(v).map(|n| n as f64))
                    .unwrap_or(0.0)
            ),
        );
    }
    if let Some(v) = pick(data, &["max_value", "maxValue"]) {
        fields.insert(
            "9".into(),
            json!(
                v.as_f64()
                    .or_else(|| json_i64(v).map(|n| n as f64))
                    .unwrap_or(0.0)
            ),
        );
    }
    enc_msg("HealthSingleData", Value::Object(fields))
}

pub fn health_single(magic: i64, data: &Value) -> Vec<u8> {
    pkg(
        "HealthDataPackage",
        1,
        magic,
        Some(3),
        Some(health_single_body(data)),
    )
}

pub fn health_mult(
    magic: i64,
    data_type: i64,
    data_set: &Value,
    error_code: Option<i64>,
    updated_at: Option<i64>,
    history_data_state: Option<i64>,
) -> Vec<u8> {
    let set: Vec<Value> = data_set
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|d| bytes_val(&health_single_body(d)))
        .collect();
    let mut fields = Map::new();
    fields.insert("1".into(), json!(data_type));
    fields.insert("2".into(), Value::Array(set));
    if let Some(v) = error_code {
        fields.insert("3".into(), json!(v));
    }
    if let Some(v) = updated_at {
        fields.insert("4".into(), json!(v));
    }
    if let Some(v) = history_data_state {
        fields.insert("5".into(), json!(v));
    }
    let body = enc_msg("HealthMultData", Value::Object(fields));
    pkg("HealthDataPackage", 2, magic, Some(4), Some(body))
}

pub fn health_single_highlight(magic: i64, data_type: i64, text: &str, error_code: i64) -> Vec<u8> {
    let body = enc_msg(
        "HealthSingleHighlight",
        num_obj(vec![
            (1, json!(data_type)),
            (2, json!(text)),
            (3, json!(error_code)),
        ]),
    );
    pkg("HealthDataPackage", 3, magic, Some(5), Some(body))
}

pub fn health_mult_highlight(
    magic: i64,
    highlights: &Value,
    error_code: i64,
    status: i64,
) -> Vec<u8> {
    let list: Vec<Value> = highlights
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|h| {
            num_obj(vec![
                (1, json!(pick_i(h, &["data_type", "dataType"], 0))),
                (2, json!(pick_str(h, &["text"], ""))),
                (3, json!(pick_i(h, &["error_code", "errorCode"], 0))),
            ])
        })
        .collect();
    let body = enc_msg(
        "HealthMultHighlight",
        num_obj(vec![
            (1, Value::Array(list)),
            (2, json!(error_code)),
            (3, json!(status)),
        ]),
    );
    pkg("HealthDataPackage", 4, magic, Some(6), Some(body))
}

pub fn health_sleep_detail(
    magic: i64,
    grade_text: &str,
    start_at: i64,
    end_at: i64,
    segments: Option<&Value>,
    error_code: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(grade_text));
    fields.insert("2".into(), json!(start_at));
    fields.insert("3".into(), json!(end_at));
    if let Some(seg) = segments.filter(|v| truthy(v)) {
        let arr: Vec<Value> = seg
            .as_array()
            .cloned()
            .unwrap_or_default()
            .iter()
            .map(|s| {
                num_obj(vec![
                    (1, json!(pick_i(s, &["state"], 0))),
                    (2, json!(pick_i(s, &["duration_sec", "durationSec"], 0))),
                ])
            })
            .collect();
        fields.insert("4".into(), Value::Array(arr));
    }
    fields.insert("5".into(), json!(error_code));
    let body = enc_msg("HealthSleepDetail", Value::Object(fields));
    pkg("HealthDataPackage", 5, magic, Some(7), Some(body))
}

pub fn parse_health(payload: &[u8]) -> Value {
    let raw = decode_or_empty("HealthDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x0E, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    let mapping = [
        ("singleData", "single"),
        ("multData", "mult"),
        ("singleHighlight", "single_highlight"),
        ("multHighlight", "mult_highlight"),
        ("sleepDetail", "sleep"),
    ];
    for (field, key) in mapping {
        insert_if_present(&mut out, &raw, field, key);
    }
    if let Some(sh) = out
        .get_mut("single_highlight")
        .and_then(|v| v.as_object_mut())
    {
        let text = txt_value(sh.get("text"));
        sh.insert("text".into(), json!(text));
    }
    if let Some(mh) = out
        .get_mut("mult_highlight")
        .and_then(|v| v.as_object_mut())
    {
        if let Some(items) = mh.get_mut("highlights").and_then(|v| v.as_array_mut()) {
            for h in items {
                if let Some(obj) = h.as_object_mut() {
                    let text = txt_value(obj.get("text"));
                    obj.insert("text".into(), json!(text));
                }
            }
        }
    }
    Value::Object(out)
}

// ---- Dashboard (0x01) ------------------------------------------------------

pub fn dashboard_weather(
    magic: i64,
    weather: Option<&Value>,
    command_id: i64,
    package_id: i64,
) -> Vec<u8> {
    let empty = json!({});
    let w = weather.unwrap_or(&empty);
    let wf = num_obj(vec![
        (1, json!(pick_f(w, &["temperature"], 0.0))),
        (2, json!(pick_i(w, &["unit"], 1))),
        (3, json!(pick_i(w, &["type"], 1))),
        (4, json!(pick_i(w, &["update_time", "updateTime"], 0))),
        (
            5,
            json!(pick_str(w, &["status_string", "statusString"], "")),
        ),
        (
            6,
            json!(pick_i(w, &["rain_icon", "rainfallProbabilityIcon"], 0)),
        ),
        (
            7,
            json!(pick_str(
                w,
                &["rain_hint", "rainfallProbabilityHintString"],
                ""
            )),
        ),
        (8, json!(pick_i(w, &["sunset_select", "sunsetSelect"], 0))),
        (
            9,
            json!(pick_str(w, &["sunset_hint", "sunsetStringHint"], "")),
        ),
    ]);
    let status = enc_msg(
        "rStatusComponent",
        num_obj(vec![(1, bytes_val(&enc_msg("rWeatherStatus", wf)))]),
    );
    let config = enc_msg("DashboardContent", num_obj(vec![(1, bytes_val(&status))]));
    let body = enc_msg(
        "DashboardReceiveFromApp",
        num_obj(vec![(1, json!(package_id)), (3, bytes_val(&config))]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn dashboard_schedules(
    magic: i64,
    schedules: &Value,
    command_id: i64,
    package_id: i64,
) -> Vec<u8> {
    let list = schedules.as_array().cloned().unwrap_or_default();
    let mut schedule_fields = Vec::new();
    for s in &list {
        schedule_fields.push(bytes_val(&enc_msg(
            "Schedule",
            num_obj(vec![
                (1, json!(pick_i(s, &["schedule_id", "scheduleId"], 0))),
                (2, json!(pick_str(s, &["title"], ""))),
                (3, json!(pick_str(s, &["location"], ""))),
                (4, json!(pick_str(s, &["time"], ""))),
                (5, json!(pick_i(s, &["end_timestamp", "endTimestamp"], 0))),
            ]),
        )));
    }
    let mut wf = Map::new();
    wf.insert("1".into(), json!(list.len()));
    wf.insert("2".into(), json!(list.len()));
    if let Some(last) = schedule_fields.last() {
        wf.insert("3".into(), last.clone());
    }
    let widget = enc_msg(
        "sWidgetComponent",
        num_obj(vec![(
            3,
            bytes_val(&enc_msg("rScheduleWidget", Value::Object(wf))),
        )]),
    );
    let content = enc_msg("DashboardContent", num_obj(vec![(2, bytes_val(&widget))]));
    let body = enc_msg(
        "DashboardReceiveFromApp",
        num_obj(vec![(1, json!(package_id)), (3, bytes_val(&content))]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn dashboard_news_widget(
    magic: i64,
    items: &Value,
    command_id: i64,
    package_id: i64,
) -> Vec<u8> {
    let list = items.as_array().cloned().unwrap_or_default();
    let news_fields: Vec<Value> = list
        .iter()
        .map(|n| {
            bytes_val(&enc_msg(
                "News",
                num_obj(vec![
                    (1, json!(pick_i(n, &["news_id", "newsId"], 0))),
                    (2, json!(pick_str(n, &["title"], ""))),
                    (3, json!(pick_i(n, &["report_time", "reportTime"], 0))),
                    (4, json!(pick_str(n, &["source"], ""))),
                    (5, json!(pick_str(n, &["content"], ""))),
                ]),
            ))
        })
        .collect();
    let rnews_fields = num_obj(vec![(1, json!(list.len())), (2, json!(list.len()))]);
    let mut rnews = enc_msg("rNewsWidget", rnews_fields);
    // The Python builder passes a list to the non-repeated `news` field and
    // raises; encode each item as one `news` entry instead of truncating.
    for news_field in &news_fields {
        if let Ok(encoded) = crate::proto::encode_fields(&[(3u32, "bytes", news_field.clone())]) {
            rnews.extend_from_slice(&encoded);
        }
    }
    let widget = enc_msg("sWidgetComponent", num_obj(vec![(1, bytes_val(&rnews))]));
    let content = enc_msg("DashboardContent", num_obj(vec![(2, bytes_val(&widget))]));
    let body = enc_msg(
        "DashboardReceiveFromApp",
        num_obj(vec![(1, json!(package_id)), (3, bytes_val(&content))]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn dashboard_receive_display(
    magic: i64,
    package_id: i64,
    display: &Value,
    command_id: i64,
) -> Vec<u8> {
    let body_display = enc_msg(
        "DashboardDisplaySetting",
        num_obj(vec![
            (
                1,
                json!(pick_i(display, &["display_mode", "displayMode"], 0)),
            ),
            (
                2,
                json!(pick_i(
                    display,
                    &["status_display_count", "statusDisplayCount"],
                    0
                )),
            ),
            (
                3,
                pick(display, &["status_display_order", "statusDisplayOrder"])
                    .cloned()
                    .unwrap_or(json!([])),
            ),
            (
                4,
                json!(pick_i(
                    display,
                    &["widget_display_count", "widgetDisplayCount"],
                    0
                )),
            ),
            (
                5,
                pick(display, &["widget_display_order", "widgetDisplayOrder"])
                    .cloned()
                    .unwrap_or(json!([])),
            ),
            (
                6,
                json!(pick_i(display, &["half_day_format", "halfDayFormat"], 0)),
            ),
            (
                7,
                json!(pick_i(display, &["temperature_unit", "temperatureUnit"], 0)),
            ),
        ]),
    );
    let body = enc_msg(
        "DashboardReceiveFromApp",
        num_obj(vec![(1, json!(package_id)), (2, bytes_val(&body_display))]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn dashboard_app_request(magic: i64, request_news_info: bool, command_id: i64) -> Vec<u8> {
    let req = enc_msg(
        "AppRequest",
        num_obj(vec![(1, json!(if request_news_info { 1 } else { 0 }))]),
    );
    let body = enc_msg(
        "DashboardReceiveFromApp",
        num_obj(vec![(1, json!(0)), (4, bytes_val(&req))]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn dashboard_respond(magic: i64, package_id: i64, flag: i64) -> Vec<u8> {
    let body = enc_msg(
        "DashboardRespondToApp",
        num_obj(vec![(1, json!(package_id)), (2, json!(flag))]),
    );
    pkg("DashboardDataPackage", 1, magic, Some(3), Some(body))
}

pub fn dashboard_app_respond(magic: i64, package_id: i64, flag: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "AppRespondToDashboard",
        num_obj(vec![(1, json!(package_id)), (2, json!(flag))]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn dashboard_status_push(
    magic: i64,
    unread_count: Option<i64>,
    power_left: Option<f64>,
    power_right: Option<f64>,
    reset: bool,
    command_id: i64,
) -> Vec<u8> {
    let mut status = Map::new();
    if let Some(v) = unread_count {
        status.insert(
            "1".into(),
            bytes_val(&enc_msg(
                "sNotificationStatus",
                num_obj(vec![(1, json!(v))]),
            )),
        );
    }
    if power_left.is_some() || power_right.is_some() {
        status.insert(
            "2".into(),
            bytes_val(&enc_msg(
                "sPowerStatus",
                num_obj(vec![
                    (1, json!(power_left.unwrap_or(0.0))),
                    (2, json!(power_right.unwrap_or(0.0))),
                ]),
            )),
        );
    }
    let body = enc_msg(
        "DashboardSendToApp",
        num_obj(vec![
            (1, json!(0)),
            (2, json!(if reset { 1 } else { 0 })),
            (
                3,
                bytes_val(&enc_msg("sStatusComponent", Value::Object(status))),
            ),
        ]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(6),
        Some(body),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn dashboard_send_news_data(
    magic: i64,
    session_id: i64,
    news: &Value,
    session_status: i64,
    total_count: i64,
    index: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "AppSendNewsData",
        num_obj(vec![
            (1, json!(session_id)),
            (2, json!(session_status)),
            (3, json!(total_count)),
            (4, json!(index)),
            (5, json!(pick_i(news, &["news_id", "newsId"], 0))),
            (6, json!(pick_str(news, &["title"], ""))),
            (7, json!(pick_i(news, &["report_time", "reportTime"], 0))),
            (8, json!(pick_str(news, &["source"], ""))),
            (9, json!(pick_str(news, &["content"], ""))),
        ]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(11),
        Some(body),
    )
}

#[allow(clippy::too_many_arguments)]
pub fn dashboard_news_response(
    magic: i64,
    session_id: i64,
    total_count: i64,
    index: i64,
    news_id: i64,
    status: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "DeviceResponseNewData",
        num_obj(vec![
            (1, json!(session_id)),
            (2, json!(total_count)),
            (3, json!(index)),
            (4, json!(news_id)),
            (5, json!(status)),
        ]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(12),
        Some(body),
    )
}

pub fn dashboard_news_info(
    magic: i64,
    total_count: i64,
    news_ids: &[i64],
    command_id: i64,
) -> Vec<u8> {
    let ids: Vec<Value> = news_ids.iter().map(|v| json!(v)).collect();
    let body = enc_msg(
        "DeviceResponseNewsInfo",
        num_obj(vec![(1, json!(total_count)), (2, Value::Array(ids))]),
    );
    pkg(
        "DashboardDataPackage",
        command_id,
        magic,
        Some(10),
        Some(body),
    )
}

pub fn parse_dashboard(payload: &[u8]) -> Value {
    let raw = decode_or_empty("DashboardDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x01, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    if let Some(recv) = raw.get("appReceive") {
        out.insert("app_receive".into(), recv.clone());
        if let Some(status) = recv.get("statusComponents").filter(|v| truthy(v)) {
            let n = status.get("notification").cloned().unwrap_or(json!({}));
            let p = status.get("power").cloned().unwrap_or(json!({}));
            out.insert(
                "status".into(),
                json!({
                    "unread_count": n.get("unreadCount").cloned().unwrap_or(Value::Null),
                    "power_left": p.get("powerLeft").cloned().unwrap_or(Value::Null),
                    "power_right": p.get("powerRight").cloned().unwrap_or(Value::Null),
                }),
            );
        }
        if let Some(pages) = recv.get("pageStateSync").filter(|v| truthy(v)) {
            out.insert("page_state".into(), pages.clone());
        }
    }
    insert_if_present(&mut out, &raw, "dashboardReceive", "dashboard_receive");
    insert_if_present(&mut out, &raw, "dashboardRespond", "dashboard_respond");
    insert_if_present(&mut out, &raw, "appRespond", "app_respond");
    insert_if_present(&mut out, &raw, "ResNewsInfo", "news_info");
    insert_if_present(&mut out, &raw, "ResNewsMsg", "news_fifo_count");
    insert_if_present(&mut out, &raw, "ResNewsData", "news_response");
    insert_if_present(&mut out, &raw, "NotifyNewsEvent", "news_event");
    Value::Object(out)
}

// ---- Menu (0x03) -----------------------------------------------------------

pub fn menu_send_info(magic: i64, items: &Value, command_id: i64) -> Vec<u8> {
    let list = items.as_array().cloned().unwrap_or_default();
    let arr: Vec<Value> = list
        .iter()
        .map(|i| {
            num_obj(vec![
                (1, json!(pick_i(i, &["item_type", "itemType"], 0))),
                (2, json!(pick_i(i, &["icon_num", "iconNum"], 0))),
                (3, json!(pick_str(i, &["item_name", "itemName"], ""))),
                (
                    4,
                    json!(pick_i(i, &["item_app_id", "itemAppId", "app_id"], 0)),
                ),
            ])
        })
        .collect();
    let body = enc_msg(
        "MenuInfoSend",
        num_obj(vec![(1, json!(list.len())), (2, Value::Array(arr))]),
    );
    pkg("meun_main_msg_ctx", command_id, magic, Some(3), Some(body))
}

pub fn menu_response(magic: i64, resp_value: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("ResponseMenuInfo", num_obj(vec![(1, json!(resp_value))]));
    pkg("meun_main_msg_ctx", command_id, magic, Some(4), Some(body))
}

pub fn parse_menu(payload: &[u8]) -> Value {
    let raw = decode_or_empty("meun_main_msg_ctx", payload);
    let cmd = int_field(&raw, "Cmd", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "MagicRandom", 0)));
    out.insert(
        "command".into(),
        json!(command_name(0x03, cmd as u8).unwrap_or("")),
    );
    if let Some(send) = raw.get("sendData") {
        out.insert(
            "items".into(),
            send.get("item").cloned().unwrap_or(json!([])),
        );
    }
    if let Some(res) = raw.get("resData") {
        out.insert("resp_value".into(), json!(int_field(res, "respValue", 0)));
    }
    Value::Object(out)
}

// ---- Terminal (0x30) -------------------------------------------------------

fn session_list_body(session_list: &Value) -> Vec<u8> {
    let sessions = session_list
        .get("sessions")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let arr: Vec<Value> = sessions
        .iter()
        .map(|s| {
            num_obj(vec![
                (1, json!(pick_i(s, &["session_id", "sessionId"], 0))),
                (2, json!(pick_str(s, &["title"], ""))),
                (3, json!(pick_i(s, &["agent_id", "agentId"], 0))),
                (4, json!(pick_i(s, &["state"], 0))),
            ])
        })
        .collect();
    enc_msg(
        "TerminalSessionList",
        num_obj(vec![
            (
                1,
                json!(pick_i(
                    session_list,
                    &["current_session_id", "currentSessionId"],
                    0
                )),
            ),
            (2, Value::Array(arr)),
        ]),
    )
}

pub fn terminal_open(
    magic: i64,
    agents: &Value,
    session_list: Option<&Value>,
    command_id: i64,
) -> Vec<u8> {
    let empty = json!({});
    let sl = session_list.unwrap_or(&empty);
    let current = pick_i(sl, &["current_session_id", "currentSessionId"], 0);
    let sessions = sl
        .get("sessions")
        .and_then(|v| v.as_array().cloned())
        .unwrap_or_default();
    let agent_arr: Vec<Value> = agents
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|a| {
            num_obj(vec![
                (1, json!(pick_i(a, &["agent_id", "agentId"], 0))),
                (2, json!(pick_str(a, &["display_name", "displayName"], ""))),
            ])
        })
        .collect();
    let session_arr: Vec<Value> = sessions
        .iter()
        .map(|s| {
            num_obj(vec![
                (1, json!(pick_i(s, &["session_id", "sessionId"], 0))),
                (2, json!(pick_str(s, &["title"], ""))),
                (3, json!(pick_i(s, &["agent_id", "agentId"], 0))),
                (4, json!(pick_i(s, &["state"], 0))),
            ])
        })
        .collect();
    let session_body = enc_msg(
        "TerminalSessionList",
        num_obj(vec![(1, json!(current)), (2, Value::Array(session_arr))]),
    );
    let body = enc_msg(
        "TerminalOpenContext",
        num_obj(vec![
            (1, Value::Array(agent_arr)),
            (2, bytes_val(&session_body)),
        ]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn terminal_close(magic: i64, err_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TerminalClose", num_obj(vec![(1, json!(err_code))]));
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn terminal_asr_result(
    magic: i64,
    text: &str,
    sentence_final: bool,
    all_final: bool,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TerminalAsrResult",
        num_obj(vec![
            (1, json!(text)),
            (2, json!(if sentence_final { 1 } else { 0 })),
            (3, json!(if all_final { 1 } else { 0 })),
        ]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn terminal_session_state(magic: i64, session_id: i64, state: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalSessionStateUpdate",
        num_obj(vec![(1, json!(session_id)), (2, json!(state))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(6),
        Some(body),
    )
}

pub fn terminal_content_upsert(
    magic: i64,
    session_id: i64,
    content_id: i64,
    kind: i64,
    text: &str,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TerminalContentUpsert",
        num_obj(vec![
            (1, json!(session_id)),
            (2, json!(content_id)),
            (3, json!(kind)),
            (4, json!(text)),
        ]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(7),
        Some(body),
    )
}

pub fn terminal_query(
    magic: i64,
    query_id: i64,
    question: &str,
    options: &Value,
    session_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let opts: Vec<Value> = options
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|o| {
            num_obj(vec![
                (1, json!(pick_i(o, &["id", "option_id"], 0))),
                (2, json!(pick_str(o, &["text"], ""))),
            ])
        })
        .collect();
    let body = enc_msg(
        "TerminalQuery",
        num_obj(vec![
            (1, json!(query_id)),
            (2, json!(question)),
            (3, Value::Array(opts)),
            (4, json!(session_id)),
        ]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(8),
        Some(body),
    )
}

pub fn terminal_error_msg(magic: i64, err_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TerminalErrorMsg", num_obj(vec![(1, json!(err_code))]));
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(15),
        Some(body),
    )
}

pub fn terminal_session_list_update(magic: i64, session_list: &Value, command_id: i64) -> Vec<u8> {
    let body = session_list_body(session_list);
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(10),
        Some(body),
    )
}

pub fn terminal_operation_result(magic: i64, command_id: i64, result: i64) -> Vec<u8> {
    let field = if command_id == 9 { 11u32 } else { 13u32 };
    let body = enc_msg("TerminalOperationResult", num_obj(vec![(1, json!(result))]));
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(field),
        Some(body),
    )
}

pub fn terminal_session_change(magic: i64, session_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalSessionChange",
        num_obj(vec![(1, json!(session_id))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(12),
        Some(body),
    )
}

pub fn terminal_content_sync(magic: i64, session_id: i64, phase: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalContentSync",
        num_obj(vec![(1, json!(session_id)), (2, json!(phase))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(14),
        Some(body),
    )
}

pub fn terminal_new_session_start(magic: i64, agent_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalNewSessionStart",
        num_obj(vec![(1, json!(agent_id))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(16),
        Some(body),
    )
}

pub fn terminal_start_request(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(20),
        Some(Vec::new()),
    )
}

pub fn terminal_exit_notify(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(21),
        Some(Vec::new()),
    )
}

pub fn terminal_voice_input(magic: i64, cmd: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TerminalVoiceInput", num_obj(vec![(1, json!(cmd))]));
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(22),
        Some(body),
    )
}

pub fn terminal_query_reply(magic: i64, query_id: i64, option_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalQueryReply",
        num_obj(vec![(1, json!(query_id)), (2, json!(option_id))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(23),
        Some(body),
    )
}

pub fn terminal_agent_interrupt(magic: i64, session_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalAgentInterrupt",
        num_obj(vec![(1, json!(session_id))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(24),
        Some(body),
    )
}

pub fn terminal_session_switch_request(
    magic: i64,
    session_id: i64,
    from_notification: bool,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TerminalSessionSwitchRequest",
        num_obj(vec![
            (1, json!(session_id)),
            (2, json!(if from_notification { 1 } else { 0 })),
        ]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(25),
        Some(body),
    )
}

pub fn terminal_new_session_request(magic: i64, agent_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalNewSessionRequest",
        num_obj(vec![(1, json!(agent_id))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(26),
        Some(body),
    )
}

pub fn terminal_new_session_cancel(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(27),
        Some(Vec::new()),
    )
}

pub fn terminal_display_state(
    magic: i64,
    state: i64,
    session_id: i64,
    overlay: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TerminalDisplayState",
        num_obj(vec![
            (1, json!(state)),
            (2, json!(session_id)),
            (3, json!(overlay)),
        ]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(28),
        Some(body),
    )
}

pub fn terminal_agent_filter(magic: i64, agent_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalAgentFilterSync",
        num_obj(vec![(1, json!(agent_id))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(29),
        Some(body),
    )
}

pub fn terminal_list_focus(magic: i64, focused_index: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalListFocus",
        num_obj(vec![(1, json!(focused_index))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(30),
        Some(body),
    )
}

pub fn terminal_overlay_focus(
    magic: i64,
    overlay: i64,
    focused_index: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "TerminalOverlayFocus",
        num_obj(vec![(1, json!(overlay)), (2, json!(focused_index))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(31),
        Some(body),
    )
}

pub fn terminal_await_dismiss(magic: i64, session_id: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalAwaitUserDismiss",
        num_obj(vec![(1, json!(session_id))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(32),
        Some(body),
    )
}

pub fn terminal_thinking_word(magic: i64, session_id: i64, text: &str, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "TerminalThinkingWordSync",
        num_obj(vec![(1, json!(session_id)), (2, json!(text))]),
    );
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(33),
        Some(body),
    )
}

pub fn terminal_comm_resp(magic: i64, err_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("TerminalCommResp", num_obj(vec![(1, json!(err_code))]));
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(40),
        Some(body),
    )
}

pub fn terminal_heartbeat(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "TerminalDataPackage",
        command_id,
        magic,
        Some(41),
        Some(Vec::new()),
    )
}

pub fn parse_terminal(payload: &[u8]) -> Value {
    let raw = decode_or_empty("TerminalDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut raw = raw;
    if let Some(op) = raw.get_mut("open").and_then(|v| v.as_object_mut()) {
        if let Some(agents) = op.get_mut("agents").and_then(|v| v.as_array_mut()) {
            for a in agents {
                if let Some(obj) = a.as_object_mut() {
                    let name = txt_value(obj.get("displayName"));
                    obj.insert("displayName".into(), json!(name));
                }
            }
        }
        if let Some(sl) = op.get_mut("sessionList").and_then(|v| v.as_object_mut()) {
            if let Some(sessions) = sl.get_mut("sessions").and_then(|v| v.as_array_mut()) {
                for s in sessions {
                    if let Some(obj) = s.as_object_mut() {
                        let title = txt_value(obj.get("title"));
                        obj.insert("title".into(), json!(title));
                    }
                }
            }
        }
    }
    if let Some(v) = raw.get_mut("asrResult").and_then(|v| v.as_object_mut()) {
        let text = txt_value(v.get("text"));
        v.insert("text".into(), json!(text));
    }
    if let Some(v) = raw.get_mut("contentUpsert").and_then(|v| v.as_object_mut()) {
        let text = txt_value(v.get("text"));
        v.insert("text".into(), json!(text));
    }
    if let Some(q) = raw.get_mut("query").and_then(|v| v.as_object_mut()) {
        let question = txt_value(q.get("question"));
        q.insert("question".into(), json!(question));
        if let Some(options) = q.get_mut("options").and_then(|v| v.as_array_mut()) {
            for o in options {
                if let Some(obj) = o.as_object_mut() {
                    let text = txt_value(obj.get("text"));
                    obj.insert("text".into(), json!(text));
                }
            }
        }
    }
    if let Some(v) = raw
        .get_mut("thinkingWordSync")
        .and_then(|v| v.as_object_mut())
    {
        let text = txt_value(v.get("thinkingWord"));
        v.insert("thinkingWord".into(), json!(text));
    }
    if let Some(v) = raw
        .get_mut("sessionListUpdate")
        .and_then(|v| v.as_object_mut())
    {
        if let Some(sessions) = v.get_mut("sessions").and_then(|v| v.as_array_mut()) {
            for s in sessions {
                if let Some(obj) = s.as_object_mut() {
                    let title = txt_value(obj.get("title"));
                    obj.insert("title".into(), json!(title));
                }
            }
        }
    }
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x30, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    out.insert("raw".into(), raw);
    Value::Object(out)
}
// ---- Onboarding (0x10), Logger (0x0F), Tracepoint (0x11) -------------------

pub fn onboarding_config(
    magic: i64,
    process_id: i64,
    sub_process_id: Option<i64>,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(process_id));
    if let Some(sub) = sub_process_id {
        fields.insert(
            "3".into(),
            bytes_val(&enc_msg(
                "OnboardingTouchProcess",
                num_obj(vec![(1, json!(sub))]),
            )),
        );
    }
    let body = enc_msg("OnboardingConfig", Value::Object(fields));
    pkg(
        "OnboardingDataPackage",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn onboarding_heartbeat(magic: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("OnboardingHeartbeat", num_obj(vec![(1, json!(error_code))]));
    pkg(
        "OnboardingDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn onboarding_event(
    magic: i64,
    event: i64,
    event_param: i64,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "OnboardingEvent",
        num_obj(vec![
            (1, json!(event)),
            (2, json!(event_param)),
            (3, json!(error_code)),
        ]),
    );
    pkg(
        "OnboardingDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn parse_onboarding(payload: &[u8]) -> Value {
    let raw = decode_or_empty("OnboardingDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x10, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    for (field, key) in [
        ("config", "config"),
        ("heartbeat", "heartbeat"),
        ("event", "event"),
    ] {
        insert_if_present(&mut out, &raw, field, key);
    }
    Value::Object(out)
}

pub fn logger_connect_heartbeat(magic: i64, command_id: i64) -> Vec<u8> {
    pkg("logger_main_msg_ctx", command_id, magic, None, None)
}

pub fn logger_set_switch(magic: i64, enable: i64, command_id: i64) -> Vec<u8> {
    enc_msg(
        "logger_main_msg_ctx",
        num_obj(vec![
            (1, json!(command_id)),
            (2, json!(magic)),
            (3, json!(enable)),
        ]),
    )
}

pub fn logger_set_level(magic: i64, level: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("ble_trans_level_msg", num_obj(vec![(1, json!(level))]));
    pkg(
        "logger_main_msg_ctx",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn logger_request_files(magic: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("request_filelist_msg", json!({}));
    pkg(
        "logger_main_msg_ctx",
        command_id,
        magic,
        Some(6),
        Some(body),
    )
}

pub fn logger_delete_file(magic: i64, file_name: &str, command_id: i64) -> Vec<u8> {
    let body = enc_msg("delete_file_msg", num_obj(vec![(1, json!(file_name))]));
    pkg(
        "logger_main_msg_ctx",
        command_id,
        magic,
        Some(7),
        Some(body),
    )
}

pub fn logger_delete_all(magic: i64, command_id: i64) -> Vec<u8> {
    pkg("logger_main_msg_ctx", command_id, magic, None, None)
}

pub fn parse_logger(payload: &[u8]) -> Value {
    let raw = decode_or_empty("logger_main_msg_ctx", payload);
    let cmd = int_field(&raw, "cmd", 0);
    let command = command_name(0x0F, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    json!({
        "command_id": cmd,
        "magic": int_field(&raw, "magicRandom", 0),
        "command": command,
        "raw": raw,
    })
}

pub fn tracepoint_connect_heartbeat(magic: i64, command_id: i64) -> Vec<u8> {
    pkg("tracepoint_main_msg_ctx", command_id, magic, None, None)
}

pub fn tracepoint_request_files(magic: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("tracepoint_filelist_msg", json!({}));
    pkg(
        "tracepoint_main_msg_ctx",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn tracepoint_delete_file(magic: i64, file_name: &str, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "tracepoint_delete_file_msg",
        num_obj(vec![(1, json!(file_name))]),
    );
    pkg(
        "tracepoint_main_msg_ctx",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn tracepoint_delete_all(magic: i64, command_id: i64) -> Vec<u8> {
    pkg("tracepoint_main_msg_ctx", command_id, magic, None, None)
}

pub fn tracepoint_response(magic: i64, result: i64) -> Vec<u8> {
    let body = enc_msg(
        "tracepoint_common_rsp_msg",
        num_obj(vec![(1, json!(result))]),
    );
    pkg("tracepoint_main_msg_ctx", 1, magic, Some(5), Some(body))
}

pub fn parse_tracepoint(payload: &[u8]) -> Value {
    let raw = decode_or_empty("tracepoint_main_msg_ctx", payload);
    let cmd = int_field(&raw, "cmd", 0);
    let command = command_name(0x11, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    json!({
        "command_id": cmd,
        "magic": int_field(&raw, "magicRandom", 0),
        "command": command,
        "raw": raw,
    })
}

// ---- AudioReport (0x13) ----------------------------------------------------

pub fn audio_report_control(magic: i64, cmd: i64, prompt_text: &str, command_id: i64) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(cmd));
    if !prompt_text.is_empty() {
        fields.insert("2".into(), json!(prompt_text));
    }
    let body = enc_msg("AudioReportControl", Value::Object(fields));
    pkg(
        "AudioReportDataPackage",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn audio_report_start(magic: i64, prompt_text: &str) -> Vec<u8> {
    audio_report_control(magic, 1, prompt_text, 1)
}

pub fn audio_report_stop(magic: i64) -> Vec<u8> {
    audio_report_control(magic, 2, "", 1)
}

pub fn audio_report_status_notify(magic: i64, result: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("AudioReportStatusNotify", num_obj(vec![(1, json!(result))]));
    pkg(
        "AudioReportDataPackage",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn audio_report_comm_resp(magic: i64, err_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("AudioReportCommResp", num_obj(vec![(1, json!(err_code))]));
    pkg(
        "AudioReportDataPackage",
        command_id,
        magic,
        Some(5),
        Some(body),
    )
}

pub fn parse_audio_report(payload: &[u8]) -> Value {
    let raw = decode_or_empty("AudioReportDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x13, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    for (field, key) in [
        ("ctrl", "ctrl"),
        ("statusNotify", "status_notify"),
        ("commResp", "comm_resp"),
    ] {
        insert_if_present(&mut out, &raw, field, key);
    }
    Value::Object(out)
}

// ---- Note (0x12) -----------------------------------------------------------

pub fn note_item_dict(item: &Value) -> Vec<u8> {
    let note_id = pick(item, &["note_id", "noteId"])
        .cloned()
        .unwrap_or_else(|| json!(""));
    let mut fields = Map::new();
    fields.insert("1".into(), str_or_bytes(Some(&note_id)));
    if let Some(v) = pick(item, &["display_time", "displayTime"]) {
        if truthy(v) {
            fields.insert("2".into(), v.clone());
        }
    }
    if pick_bool(item, &["is_pinned", "isPinned"], false) {
        fields.insert("3".into(), json!(1));
    }
    if let Some(v) = item.get("title").filter(|v| truthy(v)) {
        fields.insert("4".into(), json!(txt_value(Some(v))));
    }
    if let Some(v) = item.get("summary").filter(|v| truthy(v)) {
        fields.insert("5".into(), json!(txt_value(Some(v))));
    }
    enc_msg("NoteItem", Value::Object(fields))
}

#[allow(clippy::too_many_arguments)]
pub fn note_list_item(
    magic: i64,
    session_id: i64,
    update_type: i64,
    direction: i64,
    batch_status: i64,
    items: &Value,
    error_code: i64,
    from_note_id: Option<&[u8]>,
    request_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let encoded: Vec<Value> = items
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|i| bytes_val(&note_item_dict(i)))
        .collect();
    let mut fields = Map::new();
    fields.insert("1".into(), json!(session_id));
    fields.insert("2".into(), json!(update_type));
    fields.insert("3".into(), json!(direction));
    fields.insert("4".into(), json!(batch_status));
    fields.insert("7".into(), Value::Array(encoded));
    if error_code != 0 {
        fields.insert("8".into(), json!(error_code));
    }
    if let Some(note_id) = from_note_id.filter(|b| !b.is_empty()) {
        fields.insert("9".into(), bytes_val(note_id));
    }
    if request_id != 0 {
        fields.insert("10".into(), json!(request_id));
    }
    let body = enc_msg("NoteListItem", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(3), Some(body))
}

#[allow(clippy::too_many_arguments)]
pub fn note_detail_meta(
    magic: i64,
    note_id: &[u8],
    title: &str,
    display_time: &str,
    is_pinned: bool,
    total_pages: i64,
    total_lines: i64,
    error_code: i64,
    request_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), bytes_val(note_id));
    fields.insert("2".into(), json!(title));
    fields.insert("3".into(), json!(display_time));
    fields.insert("4".into(), json!(if is_pinned { 1 } else { 0 }));
    fields.insert("5".into(), json!(total_pages));
    fields.insert("6".into(), json!(total_lines));
    if error_code != 0 {
        fields.insert("7".into(), json!(error_code));
    }
    if request_id != 0 {
        fields.insert("8".into(), json!(request_id));
    }
    let body = enc_msg("NoteDetailMeta", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(4), Some(body))
}

#[allow(clippy::too_many_arguments)]
pub fn note_detail_page(
    magic: i64,
    note_id: &[u8],
    page_id: i64,
    page_line_count: i64,
    page_text: &str,
    start_line: i64,
    request_id: i64,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), bytes_val(note_id));
    fields.insert("2".into(), json!(page_id));
    fields.insert("3".into(), json!(page_line_count));
    fields.insert("4".into(), json!(page_text));
    fields.insert("5".into(), json!(start_line));
    if request_id != 0 {
        fields.insert("6".into(), json!(request_id));
    }
    if error_code != 0 {
        fields.insert("7".into(), json!(error_code));
    }
    let body = enc_msg("NoteDetailPage", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(5), Some(body))
}

pub fn note_control(
    magic: i64,
    cmd: i64,
    entry: Option<i64>,
    error_code: i64,
    note_id: Option<&[u8]>,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(cmd));
    if let Some(v) = entry {
        fields.insert("2".into(), json!(v));
    }
    if error_code != 0 {
        fields.insert("3".into(), json!(error_code));
    }
    if let Some(nid) = note_id {
        fields.insert("4".into(), bytes_val(nid));
    }
    let body = enc_msg("NoteControl", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(6), Some(body))
}

pub fn note_close(magic: i64, note_id: Option<&[u8]>) -> Vec<u8> {
    note_control(magic, 2, None, 0, note_id, 4)
}

pub fn note_refresh(magic: i64, note_id: Option<&[u8]>) -> Vec<u8> {
    note_control(magic, 4, None, 0, note_id, 4)
}

pub fn note_detail_invalid(magic: i64, note_id: &[u8]) -> Vec<u8> {
    note_control(magic, 5, None, 0, Some(note_id), 4)
}

pub fn note_draft_asr_result(
    magic: i64,
    replace_from: i64,
    text: &str,
    line_count: i64,
    is_final: bool,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "NoteDraftAsrResult",
        num_obj(vec![
            (1, json!(replace_from)),
            (2, json!(text)),
            (3, json!(line_count)),
            (4, json!(if is_final { 1 } else { 0 })),
        ]),
    );
    pkg("NoteDataPackage", command_id, magic, Some(13), Some(body))
}

pub fn note_comm_resp(magic: i64, acked_command: i64, error_code: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "NoteCommResp",
        num_obj(vec![(1, json!(acked_command)), (2, json!(error_code))]),
    );
    pkg("NoteDataPackage", command_id, magic, Some(12), Some(body))
}

pub fn note_status_notify(
    magic: i64,
    cmd: i64,
    entry: Option<i64>,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(cmd));
    if let Some(v) = entry {
        fields.insert("2".into(), json!(v));
    }
    if error_code != 0 {
        fields.insert("3".into(), json!(error_code));
    }
    let body = enc_msg("NoteStatusNotify", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(11), Some(body))
}

pub fn note_list_request(
    magic: i64,
    direction: i64,
    from_note_id: Option<&[u8]>,
    request_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(direction));
    if let Some(nid) = from_note_id.filter(|b| !b.is_empty()) {
        fields.insert("2".into(), bytes_val(nid));
    }
    if request_id != 0 {
        fields.insert("3".into(), json!(request_id));
    }
    let body = enc_msg("NoteListRequest", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(7), Some(body))
}

pub fn note_detail_request(
    magic: i64,
    note_id: &[u8],
    request_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), bytes_val(note_id));
    if request_id != 0 {
        fields.insert("2".into(), json!(request_id));
    }
    let body = enc_msg("NoteDetailRequest", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(8), Some(body))
}

pub fn note_page_request(
    magic: i64,
    note_id: &[u8],
    page_id: i64,
    request_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), bytes_val(note_id));
    fields.insert("2".into(), json!(page_id));
    if request_id != 0 {
        fields.insert("3".into(), json!(request_id));
    }
    let body = enc_msg("NoteDetailPageRequest", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(9), Some(body))
}

pub fn note_page_load_done(
    magic: i64,
    note_id: &[u8],
    start_page_id: i64,
    end_page_id: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "NotePageLoadDone",
        num_obj(vec![
            (1, bytes_val(note_id)),
            (2, json!(start_page_id)),
            (3, json!(end_page_id)),
        ]),
    );
    pkg("NoteDataPackage", command_id, magic, Some(10), Some(body))
}

pub fn note_draft_control(magic: i64, action: i64, entry: Option<i64>, command_id: i64) -> Vec<u8> {
    let mut fields = Map::new();
    fields.insert("1".into(), json!(action));
    if let Some(v) = entry {
        fields.insert("2".into(), json!(v));
    }
    let body = enc_msg("NoteDraftControl", Value::Object(fields));
    pkg("NoteDataPackage", command_id, magic, Some(14), Some(body))
}

pub fn note_draft_voice_control(magic: i64, action: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg("NoteDraftVoiceControl", num_obj(vec![(1, json!(action))]));
    pkg("NoteDataPackage", command_id, magic, Some(15), Some(body))
}

pub fn note_network_status(magic: i64, disconnected: bool, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "NoteNetworkStatus",
        num_obj(vec![(1, json!(if disconnected { 1 } else { 0 }))]),
    );
    pkg("NoteDataPackage", command_id, magic, Some(16), Some(body))
}

pub fn parse_note(payload: &[u8]) -> Value {
    let raw = decode_or_empty("NoteDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x12, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    let mapping = [
        ("listItem", "list_item"),
        ("detailMeta", "detail_meta"),
        ("detailPage", "detail_page"),
        ("ctrl", "ctrl"),
        ("listReq", "list_req"),
        ("detailReq", "detail_req"),
        ("pageReq", "page_req"),
        ("loadDone", "load_done"),
        ("statusNotify", "status_notify"),
        ("commResp", "comm_resp"),
        ("draftAsrResult", "draft_asr"),
        ("draftControl", "draft_control"),
        ("draftVoiceControl", "draft_voice"),
        ("networkStatus", "network_status"),
    ];
    for (field, key) in mapping {
        insert_if_present(&mut out, &raw, field, key);
    }
    if let Some(li) = out.get_mut("list_item").and_then(|v| v.as_object_mut()) {
        if let Some(items) = li.get_mut("items").and_then(|v| v.as_array_mut()) {
            for item in items {
                if let Some(obj) = item.as_object_mut() {
                    let title = txt_value(obj.get("title"));
                    let summary = txt_value(obj.get("summary"));
                    obj.insert("title".into(), json!(title));
                    obj.insert("summary".into(), json!(summary));
                }
            }
        }
    }
    if let Some(dm) = out.get_mut("detail_meta").and_then(|v| v.as_object_mut()) {
        let title = txt_value(dm.get("title"));
        dm.insert("title".into(), json!(title));
    }
    if let Some(dp) = out.get_mut("detail_page").and_then(|v| v.as_object_mut()) {
        let text = txt_value(dp.get("pageText"));
        dp.insert("pageText".into(), json!(text));
    }
    if let Some(da) = out.get_mut("draft_asr").and_then(|v| v.as_object_mut()) {
        let text = txt_value(da.get("text"));
        da.insert("text".into(), json!(text));
    }
    Value::Object(out)
}
// ---- DashboardExt (0x1F) ---------------------------------------------------

pub fn dashboard_ext_request_info(magic: i64, cmd: i64) -> Vec<u8> {
    let body = enc_msg("AppRequestPbFileInfo", num_obj(vec![(1, json!(cmd))]));
    pkg("DashboardExtPackage", 0, magic, Some(3), Some(body))
}

pub fn dashboard_ext_response_info(
    magic: i64,
    exists: bool,
    version: &str,
    hash_code: &str,
) -> Vec<u8> {
    let body = enc_msg(
        "OsResponsePbFileInfo",
        num_obj(vec![
            (1, json!(if exists { 1 } else { 0 })),
            (2, json!(version)),
            (3, json!(hash_code)),
        ]),
    );
    pkg("DashboardExtPackage", 1, magic, Some(4), Some(body))
}

pub fn dashboard_ext_request_upgrade(magic: i64, cmd: i64) -> Vec<u8> {
    let body = enc_msg("AppRequestUpgradePbFile", num_obj(vec![(1, json!(cmd))]));
    pkg("DashboardExtPackage", 2, magic, Some(5), Some(body))
}

pub fn dashboard_ext_response_upgrade(magic: i64, status: i64) -> Vec<u8> {
    let body = enc_msg("OsResponseUpgradePbFile", num_obj(vec![(1, json!(status))]));
    pkg("DashboardExtPackage", 3, magic, Some(6), Some(body))
}

pub fn dashboard_ext_transmit_start(magic: i64, cmd: i64) -> Vec<u8> {
    let body = enc_msg(
        "OsNotifyPbFileTransmitStart",
        num_obj(vec![(1, json!(cmd))]),
    );
    pkg("DashboardExtPackage", 4, magic, Some(7), Some(body))
}

#[allow(clippy::too_many_arguments)]
pub fn dashboard_ext_send_file(
    magic: i64,
    session_id: i64,
    total_size: i64,
    fragment_index: i64,
    data: &[u8],
    compress_mode: i64,
    fragment_packet_size: Option<i64>,
) -> Vec<u8> {
    let body = enc_msg(
        "AppSendPbFileData",
        num_obj(vec![
            (1, json!(session_id)),
            (2, json!(total_size)),
            (3, json!(compress_mode)),
            (4, json!(fragment_index)),
            (5, json!(fragment_packet_size.unwrap_or(data.len() as i64))),
            (6, bytes_val(data)),
        ]),
    );
    pkg("DashboardExtPackage", 5, magic, Some(8), Some(body))
}

#[allow(clippy::too_many_arguments)]
pub fn dashboard_ext_file_response(
    magic: i64,
    session_id: i64,
    total_size: i64,
    fragment_index: i64,
    fragment_packet_size: i64,
    compress_mode: i64,
    status: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "OsResponsePbFileData",
        num_obj(vec![
            (1, json!(session_id)),
            (2, json!(total_size)),
            (3, json!(compress_mode)),
            (4, json!(fragment_index)),
            (5, json!(fragment_packet_size)),
            (6, json!(status)),
        ]),
    );
    pkg("DashboardExtPackage", 6, magic, Some(9), Some(body))
}

pub fn dashboard_ext_notify_update(magic: i64, cmd: i64) -> Vec<u8> {
    let body = enc_msg("OsNotifyPbFileUpdate", num_obj(vec![(1, json!(cmd))]));
    pkg("DashboardExtPackage", 7, magic, Some(10), Some(body))
}

#[allow(clippy::too_many_arguments)]
pub fn dashboard_ext_widget_ctx_response(
    magic: i64,
    sub_cmd: i64,
    status: i64,
    widget_position_index: i64,
    user_ext_index: i64,
    map_session_id: i64,
    map_fragment_index: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "OsResponseWidgetCtx",
        num_obj(vec![
            (1, json!(sub_cmd)),
            (2, json!(status)),
            (3, json!(widget_position_index)),
            (4, json!(user_ext_index)),
            (5, json!(map_session_id)),
            (6, json!(map_fragment_index)),
        ]),
    );
    pkg("DashboardExtPackage", 9, magic, Some(12), Some(body))
}

pub fn parse_dashboard_ext(payload: &[u8]) -> Value {
    let raw = decode_or_empty("DashboardExtPackage", payload);
    let cmd = int_field(&raw, "cmdId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    let command = command_name(0x1F, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    out.insert("command".into(), json!(command));
    let mapping = [
        ("ReqPbInfoMsg", "req_pb_info"),
        ("ResPbInfoMsg", "pb_info"),
        ("ReqPbUpgrade", "req_upgrade"),
        ("ResPbupgrade", "upgrade_status"),
        ("NotifyPbTransStart", "transmit_start"),
        ("SendPbFile", "send_file"),
        ("ResPbFile", "res_file"),
        ("NotifyPbUpdate", "update_notify"),
        ("WidgetCtxUpdate", "widget_ctx_update"),
        ("ResWidgetCtx", "widget_ctx"),
    ];
    for (field, key) in mapping {
        insert_if_present(&mut out, &raw, field, key);
    }
    Value::Object(out)
}

/// Port of Python `dashboard_ext_layout_encode(...)`. The optional arguments
/// correspond to the Python keyword defaults (`widget_seq` defaults to
/// `[0, 2, 3, 4, 6, 7]`, `watchface`/`user_ext` to omitted).
pub fn dashboard_ext_layout_encode(
    version: &str,
    hash_code: &str,
    pos: i64,
    widget_seq: Option<&[i64]>,
    watchface: Option<&Value>,
    user_ext: Option<&Value>,
) -> Vec<u8> {
    let default_seq = [0i64, 2, 3, 4, 6, 7];
    let seq: Vec<i64> = widget_seq
        .map(|s| s.to_vec())
        .unwrap_or_else(|| default_seq.to_vec());
    let build = |h: &str| -> Vec<u8> {
        let mut fields = Map::new();
        fields.insert("1".into(), json!(version));
        fields.insert("2".into(), json!(h));
        fields.insert("3".into(), json!(pos));
        fields.insert("4".into(), json!(seq.len()));
        if !seq.is_empty() {
            fields.insert(
                "6".into(),
                Value::Array(seq.iter().map(|v| json!(v)).collect()),
            );
        }
        if let Some(wf) = watchface.filter(|v| truthy(v)) {
            let l1 = enc_msg(
                "WatchfaceLayout1Cfg",
                num_obj(vec![
                    (1, json!(pick_i(wf, &["clock_type"], 0))),
                    (2, json!(pick_i(wf, &["left_select"], 1))),
                    (3, json!(pick_i(wf, &["right_select"], 4))),
                ]),
            );
            let l2 = enc_msg(
                "WatchfaceLayout2Cfg",
                num_obj(vec![
                    (1, json!(pick_i(wf, &["align_index"], 0))),
                    (2, json!(pick_i(wf, &["clock_type"], 0))),
                    (3, json!(pick_i(wf, &["date_en"], 1))),
                ]),
            );
            let l3 = enc_msg(
                "WatchfaceLayout3Cfg",
                num_obj(vec![
                    (1, json!(pick_i(wf, &["align_index"], 0))),
                    (2, json!(pick_i(wf, &["date_en"], 1))),
                    (3, json!(pick_i(wf, &["temperature_en"], 1))),
                ]),
            );
            let l4 = enc_msg(
                "WatchfaceLayout4Cfg",
                num_obj(vec![
                    (1, json!(pick_i(wf, &["align_index"], 0))),
                    (2, json!(pick_i(wf, &["world_clock_cnt"], 0))),
                ]),
            );
            let wf_body = enc_msg(
                "watchfaceLayoutConfigure",
                num_obj(vec![
                    (1, bytes_val(&l1)),
                    (2, bytes_val(&l2)),
                    (3, bytes_val(&l3)),
                    (4, bytes_val(&l4)),
                ]),
            );
            fields.insert("7".into(), bytes_val(&wf_body));
        }
        if let Some(ext) = user_ext.filter(|v| truthy(v)) {
            let mut arr = Vec::new();
            for u in ext.as_array().cloned().unwrap_or_default() {
                let mini = u.get("mini").map(|v| json_bool(v, true)).unwrap_or(true);
                let obj = enc_msg(
                    if mini {
                        "mini_widget_object"
                    } else {
                        "expand_widget_object"
                    },
                    num_obj(vec![
                        (1, json!(pick_i(&u, &["widget_position_index"], 0))),
                        (2, json!(pick_i(&u, &["user_ext_index"], 0))),
                        (3, json!(pick_i(&u, &["container_type"], 0))),
                        (4, json!(pick_i(&u, &["layout_x"], 0))),
                        (5, json!(pick_i(&u, &["layout_y"], 0))),
                        (6, json!(pick_i(&u, &["layout_height"], 32))),
                        (7, json!(pick_i(&u, &["layout_length"], 144))),
                    ]),
                );
                let mut uf = Map::new();
                uf.insert("1".into(), json!(pick_str(&u, &["name"], "Custom widget")));
                uf.insert("5".into(), json!(pick_i(&u, &["setup_status"], 0)));
                uf.insert("6".into(), json!(pick_i(&u, &["widget_position_index"], 0)));
                uf.insert(
                    if mini { "2" } else { "3" }.into(),
                    Value::Array(vec![bytes_val(&obj)]),
                );
                if let Some(icon) = u.get("icon_raw_data").filter(|v| truthy(v)) {
                    let b = value_bytes(icon).unwrap_or_default();
                    uf.insert("4".into(), bytes_val(&b));
                }
                arr.push(bytes_val(&enc_msg(
                    "UserExtLayoutConfigure",
                    Value::Object(uf),
                )));
            }
            fields.insert("8".into(), Value::Array(arr));
        }
        enc_msg("DashboardExtLayoutConfigureFile", Value::Object(fields))
    };
    let hash_owned;
    let hash = if hash_code.is_empty() {
        hash_owned = crate::g2::ota::sha256_hex(&build(""));
        &hash_owned
    } else {
        hash_code
    };
    build(hash)
}

pub fn dashboard_ext_layout_parse(data: &[u8]) -> Value {
    let raw = decode_or_empty("DashboardExtLayoutConfigureFile", data);
    json!({
        "version": txt(&raw, "pbFileVersion"),
        "hash": txt(&raw, "pbFileHashCode"),
        "pos": int_field(&raw, "pos", 0),
        "widget_count": int_field(&raw, "widgetCount", 0),
        "widget_seq": raw.get("widgetSeq").cloned().unwrap_or(json!([])),
        "user_ext": raw.get("userExtCfg").cloned().unwrap_or(json!([])),
        "watchface": raw.get("watchfaceLayout").cloned().unwrap_or(Value::Null),
    })
}

// ---- ModuleConfig (0x20), SyncInfo (0x0D) ----------------------------------

pub fn module_config_system(magic: i64, language_index: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "send_system_general_setting",
        num_obj(vec![(1, json!(language_index))]),
    );
    pkg(
        "module_configure_main_msg_ctx",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn module_config_dashboard(magic: i64, auto_close_value: i64, command_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "dashboard_general_setting",
        num_obj(vec![(1, json!(auto_close_value))]),
    );
    pkg(
        "module_configure_main_msg_ctx",
        command_id,
        magic,
        Some(4),
        Some(body),
    )
}

pub fn module_config_inquire(magic: i64, command_id: i64) -> Vec<u8> {
    pkg(
        "module_configure_main_msg_ctx",
        command_id,
        magic,
        None,
        None,
    )
}

pub fn parse_module_config(payload: &[u8]) -> Value {
    let raw = decode_or_empty("module_configure_main_msg_ctx", payload);
    let cmd = int_field(&raw, "cmd", 0);
    let command = command_name(0x20, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    let language_index = raw
        .get("SysGeneralSetting")
        .and_then(|v| v.get("languageIndex"))
        .cloned()
        .unwrap_or(Value::Null);
    let auto_close_value = raw
        .get("DashboardGeneralSetting")
        .and_then(|v| v.get("autoCloseValue"))
        .cloned()
        .unwrap_or(Value::Null);
    json!({
        "command_id": cmd,
        "magic": int_field(&raw, "magicRandom", 0),
        "command": command,
        "language_index": language_index,
        "auto_close_value": auto_close_value,
    })
}

pub fn syncinfo_request(magic: i64) -> Vec<u8> {
    pkg("sync_info_main_msg_ctx", 0, magic, None, None)
}

pub fn syncinfo_notify(magic: i64, background_app_id: i64, foreground_app_id: i64) -> Vec<u8> {
    let body = enc_msg(
        "sync_info_data_msg",
        num_obj(vec![
            (1, json!(background_app_id)),
            (2, json!(foreground_app_id)),
        ]),
    );
    pkg("sync_info_main_msg_ctx", 1, magic, Some(3), Some(body))
}

pub fn parse_syncinfo(payload: &[u8]) -> Value {
    let raw = decode_or_empty("sync_info_main_msg_ctx", payload);
    let cmd = int_field(&raw, "cmdList", 0);
    let data = raw.get("dataMsg").cloned().unwrap_or_else(|| json!({}));
    let command = command_name(0x0D, cmd as u8)
        .map(|s| s.to_string())
        .unwrap_or_else(|| cmd.to_string());
    let background = data.get("backgroundAppID").cloned().unwrap_or(json!(0));
    let foreground = data.get("foregroundAppID").cloned().unwrap_or(json!(0));
    json!({
        "command_id": cmd,
        "magic": int_field(&raw, "magicRandom", 0),
        "command": command,
        "background_app_id": background,
        "foreground_app_id": foreground,
    })
}

// ---- GlassesCase (0x81), RingRelay (0x91) ---------------------------------

#[allow(clippy::too_many_arguments)]
pub fn glasses_case_info(
    magic: i64,
    soc: i64,
    charge_status: i64,
    lid_status: i64,
    in_case_status: i64,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "GlassesCaseInfo",
        num_obj(vec![
            (1, json!(soc)),
            (2, json!(charge_status)),
            (3, json!(lid_status)),
            (4, json!(in_case_status)),
            (5, json!(error_code)),
        ]),
    );
    pkg(
        "GlassesCaseDataPackage",
        command_id,
        magic,
        Some(3),
        Some(body),
    )
}

pub fn parse_glasses_case(payload: &[u8]) -> Value {
    let raw = decode_or_empty("GlassesCaseDataPackage", payload);
    let info = raw.get("caseInfo").cloned().unwrap_or_else(|| json!({}));
    let cmd = int_field(&raw, "commandId", 0);
    json!({
        "command_id": cmd,
        "magic": int_field(&raw, "magicRandom", 0),
        "case_info": info,
    })
}

pub fn ring_relay_event(
    magic: i64,
    ring_mac: &[u8],
    event_id: i64,
    event_param: i64,
    error_code: i64,
    command_id: i64,
) -> Vec<u8> {
    let body = enc_msg(
        "RingEvent",
        num_obj(vec![
            (1, bytes_val(ring_mac)),
            (2, json!(event_id)),
            (3, json!(event_param)),
            (4, json!(error_code)),
        ]),
    );
    pkg("RingDataPackage", command_id, magic, Some(3), Some(body))
}

/// Port of Python `ring_relay_raw_data(magic, command_id, **values)`. `values`
/// is a JSON object using the Python keyword aliases (`hr`, `steps`, ...).
pub fn ring_relay_raw_data(magic: i64, command_id: i64, values: &Value) -> Vec<u8> {
    let alias: [(&str, u32); 28] = [
        ("battery", 1),
        ("charge_states", 2),
        ("chargeStates", 2),
        ("hr", 3),
        ("hr_timestamp", 4),
        ("hrTimestamp", 4),
        ("spo2", 5),
        ("spo2_timestamp", 6),
        ("spo2Timestamp", 6),
        ("hrv", 7),
        ("hrv_timestamp", 8),
        ("hrvTimestamp", 8),
        ("temp", 9),
        ("temp_timestamp", 10),
        ("tempTimestamp", 10),
        ("act_kcal", 11),
        ("actKcal", 11),
        ("act_kcal_timestamp", 12),
        ("actKcalTimestamp", 12),
        ("all_kcal", 13),
        ("allKcal", 13),
        ("all_kcal_timestamp", 14),
        ("allKcalTimestamp", 14),
        ("steps", 15),
        ("steps_timestamp", 16),
        ("stepsTimestamp", 16),
        ("error_code", 17),
        ("errorCode", 17),
    ];
    let mut fields = Map::new();
    if let Value::Object(map) = values {
        for (key, value) in map {
            if value.is_null() {
                continue;
            }
            if let Some((_, tag)) = alias.iter().find(|(k, _)| k == key) {
                fields.insert(tag.to_string(), value.clone());
            }
        }
    }
    let body = enc_msg("RingRawData", Value::Object(fields));
    pkg("RingDataPackage", command_id, magic, Some(4), Some(body))
}

pub fn parse_ring_relay(payload: &[u8]) -> Value {
    let raw = decode_or_empty("RingDataPackage", payload);
    let cmd = int_field(&raw, "commandId", 0);
    let mut out = Map::new();
    out.insert("command_id".into(), json!(cmd));
    out.insert("magic".into(), json!(int_field(&raw, "magicRandom", 0)));
    if let Some(v) = raw.get("event") {
        out.insert("event".into(), v.clone());
    }
    if let Some(v) = raw.get("rawData") {
        out.insert("raw_data".into(), v.clone());
    }
    Value::Object(out)
}

// ---- misc parse dispatch ---------------------------------------------------

pub fn parser_for_sid(sid: u8) -> Option<fn(&[u8]) -> Value> {
    match sid {
        0x01 => Some(parse_dashboard),
        0x03 => Some(parse_menu),
        0x04 => Some(parse_notification),
        0x05 => Some(parse_translate),
        0x06 => Some(parse_teleprompt),
        0x07 => Some(parse_evenai),
        0x08 => Some(parse_navigation),
        0x09 => Some(parse_g2setting),
        0x0A => Some(parse_transcribe),
        0x0B => Some(parse_conversate),
        0x0C => Some(parse_quicklist),
        0x0D => Some(parse_syncinfo),
        0x0E => Some(parse_health),
        0x0F => Some(parse_logger),
        0x10 => Some(parse_onboarding),
        0x11 => Some(parse_tracepoint),
        0x12 => Some(parse_note),
        0x13 => Some(parse_audio_report),
        0x1F => Some(parse_dashboard_ext),
        0x20 => Some(parse_module_config),
        0x30 => Some(parse_terminal),
        0x80 => Some(parse_devcfg),
        0x81 => Some(parse_glasses_case),
        0x91 => Some(parse_ring_relay),
        0xE0 => Some(parse_evenhub),
        _ => None,
    }
}

/// The Python `PARSERS` dispatch table as `(sid, parser)` pairs.
pub fn parsers() -> Vec<(u8, fn(&[u8]) -> Value)> {
    let mut out = Vec::new();
    for sid in [
        0x01u8, 0x03, 0x04, 0x05, 0x06, 0x07, 0x08, 0x09, 0x0A, 0x0B, 0x0C, 0x0D, 0x0E, 0x0F, 0x10,
        0x11, 0x12, 0x13, 0x1F, 0x20, 0x30, 0x80, 0x81, 0x91, 0xE0,
    ] {
        if let Some(parser) = parser_for_sid(sid) {
            out.push((sid, parser));
        }
    }
    out
}

pub fn parse_package(sid: u8, payload: &[u8]) -> Value {
    match sid {
        0x01 => parse_dashboard(payload),
        0x03 => parse_menu(payload),
        0x04 => parse_notification(payload),
        0x05 => parse_translate(payload),
        0x06 => parse_teleprompt(payload),
        0x07 => parse_evenai(payload),
        0x08 => parse_navigation(payload),
        0x09 => parse_g2setting(payload),
        0x0A => parse_transcribe(payload),
        0x0B => parse_conversate(payload),
        0x0C => parse_quicklist(payload),
        0x0D => parse_syncinfo(payload),
        0x0E => parse_health(payload),
        0x0F => parse_logger(payload),
        0x10 => parse_onboarding(payload),
        0x11 => parse_tracepoint(payload),
        0x12 => parse_note(payload),
        0x13 => parse_audio_report(payload),
        0x1F => parse_dashboard_ext(payload),
        0x20 => parse_module_config(payload),
        0x30 => parse_terminal(payload),
        0x80 => parse_devcfg(payload),
        0x81 => parse_glasses_case(payload),
        0x91 => parse_ring_relay(payload),
        0xE0 => parse_evenhub(payload),
        _ => {
            if let Some(spec) = get_service(sid) {
                if !spec.message.is_empty() {
                    return parse_generic_package(spec.message, payload)
                        .unwrap_or_else(|_| json!({}));
                }
            }
            json!({"sid": sid, "payload": bytes_to_json(payload)})
        }
    }
}

// ---- typed SID / command enums --------------------------------------------

macro_rules! value_enum {
    ($name:ident { $($variant:ident = $value:expr),* $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq)]
        #[repr(u8)]
        pub enum $name { $($variant = $value),* }
        impl $name {
            pub fn value(self) -> u8 { self as u8 }
        }
    };
}

value_enum!(Sid {
    Dashboard = 0x01, Menu = 0x03, Notification = 0x04, Translate = 0x05,
    Teleprompt = 0x06, EvenAi = 0x07, Navigation = 0x08, G2Setting = 0x09,
    Transcribe = 0x0A, Conversate = 0x0B, Quicklist = 0x0C, SyncInfo = 0x0D,
    Health = 0x0E, Logger = 0x0F, Onboarding = 0x10, Tracepoint = 0x11,
    Note = 0x12, AudioReport = 0x13, DashboardExt = 0x1F, ModuleConfig = 0x20,
    Terminal = 0x30, DevCfg = 0x80, GlassesCase = 0x81, RingRelay = 0x91,
    OtaControl = 0xC0, OtaBlock = 0xC1, EfsCommand = 0xC4, EfsData = 0xC5,
    EfsExport = 0xC6, EfsCancel = 0xC7, EvenHub = 0xE0,
});

pub type G2Sid = Sid;
pub type G2SID = Sid;

value_enum!(DevCfgCmd {
    NoneCommand = 0, Authentication = 4, PipeRoleChange = 5, RingConnectInfo = 6,
    BleConnectParam = 7, DisconnectInfo = 8, UnpairInfo = 9, CommandException = 10,
    SetDeviceInfo = 11, GetDeviceInfo = 12, RestoreToFactorySettings = 13,
    BaseConnectHeartBeat = 14, QuickRestart = 15, TimeSync = 128, AudControl = 129,
    HeartbeatCfgSet = 130, HeartbeatCfgGet = 131, HeartbeatReport = 132,
});

value_enum!(G2SettingCmd {
    NoneCommand = 0, DeviceReceiveInfo = 1, DeviceReceiveRequest = 2,
    DeviceSendToApp = 3, DeviceRespondToApp = 4, AppRespondToDevice = 5,
});

value_enum!(EvenHubCmd {
    CreatePage = 0, CreatePageAck = 1, DeviceEvent = 2, ImageRawData = 3,
    ImageRawDataAck = 4, TextUpdate = 5, TextUpdateAck = 6, RebuildPage = 7,
    RebuildPageAck = 8, Shutdown = 9, ShutdownAck = 10, PrivateEvent = 11,
    Heartbeat = 12, HeartbeatAck = 13, PrivateSystemEvent = 14, AudioCtr = 15,
    AudioCtrAck = 16, MenuStartupNotify = 17, MenuStartupResponse = 18,
    OpenImu = 19, ImuAck = 20, MenuItemClick = 21, MenuSubitemSwitchRequest = 22,
    MenuSubitemSwitchResponse = 23,
});

value_enum!(EvenAiCmd {
    NoneCommand = 0, Ctrl = 1, VadInfo = 2, Ask = 3, Analyse = 4, Reply = 5,
    Skill = 6, Prompt = 7, Event = 8, Heartbeat = 9, Config = 10, Home = 11,
    History = 12, AgentSync = 13, AgentMenuRequest = 14, AgentSwitchRequest = 15,
    AgentSwitchResponse = 16, AgentSwitchInfo = 17, CommRsp = 161,
});

value_enum!(TranslateCmd {
    NoneCommand = 0, TranslateCtrl = 1, TranslateResult = 2, TranslateNotify = 161,
    CommResp = 162, TranslateModeSwitch = 163, TranslateOsRequestLangSwitch = 164,
    TranslateAppResponseLangSwitch = 165, TranslateHeartbeat = 255,
});

value_enum!(NotificationCmd {
    NoneCommand = 0, NotificationCtrl = 1, NotificationIos = 2,
    NotificationWhitelistCtrl = 3, NotificationWhitelistChk = 4,
    NotificationCommRsp = 161,
});

value_enum!(QuicklistCmd {
    NoneCommand = 0, Item = 1, MultItems = 2, Event = 3, ForegroundControl = 4,
    ForegroundAsrResult = 5, ForegroundResult = 6, CommRsp = 161,
});
