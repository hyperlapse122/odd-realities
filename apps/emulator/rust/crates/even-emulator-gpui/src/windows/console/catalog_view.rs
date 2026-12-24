//! The schema pages: G2 messages, R1 commands, and the hardware each backend models.

use super::schema::{Catalog, CatalogIndex, MessageSchema};
use super::{CatalogLoad, ConsoleView, MessageDetail};
use crate::windows::common::{label, mono_label, page_scroll};
use gpui_kit::component::{
    ActiveTheme as _, Sizable as _, StyledExt as _,
    button::{Button, ButtonVariants as _},
    description_list::DescriptionList,
    h_flex,
    list::{List, ListState},
    spinner::Spinner,
    v_flex,
};
use gpui_kit::prelude::FluentBuilder as _;
use gpui_kit::{
    AnyElement, App, ClickEvent, Context, Entity, InteractiveElement as _, IntoElement,
    ParentElement as _, SharedString, Styled as _, TestSupportExt as _, div, rems,
};

impl ConsoleView {
    pub(super) fn render_messages(&self, cx: &mut Context<Self>) -> AnyElement {
        let catalog = match self.loaded_catalog(cx) {
            Ok(catalog) => catalog,
            Err(placeholder) => return placeholder,
        };
        let detail = match &self.message {
            MessageDetail::None => {
                empty_detail("message-empty", "Select a message to see its fields.", cx)
            }
            MessageDetail::Loading(_) => loading_detail(cx),
            MessageDetail::Failed(error) => empty_detail("message-error", error.clone(), cx),
            MessageDetail::Ready(schema) => self.message_detail(schema, catalog, cx),
        };
        index_page(
            "message-index",
            &self.message_index,
            "Search messages",
            detail,
            cx,
        )
    }

    fn message_detail(
        &self,
        schema: &MessageSchema,
        catalog: &Catalog,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let muted = cx.theme().muted_foreground;
        let service = catalog.service(&schema.name);
        let title = v_flex()
            .gap_1()
            .min_w_0()
            .child(
                label("message-name", schema.name.clone())
                    .text_lg()
                    .font_semibold(),
            )
            .when_some(service, |this, service| {
                this.child(
                    label(
                        "message-service",
                        format!("Service 0x{:02X} {}", service.sid, service.name),
                    )
                    .text_sm()
                    .text_color(muted),
                )
            });
        let heading = h_flex()
            .gap_3()
            .items_start()
            .justify_between()
            .child(title)
            .child(
                Button::new("message-compose")
                    .label("Compose message")
                    .small()
                    .primary()
                    .on_click(cx.listener(|this, _: &ClickEvent, window, cx| {
                        this.compose_message(window, cx)
                    })),
            );
        let header = |text: &'static str| {
            label(("message-column", text), text)
                .text_xs()
                .text_color(muted)
        };
        let table = v_flex()
            .id("message-fields")
            .test_support()
            .child(
                h_flex()
                    .gap_3()
                    .pb_1()
                    .border_b_1()
                    .border_color(cx.theme().border)
                    .child(div().w(rems(10.)).child(header("Field")))
                    .child(div().w(rems(2.5)).child(header("Tag")))
                    .child(div().w(rems(12.)).child(header("Type")))
                    .child(div().flex_1().child(header("Values"))),
            )
            .children(schema.fields.iter().map(|field| {
                h_flex()
                    .gap_3()
                    .py_1p5()
                    .items_start()
                    .border_b_1()
                    .border_color(cx.theme().border)
                    .child(div().w(rems(10.)).min_w_0().child(mono_label(
                        ("field", field.name.clone()),
                        field.name.clone(),
                        cx,
                    )))
                    .child(div().w(rems(2.5)).child(mono_label(
                        ("field-tag", field.name.clone()),
                        field.tag.to_string(),
                        cx,
                    )))
                    .child(div().w(rems(12.)).min_w_0().child(mono_label(
                        ("field-type", field.name.clone()),
                        field.ty.clone(),
                        cx,
                    )))
                    .child(
                        div()
                            .flex_1()
                            .min_w_0()
                            .text_xs()
                            .text_color(muted)
                            .child(field.values.clone()),
                    )
            }))
            .when(schema.fields.is_empty(), |this| {
                this.child(
                    label("message-no-fields", "No fields.")
                        .text_sm()
                        .text_color(muted)
                        .pt_2(),
                )
            });
        page_scroll(
            "message-detail",
            vec![heading.into_any_element(), table.into_any_element()],
        )
    }

    pub(super) fn render_r1_commands(&self, cx: &mut Context<Self>) -> AnyElement {
        if let Err(placeholder) = self.loaded_catalog(cx) {
            return placeholder;
        }
        let detail = match &self.r1_command {
            None => empty_detail("r1-command-empty", "Select a command to see its bytes.", cx),
            Some(command) => {
                let [module, cmd, sub] = command.wire;
                let heading = h_flex()
                    .gap_3()
                    .justify_between()
                    .child(
                        label("r1-command-name", command.name.clone())
                            .text_lg()
                            .font_semibold(),
                    )
                    .child(
                        Button::new("r1-command-compose")
                            .label("Compose frame")
                            .small()
                            .primary()
                            .on_click(cx.listener(|this, _: &ClickEvent, window, cx| {
                                this.compose_frame(window, cx)
                            })),
                    );
                let bytes = DescriptionList::new()
                    .columns(1)
                    .item("Module", command.module.to_string(), 1)
                    .item("Command", command.cmd.to_string(), 1)
                    .item("Subcommand", command.sub.to_string(), 1)
                    .item("Wire bytes", format!("{module:02X} {cmd:02X} {sub:02X}"), 1);
                page_scroll(
                    "r1-command-detail",
                    vec![heading.into_any_element(), bytes.into_any_element()],
                )
            }
        };
        index_page(
            "r1-command-index",
            &self.r1_index,
            "Search commands",
            detail,
            cx,
        )
    }

    pub(super) fn render_coverage(&self, cx: &mut Context<Self>) -> AnyElement {
        let catalog = match self.loaded_catalog(cx) {
            Ok(catalog) => catalog,
            Err(placeholder) => return placeholder,
        };
        let muted = cx.theme().muted_foreground;
        let intro = label(
            "coverage-intro",
            format!("What the {} backend models of each device.", self.backend),
        )
        .text_sm()
        .text_color(muted)
        .into_any_element();
        let devices = catalog.coverage.iter().map(|(device, areas)| {
            let list = areas
                .iter()
                .fold(DescriptionList::new().columns(1), |list, (area, text)| {
                    list.item(area.clone(), text.clone(), 1)
                });
            v_flex()
                .gap_3()
                .child(
                    label(("coverage-title", *device), format!("{device} hardware"))
                        .text_sm()
                        .font_semibold(),
                )
                .map(|this| {
                    if areas.is_empty() {
                        this.child(
                            label(("coverage-none", *device), "Nothing reported.")
                                .text_sm()
                                .text_color(muted),
                        )
                    } else {
                        this.child(list)
                    }
                })
                .into_any_element()
        });
        page_scroll("coverage", std::iter::once(intro).chain(devices).collect())
    }

    /// The catalog, or what the schema pages show until it is loaded.
    fn loaded_catalog(&self, cx: &App) -> Result<&Catalog, AnyElement> {
        match &self.catalog {
            CatalogLoad::Ready(catalog) => Ok(catalog),
            CatalogLoad::Waiting => Err(empty_detail(
                "catalog-waiting",
                "The schema loads once the devices are running.",
                cx,
            )),
            CatalogLoad::Loading => Err(loading_detail(cx)),
            CatalogLoad::Failed(error) => Err(empty_detail(
                "catalog-error",
                format!("The schema did not load: {error}"),
                cx,
            )),
        }
    }
}

fn index_page(
    id: &'static str,
    index: &Entity<ListState<CatalogIndex>>,
    placeholder: &'static str,
    detail: AnyElement,
    cx: &App,
) -> AnyElement {
    h_flex()
        .size_full()
        .items_start()
        .child(
            div()
                .id(id)
                .test_support()
                .w(rems(20.))
                .flex_shrink_0()
                .h_full()
                .border_r_1()
                .border_color(cx.theme().border)
                .child(List::new(index).search_placeholder(placeholder)),
        )
        .child(div().flex_1().min_w_0().h_full().child(detail))
        .into_any_element()
}

fn empty_detail(id: &'static str, text: impl Into<SharedString>, cx: &App) -> AnyElement {
    v_flex()
        .size_full()
        .items_center()
        .justify_center()
        .p_6()
        .child(
            label(id, text)
                .text_sm()
                .text_color(cx.theme().muted_foreground),
        )
        .into_any_element()
}

fn loading_detail(cx: &App) -> AnyElement {
    v_flex()
        .size_full()
        .items_center()
        .justify_center()
        .child(Spinner::new().color(cx.theme().muted_foreground))
        .into_any_element()
}
