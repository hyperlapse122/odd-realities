//! Layout helpers shared by the inspection windows.

use gpui_kit::component::{ActiveTheme as _, label::Label, scroll::ScrollableElement as _, v_flex};
use gpui_kit::prelude::InteractiveElement as _;
use gpui_kit::{
    AnyElement, App, ElementId, IntoElement, ParentElement as _, SharedString, Styled as _,
    TestSupportExt as _, div,
};

/// Element ids accepted by the shared helpers. GPUI's ElementId tuple impls
/// only cover numeric second elements, so string/number pairs are formatted here.
pub(crate) trait UiId {
    fn element_id(self) -> ElementId;
}

impl UiId for &'static str {
    fn element_id(self) -> ElementId {
        ElementId::from(self)
    }
}

impl UiId for String {
    fn element_id(self) -> ElementId {
        ElementId::from(self)
    }
}

impl<T: std::fmt::Display> UiId for (&'static str, T) {
    fn element_id(self) -> ElementId {
        ElementId::from(format!("{}:{}", self.0, self.1))
    }
}

pub(crate) fn label(id: impl UiId, text: impl Into<SharedString>) -> Label {
    Label::new(text).id(id.element_id())
}

pub(crate) fn mono_label(id: impl UiId, text: impl Into<SharedString>, cx: &App) -> Label {
    label(id, text)
        .font_family(cx.theme().mono_font_family.clone())
        .text_xs()
}

pub(crate) fn page_scroll(id: &'static str, children: Vec<AnyElement>) -> AnyElement {
    // Keep the observed wrapper outside the Scrollable component so the stable
    // id remains addressable by driver/test selectors while wheel events reach
    // the inner scroll container.
    v_flex()
        .id(id)
        .test_support()
        .flex_1()
        .min_h_0()
        .min_w_0()
        .w_full()
        .child(
            div()
                .flex_1()
                .min_h_0()
                .w_full()
                .overflow_y_scrollbar()
                .child(v_flex().p_4().gap_4().w_full().children(children)),
        )
        .into_any_element()
}
