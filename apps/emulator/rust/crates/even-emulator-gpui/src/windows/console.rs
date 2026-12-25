//! Protocol Console window: sends phone-protocol commands, hand-written G2 messages, R1 frames
//! and raw bytes to the devices; lists each request with the session's answer and the frames the
//! devices sent back; and browses the protocol schema.

mod catalog_view;
mod commands;
mod composer;
mod history;
mod history_view;
mod schema;
mod send_view;

use crate::device_host::{DeviceHost, Refused};
use crate::host::Lifecycle;
use crate::model;
use composer::{G2MessageForm, R1FrameForm};
use gpui_kit::component::{
    ActiveTheme as _, IndexPath,
    input::{InputState, TextareaState},
    list::{ListEvent, ListState},
    select::{SearchableVec, SelectState},
    slider::{SliderEvent, SliderState},
    tab::{Tab, TabBar},
    v_flex,
};
use gpui_kit::{
    App, AppContext as _, Context, Entity, IntoElement, ParentElement as _, Render, SharedString,
    Styled as _, Subscription, Window, div,
};
use history::{CallOutcome, History, Request};
use schema::{Catalog, CatalogIndex, MessageSchema, R1Command};
use serde_json::{Value, json};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Page {
    Console,
    Messages,
    R1Commands,
    Coverage,
}

impl Page {
    const ALL: [Page; 4] = [
        Page::Console,
        Page::Messages,
        Page::R1Commands,
        Page::Coverage,
    ];

    fn title(self) -> &'static str {
        match self {
            Page::Console => "Console",
            Page::Messages => "G2 messages",
            Page::R1Commands => "R1 commands",
            Page::Coverage => "Coverage",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Composer {
    Commands,
    G2Message,
    R1Frame,
    RawFrame,
}

impl Composer {
    const ALL: [Composer; 4] = [
        Composer::Commands,
        Composer::G2Message,
        Composer::R1Frame,
        Composer::RawFrame,
    ];

    fn title(self) -> &'static str {
        match self {
            Composer::Commands => "Commands",
            Composer::G2Message => "G2 message",
            Composer::R1Frame => "R1 frame",
            Composer::RawFrame => "Raw frame",
        }
    }
}

type ConsoleSelect = Entity<SelectState<SearchableVec<&'static str>>>;

struct G2Form {
    message: Entity<InputState>,
    sid: Entity<InputState>,
    flags: Entity<InputState>,
    sync_id: Entity<InputState>,
    mtu: Entity<InputState>,
    channel: ConsoleSelect,
    fields: Entity<TextareaState>,
}

struct R1Form {
    variant: ConsoleSelect,
    module: Entity<InputState>,
    cmd: Entity<InputState>,
    sub: Entity<InputState>,
    status: Entity<InputState>,
    serial: Entity<InputState>,
    payload: Entity<InputState>,
}

struct WireForm {
    channel: ConsoleSelect,
    hex: Entity<InputState>,
}

enum CatalogLoad {
    /// Loads once the devices are running.
    Waiting,
    Loading,
    Ready(Catalog),
    Failed(SharedString),
}

enum MessageDetail {
    None,
    Loading(SharedString),
    Ready(MessageSchema),
    Failed(SharedString),
}

pub struct ConsoleView {
    host: Entity<DeviceHost>,
    page: Page,
    composer: Composer,
    history: History,
    ready: bool,
    backend: SharedString,
    page_title: Entity<InputState>,
    page_body: Entity<InputState>,
    brightness: Entity<SliderState>,
    g2: G2Form,
    r1: R1Form,
    wire: WireForm,
    /// Why the last send of a form did not go out.
    form_error: Option<(Composer, SharedString)>,
    catalog: CatalogLoad,
    message_index: Entity<ListState<CatalogIndex>>,
    r1_index: Entity<ListState<CatalogIndex>>,
    message: MessageDetail,
    r1_command: Option<R1Command>,
    _subscriptions: Vec<Subscription>,
}

impl ConsoleView {
    pub fn new(host: Entity<DeviceHost>, window: &mut Window, cx: &mut Context<Self>) -> Self {
        let brightness = cx.new(|_| {
            SliderState::new()
                .min(f32::from(*commands::BRIGHTNESS.start()))
                .max(f32::from(*commands::BRIGHTNESS.end()))
                .step(1.0)
                .default_value(60.0)
        });
        let auth = json!({
            "commandId": 4,
            "magicRandom": model::fresh_magic(),
            "authMgr": {"secAuth": true, "phoneType": 4},
        });
        let fields = cx.new(|cx| {
            TextareaState::new(window, cx)
                .rows(12)
                .default_value(model::pretty(&auth))
        });
        let g2 = G2Form {
            message: text_input("Message name", "DevCfgDataPackage", window, cx),
            sid: text_input("From the message", "0x80", window, cx),
            flags: text_input("0", "32", window, cx),
            sync_id: text_input("Automatic", "", window, cx),
            mtu: text_input("247", "", window, cx),
            channel: console_select(&composer::CHANNELS[..2], window, cx),
            fields,
        };
        let r1 = R1Form {
            variant: console_select(&composer::R1_VARIANTS, window, cx),
            module: text_input("Name or number", "system", window, cx),
            cmd: text_input("Number", "0", window, cx),
            sub: text_input("Name or number", "pairAuth", window, cx),
            status: text_input("0", "2", window, cx),
            serial: text_input("1", "1", window, cx),
            payload: text_input("Hex bytes", "01", window, cx),
        };
        let wire = WireForm {
            channel: console_select(&composer::CHANNELS, window, cx),
            hex: text_input("Frame bytes in hex", "", window, cx),
        };
        let message_index =
            cx.new(|cx| ListState::new(CatalogIndex::new("message"), window, cx).searchable(true));
        let r1_index = cx
            .new(|cx| ListState::new(CatalogIndex::new("r1-command"), window, cx).searchable(true));

        let feed = host.read(cx).feed().clone();
        let subscriptions = vec![
            cx.observe(&host, |this, _, cx| this.host_changed(cx)),
            cx.observe(&feed, |this, feed, cx| {
                if this.history.observe(feed.read(cx).events()) {
                    cx.notify();
                }
            }),
            cx.subscribe(&brightness, |_, _, _: &SliderEvent, cx| cx.notify()),
            cx.subscribe_in(&message_index, window, Self::message_index_event),
            cx.subscribe_in(&r1_index, window, Self::r1_index_event),
        ];

        let mut this = Self {
            host,
            page: Page::Console,
            composer: Composer::Commands,
            history: History::default(),
            ready: false,
            backend: SharedString::default(),
            page_title: text_input("Title", "Even Emulator", window, cx),
            page_body: text_input("Body", "Hello from the G2 lens", window, cx),
            brightness,
            g2,
            r1,
            wire,
            form_error: None,
            catalog: CatalogLoad::Waiting,
            message_index,
            r1_index,
            message: MessageDetail::None,
            r1_command: None,
            _subscriptions: subscriptions,
        };
        this.host_changed(cx);
        this
    }

    /// Follows the devices starting and stopping, and the device clock closing reply windows.
    fn host_changed(&mut self, cx: &mut Context<Self>) {
        let host = self.host.read(cx);
        let (ready, backend) = match host.lifecycle() {
            Lifecycle::Ready(info) => (true, info.backend.clone()),
            _ => (false, String::new()),
        };
        let clock_ms = host.clock().time_ms;
        let mut changed = self.history.close_reply_windows(clock_ms);
        if ready != self.ready {
            self.ready = ready;
            self.backend = backend.into();
            changed = true;
            if ready && !matches!(self.catalog, CatalogLoad::Loading) {
                // A relaunch can bring other firmware.
                self.load_catalog(cx);
            }
        }
        if changed {
            cx.notify();
        }
    }

    /// Sends a request through the host and files the answer in the history.
    fn send(&mut self, request: Request, cx: &mut Context<Self>) {
        let method = request.method;
        let params = request.params.clone();
        let id = self.history.begin(request);
        let host = self.host.read(cx);
        let clock_ms = host.clock().time_ms;
        let outcome = host.change(move |session| {
            let since_seq = session.last_event_seq();
            let result = session
                .command(method, &params)
                .map_err(|err| err.to_string());
            let time_ms = session
                .events_since(since_seq, None, 1)
                .first()
                .and_then(|event| event.get("time_ms"))
                .and_then(Value::as_i64);
            CallOutcome {
                since_seq,
                time_ms,
                result,
            }
        });
        cx.spawn(async move |this, cx| {
            let outcome = match outcome.await {
                Ok(outcome) => Some(outcome),
                Err(Refused::NotRunning) => None,
                Err(refused) => Some(CallOutcome {
                    since_seq: 0,
                    time_ms: None,
                    result: Err(format!("Not sent: {refused}.")),
                }),
            };
            this.update(cx, |this, cx| {
                this.history.finish(id, outcome, clock_ms);
                let feed = this.host.read(cx).feed().clone();
                this.history.observe(feed.read(cx).events());
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    /// Sends a form's request, or keeps the form's error next to its send button.
    fn send_form(
        &mut self,
        composer: Composer,
        request: Result<Request, String>,
        cx: &mut Context<Self>,
    ) {
        match request {
            Ok(request) => {
                self.form_error = None;
                self.send(request, cx);
            }
            Err(error) => {
                self.form_error = Some((composer, error.into()));
                cx.notify();
            }
        }
    }

    fn send_g2_message(&mut self, cx: &mut Context<Self>) {
        let g2 = &self.g2;
        let (message, sid, flags) = (
            value(&g2.message, cx),
            value(&g2.sid, cx),
            value(&g2.flags, cx),
        );
        let (sync_id, mtu) = (value(&g2.sync_id, cx), value(&g2.mtu, cx));
        let fields = g2.fields.read(cx).value();
        let channel = selected_channel(&g2.channel, cx);
        let request = composer::g2_message(G2MessageForm {
            message: &message,
            sid: &sid,
            flags: &flags,
            sync_id: &sync_id,
            mtu: &mtu,
            channel,
            fields: &fields,
        });
        self.send_form(Composer::G2Message, request, cx);
    }

    fn send_r1_frame(&mut self, cx: &mut Context<Self>) {
        let r1 = &self.r1;
        let request = composer::r1_frame(R1FrameForm {
            variant: r1
                .variant
                .read(cx)
                .selected_value()
                .copied()
                .unwrap_or(composer::R1_VARIANTS[0]),
            module: &value(&r1.module, cx),
            cmd: &value(&r1.cmd, cx),
            sub: &value(&r1.sub, cx),
            status: &value(&r1.status, cx),
            serial: &value(&r1.serial, cx),
            payload: &value(&r1.payload, cx),
        });
        self.send_form(Composer::R1Frame, request, cx);
    }

    fn send_raw_frame(&mut self, cx: &mut Context<Self>) {
        let channel = selected_channel(&self.wire.channel, cx);
        let request = composer::raw_wire(channel, &value(&self.wire.hex, cx));
        self.send_form(Composer::RawFrame, request, cx);
    }

    fn load_catalog(&mut self, cx: &mut Context<Self>) {
        self.catalog = CatalogLoad::Loading;
        let answer = self.host.read(cx).call(|session| {
            let messages = session
                .command("schema_messages", &Value::Null)
                .map_err(|err| err.to_string())?;
            Ok::<_, String>((messages, session.features()))
        });
        cx.spawn(async move |this, cx| {
            let answer = answer.await;
            this.update(cx, |this, cx| {
                this.catalog = match answer {
                    // The devices stopped first; the next start loads it.
                    None => CatalogLoad::Waiting,
                    Some(Err(error)) => CatalogLoad::Failed(error.into()),
                    Some(Ok((messages, features))) => {
                        let catalog = Catalog::parse(&messages, &features);
                        set_index(&this.message_index, catalog.message_items(), cx);
                        set_index(&this.r1_index, catalog.r1_items(), cx);
                        CatalogLoad::Ready(catalog)
                    }
                };
                this.message = MessageDetail::None;
                this.r1_command = None;
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn message_index_event(
        &mut self,
        index: &Entity<ListState<CatalogIndex>>,
        event: &ListEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let (ListEvent::Select(ix) | ListEvent::Confirm(ix)) = event else {
            return;
        };
        let Some(name) = index
            .read(cx)
            .delegate()
            .item(*ix)
            .map(|item| item.name.clone())
        else {
            return;
        };
        if matches!(&self.message, MessageDetail::Loading(loading) if *loading == name) {
            return;
        }
        self.message = MessageDetail::Loading(name.clone());
        let query = name.to_string();
        let answer = self.host.read(cx).call(move |session| {
            session
                .command("schema_message", &json!({"message": query}))
                .map_err(|err| err.to_string())
        });
        cx.spawn(async move |this, cx| {
            let answer = answer.await;
            this.update(cx, |this, cx| {
                // A later selection replaced this one.
                if !matches!(&this.message, MessageDetail::Loading(loading) if *loading == name) {
                    return;
                }
                this.message = match answer {
                    None => MessageDetail::Failed("The devices are not running.".into()),
                    Some(Err(error)) => MessageDetail::Failed(error.into()),
                    Some(Ok(raw)) => MessageDetail::Ready(MessageSchema::parse(name, raw)),
                };
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn r1_index_event(
        &mut self,
        index: &Entity<ListState<CatalogIndex>>,
        event: &ListEvent,
        _: &mut Window,
        cx: &mut Context<Self>,
    ) {
        let (ListEvent::Select(ix) | ListEvent::Confirm(ix)) = event else {
            return;
        };
        let CatalogLoad::Ready(catalog) = &self.catalog else {
            return;
        };
        let name = index
            .read(cx)
            .delegate()
            .item(*ix)
            .map(|item| item.name.clone());
        self.r1_command = catalog
            .r1_commands
            .iter()
            .find(|command| Some(&command.name) == name.as_ref())
            .cloned();
        cx.notify();
    }

    /// Fills the G2 message form with a message of the schema and opens it.
    fn compose_message(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let MessageDetail::Ready(schema) = &self.message else {
            return;
        };
        let sid = match &self.catalog {
            CatalogLoad::Ready(catalog) => catalog
                .service(&schema.name)
                .map(|service| format!("0x{:02X}", service.sid))
                .unwrap_or_default(),
            _ => String::new(),
        };
        let name = schema.name.clone();
        let template = composer::fields_template(&schema.raw);
        set_input(&self.g2.message, name, window, cx);
        set_input(&self.g2.sid, sid, window, cx);
        self.g2
            .fields
            .update(cx, |state, cx| state.set_value(template, window, cx));
        self.open_composer(Composer::G2Message, cx);
    }

    /// Fills the R1 frame form with a command of the catalog and opens it.
    fn compose_frame(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        let Some(command) = self.r1_command.clone() else {
            return;
        };
        set_input(&self.r1.module, command.module.to_string(), window, cx);
        set_input(&self.r1.cmd, command.cmd.to_string(), window, cx);
        set_input(&self.r1.sub, command.name.to_string(), window, cx);
        self.open_composer(Composer::R1Frame, cx);
    }

    fn open_composer(&mut self, composer: Composer, cx: &mut Context<Self>) {
        self.page = Page::Console;
        self.composer = composer;
        self.form_error = None;
        cx.notify();
    }
}

fn text_input(
    placeholder: &'static str,
    value: impl Into<SharedString>,
    window: &mut Window,
    cx: &mut App,
) -> Entity<InputState> {
    let value = value.into();
    cx.new(|cx| {
        InputState::new(window, cx)
            .placeholder(placeholder)
            .default_value(value)
    })
}

fn console_select(options: &[&'static str], window: &mut Window, cx: &mut App) -> ConsoleSelect {
    let options = SearchableVec::new(options.to_vec());
    cx.new(|cx| SelectState::new(options, Some(IndexPath::new(0)), window, cx))
}

fn value(input: &Entity<InputState>, cx: &App) -> String {
    input.read(cx).value().to_string()
}

fn selected_channel(select: &ConsoleSelect, cx: &App) -> &'static str {
    select
        .read(cx)
        .selected_value()
        .copied()
        .unwrap_or(composer::CHANNELS[0])
}

fn set_input(
    input: &Entity<InputState>,
    value: impl Into<SharedString>,
    window: &mut Window,
    cx: &mut App,
) {
    let value = value.into();
    input.update(cx, |state, cx| state.set_value(value, window, cx));
}

fn set_index(index: &Entity<ListState<CatalogIndex>>, items: Vec<schema::IndexItem>, cx: &mut App) {
    index.update(cx, |state, cx| {
        state.delegate_mut().set_items(items);
        cx.notify();
    });
}

impl Render for ConsoleView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let selected = Page::ALL
            .iter()
            .position(|page| *page == self.page)
            .unwrap_or(0);
        let pages = TabBar::new("console-pages")
            .underline()
            .px_2()
            .selected_index(selected)
            .children(Page::ALL.map(|page| Tab::new().label(page.title())))
            .on_click(cx.listener(|this, ix: &usize, _, cx| {
                this.page = Page::ALL[*ix];
                cx.notify();
            }));
        let body = match self.page {
            Page::Console => self.render_console(cx),
            Page::Messages => self.render_messages(cx),
            Page::R1Commands => self.render_r1_commands(cx),
            Page::Coverage => self.render_coverage(cx),
        };
        v_flex()
            .size_full()
            .bg(cx.theme().background)
            .text_color(cx.theme().foreground)
            .child(pages)
            .child(div().flex_1().min_h_0().w_full().child(body))
    }
}
