//! The protocol catalog the schema pages browse: G2 protobuf messages, R1 commands, and what the
//! emulator models of each device's hardware.

use gpui_kit::component::{
    ActiveTheme as _, IndexPath, h_flex,
    list::{ListDelegate, ListItem, ListState},
};
use gpui_kit::{
    App, Context, IntoElement, ParentElement as _, SharedString, Styled as _, Task, Window,
};
use serde_json::Value;

/// One entry of a catalog list: a G2 message or an R1 command.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct IndexItem {
    pub name: SharedString,
    /// Trailing detail, such as the service id of a message.
    pub note: SharedString,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Service {
    pub sid: u8,
    pub name: SharedString,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct R1Command {
    pub name: SharedString,
    pub module: i64,
    pub cmd: i64,
    pub sub: i64,
    /// The module, command and subcommand bytes on the wire.
    pub wire: [i64; 3],
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(super) struct Catalog {
    /// Message names, sorted.
    pub messages: Vec<SharedString>,
    /// G2 services by the message they carry.
    pub services: Vec<(SharedString, Service)>,
    pub r1_commands: Vec<R1Command>,
    /// Modelled hardware per device: area and description.
    pub coverage: Vec<(&'static str, Vec<(SharedString, SharedString)>)>,
}

impl Catalog {
    /// Builds the catalog from `schema_messages` and `features()` of the session.
    pub fn parse(messages: &Value, features: &Value) -> Self {
        let messages = messages
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(Value::as_str)
            .map(|name| SharedString::from(name.to_string()))
            .collect();
        let services = features
            .pointer("/g2/sid_map/services")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|service| {
                let sid = u8::try_from(service.get("sid")?.as_u64()?).ok()?;
                let message = service.get("message").and_then(Value::as_str)?;
                let name = service
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or(message);
                Some((
                    SharedString::from(message.to_string()),
                    Service {
                        sid,
                        name: name.to_string().into(),
                    },
                ))
            })
            .collect();
        let r1_commands = features
            .pointer("/r1/command_names")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(|command| {
                let int = |key: &str| command.get(key).and_then(Value::as_i64);
                Some(R1Command {
                    name: command.get("name")?.as_str()?.to_string().into(),
                    module: int("module")?,
                    cmd: int("cmd")?,
                    sub: int("sub")?,
                    wire: [int("module_wire")?, int("cmd_wire")?, int("sub_wire")?],
                })
            })
            .collect();
        let coverage = [("G2", "/g2/hardware"), ("R1", "/r1/hardware")]
            .into_iter()
            .map(|(device, pointer)| {
                let areas = features
                    .pointer(pointer)
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .map(|(area, text)| {
                        let text = text
                            .as_str()
                            .map_or_else(|| text.to_string(), str::to_string);
                        (area.clone().into(), text.into())
                    })
                    .collect();
                (device, areas)
            })
            .collect();
        Self {
            messages,
            services,
            r1_commands,
            coverage,
        }
    }

    pub fn service(&self, message: &str) -> Option<&Service> {
        self.services
            .iter()
            .find(|(name, _)| name.as_ref() == message)
            .map(|(_, service)| service)
    }

    pub fn message_items(&self) -> Vec<IndexItem> {
        self.messages
            .iter()
            .map(|name| IndexItem {
                name: name.clone(),
                note: self
                    .service(name)
                    .map(|service| format!("0x{:02X}", service.sid).into())
                    .unwrap_or_default(),
            })
            .collect()
    }

    pub fn r1_items(&self) -> Vec<IndexItem> {
        self.r1_commands
            .iter()
            .map(|command| IndexItem {
                name: command.name.clone(),
                note: SharedString::default(),
            })
            .collect()
    }
}

/// One field of a message, ready to show.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct FieldRow {
    pub name: SharedString,
    pub tag: u64,
    /// The type, with `repeated` in front when it repeats.
    pub ty: SharedString,
    /// Enum values as `value name`, one per line.
    pub values: SharedString,
}

/// A message's fields from `schema_message`, and the raw answer the template is built from.
#[derive(Clone, Debug)]
pub(super) struct MessageSchema {
    pub name: SharedString,
    pub fields: Vec<FieldRow>,
    pub raw: Value,
}

impl MessageSchema {
    pub fn parse(name: SharedString, raw: Value) -> Self {
        let fields = raw
            .get("fields")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|field| {
                let text = |key: &str| field.get(key).and_then(Value::as_str).unwrap_or("?");
                let repeated = field.get("repeated").and_then(Value::as_bool) == Some(true);
                let ty = if repeated {
                    format!("repeated {}", text("type"))
                } else {
                    text("type").to_string()
                };
                let mut values: Vec<(i64, &str)> = field
                    .get("enum")
                    .and_then(Value::as_object)
                    .into_iter()
                    .flatten()
                    .filter_map(|(value, name)| Some((value.parse().ok()?, name.as_str()?)))
                    .collect();
                values.sort_by_key(|(value, _)| *value);
                let values = values
                    .iter()
                    .map(|(value, name)| format!("{value} {name}"))
                    .collect::<Vec<_>>()
                    .join("\n");
                FieldRow {
                    name: text("name").to_string().into(),
                    tag: field.get("tag").and_then(Value::as_u64).unwrap_or(0),
                    ty: ty.into(),
                    values: values.into(),
                }
            })
            .collect();
        Self { name, fields, raw }
    }
}

/// The searchable list of a catalog's names.
pub(super) struct CatalogIndex {
    id: &'static str,
    items: Vec<IndexItem>,
    /// Indexes into `items` that match the search, in order.
    matches: Vec<usize>,
    /// The selected item, by its index in `items`.
    selected: Option<usize>,
}

impl CatalogIndex {
    pub fn new(id: &'static str) -> Self {
        Self {
            id,
            items: Vec::new(),
            matches: Vec::new(),
            selected: None,
        }
    }

    pub fn set_items(&mut self, items: Vec<IndexItem>) {
        self.matches = (0..items.len()).collect();
        self.items = items;
        self.selected = None;
    }

    /// The item at a list position.
    pub fn item(&self, ix: IndexPath) -> Option<&IndexItem> {
        self.matches.get(ix.row).map(|&item| &self.items[item])
    }
}

impl ListDelegate for CatalogIndex {
    type Item = ListItem;

    fn perform_search(
        &mut self,
        query: &str,
        _: &mut Window,
        cx: &mut Context<ListState<Self>>,
    ) -> Task<()> {
        let query = query.trim().to_lowercase();
        self.matches = (0..self.items.len())
            .filter(|&item| {
                let item = &self.items[item];
                item.name.to_lowercase().contains(&query)
                    || item.note.to_lowercase().contains(&query)
            })
            .collect();
        cx.notify();
        Task::ready(())
    }

    fn items_count(&self, _: usize, _: &App) -> usize {
        self.matches.len()
    }

    fn render_item(
        &mut self,
        ix: IndexPath,
        _: &mut Window,
        cx: &mut Context<ListState<Self>>,
    ) -> Option<ListItem> {
        let item_ix = *self.matches.get(ix.row)?;
        let item = &self.items[item_ix];
        let muted = cx.theme().muted_foreground;
        Some(
            ListItem::new(SharedString::from(format!("{}-{}", self.id, item.name)))
                .selected(self.selected == Some(item_ix))
                .child(
                    h_flex()
                        .w_full()
                        .gap_2()
                        .justify_between()
                        .child(div_truncate(item.name.clone()))
                        .child(
                            gpui_kit::div()
                                .flex_shrink_0()
                                .text_xs()
                                .text_color(muted)
                                .child(item.note.clone()),
                        ),
                ),
        )
    }

    fn item_accessibility_label(&self, ix: IndexPath, _: &App) -> Option<SharedString> {
        self.item(ix).map(|item| item.name.clone())
    }

    fn set_selected_index(
        &mut self,
        ix: Option<IndexPath>,
        _: &mut Window,
        cx: &mut Context<ListState<Self>>,
    ) {
        self.selected = ix.and_then(|ix| self.matches.get(ix.row).copied());
        cx.notify();
    }
}

fn div_truncate(text: SharedString) -> impl IntoElement {
    gpui_kit::div().min_w_0().text_sm().truncate().child(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_catalog_names_services_ring_commands_and_coverage() {
        let features = json!({
            "g2": {
                "hardware": {"power_case": "battery"},
                "sid_map": {"services": [
                    {"sid": 128, "name": "DevCfg", "message": "DevCfgDataPackage", "commands": {"5": "ROLE", "4": "AUTH"}}
                ]}
            },
            "r1": {
                "hardware": {"ble": "GATT"},
                "command_names": [
                    {"name": "pairAuth", "module": 0, "cmd": 0, "sub": 9, "module_wire": 0, "cmd_wire": 0, "sub_wire": 9}
                ]
            }
        });
        let catalog = Catalog::parse(&json!(["AuthMgr", "DevCfgDataPackage"]), &features);
        assert_eq!(
            catalog.message_items(),
            vec![
                IndexItem {
                    name: "AuthMgr".into(),
                    note: "".into()
                },
                IndexItem {
                    name: "DevCfgDataPackage".into(),
                    note: "0x80".into()
                },
            ]
        );
        assert_eq!(
            catalog
                .service("DevCfgDataPackage")
                .map(|service| service.name.as_ref()),
            Some("DevCfg")
        );
        assert_eq!(catalog.r1_items()[0].name.as_ref(), "pairAuth");
        assert_eq!(catalog.r1_commands[0].wire, [0, 0, 9]);
        assert_eq!(
            catalog.coverage[0].1,
            vec![("power_case".into(), "battery".into())]
        );
    }

    #[test]
    fn a_message_schema_lists_types_and_enum_values() {
        let raw = json!({"name": "DevCfgDataPackage", "fields": [
            {"name": "commandId", "tag": 1, "type": "eDevCfgCommandId", "repeated": false, "enum": {"5": "ROLE", "4": "AUTH"}},
            {"name": "list", "tag": 9, "type": "int", "repeated": true, "enum": null}
        ]});
        let schema = MessageSchema::parse("DevCfgDataPackage".into(), raw);
        assert_eq!(schema.fields[0].values.as_ref(), "4 AUTH\n5 ROLE");
        assert_eq!(schema.fields[1].ty.as_ref(), "repeated int");
        assert_eq!(schema.fields[1].tag, 9);
    }
}
