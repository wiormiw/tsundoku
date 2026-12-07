//! Builds the app: the store, the API client, auth, the scheduler and the live link, wired to the
//! webview's commands and events. `run` is the only entry; nothing starts before it.

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use tauri::{AppHandle, Manager, RunEvent, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_specta::Event;
use tokio::sync::{Notify, watch};

use crate::api::{ApiClient, HttpTransport};
use crate::auth::{AuthService, OnSession, TokenVault, vault_for};
use crate::commands::{
    AppState, DataChanged, DeviceSettingsChanged, DraftUpdated, HelpUpdated, Inflight,
    SessionChanged, SignInFailed, SyncStatusChanged, TrialUpdated, specta_builder,
};
use crate::config::Config;
use crate::error::AppError;
use crate::lifecycle::Supervisor;
use crate::realtime::{RealtimeClient, RealtimeDeps, UiEvent};
use crate::scheduler::{OnSignedOut, SyncScheduler, SyncStatus, SyncTrigger, Trigger};
use crate::store::Store;
use crate::sync::{DEVICE_ID, DeviceIdentity, SyncConfig, SyncEngine};

/// The command-line flag a desktop shortcut binds, for desktops without global shortcuts (Wayland).
const QUICK_LOG_ARG: &str = "--quick-log";

/// `http://host/…` becomes `ws://host/ws`, `https` becomes `wss`.
pub fn ws_url_of(base: &url::Url) -> Result<url::Url, AppError> {
    let mut url = base.join("/ws").map_err(|e| AppError::Internal {
        message: e.to_string(),
    })?;
    let scheme = if base.scheme() == "https" {
        "wss"
    } else {
        "ws"
    };
    url.set_scheme(scheme).map_err(|()| AppError::Internal {
        message: "cannot make a socket URL".into(),
    })?;
    Ok(url)
}

/// This device's id, made once and kept in the store.
async fn device(store: &Store) -> Result<DeviceIdentity, AppError> {
    let id = match store.meta_get(DEVICE_ID).await? {
        Some(id) => id,
        None => {
            let id = uuid::Uuid::now_v7().to_string();
            store.meta_set(DEVICE_ID, &id).await?;
            id
        }
    };
    let name = gethostname::gethostname().to_string_lossy().into_owned();
    Ok(DeviceIdentity {
        id,
        platform: "desktop".into(),
        name,
    })
}

async fn start(handle: AppHandle, dir: &Path) -> Result<AppState, AppError> {
    let store = Store::open(&dir.join("tsundoku.db")).await?;
    let mut config = Config::default();
    if let Some(url) = store.setting_get("api_base_url").await? {
        config.api_base_url = url;
    }
    let base = url::Url::parse(&config.api_base_url).map_err(|e| AppError::InvalidInput {
        message: format!("api_base_url: {e}"),
    })?;
    let transport = Arc::new(HttpTransport::new(base.clone(), config.http_timeout)?);
    // One token per server, so pointing the app elsewhere never reuses a token.
    let vault: Arc<dyn TokenVault> = vault_for(dir, base.as_str());
    let api = ApiClient::new(transport, vault);
    let supervisor = Arc::new(Supervisor::new());
    let engine = Arc::new(SyncEngine::new(
        store.clone(),
        api.clone(),
        device(&store).await?,
        SyncConfig::from(&config),
    ));

    // Auth, the scheduler and the live link point at each other; the cells close the loop.
    let trigger_cell: Arc<OnceLock<SyncTrigger>> = Arc::default();
    let auth_cell: Arc<OnceLock<Arc<AuthService>>> = Arc::default();
    let session_changed = Arc::new(Notify::new());
    let on_session: OnSession = {
        let (handle, trigger_cell, session_changed) = (
            handle.clone(),
            trigger_cell.clone(),
            session_changed.clone(),
        );
        Arc::new(move |session| {
            let now_signed_in = session.signed_in;
            let _ = SessionChanged(session).emit(&handle);
            // The live link belongs to one session: drop it on any change.
            session_changed.notify_one();
            if now_signed_in && let Some(trigger) = trigger_cell.get() {
                trigger.now(Trigger::Startup);
            }
            let _ = DataChanged.emit(&handle);
        })
    };
    let auth = Arc::new(AuthService::new(
        api.clone(),
        store.clone(),
        engine.clone(),
        base.clone(),
        config.google_flow_ttl,
        on_session,
    ));
    let _ = auth_cell.set(auth.clone());
    let on_signed_out: OnSignedOut = {
        let auth_cell = auth_cell.clone();
        Arc::new(move || {
            if let Some(Err(error)) = auth_cell.get().map(|auth| auth.on_signed_out()) {
                tracing::warn!(%error, "could not clear the session");
            }
        })
    };
    let (status_tx, status) = watch::channel(SyncStatus::default());
    let trigger = SyncScheduler::spawn(&supervisor, engine, &config, status_tx, on_signed_out);
    let _ = trigger_cell.set(trigger.clone());

    let ui = {
        let handle = handle.clone();
        Arc::new(move |event: UiEvent| match event {
            UiEvent::DraftUpdated { goal_id, state } => {
                let _ = DraftUpdated { goal_id, state }.emit(&handle);
            }
            UiEvent::TrialUpdated {
                goal_id,
                attempt_id,
                state,
            } => {
                let _ = TrialUpdated {
                    goal_id,
                    attempt_id,
                    state,
                }
                .emit(&handle);
            }
            UiEvent::HelpUpdated { request_id, state } => {
                let _ = HelpUpdated { request_id, state }.emit(&handle);
            }
        })
    };
    let deps = RealtimeDeps {
        api: api.clone(),
        ws_url: ws_url_of(&base)?,
        store: store.clone(),
        trigger: trigger.clone(),
        ui,
        session: session_changed,
    };
    RealtimeClient::spawn(&supervisor, deps, &config);

    let reminders_handle = handle.clone();
    // Tell the webview each status change; a finished sync also means the data changed.
    let mut watched = status.clone();
    let cancel = supervisor.token();
    let observed = store.clone();
    supervisor.spawn("status-events", async move {
        loop {
            tokio::select! {
                () = cancel.cancelled() => return,
                changed = watched.changed() => if changed.is_err() { return },
            }
            let now = watched.borrow_and_update().clone();
            let _ = SyncStatusChanged(now).emit(&handle);
            if let Err(error) = crate::debt::observe(&observed).await {
                tracing::warn!(%error, "debt prompts not updated");
            }
            let _ = DataChanged.emit(&handle);
        }
    });

    crate::reminders::spawn(
        &supervisor,
        reminders_handle,
        store.clone(),
        config.reminder_tick,
    );

    trigger.now(Trigger::Startup);
    Ok(AppState {
        api: api.clone(),
        store,
        auth,
        trigger,
        status,
        inflight: Inflight::default(),
        supervisor,
        config,
    })
}

fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let dir = app.path().app_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let handle = app.handle().clone();
    let state = tauri::async_runtime::block_on(start(handle.clone(), &dir))?;
    let (auth, cancel) = (state.auth.clone(), state.supervisor.token());
    let store = state.store.clone();
    app.manage(state);

    let tray = crate::tray::build(&handle)?;
    app.manage(crate::tray::TrayPresent(tray));
    let shortcuts = handle.clone();
    tauri::async_runtime::spawn(async move {
        let applied = match crate::device::load(&store).await {
            Ok(settings) => crate::tray::apply_device(&shortcuts, &settings).await,
            Err(error) => Err(error),
        };
        if let Err(error) = applied {
            tracing::warn!(%error, "shortcut and autostart not applied");
        }
        if let Err(error) = crate::tray::refresh(&shortcuts).await {
            tracing::warn!(%error, "tray not filled");
        }
    });
    let changed = handle.clone();
    DeviceSettingsChanged::listen_any(app, move |event| {
        let (handle, settings) = (changed.clone(), event.payload.0);
        tauri::async_runtime::spawn(async move {
            if let Err(error) = crate::tray::apply_device(&handle, &settings).await {
                tracing::warn!(%error, "shortcut and autostart not applied");
            }
        });
    });
    // `tsundoku --quick-log` as the first launch opens the quick log rather than the main window.
    if std::env::args().any(|arg| arg == QUICK_LOG_ARG) {
        if tray && let Some(main) = handle.get_webview_window("main") {
            let _ = main.hide();
        }
        crate::tray::show_quick_log(&handle);
    }

    app.deep_link().on_open_url(move |event| {
        for url in event.urls() {
            let (auth, cancel, handle) = (auth.clone(), cancel.clone(), handle.clone());
            tauri::async_runtime::spawn(async move {
                if let Err(error) = auth.google_finish(url.as_str(), &cancel).await {
                    tracing::warn!(%error, "Google sign-in failed");
                    let _ = SignInFailed(error.to_string()).emit(&handle);
                }
            });
        }
    });
    // An installed app registers the scheme through its bundle; a dev build does it here.
    #[cfg(all(debug_assertions, any(target_os = "linux", windows)))]
    app.deep_link().register_all()?;
    Ok(())
}

pub fn run() {
    let builder = specta_builder();
    let invoke = builder.invoke_handler();
    let app = tauri::Builder::default()
        // First: a second launch (or a deep link opening one) hands its URL to this process.
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            if argv.iter().any(|arg| arg == QUICK_LOG_ARG) {
                crate::tray::show_quick_log(app);
            } else {
                crate::tray::show_main(app);
            }
        }))
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        crate::tray::show_quick_log(app);
                    }
                })
                .build(),
        )
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(invoke)
        // Closing the main window keeps the app in the tray (when there is one); the quick log hides.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let tray = window
                    .try_state::<crate::tray::TrayPresent>()
                    .is_some_and(|tray| tray.0);
                api.prevent_close();
                match crate::tray::close_action(window.label(), tray) {
                    crate::tray::CloseAction::Hide => {
                        let _ = window.hide();
                    }
                    // Through `RunEvent::ExitRequested`, so the shutdown path runs.
                    crate::tray::CloseAction::Quit => window.app_handle().exit(0),
                }
            }
            WindowEvent::Focused(false) if window.label() == crate::tray::QUICK_LOG => {
                let _ = window.hide();
            }
            _ => {}
        })
        .setup(move |app| {
            builder.mount_events(app);
            setup(app)
        })
        .build(tauri::generate_context!());
    let app = match app {
        Ok(app) => app,
        Err(error) => {
            tracing::error!(%error, "the app failed to start");
            std::process::exit(1);
        }
    };
    let stopping = AtomicBool::new(false);
    app.run(move |handle, event| {
        let RunEvent::ExitRequested { api, code, .. } = event else {
            return;
        };
        // The second request is our own `exit` below: let it through.
        if stopping.swap(true, Ordering::SeqCst) {
            return;
        }
        api.prevent_exit();
        let handle = handle.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(state) = handle.try_state::<AppState>() {
                let report = state
                    .supervisor
                    .shutdown(state.config.shutdown_timeout)
                    .await;
                tracing::info!(
                    finished = report.finished,
                    aborted = report.aborted,
                    "stopped"
                );
                state.store.close().await;
            }
            handle.exit(code.unwrap_or(0));
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn socket_url_follows_the_api_scheme() {
        let of = |s: &str| ws_url_of(&s.parse().unwrap()).unwrap().to_string();
        assert_eq!(of("http://127.0.0.1:4600"), "ws://127.0.0.1:4600/ws");
        assert_eq!(of("https://api.example.com/"), "wss://api.example.com/ws");
    }
}
