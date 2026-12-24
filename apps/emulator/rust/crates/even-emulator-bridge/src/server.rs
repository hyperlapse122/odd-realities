//! HTTP upgrade gate (bind policy, auth, lockout) and the per-client WebSocket tasks.

use crate::auth::{Credentials, Proof, RateLimiter};
use crate::protocol::ErrorCode;
use crate::state::{BridgeState, ClientId, ClientLink, MAX_EVENT_PAGES_PER_SERVICE, Outbound};
use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use std::io;
use std::net::{IpAddr, SocketAddr};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{Notify, mpsc, watch};
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::error::ProtocolError;
use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
use tokio_tungstenite::tungstenite::protocol::frame::CloseFrame;
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::{Role, WebSocketConfig};
use tokio_tungstenite::tungstenite::{Error as WebSocketError, Message};

pub const MAX_WS_PAYLOAD_BYTES: usize = 64 * 1024;
const MAX_HEAD_BYTES: usize = 16 * 1024;
const HEAD_TIMEOUT: Duration = Duration::from_secs(10);
/// Sockets still sending their upgrade request, per pool; more are closed on accept. Loopback and
/// LAN sockets have separate pools, so LAN hosts cannot hold local clients out.
const MAX_PENDING_HANDSHAKES: usize = 64;
/// Pending sockets one LAN address may hold, so one host cannot fill the LAN pool alone.
const MAX_PENDING_PER_LAN_ADDRESS: usize = 8;
/// Messages queued for one client before it counts as not reading and is dropped.
const OUTBOUND_CAPACITY: usize = 4096;
const PING_INTERVAL: Duration = Duration::from_secs(15);
/// A client that sends nothing, not even a pong, for this long is gone.
const IDLE_TIMEOUT: Duration = Duration::from_secs(45);

/// Which interfaces the bridge listens on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bind {
    /// 127.0.0.1 only; sockets from anywhere else are refused.
    Loopback,
    /// Every interface (IPv4 and, where available, IPv6), for phones on the same network.
    Lan,
}

pub struct Shared {
    pub state: Mutex<BridgeState>,
    /// Held for a whole service pass, so writes reach the emulator one pass at a time and in order.
    service: Mutex<()>,
    pub credentials: Credentials,
    pub bind: Bind,
    limiter: Mutex<RateLimiter>,
    pending: Arc<Mutex<Pending>>,
    next_client: AtomicU64,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Writes one service pass takes when each follows the answer to the one before it, and how long
/// the pass waits for the next.
const WRITES_PER_PASS: usize = 8;
const NEXT_WRITE_WAIT: Duration = Duration::from_millis(4);

impl Shared {
    pub fn new(state: BridgeState, credentials: Credentials, bind: Bind) -> Self {
        Self {
            state: Mutex::new(state),
            service: Mutex::default(),
            credentials,
            bind,
            limiter: Mutex::default(),
            pending: Arc::default(),
            next_client: AtomicU64::new(1),
        }
    }

    pub fn state(&self) -> MutexGuard<'_, BridgeState> {
        lock(&self.state)
    }

    /// Delivers new `wire_out` events to subscribed connections, follows R1 mode changes, then
    /// runs the queued writes. Every emulator call runs without the state
    /// lock, so commands keep answering while a write runs the firmware.
    pub fn service(&self) {
        let _pass = lock(&self.service);
        let (session, page_size, limit) = {
            let state = self.state();
            if !state.is_serviceable() {
                return;
            }
            (
                state.session(),
                state.event_page_size(),
                state.next_ticket(),
            )
        };
        let session_ms = session.time_ms();
        for _ in 0..MAX_EVENT_PAGES_PER_SERVICE {
            let cursor = self.state().event_cursor();
            let page = session.events_since(cursor, None, page_size);
            if !self.state().deliver_events(&page) {
                break;
            }
        }
        self.state().answer_clock(session_ms);
        // A phone that waits for each write still sends several packets in one connection event, so
        // a pass also takes the write that follows an answer at once.
        let mut limit = limit;
        let mut last_run: Option<Instant> = None;
        let mut runs = 0;
        loop {
            // A write on a later connection must find the earlier link ended.
            let ended = self.state().take_ended_link();
            if let Some(link) = ended {
                if let Err(message) = link.run(&session) {
                    self.state().fail_pump(&message);
                    return;
                }
                continue;
            }
            // A `while let` scrutinee would keep the guard for the whole body.
            let next = self.state().take_write(limit);
            if let Some(write) = next {
                let result = write.run(&session);
                self.state().finish_write(write, result);
                last_run = Some(Instant::now());
                runs += 1;
            } else if runs < WRITES_PER_PASS
                && last_run.is_some_and(|at| at.elapsed() < NEXT_WRITE_WAIT)
            {
                std::thread::sleep(Duration::from_micros(200));
                limit = self.state().next_ticket();
            } else {
                return;
            }
        }
    }
}

#[derive(Default)]
struct Pending {
    loopback: usize,
    lan: usize,
    per_lan_address: HashMap<IpAddr, usize>,
}

/// One socket's place in [`Pending`], returned when dropped.
struct PendingSlot {
    pending: Arc<Mutex<Pending>>,
    ip: IpAddr,
}

impl PendingSlot {
    fn claim(pending: &Arc<Mutex<Pending>>, ip: IpAddr) -> Option<Self> {
        let mut counts = lock(pending);
        if ip.is_loopback() {
            if counts.loopback >= MAX_PENDING_HANDSHAKES {
                return None;
            }
            counts.loopback += 1;
        } else {
            let held = counts.per_lan_address.get(&ip).copied().unwrap_or(0);
            if counts.lan >= MAX_PENDING_HANDSHAKES || held >= MAX_PENDING_PER_LAN_ADDRESS {
                return None;
            }
            counts.lan += 1;
            counts.per_lan_address.insert(ip, held + 1);
        }
        Some(Self {
            pending: Arc::clone(pending),
            ip,
        })
    }
}

impl Drop for PendingSlot {
    fn drop(&mut self) {
        let mut counts = lock(&self.pending);
        if self.ip.is_loopback() {
            counts.loopback -= 1;
            return;
        }
        counts.lan -= 1;
        if let Some(held) = counts.per_lan_address.get_mut(&self.ip) {
            *held -= 1;
            if *held == 0 {
                counts.per_lan_address.remove(&self.ip);
            }
        }
    }
}

pub async fn accept_loop(
    listener: TcpListener,
    shared: Arc<Shared>,
    mut stop: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            _ = stop.changed() => return,
            accepted = listener.accept() => match accepted {
                Ok((stream, remote)) => {
                    let Some(slot) = PendingSlot::claim(&shared.pending, remote.ip()) else {
                        continue;
                    };
                    tokio::spawn(serve_socket(stream, remote, slot, Arc::clone(&shared)));
                }
                // Out of descriptors or a reset before accept: back off instead of spinning.
                Err(_) => tokio::time::sleep(Duration::from_millis(10)).await,
            },
        }
    }
}

struct Head {
    method: String,
    target: String,
    upgrade: Option<String>,
    authorization: Option<String>,
    key: Option<String>,
    version: Option<String>,
    trailing: bool,
}

async fn read_head(stream: &mut TcpStream) -> Option<Head> {
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 2048];
    loop {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut request = httparse::Request::new(&mut headers);
        match request.parse(&buffer).ok()? {
            httparse::Status::Partial if buffer.len() < MAX_HEAD_BYTES => continue,
            httparse::Status::Partial => return None,
            httparse::Status::Complete(length) => {
                let header = |name: &str| {
                    request
                        .headers
                        .iter()
                        .find(|h| h.name.eq_ignore_ascii_case(name))
                        .map(|h| String::from_utf8_lossy(h.value).into_owned())
                };
                return Some(Head {
                    method: request.method?.to_string(),
                    target: request.path?.to_string(),
                    upgrade: header("upgrade"),
                    authorization: header("authorization"),
                    key: header("sec-websocket-key"),
                    version: header("sec-websocket-version"),
                    trailing: buffer.len() > length,
                });
            }
        }
    }
}

async fn reply(stream: &mut TcpStream, status: &str, extra: &str, body: &str) {
    let text = format!(
        "HTTP/1.1 {status}\r\nConnection: close\r\n{extra}Content-Length: {}\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(text.as_bytes()).await;
    let _ = stream.shutdown().await;
}

fn valid_websocket_key(key: &str) -> bool {
    use base64::Engine;
    base64::engine::general_purpose::STANDARD
        .decode(key.trim())
        .is_ok_and(|bytes| bytes.len() == 16)
}

/// Rejected requests get a status and no upgrade, checked in this order: plain HTTP, shutdown,
/// foreign address in loopback mode, lockout, credentials, then the WebSocket handshake itself.
/// The full token from this host skips the lockout: other local clients share its address, and
/// a per-run token is 256 random bits.
async fn gate(stream: &mut TcpStream, remote: SocketAddr, shared: &Shared) -> Option<String> {
    let head = tokio::time::timeout(HEAD_TIMEOUT, read_head(stream))
        .await
        .ok()??;
    if head.upgrade.is_none() {
        reply(
            stream,
            "426 Upgrade Required",
            "Content-Type: application/json\r\n",
            r#"{"error":"websocket upgrade required"}"#,
        )
        .await;
        return None;
    }
    if shared.state().is_closed() {
        reply(stream, "503 Service Unavailable", "", "").await;
        return None;
    }
    // The IPv6 listener is IPv6-only, so a loopback client is never an IPv4-mapped address.
    let ip = remote.ip();
    if shared.bind == Bind::Loopback && !ip.is_loopback() {
        reply(stream, "403 Forbidden", "", "").await;
        return None;
    }
    let query = head
        .target
        .split_once('?')
        .map(|(_, q)| q.split('#').next().unwrap_or(""));
    let proof = shared
        .credentials
        .authorize(head.authorization.as_deref(), query);
    let verdict = if proof == Some(Proof::Token) && ip.is_loopback() {
        None
    } else {
        let mut limiter = lock(&shared.limiter);
        let now = Instant::now();
        if limiter.is_locked(ip, now) {
            Some(("429 Too Many Requests", "Retry-After: 60\r\n"))
        } else if proof.is_some() {
            limiter.record_success(ip, now);
            None
        } else {
            limiter.record_failure(ip, now);
            Some(("401 Unauthorized", ""))
        }
    };
    if let Some((status, extra)) = verdict {
        reply(stream, status, extra, "").await;
        return None;
    }
    let websocket = head.method == "GET"
        && head.upgrade.as_deref().is_some_and(|u| {
            u.split(',')
                .any(|p| p.trim().eq_ignore_ascii_case("websocket"))
        })
        && head.version.as_deref().map(str::trim) == Some("13")
        && head.key.as_deref().is_some_and(valid_websocket_key)
        && !head.trailing;
    if !websocket {
        reply(stream, "400 Bad Request", "", "").await;
        return None;
    }
    head.key.map(|key| derive_accept_key(key.trim().as_bytes()))
}

async fn serve_socket(
    mut stream: TcpStream,
    remote: SocketAddr,
    pending: PendingSlot,
    shared: Arc<Shared>,
) {
    let _ = stream.set_nodelay(true);
    let accept = gate(&mut stream, remote, &shared).await;
    drop(pending);
    let Some(accept) = accept else {
        return;
    };
    let handshake = format!(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
    );
    if stream.write_all(handshake.as_bytes()).await.is_err() {
        return;
    }
    let config = WebSocketConfig::default()
        .max_message_size(Some(MAX_WS_PAYLOAD_BYTES))
        .max_frame_size(Some(MAX_WS_PAYLOAD_BYTES));
    let socket = WebSocketStream::from_raw_socket(stream, Role::Server, Some(config)).await;
    let client: ClientId = shared.next_client.fetch_add(1, Ordering::Relaxed);
    let (sender, receiver) = mpsc::channel(OUTBOUND_CAPACITY);
    let overflow = Arc::new(Notify::new());
    {
        let mut state = shared.state();
        if state.is_closed() {
            return;
        }
        state.attach_client(client, ClientLink::new(sender, Arc::clone(&overflow)));
    }
    let termination = run_client(socket, client, receiver, &overflow, &shared).await;
    shared.state().detach_client(client);
    if let Some((reason, kind)) = termination {
        eprintln!("even-bridge websocket client={client} reason={reason} kind={kind}");
    }
}

fn socket_error_kind(error: WebSocketError) -> Option<&'static str> {
    Some(match error {
        WebSocketError::ConnectionClosed => return None,
        WebSocketError::Io(error) => match error.kind() {
            io::ErrorKind::ConnectionReset => "connection_reset",
            io::ErrorKind::ConnectionAborted => "connection_aborted",
            io::ErrorKind::BrokenPipe => "broken_pipe",
            io::ErrorKind::UnexpectedEof => "unexpected_eof",
            io::ErrorKind::TimedOut => "io_timeout",
            _ => "io",
        },
        WebSocketError::Protocol(ProtocolError::ResetWithoutClosingHandshake) => {
            "missing_close_handshake"
        }
        WebSocketError::Protocol(_) => "protocol",
        WebSocketError::Capacity(_) => "capacity",
        WebSocketError::WriteBufferFull(_) => "write_buffer_full",
        WebSocketError::Utf8(_) => "utf8",
        WebSocketError::AlreadyClosed => "already_closed",
        _ => "other",
    })
}

async fn run_client(
    socket: WebSocketStream<TcpStream>,
    client: ClientId,
    mut outbound: mpsc::Receiver<Outbound>,
    overflow: &Notify,
    shared: &Shared,
) -> Option<(&'static str, &'static str)> {
    let (mut sink, mut inbound) = socket.split();
    let writer = async move {
        let mut ping =
            tokio::time::interval_at(tokio::time::Instant::now() + PING_INTERVAL, PING_INTERVAL);
        loop {
            let frame = tokio::select! {
                message = outbound.recv() => match message {
                    Some(Outbound::Text(text)) => Message::text(text),
                    Some(Outbound::Close) => {
                        let close = CloseFrame {
                            code: CloseCode::Away,
                            reason: "bridge shutting down".into(),
                        };
                        let _ = sink.send(Message::Close(Some(close))).await;
                        return None;
                    }
                    None => return None,
                },
                _ = ping.tick() => Message::Ping(Default::default()),
            };
            if let Err(error) = sink.send(frame).await {
                return socket_error_kind(error).map(|kind| ("write_error", kind));
            }
        }
    };
    let reader = async {
        loop {
            let message = match tokio::time::timeout(IDLE_TIMEOUT, inbound.next()).await {
                Ok(Some(Ok(message))) => message,
                Ok(Some(Err(error))) => {
                    return socket_error_kind(error).map(|kind| ("read_error", kind));
                }
                Ok(None) => return Some(("read_eof", "stream_ended")),
                Err(_) => return Some(("idle_timeout", "no_inbound_frame")),
            };
            match message {
                Message::Text(text) => shared.state().handle_text(client, text.as_str()),
                Message::Binary(_) => shared.state().send_error(
                    client,
                    None,
                    ErrorCode::InvalidMessage,
                    "binary messages are not supported",
                ),
                Message::Close(_) => return None,
                Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {}
            }
        }
    };
    tokio::pin!(writer, reader);
    tokio::select! {
        reason = &mut reader => reason,
        // A client that stopped reading would hold its queue, and a blocked send, forever.
        _ = overflow.notified() => Some(("outbound_overflow", "queue_full")),
        reason = &mut writer => {
            // The writer stops after a close frame; give the peer a moment to answer it.
            let _ = tokio::time::timeout(Duration::from_millis(200), reader).await;
            reason
        }
    }
}

fn bind_one(address: SocketAddr, only_v6: bool) -> io::Result<std::net::TcpListener> {
    use socket2::{Domain, Protocol, Socket, Type};
    let socket = Socket::new(
        Domain::for_address(address),
        Type::STREAM,
        Some(Protocol::TCP),
    )?;
    socket.set_reuse_address(true)?;
    if only_v6 {
        socket.set_only_v6(true)?;
    }
    socket.bind(&address.into())?;
    socket.listen(128)?;
    socket.set_nonblocking(true)?;
    Ok(socket.into())
}

/// Addresses of this host's interfaces that are up, other than loopback and link-local.
pub(crate) fn lan_addresses() -> Vec<IpAddr> {
    if_addrs::get_if_addrs()
        .unwrap_or_default()
        .iter()
        .filter(|i| i.is_oper_up() && !i.is_loopback() && !i.is_link_local())
        .map(if_addrs::Interface::ip)
        .collect()
}

/// SO_REUSEADDR lets a new listener bind a port whose old connections sit in TIME_WAIT after a
/// restart. On macOS and the BSDs it also lets a specific address and the wildcard on one port
/// belong to two processes at once, so a second bridge would start cleanly and take some of the
/// clients. A connection to any address the bridge would serve means the port is taken.
fn refuse_served_port(bind: Bind, port: u16) -> io::Result<()> {
    let mut addresses = vec![IpAddr::from([127, 0, 0, 1])];
    if bind == Bind::Lan {
        addresses.extend(lan_addresses());
    }
    for ip in addresses {
        let address = SocketAddr::new(ip, port);
        if std::net::TcpStream::connect_timeout(&address, Duration::from_millis(250)).is_ok() {
            return Err(io::Error::new(
                io::ErrorKind::AddrInUse,
                format!("port {port} is already served on {address}"),
            ));
        }
    }
    Ok(())
}

/// Listeners on `port` for the bind mode. LAN mode adds an IPv6 listener on the same port when
/// the host has IPv6.
pub fn bind_listeners(bind: Bind, port: u16) -> io::Result<Vec<std::net::TcpListener>> {
    if port != 0 {
        refuse_served_port(bind, port)?;
    }
    match bind {
        Bind::Loopback => Ok(vec![bind_one(
            SocketAddr::from(([127, 0, 0, 1], port)),
            false,
        )?]),
        Bind::Lan => {
            let v4 = bind_one(SocketAddr::from(([0, 0, 0, 0], port)), false)?;
            let actual = v4.local_addr()?.port();
            let mut listeners = vec![v4];
            if let Ok(v6) = bind_one(SocketAddr::from(([0u16; 8], actual)), true) {
                listeners.push(v6);
            }
            Ok(listeners)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn socket_dropped_without_close_reports_missing_handshake() {
        use crate::state::{Limits, read_service_support};

        let Some(session) = crate::test_ring() else {
            return;
        };
        let support = read_service_support(&session);
        let limits = Limits {
            strict_notification_mtu: false,
            max_write_queue: 8,
            event_page_size: 64,
        };
        let shared = Shared::new(
            BridgeState::new(session, support, limits).unwrap(),
            Credentials::new("bridge-test-token".into()),
            Bind::Loopback,
        );
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let peer = TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        let socket = WebSocketStream::from_raw_socket(stream, Role::Server, None).await;
        let (_sender, receiver) = mpsc::channel(1);
        let overflow = Notify::new();
        drop(peer);
        let reason = tokio::time::timeout(
            Duration::from_secs(2),
            run_client(socket, 1, receiver, &overflow, &shared),
        )
        .await
        .expect("dropped TCP peer terminates the socket task");
        assert_eq!(reason, Some(("read_error", "missing_close_handshake")));
    }

    #[test]
    fn lan_sockets_cannot_take_the_loopback_pool_or_more_than_their_share() {
        let pending = Arc::new(Mutex::new(Pending::default()));
        let lan_hosts = MAX_PENDING_HANDSHAKES / MAX_PENDING_PER_LAN_ADDRESS;
        let mut held = Vec::new();
        for host in 0..lan_hosts {
            let ip = IpAddr::from([192, 0, 2, host as u8]);
            for _ in 0..MAX_PENDING_PER_LAN_ADDRESS {
                held.push(PendingSlot::claim(&pending, ip).expect("within the address's share"));
            }
            assert!(
                PendingSlot::claim(&pending, ip).is_none(),
                "beyond its share"
            );
        }
        assert!(PendingSlot::claim(&pending, "198.51.100.1".parse().unwrap()).is_none());
        assert!(PendingSlot::claim(&pending, "127.0.0.1".parse().unwrap()).is_some());
        assert!(PendingSlot::claim(&pending, "::1".parse().unwrap()).is_some());
        held.truncate(held.len() - 1);
        assert!(PendingSlot::claim(&pending, "198.51.100.1".parse().unwrap()).is_some());
    }
}
