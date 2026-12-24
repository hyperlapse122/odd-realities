use thiserror::Error;

#[derive(Debug, Error)]
pub enum EmulatorError {
    #[error("{device} firmware image is not available; set an explicit path in config/CLI/env")]
    FirmwareUnavailable {
        device: String,
        searched: Vec<String>,
    },
    #[error("protocol error: {0}")]
    Protocol(String),
    #[error("backend unavailable: {0}")]
    BackendUnavailable(String),
    #[error("{0}")]
    Other(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

impl EmulatorError {
    pub fn kind(&self) -> &'static str {
        match self {
            Self::FirmwareUnavailable { .. } => "FirmwareUnavailable",
            Self::Protocol(_) => "ProtocolError",
            Self::BackendUnavailable(_) => "BackendUnavailable",
            Self::Other(_) => "EmulatorError",
            Self::Io(_) => "IOException",
            Self::Json(_) => "ProtocolError",
        }
    }

    pub fn protocol(msg: impl Into<String>) -> Self {
        Self::Protocol(msg.into())
    }

    pub fn backend(msg: impl Into<String>) -> Self {
        Self::BackendUnavailable(msg.into())
    }

    pub fn other(msg: impl Into<String>) -> Self {
        Self::Other(msg.into())
    }
}

pub type Result<T> = std::result::Result<T, EmulatorError>;
