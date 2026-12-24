//! The raw-GATT contract the bridge serves, mirrored from `packages/protocol/src/transport`.

use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum PeerId {
    G2R,
    G2L,
    R1,
}

impl PeerId {
    pub const ALL: [PeerId; 3] = [PeerId::G2R, PeerId::G2L, PeerId::R1];

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "g2_r" => Some(Self::G2R),
            "g2_l" => Some(Self::G2L),
            "r1" => Some(Self::R1),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::G2R => "g2_r",
            Self::G2L => "g2_l",
            Self::R1 => "r1",
        }
    }

    pub fn index(self) -> usize {
        self as usize
    }

    pub fn name(self) -> &'static str {
        match self {
            Self::G2R => "Even G2_S21_R_0201",
            Self::G2L => "Even G2_S21_L_0201",
            Self::R1 => "EVEN R1_000101",
        }
    }

    pub fn address(self) -> &'static str {
        match self {
            Self::G2R => "02:45:76:00:02:01",
            Self::G2L => "02:45:76:00:02:02",
            Self::R1 => "02:45:76:00:01:01",
        }
    }
}

pub mod uuid {
    pub const GAP_SERVICE: &str = "00001800-0000-1000-8000-00805f9b34fb";
    pub const DEVICE_NAME: &str = "00002a00-0000-1000-8000-00805f9b34fb";
    pub const G2_CONTROL_SERVICE: &str = "00002760-08c2-11e1-9073-0e8ac72e5450";
    pub const G2_CONTROL_WRITE: &str = "00002760-08c2-11e1-9073-0e8ac72e5401";
    pub const G2_CONTROL_NOTIFY: &str = "00002760-08c2-11e1-9073-0e8ac72e5402";
    pub const G2_RENDER_SERVICE: &str = "00002760-08c2-11e1-9073-0e8ac72e6450";
    pub const G2_RENDER_NOTIFY: &str = "00002760-08c2-11e1-9073-0e8ac72e6402";
    pub const G2_FILE_SERVICE: &str = "00002760-08c2-11e1-9073-0e8ac72e7450";
    pub const G2_FILE_WRITE: &str = "00002760-08c2-11e1-9073-0e8ac72e7401";
    pub const G2_FILE_NOTIFY: &str = "00002760-08c2-11e1-9073-0e8ac72e7402";
    pub const G2_OTA_SERVICE: &str = "00002760-08c2-11e1-9073-0e8ac72e1001";
    pub const G2_OTA_WRITE: &str = "00002760-08c2-11e1-9073-0e8ac72e0001";
    pub const G2_OTA_NOTIFY: &str = "00002760-08c2-11e1-9073-0e8ac72e0002";
    pub const R1_MAIN_SERVICE: &str = "bae80001-4f05-4503-8e65-3af1f7329d1f";
    pub const R1_MAIN_WRITE: &str = "bae80012-4f05-4503-8e65-3af1f7329d1f";
    pub const R1_MAIN_NOTIFY: &str = "bae80013-4f05-4503-8e65-3af1f7329d1f";
    pub const R1_DFU_SERVICE: &str = "0000fe59-0000-1000-8000-00805f9b34fb";
    pub const R1_DFU_CONTROL: &str = "8ec90001-f315-4f60-9fb8-838830daea50";
    pub const R1_DFU_PACKET: &str = "8ec90002-f315-4f60-9fb8-838830daea50";
    pub const R1_DFU_BUTTONLESS: &str = "8ec90003-f315-4f60-9fb8-838830daea50";
}

pub const DEFAULT_MTU: u32 = 23;
pub const MIN_MTU: u32 = 23;
pub const MAX_MTU: u32 = 517;
pub const ATT_HEADER_BYTES: u32 = 3;
pub const MAX_WRITE_BYTES: usize = (MAX_MTU - ATT_HEADER_BYTES) as usize;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Properties {
    pub read: bool,
    pub write: bool,
    pub write_without_response: bool,
    pub notify: bool,
}

impl Properties {
    const WRITE_WITHOUT_RESPONSE: Self = Self {
        read: false,
        write: false,
        write_without_response: true,
        notify: false,
    };
    const NOTIFY: Self = Self {
        read: false,
        write: false,
        write_without_response: false,
        notify: true,
    };
    const WRITE_ANY: Self = Self {
        read: false,
        write: true,
        write_without_response: true,
        notify: false,
    };
    const WRITE_NOTIFY: Self = Self {
        read: false,
        write: true,
        write_without_response: false,
        notify: true,
    };

    pub fn writable(self) -> bool {
        self.write || self.write_without_response
    }

    pub fn supports_write(self, with_response: bool) -> bool {
        if with_response {
            self.write
        } else {
            self.write_without_response
        }
    }

    fn to_json(self) -> Value {
        let mut out = Vec::new();
        if self.read {
            out.push("read");
        }
        if self.write {
            out.push("write");
        }
        if self.write_without_response {
            out.push("writeWithoutResponse");
        }
        if self.notify {
            out.push("notify");
        }
        json!(out)
    }
}

/// Where a write goes on the emulator: `send_wire(device, channel)`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct WriteRoute {
    pub device: &'static str,
    pub channel: &'static str,
}

#[derive(Clone, Copy, Debug)]
pub struct Characteristic {
    pub uuid: &'static str,
    pub properties: Properties,
    pub write_route: Option<WriteRoute>,
    /// Short service/characteristic tags the emulator puts on `wire_out` events.
    pub notify_wire: Option<(&'static str, &'static str)>,
}

#[derive(Clone, Copy, Debug)]
pub struct Service {
    pub uuid: &'static str,
    pub characteristics: &'static [Characteristic],
}

const fn g2_control(channel: &'static str) -> [Characteristic; 2] {
    [
        Characteristic {
            uuid: uuid::G2_CONTROL_WRITE,
            properties: Properties::WRITE_WITHOUT_RESPONSE,
            write_route: Some(WriteRoute {
                device: "g2",
                channel,
            }),
            notify_wire: None,
        },
        Characteristic {
            uuid: uuid::G2_CONTROL_NOTIFY,
            properties: Properties::NOTIFY,
            write_route: None,
            notify_wire: Some(("5450", "5402")),
        },
    ]
}

const fn g2_file(channel: &'static str) -> [Characteristic; 2] {
    [
        Characteristic {
            uuid: uuid::G2_FILE_WRITE,
            properties: Properties::WRITE_WITHOUT_RESPONSE,
            write_route: Some(WriteRoute {
                device: "g2",
                channel,
            }),
            notify_wire: None,
        },
        Characteristic {
            uuid: uuid::G2_FILE_NOTIFY,
            properties: Properties::NOTIFY,
            write_route: None,
            notify_wire: Some(("7450", "7402")),
        },
    ]
}

const fn g2_ota(channel: &'static str) -> [Characteristic; 2] {
    [
        Characteristic {
            uuid: uuid::G2_OTA_WRITE,
            properties: Properties::WRITE_WITHOUT_RESPONSE,
            write_route: Some(WriteRoute {
                device: "g2",
                channel,
            }),
            notify_wire: None,
        },
        Characteristic {
            uuid: uuid::G2_OTA_NOTIFY,
            properties: Properties::NOTIFY,
            write_route: None,
            notify_wire: Some(("1001", "0002")),
        },
    ]
}

const G2R_CONTROL: [Characteristic; 2] = g2_control("g2_r");
const G2L_CONTROL: [Characteristic; 2] = g2_control("g2_l");
const G2R_FILE: [Characteristic; 2] = g2_file("g2_r_file");
const G2L_FILE: [Characteristic; 2] = g2_file("g2_l_file");
const G2R_OTA: [Characteristic; 2] = g2_ota("g2_r_ota");
const G2L_OTA: [Characteristic; 2] = g2_ota("g2_l_ota");
const G2_RENDER: [Characteristic; 1] = [Characteristic {
    uuid: uuid::G2_RENDER_NOTIFY,
    properties: Properties::NOTIFY,
    write_route: None,
    notify_wire: Some(("6450", "6402")),
}];
const R1_MAIN: [Characteristic; 2] = [
    Characteristic {
        uuid: uuid::R1_MAIN_WRITE,
        properties: Properties::WRITE_ANY,
        write_route: Some(WriteRoute {
            device: "r1",
            channel: "r1",
        }),
        notify_wire: None,
    },
    Characteristic {
        uuid: uuid::R1_MAIN_NOTIFY,
        properties: Properties::NOTIFY,
        write_route: None,
        notify_wire: Some(("BAE80001", "BAE80013")),
    },
];
const R1_DFU_CONTROL: Characteristic = Characteristic {
    uuid: uuid::R1_DFU_CONTROL,
    properties: Properties::WRITE_NOTIFY,
    write_route: Some(WriteRoute {
        device: "r1",
        channel: uuid::R1_DFU_CONTROL,
    }),
    notify_wire: Some(("FE59", "8EC90001")),
};
const R1_DFU_PACKET: Characteristic = Characteristic {
    uuid: uuid::R1_DFU_PACKET,
    properties: Properties::WRITE_WITHOUT_RESPONSE,
    write_route: Some(WriteRoute {
        device: "r1",
        channel: uuid::R1_DFU_PACKET,
    }),
    notify_wire: Some(("FE59", "8EC90002")),
};
const R1_DFU_BUTTONLESS: Characteristic = Characteristic {
    uuid: uuid::R1_DFU_BUTTONLESS,
    properties: Properties::WRITE_NOTIFY,
    write_route: Some(WriteRoute {
        device: "r1",
        channel: uuid::R1_DFU_BUTTONLESS,
    }),
    notify_wire: Some(("FE59", "8EC90003")),
};
const R1_DFU_ALL: [Characteristic; 3] = [R1_DFU_CONTROL, R1_DFU_PACKET, R1_DFU_BUTTONLESS];
const R1_DFU_APPLICATION: [Characteristic; 1] = [R1_DFU_BUTTONLESS];
const R1_DFU_BOOTLOADER: [Characteristic; 2] = [R1_DFU_CONTROL, R1_DFU_PACKET];

const fn service(uuid: &'static str, characteristics: &'static [Characteristic]) -> Service {
    Service {
        uuid,
        characteristics,
    }
}

/// Every service a peer can expose in any mode: the wire schema.
const GAP: Service = service(
    uuid::GAP_SERVICE,
    &[Characteristic {
        uuid: uuid::DEVICE_NAME,
        properties: Properties {
            read: true,
            write: false,
            write_without_response: false,
            notify: false,
        },
        write_route: None,
        notify_wire: None,
    }],
);
const G2R_SCHEMA: [Service; 4] = [
    GAP,
    service(uuid::G2_CONTROL_SERVICE, &G2R_CONTROL),
    service(uuid::G2_FILE_SERVICE, &G2R_FILE),
    service(uuid::G2_OTA_SERVICE, &G2R_OTA),
];
const G2L_SCHEMA: [Service; 5] = [
    GAP,
    service(uuid::G2_CONTROL_SERVICE, &G2L_CONTROL),
    service(uuid::G2_RENDER_SERVICE, &G2_RENDER),
    service(uuid::G2_FILE_SERVICE, &G2L_FILE),
    service(uuid::G2_OTA_SERVICE, &G2L_OTA),
];
const R1_SCHEMA: [Service; 3] = [
    GAP,
    service(uuid::R1_MAIN_SERVICE, &R1_MAIN),
    service(uuid::R1_DFU_SERVICE, &R1_DFU_ALL),
];
const R1_APPLICATION: [Service; 3] = [
    GAP,
    service(uuid::R1_MAIN_SERVICE, &R1_MAIN),
    service(uuid::R1_DFU_SERVICE, &R1_DFU_APPLICATION),
];
const R1_BOOTLOADER: [Service; 1] = [service(uuid::R1_DFU_SERVICE, &R1_DFU_BOOTLOADER)];

fn schema(peer: PeerId) -> &'static [Service] {
    match peer {
        PeerId::G2R => &G2R_SCHEMA,
        PeerId::G2L => &G2L_SCHEMA,
        PeerId::R1 => &R1_SCHEMA,
    }
}

/// R1 runs its application or the Nordic Secure DFU bootloader, each with its own service set.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum R1Mode {
    Application,
    Bootloader,
}

/// Firmware-update services the backend can serve; the rest stay hidden like absent hardware.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ServiceSupport {
    pub g2_ota: bool,
    pub r1_dfu: bool,
}

/// What service discovery on a peer returns right now.
pub fn peer_services(peer: PeerId, r1_mode: R1Mode, support: ServiceSupport) -> Vec<Service> {
    let exposed: &'static [Service] = match (peer, r1_mode) {
        (PeerId::R1, R1Mode::Application) => &R1_APPLICATION,
        (PeerId::R1, R1Mode::Bootloader) => &R1_BOOTLOADER,
        (peer, _) => schema(peer),
    };
    exposed
        .iter()
        .copied()
        .filter(|service| match service.uuid {
            uuid::G2_OTA_SERVICE => support.g2_ota,
            uuid::R1_DFU_SERVICE => support.r1_dfu,
            _ => true,
        })
        .collect()
}

pub fn describe_services(services: &[Service]) -> Value {
    Value::Array(
        services
            .iter()
            .map(|service| {
                json!({
                    "uuid": service.uuid,
                    "characteristics": service.characteristics.iter().map(|c| json!({
                        "uuid": c.uuid,
                        "properties": c.properties.to_json(),
                    })).collect::<Vec<_>>(),
                })
            })
            .collect(),
    )
}

pub struct Resolved {
    pub service: &'static str,
    pub characteristic: Characteristic,
}

/// A characteristic in the peer's schema, by UUID in any case.
pub fn resolve_peer_characteristic(peer: PeerId, uuid: &str) -> Option<Resolved> {
    let wanted = uuid.trim().to_ascii_lowercase();
    schema(peer).iter().find_map(|service| {
        service
            .characteristics
            .iter()
            .find(|c| c.uuid == wanted)
            .map(|c| Resolved {
                service: service.uuid,
                characteristic: *c,
            })
    })
}

/// A characteristic anywhere in the contract, by UUID in any case.
pub fn find_characteristic(uuid: &str) -> Option<Characteristic> {
    let wanted = uuid.trim().to_ascii_lowercase();
    PeerId::ALL.iter().find_map(|peer| {
        schema(*peer)
            .iter()
            .flat_map(|service| service.characteristics.iter())
            .find(|c| c.uuid == wanted)
            .copied()
    })
}

/// Full UUIDs for a `wire_out` event's short or full service/characteristic tags.
pub fn resolve_notification(
    peer: PeerId,
    wire_service: &str,
    wire_characteristic: &str,
) -> Option<(&'static str, &'static str)> {
    let service_tag = wire_service.trim().to_ascii_lowercase();
    let characteristic_tag = wire_characteristic.trim().to_ascii_lowercase();
    for service in schema(peer) {
        for characteristic in service.characteristics {
            let Some((wire_s, wire_c)) = characteristic.notify_wire else {
                continue;
            };
            let service_matches =
                service_tag == wire_s.to_ascii_lowercase() || service_tag == service.uuid;
            let characteristic_matches = characteristic_tag == wire_c.to_ascii_lowercase()
                || characteristic_tag == characteristic.uuid;
            if service_matches && characteristic_matches {
                return Some((service.uuid, characteristic.uuid));
            }
        }
    }
    None
}

/// `conn-<peer>-<generation>` with a generation in `1..=999_999_999`.
pub fn connection_id(peer: PeerId, generation: u32) -> String {
    format!("conn-{}-{generation}", peer.as_str())
}

pub const MAX_GENERATION: u32 = 999_999_999;

pub fn parse_connection_id(value: &str) -> Option<(PeerId, u32)> {
    let rest = value.strip_prefix("conn-")?;
    let (peer, generation) = rest.rsplit_once('-')?;
    let peer = PeerId::parse(peer)?;
    let bytes = generation.as_bytes();
    if bytes.is_empty()
        || bytes.len() > 9
        || bytes[0] == b'0'
        || !bytes.iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    Some((peer, generation.parse().ok()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn r1_services_follow_mode_and_support() {
        let all = ServiceSupport {
            g2_ota: true,
            r1_dfu: true,
        };
        let app: Vec<_> = peer_services(PeerId::R1, R1Mode::Application, all)
            .iter()
            .flat_map(|s| s.characteristics.iter().map(|c| c.uuid))
            .collect();
        assert_eq!(
            app,
            [
                uuid::DEVICE_NAME,
                uuid::R1_MAIN_WRITE,
                uuid::R1_MAIN_NOTIFY,
                uuid::R1_DFU_BUTTONLESS
            ]
        );
        let boot: Vec<_> = peer_services(PeerId::R1, R1Mode::Bootloader, all)
            .iter()
            .flat_map(|s| s.characteristics.iter().map(|c| c.uuid))
            .collect();
        assert_eq!(boot, [uuid::R1_DFU_CONTROL, uuid::R1_DFU_PACKET]);
        let none = ServiceSupport {
            g2_ota: false,
            r1_dfu: false,
        };
        let g2r: Vec<_> = peer_services(PeerId::G2R, R1Mode::Application, none)
            .iter()
            .map(|s| s.uuid)
            .collect();
        assert_eq!(
            g2r,
            [
                uuid::GAP_SERVICE,
                uuid::G2_CONTROL_SERVICE,
                uuid::G2_FILE_SERVICE
            ]
        );
    }

    #[test]
    fn notifications_resolve_short_and_full_tags() {
        assert_eq!(
            resolve_notification(PeerId::G2L, "6450", "6402"),
            Some((uuid::G2_RENDER_SERVICE, uuid::G2_RENDER_NOTIFY))
        );
        assert_eq!(
            resolve_notification(PeerId::R1, uuid::R1_MAIN_SERVICE, uuid::R1_MAIN_NOTIFY),
            Some((uuid::R1_MAIN_SERVICE, uuid::R1_MAIN_NOTIFY))
        );
        assert_eq!(resolve_notification(PeerId::G2R, "6450", "6402"), None);
    }

    #[test]
    fn connection_ids_round_trip_and_reject_malformed() {
        assert_eq!(
            parse_connection_id(&connection_id(PeerId::G2L, 12)),
            Some((PeerId::G2L, 12))
        );
        for bad in [
            "conn-g2_r-0",
            "conn-g2_r-01",
            "conn-x-1",
            "conn-r1-1234567890",
            "conn-r1-",
            "conn-r1-1a",
        ] {
            assert_eq!(parse_connection_id(bad), None, "{bad}");
        }
    }
}
