use crate::config::EmulatorConfig;
use crate::errors::{EmulatorError, Result};
use crate::state::DeviceEvent;
use serde_json::Value;

#[derive(Debug, Clone)]
pub struct BackendCapabilities {
    pub name: String,
    pub executes_firmware: bool,
    pub devices: Vec<String>,
    pub display: bool,
    pub touch: bool,
    pub imu: bool,
    pub als: bool,
    pub mic: bool,
    pub ble: bool,
    pub ota: bool,
    pub dfu: bool,
    pub sensors: bool,
    pub storage: bool,
    pub deterministic: bool,
    pub notes: Vec<String>,
}

impl BackendCapabilities {
    pub fn to_json(&self) -> Value {
        serde_json::json!({
            "name": self.name,
            "executes_firmware": self.executes_firmware,
            "devices": self.devices,
            "display": self.display,
            "touch": self.touch,
            "imu": self.imu,
            "als": self.als,
            "mic": self.mic,
            "ble": self.ble,
            "ota": self.ota,
            "dfu": self.dfu,
            "sensors": self.sensors,
            "storage": self.storage,
            "deterministic": self.deterministic,
            "notes": self.notes,
        })
    }
}

/// Where the devices keep their logs, readable without asking the devices anything. The files
/// may not exist yet, and go away with the session.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DeviceLogs {
    /// What each Renode process printed.
    pub renode: Vec<std::path::PathBuf>,
    /// What each G2 firmware wrote to its UART. R1 firmware logs are events.
    pub firmware: Vec<std::path::PathBuf>,
}

pub trait Backend: Send {
    fn capabilities(&self) -> BackendCapabilities;
    fn start(&mut self) -> Result<()>;
    fn stop(&mut self);
    fn reset(&mut self, device: Option<&str>) -> Result<()>;
    fn advance(&mut self, ms: i64) -> Result<()>;
    /// Virtual time in ms. No device round trip.
    fn time_ms(&self) -> i64;
    fn drain_events(&mut self) -> Vec<DeviceEvent>;
    /// The logs of the devices this backend runs.
    fn logs(&self) -> DeviceLogs;
    /// Cheap state: no device round trips and no log rescans.
    fn status(&self) -> Value;
    /// Full state for inspection. Costs device round trips and a framebuffer dump on Renode.
    fn snapshot(&self) -> Value;
    /// The values the workbench polls: a small part of `snapshot`, cheap to read while the
    /// devices run.
    fn readings(&self) -> Value;
    /// Writes and then runs the device long enough to return its reply.
    fn send_wire(&mut self, device: &str, channel: &str, data: &[u8]) -> Result<Value>;
    /// Writes without waiting for a reply, which arrives later as a `wire_out` event.
    fn write_wire(&mut self, device: &str, channel: &str, data: &[u8]) -> Result<()>;
    fn inject(&mut self, device: &str, kind: &str, payload: Value) -> Result<Value>;
    fn frame_png(&self, device: &str, scale: usize) -> Result<Vec<u8>>;
    fn frame_4bpp(&self, device: &str) -> Result<Vec<u8>>;
    /// Boot progress of the G2 firmware; `None` without G2 firmware.
    fn boot_progress(&self) -> Option<BootProgress>;
    /// Counter that grows each time the device framebuffer content changes. 0 means no
    /// firmware frame yet, also after a reset until the firmware draws again: `frame_4bpp`
    /// then returns a diagnostic canvas that changes with boot stage and time while the
    /// counter stays 0, so a caller holding 0 must read `frame_4bpp` again. A frame drawn
    /// after a reset counts above every frame before it. When the counter equals the value a
    /// caller last saw, the caller's copy of `frame_4bpp` is current.
    fn frame_seq(&self, device: &str) -> Result<u64>;
    /// Asks every device for an answer. An error means at least one has died, which reads of
    /// state the backend keeps itself do not show.
    fn check_alive(&self) -> Result<()>;
    fn get_file(&self, path: &str) -> Option<Vec<u8>>;
    fn list_files(&self) -> Vec<String>;
    fn put_file(&mut self, _path: &str, _data: &[u8]) -> Result<()> {
        Err(EmulatorError::BackendUnavailable(
            "file writes are not supported by this backend".into(),
        ))
    }
    fn delete_file(&mut self, _path: &str) -> Result<()> {
        Err(EmulatorError::BackendUnavailable(
            "file deletes are not supported by this backend".into(),
        ))
    }
}

/// How far a firmware boot has got. Stages only move forward within one start.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
#[repr(u8)]
pub enum BootStage {
    Stopped,
    /// Renode is starting and loading the board model.
    Launching,
    /// The firmware runs its boot sequence.
    FirmwareBoot,
    /// The firmware reported its BLE controller version.
    BleReady,
    /// The UI start command was sent.
    UiStart,
    /// The firmware drew its first non-empty framebuffer.
    FirstFrame,
}

impl BootStage {
    const ALL: [BootStage; 6] = [
        Self::Stopped,
        Self::Launching,
        Self::FirmwareBoot,
        Self::BleReady,
        Self::UiStart,
        Self::FirstFrame,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stopped => "stopped",
            Self::Launching => "launching",
            Self::FirmwareBoot => "firmware_boot",
            Self::BleReady => "ble_ready",
            Self::UiStart => "ui_start",
            Self::FirstFrame => "first_frame",
        }
    }
}

/// A boot stage shared across threads, so a UI can show progress while another thread is
/// inside `EmulatorSession::start`.
#[derive(Clone, Debug, Default)]
pub struct BootProgress(std::sync::Arc<std::sync::atomic::AtomicU8>);

impl BootProgress {
    pub fn get(&self) -> BootStage {
        let raw = self.0.load(std::sync::atomic::Ordering::Acquire);
        BootStage::ALL[usize::from(raw).min(BootStage::ALL.len() - 1)]
    }

    pub(crate) fn set(&self, stage: BootStage) {
        self.0
            .store(stage as u8, std::sync::atomic::Ordering::Release);
    }
}

/// Content-change counter over successive framebuffers.
#[derive(Debug, Default)]
pub(crate) struct FrameSeq {
    seq: u64,
    digest: Option<[u8; 32]>,
}

impl FrameSeq {
    /// Record `frame` and return the counter, bumped when the content differs from the last.
    pub(crate) fn observe(&mut self, frame: &[u8]) -> u64 {
        use sha2::{Digest, Sha256};
        let digest: [u8; 32] = Sha256::digest(frame).into();
        if self.digest != Some(digest) {
            self.digest = Some(digest);
            self.seq += 1;
        }
        self.seq
    }

    pub(crate) fn seq(&self) -> u64 {
        self.seq
    }
}

/// The Renode backend that runs the original firmware. Fails without firmware or Renode.
pub fn create_backend(config: &EmulatorConfig) -> Result<Box<dyn Backend>> {
    let fw = config.resolve_firmware();
    if !fw.has_g2() && !fw.has_r1() {
        return Err(EmulatorError::FirmwareUnavailable {
            device: "G2/R1".into(),
            searched: Vec::new(),
        });
    }
    let Some(renode) = config.find_renode() else {
        return Err(EmulatorError::BackendUnavailable(
            "Renode executable not found; install it or set RENODE/--renode".into(),
        ));
    };
    let backend = crate::backend::renode::RenodeBackend::new(config.clone(), renode)?;
    Ok(Box::new(backend))
}

pub mod renode;
