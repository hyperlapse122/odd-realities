//! The console's request history: what was sent, what the session returned, and the frames the
//! devices sent back afterwards.

use crate::model;
use even_emulator_core::g2::frame::{G2Reassembler, error_code_name};
use even_emulator_core::g2::services::message_for_sid;
use even_emulator_core::proto::{decode_message, schema};
use even_emulator_core::r1::frame::decode_frame_struct;
use gpui_kit::SharedString;
use serde_json::Value;
use std::collections::VecDeque;

/// Exchanges kept; older ones drop off the end.
const CAPACITY: usize = 100;
/// Replies listed per exchange; later ones are only counted.
const MAX_REPLIES: usize = 12;
/// Device frames this long (virtual time) after a request still count as its replies.
pub(super) const REPLY_WINDOW_MS: i64 = 5_000;
const REQUEST_CHARS: usize = 600;
const RESULT_CHARS: usize = 240;
const REPLY_CHARS: usize = 600;

/// Which device frames answer a request.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum ReplyFilter {
    /// A model injection: nothing comes back over the wire.
    None,
    /// G2 messages on this service id, or on any when the id is unknown.
    G2 { sid: Option<u8> },
    /// R1 frames for this module, command and subcommand, or any when unknown.
    R1 { route: Option<[u8; 3]> },
}

/// One session command, as a console control builds it.
#[derive(Clone, Debug)]
pub(super) struct Request {
    /// The control that sent it; its button shows the pending state.
    pub source: &'static str,
    pub label: SharedString,
    /// An `EmulatorSession::command` method.
    pub method: &'static str,
    pub params: Value,
    pub replies: ReplyFilter,
}

/// What the host thread reports back for a request.
pub(super) struct CallOutcome {
    /// The newest session event before the command ran.
    pub since_seq: u64,
    /// Virtual time of the first event after it, when there was one.
    pub time_ms: Option<i64>,
    pub result: Result<Value, String>,
}

#[derive(Clone, Debug, PartialEq)]
pub(super) enum Status {
    Pending,
    Failed(SharedString),
    Sent {
        since_seq: u64,
        time_ms: i64,
        result: SharedString,
        /// Whether the reply window is still open.
        listening: bool,
    },
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Reply {
    pub seq: u64,
    /// Virtual time after the request.
    pub after_ms: i64,
    pub head: SharedString,
    pub body: SharedString,
}

#[derive(Clone, Debug)]
pub(super) struct Exchange {
    pub id: u64,
    pub request: Request,
    pub summary: SharedString,
    pub status: Status,
    pub replies: Vec<Reply>,
    /// Replies past `MAX_REPLIES`.
    pub more_replies: usize,
}

impl Exchange {
    fn accepts(&self, frame: &DeviceFrame, seq: u64, time_ms: i64) -> bool {
        let Status::Sent {
            since_seq,
            time_ms: sent_ms,
            ..
        } = self.status
        else {
            return false;
        };
        if seq <= since_seq || time_ms - sent_ms > REPLY_WINDOW_MS {
            return false;
        }
        match (self.request.replies, frame) {
            (ReplyFilter::G2 { sid }, DeviceFrame::G2 { sid: got, .. }) => {
                sid.is_none_or(|sid| sid == *got)
            }
            (ReplyFilter::R1 { route }, DeviceFrame::R1 { route: got, .. }) => {
                route.is_none_or(|route| route == *got)
            }
            _ => false,
        }
    }
}

/// A complete frame a device sent, decoded for display.
enum DeviceFrame {
    G2 {
        sid: u8,
        head: String,
        body: String,
    },
    R1 {
        route: [u8; 3],
        head: String,
        body: String,
    },
}

pub(super) struct History {
    /// Oldest first.
    exchanges: VecDeque<Exchange>,
    next_id: u64,
    /// The newest feed event already looked at.
    cursor: u64,
    g2_frames: G2Reassembler,
}

impl Default for History {
    fn default() -> Self {
        Self {
            exchanges: VecDeque::new(),
            next_id: 1,
            cursor: 0,
            g2_frames: G2Reassembler::default(),
        }
    }
}

impl History {
    /// Newest first.
    pub fn exchanges(&self) -> impl Iterator<Item = &Exchange> {
        self.exchanges.iter().rev()
    }

    pub fn len(&self) -> usize {
        self.exchanges.len()
    }

    pub fn is_pending(&self, source: &str) -> bool {
        self.exchanges
            .iter()
            .any(|x| x.status == Status::Pending && x.request.source == source)
    }

    /// Records a request the console is sending and returns its id.
    pub fn begin(&mut self, request: Request) -> u64 {
        let id = self.next_id;
        self.next_id += 1;
        let summary = format!(
            "{} {}",
            request.method,
            model::compact_json(&request.params, REQUEST_CHARS)
        );
        self.exchanges.push_back(Exchange {
            id,
            request,
            summary: summary.into(),
            status: Status::Pending,
            replies: Vec::new(),
            more_replies: 0,
        });
        while self.exchanges.len() > CAPACITY {
            self.exchanges.pop_front();
        }
        id
    }

    /// Applies the host's answer. `None` means the host had no session to run it on;
    /// `clock_ms` stands in for the send time when no event followed the command.
    pub fn finish(&mut self, id: u64, outcome: Option<CallOutcome>, clock_ms: i64) {
        let Some(exchange) = self.exchanges.iter_mut().find(|x| x.id == id) else {
            return;
        };
        exchange.status = match outcome {
            None => Status::Failed("The devices are not running.".into()),
            Some(CallOutcome {
                result: Err(error), ..
            }) => Status::Failed(error.into()),
            Some(CallOutcome {
                since_seq,
                time_ms,
                result: Ok(value),
            }) => Status::Sent {
                since_seq,
                time_ms: time_ms.unwrap_or(clock_ms),
                result: model::compact_json(&value, RESULT_CHARS).into(),
                listening: exchange.request.replies != ReplyFilter::None,
            },
        };
    }

    /// Closes the reply windows that ended by `clock_ms`. Returns whether any closed.
    pub fn close_reply_windows(&mut self, clock_ms: i64) -> bool {
        let mut closed = false;
        for exchange in &mut self.exchanges {
            if let Status::Sent {
                time_ms, listening, ..
            } = &mut exchange.status
                && *listening
                && clock_ms - *time_ms > REPLY_WINDOW_MS
            {
                *listening = false;
                closed = true;
            }
        }
        closed
    }

    /// Clears finished exchanges; ones still waiting for the host stay.
    pub fn clear(&mut self) {
        self.exchanges.retain(|x| x.status == Status::Pending);
    }

    /// Reads feed events newer than the last call and files the device frames among them as
    /// replies. Returns whether an exchange changed. While a request waits for the host, the
    /// events wait too: its replies can reach the feed before the host's answer does.
    pub fn observe(&mut self, events: &VecDeque<Value>) -> bool {
        if self.exchanges.iter().any(|x| x.status == Status::Pending) {
            return false;
        }
        let newest = events.back().and_then(event_seq).unwrap_or(0);
        // A relaunched session numbers its events from 1 again, after the previous session's
        // events in the feed: the unseen events are the newest run of rising numbers.
        if newest < self.cursor {
            self.cursor = 0;
            self.g2_frames.clear();
        }
        let mut later = u64::MAX;
        let fresh = events
            .iter()
            .rev()
            .take_while(|event| {
                let fresh = event_seq(event).is_some_and(|seq| seq > self.cursor && seq < later);
                later = event_seq(event).unwrap_or(0);
                fresh
            })
            .count();
        let mut changed = false;
        for event in events.range(events.len() - fresh..) {
            let Some(seq) = event_seq(event) else {
                continue;
            };
            self.cursor = seq;
            if event.get("kind").and_then(Value::as_str) != Some("wire_out") {
                continue;
            }
            let time_ms = event.get("time_ms").and_then(Value::as_i64).unwrap_or(0);
            let Some(frame) = self.decode(event, time_ms) else {
                continue;
            };
            let Some(exchange) = self
                .exchanges
                .iter_mut()
                .rev()
                .find(|x| x.accepts(&frame, seq, time_ms))
            else {
                continue;
            };
            let Status::Sent {
                time_ms: sent_ms, ..
            } = exchange.status
            else {
                continue;
            };
            if exchange.replies.len() < MAX_REPLIES {
                let (head, body) = match frame {
                    DeviceFrame::G2 { head, body, .. } | DeviceFrame::R1 { head, body, .. } => {
                        (head, body)
                    }
                };
                exchange.replies.push(Reply {
                    seq,
                    after_ms: time_ms - sent_ms,
                    head: head.into(),
                    body: body.into(),
                });
            } else {
                exchange.more_replies += 1;
            }
            changed = true;
        }
        changed
    }

    fn decode(&mut self, event: &Value, time_ms: i64) -> Option<DeviceFrame> {
        let raw = event
            .pointer("/data/hex")
            .and_then(Value::as_str)
            .and_then(|hex| even_emulator_core::util::hex_to_bytes(hex).ok())?;
        match event.get("device").and_then(Value::as_str)? {
            "g2" => {
                let message = self.g2_frames.feed(&raw, Some(time_ms))?;
                let name = message_for_sid(message.sid);
                let mut head = match &name {
                    Some(name) => format!("0x{:02X} {name}", message.sid),
                    None => format!("0x{:02X}", message.sid),
                };
                if message.result_code != 0 {
                    let code = message.result_code;
                    match error_code_name(code) {
                        Some(error) => head.push_str(&format!(" · error {code} {error}")),
                        None => head.push_str(&format!(" · error {code}")),
                    }
                }
                let body = match decode_message(&message.payload, name.as_deref(), schema(), true) {
                    Ok(fields) => model::compact_json(&readable(fields), REPLY_CHARS),
                    Err(_) => {
                        model::truncate_text(&model::hex_encode(&message.payload), REPLY_CHARS)
                    }
                };
                Some(DeviceFrame::G2 {
                    sid: message.sid,
                    head,
                    body,
                })
            }
            "r1" => {
                let frame = decode_frame_struct(&raw, None, false, false).ok()?;
                let head = format!(
                    "{} · status {} · serial {}",
                    frame.command_name(),
                    frame.status,
                    frame.serial
                );
                let body = if frame.payload.is_empty() {
                    String::new()
                } else {
                    model::truncate_text(&model::hex_encode(&frame.payload), REPLY_CHARS)
                };
                Some(DeviceFrame::R1 {
                    route: [frame.module, frame.cmd, frame.sub],
                    head,
                    body,
                })
            }
            _ => None,
        }
    }
}

/// Shows each decoded enum, `{"value": 4, "name": "AUTHENTICATION"}`, as `"AUTHENTICATION (4)"`.
fn readable(value: Value) -> Value {
    match value {
        Value::Object(map) => {
            if map.len() == 2
                && let (Some(Value::String(name)), Some(number)) =
                    (map.get("name"), map.get("value"))
                && number.is_number()
            {
                return Value::String(format!("{name} ({number})"));
            }
            Value::Object(
                map.into_iter()
                    .map(|(key, value)| (key, readable(value)))
                    .collect(),
            )
        }
        Value::Array(items) => Value::Array(items.into_iter().map(readable).collect()),
        other => other,
    }
}

fn event_seq(event: &Value) -> Option<u64> {
    event.get("seq").and_then(Value::as_u64)
}

#[cfg(test)]
mod tests {
    use super::*;
    use even_emulator_core::g2::frame::encode_frame;
    use serde_json::json;

    fn request(replies: ReplyFilter) -> Request {
        Request {
            source: "test-send",
            label: "Test".into(),
            method: "g2_message",
            params: json!({"message": "DevCfgDataPackage"}),
            replies,
        }
    }

    fn sent(since_seq: u64, time_ms: i64) -> Option<CallOutcome> {
        Some(CallOutcome {
            since_seq,
            time_ms: Some(time_ms),
            result: Ok(json!({"frames_sent": 1})),
        })
    }

    fn g2_event(seq: u64, time_ms: i64, sid: u8, payload: &[u8]) -> Value {
        let frame = encode_frame(payload, sid, 0, 247, 0, 1, 2).remove(0);
        json!({
            "seq": seq, "time_ms": time_ms, "device": "g2", "channel": "tx", "kind": "wire_out",
            "data": {"hex": model::hex_encode(&frame)},
        })
    }

    fn log_event(seq: u64, time_ms: i64) -> Value {
        json!({"seq": seq, "time_ms": time_ms, "device": "g2", "channel": "uart", "kind": "log", "data": {"line": "x"}})
    }

    #[test]
    #[cfg_attr(not(feature = "full-schema-tests"), ignore = "requires externally supplied full wire schema")]
    fn a_device_frame_after_the_request_is_its_reply() {
        let mut history = History::default();
        let id = history.begin(request(ReplyFilter::G2 { sid: Some(0x80) }));
        assert!(history.is_pending("test-send"));
        history.finish(id, sent(10, 1_000), 0);
        assert!(!history.is_pending("test-send"));

        // DevCfgDataPackage { commandId: 4 } on SID 0x80.
        let events = VecDeque::from([
            g2_event(9, 990, 0x80, &[0x08, 0x04]),
            log_event(11, 1_010),
            g2_event(12, 1_120, 0x80, &[0x08, 0x04]),
            g2_event(13, 1_130, 0x09, &[0x08, 0x01]),
        ]);
        assert!(history.observe(&events));

        let exchange = history.exchanges().next().unwrap();
        assert_eq!(exchange.replies.len(), 1, "{:?}", exchange.replies);
        let reply = &exchange.replies[0];
        assert_eq!(reply.seq, 12);
        assert_eq!(reply.after_ms, 120);
        assert_eq!(reply.head.as_ref(), "0x80 DevCfgDataPackage");
        assert!(
            reply.body.contains(r#""commandId":"AUTHENTICATION (4)""#),
            "{}",
            reply.body
        );

        // Seen events are not filed twice.
        assert!(!history.observe(&events));
    }

    #[test]
    fn frames_outside_the_reply_window_or_before_the_request_are_not_replies() {
        let mut history = History::default();
        let id = history.begin(request(ReplyFilter::G2 { sid: None }));
        history.finish(id, sent(10, 1_000), 0);
        let events = VecDeque::from([
            g2_event(8, 900, 0x80, &[0x08, 0x04]),
            g2_event(20, 1_000 + REPLY_WINDOW_MS + 1, 0x80, &[0x08, 0x04]),
        ]);
        assert!(!history.observe(&events));
        assert!(history.exchanges().next().unwrap().replies.is_empty());
    }

    #[test]
    fn a_reply_that_beats_the_host_answer_is_still_filed() {
        let mut history = History::default();
        let id = history.begin(request(ReplyFilter::G2 { sid: Some(0x80) }));
        let events = VecDeque::from([g2_event(11, 1_050, 0x80, &[0x08, 0x04])]);
        assert!(!history.observe(&events));
        history.finish(id, sent(10, 1_000), 0);
        assert!(history.observe(&events));
        assert_eq!(history.exchanges().next().unwrap().replies.len(), 1);
    }

    #[test]
    fn the_reply_window_closes_on_the_device_clock() {
        let mut history = History::default();
        let id = history.begin(request(ReplyFilter::G2 { sid: Some(0x80) }));
        history.finish(id, sent(10, 1_000), 0);
        let listening = |history: &History| {
            matches!(
                history.exchanges().next().unwrap().status,
                Status::Sent {
                    listening: true,
                    ..
                }
            )
        };
        assert!(!history.close_reply_windows(1_000 + REPLY_WINDOW_MS));
        assert!(listening(&history));
        assert!(history.close_reply_windows(1_001 + REPLY_WINDOW_MS));
        assert!(!listening(&history));
        assert!(!history.close_reply_windows(9_999_999));
    }

    #[test]
    fn a_reply_goes_to_the_newest_matching_request() {
        let mut history = History::default();
        let first = history.begin(request(ReplyFilter::G2 { sid: Some(0x80) }));
        history.finish(first, sent(10, 1_000), 0);
        let second = history.begin(request(ReplyFilter::G2 { sid: Some(0x09) }));
        history.finish(second, sent(11, 1_050), 0);
        history.observe(&VecDeque::from([g2_event(12, 1_100, 0x80, &[0x08, 0x04])]));

        let replies: Vec<(u64, usize)> = history
            .exchanges()
            .map(|x| (x.id, x.replies.len()))
            .collect();
        assert_eq!(replies, vec![(second, 0), (first, 1)]);
    }

    #[test]
    fn failures_keep_their_message_and_clearing_keeps_pending_requests() {
        let mut history = History::default();
        let failed = history.begin(request(ReplyFilter::None));
        history.finish(
            failed,
            Some(CallOutcome {
                since_seq: 0,
                time_ms: None,
                result: Err("unknown message".into()),
            }),
            0,
        );
        let lost = history.begin(request(ReplyFilter::None));
        history.finish(lost, None, 0);
        let pending = history.begin(request(ReplyFilter::None));

        let statuses: Vec<Status> = history.exchanges().map(|x| x.status.clone()).collect();
        assert_eq!(
            statuses,
            vec![
                Status::Pending,
                Status::Failed("The devices are not running.".into()),
                Status::Failed("unknown message".into()),
            ]
        );
        history.clear();
        assert_eq!(
            history.exchanges().map(|x| x.id).collect::<Vec<_>>(),
            vec![pending]
        );
    }

    #[test]
    fn a_relaunched_session_is_read_from_its_first_event() {
        let mut history = History::default();
        let old = g2_event(500, 120, 0x80, &[0x08, 0x05]);
        history.observe(&VecDeque::from([old.clone()]));
        let id = history.begin(request(ReplyFilter::G2 { sid: Some(0x80) }));
        history.finish(id, sent(2, 100), 0);

        // The previous session's events stay in the feed ahead of the new session's.
        let events = VecDeque::from([old, g2_event(3, 150, 0x80, &[0x08, 0x04])]);
        assert!(history.observe(&events));
        let replies = &history.exchanges().next().unwrap().replies;
        assert_eq!(replies.iter().map(|r| r.seq).collect::<Vec<_>>(), vec![3]);
    }
}
