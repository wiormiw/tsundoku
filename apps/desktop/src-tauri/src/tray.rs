//! The tray menu (today's activities, one click logs what is left), the quick-log window, the
//! global shortcut and autostart.

use std::fmt::Display;

use tauri::menu::{Menu, MenuEvent, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_global_shortcut::GlobalShortcutExt;
use tauri_specta::Event;

use crate::commands::{AppState, DataChanged, log_activity_in};
use crate::device::DeviceSettings;
use crate::error::AppError;
use crate::today::{TodayGoal, today_in};

const TRAY: &str = "main";
/// The quick-log window's label, as `tauri.conf.json` declares it.
pub const QUICK_LOG: &str = "quick-log";
/// Meta key: why the global shortcut is not registered; empty when it is.
pub const SHORTCUT_ERROR: &str = "shortcut_error";
/// What the Settings screen says when there is no global shortcut.
pub const NO_SHORTCUTS: &str = "Global shortcuts are not available on this desktop. Bind `tsundoku --quick-log` in your system's shortcut settings";

/// A tray item's id: `log:<goal>:<activity>`.
const LOG: &str = "log:";

fn figure(n: f64) -> String {
    if n.fract() == 0.0 {
        format!("{n:.0}")
    } else {
        format!("{n:.1}")
    }
}

/// One item per activity of today's running goals: what is left of the floor, or that it is met.
pub fn tray_items(today: &[TodayGoal]) -> Vec<(String, String)> {
    today
        .iter()
        .filter(|goal| goal.phase == "running" && !goal.offline_today)
        .flat_map(|goal| {
            goal.activities.iter().map(move |activity| {
                let left = (activity.total - activity.logged_today).max(0.0);
                let label = if goal.stale {
                    format!("{}, today's figures after the next sync", activity.name)
                } else if left > 0.0 && activity.unit == "done" {
                    format!("{}, not done", activity.name)
                } else if left > 0.0 {
                    format!("{}, {} {} left", activity.name, figure(left), activity.unit)
                } else {
                    format!("{}, floor met", activity.name)
                };
                (
                    format!("{LOG}{}:{}", goal.goal_id, activity.activity_id),
                    label,
                )
            })
        })
        .collect()
}

fn internal(error: impl Display) -> AppError {
    AppError::Internal {
        message: error.to_string(),
    }
}

fn menu(app: &AppHandle, items: &[(String, String)]) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    for (id, label) in items {
        menu.append(&MenuItem::with_id(app, id, label, true, None::<&str>)?)?;
    }
    if !items.is_empty() {
        menu.append(&PredefinedMenuItem::separator(app)?)?;
    }
    menu.append(&MenuItem::with_id(
        app,
        "quick-log",
        "Quick log",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(
        app,
        "open",
        "Open Tsundoku",
        true,
        None::<&str>,
    )?)?;
    menu.append(&MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?)?;
    Ok(menu)
}

/// Whether this desktop has a tray. Without one, closing the main window must quit, or nothing
/// could bring it back.
pub struct TrayPresent(pub bool);

/// The tray icon, its menu filled once the store answers; rebuilt on every `DataChanged`. A
/// desktop without the appindicator library makes Tauri panic while loading it, so that is caught
/// and the app runs without a tray.
pub fn build(app: &AppHandle) -> Result<bool, AppError> {
    let mut tray = TrayIconBuilder::with_id(TRAY)
        .tooltip("Tsundoku")
        .menu(&menu(app, &[]).map_err(internal)?)
        .on_menu_event(on_menu);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    match std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| tray.build(app))) {
        Ok(built) => {
            built.map_err(internal)?;
        }
        Err(_) => {
            tracing::warn!("no tray on this desktop (appindicator library not found)");
            return Ok(false);
        }
    }
    let handle = app.clone();
    DataChanged::listen_any(app, move |_| {
        let handle = handle.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = refresh(&handle).await {
                tracing::warn!(%error, "tray not refreshed");
            }
        });
    });
    Ok(true)
}

pub async fn refresh(app: &AppHandle) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let today = today_in(&state.store, state.config.trial_prompt_days).await?;
    let menu = menu(app, &tray_items(&today)).map_err(internal)?;
    if let Some(tray) = app.tray_by_id(TRAY) {
        tray.set_menu(Some(menu)).map_err(internal)?;
    }
    Ok(())
}

fn on_menu(app: &AppHandle, event: MenuEvent) {
    match event.id().as_ref() {
        "quick-log" => show_quick_log(app),
        "open" => show_main(app),
        // Through `RunEvent::ExitRequested`, so C1's shutdown runs.
        "quit" => app.exit(0),
        id => {
            if let Some((goal, activity)) = id.strip_prefix(LOG).and_then(|r| r.split_once(':')) {
                let (app, goal, activity) = (app.clone(), goal.to_owned(), activity.to_owned());
                tauri::async_runtime::spawn(async move {
                    if let Err(error) = log_left(&app, &goal, &activity).await {
                        tracing::warn!(%error, "tray log failed");
                    }
                });
            }
        }
    }
}

/// Logs what is left of today's floor for one activity; nothing when it is met.
async fn log_left(app: &AppHandle, goal_id: &str, activity_id: &str) -> Result<(), AppError> {
    let state = app.state::<AppState>();
    let today = today_in(&state.store, state.config.trial_prompt_days).await?;
    // Stale figures are yesterday's: what is left of them is not today's floor.
    let left = today
        .iter()
        .filter(|g| g.goal_id == goal_id && !g.stale)
        .flat_map(|g| &g.activities)
        .find(|a| a.activity_id == activity_id)
        .map_or(0.0, |a| (a.total - a.logged_today).max(0.0));
    if left > 0.0 {
        log_activity_in(
            &state.store,
            &state.trigger,
            goal_id,
            activity_id,
            left,
            None,
        )
        .await?;
        let _ = DataChanged.emit(app);
    }
    Ok(())
}

pub fn show_quick_log(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(QUICK_LOG) {
        let _ = window.center();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

pub fn show_main(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn wayland() -> bool {
    std::env::var("XDG_SESSION_TYPE").is_ok_and(|t| t == "wayland")
        || std::env::var_os("WAYLAND_DISPLAY").is_some()
}

/// Registers the quick-log shortcut and sets autostart from the device settings. A shortcut that
/// cannot work is kept as meta `shortcut_error` for the Settings screen.
pub async fn apply_device(app: &AppHandle, settings: &DeviceSettings) -> Result<(), AppError> {
    let shortcuts = app.global_shortcut();
    shortcuts.unregister_all().map_err(internal)?;
    // A grab through XWayland registers fine and then never fires, so Wayland counts as no support.
    let error = if wayland() {
        NO_SHORTCUTS.to_owned()
    } else {
        match shortcuts.register(settings.quick_log_shortcut.as_str()) {
            Ok(()) => String::new(),
            Err(error) => format!("{NO_SHORTCUTS} ({error})"),
        }
    };
    app.state::<AppState>()
        .store
        .meta_set(SHORTCUT_ERROR, &error)
        .await?;

    // A dev build would register its own debug binary to start at login: only a release does it.
    #[cfg(not(debug_assertions))]
    {
        use tauri_plugin_autostart::ManagerExt;
        let launcher = app.autolaunch();
        let result = if settings.start_at_login {
            launcher.enable()
        } else {
            launcher.disable()
        };
        if let Err(error) = result {
            tracing::warn!(%error, "autostart not changed");
        }
    }
    Ok(())
}

/// What closing a window does.
#[derive(Debug, PartialEq, Eq)]
pub enum CloseAction {
    /// Keep the app running, the window hidden.
    Hide,
    /// Quit through the exit path (the hidden quick-log window would otherwise keep the process
    /// alive with nothing on screen).
    Quit,
}

pub fn close_action(label: &str, tray_present: bool) -> CloseAction {
    if label == QUICK_LOG || tray_present {
        CloseAction::Hide
    } else {
        CloseAction::Quit
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::today::TodayActivity;

    #[test]
    fn closing_main_without_a_tray_quits() {
        assert_eq!(close_action("main", false), CloseAction::Quit);
        assert_eq!(close_action("main", true), CloseAction::Hide);
        assert_eq!(close_action(QUICK_LOG, false), CloseAction::Hide);
    }

    fn goal(logged: f64) -> TodayGoal {
        TodayGoal {
            goal_id: "g1".into(),
            title: "Read".into(),
            timezone: "Asia/Jakarta".into(),
            date: "2026-12-07".into(),
            offline_today: false,
            stale: false,
            phase: "running".into(),
            activities: vec![TodayActivity {
                activity_id: "a1".into(),
                name: "Read DDIA".into(),
                unit: "pages".into(),
                floor: 20.0,
                debt_due: 6.0,
                total: 26.0,
                logged_today: logged,
                done: logged >= 26.0,
            }],
            trials: vec![],
        }
    }

    #[test]
    fn tray_items_name_what_is_left() {
        assert_eq!(
            tray_items(&[goal(10.0)]),
            vec![(
                "log:g1:a1".to_string(),
                "Read DDIA, 16 pages left".to_string()
            )]
        );
    }

    #[test]
    fn stale_tray_items_wait_for_the_sync() {
        let mut stale = goal(30.0);
        stale.stale = true;
        assert_eq!(
            tray_items(&[stale])[0].1,
            "Read DDIA, today's figures after the next sync"
        );
    }

    #[test]
    fn yes_no_activities_say_not_done() {
        let mut binary = goal(0.0);
        binary.activities[0].unit = "done".into();
        binary.activities[0].total = 1.0;
        assert_eq!(tray_items(&[binary])[0].1, "Read DDIA, not done");
    }

    #[test]
    fn tray_items_say_floor_met() {
        assert_eq!(tray_items(&[goal(30.0)])[0].1, "Read DDIA, floor met");
        let mut offline = goal(0.0);
        offline.offline_today = true;
        assert!(
            tray_items(&[offline]).is_empty(),
            "an offline day asks nothing"
        );
    }
}
