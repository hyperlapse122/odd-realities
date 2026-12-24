//! Raw-GATT WebSocket bridge over one [`EmulatorSession`], as specified in
//! `apps/emulator/docs/gatt-bridge.md`. A phone or test client scans, connects, subscribes and
//! writes raw GATT; the bridge routes writes to `send_wire` and turns `wire_out` events into
//! notifications.
//!
//! The bridge can run inside another process. It owns its network threads but not the session:
//! [`Clock::Bridge`] lets it advance the session itself, [`Clock::Host`] leaves time to a host
//! that already runs it and calls [`Bridge::service`] after each step.

mod auth;
pub mod gatt;
mod mdns;
pub mod protocol;
mod server;
mod state;

pub use auth::{generate_token, pairing_code, validate_token};
pub use gatt::ServiceSupport;
pub use mdns::SERVICE_TYPE;
pub use server::{Bind, MAX_WS_PAYLOAD_BYTES};
pub use state::{CommandRecord, EmulatorMetadata};

use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};
use server::Shared;
use std::net::IpAddr;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

pub const DEFAULT_PORT: u16 = 47811;
const CLOSE_GRACE: Duration = Duration::from_millis(200);

#[derive(Debug, thiserror::Error)]
pub enum BridgeError {
    #[error("{0}")]
    InvalidConfig(String),
    #[error("emulator: {0}")]
    Emulator(String),
    #[error("could not listen: {0}")]
    Listen(#[from] std::io::Error),
}

/// Who moves the emulator's logical clock.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Clock {
    /// Every `interval` the bridge advances the session by `step_ms`, then services connections.
    /// A step that took longer is made up for by the next one, so the devices keep to wall time
    /// as far as the host can run them.
    Bridge { interval: Duration, step_ms: u32 },
    /// The host advances the session and calls [`Bridge::service`]; the bridge runs no timer.
    Host,
}

#[derive(Clone, Debug)]
pub struct BridgeConfig {
    pub bind: Bind,
    /// `None` tries [`DEFAULT_PORT`] and falls back to an ephemeral port; `Some(0)` is ephemeral.
    pub port: Option<u16>,
    /// `None` generates a per-run token.
    pub token: Option<String>,
    pub clock: Clock,
    pub strict_notification_mtu: bool,
    pub max_write_queue: usize,
    pub event_page_size: usize,
    /// `None` reads the session's capabilities.
    pub service_support: Option<ServiceSupport>,
}

impl Default for BridgeConfig {
    fn default() -> Self {
        Self {
            bind: Bind::Loopback,
            port: None,
            token: None,
            clock: Clock::Bridge {
                interval: Duration::from_millis(10),
                step_ms: 10,
            },
            strict_notification_mtu: false,
            max_write_queue: 64,
            event_page_size: 500,
            service_support: None,
        }
    }
}

fn check_range(name: &str, value: u64, min: u64, max: u64) -> Result<(), BridgeError> {
    if (min..=max).contains(&value) {
        Ok(())
    } else {
        Err(BridgeError::InvalidConfig(format!(
            "{name} must be an integer in {min}..{max}"
        )))
    }
}

impl BridgeConfig {
    fn validate(&self) -> Result<(), BridgeError> {
        if let Clock::Bridge { interval, step_ms } = self.clock {
            check_range("pumpIntervalMs", interval.as_millis() as u64, 1, 1000)?;
            check_range("pumpStepMs", u64::from(step_ms), 1, 1000)?;
        }
        check_range("maxWriteQueue", self.max_write_queue as u64, 1, 1024)?;
        check_range("eventPageSize", self.event_page_size as u64, 1, 2000)?;
        if let Some(token) = &self.token {
            auth::validate_token(token).map_err(BridgeError::InvalidConfig)?;
        }
        Ok(())
    }
}

/// What a client needs to reach the bridge. `url` is the loopback address; in LAN mode
/// `lan_urls` lists this host's addresses that a phone can use.
#[derive(Clone, Debug)]
pub struct Startup {
    pub url: String,
    pub port: u16,
    pub token: String,
    pub pairing_code: String,
    pub bind: Bind,
    pub lan_urls: Vec<String>,
    pub mdns_instance: Option<String>,
    pub emulator: EmulatorMetadata,
}

impl Startup {
    pub fn to_json(&self) -> Value {
        let mut value = json!({
            "url": self.url,
            "token": self.token,
            "pairingCode": self.pairing_code,
            "port": self.port,
            "bind": match self.bind { Bind::Loopback => "loopback", Bind::Lan => "lan" },
            "emulator": self.emulator.to_json(),
        });
        if self.bind == Bind::Lan {
            value["lanUrls"] = json!(self.lan_urls);
            value["mdns"] = json!({"type": SERVICE_TYPE, "instance": self.mdns_instance});
        }
        value
    }
}

pub struct Bridge {
    shared: Arc<Shared>,
    startup: Startup,
    runtime: Option<tokio::runtime::Runtime>,
    stop_accept: tokio::sync::watch::Sender<bool>,
    pump: Option<(Arc<AtomicBool>, JoinHandle<()>)>,
    advertisement: Option<mdns::Advertisement>,
}

fn lan_urls(port: u16) -> Vec<String> {
    server::lan_addresses()
        .into_iter()
        .filter(IpAddr::is_ipv4)
        .map(|ip| format!("ws://{ip}:{port}/"))
        .collect()
}

fn bind(bind: Bind, port: Option<u16>) -> std::io::Result<Vec<std::net::TcpListener>> {
    match port {
        Some(port) => server::bind_listeners(bind, port),
        None => match server::bind_listeners(bind, DEFAULT_PORT) {
            Err(err) if err.kind() == std::io::ErrorKind::AddrInUse => {
                server::bind_listeners(bind, 0)
            }
            other => other,
        },
    }
}

impl Bridge {
    pub fn start(session: Arc<EmulatorSession>, config: BridgeConfig) -> Result<Self, BridgeError> {
        config.validate()?;
        let support = config
            .service_support
            .unwrap_or_else(|| state::read_service_support(&session));
        let limits = state::Limits {
            strict_notification_mtu: config.strict_notification_mtu,
            max_write_queue: config.max_write_queue,
            event_page_size: config.event_page_size,
        };
        let bridge_state = state::BridgeState::new(Arc::clone(&session), support, limits)
            .map_err(BridgeError::Emulator)?;
        let metadata = bridge_state.metadata().clone();
        let credentials =
            auth::Credentials::new(config.token.clone().unwrap_or_else(auth::generate_token));

        let listeners = bind(config.bind, config.port)?;
        let port = listeners[0].local_addr()?.port();
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("even-bridge")
            .enable_all()
            .build()?;
        let startup = Startup {
            url: format!("ws://127.0.0.1:{port}/"),
            port,
            token: credentials.token().to_string(),
            pairing_code: credentials.code().to_string(),
            bind: config.bind,
            lan_urls: if config.bind == Bind::Lan {
                lan_urls(port)
            } else {
                Vec::new()
            },
            mdns_instance: None,
            emulator: metadata.clone(),
        };
        let shared = Arc::new(Shared::new(bridge_state, credentials, config.bind));
        let (stop_accept, stop_rx) = tokio::sync::watch::channel(false);
        for listener in listeners {
            let listener = {
                let _entered = runtime.enter();
                tokio::net::TcpListener::from_std(listener)?
            };
            runtime.spawn(server::accept_loop(
                listener,
                Arc::clone(&shared),
                stop_rx.clone(),
            ));
        }

        let mut bridge = Self {
            shared,
            startup,
            runtime: Some(runtime),
            stop_accept,
            pump: None,
            advertisement: None,
        };
        if let Clock::Bridge { interval, step_ms } = config.clock {
            bridge.pump = Some(spawn_pump(
                session,
                Arc::clone(&bridge.shared),
                interval,
                step_ms,
            ));
        }
        if config.bind == Bind::Lan {
            // A LAN bridge without discovery still works by address, so a responder failure is not fatal.
            match mdns::Advertisement::start(port, &metadata) {
                Ok(advertisement) => {
                    bridge.startup.mdns_instance = Some(advertisement.instance.clone());
                    bridge.advertisement = Some(advertisement);
                }
                Err(err) => eprintln!("even-emulator-bridge: DNS-SD advertisement failed: {err}"),
            }
        }
        Ok(bridge)
    }

    pub fn startup(&self) -> &Startup {
        &self.startup
    }

    /// Delivers pending notifications and runs queued writes. A host that owns the clock calls
    /// it after each advance; with [`Clock::Bridge`] the pump calls it.
    pub fn service(&self) {
        self.shared.service();
    }

    /// Lets a harness drive device time, so neither its own speed nor the clients' changes what
    /// they see: the devices stop at `until_ms` and wherever a client that follows the clock with
    /// `wait_clock` has not caught up. `None` lets them run freely again. Returns the device time
    /// the clients have been told.
    pub fn drive_clock(&self, until_ms: Option<i64>) -> i64 {
        self.shared.state().drive_clock(until_ms)
    }

    /// Device time a host that owns the clock may advance now; `None` when nothing drives it.
    pub fn clock_allowance_ms(&self) -> Option<i64> {
        self.shared.state().clock_allowance_ms()
    }

    /// The newest received non-write client commands, oldest first (at most 5,000).
    pub fn commands(&self) -> Vec<CommandRecord> {
        self.shared.state().commands()
    }

    pub fn client_count(&self) -> usize {
        self.shared.state().client_count()
    }

    /// Stops the pump and discovery, tells every client `bridge_closed`, closes the sockets and
    /// stops listening. The session stays open for its owner. Safe to call more than once.
    pub fn close(&mut self) {
        let _ = self.stop_accept.send(true);
        if let Some((stop, handle)) = self.pump.take() {
            stop.store(true, Ordering::SeqCst);
            let _ = handle.join();
        }
        if let Some(advertisement) = self.advertisement.take() {
            advertisement.stop();
        }
        self.shared.state().close();
        let deadline = Instant::now() + CLOSE_GRACE;
        while self.shared.state().client_count() > 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(5));
        }
        if let Some(runtime) = self.runtime.take() {
            // A runtime cannot be shut down from async code, and a host may close the bridge from there.
            let _ =
                std::thread::spawn(move || runtime.shutdown_timeout(Duration::from_millis(100)))
                    .join();
        }
    }
}

impl Drop for Bridge {
    fn drop(&mut self) {
        self.close();
    }
}

/// Intervals one pump step makes up for after a slow one. A step holds the session, and firmware
/// notifications leave only between steps.
const MAX_CATCH_UP_TICKS: u128 = 4;

fn spawn_pump(
    session: Arc<EmulatorSession>,
    shared: Arc<Shared>,
    interval: Duration,
    step_ms: u32,
) -> (Arc<AtomicBool>, JoinHandle<()>) {
    let stop = Arc::new(AtomicBool::new(false));
    let flag = Arc::clone(&stop);
    let handle = std::thread::Builder::new()
        .name("even-bridge-pump".into())
        .spawn(move || {
            let mut last = Instant::now();
            while !flag.load(Ordering::SeqCst) {
                // The sleep also leaves the session to its other callers.
                let due = interval.saturating_sub(last.elapsed());
                std::thread::sleep(due.max(Duration::from_millis(1)));
                let ticks = (last.elapsed().as_nanos() / interval.as_nanos())
                    .clamp(1, MAX_CATCH_UP_TICKS) as i64;
                let step = ticks * i64::from(step_ms);
                let allowed = shared.state().clock_allowance_ms();
                let step = allowed.map_or(step, |allowed| step.min(allowed));
                if step > 0 {
                    last = Instant::now();
                }
                if step > 0
                    && let Err(err) = session.advance(step)
                {
                    shared
                        .state()
                        .fail_pump(&format!("{}: {}", err.kind(), err));
                    return;
                }
                if shared.state().is_pump_failed() {
                    return;
                }
                shared.service();
            }
        })
        .expect("spawn bridge pump thread");
    (stop, handle)
}

#[cfg(test)]
#[path = "../../even-emulator-core/tests/common/mod.rs"]
mod common;

/// The booted ring behind the bridge in the unit tests, or `None` to skip them.
#[cfg(test)]
fn test_ring() -> Option<std::sync::Arc<EmulatorSession>> {
    static RING: std::sync::OnceLock<Option<std::sync::Arc<EmulatorSession>>> =
        std::sync::OnceLock::new();
    RING.get_or_init(|| {
        common::r1_config("bridge unit tests")
            .map(|config| std::sync::Arc::new(common::started(config)))
    })
    .clone()
}
