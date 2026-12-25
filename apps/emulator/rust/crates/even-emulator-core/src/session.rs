//! EmulatorSession: one API for CLI, HTTP/UI, stdio agents and Node bindings.

use crate::backend::{Backend, BackendCapabilities, BootProgress, DeviceLogs, create_backend};
use crate::config::EmulatorConfig;
use crate::errors::{EmulatorError, Result};
use crate::harness::{Scenario, command::Command};
use crate::proto::{decode_message, encode_message, schema};
use crate::state::{DeviceEvent, EventLog};
use crate::util::{b64_or_hex, bytes_to_hex, json_bool, json_i64, json_str, json_u64};
use base64::Engine;
use serde_json::{Value, json};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

pub const SCENARIO_FILES: &[(&str, &str)] = &[
    (
        "full_pairing",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../scenarios/full_pairing.json"
        )),
    ),
    (
        "g2_boot_touch",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../scenarios/g2_boot_touch.json"
        )),
    ),
    (
        "g2_case_lifecycle",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../scenarios/g2_case_lifecycle.json"
        )),
    ),
    (
        "g2_case_power",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../scenarios/g2_case_power.json"
        )),
    ),
    (
        "g2_evenhub_page",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../scenarios/g2_evenhub_page.json"
        )),
    ),
    (
        "r1_health_roundtrip",
        include_str!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../../scenarios/r1_health_roundtrip.json"
        )),
    ),
];

pub const MAX_ADVANCE_MS: i64 = 86_400_000;
pub const MAX_SCREENSHOT_SCALE: usize = 16;

pub struct SessionInner {
    pub config: EmulatorConfig,
    pub backend: Box<dyn Backend>,
    pub events: EventLog,
    pub started: bool,
    pub scenario_base: PathBuf,
    /// Resets that succeeded, all devices or one.
    pub resets: u64,
}

/// Result of `EmulatorSession::frame_since`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FrameUpdate {
    pub seq: u64,
    /// 576x288 4bpp (high nibble = left pixel), present when `seq` moved or is 0. At 0 the
    /// pixels are the diagnostic canvas, which changes without moving the counter.
    pub fb4: Option<Vec<u8>>,
}

pub struct EmulatorSession {
    inner: Mutex<SessionInner>,
    boot: Option<BootProgress>,
    /// The event log's newest sequence, readable while a device step holds the lock.
    last_seq: AtomicU64,
}

impl EmulatorSession {
    pub fn new(config: EmulatorConfig) -> Result<Self> {
        let backend = create_backend(&config)?;
        let boot = backend.boot_progress();
        let scenario_base = crate::util::create_private_temp_dir("even-emulator-scenarios")?;
        Ok(Self {
            boot,
            last_seq: AtomicU64::new(0),
            inner: Mutex::new(SessionInner {
                config,
                backend,
                events: EventLog::default(),
                started: false,
                scenario_base,
                resets: 0,
            }),
        })
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, SessionInner> {
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn config(&self) -> EmulatorConfig {
        self.lock_inner().config.clone()
    }

    fn pump_locked(&self, inner: &mut SessionInner) {
        let mut drained = inner.backend.drain_events();
        for ev in drained.drain(..) {
            inner
                .events
                .add(ev.time_ms, &ev.device, &ev.channel, &ev.kind, ev.data);
        }
        self.last_seq
            .store(inner.events.last_seq(), Ordering::Release);
    }

    pub fn start(&self) -> Result<Value> {
        let mut g = self.lock_inner();
        let inner = &mut *g;
        if !inner.started {
            inner.backend.start()?;
            inner.started = true;
            self.pump_locked(inner);
        }
        Ok(Self::status_locked(inner))
    }

    pub fn stop(&self) {
        let mut g = self.lock_inner();
        let inner = &mut *g;
        if inner.started {
            inner.backend.stop();
            inner.started = false;
        }
    }

    pub fn set_scenario_base(&self, path: PathBuf) {
        self.lock_inner().scenario_base = path;
    }

    /// Boot stage of the G2 firmware, readable without the session lock, so a UI thread can
    /// show progress while another thread is inside `start`. `None` without G2 firmware.
    pub fn boot_progress(&self) -> Option<BootProgress> {
        self.boot.clone()
    }

    /// Where the devices keep their logs. Read it before `start`, so a caller can still copy
    /// the logs while another call holds the session.
    pub fn logs(&self) -> DeviceLogs {
        self.lock_inner().backend.logs()
    }

    pub fn is_started(&self) -> bool {
        self.lock_inner().started
    }

    pub fn status(&self) -> Value {
        let mut g = self.lock_inner();
        self.pump_locked(&mut g);
        Self::status_locked(&g)
    }

    fn status_locked(inner: &SessionInner) -> Value {
        let mut st = inner.backend.status();
        if let Some(obj) = st.as_object_mut() {
            obj.insert("started".into(), Value::Bool(inner.started));
            obj.insert(
                "last_event_seq".into(),
                Value::from(inner.events.last_seq()),
            );
            let fw = inner.config.resolve_firmware();
            obj.insert(
                "config".into(),
                json!({
                    "seed": inner.config.seed,
                    "firmware_resolved": {
                        "g2_bundle": fw.g2_bundle.as_ref().map(|p| p.to_string_lossy().to_string()),
                        "g2_boot": fw.g2_boot.as_ref().map(|p| p.to_string_lossy().to_string()),
                        "g2_main": fw.g2_main.as_ref().map(|p| p.to_string_lossy().to_string()),
                        "r1_app": fw.r1_app.as_ref().map(|p| p.to_string_lossy().to_string()),
                    },
                }),
            );
        }
        st
    }

    pub fn snapshot(&self) -> Value {
        let mut g = self.lock_inner();
        self.pump_locked(&mut g);
        Self::snapshot_locked(&g)
    }

    /// The values a workbench polls while the devices run.
    pub fn readings(&self) -> Value {
        let mut g = self.lock_inner();
        self.pump_locked(&mut g);
        g.backend.readings()
    }

    fn snapshot_locked(inner: &SessionInner) -> Value {
        let mut snap = inner.backend.snapshot();
        if let Some(obj) = snap.as_object_mut() {
            obj.insert(
                "last_event_seq".into(),
                Value::from(inner.events.last_seq()),
            );
            obj.insert("backend_info".into(), inner.backend.status());
        }
        snap
    }

    pub fn capabilities(&self) -> Value {
        let g = self.lock_inner();
        g.backend.capabilities().to_json()
    }

    pub fn backend_capabilities(&self) -> BackendCapabilities {
        self.lock_inner().backend.capabilities()
    }

    pub fn features(&self) -> Value {
        let mut g2 = json!({
            "hardware": {
                "display": "576x288 4bpp microLED lens, EvenHub pages/text/list/image/menu, dashboard, settings, EvenAI",
                "input": "touchpad click/double/triple/long-press/scroll, button, IMU head-up/down/wear, ALS",
                "audio": "GX8002 codec UART BUXX boundary, Hey Even keywords hey_even/hi_even, L-lens LC3 mic stream 6450/6402",
                "ble": "GATT 5450 write 5401 notify 5402, L lens 6450/6402, AA framing, DevCfg auth/role/time/heartbeat",
                "storage": "MRAM/update flag, external NOR littlefs /ota /user /log /configure /firmware, FlashDB KV/NV",
                "power_case": "battery/charging PMIC, charging case UART, factory reset/restart",
                "ota_efs": "EVENOTA BLE OTA 4096B blocks, EFS file START/C5/C6/C7, ESDK status",
                "ring": "R1 relay SID 0x91 and DevCfg ring connect/unpair",
            },
        });
        let mut r1 = json!({
            "hardware": {
                "ble": "GATT BAE80001 write BAE80012 notify BAE80013, SMP bonding, v2 frames",
                "system": "device status/info/wear/user/time/touch/pairAuth/advStart/linkToGlasses/algoKey/settings/sn/power/pairDelete/deleteRingInfo/heartbeat",
                "health": "HR/SpO2/HRV/temperature/activity/sleep/vivo/point/all-day/daily/test/forceAwake/reportEnable",
                "sport": "sportState (stock 2.5.0.0005 has only sportState; no run ctrl/data handlers)",
                "sensors": "GH3X2X PPG, BMA456/LIS2DOC/QMA6100 accel, IQS7211E touch, GXT310X temp, ST25DV NFC, PMIC/charger",
                "storage": "internal flash NVMC, FAL 7 partitions (kv/health.db/sleep.db/pKey/reserve/ep/log), FDS 3 pages",
                "dfu": "Nordic Secure DFU (init packet .dat, firmware .bin, FE59/buttonless, CRC/PRN)",
            },
        });
        // Keep json! macro happy for future additions.
        if let Some(obj) = g2.as_object_mut() {
            obj.insert("sid_map".into(), g2_sid_map());
        }
        if let Some(obj) = r1.as_object_mut() {
            obj.insert("command_names".into(), r1_command_names());
        }
        json!({"g2": g2, "r1": r1})
    }

    pub fn advance(&self, ms: i64) -> Result<Value> {
        let ms = ms.max(0);
        let time_ms = self.advance_ms(ms)?;
        Ok(json!({"time_ms": time_ms, "advanced_ms": ms}))
    }

    /// Run virtual time forward by `ms` and return the new virtual time. The host-thread
    /// form of `advance`: no JSON, no snapshot.
    pub fn advance_ms(&self, ms: i64) -> Result<i64> {
        let ms = ms.max(0);
        check_advance_ms(ms)?;
        let mut g = self.lock_inner();
        if !g.started {
            return Err(EmulatorError::backend("session is not started"));
        }
        g.backend.advance(ms)?;
        self.pump_locked(&mut g);
        Ok(g.backend.time_ms())
    }

    /// Virtual time without the device reads that `status` does.
    pub fn time_ms(&self) -> i64 {
        self.lock_inner().backend.time_ms()
    }

    /// Current framebuffer counter for `device`; see `Backend::frame_seq`.
    pub fn frame_seq(&self, device: &str) -> Result<u64> {
        self.lock_inner().backend.frame_seq(device)
    }

    /// An error when a device has died; see `Backend::check_alive`.
    pub fn check_alive(&self) -> Result<()> {
        self.lock_inner().backend.check_alive()
    }

    /// The framebuffer when it changed since the caller's `since` counter, under one lock
    /// so the counter and pixels agree. `fb4` is `None` when nothing changed. Before the
    /// first firmware frame (counter 0) every call returns the current diagnostic canvas.
    pub fn frame_since(&self, device: &str, since: u64) -> Result<FrameUpdate> {
        let g = self.lock_inner();
        let seq = g.backend.frame_seq(device)?;
        let fb4 = if seq == since && seq != 0 {
            None
        } else {
            Some(g.backend.frame_4bpp(device)?)
        };
        Ok(FrameUpdate { seq, fb4 })
    }

    pub fn reset(&self, device: Option<&str>) -> Result<Value> {
        let mut g = self.lock_inner();
        if !g.started {
            return Err(EmulatorError::backend("session is not started"));
        }
        g.backend.reset(device)?;
        g.resets += 1;
        self.pump_locked(&mut g);
        Ok(json!({"reset": device.unwrap_or("all")}))
    }

    /// How many resets have succeeded, so a caller can tell that one happened.
    pub fn reset_count(&self) -> u64 {
        self.lock_inner().resets
    }

    pub fn events_since(&self, since: u64, device: Option<&str>, limit: usize) -> Vec<Value> {
        let mut g = self.lock_inner();
        self.pump_locked(&mut g);
        g.events
            .since(since, device, limit)
            .into_iter()
            .map(|e| e.to_json())
            .collect()
    }

    /// Does not take the session lock, so events a running step has not logged yet are not
    /// counted.
    pub fn last_event_seq(&self) -> u64 {
        self.last_seq.load(Ordering::Acquire)
    }

    /// Writes without waiting for the reply, for a caller that keeps the clock running and
    /// reads `wire_out` events.
    pub fn write_wire(&self, device: &str, channel: &str, data: &[u8]) -> Result<()> {
        let mut g = self.lock_inner();
        g.backend.write_wire(device, channel, data)?;
        self.pump_locked(&mut g);
        Ok(())
    }

    pub fn send_wire(&self, device: &str, channel: &str, data: &[u8]) -> Result<Value> {
        let mut g = self.lock_inner();
        let mut result = g.backend.send_wire(device, channel, data)?;
        self.pump_locked(&mut g);
        if let Some(outgoing) = result.get_mut("outgoing").and_then(|v| v.as_array_mut()) {
            let decoded_list: Vec<Option<Value>> = outgoing
                .iter()
                .map(|item| {
                    let hex = item.get("hex").and_then(|v| v.as_str()).unwrap_or("");
                    let raw = crate::util::hex_to_bytes(hex).ok()?;
                    let ch = item
                        .get("channel")
                        .and_then(|v| v.as_str())
                        .unwrap_or("g2_r");
                    Self::try_decode_outgoing(device, ch, &raw)
                })
                .collect();
            for (item, decoded) in outgoing.iter_mut().zip(decoded_list) {
                if let Some(decoded) = decoded
                    && let Some(obj) = item.as_object_mut()
                {
                    obj.insert("decoded".into(), decoded);
                }
            }
        }
        Ok(result)
    }

    fn try_decode_outgoing(device: &str, channel: &str, raw: &[u8]) -> Option<Value> {
        if (device.starts_with("g2") || channel.starts_with("g2"))
            && let Ok(frames) = crate::g2::frame::parse_frames(raw)
        {
            if frames.is_empty() {
                return None;
            }
            let mut out = Vec::new();
            for fr in frames {
                out.push(frame_to_json(&fr));
            }
            return Some(Value::Array(out));
        }
        if (device.starts_with("r1") || channel.starts_with("r1"))
            && let Ok(decoded) = crate::r1::frame::decode_frame(raw)
            && decoded.as_object().map(|o| !o.is_empty()).unwrap_or(false)
        {
            return Some(decoded);
        }
        None
    }

    pub fn screenshot_png(&self, device: &str, scale: usize) -> Result<Vec<u8>> {
        if !(1..=MAX_SCREENSHOT_SCALE).contains(&scale) {
            return Err(EmulatorError::protocol(format!(
                "screenshot scale {scale} out of range 1..={MAX_SCREENSHOT_SCALE}"
            )));
        }
        let g = self.lock_inner();
        g.backend.frame_png(device, scale)
    }

    pub fn screenshot_4bpp(&self, device: &str) -> Result<Vec<u8>> {
        let g = self.lock_inner();
        g.backend.frame_4bpp(device)
    }

    pub fn inject(&self, device: &str, kind: &str, payload: Value) -> Result<Value> {
        let mut g = self.lock_inner();
        let result = g.backend.inject(device, kind, payload)?;
        self.pump_locked(&mut g);
        Ok(result)
    }

    pub fn g2_send(
        &self,
        sid: &Value,
        payload: Option<&str>,
        flags: u64,
        sync_id: Option<u64>,
        mtu: usize,
        channel: &str,
    ) -> Result<Value> {
        let sid = resolve_g2_sid(sid)?;
        if !(1..=4096).contains(&mtu) {
            return Err(EmulatorError::protocol(format!(
                "G2 mtu {mtu} out of range 1..=4096"
            )));
        }
        let sync = match sync_id {
            Some(v) => u8::try_from(v).map_err(|_| {
                EmulatorError::protocol(format!("G2 sync_id {v} out of range 0..=255"))
            })?,
            None => 0,
        };
        let payload_bytes = b64_or_hex(payload)?;
        let frames = crate::g2::frame::encode_frame(
            &payload_bytes,
            sid,
            (flags & 0xff) as u8,
            mtu,
            sync,
            1,
            2,
        );
        let mut outgoing = Vec::new();
        for raw in &frames {
            let res = self.send_wire("g2", channel, raw)?;
            if let Some(out) = res.get("outgoing").and_then(|v| v.as_array()) {
                outgoing.extend(out.iter().cloned());
            }
        }
        Ok(json!({
            "device": "g2",
            "sid": sid,
            "payload_hex": bytes_to_hex(&payload_bytes),
            "frames_sent": frames.iter().map(|f| bytes_to_hex(f)).collect::<Vec<_>>(),
            "outgoing": outgoing,
        }))
    }

    #[allow(clippy::too_many_arguments)]
    pub fn g2_message(
        &self,
        message: &str,
        fields: &Value,
        sid: Option<&Value>,
        flags: u64,
        sync_id: Option<u64>,
        mtu: usize,
        channel: &str,
    ) -> Result<Value> {
        let payload = encode_message(fields, Some(message), schema())?;
        let sid_value = match sid {
            Some(Value::String(text)) if text.trim().is_empty() => {
                resolve_sid_for_message(message)?
            }
            Some(s) => s.clone(),
            None => resolve_sid_for_message(message)?,
        };
        let payload_hex = bytes_to_hex(&payload);
        self.g2_send(&sid_value, Some(&payload_hex), flags, sync_id, mtu, channel)
    }

    pub fn g2_service(
        &self,
        sid: &Value,
        fields: &Value,
        flags: u64,
        sync_id: Option<u64>,
        mtu: usize,
        channel: &str,
    ) -> Result<Value> {
        let sid_u8 = resolve_g2_sid(sid)?;
        let message = crate::g2::services::message_for_sid(sid_u8).ok_or_else(|| {
            EmulatorError::protocol(format!(
                "no schema message mapping for G2 SID 0x{sid_u8:02x}"
            ))
        })?;
        self.g2_message(&message, fields, Some(sid), flags, sync_id, mtu, channel)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn r1_send(
        &self,
        module: &Value,
        cmd: &Value,
        sub: &Value,
        payload: Option<&str>,
        status: u8,
        serial: u16,
        variant: &str,
        channel: &str,
    ) -> Result<Value> {
        let payload_bytes = b64_or_hex(payload)?;
        let (mw, cw, sw) = crate::r1::frame::resolve_args(module, cmd, sub)?;
        let raw = crate::r1::frame::encode_v2(mw, cw, sw, &payload_bytes, serial, status, variant)?;
        let mut res = self.send_wire("r1", channel, &raw)?;
        if let Some(obj) = res.as_object_mut() {
            obj.insert("module".into(), module.clone());
            obj.insert("cmd".into(), cmd.clone());
            obj.insert("sub".into(), sub.clone());
            obj.insert(
                "payload_hex".into(),
                Value::String(bytes_to_hex(&payload_bytes)),
            );
        }
        Ok(res)
    }

    pub fn scenario_run(&self, scenario: &Value) -> Result<Value> {
        self.run_scenario_to_end(ScenarioRun::from_request(scenario)?)
    }

    pub fn run_scenario_file(&self, filename: &str) -> Result<Value> {
        self.run_scenario_to_end(ScenarioRun::from_file(filename)?)
    }

    fn run_scenario_to_end(&self, mut run: ScenarioRun) -> Result<Value> {
        loop {
            if let Some(result) = self.scenario_step(&mut run, MAX_ADVANCE_MS)? {
                return Ok(result);
            }
        }
    }

    /// Runs the next unit of `run`: one step, or at most `max_advance_ms` of an `advance` step,
    /// so a caller can serve other work between units. Returns the run's result once its last
    /// step has run, and an error when a step fails, which ends the run.
    pub fn scenario_step(
        &self,
        run: &mut ScenarioRun,
        max_advance_ms: i64,
    ) -> Result<Option<Value>> {
        if let Some(step) = run.steps.get(run.next).cloned() {
            let idx = run.next;
            let op = step.get("op").and_then(|v| v.as_str()).unwrap_or("");
            let result = if op == "advance" {
                let ms = advance_step_ms(&step);
                check_advance_ms(ms)?;
                let left = *run.advance_left.get_or_insert(ms);
                let chunk = left.min(max_advance_ms.max(1));
                let time_ms = self.advance_ms(chunk)?;
                if left > chunk {
                    run.advance_left = Some(left - chunk);
                    return Ok(None);
                }
                run.advance_left = None;
                json!({"time_ms": time_ms, "advanced_ms": ms})
            } else {
                self.scenario_op(idx, op, &step)?
            };
            run.results
                .push(json!({"index": idx, "op": op, "result": result}));
            run.next += 1;
        }
        if run.next < run.steps.len() {
            return Ok(None);
        }
        Ok(Some(json!({
            "name": run.name,
            "steps": std::mem::take(&mut run.results),
            "snapshot": self.snapshot(),
            "events": self.events_since(0, None, 2000),
        })))
    }

    /// Runs one command other than `Advance`, for the test harness.
    pub(crate) fn scenario_command(&self, command: &Command) -> Result<()> {
        self.scenario_op(0, command.op(), &command.to_json())
            .map(drop)
    }

    /// One scenario step other than `advance`.
    fn scenario_op(&self, idx: usize, op: &str, step: &Value) -> Result<Value> {
        Ok(match op {
            "inject" => self.inject(
                step.get("device").and_then(|v| v.as_str()).unwrap_or("g2"),
                step.get("kind").and_then(|v| v.as_str()).unwrap_or(""),
                step.get("payload").cloned().unwrap_or_else(|| json!({})),
            )?,
            "g2_send" => self.g2_send(
                step.get("sid").unwrap_or(&Value::Null),
                step.get("payload").and_then(|v| v.as_str()),
                json_u64(step.get("flags").unwrap_or(&Value::from(0))).unwrap_or(0),
                step.get("sync_id").and_then(json_u64),
                step.get("mtu").and_then(json_u64).unwrap_or(247) as usize,
                "g2_r",
            )?,
            "g2_message" => self.g2_message(
                step.get("message").and_then(|v| v.as_str()).unwrap_or(""),
                step.get("fields").unwrap_or(&json!({})),
                step.get("sid"),
                json_u64(step.get("flags").unwrap_or(&Value::from(0))).unwrap_or(0),
                step.get("sync_id").and_then(json_u64),
                247,
                "g2_r",
            )?,
            "r1_send" => {
                let status_u = step.get("status").and_then(json_u64).unwrap_or(0);
                let serial_u = step.get("serial").and_then(json_u64).unwrap_or(1);
                let status = u8::try_from(status_u).map_err(|_| {
                    EmulatorError::protocol(format!(
                        "scenario r1 status {status_u} out of range 0..=255"
                    ))
                })?;
                let serial = u16::try_from(serial_u).map_err(|_| {
                    EmulatorError::protocol(format!(
                        "scenario r1 serial {serial_u} out of range 0..=65535"
                    ))
                })?;
                self.r1_send(
                    step.get("module").unwrap_or(&Value::Null),
                    step.get("cmd").unwrap_or(&Value::from(0)),
                    step.get("sub").unwrap_or(&Value::from(0)),
                    step.get("payload").and_then(|v| v.as_str()),
                    status,
                    serial,
                    step.get("variant")
                        .and_then(|v| v.as_str())
                        .unwrap_or("firmware"),
                    "r1",
                )?
            }
            "reset" => self.reset(step.get("device").and_then(|v| v.as_str()))?,
            "assert_time" => {
                let snap = self.snapshot();
                let time_ms = snap.get("time_ms").and_then(Value::as_i64).unwrap_or(0);
                if let Some(min) = step.get("min_ms").and_then(Value::as_i64)
                    && time_ms < min
                {
                    return Err(EmulatorError::other(format!(
                        "scenario step {idx}: time {time_ms} < {min}"
                    )));
                }
                json!({"time_ms": time_ms, "expected_min": step.get("min_ms").cloned().unwrap_or(Value::Null)})
            }
            "screenshot" => {
                let rel = step
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| EmulatorError::protocol("screenshot step missing path"))?;
                let saved = self.scenario_screenshot_path(rel)?;
                if let Some(parent) = saved.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                let png = self.screenshot_png(
                    step.get("device").and_then(|v| v.as_str()).unwrap_or("g2"),
                    step.get("scale").and_then(json_u64).unwrap_or(1) as usize,
                )?;
                std::fs::write(&saved, &png)?;
                json!({"saved": saved.to_string_lossy(), "bytes": png.len()})
            }
            "sleep" => {
                json!({"skipped_host_sleep_ms": step.get("ms").and_then(json_u64).unwrap_or(0)})
            }
            other => {
                return Err(EmulatorError::protocol(format!(
                    "unknown scenario op {other:?} at step {idx}"
                )));
            }
        })
    }

    fn scenario_screenshot_path(&self, raw_path: &str) -> Result<PathBuf> {
        let base = self.lock_inner().scenario_base.clone();
        std::fs::create_dir_all(&base)?;
        let base = base.canonicalize()?;
        let raw = Path::new(raw_path);
        let mut cleaned = PathBuf::new();
        for comp in raw.components() {
            match comp {
                Component::ParentDir => {
                    return Err(EmulatorError::protocol(format!(
                        "scenario screenshot path escapes output directory: {raw_path:?}"
                    )));
                }
                Component::CurDir => {}
                Component::RootDir | Component::Prefix(_) => cleaned.push(comp.as_os_str()),
                Component::Normal(part) => cleaned.push(part),
            }
        }
        let candidate = if raw.is_absolute() {
            cleaned
        } else {
            base.join(cleaned)
        };
        let resolved = if candidate.exists() {
            candidate.canonicalize()?
        } else if let Some(parent) = candidate.parent() {
            std::fs::create_dir_all(parent)?;
            parent
                .canonicalize()?
                .join(candidate.file_name().unwrap_or_default())
        } else {
            candidate
        };
        if !resolved.starts_with(&base) {
            return Err(EmulatorError::protocol(format!(
                "scenario screenshot path escapes output directory: {raw_path:?}"
            )));
        }
        Ok(resolved)
    }

    pub fn command(&self, method: &str, params: &Value) -> Result<Value> {
        let params = if params.is_null() {
            json!({})
        } else {
            params.clone()
        };
        match method {
            "status" => Ok(self.status()),
            "snapshot" => Ok(self.snapshot()),
            "capabilities" => Ok(self.capabilities()),
            "features" => Ok(self.features()),
            "advance" => self.advance(params.get("ms").and_then(Value::as_i64).unwrap_or(0)),
            "reset" => self.reset(params.get("device").and_then(Value::as_str)),
            "events" => {
                let events = self.events_since(
                    params.get("since").and_then(json_u64).unwrap_or(0),
                    params.get("device").and_then(Value::as_str),
                    params.get("limit").and_then(json_u64).unwrap_or(500) as usize,
                );
                Ok(Value::Array(events))
            }
            "inject" => {
                let kind = params
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| EmulatorError::protocol("inject requires kind"))?;
                self.inject(
                    params
                        .get("device")
                        .and_then(|v| v.as_str())
                        .unwrap_or("g2"),
                    kind,
                    params.get("payload").cloned().unwrap_or_else(|| json!({})),
                )
            }
            "send_wire" => {
                let device = params
                    .get("device")
                    .and_then(|v| v.as_str())
                    .unwrap_or("g2");
                let channel = params
                    .get("channel")
                    .and_then(|v| v.as_str())
                    .unwrap_or("g2_r");
                let data = b64_or_hex(params.get("data").and_then(|v| v.as_str()))?;
                self.send_wire(device, channel, &data)
            }
            "g2_send" => {
                let sid = params
                    .get("sid")
                    .ok_or_else(|| EmulatorError::protocol("g2_send requires sid"))?;
                self.g2_send(
                    sid,
                    params.get("payload").and_then(|v| v.as_str()),
                    params.get("flags").and_then(json_u64).unwrap_or(0),
                    params.get("sync_id").and_then(json_u64),
                    params.get("mtu").and_then(json_u64).unwrap_or(247) as usize,
                    params
                        .get("channel")
                        .and_then(|v| v.as_str())
                        .unwrap_or("g2_r"),
                )
            }
            "g2_message" => {
                let message = params
                    .get("message")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| EmulatorError::protocol("g2_message requires message"))?;
                self.g2_message(
                    message,
                    params.get("fields").unwrap_or(&json!({})),
                    params.get("sid"),
                    params.get("flags").and_then(json_u64).unwrap_or(0),
                    params.get("sync_id").and_then(json_u64),
                    params.get("mtu").and_then(json_u64).unwrap_or(247) as usize,
                    params
                        .get("channel")
                        .and_then(|v| v.as_str())
                        .unwrap_or("g2_r"),
                )
            }
            "g2_service" => self.g2_service(
                params.get("sid").unwrap_or(&Value::Null),
                params.get("fields").unwrap_or(&json!({})),
                params.get("flags").and_then(json_u64).unwrap_or(0),
                params.get("sync_id").and_then(json_u64),
                params.get("mtu").and_then(json_u64).unwrap_or(247) as usize,
                params
                    .get("channel")
                    .and_then(|v| v.as_str())
                    .unwrap_or("g2_r"),
            ),
            "r1_send" => {
                let status_u = params.get("status").and_then(json_u64).unwrap_or(0);
                let serial_u = params.get("serial").and_then(json_u64).unwrap_or(1);
                let status = u8::try_from(status_u).map_err(|_| {
                    EmulatorError::protocol(format!("r1 status {status_u} out of range 0..=255"))
                })?;
                let serial = u16::try_from(serial_u).map_err(|_| {
                    EmulatorError::protocol(format!("r1 serial {serial_u} out of range 0..=65535"))
                })?;
                self.r1_send(
                    params.get("module").unwrap_or(&Value::Null),
                    params.get("cmd").unwrap_or(&Value::from(0)),
                    params.get("sub").unwrap_or(&Value::from(0)),
                    params.get("payload").and_then(|v| v.as_str()),
                    status,
                    serial,
                    params
                        .get("variant")
                        .and_then(|v| v.as_str())
                        .unwrap_or("firmware"),
                    params
                        .get("channel")
                        .and_then(|v| v.as_str())
                        .unwrap_or("r1"),
                )
            }
            "scenario_run" => {
                let scenario = params.get("scenario").unwrap_or(&params);
                self.scenario_run(scenario)
            }
            "scenarios" => Ok(json!({"scenarios": scenario_catalog()})),
            "schema_messages" => {
                let mut names: Vec<String> = schema().messages.keys().cloned().collect();
                names.sort();
                Ok(Value::Array(names.into_iter().map(Value::String).collect()))
            }
            "schema_message" => {
                let name = params
                    .get("message")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| EmulatorError::protocol("schema_message requires message"))?;
                let Some(m) = schema().message(name) else {
                    return Err(EmulatorError::protocol(format!("unknown message {name}")));
                };
                let fields: Vec<Value> = m
                    .fields
                    .iter()
                    .map(|f| {
                        let enum_values = schema().enums.get(&f.r#type).map(|values| {
                            let mut pairs: Vec<(i64, String)> =
                                values.iter().map(|(k, v)| (*k, v.clone())).collect();
                            pairs.sort_by_key(|(k, _)| *k);
                            let mut obj = serde_json::Map::new();
                            for (k, v) in pairs {
                                obj.insert(k.to_string(), Value::String(v));
                            }
                            Value::Object(obj)
                        });
                        json!({
                            "name": f.name,
                            "tag": f.tag,
                            "type": f.r#type,
                            "repeated": f.repeated,
                            "enum": enum_values,
                        })
                    })
                    .collect();
                Ok(json!({"name": name, "fields": fields}))
            }
            "files" => Ok(json!({"files": self.list_files()})),
            "file_put" => {
                let path = params
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| EmulatorError::protocol("file_put requires path"))?;
                let data = if let Some(hex) = params.get("hex").and_then(|v| v.as_str()) {
                    crate::util::hex_to_bytes(hex)?
                } else if let Some(b64) = params.get("base64").and_then(|v| v.as_str()) {
                    base64::engine::general_purpose::STANDARD
                        .decode(b64)
                        .map_err(|e| {
                            EmulatorError::protocol(format!("invalid base64 payload: {e}"))
                        })?
                } else {
                    b64_or_hex(params.get("data").and_then(|v| v.as_str()))?
                };
                let mut g = self.lock_inner();
                g.backend.put_file(path, &data)?;
                Ok(json!({"path": path, "length": data.len()}))
            }
            "file_delete" => {
                let path = params
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| EmulatorError::protocol("file_delete requires path"))?;
                let mut g = self.lock_inner();
                g.backend.delete_file(path)?;
                Ok(json!({"path": path, "deleted": true}))
            }
            "frame" => {
                let device = params
                    .get("device")
                    .and_then(|v| v.as_str())
                    .unwrap_or("g2");
                let since = params.get("since").and_then(json_u64).unwrap_or(0);
                let update = self.frame_since(device, since)?;
                Ok(json!({
                    "device": device,
                    "frame_seq": update.seq,
                    "changed": update.fb4.is_some(),
                    "bpp_hex": update.fb4.as_deref().map(bytes_to_hex),
                    "width": crate::render::LENS_W,
                    "height": crate::render::LENS_H,
                }))
            }
            "frame_canvas" => {
                let device = params
                    .get("device")
                    .and_then(|v| v.as_str())
                    .unwrap_or("g2");
                let png = self.screenshot_png(device, 1)?;
                let bpp = self.screenshot_4bpp(device)?;
                Ok(
                    json!({"device": device, "png_png": png.len(), "png_hex": bytes_to_hex(&png), "bpp_hex": bytes_to_hex(&bpp), "width": 576, "height": 288}),
                )
            }

            "file_get" => {
                let path = params
                    .get("path")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| EmulatorError::protocol("file_get requires path"))?;
                let g = self.lock_inner();
                match g.backend.get_file(path) {
                    Some(data) => Ok(
                        json!({"path": path, "hex": bytes_to_hex(&data), "base64": base64::engine::general_purpose::STANDARD.encode(&data), "length": data.len()}),
                    ),
                    None => Err(EmulatorError::protocol(format!("file not found: {path}"))),
                }
            }
            "backend_call" => {
                // Reserved for executor-specific diagnostic hooks.
                Err(EmulatorError::protocol("unknown method backend_call"))
            }
            other => Err(EmulatorError::protocol(format!("unknown method {other:?}"))),
        }
    }

    pub fn list_files(&self) -> Vec<String> {
        let g = self.lock_inner();
        g.backend.list_files()
    }

    pub fn get_file(&self, path: &str) -> Option<Vec<u8>> {
        let g = self.lock_inner();
        g.backend.get_file(path)
    }

    pub fn put_file(&self, path: &str, data: &[u8]) -> Result<()> {
        let mut g = self.lock_inner();
        g.backend.put_file(path, data)
    }

    pub fn delete_file(&self, path: &str) -> Result<()> {
        let mut g = self.lock_inner();
        g.backend.delete_file(path)
    }

    pub fn decode_message(&self, message: Option<&str>, data: &[u8]) -> Result<Value> {
        decode_message(data, message, schema(), true)
    }

    pub fn encode_message(&self, message: Option<&str>, fields: &Value) -> Result<Vec<u8>> {
        encode_message(fields, message, schema())
    }
}

pub fn doctor_report(config: &EmulatorConfig) -> Value {
    let fw = config.resolve_firmware();
    let renode = config.find_renode();
    let schema_ok = std::panic::catch_unwind(|| schema().messages.len()).is_ok();
    let msgs = if schema_ok {
        schema().messages.len()
    } else {
        0
    };
    let rust_version = std::process::Command::new("rustc")
        .arg("--version")
        .output()
        .ok()
        .and_then(|out| String::from_utf8(out.stdout).ok())
        .map(|s| s.trim().to_string());
    json!({
        "version": env!("CARGO_PKG_VERSION"),
        "rust": rust_version,
        "renode": renode.as_ref().map(|p| p.to_string_lossy().to_string()),
        "renode_available": renode.is_some(),
        "firmware": {
            "cache": config.firmware_cache.as_ref().map(|p| p.to_string_lossy().to_string()),
            "g2_bundle": fw.g2_bundle.as_ref().map(|p| p.to_string_lossy().to_string()),
            "g2_boot": fw.g2_boot.as_ref().map(|p| p.to_string_lossy().to_string()),
            "g2_main": fw.g2_main.as_ref().map(|p| p.to_string_lossy().to_string()),
            "g2_available": fw.has_g2(),
            "r1_app": fw.r1_app.as_ref().map(|p| p.to_string_lossy().to_string()),
            "r1_dat": fw.r1_dat.as_ref().map(|p| p.to_string_lossy().to_string()),
            "r1_available": fw.has_r1(),
        },
        "schema": {"ok": schema_ok, "messages": msgs, "error": if schema_ok { Value::Null } else { Value::String("schema load failed".into()) }},
        "scenarios": scenario_catalog(),
        "web_ui": crate::config::repo_root().join("apps/emulator/web/index.html").to_string_lossy(),
    })
}

fn frame_to_json(fr: &crate::g2::frame::Frame) -> Value {
    json!({
        "magic": fr.magic,
        "dest": fr.dest,
        "src": fr.src,
        "sync_id": fr.sync_id,
        "packet_len": fr.packet_len,
        "total": fr.total,
        "serial": fr.serial,
        "sid": fr.sid,
        "flags": fr.flags,
        "notify": fr.notify,
        "result_code": fr.result_code,
        "sync_both": fr.sync_both,
        "version": fr.version,
        "payload": crate::util::bytes_to_hex(&fr.payload),
        "crc": fr.crc,
    })
}

fn resolve_g2_sid(sid: &Value) -> Result<u8> {
    match sid {
        Value::Number(n) => n
            .as_u64()
            .and_then(|v| u8::try_from(v).ok())
            .ok_or_else(|| {
                EmulatorError::protocol(format!("G2 service id {n} out of range 0..=255"))
            }),
        Value::String(text) => {
            let t = text.trim();
            if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
                let v = u64::from_str_radix(hex, 16)
                    .map_err(|_| EmulatorError::protocol(format!("unknown G2 service id {sid}")))?;
                return u8::try_from(v).map_err(|_| {
                    EmulatorError::protocol(format!("G2 service id {sid} out of range 0..=255"))
                });
            }
            if t.chars().all(|c| c.is_ascii_digit()) && !t.is_empty() {
                let v = t.parse::<u64>().map_err(|_| {
                    EmulatorError::protocol(format!("G2 service id {sid} out of range 0..=255"))
                })?;
                return u8::try_from(v).map_err(|_| {
                    EmulatorError::protocol(format!("G2 service id {sid} out of range 0..=255"))
                });
            }
            let key: String = t
                .to_ascii_lowercase()
                .chars()
                .filter(|c| *c != '_' && *c != '-')
                .collect();
            if let Some(v) = crate::g2::services::sid_by_name(&key) {
                return Ok(v);
            }
            if let Some(v) = crate::g2::services::sid_for_message(&key) {
                return Ok(v);
            }
            Err(EmulatorError::protocol(format!(
                "unknown G2 service id {sid}"
            )))
        }
        _ => Err(EmulatorError::protocol(format!(
            "unknown G2 service id {sid}"
        ))),
    }
}

fn resolve_sid_for_message(message: &str) -> Result<Value> {
    if let Some(sid) = crate::g2::services::sid_for_message(message) {
        return Ok(Value::from(sid));
    }
    Err(EmulatorError::protocol(format!(
        "no G2 service registered for message {message:?}"
    )))
}

fn check_advance_ms(ms: i64) -> Result<()> {
    if ms > MAX_ADVANCE_MS {
        return Err(EmulatorError::protocol(format!(
            "advance ms {ms} exceeds maximum {MAX_ADVANCE_MS}"
        )));
    }
    Ok(())
}

/// A scenario in progress. `EmulatorSession::scenario_step` runs it a unit at a time.
#[derive(Debug)]
pub struct ScenarioRun {
    name: String,
    steps: Vec<Value>,
    next: usize,
    /// Device time the current `advance` step still has to run.
    advance_left: Option<i64>,
    results: Vec<Value>,
}

impl ScenarioRun {
    pub fn new(scenario: &Value) -> Self {
        Self {
            name: scenario
                .get("name")
                .and_then(|v| v.as_str())
                .unwrap_or("scenario")
                .to_string(),
            steps: scenario
                .get("steps")
                .and_then(|v| v.as_array())
                .cloned()
                .unwrap_or_default(),
            next: 0,
            advance_left: None,
            results: Vec::new(),
        }
    }

    /// Device time `EmulatorSession::scenario_step` runs next with this `max_advance_ms`, or
    /// `None` when the next step is not an `advance`.
    pub fn next_advance_ms(&self, max_advance_ms: i64) -> Option<i64> {
        let step = self.steps.get(self.next)?;
        (step.get("op").and_then(Value::as_str) == Some("advance")).then(|| {
            let left = self.advance_left.unwrap_or_else(|| advance_step_ms(step));
            left.min(max_advance_ms.max(1))
        })
    }

    /// A bundled scenario by file name (`full_pairing.json`) or stem (`full_pairing`).
    pub fn from_file(filename: &str) -> Result<Self> {
        let path = Path::new(filename);
        if path.components().count() != 1 || filename.contains("..") {
            return Err(EmulatorError::protocol(format!(
                "invalid scenario file name: {filename:?}"
            )));
        }
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(filename);
        let scenario = bundled_scenario(stem).ok_or_else(|| {
            EmulatorError::protocol(format!("scenario file not found: {filename:?}"))
        })?;
        Ok(Self::new(&scenario))
    }

    /// A `scenario_run` request: inline `steps`, or a bundled `file`. Inline steps that are
    /// a whole test scenario run its commands; `even-emu test` is what judges its checks.
    pub fn from_request(scenario: &Value) -> Result<Self> {
        match scenario.get("file") {
            Some(file) if scenario.get("steps").is_none() => {
                Self::from_file(file.as_str().unwrap_or(""))
            }
            _ => match Scenario::parse(&scenario.to_string()) {
                Ok(test) => Ok(Self::new(&test.commands())),
                // Only a test scenario names its steps.
                Err(err) if has_step_ids(scenario) => {
                    Err(EmulatorError::protocol(err.to_string()))
                }
                Err(_) => Ok(Self::new(scenario)),
            },
        }
    }
}

fn has_step_ids(scenario: &Value) -> bool {
    scenario["steps"]
        .as_array()
        .is_some_and(|steps| steps.iter().any(|step| step.get("id").is_some()))
}

fn advance_step_ms(step: &Value) -> i64 {
    step.get("ms").and_then(Value::as_i64).unwrap_or(0).max(0)
}

/// The commands of a bundled scenario as a `scenario_run` request: its definition without
/// the checks.
pub fn bundled_scenario(stem: &str) -> Option<Value> {
    let (_, text) = SCENARIO_FILES.iter().find(|(name, _)| *name == stem)?;
    Scenario::parse(text).ok().map(|test| test.commands())
}

pub fn scenario_catalog() -> Vec<Value> {
    SCENARIO_FILES
        .iter()
        .filter_map(|(name, _)| {
            let scenario = bundled_scenario(name)?;
            Some(json!({
                "file": format!("{name}.json"),
                "name": scenario["name"],
                "description": scenario["description"],
                "steps": scenario["steps"].as_array().map_or(0, Vec::len),
            }))
        })
        .collect()
}

fn g2_sid_map() -> Value {
    let mut map = serde_json::Map::new();
    if let Ok(v) = crate::g2::services::service_catalog_json() {
        map.insert("services".into(), v);
    }
    Value::Object(map)
}

fn r1_command_names() -> Value {
    crate::r1::frame::command_catalog_json().unwrap_or_else(|_| json!([]))
}

// Re-export helper functions used by CLI.
pub fn parse_hex_arg(value: &str) -> Result<Vec<u8>> {
    crate::util::hex_to_bytes(value)
}

pub fn scenario_base_from_env() -> PathBuf {
    std::env::var("EVEN_SCENARIO_BASE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| std::env::temp_dir().join("even-emulator-scenarios"))
}

// Silence unused import warnings until the CLI module uses these helpers.
#[allow(dead_code)]
fn _unused(value: &Value) -> (String, i64, bool) {
    (
        json_str(value, ""),
        json_i64(value).unwrap_or(0),
        json_bool(value, false),
    )
}

#[allow(dead_code)]
fn _event_helper(ev: &DeviceEvent) -> Value {
    ev.to_json()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::backend::BootStage;

    #[test]
    fn frame_since_returns_the_live_diagnostic_canvas_until_the_first_firmware_frame() {
        let dir = crate::util::create_private_temp_dir("even-frame-since-test").unwrap();
        let main = dir.join("main.bin");
        std::fs::write(&main, [0u8; 4]).unwrap();
        // Never started, so no Renode process runs and the firmware never draws.
        let session = EmulatorSession::new(EmulatorConfig {
            g2_main: Some(main),
            renode: Some(std::env::current_exe().unwrap()),
            ..Default::default()
        })
        .unwrap();

        let booting = session.frame_since("g2", 0).unwrap();
        assert_eq!(booting.seq, 0);
        assert_eq!(booting.fb4, Some(session.screenshot_4bpp("g2").unwrap()));

        session.boot_progress().unwrap().set(BootStage::BleReady);
        let ble_ready = session.frame_since("g2", booting.seq).unwrap();
        assert_eq!(ble_ready.seq, 0);
        assert_eq!(ble_ready.fb4, Some(session.screenshot_4bpp("g2").unwrap()));
        assert_ne!(
            ble_ready.fb4, booting.fb4,
            "the canvas shows the new boot stage"
        );

        drop(session);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
