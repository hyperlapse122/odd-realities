//! Phone-protocol commands the console sends with one click, as the Even app would.

use super::history::{ReplyFilter, Request};
use crate::model;
use even_emulator_core::r1::frame::resolve_args;
use serde_json::{Value, json};

/// Flags bit 0x20: the right lens forwards the message to the left one.
const SYNC_BOTH: u64 = 32;
const DEVCFG: (&str, u8) = ("DevCfgDataPackage", 0x80);
const SETTING: (&str, u8) = ("G2SettingPackage", 0x09);
const EVEN_AI: (&str, u8) = ("EvenAIDataPackage", 0x07);
const NOTIFICATION: (&str, u8) = ("NotificationDataPackage", 0x04);
const EVENHUB: (&str, u8) = ("evenhub_main_msg_ctx", 0xE0);
/// Brightness levels the G2 accepts.
pub(super) const BRIGHTNESS: std::ops::RangeInclusive<u8> = 2..=100;
/// The R/L lens MAC addresses `linkToGlasses` hands the ring.
const GLASSES_MACS: &str = "010203040506111213141516";

/// A command with no input of its own.
pub(super) struct Preset {
    pub id: &'static str,
    pub label: &'static str,
    /// What goes over the wire, for the tooltip.
    pub detail: &'static str,
    pub build: fn() -> Request,
}

pub(super) const G2_SESSION: [Preset; 8] = [
    Preset {
        id: "g2-auth",
        label: "Authenticate",
        detail: "DevCfgDataPackage cmd 4 on SID 0x80",
        build: || {
            devcfg(
                "g2-auth",
                "Authenticate",
                4,
                "authMgr",
                json!({"secAuth": true, "phoneType": 4}),
                SYNC_BOTH,
            )
        },
    },
    Preset {
        id: "g2-role",
        label: "Pipe role",
        detail: "DevCfgDataPackage cmd 5 on SID 0x80",
        build: || {
            devcfg(
                "g2-role",
                "Pipe role",
                5,
                "roleChange",
                json!({"asCmdRole": 1}),
                SYNC_BOTH,
            )
        },
    },
    Preset {
        id: "g2-time-sync",
        label: "Time sync",
        detail: "DevCfgDataPackage cmd 128 on SID 0x80",
        build: || {
            let now = json!({"timestamp": model::now_unix_secs(), "timezone": 0});
            devcfg("g2-time-sync", "Time sync", 128, "timeSync", now, SYNC_BOTH)
        },
    },
    Preset {
        id: "g2-heartbeat",
        label: "Heartbeat",
        detail: "DevCfgDataPackage cmd 14 on SID 0x80",
        build: || {
            devcfg(
                "g2-heartbeat",
                "Heartbeat",
                14,
                "baseHeartBeat",
                json!({}),
                0,
            )
        },
    },
    Preset {
        id: "g2-heartbeat-config",
        label: "Heartbeat config",
        detail: "DevCfgDataPackage cmd 130 on SID 0x80",
        build: || {
            let config = json!({"enable": true, "intervalS": 15});
            devcfg(
                "g2-heartbeat-config",
                "Heartbeat config",
                130,
                "heartbeatCfg",
                config,
                SYNC_BOTH,
            )
        },
    },
    Preset {
        id: "g2-request-settings",
        label: "Request settings",
        detail: "G2SettingPackage cmd 2 on SID 0x09",
        build: || {
            let fields = json!({
                "commandId": 2,
                "magicRandom": model::fresh_magic(),
                "deviceReceiveRequestFromApp": {"settingInfoType": 1},
            });
            g2_message(
                "g2-request-settings",
                "Request settings",
                SETTING,
                fields,
                SYNC_BOTH,
            )
        },
    },
    Preset {
        id: "g2-even-ai-open",
        label: "Open Even AI",
        detail: "EvenAIDataPackage cmd 1 on SID 0x07",
        build: || {
            let fields = json!({
                "commandId": 1,
                "magicRandom": model::fresh_magic(),
                "ctrl": {"status": 2},
            });
            g2_message(
                "g2-even-ai-open",
                "Open Even AI",
                EVEN_AI,
                fields,
                SYNC_BOTH,
            )
        },
    },
    Preset {
        id: "g2-notification-control",
        label: "Notification control",
        detail: "NotificationDataPackage cmd 1 on SID 0x04",
        build: || {
            let fields = json!({
                "commandId": 1,
                "magicRandom": model::fresh_magic(),
                "ctrl": {
                    "notifEnable": true,
                    "autoDispEnable": true,
                    "dispTime": 5,
                    "avoidDisturbEnable": false,
                },
            });
            g2_message(
                "g2-notification-control",
                "Notification control",
                NOTIFICATION,
                fields,
                SYNC_BOTH,
            )
        },
    },
];

pub(super) const R1_COMMANDS: [Preset; 9] = [
    Preset {
        id: "r1-pair-auth",
        label: "Pair auth",
        detail: "system pairAuth, payload 01 (phone)",
        build: || {
            r1_system(
                "r1-pair-auth",
                "Pair auth",
                "pairAuth",
                2,
                Some("01".into()),
                1,
            )
        },
    },
    Preset {
        id: "r1-device-status",
        label: "Device status",
        detail: "system deviceStatus",
        build: || {
            r1_system(
                "r1-device-status",
                "Device status",
                "deviceStatus",
                0,
                None,
                4660,
            )
        },
    },
    Preset {
        id: "r1-health-settings",
        label: "Health settings",
        detail: "system healthSettingsStatus",
        build: || {
            r1_system(
                "r1-health-settings",
                "Health settings",
                "healthSettingsStatus",
                0,
                None,
                1,
            )
        },
    },
    Preset {
        id: "r1-system-settings",
        label: "System settings",
        detail: "system systemSettingsStatus",
        build: || {
            r1_system(
                "r1-system-settings",
                "System settings",
                "systemSettingsStatus",
                0,
                None,
                1,
            )
        },
    },
    Preset {
        id: "r1-time-sync",
        label: "Time sync",
        detail: "system systemTime with the current time",
        build: || {
            let payload = Some(model::r1_time_sync_payload());
            r1_system("r1-time-sync", "Time sync", "systemTime", 2, payload, 1)
        },
    },
    Preset {
        id: "r1-link-glasses",
        label: "Link to glasses",
        detail: "system linkToGlasses with the R and L lens MACs",
        build: || {
            let payload = Some(GLASSES_MACS.into());
            r1_system(
                "r1-link-glasses",
                "Link to glasses",
                "linkToGlasses",
                2,
                payload,
                1,
            )
        },
    },
    Preset {
        id: "r1-get-algo-key",
        label: "Get algo key",
        detail: "system getAlgoKeyStatus",
        build: || {
            r1_system(
                "r1-get-algo-key",
                "Get algo key",
                "getAlgoKeyStatus",
                0,
                None,
                1,
            )
        },
    },
    Preset {
        id: "r1-set-algo-key",
        label: "Set algo key",
        detail: "system setAlgoKey with a 64-byte key",
        build: || {
            let payload = Some(model::r1_algo_key_payload());
            r1_system(
                "r1-set-algo-key",
                "Set algo key",
                "setAlgoKey",
                2,
                payload,
                1,
            )
        },
    },
    Preset {
        id: "r1-delete-ring-info",
        label: "Delete ring info",
        detail: "system deleteRingInfo",
        build: || {
            r1_system(
                "r1-delete-ring-info",
                "Delete ring info",
                "deleteRingInfo",
                2,
                Some("02".into()),
                1,
            )
        },
    },
];

/// An EvenHub page with one text container, the way an app puts text on the lens.
pub(super) fn evenhub_page(title: &str, body: &str) -> Request {
    let fields = json!({
        "Cmd": 0,
        "MagicRandom": model::fresh_magic(),
        "CreateMessage": {
            "ContainerTotalNum": 1,
            "TextObject": [{
                "ContainerID": 1,
                "ContainerName": "main",
                "IsEventCapture": 1,
                "Content": format!("{title}\n{body}"),
                "XPosition": 12,
                "YPosition": 12,
                "Width": 280,
                "Height": 80
            }],
            "widgetId": 10000
        }
    });
    g2_message(
        "g2-evenhub-page",
        "EvenHub page",
        EVENHUB,
        fields,
        SYNC_BOTH,
    )
}

pub(super) fn brightness(level: u8) -> Request {
    let level = level.clamp(*BRIGHTNESS.start(), *BRIGHTNESS.end());
    let fields = json!({
        "commandId": 1,
        "magicRandom": model::fresh_magic(),
        "deviceReceiveInfoFromApp": {
            "deviceReceiveBrightness": {"autoAdjust": 0, "brightnessLevel": level}
        }
    });
    g2_message(
        "g2-brightness",
        format!("Brightness {level}"),
        SETTING,
        fields,
        SYNC_BOTH,
    )
}

fn devcfg(
    source: &'static str,
    label: &'static str,
    command: u8,
    body_field: &str,
    body: Value,
    flags: u64,
) -> Request {
    let mut fields = json!({"commandId": command, "magicRandom": model::fresh_magic()});
    fields[body_field] = body;
    g2_message(source, label, DEVCFG, fields, flags)
}

fn g2_message(
    source: &'static str,
    label: impl Into<gpui_kit::SharedString>,
    (message, sid): (&str, u8),
    fields: Value,
    flags: u64,
) -> Request {
    Request {
        source,
        label: label.into(),
        method: "g2_message",
        params: json!({
            "message": message,
            "sid": format!("0x{sid:02X}"),
            "fields": fields,
            "flags": flags,
        }),
        replies: ReplyFilter::G2 { sid: Some(sid) },
    }
}

fn r1_system(
    source: &'static str,
    label: &'static str,
    sub: &str,
    status: u8,
    payload: Option<String>,
    serial: u16,
) -> Request {
    let mut params = json!({
        "module": "system",
        "cmd": 0,
        "sub": sub,
        "status": status,
        "serial": serial,
        "variant": "firmware",
    });
    if let Some(payload) = payload {
        params["payload"] = Value::String(payload);
    }
    r1_send(source, label, params)
}

/// An `r1_send` request; replies are the ring's frames for the same command.
pub(super) fn r1_send(
    source: &'static str,
    label: impl Into<gpui_kit::SharedString>,
    params: Value,
) -> Request {
    let route = resolve_args(&params["module"], &params["cmd"], &params["sub"])
        .ok()
        .map(|(module, cmd, sub)| [module, cmd, sub]);
    Request {
        source,
        label: label.into(),
        method: "r1_send",
        params,
        replies: ReplyFilter::R1 { route },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_preset_has_its_own_control_and_a_fresh_magic() {
        let presets = G2_SESSION.iter().chain(R1_COMMANDS.iter());
        let mut ids: Vec<&str> = presets.clone().map(|p| p.id).collect();
        ids.sort_unstable();
        ids.dedup();
        assert_eq!(ids.len(), G2_SESSION.len() + R1_COMMANDS.len());
        for preset in presets {
            let request = (preset.build)();
            assert_eq!(request.source, preset.id);
            if let Some(magic) = request.params.pointer("/fields/magicRandom") {
                let magic = magic.as_i64().unwrap();
                assert!(magic > 0, "{} sends magic {magic}", preset.id);
            }
        }
    }

    #[test]
    fn r1_presets_wait_for_the_frames_of_their_command() {
        let pair = (R1_COMMANDS[0].build)();
        let ReplyFilter::R1 { route: Some(route) } = pair.replies else {
            panic!("pair auth resolves its route: {:?}", pair.replies);
        };
        let command = even_emulator_core::r1::frame::commands()
            .iter()
            .find(|spec| [spec.module_wire, spec.cmd_wire, spec.sub_wire] == route)
            .expect("the route is a ring command on the wire");
        assert_eq!(command.name, "pairAuth");
    }

    #[test]
    fn brightness_stays_in_the_range_the_glasses_accept() {
        let request = brightness(150);
        assert_eq!(
            request.params.pointer(
                "/fields/deviceReceiveInfoFromApp/deviceReceiveBrightness/brightnessLevel"
            ),
            Some(&json!(100))
        );
        assert_eq!(request.replies, ReplyFilter::G2 { sid: Some(0x09) });
    }
}
