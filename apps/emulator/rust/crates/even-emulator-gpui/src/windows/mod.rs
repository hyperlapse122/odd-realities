//! The window set: the device window and the inspection windows the Window menu opens.

pub(crate) mod common;
pub mod console;
pub mod device;
pub mod events;
pub mod inspector;
pub mod logs;
mod mac_mic;
pub mod scenarios;

use crate::attend::{self, Setup};
use crate::device_host::DeviceHost;
use crate::host::HostConfig;
use gpui_kit::{
    Action, AnyWindowHandle, App, AppContext as _, Bounds, Entity, Global, KeyBinding, Menu,
    MenuItem, Pixels, Render, SharedString, TitlebarOptions, WindowBounds, WindowOptions, actions,
    px, size,
};
use std::collections::HashMap;

pub use device::DeviceView;

/// Key context of the device window, so device shortcuts do not fire in text fields elsewhere.
pub const DEVICE_CONTEXT: &str = "EvenDevice";

actions!(
    even_emulator,
    [
        OpenEvents,
        OpenConsole,
        OpenLogs,
        OpenInspector,
        OpenScenarios,
        TogglePause,
        RestartDevices,
        Quit
    ]
);

/// An inspection window the Window menu opens.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Panel {
    Events,
    Console,
    Logs,
    Inspector,
    Scenarios,
}

impl Panel {
    pub const ALL: [Panel; 5] = [
        Panel::Events,
        Panel::Console,
        Panel::Logs,
        Panel::Inspector,
        Panel::Scenarios,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Panel::Events => "Events",
            Panel::Console => "Protocol Console",
            Panel::Logs => "Logs",
            Panel::Inspector => "Inspector",
            Panel::Scenarios => "Scenarios",
        }
    }

    pub fn action(self) -> Box<dyn Action> {
        match self {
            Panel::Events => Box::new(OpenEvents),
            Panel::Console => Box::new(OpenConsole),
            Panel::Logs => Box::new(OpenLogs),
            Panel::Inspector => Box::new(OpenInspector),
            Panel::Scenarios => Box::new(OpenScenarios),
        }
    }

    fn shortcut(self) -> &'static str {
        match self {
            Panel::Events => "secondary-1",
            Panel::Console => "secondary-2",
            Panel::Logs => "secondary-3",
            Panel::Inspector => "secondary-4",
            Panel::Scenarios => "secondary-5",
        }
    }

    fn size(self) -> gpui_kit::Size<Pixels> {
        match self {
            Panel::Console => size(px(1100.), px(760.)),
            Panel::Inspector => size(px(900.), px(760.)),
            _ => size(px(960.), px(640.)),
        }
    }
}

/// App-wide state: the one device host and the inspection windows that are open.
pub struct Workbench {
    host: Entity<DeviceHost>,
    open: HashMap<Panel, AnyWindowHandle>,
}

impl Global for Workbench {}

pub fn bind_keys(cx: &mut App) {
    // `KeyBinding::new` cannot resolve `secondary-`, so these go through `load`.
    let app_bindings: [(&str, Box<dyn Action>); 3] = [
        ("secondary-q", Box::new(Quit)),
        ("secondary-p", Box::new(TogglePause)),
        ("secondary-shift-r", Box::new(RestartDevices)),
    ];
    let mut bindings: Vec<KeyBinding> = app_bindings
        .into_iter()
        .chain(Panel::ALL.map(|panel| (panel.shortcut(), panel.action())))
        .map(|(keys, action)| {
            KeyBinding::load(keys, action, None, false, None, cx).expect("valid app shortcut")
        })
        .collect();
    bindings.extend(device::key_bindings());
    cx.bind_keys(bindings);
}

/// The menu bar. Call after `bind_keys` so the items show their shortcuts.
pub fn set_menus(cx: &mut App) {
    cx.set_menus(vec![
        Menu::new("Even Emulator").items([MenuItem::action("Quit", Quit)]),
        Menu::new("Device").items([
            MenuItem::action("Run or pause", TogglePause),
            MenuItem::action("Restart devices", RestartDevices),
        ]),
        Menu::new("Window").items(Panel::ALL.map(|panel| MenuItem::Action {
            name: format!("{}…", panel.title()).into(),
            action: panel.action(),
            os_action: None,
            checked: false,
            disabled: false,
        })),
    ]);
}

/// Registers the app-level command handlers. They work from the menu bar, the device window's
/// Windows menu, and key bindings in any window.
pub fn register_actions(cx: &mut App) {
    cx.on_action(|_: &Quit, cx| cx.quit());
    cx.on_action(|_: &OpenEvents, cx| open_panel(Panel::Events, cx));
    cx.on_action(|_: &OpenConsole, cx| open_panel(Panel::Console, cx));
    cx.on_action(|_: &OpenLogs, cx| open_panel(Panel::Logs, cx));
    cx.on_action(|_: &OpenInspector, cx| open_panel(Panel::Inspector, cx));
    cx.on_action(|_: &OpenScenarios, cx| open_panel(Panel::Scenarios, cx));
    cx.on_action(|_: &TogglePause, cx| {
        if let Some(host) = host(cx) {
            host.update(cx, |host, cx| {
                let running = host.is_running();
                host.set_running(!running, cx);
            });
        }
    });
    cx.on_action(|_: &RestartDevices, cx| {
        if let Some(host) = host(cx) {
            host.update(cx, |host, cx| host.restart(cx));
        }
    });
}

/// The app's device host, once `launch` has run.
pub fn host(cx: &App) -> Option<Entity<DeviceHost>> {
    cx.try_global::<Workbench>().map(|w| w.host.clone())
}

fn window_options(title: impl Into<SharedString>, size: gpui_kit::Size<Pixels>) -> WindowOptions {
    WindowOptions {
        window_bounds: Some(WindowBounds::Windowed(Bounds::new(
            Default::default(),
            size,
        ))),
        titlebar: Some(TitlebarOptions {
            title: Some(title.into()),
            ..Default::default()
        }),
        app_id: Some("even-emu-gpui".into()),
        ..Default::default()
    }
}

/// Starts the device host and opens the device window. Closing that window quits the app.
pub fn launch(config: HostConfig, attended: Option<Setup>, cx: &mut App) {
    let host = cx.new(|cx| DeviceHost::new(config, cx));
    if let Some(setup) = &attended {
        host.update(cx, |host, cx| host.attend(setup.evidence(), cx));
    }
    let evidence = attended.as_ref().map(Setup::evidence);
    cx.set_global(Workbench {
        host: host.clone(),
        open: HashMap::new(),
    });
    let task = gpui_kit::open_window(
        window_options("Even G2", size(px(1024.), px(722.))),
        cx,
        move |window, cx| {
            cx.new(|cx| {
                let mut view = DeviceView::new(host, window, cx);
                if let Some(setup) = attended {
                    view.attend(setup, cx);
                }
                view
            })
        },
    );
    cx.spawn(async move |cx| {
        let Ok((handle, _)) = task.await else {
            if let Some(evidence) = evidence {
                attend::abandon(&evidence, "the device window did not open");
            }
            cx.update(|cx| cx.quit());
            return;
        };
        cx.update(|cx| {
            cx.on_window_closed(move |cx, closed| {
                if closed == handle.window_id() {
                    cx.quit();
                }
            })
            .detach();
        });
    })
    .detach();
}

/// Opens `panel`, or brings it to the front when it is already open.
pub fn open_panel(panel: Panel, cx: &mut App) {
    let Some(host) = host(cx) else {
        return;
    };
    // A closed window's handle fails to update, and the panel opens again.
    if let Some(handle) = cx.global::<Workbench>().open.get(&panel).copied()
        && handle
            .update(cx, |_, window, _| window.activate_window())
            .is_ok()
    {
        return;
    }
    let options = window_options(panel.title(), panel.size());
    let opened = match panel {
        Panel::Events => open_view(options, cx, move |window, cx| {
            events::EventsView::new(host, window, cx)
        }),
        Panel::Console => open_view(options, cx, move |window, cx| {
            console::ConsoleView::new(host, window, cx)
        }),
        Panel::Logs => open_view(options, cx, move |window, cx| {
            logs::LogsView::new(host, window, cx)
        }),
        Panel::Inspector => open_view(options, cx, move |window, cx| {
            inspector::InspectorView::new(host, window, cx)
        }),
        Panel::Scenarios => open_view(options, cx, move |window, cx| {
            scenarios::ScenariosView::new(host, window, cx)
        }),
    };
    cx.spawn(async move |cx| {
        if let Ok(handle) = opened.await {
            cx.update(|cx| {
                cx.global_mut::<Workbench>().open.insert(panel, handle);
            });
        }
    })
    .detach();
}

fn open_view<V: Render>(
    options: WindowOptions,
    cx: &mut App,
    build: impl FnOnce(&mut gpui_kit::Window, &mut gpui_kit::Context<V>) -> V + 'static,
) -> gpui_kit::Task<Result<AnyWindowHandle, String>> {
    let task = gpui_kit::open_window(options, cx, move |window, cx| {
        cx.new(|cx| build(window, cx))
    });
    cx.spawn(async move |_| {
        task.await
            .map(|(handle, _)| handle)
            .map_err(|e| e.to_string())
    })
}
