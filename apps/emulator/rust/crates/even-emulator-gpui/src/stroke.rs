//! Turns a pointer press on the touchpad strip or the ring into a gesture: a click run, a
//! long press, or a swipe along the surface's axis.

use std::time::{Duration, Instant};

/// A press held this long without moving is a long press.
pub const LONG_PRESS: Duration = Duration::from_millis(500);
/// A run of clicks ends when no further click starts within this time.
pub const CLICK_RUN_GAP: Duration = Duration::from_millis(300);
/// Movement along the axis, in logical pixels, that makes a press a swipe.
pub const SWIPE_DISTANCE: f32 = 24.0;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stroke {
    /// `count` quick clicks; the caller waits `CLICK_RUN_GAP` before acting on it.
    Clicks(usize),
    Long,
    /// Movement toward the start of the axis (left or up).
    SwipeBack,
    /// Movement toward the end of the axis (right or down).
    SwipeForward,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Axis {
    Horizontal,
    Vertical,
}

#[derive(Debug)]
pub struct StrokeRecognizer {
    axis: Axis,
    press: Option<((f32, f32), Instant)>,
}

impl StrokeRecognizer {
    pub fn new(axis: Axis) -> Self {
        Self { axis, press: None }
    }

    pub fn is_pressed(&self) -> bool {
        self.press.is_some()
    }

    pub fn press(&mut self, position: (f32, f32), at: Instant) {
        self.press = Some((position, at));
    }

    /// The gesture for the press that ends at `position`; `None` without a press.
    /// `click_count` is the platform's count of quick successive clicks.
    pub fn release(
        &mut self,
        position: (f32, f32),
        at: Instant,
        click_count: usize,
    ) -> Option<Stroke> {
        let (start, pressed_at) = self.press.take()?;
        let travel = match self.axis {
            Axis::Horizontal => position.0 - start.0,
            Axis::Vertical => position.1 - start.1,
        };
        Some(if travel <= -SWIPE_DISTANCE {
            Stroke::SwipeBack
        } else if travel >= SWIPE_DISTANCE {
            Stroke::SwipeForward
        } else if at.saturating_duration_since(pressed_at) >= LONG_PRESS {
            Stroke::Long
        } else {
            Stroke::Clicks(click_count.max(1))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_clicks_long_presses_and_swipes() {
        let t0 = Instant::now();
        let mut strip = StrokeRecognizer::new(Axis::Horizontal);
        strip.press((100.0, 10.0), t0);
        assert_eq!(
            strip.release((104.0, 30.0), t0 + Duration::from_millis(90), 2),
            Some(Stroke::Clicks(2))
        );
        strip.press((100.0, 10.0), t0);
        assert_eq!(
            strip.release((101.0, 10.0), t0 + LONG_PRESS, 1),
            Some(Stroke::Long)
        );
        strip.press((100.0, 10.0), t0);
        assert_eq!(
            strip.release((60.0, 10.0), t0 + Duration::from_millis(900), 1),
            Some(Stroke::SwipeBack)
        );
        assert_eq!(strip.release((0.0, 0.0), t0, 1), None);

        let mut ring = StrokeRecognizer::new(Axis::Vertical);
        ring.press((50.0, 50.0), t0);
        assert_eq!(
            ring.release((80.0, 90.0), t0 + Duration::from_millis(100), 1),
            Some(Stroke::SwipeForward)
        );
    }
}
