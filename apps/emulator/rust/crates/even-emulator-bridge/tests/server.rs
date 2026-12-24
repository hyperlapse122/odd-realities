//! The network edge of the bridge: upgrade gate, pairing code, lockout, host-driven clock and
//! LAN binding. The wire protocol itself is covered by the Vitest conformance suites.

use even_emulator_bridge::{Bind, Bridge, BridgeConfig, BridgeError, Clock, gatt::uuid};
use even_emulator_core::config::EmulatorConfig;
use even_emulator_core::session::EmulatorSession;
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::Message;

#[path = "../../even-emulator-core/tests/common/mod.rs"]
mod common;

type Booted = OnceLock<Option<Arc<EmulatorSession>>>;

fn boot(cell: &Booted) -> Option<Arc<EmulatorSession>> {
    cell.get_or_init(|| {
        common::r1_config("bridge tests").map(|config| Arc::new(common::started(config)))
    })
    .clone()
}

/// The ring the network-edge tests share: they never write to it.
fn session() -> Option<Arc<EmulatorSession>> {
    static EDGE: Booted = OnceLock::new();
    boot(&EDGE)
}

/// A ring for one test at a time, for tests that write to it or time its steps.
async fn ring() -> Option<(tokio::sync::MutexGuard<'static, ()>, Arc<EmulatorSession>)> {
    static TURN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
    static RING: Booted = OnceLock::new();
    let turn = TURN.lock().await;
    Some((turn, boot(&RING)?))
}

/// A pairAuth with serial 9 in the firmware's frame variant. The ring answers nothing before it.
const PAIR_AUTH: [u8; 18] = [0x00, 0xcf, 0x38, 0x90, 0x86, 0x64, 0x01, 0x64, 0x09, 0x00, 0x00, 0x00, 0x08, 0x0d, 0x00, 0xa7, 0x5b, 0x01];

/// Device time of one busy step, which takes the firmware seconds to run.
const BUSY_STEP_MS: i64 = 5_000;

fn start(config: BridgeConfig) -> Option<(Arc<EmulatorSession>, Bridge)> {
    Some(start_on(session()?, config))
}

fn start_on(session: Arc<EmulatorSession>, config: BridgeConfig) -> (Arc<EmulatorSession>, Bridge) {
    let bridge = Bridge::start(
        Arc::clone(&session),
        BridgeConfig {
            port: Some(0),
            ..config
        },
    )
    .expect("bridge");
    (session, bridge)
}

/// Status line of a raw HTTP request to the bridge.
fn status(port: u16, request: &str) -> String {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(60)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut head = [0u8; 256];
    let read = stream.read(&mut head).unwrap();
    String::from_utf8_lossy(&head[..read])
        .lines()
        .next()
        .unwrap_or_default()
        .to_string()
}

fn upgrade(path: &str) -> String {
    format!(
        "GET {path} HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
}

type Client =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn request(client: &mut Client, message: Value) -> Value {
    let id = message["requestId"].clone();
    client
        .send(Message::text(message.to_string()))
        .await
        .unwrap();
    loop {
        let frame = tokio::time::timeout(Duration::from_secs(60), client.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let Message::Text(text) = frame else { continue };
        let value: Value = serde_json::from_str(text.as_str()).unwrap();
        if value["requestId"] == id {
            return value;
        }
    }
}

#[test]
fn plain_http_is_told_to_upgrade_and_bad_credentials_are_refused() {
    let Some((_session, bridge)) = start(BridgeConfig {
        token: Some("secret".into()),
        ..BridgeConfig::default()
    }) else {
        return;
    };
    let port = bridge.startup().port;
    assert_eq!(
        status(port, "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n"),
        "HTTP/1.1 426 Upgrade Required"
    );
    assert_eq!(status(port, &upgrade("/")), "HTTP/1.1 401 Unauthorized");
    assert_eq!(
        status(port, &upgrade("/?token=wrong")),
        "HTTP/1.1 401 Unauthorized"
    );
    assert_eq!(
        status(port, &upgrade("/?token=secret")),
        "HTTP/1.1 101 Switching Protocols"
    );
}

#[test]
fn five_failed_attempts_lock_out_the_pairing_code_but_not_the_local_token() {
    let Some((_session, bridge)) = start(BridgeConfig::default()) else {
        return;
    };
    let startup = bridge.startup().clone();
    for _ in 0..5 {
        assert_eq!(
            status(startup.port, &upgrade("/?token=nope")),
            "HTTP/1.1 401 Unauthorized"
        );
    }
    let code = format!("/?token={}", startup.pairing_code);
    assert_eq!(
        status(startup.port, &upgrade(&code)),
        "HTTP/1.1 429 Too Many Requests"
    );
    // Every local client shares 127.0.0.1, so one stale client must not lock out the harness.
    let token = format!("/?token={}", startup.token);
    assert_eq!(
        status(startup.port, &upgrade(&token)),
        "HTTP/1.1 101 Switching Protocols"
    );
}

#[test]
fn a_lan_address_is_locked_out_even_with_the_right_token() {
    let Some((_session, bridge)) = start(BridgeConfig {
        bind: Bind::Lan,
        ..BridgeConfig::default()
    }) else {
        return;
    };
    let startup = bridge.startup().clone();
    let Some(host) = lan_host(&startup) else {
        return;
    };
    let status_from_lan = |path: &str| {
        let mut stream = TcpStream::connect((host.as_str(), startup.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        stream.write_all(upgrade(path).as_bytes()).unwrap();
        let mut head = [0u8; 64];
        let read = stream.read(&mut head).unwrap();
        String::from_utf8_lossy(&head[..read])
            .lines()
            .next()
            .unwrap_or_default()
            .to_string()
    };
    for _ in 0..5 {
        assert_eq!(status_from_lan("/?token=nope"), "HTTP/1.1 401 Unauthorized");
    }
    assert_eq!(
        status_from_lan(&format!("/?token={}", startup.token)),
        "HTTP/1.1 429 Too Many Requests"
    );
}

/// The first IPv4 LAN address of a LAN bridge, or `None` (and a skip note) on a host without one.
fn lan_host(startup: &even_emulator_bridge::Startup) -> Option<String> {
    let Some(url) = startup.lan_urls.first() else {
        eprintln!("skipped: no LAN address on this host");
        return None;
    };
    Some(
        url.trim_start_matches("ws://")
            .split(':')
            .next()?
            .to_string(),
    )
}

#[test]
fn one_lan_address_cannot_hold_every_pending_handshake() {
    let Some((_session, bridge)) = start(BridgeConfig {
        bind: Bind::Lan,
        ..BridgeConfig::default()
    }) else {
        return;
    };
    let startup = bridge.startup().clone();
    let Some(host) = lan_host(&startup) else {
        return;
    };
    let silent: Vec<TcpStream> = (0..64)
        .map(|_| TcpStream::connect((host.as_str(), startup.port)).unwrap())
        .collect();
    std::thread::sleep(Duration::from_millis(200));
    let open = silent
        .iter()
        .filter(|stream| {
            stream
                .set_read_timeout(Some(Duration::from_millis(50)))
                .unwrap();
            let mut byte = [0u8; 1];
            matches!(
                (&**stream).read(&mut byte),
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock
                    || err.kind() == std::io::ErrorKind::TimedOut
            )
        })
        .count();
    assert_eq!(
        open, 8,
        "the bridge keeps 8 pending sockets per LAN address"
    );
    assert_eq!(
        status(
            startup.port,
            &upgrade(&format!("/?token={}", startup.token))
        ),
        "HTTP/1.1 101 Switching Protocols"
    );
}

#[test]
fn a_lan_bridge_will_not_share_a_port_with_a_listener_on_a_lan_address() {
    let Some(ip) = if_addrs::get_if_addrs()
        .unwrap_or_default()
        .into_iter()
        .find(|i| i.is_oper_up() && !i.is_loopback() && !i.is_link_local() && i.ip().is_ipv4())
        .map(|i| i.ip())
    else {
        eprintln!("skipped: no LAN address on this host");
        return;
    };
    let Some(session) = session() else {
        return;
    };
    let foreign = std::net::TcpListener::bind((ip, 0)).unwrap();
    let port = foreign.local_addr().unwrap().port();
    let collision = Bridge::start(
        session,
        BridgeConfig {
            bind: Bind::Lan,
            port: Some(port),
            ..BridgeConfig::default()
        },
    );
    match collision {
        Err(BridgeError::Listen(err)) => assert_eq!(err.kind(), std::io::ErrorKind::AddrInUse),
        Err(other) => panic!("unexpected error {other}"),
        Ok(_) => panic!("the bridge bound port {port}, already served on {ip}"),
    }
}

#[test]
fn a_second_bridge_cannot_take_a_port_through_the_other_address() {
    for (first, second) in [(Bind::Loopback, Bind::Lan), (Bind::Lan, Bind::Loopback)] {
        let Some((session, bridge)) = start(BridgeConfig {
            bind: first,
            ..BridgeConfig::default()
        }) else {
        return;
    };
        let port = bridge.startup().port;
        let collision = Bridge::start(
            session,
            BridgeConfig {
                bind: second,
                port: Some(port),
                ..BridgeConfig::default()
            },
        );
        match collision {
            Err(BridgeError::Listen(err)) => {
                assert_eq!(err.kind(), std::io::ErrorKind::AddrInUse, "{err}");
                assert!(err.to_string().contains(&port.to_string()), "{err}");
            }
            Err(other) => panic!("{first:?} then {second:?}: unexpected error {other}"),
            Ok(_) => panic!("{first:?} then {second:?}: both bridges bound port {port}"),
        }
    }
}

#[test]
fn pairing_code_authenticates_and_is_derived_from_the_token() {
    let Some((_session, bridge)) = start(BridgeConfig {
        token: Some("fixed-token".into()),
        ..BridgeConfig::default()
    }) else {
        return;
    };
    let startup = bridge.startup().clone();
    assert_eq!(
        startup.pairing_code,
        even_emulator_bridge::pairing_code("fixed-token")
    );
    let typed = startup.pairing_code.to_lowercase();
    let path = format!("/?token={}-{}", &typed[..4], &typed[4..]);
    assert_eq!(
        status(startup.port, &upgrade(&path)),
        "HTTP/1.1 101 Switching Protocols"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn host_clock_runs_writes_and_notifications_only_when_serviced() {
    let Some((_turn, ring)) = ring().await else {
        return;
    };
    let (session, bridge) = start_on(ring, BridgeConfig {
        clock: Clock::Host,
        ..BridgeConfig::default()
    });
    let url = format!("{}?token={}", bridge.startup().url, bridge.startup().token);
    let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();

    let connected = request(
        &mut client,
        json!({"type": "connect", "requestId": "c", "peer": "r1"}),
    )
    .await;
    let connection = connected["result"]["connectionId"]
        .as_str()
        .unwrap()
        .to_string();
    let subscribe = json!({"type": "subscribe", "requestId": "s", "connectionId": connection, "characteristic": uuid::R1_MAIN_NOTIFY, "enable": true});
    assert_eq!(
        request(&mut client, subscribe).await["result"]["subscribed"],
        true
    );

    let before = session.last_event_seq();
    // A pairAuth with serial 9 in the firmware's frame variant, as raw bytes.
    let pair_auth = "AM84kIZkAWQJAAAACA0Ap1sB";
    let write = json!({"type": "write", "requestId": "w", "connectionId": connection, "characteristic": uuid::R1_MAIN_WRITE, "data": pair_auth, "withResponse": false});
    client.send(Message::text(write.to_string())).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;
    let wire_in = |since| {
        session
            .events_since(since, Some("r1"), 100)
            .into_iter()
            .filter(|e| e["kind"] == "wire_in")
            .count()
    };
    assert_eq!(
        wire_in(before),
        0,
        "a host clock leaves writes queued until service()"
    );

    bridge.service();
    assert_eq!(wire_in(before), 1);
    let mut kinds = Vec::new();
    while kinds.len() < 2 {
        let Message::Text(text) = client.next().await.unwrap().unwrap() else {
            continue;
        };
        let value: Value = serde_json::from_str(text.as_str()).unwrap();
        kinds.push(value["type"].as_str().unwrap().to_string());
        if value["type"] == "response" {
            assert_eq!(value["requestId"], "w");
            bridge.service();
        }
    }
    assert_eq!(kinds, ["response", "notification"]);

    let linked = || session.snapshot()["r1"]["connected"].clone();
    assert_eq!(linked(), true);
    let disconnect = json!({"type": "disconnect", "requestId": "d", "connectionId": connection});
    request(&mut client, disconnect).await;
    bridge.service();
    assert_eq!(linked(), false, "the ring hears that the phone left");
}

#[test]
fn lan_mode_listens_beyond_loopback_and_reports_reachable_urls() {
    let Some((_session, bridge)) = start(BridgeConfig {
        bind: Bind::Lan,
        ..BridgeConfig::default()
    }) else {
        return;
    };
    let startup = bridge.startup();
    let json = startup.to_json();
    assert_eq!(json["bind"], "lan");
    assert_eq!(json["mdns"]["type"], "_even-emu._tcp.local.");
    assert!(
        startup
            .mdns_instance
            .as_deref()
            .is_some_and(|name| name.starts_with("Even Emulator ("))
    );
    for url in &startup.lan_urls {
        let host = url.trim_start_matches("ws://").split(':').next().unwrap();
        let mut stream = TcpStream::connect((host, startup.port)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        stream
            .write_all(upgrade(&format!("/?token={}", startup.pairing_code)).as_bytes())
            .unwrap();
        let mut head = [0u8; 32];
        let read = stream.read(&mut head).unwrap();
        assert!(
            String::from_utf8_lossy(&head[..read]).starts_with("HTTP/1.1 101"),
            "{url}"
        );
    }
}

#[test]
fn silent_connections_and_plain_probes_are_not_failed_attempts() {
    let Some((_session, bridge)) = start(BridgeConfig::default()) else {
        return;
    };
    let startup = bridge.startup().clone();
    for _ in 0..6 {
        drop(TcpStream::connect(("127.0.0.1", startup.port)).unwrap());
        assert_eq!(
            status(startup.port, "GET / HTTP/1.1\r\nHost: localhost\r\n\r\n"),
            "HTTP/1.1 426 Upgrade Required"
        );
    }
    let path = format!("/?token={}", startup.pairing_code);
    assert_eq!(
        status(startup.port, &upgrade(&path)),
        "HTTP/1.1 101 Switching Protocols"
    );
}

/// A Renode device on a loaded host can spend seconds inside one clock step. Commands that need
/// no device time must answer while it runs instead of queueing behind it.
/// A harness that drives the clock sees the same run however slow it or the client is.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_driven_clock_waits_for_the_harness_and_for_every_client_that_follows_it() {
    let Some((_turn, ring)) = ring().await else {
        return;
    };
    // A write another test sent moved the ring, which the session reads at its next step.
    ring.advance_ms(0).unwrap();
    let (session, bridge) = start_on(ring, BridgeConfig {
        clock: Clock::Host,
        ..BridgeConfig::default()
    });
    let allowed = async |expected: Option<i64>| {
        let deadline = Instant::now() + Duration::from_secs(60);
        while bridge.clock_allowance_ms() != expected {
            assert!(Instant::now() < deadline, "{:?}, not {expected:?}", bridge.clock_allowance_ms());
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    };
    assert_eq!(bridge.clock_allowance_ms(), None);
    assert_eq!(bridge.drive_clock(Some(100)), 0);
    assert_eq!(bridge.clock_allowance_ms(), Some(100));

    let url = format!("{}?token={}", bridge.startup().url, bridge.startup().token);
    let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    let wait = |id: u32, until: i64| {
        Message::text(json!({"type": "wait_clock", "requestId": id, "untilMs": until}).to_string())
    };
    client.send(wait(1, 30)).await.unwrap();
    allowed(Some(30)).await;
    session.advance_ms(30).unwrap();
    bridge.service();
    let Message::Text(reply) = client.next().await.unwrap().unwrap() else {
        panic!("no reply");
    };
    let reply: Value = serde_json::from_str(reply.as_str()).unwrap();
    assert_eq!(reply, json!({"type": "response", "command": "wait_clock", "requestId": 1, "result": {"timeMs": 30}}));
    // The client has not said that it is done with the first 30 ms.
    assert_eq!(bridge.clock_allowance_ms(), Some(0));
    client.send(wait(2, 500)).await.unwrap();
    allowed(Some(70)).await;
    client.send(wait(3, 60)).await.unwrap();
    allowed(Some(30)).await;
    client.close(None).await.unwrap();
    allowed(Some(70)).await;
    assert_eq!(bridge.drive_clock(None), 30);
    assert_eq!(bridge.clock_allowance_ms(), None);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn commands_that_need_no_device_time_answer_while_the_device_is_busy() {
    let Some((_turn, ring)) = ring().await else {
        return;
    };
    let (session, bridge) = start_on(ring, BridgeConfig {
        clock: Clock::Host,
        ..BridgeConfig::default()
    });
    let url = format!("{}?token={}", bridge.startup().url, bridge.startup().token);
    let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();

    let stop = Arc::new(AtomicBool::new(false));
    let (started, busy_now) = std::sync::mpsc::channel();
    let busy = std::thread::spawn({
        let session = Arc::clone(&session);
        let stop = Arc::clone(&stop);
        move || {
            let mut longest = Duration::ZERO;
            started.send(()).unwrap();
            while !stop.load(Ordering::SeqCst) {
                let step = Instant::now();
                session.advance_ms(BUSY_STEP_MS).unwrap();
                longest = longest.max(step.elapsed());
            }
            longest
        }
    });
    busy_now.recv().unwrap();
    tokio::time::sleep(Duration::from_millis(20)).await;

    let mut slowest = Duration::ZERO;
    let mut timed = async |message: Value| {
        let sent = Instant::now();
        let reply = request(&mut client, message).await;
        slowest = slowest.max(sent.elapsed());
        reply
    };
    timed(json!({"type": "scan_start", "requestId": "scan"})).await;
    let connected = timed(json!({"type": "connect", "requestId": "c", "peer": "r1"})).await;
    let connection = connected["result"]["connectionId"]
        .as_str()
        .unwrap()
        .to_string();
    timed(json!({"type": "subscribe", "requestId": "s", "connectionId": connection, "characteristic": uuid::R1_MAIN_NOTIFY, "enable": true})).await;
    timed(json!({"type": "request_mtu", "requestId": "m", "connectionId": connection, "mtu": 185}))
        .await;
    timed(json!({"type": "disconnect", "requestId": "d", "connectionId": connection})).await;
    timed(json!({"type": "scan_stop", "requestId": "stop"})).await;
    stop.store(true, Ordering::SeqCst);
    let longest_step = busy.join().unwrap();
    assert!(
        slowest * 4 < longest_step,
        "slowest reply {slowest:?} waited on a device step (longest {longest_step:?})"
    );
}

/// A connection opened while a device step runs must not hear what that step produced.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_connection_never_hears_events_from_before_it_opened() {
    let Some((_turn, ring)) = ring().await else {
        return;
    };
    let (session, bridge) = start_on(ring, BridgeConfig {
        clock: Clock::Host,
        ..BridgeConfig::default()
    });
    let url = format!("{}?token={}", bridge.startup().url, bridge.startup().token);
    let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    bridge.service();

    // The pair ack this produces stands in for a notification from a step still running.
    session
        .send_wire(
            "r1",
            "r1",
            &PAIR_AUTH,
        )
        .unwrap();
    let connected = request(
        &mut client,
        json!({"type": "connect", "requestId": "c", "peer": "r1"}),
    )
    .await;
    let connection = connected["result"]["connectionId"]
        .as_str()
        .unwrap()
        .to_string();
    let subscribe = json!({"type": "subscribe", "requestId": "s", "connectionId": connection, "characteristic": uuid::R1_MAIN_NOTIFY, "enable": true});
    request(&mut client, subscribe).await;
    bridge.service();

    let marker = json!({"type": "scan_stop", "requestId": "marker"});
    client
        .send(Message::text(marker.to_string()))
        .await
        .unwrap();
    loop {
        let Message::Text(text) = client.next().await.unwrap().unwrap() else {
            continue;
        };
        let value: Value = serde_json::from_str(text.as_str()).unwrap();
        assert_ne!(value["type"], "notification", "stale notification: {value}");
        if value["requestId"] == "marker" {
            break;
        }
    }
}

/// A Renode write runs the firmware for hundreds of milliseconds, and pairing sends several in a
/// row. Other commands must answer while a write runs, and writes to one peer still reach the
/// device in the order they were sent.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn commands_answer_while_a_write_runs_and_writes_keep_their_order() {
    let Some((_turn, ring)) = ring().await else {
        return;
    };
    let (session, bridge) = start_on(ring, BridgeConfig {
        clock: Clock::Host,
        ..BridgeConfig::default()
    });
    let bridge = Arc::new(bridge);
    let url = format!("{}?token={}", bridge.startup().url, bridge.startup().token);
    let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    let connected = request(
        &mut client,
        json!({"type": "connect", "requestId": "c", "peer": "r1"}),
    )
    .await;
    let connection = connected["result"]["connectionId"]
        .as_str()
        .unwrap()
        .to_string();
    let subscribe = json!({"type": "subscribe", "requestId": "s", "connectionId": connection, "characteristic": uuid::R1_MAIN_NOTIFY, "enable": true});
    request(&mut client, subscribe).await;

    let before = session.last_event_seq();
    // RingProtocol.pairAuthInit(9) and a device-status query, as raw bytes.
    let writes = ["AKA/zWVkAWQJAAAACA0Ap1sB", "AFZch/9kAWQ0EgAAAQwAi14="];
    for (index, data) in writes.iter().enumerate() {
        let write = json!({"type": "write", "requestId": format!("w{index}"), "connectionId": connection, "characteristic": uuid::R1_MAIN_WRITE, "data": data, "withResponse": false});
        client.send(Message::text(write.to_string())).await.unwrap();
    }
    tokio::time::sleep(Duration::from_millis(100)).await;

    // Another thread holds the session, so the write the host is servicing stays in flight.
    let stop = Arc::new(AtomicBool::new(false));
    let (started, busy_now) = std::sync::mpsc::channel();
    let busy = std::thread::spawn({
        let session = Arc::clone(&session);
        let stop = Arc::clone(&stop);
        move || {
            let mut longest = Duration::ZERO;
            started.send(()).unwrap();
            while !stop.load(Ordering::SeqCst) {
                let step = Instant::now();
                session.advance_ms(BUSY_STEP_MS).unwrap();
                longest = longest.max(step.elapsed());
            }
            longest
        }
    });
    busy_now.recv().unwrap();
    let host = std::thread::spawn({
        let bridge = Arc::clone(&bridge);
        move || bridge.service()
    });
    tokio::time::sleep(Duration::from_millis(20)).await;

    let mut slowest = Duration::ZERO;
    for (index, message) in [
        json!({"type": "scan_start", "requestId": "scan"}),
        json!({"type": "request_mtu", "requestId": "m", "connectionId": connection, "mtu": 185}),
        json!({"type": "connect", "requestId": "g2", "peer": "g2_r"}),
        json!({"type": "scan_stop", "requestId": "stop"}),
    ]
    .into_iter()
    .enumerate()
    {
        let sent = Instant::now();
        let reply = request(&mut client, message).await;
        assert!(reply["error"].is_null(), "command {index} failed: {reply}");
        slowest = slowest.max(sent.elapsed());
    }
    stop.store(true, Ordering::SeqCst);
    let longest_step = busy.join().unwrap();
    host.join().unwrap();
    assert!(
        slowest * 4 < longest_step,
        "slowest reply {slowest:?} waited on a write in flight (longest step {longest_step:?})"
    );

    let written: Vec<String> = session
        .events_since(before, Some("r1"), 100_000)
        .into_iter()
        .filter(|e| e["kind"] == "wire_in")
        .map(|e| e["data"]["hex"].as_str().unwrap_or_default().to_string())
        .collect();
    assert_eq!(
        written,
        [
            "00a03fcd6564016409000000080d00a75b01",
            "00565c87ff64016434120000010c008b5e"
        ],
        "writes reached the device out of order"
    );
}

/// A connection closed while its write runs fails that write instead of answering it. The
/// sleeps make the write likely to be in flight when the disconnect lands, not certain; the
/// unit test in state.rs takes that order step by step.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_write_in_flight_when_its_connection_closes_fails() {
    let Some((_turn, ring)) = ring().await else {
        return;
    };
    let (session, bridge) = start_on(ring, BridgeConfig {
        clock: Clock::Host,
        ..BridgeConfig::default()
    });
    let bridge = Arc::new(bridge);
    let url = format!("{}?token={}", bridge.startup().url, bridge.startup().token);
    let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    let connected = request(
        &mut client,
        json!({"type": "connect", "requestId": "c", "peer": "r1"}),
    )
    .await;
    let connection = connected["result"]["connectionId"]
        .as_str()
        .unwrap()
        .to_string();
    let write = json!({"type": "write", "requestId": "w", "connectionId": connection, "characteristic": uuid::R1_MAIN_WRITE, "data": "AKA/zWVkAWQJAAAACA0Ap1sB", "withResponse": false});
    client.send(Message::text(write.to_string())).await.unwrap();
    tokio::time::sleep(Duration::from_millis(100)).await;

    let busy = session.clone();
    let held = std::thread::spawn(move || busy.advance_ms(BUSY_STEP_MS).unwrap());
    tokio::time::sleep(Duration::from_millis(10)).await;
    let host = std::thread::spawn({
        let bridge = Arc::clone(&bridge);
        move || bridge.service()
    });
    // Give the host time to take the write off the queue and wait on the held session.
    tokio::time::sleep(Duration::from_millis(10)).await;
    let disconnected = request(
        &mut client,
        json!({"type": "disconnect", "requestId": "d", "connectionId": connection}),
    )
    .await;
    assert_eq!(disconnected["result"]["disconnected"], true);
    held.join().unwrap();
    host.join().unwrap();
    let mut answer = Value::Null;
    while answer.is_null() {
        let frame = tokio::time::timeout(Duration::from_secs(60), client.next())
            .await
            .expect("no answer to the write within 60 s");
        let Message::Text(text) = frame.unwrap().unwrap() else {
            continue;
        };
        let value: Value = serde_json::from_str(text.as_str()).unwrap();
        if value["requestId"] == "w" {
            answer = value;
        }
    }
    assert_eq!(answer["code"], "CONNECTION_CLOSED", "{answer}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn reads_device_name_and_enforces_notification_mtu_only_when_enabled() {
    use even_emulator_core::r1::frame::encode_v2;

    let Some((_turn, ring)) = ring().await else {
        return;
    };
    ring.send_wire("r1", "r1", &PAIR_AUTH).unwrap();
    // A device status query, whose one reply does not fit the default MTU of 23.
    let cmd = encode_v2(1, 0, 1, &[], 1, 0, "firmware").unwrap();
    let reply = ring.send_wire("r1", "r1", &cmd).unwrap();
    let exact_mtu = reply["outgoing"][0]["length"].as_u64().unwrap() as usize + 3;
    assert!(exact_mtu > 24, "{reply}");

    for strict_notification_mtu in [false, true] {
        let (session, bridge) = start_on(
            Arc::clone(&ring),
            BridgeConfig {
                clock: Clock::Host,
                strict_notification_mtu,
                ..BridgeConfig::default()
            },
        );
        let startup = bridge.startup();
        let url = format!("{}?token={}", startup.url, startup.token);
        let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();
        let connected = request(
            &mut client,
            json!({"type":"connect","requestId":1,"peer":"r1"}),
        )
        .await;
        let connection = &connected["result"]["connectionId"];
        let read = request(&mut client, json!({
            "type":"read","requestId":2,"connectionId":connection,"characteristic":uuid::DEVICE_NAME
        })).await;
        assert_eq!(read["command"], "read");
        assert_eq!(read["result"]["data"], "RVZFTiBSMV8wMDAxMDE=");
        let denied = request(&mut client, json!({
            "type":"read","requestId":3,"connectionId":connection,"characteristic":uuid::R1_MAIN_NOTIFY
        })).await;
        assert_eq!(denied["code"], "CHARACTERISTIC_NOT_READABLE");
        request(
            &mut client,
            json!({
                "type":"subscribe","requestId":4,"connectionId":connection,
                "characteristic":uuid::R1_MAIN_NOTIFY,"enable":true
            }),
        )
        .await;

        for (mtu, expect_notification) in [
            (23, !strict_notification_mtu),
            (exact_mtu - 1, !strict_notification_mtu),
            (exact_mtu, true),
        ] {
            request(
                &mut client,
                json!({
                    "type":"request_mtu","requestId":5,"connectionId":connection,"mtu":mtu
                }),
            )
            .await;
            session.send_wire("r1", "r1", &cmd).unwrap();
            bridge.service();
            client
                .send(Message::text(
                    json!({"type":"scan_stop","requestId":6}).to_string(),
                ))
                .await
                .unwrap();
            let mut lengths = Vec::new();
            loop {
                let frame = tokio::time::timeout(Duration::from_secs(60), client.next())
                    .await
                    .unwrap()
                    .unwrap()
                    .unwrap();
                let Message::Text(text) = frame else { continue };
                let value: Value = serde_json::from_str(text.as_str()).unwrap();
                if value["requestId"] == 6 {
                    break;
                }
                assert_eq!(value["type"], "notification");
                lengths.push(value["length"].as_u64().unwrap());
            }
            assert_eq!(lengths.len(), usize::from(expect_notification));
            if let Some(length) = lengths.first() {
                assert_eq!(*length as usize, exact_mtu - 3);
            }
        }
    }
}

#[tokio::test]
#[ignore = "requires Renode and a cached G2 bundle with a bootloader"]
async fn renode_ota_routes_both_lenses_over_websocket() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    use even_emulator_core::g2::ota;
    let config = EmulatorConfig {
        g2_dual_firmware: true,
        g2_ota_reboot: true,
        g2_start_ui: false,
        ..EmulatorConfig::from_env()
    };
    let session = Arc::new(EmulatorSession::new(config).unwrap());
    session.start().unwrap();
    session
        .g2_send(
            &json!("0x80"),
            Some("080410651a0408011004"),
            0,
            None,
            247,
            "g2_r",
        )
        .unwrap();
    let bridge = Bridge::start(
        Arc::clone(&session),
        BridgeConfig {
            port: Some(0),
            ..Default::default()
        },
    )
    .unwrap();
    let url = format!("{}?token={}", bridge.startup().url, bridge.startup().token);
    let (mut client, _) = tokio_tungstenite::connect_async(url).await.unwrap();
    for (peer, sequence) in [("g2_l", 11), ("g2_r", 12)] {
        let connect = request(
            &mut client,
            json!({"type":"connect","requestId":format!("c{peer}"),"peer":peer}),
        )
        .await;
        let id = connect["result"]["connectionId"].as_str().unwrap();
        assert_eq!(connect["result"]["otaBlock"], true);
        let oversized = request(
            &mut client,
            json!({
                "type":"write", "requestId":format!("oversized{peer}"), "connectionId":id,
                "characteristic":uuid::G2_OTA_WRITE, "otaBlock":true, "withResponse":false,
                "data":STANDARD.encode(ota::ota_block(&[1; 4096], sequence).concat())
            }),
        ).await;
        assert_eq!(oversized["code"], "MTU_EXCEEDED", "{oversized}");
        let sub = request(&mut client, json!({"type":"subscribe","requestId":format!("s{peer}"),"connectionId":id,"characteristic":uuid::G2_OTA_NOTIFY,"enable":true})).await;
        assert!(sub.get("error").is_none(), "{sub}");
        let write = json!({"type":"write","requestId":format!("w{peer}"),"connectionId":id,
            "characteristic":uuid::G2_OTA_WRITE,"data":STANDARD.encode(ota::ota_begin(sequence).concat()),"withResponse":false});
        client.send(Message::text(write.to_string())).await.unwrap();
        tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                let Message::Text(text) = client.next().await.unwrap().unwrap() else {
                    continue;
                };
                let value: Value = serde_json::from_str(&text).unwrap();
                assert!(value.get("error").is_none(), "{value}");
                if value["type"] != "notification" || value["connectionId"] != id {
                    continue;
                }
                let ack =
                    ota::parse_ota_ack(&STANDARD.decode(value["data"].as_str().unwrap()).unwrap())
                        .unwrap();
                assert_eq!(
                    (ack.sequence, ack.opcode, ack.status),
                    (sequence, ota::OP_BEGIN, 0)
                );
                break;
            }
        })
        .await
        .unwrap();
    }
}
