use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeviceEvent {
    pub seq: u64,
    pub time_ms: i64,
    pub device: String,
    pub channel: String,
    pub kind: String,
    #[serde(default)]
    pub data: Value,
}

impl DeviceEvent {
    pub fn to_json(&self) -> Value {
        serde_json::json!({
            "seq": self.seq,
            "time_ms": self.time_ms,
            "device": self.device,
            "channel": self.channel,
            "kind": self.kind,
            "data": self.data,
        })
    }
}

pub struct EventLog {
    items: Vec<DeviceEvent>,
    next_seq: u64,
    limit: usize,
}

impl Default for EventLog {
    fn default() -> Self {
        Self::new(20000)
    }
}

impl EventLog {
    pub fn new(limit: usize) -> Self {
        Self {
            items: Vec::new(),
            next_seq: 1,
            limit,
        }
    }

    pub fn add(
        &mut self,
        time_ms: i64,
        device: &str,
        channel: &str,
        kind: &str,
        data: Value,
    ) -> DeviceEvent {
        let ev = DeviceEvent {
            seq: self.next_seq,
            time_ms,
            device: device.to_string(),
            channel: channel.to_string(),
            kind: kind.to_string(),
            data,
        };
        self.next_seq += 1;
        self.items.push(ev.clone());
        if self.items.len() > self.limit {
            let overflow = self.items.len() - self.limit;
            self.items.drain(0..overflow);
        }
        ev
    }

    pub fn since(&self, seq: u64, device: Option<&str>, limit: usize) -> Vec<DeviceEvent> {
        self.items
            .iter()
            .filter(|e| e.seq > seq && device.map(|d| e.device == d).unwrap_or(true))
            .take(limit)
            .cloned()
            .collect()
    }

    pub fn tail(&self, n: usize) -> Vec<DeviceEvent> {
        let start = self.items.len().saturating_sub(n);
        self.items[start..].to_vec()
    }

    pub fn clear(&mut self) {
        self.items.clear();
    }

    pub fn last_seq(&self) -> u64 {
        self.next_seq - 1
    }
}
