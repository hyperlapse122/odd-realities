//! Inspector window: each device's state and sensors, the backend, and the session snapshot.
//!
//! The snapshot is the one expensive read: on Renode it holds the session for a few hundred
//! milliseconds, and the host thread runs nothing else meanwhile. So this window reads it only
//! while it is open: when it opens or the devices start, after each injection, on Refresh, and,
//! with auto-refresh on, one second after the previous read finished.

mod controls;
mod panels;
mod snapshot;

use super::common::{UiId, label, mono_label};
use crate::device_host::DeviceHost;
use crate::host::Lifecycle;
use crate::model;
use controls::{Injection, LEVELS, TOGGLES};
use gpui_kit::component::{
    ActiveTheme as _, Disableable as _, Icon, IconName, Sizable as _, StyledExt as _,
    button::{Button, ButtonVariants as _},
    clipboard::Clipboard,
    h_flex,
    list::ListItem,
    progress::Progress,
    scroll::ScrollableElement as _,
    slider::{Slider, SliderEvent, SliderState},
    switch::Switch,
    tag::Tag,
    tree::{TreeEvent, TreeState, tree},
    v_flex,
};
use gpui_kit::{
    AnyElement, AnyWindowHandle, App, AppContext as _, Context, ElementId, Entity,
    InteractiveElement as _, IntoElement, ParentElement as _, Render, SharedString, Styled as _,
    Subscription, Task, TestSupportExt as _, Window, div, rems,
};
use serde_json::Value;
use snapshot::{device_value, tree_items};
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::rc::Rc;
use std::time::{Duration, Instant};

/// The pause between one auto-refresh finishing and the next one starting.
const AUTO_REFRESH_GAP: Duration = Duration::from_secs(1);
/// Characters of a string value a tree row shows; Copy JSON has all of it.
const VALUE_PREVIEW_CHARS: usize = 120;
/// The lens is exported at twice its 576x288 size.
const EXPORT_SCALE: usize = 2;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Device {
    G2,
    R1,
}

impl Device {
    const ALL: [Device; 2] = [Device::G2, Device::R1];

    fn key(self) -> &'static str {
        match self {
            Device::G2 => "g2",
            Device::R1 => "r1",
        }
    }

    fn title(self) -> &'static str {
        match self {
            Device::G2 => "G2 glasses",
            Device::R1 => "R1 ring",
        }
    }
}

/// The backend facts that do not change while the devices run.
struct Backend {
    status: Value,
    capabilities: Value,
}

struct Snapshot {
    value: Value,
    took: Duration,
}

/// The snapshot reads. The last good snapshot stays on screen while the next one loads.
#[derive(Default)]
struct SnapshotFeed {
    latest: Option<Snapshot>,
    error: Option<SharedString>,
    /// The read in flight.
    fetch: Option<Task<()>>,
    /// A refresh was asked for while a read was in flight, so it may miss a change.
    again: bool,
    auto: bool,
    /// The next auto-refresh, waiting out its gap.
    next: Option<Task<()>>,
}

/// The newest outcome of a device's injections, shown under its controls.
struct Activity {
    text: SharedString,
    failed: bool,
}

struct LevelControl {
    state: Entity<SliderState>,
    dragging: bool,
}

pub struct InspectorView {
    host: Entity<DeviceHost>,
    /// This window, for the slider setters, which take one.
    window: AnyWindowHandle,
    ready: bool,
    backend: Option<Backend>,
    snapshot: SnapshotFeed,
    tree: Entity<TreeState>,
    /// Expanded tree rows by JSON pointer, kept across snapshots.
    expanded: HashSet<SharedString>,
    /// Each tree row's value preview by JSON pointer.
    previews: Rc<HashMap<SharedString, SharedString>>,
    levels: Vec<LevelControl>,
    toggles: HashMap<&'static str, bool>,
    /// Controls whose injection is in flight.
    busy: HashSet<&'static str>,
    activity: HashMap<Device, Activity>,
    _subscriptions: Vec<Subscription>,
}

impl InspectorView {
    pub fn new(host: Entity<DeviceHost>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let tree = cx.new(|cx| TreeState::new(cx));
        let mut subscriptions = vec![
            cx.observe(&host, |this, _, cx| this.host_changed(cx)),
            cx.subscribe(&tree, |this, _, event: &TreeEvent, _| match event {
                TreeEvent::Expanded(id) => {
                    this.expanded.insert(id.clone());
                }
                TreeEvent::Collapsed(id) => {
                    this.expanded.remove(id);
                }
            }),
        ];
        let levels = LEVELS
            .iter()
            .enumerate()
            .map(|(ix, level)| {
                let state = cx.new(|_| {
                    SliderState::new()
                        .min(level.min)
                        .max(level.max)
                        .step(level.step)
                        .default_value(level.initial)
                });
                subscriptions.push(cx.subscribe(&state, move |this, _, event, cx| {
                    this.level_event(ix, event, cx)
                }));
                LevelControl {
                    state,
                    dragging: false,
                }
            })
            .collect();
        let mut this = Self {
            host,
            window: window.window_handle(),
            ready: false,
            backend: None,
            snapshot: SnapshotFeed::default(),
            tree,
            expanded: HashSet::new(),
            previews: Rc::default(),
            levels,
            toggles: TOGGLES.iter().map(|toggle| (toggle.id, false)).collect(),
            busy: HashSet::new(),
            activity: HashMap::new(),
            _subscriptions: subscriptions,
        };
        this.host_changed(cx);
        this
    }

    pub fn host(&self) -> &Entity<DeviceHost> {
        &self.host
    }

    /// Reads the backend and the snapshot each time the devices become ready.
    fn host_changed(&mut self, cx: &mut Context<Self>) {
        let ready = self.host.read(cx).is_ready();
        if ready == self.ready {
            return;
        }
        self.ready = ready;
        if ready {
            self.read_backend(cx);
            self.refresh_snapshot(cx);
        }
        cx.notify();
    }

    fn read_backend(&mut self, cx: &mut Context<Self>) {
        let read = self
            .host
            .read(cx)
            .call(|session| (session.status(), session.capabilities()));
        cx.spawn(async move |this, cx| {
            if let Some((status, capabilities)) = read.await {
                this.update(cx, |this, cx| {
                    this.backend = Some(Backend {
                        status,
                        capabilities,
                    });
                    cx.notify();
                })
                .ok();
            }
        })
        .detach();
    }

    fn refresh_snapshot(&mut self, cx: &mut Context<Self>) {
        if self.snapshot.fetch.is_some() {
            self.snapshot.again = true;
            return;
        }
        self.snapshot.next = None;
        let read = self.host.read(cx).call(|session| {
            let started = Instant::now();
            let value = session.snapshot();
            Snapshot {
                value,
                took: started.elapsed(),
            }
        });
        self.snapshot.fetch = Some(cx.spawn(async move |this, cx| {
            let snapshot = read.await;
            this.update(cx, |this, cx| this.snapshot_read(snapshot, cx))
                .ok();
        }));
        cx.notify();
    }

    fn snapshot_read(&mut self, snapshot: Option<Snapshot>, cx: &mut Context<Self>) {
        self.snapshot.fetch = None;
        match snapshot {
            Some(snapshot) => {
                self.snapshot.error = None;
                self.show_snapshot(snapshot, cx);
            }
            None => self.snapshot.error = Some("The devices are not running.".into()),
        }
        if std::mem::take(&mut self.snapshot.again) {
            self.refresh_snapshot(cx);
        } else if self.snapshot.auto {
            self.snapshot.next = Some(cx.spawn(async move |this, cx| {
                cx.background_executor().timer(AUTO_REFRESH_GAP).await;
                this.update(cx, |this, cx| this.refresh_snapshot(cx)).ok();
            }));
        }
        cx.notify();
    }

    fn show_snapshot(&mut self, snapshot: Snapshot, cx: &mut Context<Self>) {
        let changed = self
            .snapshot
            .latest
            .as_ref()
            .is_none_or(|latest| latest.value != snapshot.value);
        if changed {
            let mut previews = HashMap::new();
            let items = tree_items(&snapshot.value, &self.expanded, &mut previews);
            self.previews = Rc::new(previews);
            self.tree.update(cx, |tree, cx| {
                let selected = tree.selected_item().map(|item| item.id.clone());
                tree.set_items(items, cx);
                let index = selected.and_then(|id| tree.index_of(&id));
                tree.set_selected_index(index, cx);
            });
            self.sync_controls(&snapshot.value, cx);
        }
        self.snapshot.latest = Some(snapshot);
    }

    /// Moves the sliders and switches to the levels the devices report, except a slider the
    /// user is dragging. A level past a slider's end, such as no heart rate while the ring is
    /// off the finger, keeps its value and puts the thumb at that end.
    fn sync_controls(&mut self, snapshot: &Value, cx: &mut Context<Self>) {
        for (level, control) in LEVELS.iter().zip(&self.levels) {
            let Some(current) = device_value(snapshot, level.device, level.reads)
                .and_then(Value::as_f64)
                .map(|current| current as f32)
                .filter(|_| !control.dragging)
            else {
                continue;
            };
            if control.state.read(cx).value().end() != current {
                let state = control.state.clone();
                self.window
                    .update(cx, |_, window, cx| {
                        state.update(cx, |state, cx| state.set_value(current, window, cx))
                    })
                    .ok();
            }
        }
        for toggle in &TOGGLES {
            if let Some(on) =
                device_value(snapshot, toggle.device, toggle.reads).and_then(|value| {
                    value.as_bool().or_else(|| match value.as_u64() {
                        Some(0) => Some(false),
                        Some(1) => Some(true),
                        _ => None,
                    })
                })
            {
                self.toggles.insert(toggle.id, on);
            }
        }
    }

    fn set_auto_refresh(&mut self, auto: bool, cx: &mut Context<Self>) {
        self.snapshot.auto = auto;
        if auto {
            self.refresh_snapshot(cx);
        } else {
            self.snapshot.next = None;
        }
        cx.notify();
    }

    fn level_event(&mut self, ix: usize, event: &SliderEvent, cx: &mut Context<Self>) {
        match event {
            SliderEvent::Change(_) => self.levels[ix].dragging = true,
            SliderEvent::Release(value) => {
                self.levels[ix].dragging = false;
                let level = &LEVELS[ix];
                let value = value.end();
                self.inject(
                    level.id,
                    level.device,
                    format!("{} {}", level.label, level.format(value)),
                    (level.inject)(value),
                    cx,
                );
            }
        }
        cx.notify();
    }

    fn inject(
        &mut self,
        control: &'static str,
        device: Device,
        summary: String,
        (kind, payload): Injection,
        cx: &mut Context<Self>,
    ) {
        self.busy.insert(control);
        self.activity.insert(
            device,
            Activity {
                text: format!("{summary}: sending…").into(),
                failed: false,
            },
        );
        let host = self.host.read(cx);
        let refusal = host.refusal();
        let sent = host.change(move |session| {
            let started = Instant::now();
            session
                .inject(device.key(), kind, payload)
                .map(|_| started.elapsed())
                .map_err(|err| err.to_string())
        });
        cx.spawn(async move |this, cx| {
            let sent = sent.await;
            this.update(cx, |this, cx| {
                this.busy.remove(control);
                let (text, failed) = match sent {
                    Some(Ok(took)) => (
                        format!("{summary}: applied in {} ms", took.as_millis()),
                        false,
                    ),
                    Some(Err(err)) => (format!("{summary}: {err}"), true),
                    None => (format!("{summary}: {refusal}"), true),
                };
                this.activity.insert(
                    device,
                    Activity {
                        text: text.into(),
                        failed,
                    },
                );
                this.refresh_snapshot(cx);
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn reset(&mut self, device: Device, cx: &mut Context<Self>) {
        let control = match device {
            Device::G2 => "reset-g2",
            Device::R1 => "reset-r1",
        };
        self.busy.insert(control);
        let host = self.host.read(cx);
        let refusal = host.refusal();
        let reset = host.change(move |session| {
            session
                .reset(Some(device.key()))
                .map(|_| ())
                .map_err(|err| err.to_string())
        });
        cx.spawn(async move |this, cx| {
            let reset = reset.await;
            this.update(cx, |this, cx| {
                this.busy.remove(control);
                let (text, failed) = match reset {
                    Some(Ok(())) => ("Reset".to_string(), false),
                    Some(Err(err)) => (format!("Reset failed: {err}"), true),
                    None => (format!("Reset failed: {refusal}"), true),
                };
                this.activity.insert(
                    device,
                    Activity {
                        text: text.into(),
                        failed,
                    },
                );
                this.refresh_snapshot(cx);
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// Asks where to save the lens, then writes it as a PNG.
    fn export_lens(&mut self, cx: &mut Context<Self>) {
        let directory = dirs_desktop();
        let chosen = cx.prompt_for_new_path(&directory, Some("g2-lens.png"));
        let host = self.host.clone();
        cx.spawn(async move |this, cx| {
            let Ok(Ok(Some(path))) = chosen.await else {
                return;
            };
            let png = host.read_with(cx, |host, _| {
                host.call(|session| {
                    session
                        .screenshot_png("g2", EXPORT_SCALE)
                        .map_err(|err| err.to_string())
                })
            });
            let written = match png.await {
                Some(Ok(png)) => std::fs::write(&path, png)
                    .map_err(|err| format!("Couldn’t write {}: {err}", path.display())),
                Some(Err(err)) => Err(err),
                None => Err("the devices are not running".to_string()),
            };
            this.update(cx, |this, cx| {
                let (text, failed) = match written {
                    Ok(()) => (format!("Lens saved to {}", path.display()), false),
                    Err(err) => (format!("Lens export failed: {err}"), true),
                };
                this.activity.insert(
                    Device::G2,
                    Activity {
                        text: text.into(),
                        failed,
                    },
                );
                cx.notify();
            })
            .ok();
        })
        .detach();
    }
}

fn dirs_desktop() -> PathBuf {
    std::env::var_os("HOME")
        .map(|home| PathBuf::from(home).join("Desktop"))
        .filter(|path| path.is_dir())
        .unwrap_or_else(std::env::temp_dir)
}
