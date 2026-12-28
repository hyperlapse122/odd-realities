//! Renode firmware executor backend (G2 Apollo510B and R1 nRF52840 board models).
//!
//! Original G2/R1 firmware images run unmodified inside Renode. Board models live in
//! `apps/emulator/renode_assets/{g2,r1}`. Deterministic stepping uses a paused machine and
//! `emulation RunFor`.

pub mod g2;
pub mod monitor;
pub mod process;
pub mod r1;
mod readings;
mod smp;

use super::{Backend, BackendCapabilities, DeviceLogs};
use crate::config::EmulatorConfig;
use crate::errors::{EmulatorError, Result};
use crate::state::DeviceEvent;
use crate::wire::{GattCoordinates, wire_in_data};
use serde_json::{Value, json};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub use g2::G2ExecutorAdapter;
pub use r1::R1ExecutorAdapter;

static RUN_COUNTER: AtomicU64 = AtomicU64::new(1);

/// The Renode board models and scripts: `$EVEN_RENODE_ASSETS`, else the checkout's
/// `apps/emulator/renode_assets`. Always absolute, because Renode runs in the run directory.
pub fn assets_root() -> PathBuf {
    configured_assets_root(None)
}

fn configured_assets_root(package: Option<&Path>) -> PathBuf {
    let cwd = std::env::current_dir().unwrap_or_default();
    if let Some(dir) = std::env::var_os("EVEN_RENODE_ASSETS").filter(|v| !v.is_empty()) {
        return resolve_assets_dir(&dir, &cwd);
    }
    if let Some(dir) = package {
        return resolve_assets_dir(dir.as_os_str(), &cwd);
    }
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let candidate = manifest.join("../../../renode_assets");
    candidate
        .canonicalize()
        .unwrap_or_else(|_| manifest.join("../../../renode_assets"))
}

/// `dir` made absolute against `cwd`, with links resolved when it exists. A path that does
/// not exist stays absolute, so the missing-asset error names the place it looked.
fn resolve_assets_dir(dir: &std::ffi::OsStr, cwd: &Path) -> PathBuf {
    let path = cwd.join(dir);
    path.canonicalize().unwrap_or(path)
}

fn make_run_dir(config: &EmulatorConfig) -> Result<(PathBuf, bool)> {
    if let Some(dir) = &config.storage_dir {
        if let Ok(meta) = std::fs::symlink_metadata(dir) {
            if meta.file_type().is_symlink() || !meta.is_dir() {
                return Err(EmulatorError::backend(format!(
                    "storage_dir must be a real directory (not a symlink or file): {}",
                    dir.display()
                )));
            }
        } else {
            let mut builder = std::fs::DirBuilder::new();
            builder.recursive(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            builder.create(dir)?;
        }
        return Ok((dir.clone(), false));
    }
    let _ = RUN_COUNTER.fetch_add(1, Ordering::SeqCst);
    remove_stale_run_dirs(&std::env::temp_dir());
    let dir = crate::util::create_private_temp_dir(RUN_DIR_PREFIX)?;
    Ok((dir, true))
}

const RUN_DIR_PREFIX: &str = "even-renode";

/// Remove `even-renode-<pid>-*` run dirs that this user created and whose creating
/// process has exited. A live pid (another session, or a reused pid) keeps its dir.
fn remove_stale_run_dirs(root: &Path) {
    let Ok(entries) = std::fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(pid) = name
            .to_str()
            .and_then(|n| n.strip_prefix(RUN_DIR_PREFIX)?.strip_prefix('-'))
            .and_then(|rest| rest.split('-').next()?.parse::<u32>().ok())
        else {
            continue;
        };
        let Ok(meta) = entry.path().symlink_metadata() else {
            continue;
        };
        if meta.is_dir() && owned_by_current_user(&meta) && !process::pid_alive(pid) {
            let _ = std::fs::remove_dir_all(entry.path());
        }
    }
}

#[cfg(unix)]
fn owned_by_current_user(meta: &std::fs::Metadata) -> bool {
    use std::os::unix::fs::MetadataExt;
    unsafe extern "C" {
        fn getuid() -> u32;
    }
    meta.uid() == unsafe { getuid() }
}

#[cfg(not(unix))]
fn owned_by_current_user(_meta: &std::fs::Metadata) -> bool {
    false
}

struct StorageLock {
    _file: std::fs::File,
}

#[cfg(unix)]
fn try_flock(file: &std::fs::File) -> std::io::Result<bool> {
    use std::os::unix::io::AsRawFd;
    unsafe extern "C" {
        fn flock(fd: i32, operation: i32) -> i32;
    }
    const LOCK_EX: i32 = 2;
    const LOCK_NB: i32 = 4;
    let rc = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
    if rc == 0 {
        return Ok(true);
    }
    let err = std::io::Error::last_os_error();
    if err.kind() == std::io::ErrorKind::WouldBlock {
        Ok(false)
    } else {
        Err(err)
    }
}

#[cfg(not(unix))]
fn try_flock(_file: &std::fs::File) -> std::io::Result<bool> {
    Ok(true)
}

impl StorageLock {
    fn acquire(dir: &Path) -> Result<Self> {
        let path = dir.join(".even-emulator.lock");
        let mut options = std::fs::OpenOptions::new();
        options.read(true).write(true).create(true).truncate(false);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let mut file = options.open(&path)?;
        if !try_flock(&file)? {
            return Err(EmulatorError::backend(format!(
                "storage_dir is already in use by another emulator session: {}",
                dir.display()
            )));
        }
        let _ = file.set_len(0);
        let _ = writeln!(file, "pid {}", std::process::id());
        let _ = file.flush();
        Ok(Self { _file: file })
    }
}

pub(super) fn monitor_hex_arg(text: &str, label: &str) -> Result<String> {
    let bytes = crate::util::hex_to_bytes(text)
        .map_err(|err| EmulatorError::backend(format!("{label}: {err}")))?;
    Ok(crate::util::bytes_to_hex(&bytes))
}

pub(super) fn monitor_quoted_text(text: &str, label: &str) -> Result<String> {
    if text
        .chars()
        .any(|c| c.is_control() || c == '"' || c == '\\')
    {
        return Err(EmulatorError::backend(format!(
            "{label} contains characters that are not allowed in a monitor command"
        )));
    }
    Ok(text.to_string())
}

pub(crate) fn tail_chars(s: &str, n: usize) -> String {
    if s.len() <= n {
        s.to_string()
    } else {
        let mut start = s.len() - n;
        while !s.is_char_boundary(start) && start < s.len() {
            start += 1;
        }
        s[start..].to_string()
    }
}

pub struct RenodeBackend {
    pub config: EmulatorConfig,
    pub renode: PathBuf,
    pub run_dir: PathBuf,
    owns_run_dir: bool,
    storage_lock: Option<StorageLock>,
    g2: Option<G2ExecutorAdapter>,
    r1: Option<R1ExecutorAdapter>,
    capabilities: BackendCapabilities,
    started: bool,
    time_ms: i64,
    wire_inputs: Vec<DeviceEvent>,
}

impl RenodeBackend {
    pub fn new(config: EmulatorConfig, renode: PathBuf) -> Result<Self> {
        let fw = config.resolve_firmware();
        if config.g2_ota_reboot {
            if !config.g2_dual_firmware || fw.g2_main.is_some() {
                return Err(EmulatorError::backend(
                    "Renode OTA requires dual firmware and a source bundle without a main image override",
                ));
            }
            let path = fw
                .g2_bundle
                .as_ref()
                .ok_or_else(|| EmulatorError::backend("Missing G2 OTA source bundle"))?;
            crate::g2::ota::parse_bundle_typed(&std::fs::read(path)?)?
                .component_by_name("bootloader")?;
        }
        let (run_dir, owns_run_dir) = make_run_dir(&config)?;
        let storage_lock = if owns_run_dir {
            None
        } else {
            Some(StorageLock::acquire(&run_dir)?)
        };
        let g2 = if fw.has_g2() {
            Some(G2ExecutorAdapter::new(
                &config,
                &renode,
                &run_dir.join("g2"),
            )?)
        } else {
            None
        };
        let r1 = if fw.has_r1() {
            Some(R1ExecutorAdapter::new(
                &config,
                &renode,
                &run_dir.join("r1"),
            )?)
        } else {
            None
        };
        if g2.is_none() && r1.is_none() {
            return Err(EmulatorError::backend("no firmware supplied for G2 or R1"));
        }
        let mut devices = Vec::new();
        if g2.is_some() {
            devices.push("g2".to_string());
        }
        if r1.is_some() {
            devices.push("r1".to_string());
        }
        let mut notes = vec![
            "Executes supplied original firmware inside Renode boards; no firmware bytes are modified.".to_string(),
        ];
        if g2.is_some() {
            notes.push(
                "G2: original firmware boots without fault, completes EM9305 HCI init (Reset 0x0c03 and Read Local Version 0x1001), starts the UI with a touchpad double click once the emulated slave lens acknowledges the sync link, and rasterizes Nema command lists into the real 576x288 4bpp framebuffer (fb_a4.bin/drawbuf_l8.bin/fb_panel.bin). MSPI0 CQ/DMA and hongshi a6n-g panel responses complete the display-buffer lock path. CY8C4046 touch at IOM5/0x0C drives GPIO27 IRQ56 with gesture report injection; EM9305 IOM6 HCI/GATT 5450 delivers phone AA frames and returns firmware notifications. GX8002 UART3 BUXX replies and I2S0/PDM0 RX DMA capture feed firmware audio; mic/mic_pcm/mic_frame/audio_frame inject PCM that the firmware decodes. UART3 codec capture/RX and IOM I2C IMU/ALS hooks are verified. als, imu, head_up, head_down, battery, and charging change the OPT3007, ICM-45608, and nPM1300 measurements the firmware reads.".to_string(),
            );
            notes.push(
                "G2 frame_png/frame_4bpp return the captured firmware framebuffer when non-empty and fall back to the diagnostic canvas only while empty; snapshot().g2.executor.capture reports source/frame hash/counters and audio reports I2S0/PDM0 DMA metadata.".to_string(),
            );
        }
        if r1.is_some() {
            notes.push(
                "R1: original firmware boots through protocol/BLE init; GATT notifications/value_get, firmware SMP completion (SEC_PARAMS_REQUEST -> SVC 0x7F/0x86 -> PM_EVT_CONN_SEC_SUCCEEDED success), and FE59 buttonless entry through firmware write-authorize/indication/HVC to Shutdown complete are verified. The shipped package has no MBR or bootloader image: a stand-in at 0x0 parks the core after a DFU shutdown, and any other SYSRESETREQ restarts the application in a new Renode process with the same flash file; bootloader Secure DFU control/select/packet/create/execute is modeled with the production DfuTarget codec after firmware buttonless entry, verified with shipped application.dat, partial application.bin transfer, and full small-init completion. GH3X2X PPG register/FIFO/status, YHM2710 PMIC chip ID 0xA0, QMA6100 accel at TWIM1 0x12, IQS7211E touch at TWIM0 0x56, GXT310X temp (0x48/0x4A), and ST25DVxxKC NFC (0x57) are modeled. IQS7211E runtime reports, P0.17 LATCH/GPIOTE IRQ delivery, and firmware-log-verified touch/gesture injection are verified on shipped 2.5.0.0005 firmware. Vital injection through modeled sensor paths (set_hr, set_spo2, set_hrv, set_temp, set_steps, wear, sleep_start/end) drives firmware health notifications; battery and charging set the SAADC cell voltage and the YHM2710 charger state; the bit-bang hook LR fix removes Renode wall-clock stalls.".to_string(),
            );
        }
        notes.push(
            "See docs/renode-g2.md and docs/renode-r1.md for verified checkpoints and remaining blockers.".to_string(),
        );
        let capabilities = BackendCapabilities {
            name: "renode".into(),
            executes_firmware: true,
            devices,
            display: g2.is_some(),
            touch: g2.is_some() || r1.is_some(),
            imu: g2.is_some(),
            als: g2.is_some(),
            mic: g2.is_some(),
            ble: g2.is_some() || r1.is_some(),
            ota: config.g2_ota_reboot,
            dfu: r1.is_some(),
            sensors: r1.is_some(),
            storage: r1.is_some(),
            deterministic: true,
            notes,
        };
        Ok(Self {
            config,
            renode,
            run_dir,
            owns_run_dir,
            storage_lock,
            g2,
            r1,
            capabilities,
            started: false,
            time_ms: 0,
            wire_inputs: Vec::new(),
        })
    }

    fn adapter_mut(&mut self, device: &str) -> Result<(&str, &mut dyn AdapterOps)> {
        let d = device.to_ascii_lowercase();
        if matches!(d.as_str(), "g2" | "g2_r" | "g2_l" | "glasses") {
            let a = self
                .g2
                .as_mut()
                .ok_or_else(|| EmulatorError::backend("no G2 firmware supplied"))?;
            Ok(("g2", a as &mut dyn AdapterOps))
        } else if matches!(d.as_str(), "r1" | "ring") {
            let a = self
                .r1
                .as_mut()
                .ok_or_else(|| EmulatorError::backend("no R1 firmware supplied"))?;
            Ok(("r1", a as &mut dyn AdapterOps))
        } else {
            Err(EmulatorError::other(format!("unknown device {device:?}")))
        }
    }
}

impl RenodeBackend {
    fn record_wire_in(&mut self, device: &str, channel: &str, data: &[u8]) {
        let coords = GattCoordinates::for_incoming(device, channel, data);
        self.wire_inputs.push(DeviceEvent {
            seq: 0,
            time_ms: self.time_ms,
            device: coords.device.into(),
            channel: "rx".into(),
            kind: "wire_in".into(),
            data: wire_in_data(channel, data, coords),
        });
    }
}

/// Why `inject` would not take this input as written: a kind the device does not have, or a
/// payload key it would ignore.
pub(crate) fn check_injection(
    device: &str,
    kind: &str,
    payload: &serde_json::Map<String, Value>,
) -> std::result::Result<(), String> {
    let name = kind.trim().to_ascii_lowercase().replace('-', "_");
    let keys = match device {
        "r1" => r1::payload_keys(&name),
        _ => g2::payload_keys(&name),
    }
    .ok_or_else(|| format!("{device} has no input kind {kind:?}"))?;
    match payload.keys().find(|key| !keys.contains(&key.as_str())) {
        Some(key) if keys.is_empty() => Err(format!("unknown key {key:?}: {kind} takes none")),
        Some(key) => Err(format!(
            "unknown key {key:?}: {kind} takes {}",
            keys.join(", ")
        )),
        None => Ok(()),
    }
}

trait AdapterOps {
    fn write_wire_ops(&mut self, channel: &str, data: &[u8]) -> Result<()>;
    fn send_wire_ops(&mut self, channel: &str, data: &[u8]) -> Result<Vec<(String, Vec<u8>)>>;
    fn inject_ops(&mut self, kind: &str, payload: &Value) -> Result<Vec<(String, Vec<u8>)>>;
}

impl AdapterOps for G2ExecutorAdapter {
    fn write_wire_ops(&mut self, channel: &str, data: &[u8]) -> Result<()> {
        self.write_wire(channel, data)
    }
    fn send_wire_ops(&mut self, channel: &str, data: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
        self.send_wire(channel, data)
    }
    fn inject_ops(&mut self, kind: &str, payload: &Value) -> Result<Vec<(String, Vec<u8>)>> {
        self.inject(kind, payload)
    }
}

impl AdapterOps for R1ExecutorAdapter {
    // The ring idles through its reply window, which costs little host time.
    fn write_wire_ops(&mut self, channel: &str, data: &[u8]) -> Result<()> {
        self.send_wire(channel, data).map(drop)
    }
    fn send_wire_ops(&mut self, channel: &str, data: &[u8]) -> Result<Vec<(String, Vec<u8>)>> {
        self.send_wire(channel, data)
    }
    fn inject_ops(&mut self, kind: &str, payload: &Value) -> Result<Vec<(String, Vec<u8>)>> {
        self.inject(kind, payload)
    }
}

fn outgoing_json(items: Vec<(String, Vec<u8>)>) -> Value {
    Value::Array(
        items
            .into_iter()
            .map(|(ch, raw)| {
                json!({"channel": ch, "hex": crate::util::bytes_to_hex(&raw), "length": raw.len()})
            })
            .collect(),
    )
}

/// Runs one step on each present device at the same time. The devices are separate Renode
/// processes, so the slower one sets the wall time instead of the sum of both.
fn on_both(
    g2: Option<&mut G2ExecutorAdapter>,
    r1: Option<&mut R1ExecutorAdapter>,
    on_g2: impl FnOnce(&mut G2ExecutorAdapter) -> Result<()>,
    on_r1: impl FnOnce(&mut R1ExecutorAdapter) -> Result<()> + Send,
) -> Result<()> {
    std::thread::scope(|scope| {
        let r1 = r1.map(|r1| scope.spawn(move || on_r1(r1)));
        let g2 = g2.map_or(Ok(()), on_g2);
        let r1 = r1.map_or(Ok(()), |thread| {
            thread
                .join()
                .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
        });
        g2.and(r1)
    })
}

impl Backend for RenodeBackend {
    fn logs(&self) -> DeviceLogs {
        let mut logs = DeviceLogs::default();
        if let Some(g2) = &self.g2 {
            g2.add_logs(&mut logs);
        }
        if self.r1.is_some() {
            logs.renode.push(self.run_dir.join("r1/r1.log"));
        }
        logs
    }

    fn capabilities(&self) -> BackendCapabilities {
        self.capabilities.clone()
    }

    fn start(&mut self) -> Result<()> {
        if self.started {
            return Ok(());
        }
        if self.storage_lock.is_none() && !self.owns_run_dir {
            self.storage_lock = Some(StorageLock::acquire(&self.run_dir)?);
        }
        let result = on_both(
            self.g2.as_mut(),
            self.r1.as_mut(),
            |g2| g2.start(),
            |r1| r1.start(),
        );
        if let Err(err) = result {
            if let Some(g2) = self.g2.as_mut() {
                g2.stop();
            }
            if let Some(r1) = self.r1.as_mut() {
                r1.stop();
            }
            self.storage_lock = None;
            return Err(err);
        }
        self.time_ms = [
            self.g2.as_ref().map(|a| a.time_ms),
            self.r1.as_ref().map(|a| a.time_ms),
        ]
        .into_iter()
        .flatten()
        .max()
        .unwrap_or(0);
        self.started = true;
        Ok(())
    }

    fn stop(&mut self) {
        if let Some(g2) = self.g2.as_mut() {
            g2.stop();
        }
        if let Some(r1) = self.r1.as_mut() {
            r1.stop();
        }
        self.started = false;
        self.storage_lock = None;
    }

    fn reset(&mut self, device: Option<&str>) -> Result<()> {
        if !self.started {
            return Err(EmulatorError::backend("Renode backend is not started"));
        }
        let d = device.unwrap_or("all");
        on_both(
            self.g2
                .as_mut()
                .filter(|_| matches!(d, "all" | "g2" | "g2_r" | "g2_l")),
            self.r1.as_mut().filter(|_| matches!(d, "all" | "r1")),
            |g2| g2.reboot(),
            |r1| r1.reboot(),
        )?;
        if d == "all" {
            self.time_ms = 0;
        }
        Ok(())
    }

    fn advance(&mut self, ms: i64) -> Result<()> {
        if !self.started {
            return Err(EmulatorError::backend("Renode backend is not started"));
        }
        let ms = ms.max(0);
        on_both(
            self.g2.as_mut(),
            self.r1.as_mut(),
            |g2| {
                g2.advance(ms)?;
                g2.pump_wire_out()
            },
            |r1| {
                r1.advance(ms)?;
                r1.pump_notifications()
            },
        )?;
        self.time_ms = [
            self.g2.as_ref().map(|a| a.time_ms),
            self.r1.as_ref().map(|a| a.time_ms),
        ]
        .into_iter()
        .flatten()
        .max()
        .unwrap_or(self.time_ms + ms);
        Ok(())
    }

    fn time_ms(&self) -> i64 {
        self.time_ms
    }

    fn drain_events(&mut self) -> Vec<DeviceEvent> {
        let mut out = std::mem::take(&mut self.wire_inputs);
        if let Some(g2) = self.g2.as_mut() {
            out.extend(g2.drain_events());
        }
        if let Some(r1) = self.r1.as_mut() {
            out.extend(r1.drain_events());
        }
        out
    }

    fn status(&self) -> Value {
        let devices: Vec<&str> = [("g2", self.g2.is_some()), ("r1", self.r1.is_some())]
            .into_iter()
            .filter_map(|(n, on)| on.then_some(n))
            .collect();
        json!({
            "backend": "renode",
            "running": self.started,
            "executes_firmware": true,
            "time_ms": self.time_ms,
            "devices": devices,
            "g2": self.g2.as_ref().map(|a| a.status()),
            "r1": self.r1.as_ref().map(|a| a.status()),
            "renode": self.renode.to_string_lossy(),
            "run_dir": self.run_dir.to_string_lossy(),
            "notes": self.capabilities.notes,
        })
    }

    fn readings(&self) -> Value {
        json!({
            "g2": self.g2.as_ref().map(|a| a.readings()).unwrap_or_else(|| json!({})),
            "r1": self.r1.as_ref().map(|a| a.readings()).unwrap_or_else(|| json!({})),
        })
    }

    fn snapshot(&self) -> Value {
        let capabilities = json!({
            "devices": self.capabilities.devices,
        });
        json!({
            "backend": "renode",
            "executes_firmware": true,
            "time_ms": self.time_ms,
            "g2": self.g2.as_ref().map(|a| a.snapshot()).unwrap_or_else(|| json!({})),
            "r1": self.r1.as_ref().map(|a| a.snapshot()).unwrap_or_else(|| json!({})),
            "capabilities": capabilities,
        })
    }

    fn send_wire(&mut self, device: &str, channel: &str, data: &[u8]) -> Result<Value> {
        let (_, adapter) = self.adapter_mut(device)?;
        let outgoing = adapter.send_wire_ops(channel, data)?;
        self.record_wire_in(device, channel, data);
        Ok(json!({
            "device": device,
            "in": crate::util::bytes_to_hex(data),
            "outgoing": outgoing_json(outgoing),
        }))
    }

    fn write_wire(&mut self, device: &str, channel: &str, data: &[u8]) -> Result<()> {
        let (_, adapter) = self.adapter_mut(device)?;
        adapter.write_wire_ops(channel, data)?;
        self.record_wire_in(device, channel, data);
        Ok(())
    }

    fn inject(&mut self, device: &str, kind: &str, payload: Value) -> Result<Value> {
        let (_, adapter) = self.adapter_mut(device)?;
        let outgoing = adapter.inject_ops(kind, &payload)?;
        Ok(json!({
            "device": device,
            "kind": kind,
            "outgoing": outgoing_json(outgoing),
        }))
    }

    fn frame_png(&self, device: &str, scale: usize) -> Result<Vec<u8>> {
        let d = device.to_ascii_lowercase();
        if d.starts_with("r1") || d == "ring" {
            if let Some(r1) = self.r1.as_ref() {
                return r1.frame_png(scale);
            }
            return Err(EmulatorError::backend("no R1 firmware supplied"));
        }
        if let Some(g2) = self.g2.as_ref() {
            return g2.frame_png(scale);
        }
        let mut canvas = crate::render::LensCanvas::default();
        canvas.draw_text(14, 14, "G2 firmware not supplied", 15, 2, None);
        canvas.to_png_default(scale.max(1))
    }

    fn frame_4bpp(&self, device: &str) -> Result<Vec<u8>> {
        let d = device.to_ascii_lowercase();
        if d.starts_with("r1") || d == "ring" {
            if let Some(r1) = self.r1.as_ref() {
                return r1.frame_4bpp();
            }
            return Err(EmulatorError::backend("no R1 firmware supplied"));
        }
        if let Some(g2) = self.g2.as_ref() {
            return g2.frame_4bpp();
        }
        let mut canvas = crate::render::LensCanvas::default();
        canvas.draw_text(14, 14, "G2 firmware not supplied", 15, 2, None);
        Ok(canvas.to_4bpp())
    }

    fn boot_progress(&self) -> Option<super::BootProgress> {
        self.g2.as_ref().map(|g2| g2.boot.clone())
    }

    fn frame_seq(&self, device: &str) -> Result<u64> {
        let d = device.to_ascii_lowercase();
        match self.g2.as_ref() {
            Some(g2) if !(d.starts_with("r1") || d == "ring") => g2.frame_seq(),
            _ => Err(EmulatorError::BackendUnavailable(format!(
                "{device} has no firmware framebuffer"
            ))),
        }
    }

    fn check_alive(&self) -> Result<()> {
        let dead = |device: &str, err: EmulatorError| {
            EmulatorError::backend(format!("the {device} Renode does not answer: {err}"))
        };
        if let Some(g2) = &self.g2 {
            g2.check_alive().map_err(|err| dead("G2", err))?;
        }
        if let Some(r1) = &self.r1 {
            r1.check_alive().map_err(|err| dead("R1", err))?;
        }
        Ok(())
    }

    fn get_file(&self, path: &str) -> Option<Vec<u8>> {
        if let Some(g2) = self.g2.as_ref()
            && let Some(data) = g2.get_file(path)
        {
            return Some(data);
        }
        if let Some(r1) = self.r1.as_ref()
            && let Some(data) = r1.get_file(path)
        {
            return Some(data);
        }
        None
    }

    fn list_files(&self) -> Vec<String> {
        let mut out = Vec::new();
        if let Some(g2) = self.g2.as_ref() {
            out.extend(g2.list_files());
        }
        if let Some(r1) = self.r1.as_ref() {
            out.extend(r1.list_files());
        }
        out
    }
}

impl Drop for RenodeBackend {
    fn drop(&mut self) {
        self.stop();
        if self.owns_run_dir {
            let _ = std::fs::remove_dir_all(&self.run_dir);
        }
    }
}

// Keep config path helper used by adapters and future CLI diagnostics.
#[allow(dead_code)]
pub fn assets_g2_dir() -> PathBuf {
    assets_root().join("g2")
}

#[allow(dead_code)]
pub fn assets_r1_dir() -> PathBuf {
    assets_root().join("r1")
}

#[allow(dead_code)]
pub fn default_run_root(_config: &EmulatorConfig) -> PathBuf {
    std::env::temp_dir()
}

#[cfg(test)]
mod tests {
    use super::StorageLock;

    #[test]
    fn a_relative_assets_dir_resolves_against_the_working_directory() {
        let cwd = crate::util::create_private_temp_dir("even-assets-cwd").unwrap();
        std::fs::create_dir_all(cwd.join("models/r1")).unwrap();
        let real = cwd.canonicalize().unwrap().join("models");
        assert_eq!(super::resolve_assets_dir("models".as_ref(), &cwd), real);
        assert_eq!(super::resolve_assets_dir("./models/".as_ref(), &cwd), real);
        // A missing directory keeps its absolute path, so the missing-asset error names it.
        assert_eq!(
            super::resolve_assets_dir("absent".as_ref(), &cwd),
            cwd.join("absent")
        );
        assert_eq!(super::resolve_assets_dir(real.as_os_str(), &cwd), real);
        let _ = std::fs::remove_dir_all(&cwd);
    }

    #[test]
    fn stale_run_dirs_of_dead_processes_are_removed_and_live_ones_kept() {
        let root = crate::util::create_private_temp_dir("even-stale-sweep-test").unwrap();
        // Above every pid the kernel hands out. Spawning a child here instead would let it
        // inherit the storage lock test's descriptor and hold that lock past its drop.
        let dead_pid = 99_999_999;
        assert!(!super::process::pid_alive(dead_pid));
        let stale = root.join(format!("even-renode-{dead_pid}-1-1"));
        let live = root.join(format!("even-renode-{}-1-1", std::process::id()));
        let foreign = root.join("even-renode-notapid");
        let other = root.join(format!("even-emulator-scenarios-{dead_pid}-1-1"));
        for dir in [&stale, &live, &foreign, &other] {
            std::fs::create_dir_all(dir.join("g2")).unwrap();
        }
        super::remove_stale_run_dirs(&root);
        assert!(!stale.exists(), "dead creator's run dir should be removed");
        assert!(live.exists(), "a live session's run dir must be kept");
        assert!(
            foreign.exists() && other.exists(),
            "unrelated dirs are untouched"
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn storage_lock_is_exclusive_and_released_on_drop() {
        let dir = crate::util::create_private_temp_dir("even-storage-lock-test").unwrap();
        let first = StorageLock::acquire(&dir).expect("first lock");
        assert!(StorageLock::acquire(&dir).is_err());
        drop(first);
        assert!(dir.join(".even-emulator.lock").is_file());
        let second = StorageLock::acquire(&dir).expect("lock after release");
        drop(second);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn monitor_arguments_reject_command_breakout() {
        assert!(super::monitor_hex_arg("00\"\nquit", "hex").is_err());
        assert!(super::monitor_hex_arg("zz", "hex").is_err());
        assert_eq!(super::monitor_hex_arg("0x0A0b", "hex").unwrap(), "0a0b");
        assert!(super::monitor_quoted_text("AT^TEMP\"\nquit", "at").is_err());
        assert_eq!(
            super::monitor_quoted_text("AT^TEMP", "at").unwrap(),
            "AT^TEMP"
        );
    }
}
