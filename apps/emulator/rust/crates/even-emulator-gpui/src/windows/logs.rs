//! Logs window: the devices' text log lines, one row per line, with the newest at the bottom.

use super::events::{
    FeedRows, count, device_time, event_at, event_str, grouped, keep_in_view, scrolled_away,
};
use crate::device_host::{DeviceHost, EventFeed};
use crate::model;
use gpui_kit::component::{
    ActiveTheme as _, Icon, IconName, Sizable as _,
    button::{Toggle, ToggleGroup, ToggleVariants as _},
    clipboard::Clipboard,
    h_flex,
    input::{Input, InputEvent, InputState},
    label::Label,
    scroll::Scrollbar,
    status_bar::StatusBar,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, AppContext as _, Context, Entity, FocusHandle, InteractiveElement as _,
    IntoElement, KeyDownEvent, ListHorizontalSizingBehavior, ParentElement as _, Pixels, Rems,
    Render, Role, ScrollEvent, ScrollStrategy, SharedString, StatefulInteractiveElement as _,
    Styled as _, Subscription, TestSupportExt as _, UniformListScrollHandle, Window, div, point,
    px, rems, uniform_list,
};
use serde_json::Value;
use std::borrow::Cow;
use std::ops::Range;

const ROW_HEIGHT: Rems = Rems(1.25);
/// How far Left and Right scroll a long line.
const SIDE_STEP: Rems = Rems(4.);

/// Where a log line comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum LogSource {
    /// G2 firmware UART lines (channel `uart`).
    G2Uart,
    /// G2 Nema GPU lines (channel `display`, kind `nema`).
    Nema,
    /// R1 log lines (channel `log`): `r1log`, `r1logs` and `r1logb`.
    R1,
}

impl LogSource {
    fn label(self) -> &'static str {
        match self {
            LogSource::G2Uart => "G2 UART",
            LogSource::Nema => "Nema",
            LogSource::R1 => "R1",
        }
    }
}

/// The log a feed event is a line of, or `None` for a structured event.
pub(super) fn log_source(event: &Value) -> Option<LogSource> {
    match event_str(event, "channel") {
        "uart" => Some(LogSource::G2Uart),
        "display" if event_str(event, "kind") == "nema" => Some(LogSource::Nema),
        "log" if event_str(event, "device").eq_ignore_ascii_case("r1") => Some(LogSource::R1),
        _ => None,
    }
}

/// The text of a log line, which Renode lines carry whole.
fn log_text(event: &Value) -> Cow<'_, str> {
    let data = event.get("data").unwrap_or(&Value::Null);
    match data.get("line").and_then(Value::as_str) {
        Some(line) => Cow::Borrowed(line),
        None => Cow::Owned(model::compact_json(data, 2_000)),
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum SourceFilter {
    #[default]
    All,
    Only(LogSource),
}

impl SourceFilter {
    const ALL: [SourceFilter; 4] = [
        SourceFilter::All,
        SourceFilter::Only(LogSource::G2Uart),
        SourceFilter::Only(LogSource::Nema),
        SourceFilter::Only(LogSource::R1),
    ];

    fn label(self) -> &'static str {
        match self {
            SourceFilter::All => "All",
            SourceFilter::Only(source) => source.label(),
        }
    }

    fn id(self) -> &'static str {
        match self {
            SourceFilter::All => "logs-source-all",
            SourceFilter::Only(LogSource::G2Uart) => "logs-source-uart",
            SourceFilter::Only(LogSource::Nema) => "logs-source-nema",
            SourceFilter::Only(LogSource::R1) => "logs-source-r1",
        }
    }

    fn matches(self, source: LogSource) -> bool {
        self == SourceFilter::All || self == SourceFilter::Only(source)
    }
}

#[derive(Default)]
struct LineFilter {
    source: SourceFilter,
    /// Lowercase search text; empty matches everything.
    query: String,
}

impl LineFilter {
    fn is_active(&self) -> bool {
        self.source != SourceFilter::All || !self.query.is_empty()
    }

    fn matches(&self, event: &Value) -> bool {
        log_source(event).is_some_and(|source| self.source.matches(source))
            && (self.query.is_empty() || log_text(event).to_lowercase().contains(&self.query))
    }
}

fn line_width(event: &Value) -> usize {
    log_text(event).chars().count()
}

pub struct LogsView {
    feed: Entity<EventFeed>,
    /// Every log line the feed holds, for the total count.
    lines: FeedRows,
    /// The lines that pass the filter: the rows of the list.
    rows: FeedRows,
    filter: LineFilter,
    /// Feed position of the longest shown line, which sets the list's width.
    widest: Option<u64>,
    /// Keeps the newest line in view as lines arrive. Scrolling up turns it off.
    follow: bool,
    scroll: UniformListScrollHandle,
    list_focus: FocusHandle,
    search: Entity<InputState>,
    _subscriptions: [Subscription; 2],
}

impl LogsView {
    pub fn new(host: Entity<DeviceHost>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let feed = host.read(cx).feed().clone();
        let search = cx.new(|cx| InputState::new(window, cx).placeholder("Search lines"));
        let subscriptions = [
            cx.observe_in(&feed, window, |this, _, window, cx| this.sync(window, cx)),
            cx.subscribe_in(&search, window, |this, search, event, window, cx| {
                if let InputEvent::Change = event {
                    this.filter.query = search.read(cx).value().trim().to_lowercase();
                    this.refilter(window, cx);
                }
            }),
        ];
        let mut view = Self {
            feed,
            lines: FeedRows::default(),
            rows: FeedRows::default(),
            filter: LineFilter::default(),
            widest: None,
            follow: true,
            scroll: UniformListScrollHandle::new(),
            list_focus: cx.focus_handle().tab_stop(true),
            search,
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
        self.lines
            .sync(events, dropped, |event| log_source(event).is_some());
        let filter = &self.filter;
        let shown = self
            .rows
            .sync(events, dropped, |event| filter.matches(event));
        // The widest line so far stays the widest unless it left the feed; then every row counts.
        let first_new = if self.widest.is_none_or(|pos| pos < dropped) {
            self.widest = None;
            0
        } else {
            shown.added.start
        };
        let mut widest = self
            .widest
            .and_then(|pos| Some((line_width(event_at(feed, pos)?), pos)));
        for pos in self.rows.iter().skip(first_new) {
            let width = event_at(feed, pos).map_or(0, line_width);
            if widest.is_none_or(|(most, _)| width > most) {
                widest = Some((width, pos));
            }
        }
        self.widest = widest.map(|(_, pos)| pos);
        if self.follow {
            self.scroll_to_end();
        } else {
            keep_in_view(&self.scroll, shown.removed, Self::row_height(window));
        }
        cx.notify();
    }

    fn refilter(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        self.rows.reset();
        self.widest = None;
        self.sync(window, cx);
    }

    fn set_source(&mut self, source: SourceFilter, window: &mut Window, cx: &mut Context<Self>) {
        if self.filter.source != source {
            self.filter.source = source;
            self.refilter(window, cx);
        }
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

    /// The shown lines as text, one per line, the way the list shows them.
    fn shown_text(&self, cx: &App) -> String {
        let feed = self.feed.read(cx);
        let mut text = String::new();
        for event in self.rows.iter().filter_map(|pos| event_at(feed, pos)) {
            let source = log_source(event).map_or("", LogSource::label);
            text.push_str(&format!(
                "{:>10}  {source:<7}  {}\n",
                device_time(event),
                log_text(event)
            ));
        }
        text
    }

    /// Arrow keys, Page Up/Down and Home scroll the lines; End follows the newest line again.
    fn on_list_key(&mut self, event: &KeyDownEvent, window: &mut Window, cx: &mut Context<Self>) {
        if event.keystroke.modifiers.modified() || self.rows.is_empty() {
            return;
        }
        let row_height = Self::row_height(window);
        let (offset, max_offset, viewport) = {
            let state = self.scroll.0.borrow();
            let handle = &state.base_handle;
            (handle.offset(), handle.max_offset(), handle.bounds().size)
        };
        let top = (-offset.y / row_height).floor().max(0.) as usize;
        let page = ((viewport.height / row_height) as usize).max(2) - 1;
        let row = match event.keystroke.key.as_str() {
            "up" => Some(top.saturating_sub(1)),
            "down" => Some(top + 1),
            "pageup" => Some(top.saturating_sub(page)),
            "pagedown" => Some(top + page),
            "home" => Some(0),
            "end" => None,
            "left" | "right" => {
                let step = SIDE_STEP.to_pixels(window.rem_size());
                let x = if event.keystroke.key == "left" {
                    offset.x + step
                } else {
                    offset.x - step
                };
                let x = x.clamp(-max_offset.x, px(0.));
                self.scroll
                    .0
                    .borrow()
                    .base_handle
                    .set_offset(point(x, offset.y));
                cx.notify();
                cx.stop_propagation();
                return;
            }
            _ => return,
        };
        match row {
            Some(row) => {
                let row = row.min(self.rows.len() - 1);
                self.scroll.scroll_to_item_strict(row, ScrollStrategy::Top);
                self.set_follow(false, cx);
            }
            None => self.set_follow(true, cx),
        }
        cx.stop_propagation();
    }

    fn render_toolbar(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let source = self.filter.source;
        let view = cx.entity().downgrade();
        h_flex()
            .id("logs-toolbar")
            .w_full()
            .px_3()
            .py_2()
            .gap_2()
            .border_b_1()
            .border_color(theme.border)
            .child(
                ToggleGroup::new("logs-source")
                    .segmented()
                    .single()
                    .outline()
                    .small()
                    .accessibility_label("Source")
                    .children(SourceFilter::ALL.map(|filter| {
                        Toggle::new(filter.id())
                            .px_2()
                            .label(filter.label())
                            .checked(filter == source)
                    }))
                    .on_click(cx.listener(|this, checked: &Vec<bool>, window, cx| {
                        if let Some(index) = checked.iter().position(|&on| on) {
                            this.set_source(SourceFilter::ALL[index], window, cx);
                        }
                    })),
            )
            .child(
                Input::new(&self.search)
                    .id("logs-search")
                    .small()
                    .w(rems(16.))
                    .prefix(Icon::new(IconName::Search).small())
                    .cleanable(true),
            )
            .child(div().flex_1())
            .when(!self.rows.is_empty(), |bar| {
                bar.child(
                    Clipboard::new("logs-copy")
                        .label("Copy")
                        .small()
                        .tooltip("Copy the shown lines")
                        .value_fn(move |_, cx| {
                            view.upgrade()
                                .map(|view| view.read(cx).shown_text(cx))
                                .unwrap_or_default()
                                .into()
                        }),
                )
            })
            .child(
                Toggle::new("logs-follow")
                    .outline()
                    .small()
                    .px_2()
                    .label("Follow")
                    .checked(self.follow)
                    .tooltip("Keep the newest line in view")
                    .on_click(
                        cx.listener(|this, follow: &bool, _, cx| this.set_follow(*follow, cx)),
                    ),
            )
    }

    fn render_rows(&self, range: Range<usize>, cx: &Context<Self>) -> Vec<AnyElement> {
        let muted = cx.theme().muted_foreground;
        let feed = self.feed.read(cx);
        range
            .filter_map(|index| {
                let pos = self.rows.get(index)?;
                let event = event_at(feed, pos)?;
                let text = SharedString::from(log_text(event).into_owned());
                Some(
                    h_flex()
                        .id(("log-line", pos))
                        .test_support()
                        .role(Role::Row)
                        .aria_label(text.clone())
                        .h(ROW_HEIGHT)
                        .px_3()
                        .gap_3()
                        .whitespace_nowrap()
                        .child(
                            div()
                                .w(rems(4.5))
                                .flex_shrink_0()
                                .text_right()
                                .text_color(muted)
                                .child(device_time(event)),
                        )
                        .child(
                            div()
                                .w(rems(4.))
                                .flex_shrink_0()
                                .text_color(muted)
                                .child(log_source(event).map_or("", LogSource::label)),
                        )
                        .child(div().flex_shrink_0().child(text))
                        .into_any_element(),
                )
            })
            .collect()
    }

    fn render_list(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let theme = cx.theme();
        let body = if self.rows.is_empty() {
            let message = if self.lines.is_empty() {
                "No log lines yet. G2 UART and Nema lines need firmware running on Renode."
            } else {
                "No lines match the filters."
            };
            v_flex()
                .size_full()
                .items_center()
                .justify_center()
                .p_4()
                .child(
                    Label::new(message)
                        .id("logs-empty")
                        .font_family(theme.font_family.clone())
                        .text_sm()
                        .text_color(theme.muted_foreground),
                )
                .into_any_element()
        } else {
            let widest = self.widest.and_then(|pos| self.rows.index_of(pos));
            uniform_list(
                "logs-list",
                self.rows.len(),
                cx.processor(|this, range, _, cx| this.render_rows(range, cx)),
            )
            .size_full()
            .py_1()
            .with_horizontal_sizing_behavior(ListHorizontalSizingBehavior::Unconstrained)
            .with_width_from_item(widest)
            .track_scroll(&self.scroll)
            .on_scroll(cx.listener(|this, event: &ScrollEvent, window, cx| {
                let line = window.line_height();
                if this.follow && event.delta.pixel_delta(line).y > px(0.) {
                    this.set_follow(false, cx);
                }
            }))
            .into_any_element()
        };
        div()
            .id("logs-body")
            .track_focus(&self.list_focus)
            .on_key_down(cx.listener(Self::on_list_key))
            .relative()
            .flex_1()
            .min_h_0()
            .w_full()
            .font_family(theme.mono_font_family.clone())
            .text_xs()
            .child(body)
            .when(!self.rows.is_empty(), |body| {
                body.child(Scrollbar::new(&self.scroll))
            })
    }

    fn render_status(&self, cx: &App) -> impl IntoElement {
        let shown = if self.filter.is_active() {
            format!(
                "{} of {}",
                grouped(self.rows.len() as u64),
                count(self.lines.len(), "line", "lines")
            )
        } else {
            count(self.lines.len(), "line", "lines")
        };
        let dropped = self.feed.read(cx).total_dropped();
        StatusBar::new()
            .px_3()
            .left(Label::new(shown).id("logs-count"))
            .when(dropped > 0, |bar| {
                bar.right(
                    Label::new(format!("{} feed events dropped", grouped(dropped)))
                        .id("logs-dropped"),
                )
            })
    }
}

impl Render for LogsView {
    fn render(&mut self, _window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        v_flex()
            .id("logs-root")
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .child(self.render_toolbar(cx))
            .child(self.render_list(cx))
            .child(self.render_status(cx))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn log_lines_are_told_apart_from_structured_events() {
        let uart =
            json!({"device": "g2", "channel": "uart", "kind": "uart1", "data": {"line": "boot"}});
        let nema =
            json!({"device": "g2", "channel": "display", "kind": "nema", "data": {"line": "draw"}});
        let renode_r1 = json!({"device": "r1", "channel": "log", "kind": "r1log",
            "data": {"line": "R1LOG| pair ok", "tag": "R1LOG", "message": "pair ok"}});
        let input =
            json!({"device": "g2", "channel": "input", "kind": "firmware_input", "data": {}});

        assert_eq!(log_source(&uart), Some(LogSource::G2Uart));
        assert_eq!(log_source(&nema), Some(LogSource::Nema));
        assert_eq!(log_source(&renode_r1), Some(LogSource::R1));
        assert_eq!(log_source(&input), None);

        assert_eq!(log_text(&renode_r1), "R1LOG| pair ok");
    }

    #[test]
    fn the_filter_matches_source_and_text() {
        let uart = json!({"device": "g2", "channel": "uart", "data": {"line": "BLE FW Ver: 1.2"}});
        let mut filter = LineFilter::default();
        assert!(filter.matches(&uart));
        filter.source = SourceFilter::Only(LogSource::Nema);
        assert!(!filter.matches(&uart));
        filter.source = SourceFilter::Only(LogSource::G2Uart);
        filter.query = "ble fw".into();
        assert!(filter.matches(&uart));
    }
}
