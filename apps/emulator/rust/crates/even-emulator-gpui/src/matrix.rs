//! A private request directory lets the native action runner read the same session
//! that drives the window. Only the driver build accepts these requests.
use even_emulator_bridge::Bridge;
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};
use std::{fs, io, path::PathBuf};

pub struct Matrix(PathBuf);

impl Matrix {
    pub fn from_env() -> Option<Self> {
        std::env::var_os("GPUI_MATRIX_DIR").map(|dir| Self(dir.into()))
    }

    pub fn service(&self, session: &EmulatorSession, bridge: &Bridge) -> io::Result<()> {
        let request = self.0.join("request");
        let body = match fs::read(&request) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            result => result?,
        };
        fs::remove_file(request)?;
        let request: Value = serde_json::from_slice(&body)?;
        let id = request["id"].as_u64().unwrap_or(0);
        let data = self.answer(&request, session, bridge).unwrap_or_else(|e| {
            json!({"matrixError":e.to_string()})
                .to_string()
                .into_bytes()
        });
        let tmp = self.0.join("pending");
        fs::write(&tmp, data)?;
        fs::rename(tmp, self.0.join(format!("response-{id}")))
    }

    fn answer(
        &self,
        request: &Value,
        session: &EmulatorSession,
        bridge: &Bridge,
    ) -> io::Result<Vec<u8>> {
        let value = match request["op"].as_str() {
            Some("startup") => json!({"port":bridge.startup().port, "url":bridge.startup().url}),
            Some("clock") => json!(bridge.drive_clock(request["untilMs"].as_i64())),
            Some("seq") => json!(session.last_event_seq()),
            Some("events") => {
                json!(session.events_since(request["since"].as_u64().unwrap_or(0), None, 2000))
            }
            Some("commands") => json!(
                bridge
                    .commands()
                    .iter()
                    .map(|c| c.to_json())
                    .collect::<Vec<_>>()
            ),
            Some("status") => session.status(),
            Some("capabilities") => session.capabilities(),
            Some("snapshot") => session.snapshot(),
            Some("lens") => return session.screenshot_png("g2", 1).map_err(io::Error::other),
            Some("battery") => session
                .inject("g2", "battery", request["payload"].clone())
                .map_err(io::Error::other)?,
            _ => return Err(io::Error::other("unknown matrix request")),
        };
        Ok(serde_json::to_vec(&value)?)
    }
}
