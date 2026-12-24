//! The console page's right pane: each request with the session's answer and the replies.

use super::ConsoleView;
use super::history::{Exchange, REPLY_WINDOW_MS, ReplyFilter, Status};
use crate::model;
use crate::windows::common::{UiId as _, label, mono_label, page_scroll};
use gpui_kit::component::{
    ActiveTheme as _, Disableable as _, Sizable as _, StyledExt as _,
    button::{Button, ButtonVariants as _},
    h_flex,
    spinner::Spinner,
    tag::Tag,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, ClickEvent, Context, InteractiveElement as _, IntoElement, ParentElement as _,
    Styled as _, TestSupportExt as _,
};

impl ConsoleView {
    pub(super) fn render_history(&self, cx: &mut Context<Self>) -> impl IntoElement {
        let muted = cx.theme().muted_foreground;
        let count = match self.history.len() {
            0 => None,
            1 => Some("1 request".to_string()),
            n => Some(format!("{n} requests")),
        };
        let header = h_flex()
            .px_4()
            .py_2()
            .gap_2()
            .justify_between()
            .border_b_1()
            .border_color(cx.theme().border)
            .child(
                h_flex()
                    .gap_2()
                    .items_baseline()
                    .child(
                        label("console-history-title", "History")
                            .text_sm()
                            .font_semibold(),
                    )
                    .when_some(count, |this, count| {
                        this.child(
                            label("console-history-count", count)
                                .text_xs()
                                .text_color(muted),
                        )
                    }),
            )
            .child(
                Button::new("console-history-clear")
                    .label("Clear")
                    .ghost()
                    .small()
                    .disabled(self.history.len() == 0)
                    .on_click(cx.listener(|this, _: &ClickEvent, _, cx| {
                        this.history.clear();
                        cx.notify();
                    })),
            );
        let body = if self.history.len() == 0 {
            v_flex()
                .flex_1()
                .items_center()
                .justify_center()
                .p_6()
                .child(
                    label(
                        "console-history-empty",
                        "Requests you send show up here, with the frames the devices send back.",
                    )
                    .text_sm()
                    .text_color(muted),
                )
                .into_any_element()
        } else {
            let rows = self
                .history
                .exchanges()
                .map(|exchange| exchange_row(exchange, cx))
                .collect();
            page_scroll("console-history", rows)
        };
        v_flex()
            .flex_1()
            .min_w_0()
            .h_full()
            .child(header)
            .child(body)
    }
}

fn exchange_row(exchange: &Exchange, cx: &App) -> AnyElement {
    let theme = cx.theme();
    let muted = theme.muted_foreground;
    let id = exchange.id;
    let status = match &exchange.status {
        Status::Pending => h_flex()
            .gap_1()
            .child(Spinner::new().xsmall().color(muted))
            .child(
                label(("exchange-status", id), "Sending")
                    .text_xs()
                    .text_color(muted),
            )
            .into_any_element(),
        Status::Failed(_) => Tag::danger().xsmall().child("Failed").into_any_element(),
        Status::Sent { time_ms, .. } => label(
            ("exchange-status", id),
            format!("Sent at {}", model::format_time_ms(*time_ms)),
        )
        .text_xs()
        .text_color(muted)
        .into_any_element(),
    };
    let mut row = v_flex()
        .id(("exchange", id).element_id())
        .test_support()
        .gap_1p5()
        .pb_3()
        .border_b_1()
        .border_color(theme.border)
        .child(
            h_flex()
                .gap_2()
                .justify_between()
                .child(
                    label(("exchange-label", id), exchange.request.label.clone())
                        .text_sm()
                        .font_medium(),
                )
                .child(status),
        )
        .child(
            mono_label(("exchange-request", id), exchange.summary.clone(), cx)
                .text_color(muted)
                .line_clamp(2),
        );
    match &exchange.status {
        Status::Pending => {}
        Status::Failed(error) => {
            row = row.child(
                label(("exchange-error", id), error.clone())
                    .text_sm()
                    .text_color(theme.danger),
            );
        }
        Status::Sent {
            result, listening, ..
        } => {
            row = row.child(
                h_flex()
                    .gap_2()
                    .items_start()
                    .child(
                        label(("exchange-result-caption", id), "Result")
                            .flex_shrink_0()
                            .text_xs()
                            .text_color(muted),
                    )
                    .child(
                        mono_label(("exchange-result", id), result.clone(), cx)
                            .min_w_0()
                            .text_color(muted)
                            .line_clamp(1),
                    ),
            );
            for (n, reply) in exchange.replies.iter().enumerate() {
                let key = format!("{id}-{n}");
                row = row.child(
                    v_flex()
                        .gap_0p5()
                        .pl_3()
                        .border_l_2()
                        .border_color(theme.border)
                        .child(
                            h_flex()
                                .gap_2()
                                .child(
                                    mono_label(("reply-head", key.clone()), reply.head.clone(), cx)
                                        .font_medium(),
                                )
                                .child(
                                    label(
                                        ("reply-after", key.clone()),
                                        format!("+{} ms", reply.after_ms),
                                    )
                                    .text_xs()
                                    .text_color(muted),
                                ),
                        )
                        .when(!reply.body.is_empty(), |this| {
                            this.child(
                                mono_label(("reply-body", key), reply.body.clone(), cx)
                                    .text_color(muted)
                                    .line_clamp(3),
                            )
                        }),
                );
            }
            if exchange.more_replies > 0 {
                row = row.child(
                    label(
                        ("exchange-more", id),
                        format!("{} more replies", exchange.more_replies),
                    )
                    .text_xs()
                    .text_color(muted),
                );
            }
            if exchange.replies.is_empty() && exchange.request.replies != ReplyFilter::None {
                let note = if *listening {
                    "Listening for replies".to_string()
                } else {
                    format!("No reply within {} s.", REPLY_WINDOW_MS / 1000)
                };
                row = row.child(
                    h_flex()
                        .gap_1()
                        .when(*listening, |this| {
                            this.child(Spinner::new().xsmall().color(muted))
                        })
                        .child(
                            label(("exchange-waiting", id), note)
                                .text_xs()
                                .text_color(muted),
                        ),
                );
            }
        }
    }
    row.into_any_element()
}
