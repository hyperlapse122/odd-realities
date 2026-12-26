//! A scenario file parsed into validated values. `Scenario::parse` is the only way in, so a
//! `Scenario` always has steps, unique step ids and at least one check.

use super::command::{Command, Device};
use crate::input::DeviceInput;
use crate::session::SCENARIO_FILES;
use serde::Deserialize;
use serde::de::{DeserializeSeed, Error as _, MapAccess, SeqAccess, Visitor};
use serde_json::value::RawValue;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

const DEFAULT_TIMEOUT: Duration = Duration::from_secs(300);
/// What the attended card shows without pushing its buttons away.
const MAX_ASK_CHARS: usize = 160;

#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum ScenarioError {
    #[error("invalid scenario JSON: {0}")]
    Json(String),
    #[error("scenario has no steps")]
    NoSteps,
    #[error("scenario has no check: add an \"expect\" or \"look\" step")]
    NoCheck,
    #[error("duplicate step id {0:?}")]
    DuplicateId(String),
    #[error("step {step}: {message}")]
    Step { step: String, message: String },
    #[error("{0}")]
    Unreadable(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Scenario {
    pub(crate) name: String,
    pub(crate) description: String,
    pub(crate) timeout: Duration,
    pub(crate) steps: Vec<Step>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Step {
    pub(crate) id: String,
    pub(crate) action: Action,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Action {
    /// A command the harness sends.
    Do(Command),
    /// A physical input. Unattended runs inject it; attended runs wait for the person.
    Operate {
        input: DeviceInput,
        ask: String,
    },
    Expect {
        check: Check,
        within_ms: i64,
    },
    /// The lens against the reference hash of the running G2 firmware version.
    Look {
        ask: String,
        lens: BTreeMap<String, String>,
    },
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Check {
    /// A dot path into the session snapshot.
    State { path: String, equals: Value },
    /// An event logged since the latest command or input that has every field in `fields` and,
    /// with `text`, a string anywhere in it that contains that text. Firmware log lines carry
    /// a time stamp, so they never match as a whole.
    Event {
        fields: Map<String, Value>,
        text: Option<String>,
    },
}

impl Action {
    pub(crate) fn op(&self) -> &'static str {
        match self {
            Action::Do(command) => command.op(),
            Action::Operate { .. } => "operate",
            Action::Expect { .. } => "expect",
            Action::Look { .. } => "look",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawScenario {
    name: String,
    #[serde(default)]
    description: String,
    timeout_s: Option<u64>,
    steps: Vec<Map<String, Value>>,
}

/// The steps the harness adds to the commands.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum RawCheck {
    Operate {
        input: DeviceInput,
        ask: String,
    },
    Expect {
        state: Option<String>,
        // `Some(Value::Null)` when the file says `"equals": null`.
        #[serde(default, deserialize_with = "present")]
        equals: Option<Value>,
        event: Option<Map<String, Value>>,
        contains: Option<String>,
        #[serde(default)]
        within_ms: u32,
    },
    Look {
        ask: String,
        lens: BTreeMap<String, String>,
    },
}

fn present<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(value).map(Some)
}

fn checked_ask(ask: String) -> Result<String, String> {
    if ask.trim().is_empty() {
        return Err("\"ask\" must not be empty".into());
    }
    if ask.chars().count() > MAX_ASK_CHARS {
        return Err(format!("\"ask\" exceeds {MAX_ASK_CHARS} characters"));
    }
    Ok(ask)
}

fn action(step: Map<String, Value>) -> Result<Action, String> {
    let Some(op) = step.get("op").and_then(Value::as_str) else {
        return Err("\"op\" must be a string".into());
    };
    let is_check = matches!(op, "operate" | "expect" | "look");
    let step = Value::Object(step);
    if !is_check {
        let command: Command = serde_json::from_value(step).map_err(|e| e.to_string())?;
        command.validate()?;
        return Ok(Action::Do(command));
    }
    Ok(
        match serde_json::from_value(step).map_err(|e| e.to_string())? {
            RawCheck::Operate { input, ask } => Action::Operate {
                input,
                ask: checked_ask(ask)?,
            },
            RawCheck::Expect {
                state,
                equals,
                event,
                contains,
                within_ms,
            } => Action::Expect {
                check: match (state, equals, event, contains) {
                    (Some(path), Some(equals), None, None) if !path.trim().is_empty() => {
                        Check::State { path, equals }
                    }
                    (None, None, Some(fields), text)
                        if !fields.is_empty() && text.as_deref() != Some("") =>
                    {
                        Check::Event { fields, text }
                    }
                    _ => {
                        return Err("give \"state\" with \"equals\", or a non-empty \"event\" \
                                    and optionally the text it \"contains\""
                            .into());
                    }
                },
                within_ms: i64::from(within_ms),
            },
            RawCheck::Look { ask, lens } => {
                for (version, hash) in &lens {
                    let hex = hash.len() == 64
                        && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
                    if !hex {
                        return Err(format!("lens {version:?} is not a lowercase SHA-256"));
                    }
                }
                Action::Look {
                    ask: checked_ask(ask)?,
                    lens,
                }
            }
        },
    )
}

/// Reads any JSON and fails on an object that names a key twice, which `serde_json` would
/// settle by keeping the last one.
struct UniqueKeys;

impl<'de> DeserializeSeed<'de> for UniqueKeys {
    type Value = ();

    fn deserialize<D: serde::Deserializer<'de>>(self, value: D) -> Result<(), D::Error> {
        value.deserialize_any(self)
    }
}

impl<'de> Visitor<'de> for UniqueKeys {
    type Value = ();

    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str("JSON")
    }

    fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<(), A::Error> {
        let mut keys = BTreeSet::new();
        while let Some(key) = map.next_key::<String>()? {
            if keys.contains(&key) {
                return Err(A::Error::custom(format!("duplicate key {key:?}")));
            }
            map.next_value_seed(UniqueKeys)?;
            keys.insert(key);
        }
        Ok(())
    }

    fn visit_seq<A: SeqAccess<'de>>(self, mut items: A) -> Result<(), A::Error> {
        while items.next_element_seed(UniqueKeys)?.is_some() {}
        Ok(())
    }

    fn visit_unit<E>(self) -> Result<(), E> {
        Ok(())
    }

    fn visit_bool<E>(self, _: bool) -> Result<(), E> {
        Ok(())
    }

    fn visit_i64<E>(self, _: i64) -> Result<(), E> {
        Ok(())
    }

    fn visit_u64<E>(self, _: u64) -> Result<(), E> {
        Ok(())
    }

    fn visit_f64<E>(self, _: f64) -> Result<(), E> {
        Ok(())
    }

    fn visit_str<E>(self, _: &str) -> Result<(), E> {
        Ok(())
    }
}

impl Scenario {
    pub fn parse(json: &str) -> Result<Self, ScenarioError> {
        let invalid = |e: serde_json::Error| ScenarioError::Json(e.to_string());
        UniqueKeys
            .deserialize(&mut serde_json::Deserializer::from_str(json))
            .map_err(invalid)?;
        let raw: RawScenario = serde_json::from_str(json).map_err(invalid)?;
        if raw.steps.is_empty() {
            return Err(ScenarioError::NoSteps);
        }
        let mut ids = BTreeSet::new();
        let mut steps = Vec::with_capacity(raw.steps.len());
        for (index, mut map) in raw.steps.into_iter().enumerate() {
            let at = |step: &str, message: String| ScenarioError::Step {
                step: step.to_string(),
                message,
            };
            let id = match map.remove("id") {
                Some(Value::String(id)) if !id.trim().is_empty() => id,
                _ => {
                    return Err(at(
                        &index.to_string(),
                        "\"id\" must be a non-empty string".into(),
                    ));
                }
            };
            if !ids.insert(id.clone()) {
                return Err(ScenarioError::DuplicateId(id));
            }
            let action = action(map).map_err(|message| at(&id, message))?;
            steps.push(Step { id, action });
        }
        let has_check = steps
            .iter()
            .any(|step| matches!(step.action, Action::Expect { .. } | Action::Look { .. }));
        if !has_check {
            return Err(ScenarioError::NoCheck);
        }
        if raw.timeout_s == Some(0) {
            return Err(ScenarioError::Json("\"timeout_s\" must be positive".into()));
        }
        Ok(Self {
            name: raw.name,
            description: raw.description,
            timeout: raw.timeout_s.map_or(DEFAULT_TIMEOUT, Duration::from_secs),
            steps,
        })
    }

    /// The commands alone, in the form `scenario_run` takes: an input becomes its injection
    /// and checks are left out, since a run that is not a test judges nothing.
    pub fn commands(&self) -> Value {
        let steps: Vec<Value> = self
            .steps
            .iter()
            .filter_map(|step| match &step.action {
                Action::Do(command) => Some(command.to_json()),
                Action::Operate { input, .. } => Some(Command::from(*input).to_json()),
                Action::Expect { .. } | Action::Look { .. } => None,
            })
            .collect();
        json!({"name": self.name, "description": self.description, "steps": steps})
    }

    /// Whether any step drives or reads `device`.
    pub(crate) fn uses(&self, device: Device) -> bool {
        let name = device.name();
        self.steps.iter().any(|step| match &step.action {
            Action::Do(command) => command.device() == Some(device),
            Action::Operate { input, .. } => Command::from(*input).device() == Some(device),
            Action::Expect { check, .. } => match check {
                Check::State { path, .. } => path.split('.').next() == Some(name),
                Check::Event { fields, .. } => fields.get("device") == Some(&json!(name)),
            },
            Action::Look { .. } => device == Device::G2,
        })
    }

    /// The files its screenshot steps save, as the scenario names them.
    pub(crate) fn screenshots(&self) -> impl Iterator<Item = &Path> {
        self.steps.iter().filter_map(|step| match &step.action {
            Action::Do(Command::Screenshot { path, .. }) => Some(Path::new(path)),
            _ => None,
        })
    }
}

/// Where a scenario came from: what to run again, and what `--bless` rewrites.
#[derive(Debug, Clone, PartialEq)]
pub enum Source {
    Bundled(String),
    File(PathBuf),
}

impl Source {
    /// A bundled name such as `g2_evenhub_page`, or a path to a scenario file.
    pub fn resolve(argument: &str) -> Self {
        let stem = argument.strip_suffix(".json").unwrap_or(argument);
        let named = SCENARIO_FILES.iter().any(|(name, _)| *name == stem);
        if named && !Path::new(argument).is_file() {
            Source::Bundled(stem.to_string())
        } else {
            Source::File(std::path::absolute(argument).unwrap_or_else(|_| argument.into()))
        }
    }

    /// Short name for output folders and reports.
    pub fn id(&self) -> String {
        match self {
            Source::Bundled(name) => name.clone(),
            Source::File(path) => path
                .file_stem()
                .map_or_else(|| "scenario".into(), |s| s.to_string_lossy().into_owned()),
        }
    }

    pub fn read(&self) -> Result<String, ScenarioError> {
        match self {
            Source::Bundled(name) => SCENARIO_FILES
                .iter()
                .find(|(bundled, _)| bundled == name)
                .map(|(_, text)| (*text).to_string())
                .ok_or_else(|| ScenarioError::Unreadable(format!("no scenario named {name:?}"))),
            Source::File(path) => {
                let unreadable = |why: String| {
                    ScenarioError::Unreadable(format!(
                        "cannot read scenario {} (not a bundled name either): {why}",
                        path.display()
                    ))
                };
                // Reading a pipe or a terminal would wait before the time limit is watched.
                match std::fs::metadata(path) {
                    Ok(meta) if meta.is_file() => {}
                    Ok(_) => return Err(unreadable("not a regular file".into())),
                    Err(e) => return Err(unreadable(e.to_string())),
                }
                std::fs::read_to_string(path).map_err(|e| unreadable(e.to_string()))
            }
        }
    }

    pub fn load(&self) -> Result<Scenario, ScenarioError> {
        Scenario::parse(&self.read()?)
    }

    /// The file `--bless` rewrites. A bundled scenario's file is in the repository.
    pub fn file(&self) -> PathBuf {
        match self {
            Source::Bundled(name) => crate::config::repo_root()
                .join("apps/emulator/scenarios")
                .join(format!("{name}.json")),
            Source::File(path) => path.clone(),
        }
    }
}

/// `json` with the reference hash of `version` set for each look step in `hashes`, keyed by
/// step id. Everything else in the text stays byte for byte.
pub fn bless(
    json: &str,
    version: &str,
    hashes: &BTreeMap<String, String>,
) -> Result<String, ScenarioError> {
    let parsed = |e: serde_json::Error| ScenarioError::Json(e.to_string());
    let file: BTreeMap<&str, &RawValue> = serde_json::from_str(json).map_err(parsed)?;
    let steps = file.get("steps").ok_or(ScenarioError::NoSteps)?;
    let steps: Vec<&RawValue> = serde_json::from_str(steps.get()).map_err(parsed)?;
    let mut edits = Vec::new();
    for step in steps {
        let step: BTreeMap<&str, &RawValue> = serde_json::from_str(step.get()).map_err(parsed)?;
        let Some(id) = step.get("id") else { continue };
        let id: String = serde_json::from_str(id.get()).map_err(parsed)?;
        let (Some(hash), Some(lens)) = (hashes.get(&id), step.get("lens")) else {
            continue;
        };
        let mut map: BTreeMap<String, String> = serde_json::from_str(lens.get()).map_err(parsed)?;
        map.insert(version.to_string(), hash.clone());
        // `lens.get()` borrows from `json`, so its address gives its place in the text.
        let start = lens.get().as_ptr() as usize - json.as_ptr() as usize;
        let entries: Vec<String> = map
            .iter()
            .map(|(version, hash)| format!("{}: {}", json!(version), json!(hash)))
            .collect();
        edits.push((
            start,
            lens.get().len(),
            format!("{{{}}}", entries.join(", ")),
        ));
    }
    let mut out = json.to_string();
    for (start, len, text) in edits.into_iter().rev() {
        out.replace_range(start..start + len, &text);
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scenario(steps: Value) -> Result<Scenario, ScenarioError> {
        Scenario::parse(&json!({"name": "t", "steps": steps}).to_string())
    }

    fn check() -> Value {
        json!({"id": "check", "op": "expect", "state": "g2.auth", "equals": true})
    }

    fn step_error(step: Value) -> String {
        scenario(json!([step, check()])).unwrap_err().to_string()
    }

    #[test]
    fn rejects_a_scenario_that_could_not_prove_anything() {
        assert_eq!(scenario(json!([])), Err(ScenarioError::NoSteps));
        assert_eq!(
            scenario(json!([{"id": "a", "op": "advance", "ms": 1}])),
            Err(ScenarioError::NoCheck)
        );
        assert_eq!(
            scenario(json!([check(), check()])),
            Err(ScenarioError::DuplicateId("check".into()))
        );
    }

    #[test]
    fn rejects_unknown_fields_at_every_level() {
        let top = json!({"name": "t", "extra": 1, "steps": [check()]});
        let err = Scenario::parse(&top.to_string()).unwrap_err().to_string();
        assert!(err.contains("unknown field `extra`"), "{err}");

        for step in [
            json!({"id": "a", "op": "advance", "ms": 1, "mz": 2}),
            json!({"id": "a", "op": "reset", "devise": "g2"}),
            json!({"id": "a", "op": "inject", "device": "g2", "kind": "gesture", "extra": 1}),
            json!({"id": "a", "op": "expect", "state": "g2.auth", "equal": true}),
            json!({"id": "a", "op": "look", "ask": "?", "lens": {}, "png": "x"}),
            json!({"id": "a", "op": "operate", "input": {"touchpad": "click"}, "ask": "?", "n": 1}),
        ] {
            let err = step_error(step.clone());
            assert!(err.starts_with("step a: "), "{step}: {err}");
            assert!(err.contains("unknown field"), "{step}: {err}");
        }
    }

    #[test]
    fn rejects_values_out_of_range() {
        for step in [
            json!({"id": "a", "op": "advance", "ms": -1}),
            json!({"id": "a", "op": "advance", "ms": crate::session::MAX_ADVANCE_MS + 1}),
            json!({"id": "a", "op": "reset", "device": "phone"}),
            json!({"id": "a", "op": "r1_send", "module": "system", "cmd": 0, "sub": 0, "status": 256}),
            json!({"id": "a", "op": "operate", "input": {"touchpad": "tap"}, "ask": "?"}),
            json!({"id": "a", "op": "expect", "state": "g2.auth"}),
            json!({"id": "a", "op": "expect", "event": {}}),
            json!({"id": "a", "op": "expect", "event": {"device": "g2"}, "contains": ""}),
            json!({"id": "a", "op": "expect", "state": "g2.auth", "equals": 1, "contains": "x"}),
            json!({"id": "a", "op": "operate", "input": {"touchpad": "click"},
                   "ask": "x".repeat(MAX_ASK_CHARS + 1)}),
            json!({"id": "a", "op": "look", "ask": "?", "lens": {"2.5.0.14": "abc"}}),
            json!({"id": "a", "op": "sleep", "ms": 1}),
            json!({"id": "a"}),
        ] {
            assert!(step_error(step.clone()).starts_with("step a: "), "{step}");
        }
        let missing_id = step_error(json!({"op": "advance", "ms": 1}));
        assert!(missing_id.contains("\"id\""), "{missing_id}");
    }

    #[test]
    fn rejects_an_input_the_device_would_ignore_in_part() {
        for (device, kind, payload, names) in [
            (
                "g2",
                "gesture",
                json!({"gestrue": "double_click"}),
                "gestrue",
            ),
            ("r1", "set_hr", json!({"valeu": 78}), "valeu"),
            ("g2", "display_dump", json!({"now": true}), "takes none"),
            ("g2", "gestrue", json!({}), "gestrue"),
        ] {
            let err = step_error(json!({"id": "a", "op": "inject", "device": device,
                                        "kind": kind, "payload": payload}));
            assert!(err.starts_with("step a: ") && err.contains(names), "{err}");
        }
    }

    #[test]
    fn rejects_a_key_given_twice_at_any_depth() {
        for step in [
            r#"{"id": "a", "op": "advance", "ms": 1, "ms": 2}"#,
            r#"{"id": "a", "op": "inject", "device": "r1", "kind": "wear",
                "payload": {"worn": true, "worn": false}}"#,
        ] {
            let text = format!(r#"{{"name": "t", "steps": [{step}, {}]}}"#, check());
            let err = Scenario::parse(&text).unwrap_err().to_string();
            assert!(err.contains("duplicate key"), "{err}");
        }
    }

    #[test]
    fn only_a_regular_file_is_read() {
        let folder = std::env::temp_dir();
        let err = Source::File(folder).load().unwrap_err().to_string();
        assert!(err.contains("not a regular file"), "{err}");
    }

    #[test]
    fn an_expected_null_is_a_value() {
        let parsed = scenario(json!([
            {"id": "a", "op": "expect", "state": "r1.wear", "equals": null}
        ]))
        .unwrap();
        assert_eq!(
            parsed.steps[0].action,
            Action::Expect {
                check: Check::State {
                    path: "r1.wear".into(),
                    equals: Value::Null
                },
                within_ms: 0
            }
        );
    }

    #[test]
    fn commands_inject_inputs_and_leave_checks_out() {
        let parsed = scenario(json!([
            {"id": "a", "op": "reset", "device": "g2"},
            {"id": "b", "op": "operate", "input": {"touchpad": "double"}, "ask": "Double-click."},
            check(),
            {"id": "c", "op": "advance", "ms": 5},
        ]))
        .unwrap();
        assert_eq!(
            parsed.commands()["steps"],
            json!([
                {"op": "reset", "device": "g2"},
                {"op": "inject", "device": "g2", "kind": "gesture",
                 "payload": {"gesture": "double_click"}},
                {"op": "advance", "ms": 5},
            ])
        );
        assert!(parsed.uses(Device::G2));
        assert!(!parsed.uses(Device::R1));
    }

    #[test]
    fn every_bundled_scenario_parses() {
        for (name, text) in SCENARIO_FILES {
            Scenario::parse(text).unwrap_or_else(|e| panic!("{name}: {e}"));
        }
    }

    #[test]
    fn a_bundled_name_is_not_read_as_a_path() {
        assert_eq!(
            Source::resolve("g2_boot_touch.json"),
            Source::Bundled("g2_boot_touch".into())
        );
        assert!(matches!(Source::resolve("./no/such.json"), Source::File(_)));
        assert!(Source::resolve("no_such_scenario").load().is_err());
    }

    #[test]
    fn bless_changes_only_the_lens_hashes() {
        let old = "a".repeat(64);
        let new = "b".repeat(64);
        let text = format!(
            "{{\n  \"name\": \"t\",\n  \"steps\": [\n    {{\"id\": \"one\", \"op\": \"look\", \"ask\": \"?\", \"lens\": {{}}}},\n    {{\"id\": \"two\", \"op\": \"look\", \"ask\": \"?\",   \"lens\": {{\"1.0\": \"{old}\"}}}}\n  ]\n}}\n"
        );
        let hashes = BTreeMap::from([
            ("one".to_string(), new.clone()),
            ("two".into(), new.clone()),
        ]);
        let blessed = bless(&text, "2.0", &hashes).unwrap();
        assert_eq!(
            blessed,
            text.replace("\"lens\": {}", &format!("\"lens\": {{\"2.0\": \"{new}\"}}"))
                .replace(
                    &format!("{{\"1.0\": \"{old}\"}}"),
                    &format!("{{\"1.0\": \"{old}\", \"2.0\": \"{new}\"}}")
                )
        );
        assert!(Scenario::parse(&blessed).is_ok());
    }
}
