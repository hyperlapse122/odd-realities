//! Drawing: the backend, device and note cards on the left and the snapshot pane on the right.

use super::controls::{LEVELS, TOGGLES, TRIGGERS};
use super::snapshot::{device_facts, dfu_progress};
use super::*;

impl InspectorView {
    fn render_backend(&self, cx: &App) -> AnyElement {
        let theme = cx.theme();
        let mut card = card("backend-card", cx).child(section_title("backend", "Backend"));
        let Some(backend) = &self.backend else {
            return card
                .child(
                    label("backend-pending", "Read when the devices start")
                        .text_sm()
                        .text_color(theme.muted_foreground),
                )
                .into_any_element();
        };
        let status = &backend.status;
        let name = model::get_str(status, &["backend"]).unwrap_or("unknown");
        let mut facts = vec![("Backend", format!("{name} · original firmware"))];
        if let Some(devices) = status.get("devices").and_then(Value::as_array) {
            let devices: Vec<&str> = devices.iter().filter_map(Value::as_str).collect();
            facts.push(("Devices", devices.join(", ")));
        }
        if let Some(seed) = model::get_path(status, &["config", "seed"]) {
            facts.push(("Seed", seed.to_string()));
        }
        if let Some(firmware) =
            model::get_path(status, &["config", "firmware_resolved"]).and_then(Value::as_object)
        {
            let files: Vec<String> = firmware
                .values()
                .filter_map(Value::as_str)
                .filter_map(|path| path.rsplit('/').next().map(str::to_string))
                .collect();
            if !files.is_empty() {
                facts.push(("Firmware", files.join(", ")));
            }
        }
        card = card.child(fact_rows("backend", facts, cx));

        let features: Vec<&str> = [
            "display", "touch", "imu", "als", "mic", "ble", "ota", "dfu", "sensors", "storage",
        ]
        .into_iter()
        .filter(|flag| backend.capabilities.get(*flag).and_then(Value::as_bool) == Some(true))
        .collect();
        if !features.is_empty() {
            card = card.child(
                h_flex()
                    .id("backend-features")
                    .gap_1()
                    .flex_wrap()
                    .children(
                        features
                            .into_iter()
                            .map(|feature| Tag::secondary().xsmall().child(feature)),
                    ),
            );
        }
        card.into_any_element()
    }

    /// The backend's own notes on what it models. Renode's run long, so they come after the
    /// devices.
    fn render_notes(&self, cx: &App) -> Option<AnyElement> {
        let notes: Vec<&str> = self
            .backend
            .as_ref()?
            .capabilities
            .get("notes")
            .and_then(Value::as_array)?
            .iter()
            .filter_map(Value::as_str)
            .collect();
        if notes.is_empty() {
            return None;
        }
        let muted = cx.theme().muted_foreground;
        Some(
            card("backend-notes", cx)
                .child(section_title("backend-notes", "Backend notes"))
                .children(notes.into_iter().enumerate().map(|(ix, note)| {
                    label(("backend-note", ix), note.to_string())
                        .text_xs()
                        .text_color(muted)
                }))
                .into_any_element(),
        )
    }

    fn render_device(&self, device: Device, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let muted = theme.muted_foreground;
        let ready = self.ready;
        let reset_id = match device {
            Device::G2 => "reset-g2",
            Device::R1 => "reset-r1",
        };
        let mut actions = h_flex().gap_1();
        if device == Device::G2 {
            actions = actions.child(
                Button::new("export-lens")
                    .xsmall()
                    .ghost()
                    .label("Export lens…")
                    .disabled(!ready)
                    .on_click(cx.listener(|this, _, _, cx| this.export_lens(cx))),
            );
        }
        actions = actions.child(
            Button::new(reset_id)
                .xsmall()
                .ghost()
                .icon(IconName::RotateCw)
                .label("Reset")
                .tooltip(format!("Restart the {} only", device.title()))
                .disabled(!ready)
                .loading(self.busy.contains(reset_id))
                .on_click(cx.listener(move |this, _, _, cx| this.reset(device, cx))),
        );

        let mut card = card(("device", device.key()), cx).child(
            h_flex()
                .gap_2()
                .child(section_title(device.key(), device.title()))
                .child(div().flex_1())
                .child(actions),
        );

        let snapshot = self.snapshot.latest.as_ref().map(|latest| &latest.value);
        let facts = snapshot
            .map(|value| device_facts(value, device))
            .unwrap_or_default();
        if facts.is_empty() {
            card = card.child(
                label(
                    ("facts-empty", device.key()),
                    if snapshot.is_some() {
                        "This backend reports no state for it."
                    } else {
                        "No snapshot yet"
                    },
                )
                .text_sm()
                .text_color(muted),
            );
        } else {
            card = card.child(fact_rows(device.key(), facts, cx));
        }
        if device == Device::R1
            && let Some((state, percent)) = snapshot.and_then(dfu_progress)
            && state != "Idle"
        {
            card = card.child(
                v_flex()
                    .gap_1()
                    .child(
                        label(
                            "dfu-state",
                            format!("Firmware update: {state} · {percent:.0}%"),
                        )
                        .text_xs()
                        .text_color(muted),
                    )
                    .child(
                        Progress::new("dfu-progress")
                            .value(percent)
                            .accessibility_label("R1 firmware update progress"),
                    ),
            );
        }

        for (ix, level) in LEVELS
            .iter()
            .enumerate()
            .filter(|(_, l)| l.device == device)
        {
            let control = &self.levels[ix];
            let value = control.state.read(cx).value().end();
            card = card.child(
                h_flex()
                    .gap_3()
                    .child(
                        label(("level-label", level.id), level.label)
                            .w(rems(7.))
                            .flex_shrink_0()
                            .text_sm(),
                    )
                    .child(
                        div()
                            .id(("level", level.id).element_id())
                            .test_support()
                            .flex_1()
                            .min_w_0()
                            .child(
                                Slider::new(&control.state)
                                    .disabled(!ready)
                                    .accessibility_label(level.label),
                            ),
                    )
                    .child(
                        label(("level-value", level.id), level.format(value))
                            .w(rems(4.5))
                            .flex_shrink_0()
                            .text_right()
                            .text_sm(),
                    ),
            );
        }
        for toggle in TOGGLES.iter().filter(|t| t.device == device) {
            let on = self.toggles.get(toggle.id).copied().unwrap_or(false);
            let id = toggle.id;
            card = card.child(
                Switch::new(id)
                    .small()
                    .label(toggle.label)
                    .checked(on)
                    .disabled(!ready)
                    .on_click(cx.listener(move |this, on: &bool, _, cx| {
                        let toggle = TOGGLES.iter().find(|t| t.id == id).expect("known toggle");
                        this.toggles.insert(id, *on);
                        this.inject(
                            id,
                            toggle.device,
                            format!("{} {}", toggle.label, if *on { "on" } else { "off" }),
                            (toggle.inject)(*on),
                            cx,
                        );
                    })),
            );
        }
        card = card.child(
            h_flex().gap_2().flex_wrap().children(
                TRIGGERS
                    .iter()
                    .filter(|t| t.device == device)
                    .map(|trigger| {
                        let id = trigger.id;
                        Button::new(id)
                            .small()
                            .outline()
                            .label(trigger.label)
                            .disabled(!ready)
                            .loading(self.busy.contains(id))
                            .on_click(cx.listener(move |this, _, _, cx| {
                                let trigger =
                                    TRIGGERS.iter().find(|t| t.id == id).expect("known trigger");
                                this.inject(
                                    id,
                                    trigger.device,
                                    trigger.label.to_string(),
                                    (trigger.inject)(),
                                    cx,
                                );
                            }))
                    }),
            ),
        );
        if let Some(activity) = self.activity.get(&device) {
            card = card.child(
                label(("activity", device.key()), activity.text.clone())
                    .text_xs()
                    .text_color(if activity.failed { theme.danger } else { muted }),
            );
        }
        card.into_any_element()
    }

    fn render_snapshot(&self, cx: &mut Context<Self>) -> AnyElement {
        let theme = cx.theme();
        let muted = theme.muted_foreground;
        let feed = &self.snapshot;
        let meta = match (&feed.latest, &feed.error) {
            (_, Some(error)) => error.to_string(),
            (Some(latest), None) => {
                let time = model::get_i64(&latest.value, &["time_ms"]).unwrap_or(0);
                format!(
                    "At {} device time · read in {} ms",
                    model::format_time_ms(time),
                    latest.took.as_millis()
                )
            }
            (None, None) if self.ready => "Reading…".to_string(),
            (None, None) => "Waiting for the devices to start".to_string(),
        };
        // Formatted on copy, not on each render.
        let view = cx.entity().downgrade();
        let toolbar = h_flex()
            .id("snapshot-toolbar")
            .gap_2()
            .px_3()
            .py_2()
            .border_b_1()
            .border_color(theme.border)
            .child(section_title("snapshot", "Snapshot"))
            .child(div().flex_1())
            .child(
                Clipboard::new("snapshot-copy")
                    .value_fn(move |_, cx| {
                        view.read_with(cx, |this, _| {
                            this.snapshot
                                .latest
                                .as_ref()
                                .map(|latest| model::pretty(&latest.value))
                        })
                        .ok()
                        .flatten()
                        .unwrap_or_default()
                        .into()
                    })
                    .tooltip("Copy the snapshot as JSON"),
            )
            .child(
                Switch::new("snapshot-auto")
                    .small()
                    .label("Auto-refresh")
                    .checked(feed.auto)
                    .tooltip("Read the snapshot again a second after each read")
                    .on_click(cx.listener(|this, on: &bool, _, cx| this.set_auto_refresh(*on, cx))),
            )
            .child(
                Button::new("snapshot-refresh")
                    .small()
                    .icon(IconName::RefreshCw)
                    .label("Refresh")
                    .disabled(!self.ready)
                    .loading(feed.fetch.is_some())
                    .on_click(cx.listener(|this, _, _, cx| this.refresh_snapshot(cx))),
            );

        let body = if feed.latest.is_some() {
            let previews = self.previews.clone();
            div()
                .id("snapshot-tree")
                .test_support()
                .flex_1()
                .min_h_0()
                .p_1()
                .child(tree(&self.tree, move |_, entry, selected, _, cx| {
                    let item = entry.item();
                    let theme = cx.theme();
                    let chevron = entry.is_folder().then(|| {
                        Icon::new(if entry.is_expanded() {
                            IconName::ChevronDown
                        } else {
                            IconName::ChevronRight
                        })
                        .xsmall()
                        .text_color(theme.muted_foreground)
                    });
                    let preview = previews.get(&item.id).cloned().unwrap_or_default();
                    ListItem::new(ElementId::from(item.id.clone()))
                        .selected(selected)
                        .py_0()
                        .pl(rems(0.5 + 1. * entry.depth() as f32))
                        .child(
                            h_flex()
                                .gap_1()
                                .min_w_0()
                                .child(div().w(rems(1.)).flex_shrink_0().children(chevron))
                                .child(
                                    mono_label(("json", item.id.clone()), item.label.clone(), cx)
                                        .flex_shrink_0(),
                                )
                                .child(
                                    mono_label(("json-value", item.id.clone()), preview, cx)
                                        .min_w_0()
                                        .truncate()
                                        .text_color(theme.muted_foreground),
                                ),
                        )
                }))
                .into_any_element()
        } else {
            v_flex()
                .id("snapshot-empty")
                .flex_1()
                .items_center()
                .justify_center()
                .child(
                    label(
                        "snapshot-empty-text",
                        "The snapshot shows here once it is read",
                    )
                    .text_sm()
                    .text_color(muted),
                )
                .into_any_element()
        };
        v_flex()
            .id("snapshot-pane")
            .flex_1()
            .min_w_0()
            .min_h_0()
            .child(toolbar)
            .child(body)
            .child(
                label("snapshot-meta", meta)
                    .px_3()
                    .py_1()
                    .border_t_1()
                    .border_color(theme.border)
                    .truncate()
                    .text_xs()
                    .text_color(if feed.error.is_some() {
                        theme.danger
                    } else {
                        muted
                    }),
            )
            .into_any_element()
    }
}

fn card(id: impl UiId, cx: &App) -> gpui_kit::Stateful<gpui_kit::Div> {
    v_flex()
        .id(id.element_id())
        .gap_3()
        .p_3()
        .w_full()
        .bg(cx.theme().group_box)
        .border_1()
        .border_color(cx.theme().border)
        .rounded(cx.theme().radius_lg)
}

fn section_title(id: &'static str, title: &'static str) -> impl IntoElement {
    label(("section-title", id), title)
        .text_sm()
        .font_semibold()
}

/// Label and value rows on one shared label lane.
fn fact_rows(
    scope: &'static str,
    facts: Vec<(&'static str, String)>,
    cx: &App,
) -> impl IntoElement {
    let muted = cx.theme().muted_foreground;
    v_flex()
        .gap_1()
        .children(facts.into_iter().map(|(name, value)| {
            h_flex()
                .gap_3()
                .items_start()
                .child(
                    label(("fact-label", format!("{scope}-{name}")), name)
                        .w(rems(7.))
                        .flex_shrink_0()
                        .text_sm()
                        .text_color(muted),
                )
                .child(
                    label(("fact", format!("{scope}-{name}")), value)
                        .flex_1()
                        .min_w_0()
                        .text_sm(),
                )
        }))
}

impl Render for InspectorView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let lifecycle = match self.host.read(cx).lifecycle() {
            Lifecycle::Failed(message) => Some(format!("The devices stopped: {message}")),
            Lifecycle::Stopped => Some("The devices stopped.".to_string()),
            Lifecycle::Booting | Lifecycle::Ready(_) => None,
        };
        let devices: Vec<AnyElement> = Device::ALL
            .into_iter()
            .map(|device| self.render_device(device, cx))
            .collect();
        let notes = self.render_notes(cx);
        let snapshot = self.render_snapshot(cx);
        let theme = cx.theme();
        h_flex()
            .id("inspector-root")
            .size_full()
            .items_stretch()
            .bg(theme.background)
            .text_color(theme.foreground)
            .child(
                // The id sits outside the scroll container so tests and the driver can find it
                // and their wheel events still reach the container.
                v_flex()
                    .id("inspector-devices")
                    .test_support()
                    .w(rems(26.))
                    .flex_shrink_0()
                    .min_h_0()
                    .border_r_1()
                    .border_color(theme.border)
                    .child(
                        div().flex_1().min_h_0().overflow_y_scrollbar().child(
                            v_flex()
                                .gap_3()
                                .p_3()
                                .children(lifecycle.map(|message| {
                                    label("inspector-lifecycle", message)
                                        .text_sm()
                                        .text_color(theme.danger)
                                }))
                                .child(self.render_backend(cx))
                                .children(devices)
                                .children(notes),
                        ),
                    ),
            )
            .child(snapshot)
    }
}
