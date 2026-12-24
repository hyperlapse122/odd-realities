//! Peer, connection and subscription state of the bridge. Client commands and event delivery run
//! under one lock. Calls into the emulator run outside it, one service pass at a time, so a write
//! that keeps the firmware busy does not hold up commands that need no device time.

use crate::gatt::{self, DEFAULT_MTU, PeerId, R1Mode, Service, ServiceSupport, WriteRoute};
use crate::protocol::{
    self, ClientCommand, Command, ConnectionRef, ErrorCode, RequestId, error_message, response,
};
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use tokio::sync::Notify;
use tokio::sync::mpsc::Sender;
use tokio::sync::mpsc::error::TrySendError;

pub type ClientId = u64;

pub enum Outbound {
    Text(String),
    Close,
}

/// A client's bounded outbound queue. When it fills, the client is not reading, so `overflow`
/// tells its socket task to drop it.
pub struct ClientLink {
    sender: Sender<Outbound>,
    overflow: Arc<Notify>,
}

impl ClientLink {
    pub fn new(sender: Sender<Outbound>, overflow: Arc<Notify>) -> Self {
        Self { sender, overflow }
    }

    fn push(&self, message: Outbound) {
        if let Err(TrySendError::Full(_)) = self.sender.try_send(message) {
            self.overflow.notify_one();
        }
    }
}

const MAX_COMMAND_RECORDS: usize = 5_000;
pub const MAX_EVENT_PAGES_PER_SERVICE: usize = 10_000;
const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct EmulatorMetadata {
    pub backend: String,
    pub executes_firmware: bool,
    pub dual_g2: bool,
}

impl EmulatorMetadata {
    pub fn to_json(&self) -> Value {
        let mut metadata =
            json!({"backend": self.backend, "executesFirmware": self.executes_firmware});
        if self.dual_g2 {
            metadata["g2LeftMic"] = json!(true);
        }
        metadata
    }
}

/// A received client command other than `write` (writes are already `wire_in` events), recorded
/// before it is handled so a rejected command is listed too.
#[derive(Clone, Debug)]
pub struct CommandRecord {
    pub index: u64,
    pub event_seq: u64,
    pub kind: &'static str,
    pub peer: Option<PeerId>,
    pub characteristic: Option<&'static str>,
    pub enable: Option<bool>,
}

impl CommandRecord {
    pub fn to_json(&self) -> Value {
        json!({
            "index": self.index,
            "eventSeq": self.event_seq,
            "type": self.kind,
            "peer": self.peer.map(PeerId::as_str),
            "characteristic": self.characteristic,
            "enable": self.enable,
        })
    }
}

struct WriteTask {
    ticket: u64,
    request_id: RequestId,
    owner: ClientId,
    characteristic: &'static str,
    data: Vec<u8>,
    with_response: bool,
    route: WriteRoute,
}

struct Connection {
    id: String,
    peer: PeerId,
    generation: u32,
    owner: ClientId,
    start_seq: u64,
    /// What service discovery returned when this connection opened.
    services: Vec<Service>,
    subscriptions: HashSet<&'static str>,
    queue: VecDeque<WriteTask>,
    mtu: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DisconnectReason {
    Requested,
    Replaced,
    PeerDisconnected,
    SocketClosed,
    BridgeClosed,
    Error,
}

impl DisconnectReason {
    fn as_str(self) -> &'static str {
        match self {
            Self::Requested => "requested",
            Self::Replaced => "replaced",
            Self::PeerDisconnected => "peer_disconnected",
            Self::SocketClosed => "socket_closed",
            Self::BridgeClosed => "bridge_closed",
            Self::Error => "error",
        }
    }
}

/// A write taken off its connection's queue, running on the emulator without the state lock.
pub struct InFlightWrite {
    connection_id: String,
    task: WriteTask,
}

impl InFlightWrite {
    /// Sends the bytes to the emulator. Call it without holding the bridge state lock.
    pub fn run(&self, session: &EmulatorSession) -> Result<(), String> {
        let route = self.task.route;
        session
            .write_wire(route.device, route.channel, &self.task.data)
            .map_err(|err| emulator_error_text(&err))
    }
}

/// A phone connection that closed, which the firmware has not heard of yet.
pub struct EndedLink {
    device: &'static str,
    payload: Value,
}

impl EndedLink {
    /// Tells the firmware. Call it without holding the bridge state lock.
    pub fn run(self, session: &EmulatorSession) -> Result<(), String> {
        session
            .inject(self.device, "phone_disconnected", self.payload)
            .map(drop)
            .map_err(|err| emulator_error_text(&err))
    }
}

pub struct Limits {
    pub strict_notification_mtu: bool,
    pub max_write_queue: usize,
    pub event_page_size: usize,
}

/// How far one client lets the devices run, and the `wait_clock` it is owed an answer to.
struct ClockWait {
    until_ms: i64,
    request: Option<RequestId>,
}

/// Device time as the bridge's clients see it: it starts at 0 and never goes back, also when the
/// emulator resets.
#[derive(Default)]
struct ClientClock {
    now_ms: i64,
    /// `EmulatorSession::time_ms` at the last reading.
    session_ms: i64,
    waits: HashMap<ClientId, ClockWait>,
    /// Set by a harness that drives the clock: the devices stop here, and at the `until_ms` of
    /// every client that follows the clock.
    driven_until_ms: Option<i64>,
}

impl ClientClock {
    fn read(&mut self, session_ms: i64) {
        self.now_ms += if session_ms < self.session_ms {
            session_ms
        } else {
            session_ms - self.session_ms
        };
        self.session_ms = session_ms;
    }

    fn allowance_ms(&self) -> Option<i64> {
        let limit = self.waits.values().map(|wait| wait.until_ms);
        let limit = limit.fold(self.driven_until_ms?, i64::min);
        Some((limit - self.now_ms).max(0))
    }
}

pub struct BridgeState {
    session: Arc<EmulatorSession>,
    metadata: EmulatorMetadata,
    support: ServiceSupport,
    limits: Limits,
    clients: HashMap<ClientId, ClientLink>,
    connections: Vec<Connection>,
    ended_links: VecDeque<EndedLink>,
    generations: [u32; 3],
    records: VecDeque<CommandRecord>,
    command_count: u64,
    next_ticket: u64,
    event_cursor: u64,
    r1_mode: R1Mode,
    /// Why the bridge's own clock stopped; once set, nothing reaches the emulator again.
    pump_failure: Option<String>,
    clock: ClientClock,
    closed: bool,
}

pub fn read_metadata(session: &EmulatorSession) -> Result<EmulatorMetadata, String> {
    let status = session.status();
    let backend = status
        .get("backend")
        .and_then(Value::as_str)
        .filter(|b| !b.is_empty());
    let Some(backend) = backend else {
        return Err("emulator status is missing backend".into());
    };
    let Some(executes_firmware) = status.get("executes_firmware").and_then(Value::as_bool) else {
        return Err("emulator status is missing executes_firmware".into());
    };
    let config = session.config();
    Ok(EmulatorMetadata {
        backend: backend.to_string(),
        executes_firmware,
        dual_g2: backend == "renode"
            && config.g2_dual_firmware
            && config.resolve_firmware().has_g2(),
    })
}

pub fn read_service_support(session: &EmulatorSession) -> ServiceSupport {
    let capabilities = session.capabilities();
    let flag = |name: &str| capabilities.get(name).and_then(Value::as_bool) == Some(true);
    ServiceSupport {
        g2_ota: flag("ota"),
        r1_dfu: flag("dfu"),
    }
}

/// The mode R1 runs in now, so a bridge started after a buttonless entry does not assume the application.
fn read_r1_mode(session: &EmulatorSession) -> R1Mode {
    let mode = session
        .snapshot()
        .pointer("/r1/dfu/mode")
        .and_then(Value::as_str)
        .map(str::to_owned);
    if mode.as_deref() == Some("bootloader") {
        R1Mode::Bootloader
    } else {
        R1Mode::Application
    }
}

/// R1 resets into the DFU bootloader, or reboots out of it, dropping every link.
fn r1_mode_change(event: &Value) -> Option<R1Mode> {
    if event.get("device").and_then(Value::as_str) != Some("r1")
        || event.get("channel").and_then(Value::as_str) != Some("dfu")
    {
        return None;
    }
    match event.get("kind").and_then(Value::as_str)? {
        "dfu_mode" if event.pointer("/data/mode").and_then(Value::as_str) == Some("bootloader") => {
            Some(R1Mode::Bootloader)
        }
        "reboot" => Some(R1Mode::Application),
        _ => None,
    }
}

fn decode_wire_hex(hex: &str) -> Option<Vec<u8>> {
    if !hex.len().is_multiple_of(2) || !hex.is_ascii() {
        return None;
    }
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).ok())
        .collect()
}

fn current_event_seq(session: &EmulatorSession) -> u64 {
    // events_since moves backend events into the log first; last_event_seq alone would miss them.
    session.events_since(session.last_event_seq(), None, 1);
    session.last_event_seq()
}

fn emulator_error_text(err: &even_emulator_core::errors::EmulatorError) -> String {
    format!("{}: {}", err.kind(), err)
}

impl BridgeState {
    pub fn new(
        session: Arc<EmulatorSession>,
        support: ServiceSupport,
        limits: Limits,
    ) -> Result<Self, String> {
        let metadata = read_metadata(&session)?;
        let event_cursor = current_event_seq(&session);
        let r1_mode = read_r1_mode(&session);
        let clock = ClientClock {
            session_ms: session.time_ms(),
            ..ClientClock::default()
        };
        Ok(Self {
            session,
            metadata,
            support,
            limits,
            clients: HashMap::new(),
            connections: Vec::new(),
            ended_links: VecDeque::new(),
            generations: [0; 3],
            records: VecDeque::new(),
            command_count: 0,
            next_ticket: 0,
            event_cursor,
            r1_mode,
            pump_failure: None,
            clock,
            closed: false,
        })
    }

    pub fn metadata(&self) -> &EmulatorMetadata {
        &self.metadata
    }

    pub fn is_closed(&self) -> bool {
        self.closed
    }

    pub fn client_count(&self) -> usize {
        self.clients.len()
    }

    pub fn commands(&self) -> Vec<CommandRecord> {
        self.records.iter().cloned().collect()
    }

    pub fn attach_client(&mut self, client: ClientId, link: ClientLink) {
        self.clients.insert(client, link);
    }

    pub fn detach_client(&mut self, client: ClientId) {
        self.clients.remove(&client);
        self.clock.waits.remove(&client);
        let owned: Vec<usize> = (0..self.connections.len())
            .filter(|&i| self.connections[i].owner == client)
            .collect();
        for index in owned.into_iter().rev() {
            self.close_connection(index, DisconnectReason::SocketClosed, false);
        }
    }

    fn send(&self, client: ClientId, message: Value) {
        if let Some(link) = self.clients.get(&client) {
            link.push(Outbound::Text(message.to_string()));
        }
    }

    pub fn send_error(
        &self,
        client: ClientId,
        request_id: Option<&RequestId>,
        code: ErrorCode,
        message: &str,
    ) {
        self.send(client, error_message(request_id, code, message));
    }

    pub fn handle_text(&mut self, client: ClientId, text: &str) {
        if self.closed {
            return;
        }
        match protocol::parse_client_text(text) {
            Ok(command) => self.handle_command(client, command),
            Err(failure) => self.send_error(
                client,
                failure.request_id.as_ref(),
                failure.code,
                &failure.message,
            ),
        }
    }

    fn handle_command(&mut self, client: ClientId, command: ClientCommand) {
        self.record(&command.command);
        let id = &command.request_id;
        match command.command {
            Command::ScanStart => self.scan_start(client, id),
            Command::ScanStop => self.send(client, response("scan_stop", id, json!({"scanning": false}))),
            Command::Connect { peer } => self.connect(client, id, peer),
            Command::Disconnect { connection } => self.with_connection(client, id, &connection, |state, index| {
                state.send(client, response("disconnect", id, json!({"connectionId": connection.id, "disconnected": true})));
                state.close_connection(index, DisconnectReason::Requested, true);
            }),
            Command::Subscribe { connection, characteristic, enable } => self.subscribe(client, id, &connection, characteristic, enable),
            Command::Read { connection, characteristic } => self.with_connection(client, id, &connection, |state, index| {
                let Some(resolved) = state.exposed(index, characteristic) else {
                    state.not_available(client, id, index, characteristic);
                    return;
                };
                if resolved.uuid != gatt::uuid::DEVICE_NAME {
                    state.send_error(client, Some(id), ErrorCode::CharacteristicNotReadable, "characteristic is not readable");
                    return;
                }
                let data = state.connections[index].peer.name().as_bytes();
                state.send(client, response("read", id, json!({
                    "connectionId": connection.id,
                    "characteristic": characteristic,
                    "data": protocol::encode_base64(data),
                })));
            }),
            Command::Write { connection, characteristic, data, ota_frame_size, with_response } => {
                self.write(client, id, &connection, characteristic, data, ota_frame_size, with_response)
            }
            Command::RequestMtu { connection, mtu } => self.with_connection(client, id, &connection, |state, index| {
                let previous = std::mem::replace(&mut state.connections[index].mtu, mtu);
                state.send(client, response("request_mtu", id, json!({"connectionId": connection.id, "mtu": mtu, "previousMtu": previous})));
            }),
            Command::WaitClock { until_ms } => {
                self.clock.waits.insert(client, ClockWait { until_ms, request: Some(id.clone()) });
            }
        }
    }

    fn record(&mut self, command: &Command) {
        if matches!(command, Command::Write { .. } | Command::WaitClock { .. }) {
            return;
        }
        let peer = match command {
            Command::Connect { peer } => Some(*peer),
            other => other
                .connection()
                .and_then(|c| self.connection_index(&c.id))
                .map(|i| self.connections[i].peer),
        };
        let (characteristic, enable) = match command {
            Command::Subscribe {
                characteristic,
                enable,
                ..
            } => (Some(*characteristic), Some(*enable)),
            Command::Read { characteristic, .. } => (Some(*characteristic), None),
            _ => (None, None),
        };
        self.records.push_back(CommandRecord {
            index: self.command_count,
            event_seq: self.session.last_event_seq(),
            kind: command.name(),
            peer,
            characteristic,
            enable,
        });
        self.command_count += 1;
        if self.records.len() > MAX_COMMAND_RECORDS {
            self.records.pop_front();
        }
    }

    fn advertisements(&self) -> Vec<Value> {
        PeerId::ALL
            .iter()
            .map(|&peer| {
                let services = gatt::peer_services(peer, self.r1_mode, self.support);
                json!({
                    "peer": peer.as_str(),
                    "name": peer.name(),
                    "address": peer.address(),
                    "connectable": true,
                    "serviceUuids": services.iter().filter(|s| s.uuid != gatt::uuid::GAP_SERVICE).map(|s| s.uuid).collect::<Vec<_>>(),
                    "emulator": self.metadata.to_json(),
                })
            })
            .collect()
    }

    fn scan_start(&self, client: ClientId, id: &RequestId) {
        let advertisements = self.advertisements();
        self.send(
            client,
            response(
                "scan_start",
                id,
                json!({"scanning": true, "advertisements": advertisements}),
            ),
        );
        for advertisement in advertisements {
            self.send(
                client,
                json!({"type": "advertisement", "advertisement": advertisement}),
            );
        }
    }

    fn connect(&mut self, client: ClientId, id: &RequestId, peer: PeerId) {
        if let Some(failure) = &self.pump_failure {
            return self.send_error(client, Some(id), ErrorCode::EmulatorError, failure);
        }
        if let Some(previous) = self.connections.iter().position(|c| c.peer == peer) {
            self.close_connection(previous, DisconnectReason::Replaced, true);
        }
        let generation = self.generations[peer.index()] + 1;
        if generation > gatt::MAX_GENERATION {
            let message = format!(
                "connection generation {generation} for {} is out of range",
                peer.as_str()
            );
            return self.send_error(client, Some(id), ErrorCode::InternalError, &message);
        }
        self.generations[peer.index()] = generation;
        let services = gatt::peer_services(peer, self.r1_mode, self.support);
        let connection_id = gatt::connection_id(peer, generation);
        let mut info = json!({
            "connectionId": connection_id,
            "peer": peer.as_str(),
            "generation": generation,
            "mtu": DEFAULT_MTU,
            "name": peer.name(),
            "address": peer.address(),
            "services": gatt::describe_services(&services),
            "emulator": self.metadata.to_json(),
        });
        if self.metadata.backend == "renode" && self.support.g2_ota && peer != PeerId::R1 {
            info["otaBlock"] = json!(true);
        }
        self.connections.push(Connection {
            id: connection_id,
            peer,
            generation,
            owner: client,
            start_seq: self.session.last_event_seq(),
            services,
            subscriptions: HashSet::new(),
            queue: VecDeque::new(),
            mtu: DEFAULT_MTU,
        });
        self.send(client, response("connect", id, info));
    }

    fn connection_index(&self, connection_id: &str) -> Option<usize> {
        self.connections.iter().position(|c| c.id == connection_id)
    }

    /// Runs `action` on the caller's open connection, or answers with why it is not usable.
    fn with_connection(
        &mut self,
        client: ClientId,
        id: &RequestId,
        connection: &ConnectionRef,
        action: impl FnOnce(&mut Self, usize),
    ) {
        match self.connection_index(&connection.id) {
            Some(index) if self.connections[index].owner == client => action(self, index),
            Some(_) => self.send_error(
                client,
                Some(id),
                ErrorCode::UnknownConnection,
                &format!("unknown connection {}", connection.id),
            ),
            None if connection.generation <= self.generations[connection.peer.index()] => self
                .send_error(
                    client,
                    Some(id),
                    ErrorCode::StaleConnection,
                    &format!("connection {} has been closed or replaced", connection.id),
                ),
            None => self.send_error(
                client,
                Some(id),
                ErrorCode::UnknownConnection,
                &format!("unknown connection {}", connection.id),
            ),
        }
    }

    /// The characteristic if this connection's discovery returned it.
    fn exposed(&self, index: usize, uuid: &str) -> Option<gatt::Characteristic> {
        let connection = &self.connections[index];
        let resolved = gatt::resolve_peer_characteristic(connection.peer, uuid)?;
        let exposed = connection.services.iter().any(|service| {
            service.uuid == resolved.service
                && service
                    .characteristics
                    .iter()
                    .any(|c| c.uuid == resolved.characteristic.uuid)
        });
        exposed.then_some(resolved.characteristic)
    }

    fn not_available(&self, client: ClientId, id: &RequestId, index: usize, uuid: &str) {
        let peer = self.connections[index].peer.as_str();
        self.send_error(
            client,
            Some(id),
            ErrorCode::CharacteristicNotAvailable,
            &format!("characteristic {uuid} is not available on {peer}"),
        );
    }

    fn subscribe(
        &mut self,
        client: ClientId,
        id: &RequestId,
        connection: &ConnectionRef,
        uuid: &'static str,
        enable: bool,
    ) {
        self.with_connection(client, id, connection, |state, index| {
            let Some(characteristic) = state.exposed(index, uuid) else {
                return state.not_available(client, id, index, uuid);
            };
            if !characteristic.properties.notify {
                return state.send_error(
                    client,
                    Some(id),
                    ErrorCode::CharacteristicNotNotifiable,
                    &format!("characteristic {} does not support notifications", characteristic.uuid),
                );
            }
            let subscriptions = &mut state.connections[index].subscriptions;
            if enable {
                subscriptions.insert(characteristic.uuid);
            } else {
                subscriptions.remove(characteristic.uuid);
            }
            state.send(
                client,
                response("subscribe", id, json!({"connectionId": connection.id, "characteristic": characteristic.uuid, "subscribed": enable})),
            );
        })
    }

    fn write(
        &mut self,
        client: ClientId,
        id: &RequestId,
        connection: &ConnectionRef,
        uuid: &'static str,
        data: Vec<u8>,
        ota_frame_size: Option<usize>,
        with_response: bool,
    ) {
        let max_queue = self.limits.max_write_queue;
        self.with_connection(client, id, connection, |state, index| {
            let Some(characteristic) = state.exposed(index, uuid) else {
                return state.not_available(client, id, index, uuid);
            };
            let fail = |code, message: String| state.send_error(client, Some(id), code, &message);
            if !characteristic.properties.supports_write(with_response) {
                return fail(ErrorCode::WriteTypeNotSupported, protocol::write_type_message(characteristic.uuid, with_response));
            }
            let target = &state.connections[index];
            if characteristic.uuid == gatt::uuid::R1_DFU_BUTTONLESS && !target.subscriptions.contains(gatt::uuid::R1_DFU_BUTTONLESS) {
                // Nordic ble_dfu answers a buttonless write without indications enabled with ATT 0xFD.
                return fail(
                    ErrorCode::AttError,
                    "ATT error 0xFD (CCCD improperly configured): enable buttonless indications before writing".into(),
                );
            }
            let Some(route) = characteristic.write_route else {
                return fail(ErrorCode::CharacteristicNotWritable, format!("characteristic {} has no write route", characteristic.uuid));
            };
            let payload_limit = (target.mtu - gatt::ATT_HEADER_BYTES) as usize;
            if ota_frame_size.is_some() && state.metadata.backend != "renode" {
                return fail(ErrorCode::InvalidMessage, "OTA batch requires Renode".into());
            }
            let frame_size = ota_frame_size.unwrap_or(data.len());
            if frame_size > payload_limit {
                return fail(
                    ErrorCode::MtuExceeded,
                    format!("write of {} bytes exceeds ATT MTU {} payload limit {payload_limit}", frame_size, target.mtu),
                );
            }
            if target.queue.len() >= max_queue {
                return fail(ErrorCode::QueueOverflow, format!("write queue for {} is full ({max_queue})", target.id));
            }
            let ticket = state.next_ticket;
            state.next_ticket += 1;
            state.connections[index].queue.push_back(WriteTask {
                ticket,
                request_id: id.clone(),
                owner: client,
                characteristic: characteristic.uuid,
                data,
                with_response,
                route,
            });
        })
    }

    fn close_connection(&mut self, index: usize, reason: DisconnectReason, notify: bool) {
        let connection = self.connections.remove(index);
        // The other reasons mean that the device ended the link or that the emulator is gone.
        if matches!(
            reason,
            DisconnectReason::Requested
                | DisconnectReason::Replaced
                | DisconnectReason::SocketClosed
        ) {
            self.end_link(connection.peer);
        }
        if !notify {
            return;
        }
        for task in &connection.queue {
            self.send_error(
                task.owner,
                Some(&task.request_id),
                ErrorCode::ConnectionClosed,
                &format!("connection {} closed before write completed", connection.id),
            );
        }
        self.send(
            connection.owner,
            json!({
                "type": "disconnected",
                "connectionId": connection.id,
                "peer": connection.peer.as_str(),
                "generation": connection.generation,
                "reason": reason.as_str(),
            }),
        );
    }

    /// The phone holds the pair of lenses as one link until it connects to each: the last lens
    /// connection to close ends both.
    fn end_link(&mut self, peer: PeerId) {
        let (device, payload) = match peer {
            PeerId::R1 => ("r1", json!({})),
            lens if self.connections.iter().any(|c| c.peer != PeerId::R1) => {
                ("g2", json!({"lens": lens.as_str()}))
            }
            _ => ("g2", json!({})),
        };
        self.ended_links.push_back(EndedLink { device, payload });
    }

    /// Takes the oldest closed connection the firmware has not heard of.
    pub fn take_ended_link(&mut self) -> Option<EndedLink> {
        if !self.is_serviceable() {
            return None;
        }
        self.ended_links.pop_front()
    }

    fn close_all(&mut self, reason: DisconnectReason) {
        while !self.connections.is_empty() {
            self.close_connection(0, reason, true);
        }
    }

    /// Reads the devices' clock and answers every `wait_clock` it has reached. Call it with the
    /// session time read before the events were delivered, so a client has them all by then.
    pub fn answer_clock(&mut self, session_ms: i64) {
        self.clock.read(session_ms);
        let now_ms = self.clock.now_ms;
        let mut due = Vec::new();
        for (&client, wait) in &mut self.clock.waits {
            if wait.until_ms <= now_ms
                && let Some(request) = wait.request.take()
            {
                due.push((client, request));
            }
        }
        for (client, request) in due {
            self.send(
                client,
                response("wait_clock", &request, json!({"timeMs": now_ms})),
            );
        }
    }

    /// Stops the devices at `until_ms` and wherever a client that follows the clock has not caught
    /// up. `None` lets them run freely again. Returns the clock's reading.
    pub fn drive_clock(&mut self, until_ms: Option<i64>) -> i64 {
        self.clock.driven_until_ms = until_ms;
        self.clock.now_ms
    }

    /// Device time the devices may run now; `None` when nothing drives the clock.
    pub fn clock_allowance_ms(&self) -> Option<i64> {
        self.clock.allowance_ms()
    }

    /// Whether a service pass may still reach the emulator.
    pub fn is_serviceable(&self) -> bool {
        !self.closed && self.pump_failure.is_none()
    }

    pub fn session(&self) -> Arc<EmulatorSession> {
        Arc::clone(&self.session)
    }

    pub fn event_cursor(&self) -> u64 {
        self.event_cursor
    }

    /// Delivers one page of events read after `event_cursor`: new `wire_out` events go to
    /// subscribed connections and R1 mode changes drop R1 links. Returns whether another page
    /// may follow.
    pub fn deliver_events(&mut self, page: &[Value]) -> bool {
        if self.closed {
            return false;
        }
        let mut max_seq = self.event_cursor;
        for event in page {
            let Some(seq) = event.get("seq").and_then(Value::as_u64) else {
                continue;
            };
            max_seq = max_seq.max(seq);
            if seq > self.event_cursor {
                self.dispatch_wire_out(seq, event);
                self.track_r1_mode(event);
                if event.get("device").and_then(Value::as_str) == Some("g2")
                    && matches!(
                        event.get("kind").and_then(Value::as_str),
                        Some("ota_reboot" | "reboot" | "phone_link_down")
                    )
                {
                    while let Some(index) = self
                        .connections
                        .iter()
                        .position(|c| matches!(c.peer, PeerId::G2R | PeerId::G2L))
                    {
                        self.close_connection(index, DisconnectReason::PeerDisconnected, true);
                    }
                }
            }
        }
        if max_seq <= self.event_cursor {
            return false;
        }
        self.event_cursor = max_seq;
        page.len() >= self.limits.event_page_size
    }

    pub fn event_page_size(&self) -> usize {
        self.limits.event_page_size
    }

    /// The ticket the next queued write will get; a service pass runs only writes below it.
    pub fn next_ticket(&self) -> u64 {
        self.next_ticket
    }

    /// Takes the oldest queued write with a ticket below `limit`, to run without the lock.
    pub fn take_write(&mut self, limit: u64) -> Option<InFlightWrite> {
        if !self.is_serviceable() {
            return None;
        }
        let index = (0..self.connections.len())
            .filter(|&i| {
                self.connections[i]
                    .queue
                    .front()
                    .is_some_and(|task| task.ticket < limit)
            })
            .min_by_key(|&i| self.connections[i].queue[0].ticket)?;
        let connection = &mut self.connections[index];
        let task = connection.queue.pop_front()?;
        Some(InFlightWrite {
            connection_id: connection.id.clone(),
            task,
        })
    }

    /// Answers a write that ran. A connection closed while it ran fails it as a queued write would.
    pub fn finish_write(&mut self, write: InFlightWrite, result: Result<(), String>) {
        let InFlightWrite {
            connection_id,
            task,
        } = write;
        if self.closed {
            return;
        }
        if self.connection_index(&connection_id).is_none() {
            return self.send_error(
                task.owner,
                Some(&task.request_id),
                ErrorCode::ConnectionClosed,
                &format!("connection {connection_id} closed before write completed"),
            );
        }
        match result {
            Err(message) => self.send_error(
                task.owner,
                Some(&task.request_id),
                ErrorCode::EmulatorError,
                &message,
            ),
            Ok(()) => self.send(
                task.owner,
                response(
                    "write",
                    &task.request_id,
                    json!({
                        "connectionId": connection_id,
                        "characteristic": task.characteristic,
                        "written": task.data.len(),
                        "withResponse": task.with_response,
                    }),
                ),
            ),
        }
    }

    /// Stops servicing after the emulator failed: every link drops and every client hears why.
    pub fn fail_pump(&mut self, message: &str) {
        if self.pump_failure.is_some() || self.closed {
            return;
        }
        self.pump_failure = Some(message.to_string());
        self.close_all(DisconnectReason::Error);
        for &client in self.clients.keys() {
            self.send_error(client, None, ErrorCode::EmulatorError, message);
        }
    }

    pub fn is_pump_failed(&self) -> bool {
        self.pump_failure.is_some()
    }

    fn track_r1_mode(&mut self, event: &Value) {
        let Some(mode) = r1_mode_change(event) else {
            return;
        };
        self.r1_mode = mode;
        while let Some(index) = self.connections.iter().position(|c| c.peer == PeerId::R1) {
            self.close_connection(index, DisconnectReason::PeerDisconnected, true);
        }
    }

    fn dispatch_wire_out(&self, seq: u64, event: &Value) {
        if event.get("kind").and_then(Value::as_str) != Some("wire_out") {
            return;
        }
        let Some(time_ms) = event
            .get("time_ms")
            .and_then(Value::as_i64)
            .filter(|t| (0..=MAX_SAFE_INTEGER).contains(t))
        else {
            return;
        };
        let data = event.get("data").unwrap_or(&Value::Null);
        let text = |key: &str| data.get(key).and_then(Value::as_str);
        let (Some(peer), Some(service), Some(characteristic), Some(hex)) = (
            text("peer").and_then(PeerId::parse),
            text("service"),
            text("characteristic"),
            text("hex"),
        ) else {
            return;
        };
        let Some(bytes) = decode_wire_hex(hex) else {
            return;
        };
        let Some((service, characteristic)) =
            gatt::resolve_notification(peer, service, characteristic)
        else {
            return;
        };
        let encoded = protocol::encode_base64(&bytes);
        for connection in &self.connections {
            if connection.peer != peer
                || seq <= connection.start_seq
                || !connection.subscriptions.contains(characteristic)
                || (self.limits.strict_notification_mtu
                    && bytes.len() > (connection.mtu - gatt::ATT_HEADER_BYTES) as usize)
            {
                continue;
            }
            self.send(
                connection.owner,
                json!({
                    "type": "notification",
                    "connectionId": connection.id,
                    "peer": peer.as_str(),
                    "generation": connection.generation,
                    "service": service,
                    "characteristic": characteristic,
                    "data": encoded,
                    "length": bytes.len(),
                    "seq": seq,
                    "timeMs": time_ms,
                }),
            );
        }
    }

    /// Closes every connection with `bridge_closed` and asks every client socket to close.
    pub fn close(&mut self) {
        if self.closed {
            return;
        }
        self.close_all(DisconnectReason::BridgeClosed);
        self.closed = true;
        for link in self.clients.values() {
            link.push(Outbound::Close);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text(receiver: &mut tokio::sync::mpsc::Receiver<Outbound>) -> Value {
        match receiver.try_recv().expect("a message for the client") {
            Outbound::Text(text) => serde_json::from_str(&text).unwrap(),
            Outbound::Close => panic!("the client was closed"),
        }
    }

    #[test]
    fn a_g2_reboot_closes_both_lenses_and_keeps_ring() {
        let Some(session) = crate::test_ring() else {
            return;
        };
        let support = read_service_support(&session);
        let limits = Limits {
            strict_notification_mtu: false,
            max_write_queue: 8,
            event_page_size: 64,
        };
        let mut state = BridgeState::new(session, support, limits).unwrap();
        let (sender, mut receiver) = tokio::sync::mpsc::channel(16);
        state.attach_client(1, ClientLink::new(sender, Arc::new(Notify::new())));
        state.handle_text(
            1,
            &json!({"type":"connect", "requestId":"r1", "peer":"r1"}).to_string(),
        );
        text(&mut receiver);
        let mut seq = state.session().last_event_seq();
        for kind in ["ota_reboot", "reboot", "phone_link_down"] {
            for peer in ["g2_r", "g2_l"] {
                state.handle_text(
                    1,
                    &json!({"type":"connect", "requestId":peer, "peer":peer}).to_string(),
                );
                text(&mut receiver);
            }
            seq += 1;
            state.deliver_events(&[
                json!({"seq":seq, "device":"g2", "kind":kind, "channel":"g2_r", "data":{}}),
            ]);
            assert_eq!(text(&mut receiver)["type"], "disconnected", "{kind}");
            assert_eq!(text(&mut receiver)["type"], "disconnected", "{kind}");
            assert_eq!(state.connections.len(), 1);
            assert_eq!(state.connections[0].peer, PeerId::R1);
        }
    }

    /// The order a socket and a host pass can take: the pass takes the write off the queue, the
    /// client disconnects, then the write finishes. The write fails instead of being answered.
    #[test]
    fn a_write_taken_before_its_connection_closes_fails_when_it_finishes() {
        let Some(session) = crate::test_ring() else {
            return;
        };
        let support = read_service_support(&session);
        let limits = Limits {
            strict_notification_mtu: false,
            max_write_queue: 8,
            event_page_size: 64,
        };
        let mut state = BridgeState::new(Arc::clone(&session), support, limits).unwrap();
        let (sender, mut receiver) = tokio::sync::mpsc::channel(16);
        state.attach_client(1, ClientLink::new(sender, Arc::new(Notify::new())));

        state.handle_text(
            1,
            &json!({"type": "connect", "requestId": "c", "peer": "r1"}).to_string(),
        );
        let connection = text(&mut receiver)["result"]["connectionId"]
            .as_str()
            .unwrap()
            .to_string();
        let write = json!({"type": "write", "requestId": "w", "connectionId": connection,
            "characteristic": gatt::uuid::R1_MAIN_WRITE, "data": "AKA/zWVkAWQJAAAACA0Ap1sB",
            "withResponse": false});
        state.handle_text(1, &write.to_string());
        let in_flight = state
            .take_write(state.next_ticket())
            .expect("the queued write");
        let disconnect =
            json!({"type": "disconnect", "requestId": "d", "connectionId": connection});
        state.handle_text(1, &disconnect.to_string());
        let mut answered = Vec::new();
        while let Ok(Outbound::Text(text)) = receiver.try_recv() {
            answered.push(serde_json::from_str::<Value>(&text).unwrap());
        }
        assert!(
            answered.iter().any(|m| m["requestId"] == "d"),
            "no disconnect answer: {answered:?}"
        );
        assert!(
            answered.iter().all(|m| m["requestId"] != "w"),
            "the write was answered while it ran: {answered:?}"
        );

        let result = in_flight.run(&session);
        state.finish_write(in_flight, result);
        let answer = text(&mut receiver);
        assert_eq!(answer["requestId"], "w", "{answer}");
        assert_eq!(answer["code"], "CONNECTION_CLOSED", "{answer}");
    }
}
