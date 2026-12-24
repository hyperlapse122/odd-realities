//! Reads of the session snapshot: the JSON tree, the facts, and the R1 update progress.

use super::{Device, VALUE_PREVIEW_CHARS};
use crate::model;
use gpui_kit::SharedString;
use gpui_kit::component::tree::TreeItem;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

/// `device`'s part of the snapshot at `path`.
pub(super) fn device_value<'a>(
    snapshot: &'a Value,
    device: Device,
    path: &[&str],
) -> Option<&'a Value> {
    model::get_path(snapshot.get(device.key())?, path)
}

/// The snapshot's top-level fields as tree roots, keyed by JSON pointer.
pub(super) fn tree_items(
    snapshot: &Value,
    expanded: &HashSet<SharedString>,
    previews: &mut HashMap<SharedString, SharedString>,
) -> Vec<TreeItem> {
    match snapshot {
        Value::Object(fields) => fields
            .iter()
            .map(|(key, value)| tree_item(key, String::new(), value, expanded, previews))
            .collect(),
        other => vec![tree_item(
            "snapshot",
            String::new(),
            other,
            expanded,
            previews,
        )],
    }
}

fn tree_item(
    key: &str,
    parent: String,
    value: &Value,
    expanded: &HashSet<SharedString>,
    previews: &mut HashMap<SharedString, SharedString>,
) -> TreeItem {
    // RFC 6901 escaping keeps pointers unique for keys such as file paths.
    let pointer = format!("{parent}/{}", key.replace('~', "~0").replace('/', "~1"));
    let id = SharedString::from(pointer.clone());
    previews.insert(id.clone(), value_preview(value).into());
    let children: Vec<TreeItem> = match value {
        Value::Object(fields) => fields
            .iter()
            .map(|(key, value)| tree_item(key, pointer.clone(), value, expanded, previews))
            .collect(),
        Value::Array(items) => items
            .iter()
            .enumerate()
            .map(|(ix, value)| {
                tree_item(&ix.to_string(), pointer.clone(), value, expanded, previews)
            })
            .collect(),
        _ => Vec::new(),
    };
    let open = !children.is_empty() && expanded.contains(&id);
    TreeItem::new(id, key.to_string())
        .children(children)
        .expanded(open)
}

fn value_preview(value: &Value) -> String {
    match value {
        Value::Object(fields) if fields.is_empty() => "{}".into(),
        Value::Object(fields) => format!("{{{} fields}}", fields.len()),
        Value::Array(items) if items.is_empty() => "[]".into(),
        Value::Array(items) => format!("[{} items]", items.len()),
        Value::String(text) => {
            let line = text.replace('\n', "⏎");
            format!("\"{}\"", model::truncate_text(&line, VALUE_PREVIEW_CHARS))
        }
        other => other.to_string(),
    }
}

/// The few facts that say how a device is doing, in reading order, leaving out the levels its
/// sliders show. A backend that does not report a fact leaves its row out.
pub(super) fn device_facts(snapshot: &Value, device: Device) -> Vec<(&'static str, String)> {
    let Some(state) = snapshot
        .get(device.key())
        .filter(|state| state.as_object().is_some_and(|fields| !fields.is_empty()))
    else {
        return Vec::new();
    };
    let flag = |path: &[&str]| model::get_bool(state, path);
    let number = |path: &[&str]| model::get_f64(state, path);
    let mut facts = Vec::new();

    let mut link = Vec::new();
    match flag(&["connected"]) {
        Some(true) => link.push("Connected".to_string()),
        Some(false) => link.push("Not connected".to_string()),
        None => {}
    }
    match device {
        Device::G2 => {
            if let Some(auth) = flag(&["auth"]) {
                link.push(if auth { "authorized" } else { "not authorized" }.into());
            }
        }
        Device::R1 => {
            if let Some(paired) = flag(&["paired"]).or(flag(&["bonded"])) {
                link.push(if paired { "paired" } else { "not paired" }.into());
            }
        }
    }
    if !link.is_empty() {
        facts.push(("Phone link", link.join(" · ")));
    }

    match device {
        Device::G2 => {
            if let Some(up) = flag(&["imu", "head_up"]) {
                let angle = number(&["imu", "angle"]).unwrap_or(0.);
                facts.push((
                    "Head",
                    format!("{} · {angle:.0}°", if up { "Up" } else { "Down" }),
                ));
            }
            if let Some(stage) = model::get_str(state, &["boot_stage"]) {
                let frame = model::get_u64(state, &["frame_seq"]).unwrap_or(0);
                facts.push((
                    "Firmware",
                    format!("{} · frame {frame}", stage.replace('_', " ")),
                ));
            }
            if let Some(fault) = model::get_path(state, &["fault"]).filter(|fault| !fault.is_null())
            {
                facts.push(("Fault", model::compact_json(fault, 160)));
            }
        }
        Device::R1 => {
            if let Some(worn) = flag(&["wear"]) {
                facts.push(("Worn", if worn { "Yes" } else { "No" }.into()));
            }
            if let Some(sleep) =
                model::get_path(state, &["sleep"]).filter(|sleep| sleep.is_object())
            {
                let asleep = sleep.get("live").is_some_and(|live| !live.is_null());
                let nights = sleep
                    .get("nights")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                let mut text = if asleep { "Asleep" } else { "Awake" }.to_string();
                if nights > 0 {
                    text.push_str(&format!(" · {nights} recorded"));
                }
                facts.push(("Sleep", text));
            }
            if let Some(version) = model::get_str(state, &["firmware", "version"]) {
                facts.push(("Firmware", version.to_string()));
            }
        }
    }
    facts
}

/// The R1's firmware update, when the backend models one: its state and progress in percent.
pub(super) fn dfu_progress(snapshot: &Value) -> Option<(&'static str, f32)> {
    let dfu = model::get_path(snapshot, &["r1", "dfu"])?.as_object()?;
    let active = dfu.get("active").and_then(Value::as_bool).unwrap_or(false);
    let completed = dfu
        .get("completed")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let fraction = dfu.get("progress").and_then(Value::as_f64).unwrap_or(0.);
    let state = if active {
        "Updating"
    } else if completed {
        "Updated"
    } else {
        "Idle"
    };
    Some((state, (fraction * 100.) as f32))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn tree_ids_are_json_pointers_and_keep_expansion() {
        let snapshot = json!({"g2": {"files": {"/ota/a.bin": 1}, "list": [true]}});
        let expanded: HashSet<SharedString> = ["/g2".into(), "/g2/files".into()].into();
        let mut previews = HashMap::new();
        let roots = tree_items(&snapshot, &expanded, &mut previews);
        assert_eq!(roots.len(), 1);
        let g2 = &roots[0];
        assert!(g2.is_expanded());
        let files = &g2.children[0];
        assert_eq!(files.id.as_ref(), "/g2/files");
        assert_eq!(files.children[0].id.as_ref(), "/g2/files/~1ota~1a.bin");
        assert!(!g2.children[1].is_expanded(), "not in the expanded set");
        assert_eq!(
            previews[&SharedString::from("/g2/list")].as_ref(),
            "[1 items]"
        );
    }

    #[test]
    fn facts_leave_out_what_the_backend_does_not_report() {
        let snapshot = json!({
            "r1": {"connected": true, "bonded": false, "battery": 80,
                   "sleep": {"live": {"start": 1}, "nights": [{}, {}]}},
            "g2": {}
        });
        assert_eq!(
            device_facts(&snapshot, Device::R1),
            vec![
                ("Phone link", "Connected · not paired".to_string()),
                ("Sleep", "Asleep · 2 recorded".to_string()),
            ]
        );
        assert!(device_facts(&snapshot, Device::G2).is_empty());
    }
}
