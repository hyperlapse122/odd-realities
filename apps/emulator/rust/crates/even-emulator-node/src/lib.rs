//! Node.js (N-API) bindings for the Even G2/R1 emulator.

use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::errors::EmulatorError;
use even_emulator_core::session::EmulatorSession;
use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde_json::{Value, json};
use std::sync::Arc;

mod bridge;

#[napi]
pub struct Emulator {
    session: Arc<EmulatorSession>,
}

fn to_napi(err: EmulatorError) -> Error {
    Error::from_reason(format!("{}: {}", err.kind(), err))
}

fn value_or_empty(value: Option<Value>) -> Value {
    match value {
        Some(v) if !v.is_null() => v,
        _ => json!({}),
    }
}

#[napi]
impl Emulator {
    /// Open a session that runs the original firmware on Renode, from the given firmware paths
    /// or the firmware cache. Fails without firmware or Renode.
    #[napi(constructor)]
    pub fn new(config: Option<Value>) -> Result<Self> {
        let cfg = match &config {
            Some(v) if !v.is_null() => EmulatorConfig::from_json(v),
            _ => EmulatorConfig::from_env(),
        };
        let session = EmulatorSession::new(cfg).map_err(to_napi)?;
        session.start().map_err(to_napi)?;
        Ok(Self { session: Arc::new(session) })
    }

    #[napi]
    pub fn status(&self) -> Result<Value> {
        Ok(self.session.status())
    }

    #[napi]
    pub fn snapshot(&self) -> Result<Value> {
        Ok(self.session.snapshot())
    }

    #[napi]
    pub fn capabilities(&self) -> Result<Value> {
        Ok(self.session.capabilities())
    }

    #[napi]
    pub fn features(&self) -> Result<Value> {
        Ok(self.session.features())
    }

    #[napi]
    pub fn advance(&self, ms: i64) -> Result<Value> {
        self.session.advance(ms).map_err(to_napi)
    }

    #[napi]
    pub fn reset(&self, device: Option<String>) -> Result<Value> {
        self.session.reset(device.as_deref()).map_err(to_napi)
    }

    #[napi]
    pub fn events(
        &self,
        since: Option<u32>,
        device: Option<String>,
        limit: Option<u32>,
    ) -> Result<Value> {
        let events = self.session.events_since(
            since.unwrap_or(0) as u64,
            device.as_deref(),
            limit.unwrap_or(500) as usize,
        );
        Ok(Value::Array(events))
    }

    #[napi(js_name = "lastEventSeq")]
    pub fn last_event_seq(&self) -> u32 {
        self.session.last_event_seq().min(u32::MAX as u64) as u32
    }

    #[napi]
    pub fn inject(&self, device: String, kind: String, payload: Option<Value>) -> Result<Value> {
        self.session
            .inject(&device, &kind, value_or_empty(payload))
            .map_err(to_napi)
    }

    #[napi(js_name = "sendWire")]
    pub fn send_wire(&self, device: String, channel: String, data: String) -> Result<Value> {
        let bytes = even_emulator_core::util::b64_or_hex(Some(&data)).map_err(to_napi)?;
        self.session
            .send_wire(&device, &channel, &bytes)
            .map_err(to_napi)
    }

    #[napi(js_name = "g2Send")]
    pub fn g2_send(
        &self,
        sid: Value,
        payload: Option<String>,
        flags: Option<u32>,
        sync_id: Option<u32>,
        mtu: Option<u32>,
        channel: Option<String>,
    ) -> Result<Value> {
        self.session
            .g2_send(
                &sid,
                payload.as_deref(),
                flags.unwrap_or(0) as u64,
                sync_id.map(|v| v as u64),
                mtu.unwrap_or(247) as usize,
                channel.as_deref().unwrap_or("g2_r"),
            )
            .map_err(to_napi)
    }

    #[napi(js_name = "g2Message")]
    pub fn g2_message(
        &self,
        message: String,
        fields: Option<Value>,
        sid: Option<Value>,
        flags: Option<u32>,
        sync_id: Option<u32>,
        mtu: Option<u32>,
        channel: Option<String>,
    ) -> Result<Value> {
        self.session
            .g2_message(
                &message,
                &value_or_empty(fields),
                sid.as_ref(),
                flags.unwrap_or(0) as u64,
                sync_id.map(|v| v as u64),
                mtu.unwrap_or(247) as usize,
                channel.as_deref().unwrap_or("g2_r"),
            )
            .map_err(to_napi)
    }

    #[napi(js_name = "g2Service")]
    pub fn g2_service(
        &self,
        sid: Value,
        fields: Option<Value>,
        flags: Option<u32>,
        sync_id: Option<u32>,
        mtu: Option<u32>,
        channel: Option<String>,
    ) -> Result<Value> {
        self.session
            .g2_service(
                &sid,
                &value_or_empty(fields),
                flags.unwrap_or(0) as u64,
                sync_id.map(|v| v as u64),
                mtu.unwrap_or(247) as usize,
                channel.as_deref().unwrap_or("g2_r"),
            )
            .map_err(to_napi)
    }

    #[napi(js_name = "r1Send")]
    pub fn r1_send(
        &self,
        module: Value,
        cmd: Value,
        sub: Value,
        payload: Option<String>,
        status: Option<u32>,
        serial: Option<u32>,
        variant: Option<String>,
        channel: Option<String>,
    ) -> Result<Value> {
        let status_u = status.unwrap_or(0);
        let serial_u = serial.unwrap_or(1);
        let status = u8::try_from(status_u).map_err(|_| {
            napi::Error::from_reason(format!("r1 status {status_u} out of range 0..=255"))
        })?;
        let serial = u16::try_from(serial_u).map_err(|_| {
            napi::Error::from_reason(format!("r1 serial {serial_u} out of range 0..=65535"))
        })?;
        self.session
            .r1_send(
                &module,
                &cmd,
                &sub,
                payload.as_deref(),
                status,
                serial,
                variant.as_deref().unwrap_or("firmware"),
                channel.as_deref().unwrap_or("r1"),
            )
            .map_err(to_napi)
    }

    #[napi]
    pub fn command(&self, method: String, params: Option<Value>) -> Result<Value> {
        self.session
            .command(&method, &value_or_empty(params))
            .map_err(to_napi)
    }

    #[napi(js_name = "scenarioRun")]
    pub fn scenario_run(&self, scenario: Value) -> Result<Value> {
        self.session.scenario_run(&scenario).map_err(to_napi)
    }

    #[napi(js_name = "scenarioRunFile")]
    pub fn scenario_run_file(&self, file: String) -> Result<Value> {
        self.session.run_scenario_file(&file).map_err(to_napi)
    }

    #[napi]
    pub fn scenarios(&self) -> Result<Value> {
        Ok(json!({"scenarios": even_emulator_core::session::scenario_catalog()}))
    }

    #[napi(js_name = "schemaMessages")]
    pub fn schema_messages(&self) -> Result<Value> {
        self.session
            .command("schema_messages", &json!({}))
            .map_err(to_napi)
    }

    #[napi(js_name = "schemaMessage")]
    pub fn schema_message(&self, message: String) -> Result<Value> {
        self.session
            .command("schema_message", &json!({"message": message}))
            .map_err(to_napi)
    }

    #[napi(js_name = "screenshotPng")]
    pub fn screenshot_png(&self, device: Option<String>, scale: Option<u32>) -> Result<Buffer> {
        let bytes = self
            .session
            .screenshot_png(
                device.as_deref().unwrap_or("g2"),
                scale.unwrap_or(1) as usize,
            )
            .map_err(to_napi)?;
        Ok(Buffer::from(bytes))
    }

    #[napi(js_name = "screenshot4bpp")]
    pub fn screenshot_4bpp(&self, device: Option<String>) -> Result<Buffer> {
        let bytes = self
            .session
            .screenshot_4bpp(device.as_deref().unwrap_or("g2"))
            .map_err(to_napi)?;
        Ok(Buffer::from(bytes))
    }

    #[napi(js_name = "frameCanvas")]
    pub fn frame_canvas(&self, device: Option<String>) -> Result<Value> {
        self.session
            .command(
                "frame_canvas",
                &json!({"device": device.as_deref().unwrap_or("g2")}),
            )
            .map_err(to_napi)
    }

    #[napi]
    pub fn files(&self) -> Result<Vec<String>> {
        Ok(self.session.list_files())
    }

    #[napi(js_name = "fileGet")]
    pub fn file_get(&self, path: String) -> Result<Value> {
        match self.session.get_file(&path) {
            Some(data) => Ok(json!({
                "path": path,
                "hex": even_emulator_core::util::bytes_to_hex(&data),
                "length": data.len(),
            })),
            None => Err(Error::from_reason(format!(
                "ProtocolError: file not found: {path}"
            ))),
        }
    }

    #[napi(js_name = "filePut")]
    pub fn file_put(&self, path: String, data: String) -> Result<Value> {
        let bytes = even_emulator_core::util::b64_or_hex(Some(&data)).map_err(to_napi)?;
        self.session.put_file(&path, &bytes).map_err(to_napi)?;
        Ok(json!({"path": path, "length": bytes.len()}))
    }

    #[napi(js_name = "fileDelete")]
    pub fn file_delete(&self, path: String) -> Result<Value> {
        self.session.delete_file(&path).map_err(to_napi)?;
        Ok(json!({"path": path, "deleted": true}))
    }

    #[napi]
    pub fn close(&self) {
        self.session.stop();
    }
}

impl Drop for Emulator {
    fn drop(&mut self) {
        if self.session.is_started() {
            self.session.stop();
        }
    }
}
