//! Events window: the structured session events, which is every feed event except the log lines
//! the Logs window shows.

use super::logs::log_source;
use crate::device_host::{DeviceHost, EventFeed};
use crate::model;
use gpui_kit::component::{
    ActiveTheme as _, Disableable as _, Icon, IconName, Sizable as _,
    button::{Button, ButtonVariants as _, Toggle, ToggleGroup, ToggleVariants as _},
    clipboard::Clipboard,
    h_flex,
    input::{Input, InputEvent, InputState},
    label::Label,
    resizable::{h_resizable, resizable_panel},
    scroll::{ScrollableElement as _, Scrollbar},
    select::{Select, SelectEvent, SelectState},
    status_bar::StatusBar,
    tooltip::Tooltip,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Entity, FocusHandle, InteractiveElement as _,
    IntoElement, KeyDownEvent, ParentElement as _, Pixels, Rems, Render, Role, ScrollEvent,
    ScrollStrategy, SharedString, StatefulInteractiveElement as _, Styled as _, Subscription,
    TestSupportExt as _, UniformListScrollHandle, Window, div, px, rems, transparent_black,
    uniform_list,
};
use serde_json::Value;
use std::collections::{BTreeSet, VecDeque};
use std::ops::Range;

const ROW_HEIGHT: Rems = Rems(1.5);
const SUMMARY_CHARS: usize = 240;

/// The feed positions of the events a window lists, oldest first, kept in step with the feed as
/// it grows at the end and drops events at the start.
///
/// An event's feed position is its index plus the feed's dropped count. It stays the same for as
/// long as the feed lives, so it identifies a row across filtering, dropping and clearing.
#[derive(Default)]
pub(super) struct FeedRows {
    rows: Vec<u64>,
    /// Feed position up to which events have been tested.
    scanned: u64,
}

/// What one `FeedRows::sync` changed.
pub(super) struct Synced {
    /// Rows removed from the start because the feed no longer holds their events.
    pub(super) removed: usize,
    /// Row indices added at the end.
    pub(super) added: Range<usize>,
}

impl FeedRows {
    /// Drops rows whose events left the feed and tests the events added since the last sync.
    pub(super) fn sync(
        &mut self,
        events: &VecDeque<Value>,
        dropped: u64,
        keep: impl Fn(&Value) -> bool,
    ) -> Synced {
        let removed = self.rows.partition_point(|&pos| pos < dropped);
        self.rows.drain(..removed);
        let start = self.rows.len();
        let end = dropped + events.len() as u64;
        for pos in self.scanned.max(dropped)..end {
            if keep(&events[(pos - dropped) as usize]) {
                self.rows.push(pos);
            }
        }
        self.scanned = end;
        Synced {
            removed,
            added: start..self.rows.len(),
        }
    }

    /// Forgets every row, so the next sync tests the whole feed again.
    pub(super) fn reset(&mut self) {
        self.rows.clear();
        self.scanned = 0;
    }

    pub(super) fn len(&self) -> usize {
        self.rows.len()
    }

    pub(super) fn is_empty(&self) -> bool {
        self.rows.is_empty()
    }

    pub(super) fn get(&self, index: usize) -> Option<u64> {
        self.rows.get(index).copied()
    }

    pub(super) fn index_of(&self, pos: u64) -> Option<usize> {
        self.rows.binary_search(&pos).ok()
    }

    pub(super) fn iter(&self) -> impl Iterator<Item = u64> + '_ {
        self.rows.iter().copied()
    }
}

/// The event at feed position `pos`, if the feed still holds it.
pub(super) fn event_at(feed: &EventFeed, pos: u64) -> Option<&Value> {
    let index = pos.checked_sub(feed.dropped())?;
    feed.events().get(usize::try_from(index).ok()?)
}

pub(super) fn event_str<'a>(event: &'a Value, key: &str) -> &'a str {
    event.get(key).and_then(Value::as_str).unwrap_or("")
}

/// Device time as seconds with milliseconds, so a column of times lines up.
pub(super) fn device_time(event: &Value) -> String {
    let ms = event
        .get("time_ms")
        .and_then(Value::as_i64)
        .unwrap_or(0)
        .max(0);
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

/// `n` with thousands separators, so a growing count stays easy to read.
pub(super) fn grouped(n: u64) -> String {
    let digits = n.to_string();
    let mut out = String::with_capacity(digits.len() + digits.len() / 3);
    for (i, digit) in digits.chars().enumerate() {
        if i > 0 && (digits.len() - i).is_multiple_of(3) {
            out.push(',');
        }
        out.push(digit);
    }
    out
}

pub(super) fn count(n: usize, one: &str, many: &str) -> String {
    format!("{} {}", grouped(n as u64), if n == 1 { one } else { many })
}

/// Moves a list's scroll offset up by the height of `rows` rows, so the rows on screen stay put
/// when rows above them leave the list.
pub(super) fn keep_in_view(scroll: &UniformListScrollHandle, rows: usize, row_height: Pixels) {
    if rows == 0 {
        return;
    }
    let state = scroll.0.borrow();
    let mut offset = state.base_handle.offset();
    offset.y = (offset.y + row_height * rows as f32).min(px(0.));
    state.base_handle.set_offset(offset);
}

/// Whether the user moved the list away from its end. False while a scroll the view asked for
/// has not been laid out yet.
pub(super) fn scrolled_away(scroll: &UniformListScrollHandle) -> bool {
    scroll.0.borrow().deferred_scroll_to_item.is_none()
        && scroll.is_scrolled_to_end() == Some(false)
}

fn is_event(event: &Value) -> bool {
    log_source(event).is_none()
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum DeviceFilter {
    #[default]
    All,
    G2,
    R1,
}

impl DeviceFilter {
    const ALL: [DeviceFilter; 3] = [DeviceFilter::All, DeviceFilter::G2, DeviceFilter::R1];

    fn label(self) -> &'static str {
        match self {
            DeviceFilter::All => "All",
            DeviceFilter::G2 => "G2",
            DeviceFilter::R1 => "R1",
        }
    }

    fn id(self) -> &'static str {
        match self {
            DeviceFilter::All => "events-device-all",
            DeviceFilter::G2 => "events-device-g2",
            DeviceFilter::R1 => "events-device-r1",
        }
    }

    fn matches(self, device: &str) -> bool {
        match self {
            DeviceFilter::All => true,
            DeviceFilter::G2 => device.eq_ignore_ascii_case("g2"),
            DeviceFilter::R1 => device.eq_ignore_ascii_case("r1"),
        }
    }
}

#[derive(Default)]
struct EventFilter {
    device: DeviceFilter,
    channel: Option<SharedString>,
    /// Lowercase search text; empty matches everything.
    query: String,
}

impl EventFilter {
    fn is_active(&self) -> bool {
        self.device != DeviceFilter::All || self.channel.is_some() || !self.query.is_empty()
    }

    fn matches(&self, event: &Value) -> bool {
        self.device.matches(event_str(event, "device"))
            && self
                .channel
                .as_ref()
                .is_none_or(|channel| event_str(event, "channel") == channel.as_ref())
            && (self.query.is_empty() || mentions(event, &self.query))
    }
}

/// Whether `query` (lowercase) appears in the event's device, channel, kind or data.
fn mentions(event: &Value, query: &str) -> bool {
    ["device", "channel", "kind"]
        .iter()
        .any(|key| event_str(event, key).to_lowercase().contains(query))
        || event
            .get("data")
            .is_some_and(|data| data.to_string().to_lowercase().contains(query))
}

fn summary(event: &Value) -> String {
    let data = event.get("data").unwrap_or(&Value::Null);
    match data.get("summary").and_then(Value::as_str) {
        Some(summary) => model::truncate_text(summary, SUMMARY_CHARS),
        None if data.is_null() => String::new(),
        None => model::compact_json(data, SUMMARY_CHARS),
    }
}

pub struct EventsView {
    feed: Entity<EventFeed>,
    /// Every structured event the feed holds, for the total count and the channel list.
    events: FeedRows,
    /// The events that pass the filter: the rows of the table.
    rows: FeedRows,
    filter: EventFilter,
    channels: BTreeSet<SharedString>,
    selected: Option<u64>,
    /// Keeps the newest row in view as events arrive. Scrolling or selecting turns it off.
    follow: bool,
    scroll: UniformListScrollHandle,
    list_focus: FocusHandle,
    search: Entity<InputState>,
    channel_select: Entity<SelectState<Vec<SharedString>>>,
    _subscriptions: [Subscription; 3],
}

impl EventsView {
    pub fn new(host: Entity<DeviceHost>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let feed = host.read(cx).feed().clone();
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search events"));
        let channel_select = cx.new(|cx| SelectState::new(Vec::new(), None, window, cx));
        let subscriptions = [
            cx.observe_in(&feed, window, |this, _, window, cx| this.sync(window, cx)),
            cx.subscribe_in(&search, window, |this, search, event, window, cx| {
                if let InputEvent::Change = event {
                    this.filter.query = search.read(cx).value().trim().to_lowercase();
                    this.refilter(window, cx);
                }
            }),
            cx.subscribe_in(
                &channel_select,
                window,
                |this, _, SelectEvent::Confirm(channel), window, cx| {
                    this.filter.channel = channel.clone();
                    this.refilter(window, cx);
                },
            ),
        ];
        let mut view = Self {
            feed,
            events: FeedRows::default(),
            rows: FeedRows::default(),
            filter: EventFilter::default(),
            channels: BTreeSet::new(),
            selected: None,
            follow: true,
            scroll: UniformListScrollHandle::new(),
            list_focus: cx.focus_handle().tab_stop(true),
            search,
            channel_select,
            _subscriptions: subscriptions,
        };
        view.sync(window, cx);
        view
    }

    fn row_height(window: &Window) -> Pixels {
        ROW_HEIGHT.to_pixels(window.rem_size())
    }

    /// Brings the rows up to date with the feed.
    fn sync(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.follow && scrolled_away(&self.scroll) {
            self.follow = false;
        }
        let feed = self.feed.read(cx);
        let (events, dropped) = (feed.events(), feed.dropped());
        let all = self.events.sync(events, dropped, is_event);
        let mut new_channel = false;
        for pos in self.events.iter().skip(all.added.start) {
            let channel = event_str(&events[(pos - dropped) as usize], "channel");
            if !self.channels.contains(channel) {
                self.channels
                    .insert(SharedString::from(channel.to_string()));
                new_channel = true;
            }
        }
        let filter = &self.filter;
        let shown = self.rows.sync(events, dropped, |event| {
            is_event(event) && filter.matches(event)
        });
        if self.selected.is_some_and(|pos| pos < dropped) {
            self.selected = None;
        }
        if new_channel {
            self.update_channel_items(window, cx);
        }
        if self.follow {
            self.scroll_to_end();
        } else {
            keep_in_view(&self.scroll, shown.removed, Self::row_height(window));
        }
        cx.notify();
    }

    /// Tests the whole feed again after the filter changed. The selection stays when its event
    /// still passes.
    fn refilter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.rows.reset();
        self.sync(window, cx);
        match self.selected.and_then(|pos| self.rows.index_of(pos)) {
            Some(index) if !self.follow => {
                self.scroll.scroll_to_item(index, ScrollStrategy::Center)
            }
            Some(_) => {}
            None => self.selected = None,
        }
    }

    fn update_channel_items(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let channels: Vec<SharedString> = self.channels.iter().cloned().collect();
        let selected = self.filter.channel.clone();
        self.channel_select.update(cx, |select, cx| {
            select.set_items(channels, window, cx);
            if let Some(channel) = &selected {
                select.set_selected_value(channel, window, cx);
            }
        });
    }

    fn scroll_to_end(&self) {
        if let Some(last) = self.rows.len().checked_sub(1) {
            self.scroll.scroll_to_item(last, ScrollStrategy::Bottom);
        }
    }

    fn set_follow(&mut self, follow: bool, cx: &mut Context<Self>) {
        self.follow = follow;
        if follow {
            self.scroll_to_end();
        }
        cx.notify();
    }

    fn select_index(&mut self, index: usize, cx: &mut Context<Self>) {
        let Some(pos) = self.rows.get(index) else {
            return;
        };
        self.selected = Some(pos);
        self.follow = false;
        self.scroll.scroll_to_item(index, ScrollStrategy::Nearest);
        cx.notify();
    }

    fn set_device(&mut self, device: DeviceFilter, window: &mut Window, cx: &mut Context<Self>) {
        if self.filter.device != device {
            self.filter.device = device;
            self.refilter(window, cx);
        }
    }

    fn clear(&mut self, cx: &mut Context<Self>) {
        self.feed.update(cx, |feed, cx| feed.clear(cx));
    }

    /// Arrow keys, Page Up/Down, Home and End move the selection.
    fn on_list_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() {
            return;
        }
        let Some(last) = self.rows.len().checked_sub(1) else {
            return;
        };
        let current = self.selected.and_then(|pos| self.rows.index_of(pos));
        let viewport = self.scroll.0.borrow().base_handle.bounds().size.height;
        let page = ((viewport / Self::row_height(window)) as usize).max(2) - 1;
        let target = match event.keystroke.key.as_str() {
            "up" => current.map_or(last, |index| index.saturating_sub(1)),
            "down" => current.map_or(last, |index| (index + 1).min(last)),
            "pageup" => current.map_or(last, |index| index.saturating_sub(page)),
            "pagedown" => current.map_or(last, |index| (index + page).min(last)),
            "home" => 0,
            "end" => last,
            _ => return,
        };
        self.select_index(target, cx);
        cx.stop_propagation();
    }

    fn render_toolbar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let device = self.filter.device;
        h_flex()
            .id("events-toolbar")
            .w_full()
            .px_3()
            .py_2()
            .gap_2()
            .border_b_1()
            .border_color(theme.border)
            .child(
                ToggleGroup::new("events-device")
                    .segmented()
                    .single()
                    .outline()
                    .small()
                    .accessibility_label("Device")
                    .children(DeviceFilter::ALL.map(|filter| {
                        Toggle::new(filter.id())
                            .px_2()
                            .label(filter.label())
                            .checked(filter == device)
                    }))
                    .on_click(cx.listener(|this, checked: &Vec<bool>, window, cx| {
                        if let Some(index) = checked.iter().position(|&on| on) {
                            this.set_device(DeviceFilter::ALL[index], window, cx);
                        }
                    })),
            )
            // Select fills its parent, so a sized box sets its width.
            .child(
                div().w(rems(10.)).flex_shrink_0().child(
                    Select::new(&self.channel_select)
                        .id("events-channel")
                        .small()
                        .placeholder("All channels")
                        .accessibility_label("Channel")
                        .cleanable(true),
                ),
            )
            .child(
                Input::new(&self.search)
                    .id("events-search")
                    .small()
                    .w(rems(16.))
                    .prefix(Icon::new(IconName::Search).small())
                    .cleanable(true),
            )
            .child(div().flex_1())
            .child(
                Toggle::new("events-follow")
                    .outline()
                    .small()
                    .px_2()
                    .label("Follow")
                    .checked(self.follow)
                    .tooltip("Keep the newest event in view")
                    .on_click(
                        cx.listener(|this, follow: &bool, _, cx| this.set_follow(*follow, cx)),
                    ),
            )
            .child(
                Button::new("events-clear")
                    .ghost()
                    .small()
                    .label("Clear")
                    .disabled(self.events.is_empty())
                    .tooltip("Clear the feed, log lines included")
                    .on_click(cx.listener(|this, _, _, cx| this.clear(cx))),
            )
    }

    fn render_header(&self, cx: &App) -> impl IntoElement {
        let theme = cx.theme();
        lanes(h_flex())
            .id("events-header")
            .h(ROW_HEIGHT)
            .flex_shrink_0()
            .border_b_1()
            .border_color(theme.border)
            .bg(theme.table_head)
            .text_color(theme.table_head_foreground)
            .font_family(theme.font_family.clone())
            .child(lane_seq().child("Seq"))
            .child(lane_time().child("Time"))
            .child(lane_device().child("Device"))
            .child(lane_channel().child("Channel"))
            .child(lane_kind().child("Kind"))
            .child(lane_summary().child("Data"))
    }

    fn render_rows(
        &self,
        range: Range<usize>,
        window: &Window,
        cx: &Context<Self>,
    ) -> Vec<AnyElement> {
        let theme = cx.theme();
        let feed = self.feed.read(cx);
        let focused = self.list_focus.is_focused(window);
        range
            .filter_map(|index| {
                let pos = self.rows.get(index)?;
                let event = event_at(feed, pos)?;
                let selected = self.selected == Some(pos);
                let device = event_str(event, "device").to_ascii_uppercase();
                let channel = event_str(event, "channel").to_string();
                let kind = event_str(event, "kind").to_string();
                let seq = event.get("seq").and_then(Value::as_u64).unwrap_or(0);
                Some(
                    lanes(h_flex())
                        .id(("event-row", pos))
                        .test_support()
                        .role(Role::Row)
                        .aria_label(format!("{device} {channel} {kind}"))
                        .aria_selected(selected)
                        .h(ROW_HEIGHT)
                        .border_1()
                        .border_color(transparent_black())
                        .when(selected, |row| {
                            row.bg(theme.table_active)
                                .when(focused, |row| row.border_color(theme.table_active_border))
                        })
                        .when(!selected, |row| row.hover(|row| row.bg(theme.table_hover)))
                        .on_click(cx.listener(move |this, _, window, cx| {
                            window.focus(&this.list_focus, cx);
                            if let Some(index) = this.rows.index_of(pos) {
                                this.select_index(index, cx);
                            }
                        }))
                        .child(lane_seq().child(seq.to_string()))
                        .child(lane_time().child(device_time(event)))
                        .child(lane_device().child(device))
                        .child(lane_channel().child(channel))
                        .child(lane_kind().child(kind))
                        .child(lane_summary().child(summary(event)))
                        .into_any_element(),
                )
            })
            .collect()
    }

    fn render_table(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let body = if self.rows.is_empty() {
            let message = if self.events.is_empty() {
                "No events yet. Device input, protocol traffic and state changes appear here."
            } else {
                "No events match the filters."
            };
            v_flex()
                .size_full()
                .items_center()
                .justify_center()
                .p_4()
                .child(
                    Label::new(message)
                        .id("events-empty")
                        .font_family(theme.font_family.clone())
                        .text_sm()
                        .text_color(theme.muted_foreground),
                )
                .into_any_element()
        } else {
            uniform_list(
                "events-list",
                self.rows.len(),
                cx.processor(|this, range, window, cx| this.render_rows(range, window, cx)),
            )
            .size_full()
            .track_scroll(&self.scroll)
            .on_scroll(cx.listener(|this, event: &ScrollEvent, window, cx| {
                let line = window.line_height();
                if this.follow && event.delta.pixel_delta(line).y > px(0.) {
                    this.set_follow(false, cx);
                }
            }))
            .into_any_element()
        };
        v_flex()
            .id("events-table")
            .size_full()
            .min_w_0()
            .font_family(theme.mono_font_family.clone())
            .text_xs()
            .child(self.render_header(cx))
            .child(
                div()
                    .id("events-body")
                    .track_focus(&self.list_focus)
                    .on_key_down(cx.listener(Self::on_list_key))
                    .relative()
                    .flex_1()
                    .min_h_0()
                    .child(body)
                    .when(!self.rows.is_empty(), |body| {
                        body.child(Scrollbar::vertical(&self.scroll))
                    }),
            )
    }

    fn render_detail(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let feed = self.feed.read(cx);
        let Some((pos, event)) = self
            .selected
            .and_then(|pos| Some((pos, event_at(feed, pos)?)))
        else {
            return v_flex()
                .id("event-detail")
                .size_full()
                .items_center()
                .justify_center()
                .p_4()
                .child(
                    Label::new("Select an event to see its data.")
                        .id("event-detail-empty")
                        .text_sm()
                        .text_color(theme.muted_foreground),
                );
        };
        let seq = event.get("seq").and_then(Value::as_u64).unwrap_or(0);
        let json = model::pretty(event);
        v_flex()
            .id("event-detail")
            .size_full()
            .child(
                h_flex()
                    .w_full()
                    .h(ROW_HEIGHT)
                    .flex_shrink_0()
                    .px_3()
                    .gap_2()
                    .border_b_1()
                    .border_color(theme.border)
                    .bg(theme.table_head)
                    .text_color(theme.table_head_foreground)
                    .text_xs()
                    .child(Label::new(format!("Event {seq}")).id("event-detail-title"))
                    .child(div().flex_1())
                    .child(
                        Clipboard::new(("event-detail-copy", pos))
                            .value(json.clone())
                            .tooltip("Copy the event's JSON"),
                    ),
            )
            .child(
                div()
                    .id("event-json-scroll")
                    .flex_1()
                    .min_h_0()
                    .overflow_scrollbar()
                    .child(
                        Label::new(json)
                            .id("event-json")
                            .p_3()
                            .whitespace_nowrap()
                            .font_family(theme.mono_font_family.clone())
                            .text_xs(),
                    ),
            )
    }

    fn render_status(&self, cx: &App) -> impl IntoElement {
        let shown = if self.filter.is_active() {
            format!(
                "{} of {}",
                grouped(self.rows.len() as u64),
                count(self.events.len(), "event", "events")
            )
        } else {
            count(self.events.len(), "event", "events")
        };
        let dropped = self.feed.read(cx).total_dropped();
        StatusBar::new()
            .px_3()
            .left(Label::new(shown).id("events-count"))
            .when(dropped > 0, |bar| {
                bar.right(
                    div()
                        .id("events-dropped")
                        .tooltip(|window, cx| {
                            Tooltip::new("Events the feed no longer holds: cleared, or pushed out by newer ones")
                                .build(window, cx)
                        })
                        .child(
                            Label::new(format!("{} dropped", grouped(dropped)))
                                .id("events-dropped-count"),
                        ),
                )
            })
    }
}

fn lanes(row: gpui_kit::Div) -> gpui_kit::Div {
    row.w_full()
        .px_3()
        .gap_2()
        .items_center()
        .whitespace_nowrap()
}

fn lane_seq() -> gpui_kit::Div {
    div().w(rems(3.5)).flex_shrink_0().text_right()
}

fn lane_time() -> gpui_kit::Div {
    div().w(rems(4.)).flex_shrink_0().text_right()
}

fn lane_device() -> gpui_kit::Div {
    div().w(rems(3.)).flex_shrink_0()
}

fn lane_channel() -> gpui_kit::Div {
    div().w(rems(5.)).flex_shrink_0().truncate()
}

fn lane_kind() -> gpui_kit::Div {
    div().w(rems(7.)).flex_shrink_0().truncate()
}

fn lane_summary() -> gpui_kit::Div {
    div().flex_1().min_w_0().truncate()
}

impl Render for EventsView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        v_flex()
            .id("events-root")
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .child(self.render_toolbar(cx))
            .child(
                div().flex_1().min_h_0().w_full().child(
                    h_resizable("events-split")
                        .child(resizable_panel().child(self.render_table(cx)))
                        .child(
                            resizable_panel()
                                .size(px(300.))
                                .size_range(px(240.)..px(720.))
                                .child(self.render_detail(cx)),
                        ),
                ),
            )
            .child(self.render_status(cx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn feed(range: Range<u64>) -> VecDeque<Value> {
        range.map(|seq| json!({"seq": seq})).collect()
    }

    fn even(event: &Value) -> bool {
        event["seq"].as_u64().unwrap().is_multiple_of(2)
    }

    #[test]
    fn rows_follow_a_feed_that_grows_and_drops() {
        let mut rows = FeedRows::default();
        let synced = rows.sync(&feed(0..6), 0, even);
        assert_eq!(rows.iter().collect::<Vec<_>>(), [0, 2, 4]);
        assert_eq!((synced.removed, synced.added), (0, 0..3));

        // Three events dropped at the start, three added at the end.
        let synced = rows.sync(&feed(3..9), 3, even);
        assert_eq!(rows.iter().collect::<Vec<_>>(), [4, 6, 8]);
        assert_eq!((synced.removed, synced.added), (2, 1..3));
        assert_eq!(rows.index_of(6), Some(1));
        assert_eq!(rows.index_of(2), None);
    }

    #[test]
    fn clearing_the_feed_empties_the_rows_and_new_events_follow() {
        let mut rows = FeedRows::default();
        rows.sync(&feed(0..4), 0, |_| true);
        // `clear` adds every held event to the dropped count.
        let synced = rows.sync(&VecDeque::new(), 4, |_| true);
        assert!(rows.is_empty());
        assert_eq!(synced.removed, 4);
        rows.sync(&feed(4..6), 4, |_| true);
        assert_eq!(rows.iter().collect::<Vec<_>>(), [4, 5]);
    }

    #[test]
    fn reset_tests_the_held_events_again() {
        let mut rows = FeedRows::default();
        rows.sync(&feed(10..16), 10, |_| true);
        rows.reset();
        rows.sync(&feed(10..16), 10, even);
        assert_eq!(rows.iter().collect::<Vec<_>>(), [10, 12, 14]);
    }

    #[test]
    fn the_filter_matches_device_channel_and_text() {
        let event = json!({
            "device": "r1", "channel": "r1", "kind": "rx", "data": {"hex": "AA55"}
        });
        let mut filter = EventFilter::default();
        assert!(filter.matches(&event));
        filter.device = DeviceFilter::G2;
        assert!(!filter.matches(&event));
        filter.device = DeviceFilter::R1;
        filter.channel = Some("r1".into());
        filter.query = "aa55".into();
        assert!(filter.matches(&event));
        filter.query = "missing".into();
        assert!(!filter.matches(&event));
    }

    #[test]
    fn counts_group_thousands() {
        assert_eq!(count(1, "event", "events"), "1 event");
        assert_eq!(count(20_000, "event", "events"), "20,000 events");
        assert_eq!(count(1_234_567, "line", "lines"), "1,234,567 lines");
    }
}
