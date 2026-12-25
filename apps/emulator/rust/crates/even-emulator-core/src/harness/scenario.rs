//! A scenario file parsed into validated values. `Scenario::parse` is the only way in, so a
//! `Scenario` always has steps, unique step ids and at least one check.

use crate::input::DeviceInput;
use crate::session::{MAX_ADVANCE_MS, MAX_SCREENSHOT_SCALE, SCENARIO_FILES};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::value::RawValue;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(300);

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
    pub name: String,
    pub description: String,
    pub timeout: Duration,
    pub steps: Vec<Step>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Step {
    pub id: String,
    pub action: Action,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Action {
    /// A command the harness sends, as the `scenario_run` op it is. `clock` holds the device
    /// time of an `advance`, which the runner splits into units.
    Do {
        op: String,
        json: Value,
    },
    Advance {
        ms: i64,
    },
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
pub enum Check {
    /// A dot path into the session snapshot.
    State { path: String, equals: Value },
    /// An event that contains every given field, logged since the latest command or input.
    Event(Map<String, Value>),
}

impl Action {
    pub fn op(&self) -> &str {
        match self {
            Action::Do { op, .. } => op,
            Action::Advance { .. } => "advance",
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

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Target {
    G2,
    R1,
    All,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Device {
    G2,
    R1,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Variant {
    Firmware,
    App,
}

/// A command word or number, as `send` accepts both.
#[derive(Deserialize)]
#[serde(untagged)]
#[expect(dead_code, reason = "only the shape is checked")]
enum Word {
    Number(u16),
    Name(String),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResetFields {
    #[serde(rename = "device")]
    _device: Option<Target>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AdvanceFields {
    ms: u32,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InjectFields {
    #[serde(rename = "device")]
    _device: Device,
    kind: String,
    #[serde(rename = "payload")]
    _payload: Option<Map<String, Value>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct G2SendFields {
    #[serde(rename = "sid")]
    _sid: Word,
    #[serde(rename = "payload")]
    _payload: Option<String>,
    #[serde(rename = "flags")]
    _flags: Option<u8>,
    #[serde(rename = "sync_id")]
    _sync_id: Option<u8>,
    #[serde(rename = "mtu")]
    _mtu: Option<u16>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct G2MessageFields {
    message: String,
    #[serde(rename = "sid")]
    _sid: Option<Word>,
    #[serde(rename = "fields")]
    _fields: Option<Map<String, Value>>,
    #[serde(rename = "flags")]
    _flags: Option<u8>,
    #[serde(rename = "sync_id")]
    _sync_id: Option<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct R1SendFields {
    #[serde(rename = "module")]
    _module: Word,
    #[serde(rename = "cmd")]
    _cmd: Word,
    #[serde(rename = "sub")]
    _sub: Word,
    #[serde(rename = "payload")]
    _payload: Option<String>,
    #[serde(rename = "status")]
    _status: Option<u8>,
    #[serde(rename = "serial")]
    _serial: Option<u16>,
    #[serde(rename = "variant")]
    _variant: Option<Variant>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ScreenshotFields {
    #[serde(rename = "device")]
    _device: Option<Device>,
    path: String,
    scale: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OperateFields {
    input: DeviceInput,
    ask: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ExpectFields {
    state: Option<String>,
    // `Some(Value::Null)` when the file says `"equals": null`.
    #[serde(default, deserialize_with = "present")]
    equals: Option<Value>,
    event: Option<Map<String, Value>>,
    #[serde(default)]
    within_ms: u32,
}

fn present<'de, D: serde::Deserializer<'de>>(value: D) -> Result<Option<Value>, D::Error> {
    Value::deserialize(value).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LookFields {
    ask: String,
    lens: BTreeMap<String, String>,
}

fn fields<T: DeserializeOwned>(map: &Map<String, Value>) -> Result<T, String> {
    serde_json::from_value(Value::Object(map.clone())).map_err(|e| e.to_string())
}

fn action(mut map: Map<String, Value>) -> Result<Action, String> {
    let op = match map.remove("op") {
        Some(Value::String(op)) => op,
        _ => return Err("\"op\" must be a string".into()),
    };
    let checked = |map: &Map<String, Value>| {
        let mut json = map.clone();
        json.insert("op".into(), Value::String(op.clone()));
        Action::Do {
            op: op.clone(),
            json: Value::Object(json),
        }
    };
    let text = |name: &str, value: &str| {
        (!value.trim().is_empty())
            .then_some(())
            .ok_or_else(|| format!("{name:?} must not be empty"))
    };
    Ok(match op.as_str() {
        "reset" => {
            fields::<ResetFields>(&map)?;
            checked(&map)
        }
        "advance" => {
            let advance: AdvanceFields = fields(&map)?;
            let ms = i64::from(advance.ms);
            if ms > MAX_ADVANCE_MS {
                return Err(format!("\"ms\" exceeds {MAX_ADVANCE_MS}"));
            }
            Action::Advance { ms }
        }
        "inject" => {
            let inject: InjectFields = fields(&map)?;
            text("kind", &inject.kind)?;
            checked(&map)
        }
        "g2_send" => {
            fields::<G2SendFields>(&map)?;
            checked(&map)
        }
        "g2_message" => {
            let message: G2MessageFields = fields(&map)?;
            text("message", &message.message)?;
            checked(&map)
        }
        "r1_send" => {
            fields::<R1SendFields>(&map)?;
            checked(&map)
        }
        "screenshot" => {
            let shot: ScreenshotFields = fields(&map)?;
            text("path", &shot.path)?;
            if let Some(scale) = shot.scale
                && !(1..=MAX_SCREENSHOT_SCALE).contains(&scale)
            {
                return Err(format!("\"scale\" must be 1..={MAX_SCREENSHOT_SCALE}"));
            }
            checked(&map)
        }
        "operate" => {
            let operate: OperateFields = fields(&map)?;
            text("ask", &operate.ask)?;
            Action::Operate {
                input: operate.input,
                ask: operate.ask,
            }
        }
        "expect" => {
            let expect: ExpectFields = fields(&map)?;
            let check = match (expect.state, expect.equals, expect.event) {
                (Some(path), Some(equals), None) => {
                    text("state", &path)?;
                    Check::State { path, equals }
                }
                (None, None, Some(event)) if !event.is_empty() => Check::Event(event),
                _ => return Err("give \"state\" with \"equals\", or a non-empty \"event\"".into()),
            };
            Action::Expect {
                check,
                within_ms: i64::from(expect.within_ms),
            }
        }
        "look" => {
            let look: LookFields = fields(&map)?;
            text("ask", &look.ask)?;
            for (version, hash) in &look.lens {
                let hex = hash.len() == 64
                    && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
                if !hex {
                    return Err(format!("lens {version:?} is not a lowercase SHA-256"));
                }
            }
            Action::Look {
                ask: look.ask,
                lens: look.lens,
            }
        }
        other => return Err(format!("unknown op {other:?}")),
    })
}

impl Scenario {
    pub fn parse(json: &str) -> Result<Self, ScenarioError> {
        let raw: RawScenario =
            serde_json::from_str(json).map_err(|e| ScenarioError::Json(e.to_string()))?;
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
                Action::Do { json, .. } => Some(json.clone()),
                Action::Advance { ms } => Some(json!({"op": "advance", "ms": ms})),
                Action::Operate { input, .. } => {
                    let (device, kind, payload) = input.injection();
                    Some(
                        json!({"op": "inject", "device": device, "kind": kind, "payload": payload}),
                    )
                }
                Action::Expect { .. } | Action::Look { .. } => None,
            })
            .collect();
        json!({"name": self.name, "description": self.description, "steps": steps})
    }

    /// Whether any step drives or reads `device` ("g2" or "r1").
    pub fn uses(&self, device: &str) -> bool {
        self.steps.iter().any(|step| match &step.action {
            Action::Do { op, json } => match op.as_str() {
                "g2_send" | "g2_message" => device == "g2",
                "r1_send" => device == "r1",
                _ => json.get("device").and_then(Value::as_str) == Some(device),
            },
            Action::Operate { input, .. } => input.injection().0 == device,
            Action::Expect {
                check: Check::State { path, .. },
                ..
            } => path.split('.').next() == Some(device),
            Action::Expect {
                check: Check::Event(event),
                ..
            } => event.get("device").and_then(Value::as_str) == Some(device),
            Action::Look { .. } => device == "g2",
            Action::Advance { .. } => false,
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
            Source::File(path) => std::fs::read_to_string(path).map_err(|e| {
                ScenarioError::Unreadable(format!(
                    "cannot read scenario {} (not a bundled name either): {e}",
                    path.display()
                ))
            }),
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
            json!({"id": "a", "op": "inject", "device": "g2", "kind": "x", "extra": 1}),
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
            json!({"id": "a", "op": "advance", "ms": MAX_ADVANCE_MS + 1}),
            json!({"id": "a", "op": "reset", "device": "phone"}),
            json!({"id": "a", "op": "r1_send", "module": "system", "cmd": 0, "sub": 0, "status": 256}),
            json!({"id": "a", "op": "operate", "input": {"touchpad": "tap"}, "ask": "?"}),
            json!({"id": "a", "op": "expect", "state": "g2.auth"}),
            json!({"id": "a", "op": "expect", "event": {}}),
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
        assert!(parsed.uses("g2"));
        assert!(!parsed.uses("r1"));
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
