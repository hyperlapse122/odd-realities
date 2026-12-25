//! The device window: the G2 lens, its touchpad, the R1 ring, and the phone connection.

use super::mac_mic;
use super::{DEVICE_CONTEXT, Panel, RestartDevices, TogglePause};
use crate::attend::{Attendance, Setup};
use crate::device_host::DeviceHost;
use crate::host::{BridgeInfo, BridgeStatus, DeviceInput, Lifecycle, RingGesture, TouchGesture};
use crate::lens::{self, CANVAS_H, CANVAS_W, FRAME_X, FRAME_Y, LENS_H, LENS_W};
use crate::stroke::{Axis, CLICK_RUN_GAP, Stroke, StrokeRecognizer};
use crate::wake::WakeOutcome;
use even_emulator_core::backend::BootStage;
use even_emulator_core::harness::Answer;
use gpui_kit::component::{
    ActiveTheme as _, Disableable as _, IconName, Selectable as _, Sizable as _, StyledExt as _,
    alert::Alert,
    button::{Button, ButtonVariants as _},
    clipboard::Clipboard,
    h_flex,
    label::Label,
    menu::DropdownMenu as _,
    spinner::Spinner,
    stepper::{Stepper, StepperItem},
    switch::Switch,
    tag::Tag,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Entity, FocusHandle, Hsla, ImageSource,
    InteractiveElement as _, IntoElement, KeyBinding, MouseButton, MouseDownEvent, MouseUpEvent,
    ParentElement as _, Pixels, Point, Render, RenderImage, SharedString,
    StatefulInteractiveElement as _, Styled as _, Subscription, Task, TestSupportExt as _, Window,
    actions, div, img, px, rems, size,
};
use std::sync::Arc;
use std::time::Instant;

actions!(
    even_device,
    [
        TouchClick,
        TouchDouble,
        TouchTriple,
        TouchLong,
        TouchScrollUp,
        TouchScrollDown,
        RingTap,
        HeyEven,
        AttendMatches,
        AttendDiffers,
        AttendSkip
    ]
);

pub(super) fn key_bindings() -> Vec<KeyBinding> {
    let context = Some(DEVICE_CONTEXT);
    vec![
        KeyBinding::new("space", TouchClick, context),
        KeyBinding::new("enter", TouchDouble, context),
        KeyBinding::new("t", TouchTriple, context),
        KeyBinding::new("l", TouchLong, context),
        KeyBinding::new("up", TouchScrollUp, context),
        KeyBinding::new("down", TouchScrollDown, context),
        KeyBinding::new("r", RingTap, context),
        KeyBinding::new("h", HeyEven, context),
        KeyBinding::new("y", AttendMatches, context),
        KeyBinding::new("n", AttendDiffers, context),
        KeyBinding::new("s", AttendSkip, context),
    ]
}

/// Device time advanced by one press of Step while paused.
const STEP_MS: u32 = 100;
const ZOOMS: [u32; 2] = [1, 2];
const BOOT_STEPS: [(BootStage, &str); 5] = [
    (BootStage::Launching, "Renode"),
    (BootStage::FirmwareBoot, "Firmware"),
    (BootStage::BleReady, "Bluetooth"),
    (BootStage::UiStart, "UI"),
    (BootStage::FirstFrame, "First frame"),
];

fn stage_label(stage: BootStage) -> &'static str {
    match stage {
        BootStage::Stopped => "Stopped",
        BootStage::Launching => "Starting Renode",
        BootStage::FirmwareBoot => "Booting firmware",
        BootStage::BleReady => "Bluetooth ready",
        BootStage::UiStart => "Starting the UI",
        BootStage::FirstFrame => "Running",
    }
}

fn touch_input(stroke: Stroke) -> TouchGesture {
    match stroke {
        Stroke::Clicks(count) => TouchGesture::from_click_count(count),
        Stroke::Long => TouchGesture::Long,
        Stroke::SwipeBack => TouchGesture::ScrollUp,
        Stroke::SwipeForward => TouchGesture::ScrollDown,
    }
}

fn ring_input(stroke: Stroke) -> RingGesture {
    match stroke {
        Stroke::Clicks(count) => RingGesture::from_click_count(count),
        Stroke::Long => RingGesture::Long,
        Stroke::SwipeBack => RingGesture::SwipeUp,
        Stroke::SwipeForward => RingGesture::SwipeDown,
    }
}

/// "RP6YKHXW" as "RP6Y-KHXW", easier to read aloud and type.
fn grouped_code(code: &str) -> String {
    if code.len() == 8 {
        format!("{}-{}", &code[..4], &code[4..])
    } else {
        code.to_string()
    }
}

/// Pointer surface that turns presses into gestures. Click runs wait `CLICK_RUN_GAP` so a
/// double click is not sent as two clicks.
struct Surface {
    recognizer: StrokeRecognizer,
    pending_clicks: Option<Task<()>>,
}

impl Surface {
    fn new(axis: Axis) -> Self {
        Self {
            recognizer: StrokeRecognizer::new(axis),
            pending_clicks: None,
        }
    }
}

struct LensImage {
    frame: Arc<[u8]>,
    scale: u32,
    image: Arc<RenderImage>,
}

enum MicState {
    Idle,
    Recording(std::sync::mpsc::Sender<()>),
    Stopping { _stop: std::sync::mpsc::Sender<()> },
    ReadingFixture,
    Sending,
    Done(Result<(), String>),
}

pub struct DeviceView {
    host: Entity<DeviceHost>,
    focus: FocusHandle,
    zoom: u32,
    lens_image: Option<LensImage>,
    touchpad: Surface,
    ring: Surface,
    ring_worn: bool,
    mic: MicState,
    mic_task: Option<Task<()>>,
    /// The card of an attended test run, which then takes every device input.
    attendance: Option<Entity<Attendance>>,
    _observe: Subscription,
}

impl DeviceView {
    pub fn new(host: Entity<DeviceHost>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let observe = cx.observe(&host, |this, host, cx| {
            if matches!(
                this.mic,
                MicState::Recording(_) | MicState::Stopping { .. } | MicState::ReadingFixture
            ) && !host.read(cx).can_send_mic()
            {
                this.mic_task = None;
                this.mic = MicState::Done(Err(
                    "Mic audio cancelled because the devices stopped running.".into(),
                ));
            }
            cx.notify();
        });
        let focus = cx.focus_handle();
        window.focus(&focus, cx);
        Self {
            host,
            focus,
            zoom: 1,
            lens_image: None,
            touchpad: Surface::new(Axis::Horizontal),
            ring: Surface::new(Axis::Vertical),
            ring_worn: true,
            mic: MicState::Idle,
            mic_task: None,
            attendance: None,
            _observe: observe,
        }
    }

    /// Changes the lens zoom and grows or shrinks the window by the lens's change in size, the
    /// way a device simulator does.
    fn set_zoom(&mut self, zoom: u32, window: &mut Window, cx: &mut Context<Self>) {
        if zoom == self.zoom {
            return;
        }
        let grow = |extent: u32| px(extent as f32 * (zoom as f32 - self.zoom as f32));
        let current = window.viewport_size();
        window.resize(size(
            current.width + grow(CANVAS_W),
            current.height + grow(CANVAS_H),
        ));
        self.zoom = zoom;
        cx.notify();
    }

    pub(super) fn attend(&mut self, setup: Setup, cx: &mut Context<Self>) {
        let host = self.host.clone();
        let focus = self.focus.clone();
        self.attendance = Some(cx.new(|cx| Attendance::new(host, setup, focus, cx)));
    }

    fn answer(&self, answer: Answer, cx: &mut Context<Self>) {
        if let Some(attendance) = &self.attendance {
            attendance.update(cx, |attendance, cx| attendance.answer(answer, cx));
        }
    }

    /// Whether the devices got the input. An attended test takes only the one it asked for.
    fn send(&self, input: DeviceInput, cx: &mut Context<Self>) -> bool {
        match &self.attendance {
            Some(attendance) => attendance.update(cx, |attendance, cx| {
                attendance.answer(Answer::Input(input), cx)
            }),
            None => {
                self.host.update(cx, |host, cx| host.input(input, cx));
                true
            }
        }
    }

    fn release(
        &mut self,
        ring: bool,
        position: Point<Pixels>,
        click_count: usize,
        cx: &mut Context<Self>,
    ) {
        let surface = if ring {
            &mut self.ring
        } else {
            &mut self.touchpad
        };
        let Some(stroke) = surface.recognizer.release(
            (position.x.into(), position.y.into()),
            Instant::now(),
            click_count,
        ) else {
            return;
        };
        let input_for = move |stroke| {
            if ring {
                DeviceInput::Ring(ring_input(stroke))
            } else {
                DeviceInput::Touchpad(touch_input(stroke))
            }
        };
        if let Stroke::Clicks(_) = stroke {
            let task = cx.spawn(async move |this, cx| {
                cx.background_executor().timer(CLICK_RUN_GAP).await;
                this.update(cx, |this, cx| {
                    let surface = if ring {
                        &mut this.ring
                    } else {
                        &mut this.touchpad
                    };
                    surface.pending_clicks = None;
                    this.send(input_for(stroke), cx);
                    cx.notify();
                })
                .ok();
            });
            surface.pending_clicks = Some(task);
        } else {
            surface.pending_clicks = None;
            self.send(input_for(stroke), cx);
        }
        cx.notify();
    }

    fn press(
        &mut self,
        ring: bool,
        event: &MouseDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let surface = if ring {
            &mut self.ring
        } else {
            &mut self.touchpad
        };
        // A new press continues a click run; the run is sent when it ends.
        surface.pending_clicks = None;
        surface.recognizer.press(
            (event.position.x.into(), event.position.y.into()),
            Instant::now(),
        );
        window.focus(&self.focus, cx);
        cx.notify();
    }

    /// The lens frame as an image at the window's pixel scale, rebuilt only when the frame or
    /// the scale changed.
    fn lens_image(&mut self, window: &mut Window, cx: &mut App) -> Option<Arc<RenderImage>> {
        let frame = self.host.read(cx).lens()?.fb4.clone();
        let scale = (self.zoom as f32 * window.scale_factor()).ceil().max(1.0) as u32;
        if let Some(current) = &self.lens_image
            && Arc::ptr_eq(&current.frame, &frame)
            && current.scale == scale
        {
            return Some(current.image.clone());
        }
        let image = Arc::new(lens::render_image(&frame, scale).ok()?);
        if let Some(old) = self.lens_image.replace(LensImage {
            frame,
            scale,
            image: image.clone(),
        }) {
            cx.drop_image(old.image, Some(window));
        }
        Some(image)
    }

    fn render_toolbar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let host = self.host.read(cx);
        let ready = host.is_ready();
        let running = host.is_running();
        let attended = host.attended();
        let theme = cx.theme();
        let status = match host.lifecycle() {
            Lifecycle::Booting => Tag::secondary()
                .small()
                .child(host.stage().map_or("Starting", stage_label)),
            Lifecycle::Failed(_) => Tag::danger().small().child("Stopped with an error"),
            Lifecycle::Stopped => Tag::secondary().small().child("Stopped"),
            // The clock only moves while the run moves it, which is not a pause to end.
            Lifecycle::Ready(_) if attended => Tag::secondary().small().child("Attended test"),
            Lifecycle::Ready(_) if !running => Tag::warning().small().child("Paused"),
            Lifecycle::Ready(info) => match host.stage() {
                Some(stage) if stage < BootStage::FirstFrame && info.executes_firmware => {
                    Tag::warning().small().child("Waiting for the first frame")
                }
                _ => Tag::success().small().child("Running"),
            },
        };
        let speed = host
            .clock()
            .speed
            .filter(|_| running && ready)
            .map_or("–".to_string(), |speed| format!("{speed:.2}×"));
        let time = format!("{:.1} s", host.clock().time_ms as f64 / 1000.0);
        h_flex()
            .id("device-toolbar")
            .w_full()
            .px_3()
            .py_2()
            .gap_2()
            .items_center()
            .border_b_1()
            .border_color(theme.border)
            .child(
                Button::new("run-pause")
                    .small()
                    .icon(if running {
                        IconName::Pause
                    } else {
                        IconName::Play
                    })
                    .label(if running { "Pause" } else { "Run" })
                    .disabled(!ready || attended)
                    .tooltip_with_action(
                        if running {
                            "Pause the devices"
                        } else {
                            "Run the devices"
                        },
                        &TogglePause,
                        None,
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.host.update(cx, |host, cx| {
                            let running = host.is_running();
                            host.set_running(!running, cx);
                        });
                    })),
            )
            .child(
                Button::new("step")
                    .small()
                    .ghost()
                    .label("Step")
                    .tooltip(format!("Advance {STEP_MS} ms of device time"))
                    .disabled(!ready || running || attended)
                    .on_click(cx.listener(|this, _, _, cx| this.host.read(cx).step(STEP_MS))),
            )
            .child(
                Button::new("restart")
                    .small()
                    .ghost()
                    .icon(IconName::RotateCw)
                    .label("Restart")
                    .tooltip_with_action("Restart both devices", &RestartDevices, None)
                    .disabled(attended || matches!(host.lifecycle(), Lifecycle::Booting))
                    .on_click(cx.listener(|this, _, _, cx| {
                        this.host.update(cx, |host, cx| host.restart(cx));
                    })),
            )
            .child(div().id("device-status").test_support().child(status))
            .child(
                Label::new(speed)
                    .id("device-speed")
                    .text_sm()
                    .font_family(theme.mono_font_family.clone())
                    .text_color(theme.muted_foreground),
            )
            .child(
                Label::new(time)
                    .id("device-time")
                    .text_sm()
                    .font_family(theme.mono_font_family.clone())
                    .text_color(theme.muted_foreground),
            )
            .child(div().flex_1())
            .child(
                Button::new("windows")
                    .small()
                    .ghost()
                    .label("Windows")
                    .dropdown_caret(true)
                    .dropdown_menu(|menu, _, _| {
                        Panel::ALL.iter().fold(menu, |menu, panel| {
                            menu.menu(format!("{}…", panel.title()), panel.action())
                        })
                    }),
            )
    }

    fn render_lens(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let zoom = self.zoom;
        let zoomed = |extent: u32| px((extent * zoom) as f32);
        let image = self.lens_image(window, cx);
        let host = self.host.read(cx);
        let lifecycle = host.lifecycle().clone();
        let stage = host.stage();
        let muted = cx.theme().muted_foreground;
        let unlit: Hsla = gpui_kit::black();
        let display_off = !host.display_on();
        let overlay = match (&lifecycle, &image) {
            (Lifecycle::Failed(_), _) => None,
            (Lifecycle::Ready(_), Some(_)) if display_off => Some(
                v_flex()
                    .id("lens-display-off")
                    .test_support()
                    .size_full()
                    .items_center()
                    .justify_center()
                    .gap_1()
                    .child(Label::new("Display off").text_sm().text_color(muted))
                    .child(
                        Label::new("Double-click the touchpad to wake the glasses.")
                            .text_xs()
                            .text_color(muted),
                    )
                    .into_any_element(),
            ),
            (_, Some(_)) => None,
            (Lifecycle::Booting, None) | (Lifecycle::Ready(_), None) => Some(
                v_flex()
                    .size_full()
                    .items_center()
                    .justify_center()
                    .gap_2()
                    .child(Spinner::new())
                    .child(
                        Label::new(format!(
                            "{}…",
                            stage.map_or("Starting the devices", stage_label)
                        ))
                        .text_sm()
                        .text_color(muted),
                    )
                    .into_any_element(),
            ),
            (Lifecycle::Stopped, None) => None,
        };
        // A hairline just outside the framebuffer marks its edge without covering a lens pixel.
        let hairline = px(1.);
        let frame_outline = div()
            .absolute()
            .left(zoomed(FRAME_X) - hairline)
            .top(zoomed(FRAME_Y) - hairline)
            .w(zoomed(LENS_W) + hairline * 2.)
            .h(zoomed(LENS_H) + hairline * 2.)
            .border_1()
            .border_color(cx.theme().muted_foreground.opacity(0.5));
        let frame = div()
            .id("device-lens-frame")
            .test_support()
            .absolute()
            .left(zoomed(FRAME_X))
            .top(zoomed(FRAME_Y))
            .w(zoomed(LENS_W))
            .h(zoomed(LENS_H))
            .when_some(image, |this, image| {
                this.child(img(ImageSource::Render(image)).size_full())
            });
        div()
            .id("device-lens")
            .test_support()
            .w(zoomed(CANVAS_W))
            .h(zoomed(CANVAS_H))
            .relative()
            .flex_shrink_0()
            .bg(unlit)
            .rounded(cx.theme().radius)
            .overflow_hidden()
            .child(frame_outline)
            .child(frame)
            .when_some(overlay, |this, overlay| {
                this.child(div().absolute().inset_0().child(overlay))
            })
    }

    fn render_failure(&self, message: String, cx: &mut Context<Self>) -> impl IntoElement {
        let firmware_hint = message.to_ascii_lowercase().contains("firmware");
        let renode_hint = message.contains("Renode");
        // An attended test ends with its devices; only a new one starts them again.
        let attended = self.host.read(cx).attended();
        let again = if attended {
            "run the test again"
        } else {
            "try again"
        };
        v_flex()
            .id("device-failure")
            .test_support()
            .gap_2()
            .w(px((CANVAS_W * self.zoom) as f32))
            .child(Alert::error("device-error", message).title("The devices could not start"))
            .when(firmware_hint, |this| {
                this.child(
                    Label::new(format!(
                        "Fetch the firmware with `python3 knowledge/tools/update/fetch_firmware.py ensure --device all`, then {again}.",
                    ))
                    .text_sm(),
                )
            })
            .when(renode_hint, |this| {
                this.child(
                    Label::new(format!(
                        "Install Renode, or pass --renode with its path, then {again}."
                    ))
                    .text_sm(),
                )
            })
            .when(!attended, |this| {
                this.child(
                    h_flex().gap_2().child(
                        Button::new("relaunch")
                            .small()
                            .label("Try again")
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.host.update(cx, |host, cx| host.relaunch(cx));
                            })),
                    ),
                )
            })
    }

    fn render_boot_steps(&self, cx: &mut Context<Self>) -> Option<impl IntoElement> {
        let host = self.host.read(cx);
        let booting = matches!(host.lifecycle(), Lifecycle::Booting);
        let stage = host.stage()?;
        if !booting && stage >= BootStage::FirstFrame {
            return None;
        }
        if !matches!(host.lifecycle(), Lifecycle::Booting | Lifecycle::Ready(_)) {
            return None;
        }
        let index = BOOT_STEPS
            .iter()
            .position(|(s, _)| *s == stage)
            .unwrap_or(0);
        Some(
            Stepper::new("boot-stages")
                .small()
                .selected_index(index)
                .items(
                    BOOT_STEPS
                        .iter()
                        .map(|(_, label)| StepperItem::new().child(*label)),
                ),
        )
    }

    fn start_mic(&mut self, fixture: bool, cx: &mut Context<Self>) {
        if !fixture && let MicState::Recording(stop) = &self.mic {
            let _ = stop.send(());
            self.mic = MicState::Stopping {
                _stop: stop.clone(),
            };
            cx.notify();
            return;
        }
        if self.mic_task.is_some() || !self.host.read(cx).can_send_mic() {
            return;
        }
        let fixture_path = std::env::var_os(mac_mic::FIXTURE_ENV);
        let (stop, stopped) = std::sync::mpsc::channel();
        let (capture_reply, captured) = futures::channel::oneshot::channel();
        std::thread::spawn(move || {
            let result = if fixture {
                fixture_path
                    .ok_or_else(|| "Mic fixture path is missing.".into())
                    .and_then(|path| mac_mic::fixture(std::path::Path::new(&path)))
            } else {
                mac_mic::capture(stopped)
            };
            let _ = capture_reply.send(result);
        });
        self.mic = if fixture {
            MicState::ReadingFixture
        } else {
            MicState::Recording(stop)
        };
        self.mic_task = Some(cx.spawn(async move |this, cx| {
            let pcm = captured
                .await
                .unwrap_or_else(|_| Err("Mic capture worker stopped.".into()));
            let result = match pcm {
                Err(err) => Err(err),
                Ok(pcm) => {
                    let send = this.update(cx, |this, cx| {
                        if !this.host.read(cx).can_send_mic() {
                            return None;
                        }
                        this.mic = MicState::Sending;
                        cx.notify();
                        Some(this.host.read(cx).change(move |session| {
                            let payload = serde_json::json!({
                                "lens": "left",
                                "path": "i2s0",
                                "format": "pcm16le",
                                "clear": true,
                                "data": pcm
                            });
                            session
                                .inject("g2", "mic_pcm", payload)
                                .map(|_| ())
                                .map_err(|err| err.to_string())
                        }))
                    });
                    match send {
                        Ok(Some(reply)) => reply.await.unwrap_or_else(|refused| {
                            Err(format!("Mic audio was not sent: {refused}."))
                        }),
                        _ => Err("Mic audio requires running dual G2 firmware.".into()),
                    }
                }
            };
            let _ = this.update(cx, |this, cx| {
                this.mic_task = None;
                this.mic = MicState::Done(result);
                cx.notify();
            });
        }));
        cx.notify();
    }

    fn render_touchpad(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let ready = self.host.read(cx).is_ready();
        let pressed = self.touchpad.recognizer.is_pressed();
        let width = px((CANVAS_W * self.zoom) as f32);
        let gesture_button = |gesture: TouchGesture, action: &dyn gpui_kit::Action| {
            Button::new(SharedString::from(
                format!("touch-{gesture:?}").to_lowercase(),
            ))
            .xsmall()
            .outline()
            .label(gesture.label())
            .disabled(!ready)
            .tooltip_with_action(gesture.label(), action, Some(DEVICE_CONTEXT))
            .on_click(cx.listener(move |this, _, _, cx| {
                this.send(DeviceInput::Touchpad(gesture), cx);
            }))
        };
        v_flex()
            .gap_2()
            .w(width)
            .child(
                h_flex()
                    .id("touchpad")
                    .test_support()
                    .h(rems(3.5))
                    .w_full()
                    .px_3()
                    .items_center()
                    .justify_between()
                    .rounded(theme.radius_lg)
                    .border_1()
                    .border_color(theme.border)
                    .bg(if pressed {
                        theme.secondary_active
                    } else {
                        theme.secondary
                    })
                    .when(!ready, |this| this.opacity(0.5))
                    .child(
                        Label::new("← Scroll up")
                            .text_xs()
                            .text_color(theme.muted_foreground),
                    )
                    .child(
                        Label::new("Touchpad: click, double-click, hold, or drag")
                            .text_sm()
                            .text_color(theme.secondary_foreground),
                    )
                    .child(
                        Label::new("Scroll down →")
                            .text_xs()
                            .text_color(theme.muted_foreground),
                    )
                    .when(ready, |this| {
                        this.on_mouse_down(
                            MouseButton::Left,
                            cx.listener(|this, event: &MouseDownEvent, window, cx| {
                                this.press(false, event, window, cx)
                            }),
                        )
                        .on_mouse_up(
                            MouseButton::Left,
                            cx.listener(|this, event: &MouseUpEvent, _, cx| {
                                this.release(false, event.position, event.click_count, cx)
                            }),
                        )
                        .on_mouse_up_out(
                            MouseButton::Left,
                            cx.listener(|this, event: &MouseUpEvent, _, cx| {
                                this.release(false, event.position, event.click_count, cx)
                            }),
                        )
                    }),
            )
            .child(
                h_flex()
                    .gap_1()
                    .flex_wrap()
                    .child(gesture_button(TouchGesture::Click, &TouchClick))
                    .child(gesture_button(TouchGesture::Double, &TouchDouble))
                    .child(gesture_button(TouchGesture::Triple, &TouchTriple))
                    .child(gesture_button(TouchGesture::Long, &TouchLong))
                    .child(gesture_button(TouchGesture::ScrollUp, &TouchScrollUp))
                    .child(gesture_button(TouchGesture::ScrollDown, &TouchScrollDown)),
            )
            .child(
                h_flex()
                    .gap_2()
                    .flex_wrap()
                    .items_center()
                    .child(
                        Label::new("Voice")
                            .text_xs()
                            .text_color(theme.muted_foreground),
                    )
                    .child(
                        Button::new("hey-even")
                            .xsmall()
                            .outline()
                            .label("Hey Even")
                            .disabled(!ready)
                            .tooltip_with_action(
                                "Say Hey Even to the glasses",
                                &HeyEven,
                                Some(DEVICE_CONTEXT),
                            )
                            .on_click(cx.listener(|this, _, _, cx| {
                                this.send(DeviceInput::HeyEven, cx);
                            })),
                    )
                    .child(
                        Button::new("mac-mic")
                            .xsmall()
                            .outline()
                            .label(match self.mic {
                                MicState::Recording(_) => "Stop & send",
                                MicState::Stopping { .. } => "Stopping mic",
                                MicState::ReadingFixture => "Reading mic fixture",
                                MicState::Sending => "Sending mic audio",
                                _ => "Record Mac mic",
                            })
                            .disabled(
                                !cfg!(target_os = "macos")
                                    || !self.host.read(cx).can_send_mic()
                                    || matches!(
                                        self.mic,
                                        MicState::Stopping { .. }
                                            | MicState::ReadingFixture
                                            | MicState::Sending
                                    ),
                            )
                            .on_click(cx.listener(|this, _, _, cx| this.start_mic(false, cx))),
                    )
                    .when(std::env::var_os(mac_mic::FIXTURE_ENV).is_some(), |row| {
                        row.child(
                            Button::new("mac-mic-fixture")
                                .xsmall()
                                .outline()
                                .label("Send mic fixture")
                                .disabled(
                                    self.mic_task.is_some() || !self.host.read(cx).can_send_mic(),
                                )
                                .on_click(cx.listener(|this, _, _, cx| this.start_mic(true, cx))),
                        )
                    }),
            )
            .when(!matches!(self.mic, MicState::Idle), |panel| {
                let (message, color) = match &self.mic {
                    MicState::Recording(_) => {
                        ("Recording Mac mic (up to 5 s)".into(), theme.danger)
                    }
                    MicState::Stopping { .. } => {
                        ("Stopping Mac mic".into(), theme.muted_foreground)
                    }
                    MicState::ReadingFixture => {
                        ("Reading mic fixture".into(), theme.muted_foreground)
                    }
                    MicState::Sending => (
                        "Sending mic audio to the left lens".into(),
                        theme.muted_foreground,
                    ),
                    MicState::Done(Ok(())) => ("Mic audio queued".into(), theme.muted_foreground),
                    MicState::Done(Err(error)) => (error.clone(), theme.danger),
                    MicState::Idle => unreachable!(),
                };
                panel.child(
                    div()
                        .id("mac-mic-status")
                        .max_w(width)
                        .text_xs()
                        .text_color(color)
                        .child(message),
                )
            })
    }

    fn render_ring(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let host = self.host.read(cx);
        let has_ring = match host.lifecycle() {
            Lifecycle::Ready(info) => info.has("r1"),
            _ => false,
        };
        let pressed = self.ring.recognizer.is_pressed();
        let ring_button = |gesture: RingGesture| {
            Button::new(SharedString::from(
                format!("ring-{gesture:?}").to_lowercase(),
            ))
            .xsmall()
            .outline()
            .label(gesture.label())
            .disabled(!has_ring)
            .on_click(cx.listener(move |this, _, _, cx| {
                this.send(DeviceInput::Ring(gesture), cx);
            }))
        };
        card("ring-card", cx)
            .child(
                h_flex()
                    .justify_between()
                    .items_center()
                    .child(Label::new("R1 ring").text_sm().font_semibold())
                    .child(
                        Switch::new("ring-worn")
                            .small()
                            .label("Worn")
                            .checked(host.readings().wear.unwrap_or(self.ring_worn))
                            .disabled(!has_ring)
                            .on_change(cx.listener(|this, worn: &bool, _, cx| {
                                if this.send(DeviceInput::RingWorn(*worn), cx) {
                                    this.ring_worn = *worn;
                                }
                                cx.notify();
                            })),
                    ),
            )
            .child(
                h_flex().justify_center().child(
                    div()
                        .id("ring-surface")
                        .test_support()
                        .size(rems(7.))
                        .rounded_full()
                        .border_4()
                        .border_color(theme.border)
                        .bg(if pressed {
                            theme.secondary_active
                        } else {
                            theme.secondary
                        })
                        .flex()
                        .items_center()
                        .justify_center()
                        .when(!has_ring, |this| this.opacity(0.5))
                        .child(
                            v_flex()
                                .items_center()
                                .child(Label::new("Tap · hold").text_xs())
                                .child(Label::new("drag ↕").text_xs()),
                        )
                        .when(has_ring, |this| {
                            this.on_mouse_down(
                                MouseButton::Left,
                                cx.listener(|this, event: &MouseDownEvent, window, cx| {
                                    this.press(true, event, window, cx)
                                }),
                            )
                            .on_mouse_up(
                                MouseButton::Left,
                                cx.listener(|this, event: &MouseUpEvent, _, cx| {
                                    this.release(true, event.position, event.click_count, cx)
                                }),
                            )
                            .on_mouse_up_out(
                                MouseButton::Left,
                                cx.listener(|this, event: &MouseUpEvent, _, cx| {
                                    this.release(true, event.position, event.click_count, cx)
                                }),
                            )
                        }),
                ),
            )
            .child(
                h_flex()
                    .gap_1()
                    .flex_wrap()
                    .children(RingGesture::ALL.map(ring_button)),
            )
            .when(!host.readings().ring.is_empty(), |this| {
                let readings = &host.readings().ring;
                let (metrics, details) = readings.split_at(8);
                this.child(
                    v_flex()
                        .id("ring-readings")
                        .test_support()
                        .gap_1()
                        .children(metrics.chunks(2).map(|row| {
                            h_flex().gap_2().children(row.iter().map(|(label, value)| {
                                div()
                                    .flex_1()
                                    .min_w_0()
                                    .child(device_reading(label, value, cx))
                            }))
                        }))
                        .children(
                            details
                                .iter()
                                .map(|(label, value)| device_reading(label, value, cx)),
                        ),
                )
            })
            .when(!has_ring && host.is_ready(), |this| {
                this.child(
                    Label::new("No R1 firmware is running.")
                        .text_xs()
                        .text_color(theme.muted_foreground),
                )
            })
    }

    fn render_connection(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let muted = theme.muted_foreground;
        let card =
            card("connection-card", cx).child(Label::new("Phone app").text_sm().font_semibold());
        match self.host.read(cx).bridge().clone() {
            BridgeStatus::Off => card.child(
                Label::new("The bridge is off. Start with --bridge lan to let the app connect.")
                    .text_xs()
                    .text_color(muted),
            ),
            BridgeStatus::Failed(message) => {
                card.child(Alert::error("bridge-error", message).title("The bridge did not start"))
            }
            BridgeStatus::Listening(info) => card.children(connection_rows(&info, cx)),
        }
    }

    fn render_status_bar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let host = self.host.read(cx);
        let backend = match host.lifecycle() {
            Lifecycle::Ready(info) => format!("{} · original firmware", info.backend),
            _ => "renode".to_string(),
        };
        let clock = host.clock();
        let frame = host.lens().map_or("No frame yet".to_string(), |frame| {
            if frame.is_firmware() {
                format!("Frame {} · {:.1} fps", frame.seq, clock.frames_per_sec)
            } else {
                "Diagnostic canvas".to_string()
            }
        });
        let latency = clock
            .input_to_frame_ms
            .map(|ms| format!("Next frame +{ms:.0} ms"));
        let wake = host.wake_outcome().map(wake_text);
        let heard_last = host
            .last_input()
            .is_some_and(|report| report.input == DeviceInput::HeyEven);
        let input = host.last_input().map(|report| match &report.result {
            Ok(()) => {
                let sent = format!(
                    "{}: sent in {:.0} ms",
                    report.input.label(),
                    report.queued_ms + report.apply_ms
                );
                match &wake {
                    Some(wake) if heard_last => format!("{sent} · {wake}"),
                    _ => sent,
                }
            }
            Err(err) => format!("{}: {err}", report.input.label()),
        });
        // A later input replaces the Hey Even text above, so its answer stands on its own.
        let wake = wake.filter(|_| !heard_last);
        let text = |id: &'static str, value: String| {
            Label::new(value)
                .id(id)
                .text_xs()
                .text_color(theme.muted_foreground)
        };
        h_flex()
            .id("device-status-bar")
            .w_full()
            .px_3()
            .py_1()
            .gap_3()
            .border_t_1()
            .border_color(theme.border)
            .child(text("status-backend", backend))
            .child(text("status-frame", frame))
            .when_some(latency, |this, latency| {
                this.child(text("status-latency", latency))
            })
            .child(div().flex_1())
            .when_some(wake, |this, wake| {
                this.child(text("status-wake", format!("Hey Even: {wake}")))
            })
            .when_some(input, |this, input| this.child(text("status-input", input)))
    }
}

fn wake_text(outcome: &WakeOutcome) -> String {
    match outcome {
        WakeOutcome::Waiting => "waiting for the glasses".into(),
        WakeOutcome::Woke => "Even AI woke".into(),
        WakeOutcome::Refused(reason) => format!("firmware ignored it: {reason}"),
    }
}

fn card(id: &'static str, cx: &App) -> gpui_kit::Stateful<gpui_kit::Div> {
    v_flex()
        .id(id)
        .gap_3()
        .p_3()
        .w_full()
        .bg(cx.theme().group_box)
        .border_1()
        .border_color(cx.theme().border)
        .rounded(cx.theme().radius_lg)
}

fn connection_rows(info: &BridgeInfo, cx: &App) -> Vec<AnyElement> {
    let theme = cx.theme();
    let muted = theme.muted_foreground;
    let mono = theme.mono_font_family.clone();
    let caption = |text: &'static str| Label::new(text).text_xs().text_color(muted);
    let addresses: Vec<String> = if info.lan && !info.lan_urls.is_empty() {
        info.lan_urls.clone()
    } else {
        vec![info.url.clone()]
    };
    let clients = match info.clients {
        0 => Tag::secondary().small().child("No app connected"),
        1 => Tag::success().small().child("1 app connected"),
        n => Tag::success().small().child(format!("{n} apps connected")),
    };
    let mut rows = Vec::new();
    #[cfg(feature = "driver")]
    let show_pairing = crate::matrix::Matrix::from_env().is_none();
    #[cfg(not(feature = "driver"))]
    let show_pairing = true;
    if show_pairing {
        rows.push(
            v_flex()
                .gap_1()
                .child(caption("Pairing code"))
                .child(
                    h_flex()
                        .gap_2()
                        .items_center()
                        .child(
                            Label::new(grouped_code(&info.pairing_code))
                                .id("pairing-code")
                                .text_xl()
                                .font_semibold()
                                .font_family(mono.clone()),
                        )
                        .child(
                            Clipboard::new("copy-pairing-code")
                                .value(info.pairing_code.clone())
                                .tooltip("Copy the pairing code"),
                        ),
                )
                .into_any_element(),
        );
    }
    rows.push(
        v_flex()
            .gap_1()
            .child(caption(if info.lan {
                "Address"
            } else {
                "Address (local only)"
            }))
            .children(addresses.into_iter().map(|url| {
                Label::new(url)
                    .text_xs()
                    .font_family(mono.clone())
                    .into_any_element()
            }))
            .into_any_element(),
    );
    if let Some(instance) = &info.mdns_instance {
        rows.push(
            v_flex()
                .gap_1()
                .child(caption("Found on the network as"))
                .child(Label::new(instance.clone()).text_xs())
                .into_any_element(),
        );
    }
    rows.push(
        div()
            .id("bridge-clients")
            .test_support()
            .child(clients)
            .into_any_element(),
    );
    rows
}

impl Render for DeviceView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let failure = match self.host.read(cx).lifecycle() {
            Lifecycle::Failed(message) => Some(message.clone()),
            _ => None,
        };
        let lens = self.render_lens(window, cx).into_any_element();
        let boot_steps = self
            .render_boot_steps(cx)
            .map(IntoElement::into_any_element);
        let zoom = self.zoom;
        v_flex()
            .id("device-root")
            .key_context(DEVICE_CONTEXT)
            .track_focus(&self.focus)
            .on_action(cx.listener(|this, _: &TouchClick, _, cx| {
                this.send(DeviceInput::Touchpad(TouchGesture::Click), cx);
            }))
            .on_action(cx.listener(|this, _: &TouchDouble, _, cx| {
                this.send(DeviceInput::Touchpad(TouchGesture::Double), cx);
            }))
            .on_action(cx.listener(|this, _: &TouchTriple, _, cx| {
                this.send(DeviceInput::Touchpad(TouchGesture::Triple), cx);
            }))
            .on_action(cx.listener(|this, _: &TouchLong, _, cx| {
                this.send(DeviceInput::Touchpad(TouchGesture::Long), cx);
            }))
            .on_action(cx.listener(|this, _: &TouchScrollUp, _, cx| {
                this.send(DeviceInput::Touchpad(TouchGesture::ScrollUp), cx);
            }))
            .on_action(cx.listener(|this, _: &TouchScrollDown, _, cx| {
                this.send(DeviceInput::Touchpad(TouchGesture::ScrollDown), cx);
            }))
            .on_action(cx.listener(|this, _: &HeyEven, _, cx| {
                this.send(DeviceInput::HeyEven, cx);
            }))
            .on_action(
                cx.listener(|this, _: &AttendMatches, _, cx| this.answer(Answer::Matches, cx)),
            )
            .on_action(
                cx.listener(|this, _: &AttendDiffers, _, cx| this.answer(Answer::Differs, cx)),
            )
            .on_action(cx.listener(|this, _: &AttendSkip, _, cx| this.answer(Answer::Skip, cx)))
            .on_action(cx.listener(|this, _: &RingTap, _, cx| {
                this.send(DeviceInput::Ring(RingGesture::Tap), cx);
            }))
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .child(self.render_toolbar(cx))
            .child(
                h_flex()
                    .id("device-body")
                    .flex_1()
                    .min_h_0()
                    .items_start()
                    .gap_4()
                    .p_4()
                    .overflow_scroll()
                    .child(
                        v_flex()
                            .gap_3()
                            .flex_shrink_0()
                            .child(lens)
                            .child(
                                h_flex()
                                    .gap_1()
                                    .items_center()
                                    .child(
                                        Label::new("Zoom")
                                            .text_xs()
                                            .text_color(cx.theme().muted_foreground),
                                    )
                                    .children(ZOOMS.map(|z| {
                                        Button::new(SharedString::from(format!("zoom-{z}")))
                                            .xsmall()
                                            .ghost()
                                            .label(format!("{z}×"))
                                            .selected(zoom == z)
                                            .on_click(cx.listener(move |this, _, window, cx| {
                                                this.set_zoom(z, window, cx)
                                            }))
                                    })),
                            )
                            .when_some(boot_steps, |this, steps| this.child(steps))
                            .when_some(failure, |this, message| {
                                this.child(self.render_failure(message, cx))
                            })
                            .child(self.render_touchpad(cx)),
                    )
                    .child(
                        v_flex()
                            .gap_3()
                            .w(rems(18.))
                            .flex_shrink_0()
                            .children(self.attendance.clone())
                            .child(self.render_ring(cx))
                            .when_some(
                                self.host.read(cx).readings().g2_ota.as_deref(),
                                |this, ota| {
                                    this.child(
                                        card("g2-ota-card", cx)
                                            .child(device_reading("G2 OTA", ota, cx)),
                                    )
                                },
                            )
                            .child(self.render_connection(cx)),
                    ),
            )
            .child(self.render_status_bar(cx))
    }
}

fn device_reading(label: &'static str, value: &str, cx: &App) -> impl IntoElement {
    h_flex()
        .gap_1()
        .items_center()
        .text_xs()
        .child(
            div()
                .flex_shrink_0()
                .text_color(cx.theme().muted_foreground)
                .child(label),
        )
        .child(
            div()
                .min_w_0()
                .truncate()
                .child(SharedString::from(value.to_owned())),
        )
}
