//! The raw-GATT WebSocket bridge, run in-process over an `Emulator`'s session.

use crate::Emulator;
use even_emulator_bridge::{Bind, Bridge, BridgeConfig, Clock, ServiceSupport};
use napi::bindgen_prelude::*;
use napi_derive::napi;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::time::Duration;

#[napi]
pub struct GattBridge {
    bridge: Arc<Mutex<Option<Bridge>>>,
    startup: Value,
}

fn integer(options: &Value, name: &str) -> Result<Option<u64>> {
    match options.get(name) {
        None | Some(Value::Null) => Ok(None),
        Some(value) => value
            .as_u64()
            .map(Some)
            .ok_or_else(|| Error::from_reason(format!("{name} must be a non-negative integer"))),
    }
}

fn config_from(options: &Value) -> Result<BridgeConfig> {
    let mut config = BridgeConfig::default();
    if let Some(port) = integer(options, "port")? {
        config.port = Some(
            u16::try_from(port)
                .map_err(|_| Error::from_reason("port must be an integer in 0..65535"))?,
        );
    }
    match options.get("token") {
        None | Some(Value::Null) => {}
        Some(Value::String(token)) => config.token = Some(token.clone()),
        Some(_) => return Err(Error::from_reason("token must be a string")),
    }
    if options.get("lan").and_then(Value::as_bool) == Some(true) {
        config.bind = Bind::Lan;
    }
    config.clock = match options.get("clock").and_then(Value::as_str) {
        Some("host") => Clock::Host,
        None | Some("bridge") => Clock::Bridge {
            interval: Duration::from_millis(integer(options, "pumpIntervalMs")?.unwrap_or(10)),
            step_ms: u32::try_from(integer(options, "pumpStepMs")?.unwrap_or(10))
                .unwrap_or(u32::MAX),
        },
        Some(other) => {
            return Err(Error::from_reason(format!(
                "clock must be bridge or host, got {other}"
            )));
        }
    };
    if let Some(queue) = integer(options, "maxWriteQueue")? {
        config.max_write_queue = queue as usize;
    }
    match options.get("strictNotificationMtu") {
        None | Some(Value::Null) => {}
        Some(Value::Bool(strict)) => config.strict_notification_mtu = *strict,
        Some(_) => {
            return Err(Error::from_reason(
                "strictNotificationMtu must be a boolean",
            ));
        }
    }
    if let Some(page) = integer(options, "eventPageSize")? {
        config.event_page_size = page as usize;
    }
    if let Some(support) = options.get("serviceSupport") {
        let flag = |name: &str| support.get(name).and_then(Value::as_bool) == Some(true);
        config.service_support = Some(ServiceSupport {
            g2_ota: flag("g2Ota"),
            r1_dfu: flag("r1Dfu"),
        });
    }
    Ok(config)
}

#[napi]
impl GattBridge {
    /// Starts serving `emulator`'s session. The bridge never closes the session; its owner does.
    #[napi(factory)]
    pub fn start(emulator: &Emulator, options: Option<Value>) -> Result<Self> {
        let options = options.unwrap_or(Value::Null);
        let bridge = Bridge::start(Arc::clone(&emulator.session), config_from(&options)?)
            .map_err(|err| Error::from_reason(err.to_string()))?;
        let startup = bridge.startup().to_json();
        Ok(Self {
            bridge: Arc::new(Mutex::new(Some(bridge))),
            startup,
        })
    }

    /// `{url, token, pairingCode, port, bind, emulator}` plus `lanUrls` and `mdns` in LAN mode.
    #[napi]
    pub fn startup(&self) -> Value {
        self.startup.clone()
    }

    #[napi]
    pub fn commands(&self) -> Value {
        let guard = self.bridge.lock().unwrap_or_else(|p| p.into_inner());
        let records = guard.as_ref().map(Bridge::commands).unwrap_or_default();
        Value::Array(records.iter().map(|record| record.to_json()).collect())
    }

    /// For `clock: "host"`: deliver notifications and run queued writes now.
    #[napi]
    pub fn service(&self) {
        let guard = self.bridge.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(bridge) = guard.as_ref() {
            bridge.service();
        }
    }

    /// Lets a harness drive device time; see `Bridge::drive_clock`.
    #[napi]
    pub fn drive_clock(&self, until_ms: Option<i64>) -> Option<i64> {
        let guard = self.bridge.lock().unwrap_or_else(|p| p.into_inner());
        guard.as_ref().map(|bridge| bridge.drive_clock(until_ms))
    }

    #[napi]
    pub fn close(&self) -> AsyncTask<CloseBridge> {
        AsyncTask::new(CloseBridge {
            bridge: Arc::clone(&self.bridge),
        })
    }
}

pub struct CloseBridge {
    bridge: Arc<Mutex<Option<Bridge>>>,
}

impl Task for CloseBridge {
    type Output = ();
    type JsValue = ();

    fn compute(&mut self) -> Result<()> {
        let taken = self.bridge.lock().unwrap_or_else(|p| p.into_inner()).take();
        if let Some(mut bridge) = taken {
            bridge.close();
        }
        Ok(())
    }

    fn resolve(&mut self, _env: Env, _output: ()) -> Result<()> {
        Ok(())
    }
}
