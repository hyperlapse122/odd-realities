//! The physical inputs a person can give the emulated devices, with the `inject` call each
//! one becomes. The workbench and scenario files share these names.

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TouchGesture {
    Click,
    Double,
    Triple,
    Long,
    ScrollUp,
    ScrollDown,
}

impl TouchGesture {
    /// The gesture name `inject g2 gesture` takes.
    fn wire_name(self) -> &'static str {
        match self {
            Self::Click => "click",
            Self::Double => "double_click",
            Self::Triple => "triple_click",
            Self::Long => "long_press",
            Self::ScrollUp => "scroll_up",
            Self::ScrollDown => "scroll_down",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Click => "Click",
            Self::Double => "Double",
            Self::Triple => "Triple",
            Self::Long => "Long press",
            Self::ScrollUp => "Scroll up",
            Self::ScrollDown => "Scroll down",
        }
    }

    /// Gesture for a run of `count` quick clicks.
    pub fn from_click_count(count: usize) -> Self {
        match count {
            0 | 1 => Self::Click,
            2 => Self::Double,
            _ => Self::Triple,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RingGesture {
    Tap,
    Double,
    Triple,
    Long,
    SwipeUp,
    SwipeDown,
}

impl RingGesture {
    pub const ALL: [RingGesture; 6] = [
        Self::Tap,
        Self::Double,
        Self::Triple,
        Self::Long,
        Self::SwipeUp,
        Self::SwipeDown,
    ];

    /// The gesture name `inject r1 touch` takes.
    fn wire_name(self) -> &'static str {
        match self {
            Self::Tap => "tap",
            Self::Double => "double",
            Self::Triple => "triple",
            Self::Long => "long",
            Self::SwipeUp => "swipe_up",
            Self::SwipeDown => "swipe_down",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Tap => "Tap",
            Self::Double => "Double",
            Self::Triple => "Triple",
            Self::Long => "Long press",
            Self::SwipeUp => "Swipe up",
            Self::SwipeDown => "Swipe down",
        }
    }

    pub fn from_click_count(count: usize) -> Self {
        match count {
            0 | 1 => Self::Tap,
            2 => Self::Double,
            _ => Self::Triple,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DeviceInput {
    Touchpad(TouchGesture),
    Ring(RingGesture),
    RingWorn(bool),
    HeyEven,
}

impl DeviceInput {
    /// The `inject` device, kind and payload that produce this input.
    pub fn injection(self) -> (&'static str, &'static str, Value) {
        match self {
            Self::Touchpad(gesture) => ("g2", "gesture", json!({"gesture": gesture.wire_name()})),
            Self::Ring(gesture) => ("r1", "touch", json!({"gesture": gesture.wire_name()})),
            Self::RingWorn(worn) => ("r1", "wear", json!({"worn": worn})),
            Self::HeyEven => (
                "g2",
                "hey_even",
                json!({"trigger_source": 1, "display_layer": 1}),
            ),
        }
    }

    pub fn label(self) -> String {
        match self {
            Self::Touchpad(gesture) => format!("Touchpad {}", gesture.label().to_lowercase()),
            Self::Ring(gesture) => format!("Ring {}", gesture.label().to_lowercase()),
            Self::RingWorn(true) => "Ring worn".into(),
            Self::RingWorn(false) => "Ring taken off".into(),
            Self::HeyEven => "Hey Even".into(),
        }
    }
}
