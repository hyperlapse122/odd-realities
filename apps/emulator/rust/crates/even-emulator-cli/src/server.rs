//! Local HTTP API, SSE stream and static headed web workbench (std-only).

use even_emulator_core::config::repo_root;
use even_emulator_core::errors::{EmulatorError, Result};
use even_emulator_core::session::EmulatorSession;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub struct HttpServer {
    pub addr: std::net::SocketAddr,
}

struct Request {
    method: String,
    path: String,
    query: HashMap<String, String>,
    body: Vec<u8>,
}

fn percent_decode(input: &str) -> String {
    fn hex_digit(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        }
    }
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (hex_digit(bytes[i + 1]), hex_digit(bytes[i + 2])) {
                out.push((hi << 4) | lo);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// A read with a timeout can fail with `EINTR` on Linux without a signal handler.
fn read_some(stream: &mut TcpStream, chunk: &mut [u8]) -> std::io::Result<usize> {
    loop {
        match stream.read(chunk) {
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            result => return result,
        }
    }
}

fn parse_request(stream: &mut TcpStream) -> std::io::Result<Option<Request>> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    let header_end;
    loop {
        let n = read_some(stream, &mut chunk)?;
        if n == 0 {
            if buffer.is_empty() {
                return Ok(None);
            }
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "closed",
            ));
        }
        buffer.extend_from_slice(&chunk[..n]);
        if let Some(pos) = buffer.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
        if buffer.len() > 1024 * 1024 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                "headers too large",
            ));
        }
    }
    let head = String::from_utf8_lossy(&buffer[..header_end]);
    let mut lines = head.split("\r\n");
    let request_line = lines.next().unwrap_or("");
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or("GET").to_string();
    let target = parts.next().unwrap_or("/").to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    let length: usize = headers
        .get("content-length")
        .and_then(|v| v.parse().ok())
        .unwrap_or(0);
    let mut body = buffer[header_end..].to_vec();
    while body.len() < length {
        let n = read_some(stream, &mut chunk)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(length);
    let (path_part, query_part) = target.split_once('?').unwrap_or((&target, ""));
    let mut query = HashMap::new();
    for pair in query_part.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        query.insert(percent_decode(k), percent_decode(v));
    }
    Ok(Some(Request {
        method,
        path: percent_decode(path_part),
        query,
        body,
    }))
}

fn status_text(code: u16) -> &'static str {
    match code {
        200 => "OK",
        204 => "No Content",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        500 => "Internal Server Error",
        _ => "OK",
    }
}

fn write_response(
    stream: &mut TcpStream,
    code: u16,
    content_type: &str,
    body: &[u8],
    extra: &[(&str, &str)],
) {
    let header = format!(
        "HTTP/1.1 {code} {}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n{}\r\n",
        status_text(code),
        body.len(),
        extra
            .iter()
            .map(|(k, v)| format!("{k}: {v}\r\n"))
            .collect::<String>()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

fn json_response(stream: &mut TcpStream, code: u16, value: &Value) {
    let body = serde_json::to_vec(value).unwrap_or_else(|_| b"{}".to_vec());
    write_response(stream, code, "application/json; charset=utf-8", &body, &[]);
}

fn parse_body_json(req: &Request) -> Result<Value> {
    if req.body.is_empty() {
        return Ok(json!({}));
    }
    Ok(serde_json::from_slice(&req.body)?)
}

fn web_dir() -> PathBuf {
    if let Ok(dir) = std::env::var("EVEN_EMULATOR_WEB_DIR") {
        return PathBuf::from(dir);
    }
    repo_root().join("apps/emulator/web")
}

fn safe_static_path(rel: &str) -> Option<PathBuf> {
    let base = web_dir().canonicalize().ok()?;
    let mut cleaned = PathBuf::new();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(part) => cleaned.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    let target = base.join(cleaned).canonicalize().ok()?;
    if target.starts_with(&base) && target.is_file() {
        Some(target)
    } else {
        None
    }
}

fn content_type_for(path: &Path) -> &'static str {
    match path.extension().and_then(|s| s.to_str()).unwrap_or("") {
        "html" => "text/html; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "js" => "application/javascript; charset=utf-8",
        "svg" => "image/svg+xml",
        "json" => "application/json",
        "png" => "image/png",
        _ => "application/octet-stream",
    }
}

fn param_str<'a>(params: &'a Value, key: &str) -> Option<&'a str> {
    params.get(key).and_then(|v| v.as_str())
}

fn param_u64(params: &Value, key: &str, default: u64) -> u64 {
    params
        .get(key)
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.parse::<u64>().ok()))
        })
        .unwrap_or(default)
}

fn handle_request(
    session: &Arc<EmulatorSession>,
    headed: bool,
    req: &Request,
    stream: &mut TcpStream,
) {
    if req.method == "GET" {
        handle_get(session, headed, req, stream);
        return;
    }
    if (req.method == "PUT" || req.method == "POST") && req.path.starts_with("/api/files/") {
        let rel = &req.path["/api/files/".len()..];
        let result = if rel.is_empty() || rel.contains("..") {
            Err(EmulatorError::protocol("invalid file path"))
        } else {
            session
                .put_file(rel, &req.body)
                .map(|_| json!({"ok": true, "path": rel, "length": req.body.len()}))
        };
        match result {
            Ok(value) => json_response(stream, 200, &value),
            Err(err) => json_response(
                stream,
                400,
                &json!({"ok": false, "error": err.kind(), "message": err.to_string()}),
            ),
        }
        return;
    }
    if req.method == "DELETE" && req.path.starts_with("/api/files/") {
        let rel = &req.path["/api/files/".len()..];
        let result = if rel.is_empty() || rel.contains("..") {
            Err(EmulatorError::protocol("invalid file path"))
        } else {
            session
                .delete_file(rel)
                .map(|_| json!({"ok": true, "path": rel, "deleted": true}))
        };
        match result {
            Ok(value) => json_response(stream, 200, &value),
            Err(err) => json_response(
                stream,
                400,
                &json!({"ok": false, "error": err.kind(), "message": err.to_string()}),
            ),
        }
        return;
    }
    if req.method != "POST" {
        json_response(stream, 405, &json!({"error": "not found"}));
        return;
    }
    let result: Result<(String, Value)> = (|| {
        let body = parse_body_json(req)?;
        match req.path.as_str() {
            "/api/command" => {
                let method = param_str(&body, "method").unwrap_or("");
                let params = body.get("params").cloned().unwrap_or(json!({}));
                Ok((
                    String::new(),
                    json!({"ok": true, "result": session.command(method, &params)?}),
                ))
            }
            "/api/command/batch" => {
                let mut out = Vec::new();
                for item in body
                    .get("commands")
                    .and_then(|v| v.as_array())
                    .cloned()
                    .unwrap_or_default()
                {
                    let method = item.get("method").and_then(|v| v.as_str()).unwrap_or("");
                    let params = item.get("params").cloned().unwrap_or(json!({}));
                    out.push(
                        json!({"method": method, "result": session.command(method, &params)?}),
                    );
                }
                Ok((String::new(), json!({"ok": true, "results": out})))
            }
            "/api/advance" => {
                let ms = param_u64(&body, "ms", 0) as i64;
                Ok((
                    String::new(),
                    json!({"ok": true, "result": session.advance(ms)?}),
                ))
            }
            "/api/reset" => {
                let device = param_str(&body, "device");
                Ok((
                    String::new(),
                    json!({"ok": true, "result": session.reset(device)?}),
                ))
            }
            "/api/inject" | "/api/input" => {
                let device = param_str(&body, "device").unwrap_or("g2");
                let kind = param_str(&body, "kind")
                    .ok_or_else(|| EmulatorError::protocol("inject requires kind"))?;
                let payload = body.get("payload").cloned().unwrap_or(json!({}));
                Ok((
                    String::new(),
                    json!({"ok": true, "result": session.inject(device, kind, payload)?}),
                ))
            }
            "/api/g2/send" => {
                let sid = body.get("sid").cloned().unwrap_or(Value::Null);
                let result = session.g2_send(
                    &sid,
                    param_str(&body, "payload"),
                    param_u64(&body, "flags", 0),
                    body.get("sync_id").and_then(|v| v.as_u64()),
                    param_u64(&body, "mtu", 247) as usize,
                    param_str(&body, "channel").unwrap_or("g2_r"),
                )?;
                Ok((String::new(), json!({"ok": true, "result": result})))
            }
            "/api/g2/message" => {
                let message = param_str(&body, "message")
                    .ok_or_else(|| EmulatorError::protocol("g2/message requires message"))?;
                let result = session.g2_message(
                    message,
                    body.get("fields").unwrap_or(&json!({})),
                    body.get("sid"),
                    param_u64(&body, "flags", 0),
                    body.get("sync_id").and_then(|v| v.as_u64()),
                    param_u64(&body, "mtu", 247) as usize,
                    param_str(&body, "channel").unwrap_or("g2_r"),
                )?;
                Ok((String::new(), json!({"ok": true, "result": result})))
            }
            "/api/g2/service" => {
                let sid = body.get("sid").cloned().unwrap_or(Value::Null);
                let result = session.g2_service(
                    &sid,
                    body.get("fields").unwrap_or(&json!({})),
                    param_u64(&body, "flags", 0),
                    body.get("sync_id").and_then(|v| v.as_u64()),
                    param_u64(&body, "mtu", 247) as usize,
                    param_str(&body, "channel").unwrap_or("g2_r"),
                )?;
                Ok((String::new(), json!({"ok": true, "result": result})))
            }
            "/api/g2/raw" => {
                let sid = body.get("sid").cloned().unwrap_or(Value::Null);
                let result = session.g2_send(
                    &sid,
                    param_str(&body, "payload").or_else(|| param_str(&body, "data")),
                    param_u64(&body, "flags", 0),
                    body.get("sync_id").and_then(|v| v.as_u64()),
                    param_u64(&body, "mtu", 247) as usize,
                    param_str(&body, "channel").unwrap_or("g2_r"),
                )?;
                Ok((String::new(), json!({"ok": true, "result": result})))
            }
            "/api/r1/send" | "/api/r1/cmd" | "/api/r1/raw" => {
                let module = body.get("module").cloned().unwrap_or(Value::Null);
                let cmd = body.get("cmd").cloned().unwrap_or(json!(0));
                let sub = body.get("sub").cloned().unwrap_or(json!(0));
                let status_u = param_u64(&body, "status", 0);
                let serial_u = param_u64(&body, "serial", 1);
                let status = u8::try_from(status_u).map_err(|_| {
                    EmulatorError::protocol(format!("r1 status {status_u} out of range 0..=255"))
                })?;
                let serial = u16::try_from(serial_u).map_err(|_| {
                    EmulatorError::protocol(format!("r1 serial {serial_u} out of range 0..=65535"))
                })?;
                let result = session.r1_send(
                    &module,
                    &cmd,
                    &sub,
                    param_str(&body, "payload"),
                    status,
                    serial,
                    param_str(&body, "variant").unwrap_or("firmware"),
                    param_str(&body, "channel").unwrap_or("r1"),
                )?;
                Ok((String::new(), json!({"ok": true, "result": result})))
            }
            "/api/scenario/run" => {
                let scenario = body.get("scenario").cloned().unwrap_or_else(|| {
                    body.get("file")
                        .and_then(|v| v.as_str())
                        .map(|f| json!({"file": f}))
                        .unwrap_or_else(|| body.clone())
                });
                let result = session.scenario_run(&scenario)?;
                Ok((String::new(), json!({"ok": true, "result": result})))
            }
            _ => Err(EmulatorError::protocol(format!("not found: {}", req.path))),
        }
    })();
    match result {
        Ok((_, value)) => json_response(stream, 200, &value),
        Err(err) => {
            let code = match err {
                EmulatorError::Protocol(_)
                | EmulatorError::Other(_)
                | EmulatorError::Json(_)
                | EmulatorError::FirmwareUnavailable { .. } => 400,
                EmulatorError::BackendUnavailable(_) => 400,
                EmulatorError::Io(_) => 500,
            };
            json_response(
                stream,
                code,
                &json!({"ok": false, "error": err.kind(), "message": err.to_string()}),
            );
        }
    }
}

fn handle_get(session: &Arc<EmulatorSession>, headed: bool, req: &Request, stream: &mut TcpStream) {
    let q = &req.query;
    let result: Result<()> = (|| match req.path.as_str() {
        "/api/status" => {
            json_response(stream, 200, &session.status());
            Ok(())
        }
        "/api/snapshot" => {
            json_response(stream, 200, &session.snapshot());
            Ok(())
        }
        "/api/capabilities" => {
            json_response(stream, 200, &session.capabilities());
            Ok(())
        }
        "/api/features" => {
            json_response(stream, 200, &session.features());
            Ok(())
        }
        "/api/events" => {
            let since = q.get("since").and_then(|v| v.parse().ok()).unwrap_or(0);
            let limit = q.get("limit").and_then(|v| v.parse().ok()).unwrap_or(500);
            let device = q.get("device").map(|s| s.as_str());
            let events = session.events_since(since, device, limit);
            let last_seq = events
                .last()
                .and_then(|event| event.get("seq"))
                .and_then(Value::as_u64)
                .unwrap_or(since);
            json_response(
                stream,
                200,
                &json!({"events": events, "last_seq": last_seq, "latest_seq": session.last_event_seq()}),
            );
            Ok(())
        }
        "/api/stream" => {
            let since = q.get("since").and_then(|v| v.parse().ok()).unwrap_or(0);
            let header = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\nretry: 1000\n\n";
            if stream.write_all(header.as_bytes()).is_err() || stream.flush().is_err() {
                return Ok(());
            }
            let mut last = since;
            let deadline = Instant::now() + Duration::from_secs(300);
            while Instant::now() < deadline {
                let events = session.events_since(last, None, 200);
                if !events.is_empty() {
                    if let Some(seq) = events
                        .last()
                        .and_then(|e| e.get("seq"))
                        .and_then(|v| v.as_u64())
                    {
                        last = seq;
                    }
                    let payload = json!({"events": events, "last_seq": last});
                    let line = format!(
                        "event: events\ndata: {}\n\n",
                        serde_json::to_string(&payload).unwrap()
                    );
                    if stream.write_all(line.as_bytes()).is_err() || stream.flush().is_err() {
                        break;
                    }
                } else if stream.write_all(b": ping\n\n").is_err() || stream.flush().is_err() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(350));
            }
            Ok(())
        }
        "/api/frame.png" => {
            let device = q.get("device").map(|s| s.as_str()).unwrap_or("g2");
            let scale = q.get("scale").and_then(|v| v.parse().ok()).unwrap_or(1);
            let png = session.screenshot_png(device, scale)?;
            write_response(stream, 200, "image/png", &png, &[]);
            Ok(())
        }
        "/api/frame.4bpp" => {
            let device = q.get("device").map(|s| s.as_str()).unwrap_or("g2");
            let frame = session.screenshot_4bpp(device)?;
            write_response(stream, 200, "application/octet-stream", &frame, &[]);
            Ok(())
        }
        "/api/schema/messages" => {
            let messages = session.command("schema_messages", &json!({}))?;
            json_response(stream, 200, &json!({"messages": messages}));
            Ok(())
        }
        "/api/schema/message" => {
            let name = q.get("message").cloned().unwrap_or_default();
            json_response(
                stream,
                200,
                &session.command("schema_message", &json!({"message": name}))?,
            );
            Ok(())
        }
        "/api/scenarios" | "/api/scenario/list" => {
            json_response(
                stream,
                200,
                &json!({"scenarios": even_emulator_core::session::scenario_catalog()}),
            );
            Ok(())
        }
        "/api/files" => {
            json_response(stream, 200, &json!({"files": session.list_files()}));
            Ok(())
        }
        "/favicon.ico" => {
            write_response(stream, 204, "image/x-icon", &[], &[]);
            Ok(())
        }
        "/" | "/index.html" => {
            if !headed {
                json_response(
                    stream,
                    200,
                    &json!({"service": "even-emulator", "mode": "headless", "api": ["/api/status", "/api/snapshot", "/api/frame.png", "/api/events", "/api/command"]}),
                );
                return Ok(());
            }
            match safe_static_path("index.html") {
                Some(path) => {
                    let body = std::fs::read(&path)?;
                    write_response(stream, 200, content_type_for(&path), &body, &[]);
                }
                None => {
                    let html = "<!doctype html><html><head><title>Even Emulator</title></head><body><h1>Even Emulator</h1><p>Run the GPUI workbench with <code>cargo run -p even-emulator-gpui</code> or use the JSON API.</p></body></html>";
                    write_response(
                        stream,
                        200,
                        "text/html; charset=utf-8",
                        html.as_bytes(),
                        &[],
                    );
                }
            }
            Ok(())
        }
        path if path.starts_with("/api/files/") => {
            let rel = &path["/api/files/".len()..];
            if rel.is_empty() || rel.contains("..") {
                return Err(EmulatorError::protocol("invalid file path"));
            }
            match session.get_file(rel) {
                Some(data) => {
                    write_response(stream, 200, "application/octet-stream", &data, &[]);
                    Ok(())
                }
                None => {
                    json_response(stream, 404, &json!({"error": "not found"}));
                    Ok(())
                }
            }
        }
        path if path.starts_with("/static/") => {
            let rel = &path["/static/".len()..];
            match safe_static_path(rel) {
                Some(target) => {
                    let body = std::fs::read(&target)?;
                    write_response(stream, 200, content_type_for(&target), &body, &[]);
                    Ok(())
                }
                None => {
                    json_response(stream, 404, &json!({"error": "not found"}));
                    Ok(())
                }
            }
        }
        path => {
            json_response(stream, 404, &json!({"error": "not found", "path": path}));
            Ok(())
        }
    })();
    if let Err(err) = result {
        json_response(
            stream,
            400,
            &json!({"error": err.kind(), "message": err.to_string()}),
        );
    }
}

pub fn serve(
    session: Arc<EmulatorSession>,
    host: &str,
    port: u16,
    headed: bool,
) -> std::io::Result<HttpServer> {
    let listener = TcpListener::bind((host, port))?;
    let addr = listener.local_addr()?;
    std::thread::Builder::new()
        .name("even-emulator-http".into())
        .spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let session = Arc::clone(&session);
                std::thread::spawn(move || {
                    let request = match parse_request(&mut stream) {
                        Ok(Some(req)) => req,
                        _ => return,
                    };
                    handle_request(&session, headed, &request, &mut stream);
                });
            }
        })?;
    Ok(HttpServer { addr })
}
