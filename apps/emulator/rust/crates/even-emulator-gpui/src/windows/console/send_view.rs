//! The console page's left pane: one-click commands and the hand-written request forms.

use super::commands::{self, Preset};
use super::{Composer, ConsoleView, value};
use crate::windows::common::{label, mono_label, page_scroll};
use gpui_kit::component::{
    ActiveTheme as _, Disableable as _, Sizable as _, StyledExt as _,
    button::{Button, ButtonVariants as _},
    form::{field, v_form},
    h_flex,
    input::{Input, Textarea},
    select::Select,
    slider::Slider,
    tab::{Tab, TabBar},
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, ClickEvent, Context, InteractiveElement as _, IntoElement, ParentElement as _,
    Styled as _, TestSupportExt as _, div, rems,
};

impl ConsoleView {
    pub(super) fn render_console(&self, cx: &mut Context<Self>) -> AnyElement {
        let selected = Composer::ALL
            .iter()
            .position(|composer| *composer == self.composer)
            .unwrap_or(0);
        let composers = TabBar::new("console-composers")
            .segmented()
            .small()
            .selected_index(selected)
            .children(Composer::ALL.map(|composer| Tab::new().label(composer.title())))
            .on_click(cx.listener(|this, ix: &usize, _, cx| {
                this.composer = Composer::ALL[*ix];
                cx.notify();
            }));
        let form = match self.composer {
            Composer::Commands => self.render_commands(cx),
            Composer::G2Message => self.render_g2_form(cx),
            Composer::R1Frame => self.render_r1_form(cx),
            Composer::RawFrame => self.render_wire_form(cx),
        };
        let mut sections = Vec::new();
        if !self.ready {
            sections.push(
                label(
                    "console-not-ready",
                    "The devices are not running. Requests can go out once they start.",
                )
                .text_sm()
                .text_color(cx.theme().muted_foreground)
                .into_any_element(),
            );
        }
        sections.push(form);
        h_flex()
            .size_full()
            .items_start()
            .child(
                v_flex()
                    .id("console-composer")
                    .test_support()
                    .w(rems(27.))
                    .flex_shrink_0()
                    .h_full()
                    .border_r_1()
                    .border_color(cx.theme().border)
                    .child(
                        div()
                            .p_3()
                            .border_b_1()
                            .border_color(cx.theme().border)
                            .child(composers),
                    )
                    .child(page_scroll("console-composer-scroll", sections)),
            )
            .child(self.render_history(cx))
            .into_any_element()
    }

    fn send_button(&self, id: &'static str, label: &'static str) -> Button {
        Button::new(id)
            .label(label)
            .small()
            .loading(self.history.is_pending(id))
            .disabled(!self.ready)
    }

    fn preset_button(&self, preset: &Preset, cx: &mut Context<Self>) -> Button {
        let build = preset.build;
        self.send_button(preset.id, preset.label)
            .outline()
            .tooltip(preset.detail)
            .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| this.send(build(), cx)))
    }

    fn render_commands(&self, cx: &mut Context<Self>) -> AnyElement {
        let lens = v_flex()
            .gap_3()
            .child(section_title("console-lens-title", "Lens page"))
            .child(
                v_form()
                    .child(field().label("Title").child(Input::new(&self.page_title).id("lens-title")))
                    .child(field().label("Body").child(Input::new(&self.page_body).id("lens-body"))),
            )
            .child(
                h_flex()
                    .flex_wrap()
                    .gap_2()
                    .child(
                        self.send_button("g2-evenhub-page", "EvenHub page")
                            .outline()
                            .tooltip("evenhub_main_msg_ctx CreateMessage with one text container on SID 0xE0")
                            .on_click(cx.listener(|this, _: &ClickEvent, _, cx| {
                                let (title, body) = (value(&this.page_title, cx), value(&this.page_body, cx));
                                this.send(commands::evenhub_page(&title, &body), cx);
                            })),
                    ),
            );

        let level = self.brightness.read(cx).value().start().round() as u8;
        let brightness = v_flex()
            .gap_3()
            .child(section_title("console-brightness-title", "Brightness"))
            .child(
                h_flex()
                    .gap_3()
                    .child(div().flex_1().child(
                        Slider::new(&self.brightness).accessibility_label("Brightness level"),
                    ))
                    .child(mono_label("brightness-level", level.to_string(), cx).w(rems(2.)))
                    .child(
                        self.send_button("g2-brightness", "Set")
                            .outline()
                            .tooltip("G2SettingPackage cmd 1 on SID 0x09")
                            .on_click(cx.listener(move |this, _: &ClickEvent, _, cx| {
                                this.send(commands::brightness(level), cx);
                            })),
                    ),
            );

        let presets =
            |id: &'static str, title: &'static str, presets: &[Preset], cx: &mut Context<Self>| {
                v_flex().gap_3().child(section_title(id, title)).child(
                    h_flex()
                        .flex_wrap()
                        .gap_2()
                        .children(presets.iter().map(|preset| self.preset_button(preset, cx))),
                )
            };

        v_flex()
            .gap_6()
            .child(lens)
            .child(brightness)
            .child(presets(
                "console-session-title",
                "G2 session",
                &commands::G2_SESSION,
                cx,
            ))
            .child(presets(
                "console-ring-title",
                "R1 ring",
                &commands::R1_COMMANDS,
                cx,
            ))
            .into_any_element()
    }

    fn render_g2_form(&self, cx: &mut Context<Self>) -> AnyElement {
        let g2 = &self.g2;
        let mono = cx.theme().mono_font_family.clone();
        v_flex()
            .gap_4()
            .child(
                v_form()
                    .columns(2)
                    .child(
                        field()
                            .label("Message")
                            .col_span(2)
                            .child(Input::new(&g2.message).id("g2-message")),
                    )
                    .child(
                        field()
                            .label("Service id")
                            .child(Input::new(&g2.sid).id("g2-sid")),
                    )
                    .child(
                        field()
                            .label("Channel")
                            .child(Select::new(&g2.channel).id("g2-channel")),
                    )
                    .child(
                        field()
                            .label("Flags")
                            .child(Input::new(&g2.flags).id("g2-flags")),
                    )
                    .child(
                        field()
                            .label("Sync id")
                            .child(Input::new(&g2.sync_id).id("g2-sync")),
                    )
                    .child(field().label("MTU").child(Input::new(&g2.mtu).id("g2-mtu")))
                    .child(
                        field()
                            .label("Fields")
                            .col_span(2)
                            .description("JSON. magicRandom gets a fresh value on every send.")
                            .child(
                                div()
                                    .id("g2-fields")
                                    .test_support()
                                    .child(Textarea::new(&g2.fields).font_family(mono.clone())),
                            ),
                    ),
            )
            .child(
                self.form_footer(
                    Composer::G2Message,
                    self.send_button("console-g2-send", "Send message")
                        .primary()
                        .on_click(
                            cx.listener(|this, _: &ClickEvent, _, cx| this.send_g2_message(cx)),
                        ),
                    cx,
                ),
            )
            .into_any_element()
    }

    fn render_r1_form(&self, cx: &mut Context<Self>) -> AnyElement {
        let r1 = &self.r1;
        v_flex()
            .gap_4()
            .child(
                v_form()
                    .columns(3)
                    .child(
                        field()
                            .label("Module")
                            .child(Input::new(&r1.module).id("r1-module")),
                    )
                    .child(
                        field()
                            .label("Command")
                            .child(Input::new(&r1.cmd).id("r1-cmd")),
                    )
                    .child(
                        field()
                            .label("Subcommand")
                            .child(Input::new(&r1.sub).id("r1-sub")),
                    )
                    .child(
                        field()
                            .label("Status")
                            .child(Input::new(&r1.status).id("r1-status")),
                    )
                    .child(
                        field()
                            .label("Serial")
                            .child(Input::new(&r1.serial).id("r1-serial")),
                    )
                    .child(
                        field()
                            .label("CRC variant")
                            .child(Select::new(&r1.variant).id("r1-variant")),
                    )
                    .child(
                        field()
                            .label("Payload")
                            .col_span(3)
                            .description("Hex bytes after the header.")
                            .child(
                                Input::new(&r1.payload)
                                    .id("r1-payload")
                                    .font_family(cx.theme().mono_font_family.clone()),
                            ),
                    ),
            )
            .child(
                self.form_footer(
                    Composer::R1Frame,
                    self.send_button("console-r1-send", "Send frame")
                        .primary()
                        .on_click(
                            cx.listener(|this, _: &ClickEvent, _, cx| this.send_r1_frame(cx)),
                        ),
                    cx,
                ),
            )
            .into_any_element()
    }

    fn render_wire_form(&self, cx: &mut Context<Self>) -> AnyElement {
        v_flex()
            .gap_4()
            .child(
                v_form()
                    .child(
                        field()
                            .label("Channel")
                            .child(Select::new(&self.wire.channel).id("wire-channel")),
                    )
                    .child(
                        field()
                            .label("Bytes")
                            .description("A whole frame in hex, header and checksum included.")
                            .child(
                                Input::new(&self.wire.hex)
                                    .id("wire-hex")
                                    .font_family(cx.theme().mono_font_family.clone()),
                            ),
                    ),
            )
            .child(
                self.form_footer(
                    Composer::RawFrame,
                    self.send_button("console-wire-send", "Send bytes")
                        .primary()
                        .on_click(
                            cx.listener(|this, _: &ClickEvent, _, cx| this.send_raw_frame(cx)),
                        ),
                    cx,
                ),
            )
            .into_any_element()
    }

    fn form_footer(&self, composer: Composer, send: Button, cx: &App) -> impl IntoElement {
        let error = self
            .form_error
            .as_ref()
            .filter(|(failed, _)| *failed == composer)
            .map(|(_, error)| error.clone());
        h_flex()
            .gap_3()
            .items_start()
            .justify_end()
            .when_some(error, |this, error| {
                this.child(
                    label("console-form-error", error)
                        .flex_1()
                        .text_sm()
                        .text_color(cx.theme().danger),
                )
            })
            .child(send)
    }
}

fn section_title(id: &'static str, title: &'static str) -> impl IntoElement {
    label(id, title).text_sm().font_semibold()
}
