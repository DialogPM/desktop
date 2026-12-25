//! Tauri shell: starts the chat core and exposes it to the web UI as commands and events.

mod attention;
mod badge;
mod clipboard;
mod idle;
#[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
mod keystore;
mod links;
#[cfg(target_os = "macos")]
mod mac_notify;
mod commands;
mod media;
mod picked;
mod profiles;
mod sounds;
mod transfers;
mod tray;
mod updater;
mod video_shrink;

use std::path::PathBuf;
use std::sync::Arc;

use chat_core::EventSink;
use tauri::{AppHandle, Emitter, Manager};

/// Built-in default server. Override at build time with `CHATAPP_DEFAULT_SERVER`.
fn default_server_url() -> String {
    match option_env!("CHATAPP_DEFAULT_SERVER") {
        Some(url) if !url.is_empty() => url.to_string(),
        _ if cfg!(debug_assertions) => "http://localhost:8080".to_string(),
        _ => "https://chat.dialog.pm".to_string(),
    }
}

fn platform() -> &'static str {
    if cfg!(target_os = "android") {
        "android"
    } else if cfg!(target_os = "ios") {
        "ios"
    } else {
        "desktop"
    }
}

/// Identifiers the app had before (newest first): the data folder named after one of them is
/// moved to the current one on the first start (`migrate_legacy_data_dir`).
const LEGACY_IDENTIFIERS: [&str; 1] = ["com.dialog.app"];
/// Windows: the data lives in `%APPDATA%\.dialog` (a short name next to the other apps' folders)
/// instead of the identifier-named folder Tauri gives by default.
const WINDOWS_DATA_DIR: &str = ".dialog";

/// Base data directory: `CHATAPP_DATA_DIR` if set (e.g. to run two copies side by side during
/// development), otherwise the platform's app data directory (on Windows `%APPDATA%\.dialog`).
/// Each account (profile) has its own directory inside it (profiles.rs).
fn data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    match std::env::var_os("CHATAPP_DATA_DIR").filter(|v| !v.is_empty()) {
        Some(dir) => Ok(PathBuf::from(dir)),
        None => {
            let default = app.path().app_data_dir()?;
            let dir = if cfg!(target_os = "windows") {
                default.parent().map_or(default.clone(), |p| p.join(WINDOWS_DATA_DIR))
            } else {
                default.clone()
            };
            // Earlier folder names, newest first: the identifier-named one (Windows only, where
            // the folder moved) and the ones of the earlier identifiers.
            let mut legacy: Vec<PathBuf> = Vec::new();
            if dir != default {
                legacy.push(default.clone());
            }
            if let Some(parent) = default.parent() {
                legacy.extend(LEGACY_IDENTIFIERS.iter().map(|id| parent.join(id)));
            }
            migrate_legacy_data_dir(&dir, &legacy);
            Ok(dir)
        }
    }
}

/// Moves the data of an earlier folder name into the current directory (once, if the current one
/// does not exist yet), so a rename keeps the accounts on this device.
fn migrate_legacy_data_dir(dir: &std::path::Path, legacy: &[PathBuf]) {
    if dir.exists() {
        return;
    }
    let Some(old) = legacy.iter().find(|p| p.as_path() != dir && p.is_dir()) else { return };
    match std::fs::rename(old, dir) {
        Ok(()) => log::info!("moved app data from {} to {}", old.display(), dir.display()),
        Err(e) => log::warn!("could not move app data from {}: {e}", old.display()),
    }
}

#[cfg(test)]
mod data_dir_tests {
    use super::{migrate_legacy_data_dir, LEGACY_IDENTIFIERS};

    /// macOS: the folder is named after the identifier; the one of the previous identifier
    /// (what users have installed today) is renamed to it.
    #[test]
    fn renames_the_previous_identifiers_folder() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("pm.dialog.chat");
        let previous = tmp.path().join(LEGACY_IDENTIFIERS[0]);
        std::fs::create_dir_all(previous.join("profiles")).unwrap();
        std::fs::write(previous.join("profiles.json"), b"{}").unwrap();
        let legacy: Vec<_> = LEGACY_IDENTIFIERS.iter().map(|id| tmp.path().join(id)).collect();
        migrate_legacy_data_dir(&dir, &legacy);
        assert!(dir.join("profiles.json").exists());
        assert!(!previous.exists());
    }

    /// Windows: `.dialog` takes over from the identifier-named folders, newest first.
    #[test]
    fn moves_the_first_existing_legacy_folder_once() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(".dialog");
        let old_id = tmp.path().join("pm.dialog.chat");
        let older = tmp.path().join(LEGACY_IDENTIFIERS[0]);
        std::fs::create_dir_all(older.join("profiles")).unwrap();
        std::fs::create_dir_all(old_id.join("profiles")).unwrap();
        std::fs::write(old_id.join("profiles.json"), b"{}").unwrap();
        migrate_legacy_data_dir(&dir, &[old_id.clone(), older.clone()]);
        assert!(dir.join("profiles.json").exists(), "the newest earlier folder became the current one");
        assert!(!old_id.exists());
        assert!(older.exists(), "only the first match moves");
        // A second start changes nothing.
        migrate_legacy_data_dir(&dir, &[old_id, older.clone()]);
        assert!(older.exists());
    }

    #[test]
    fn nothing_to_move_keeps_a_missing_dir_missing() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join(".dialog");
        migrate_legacy_data_dir(&dir, &[tmp.path().join("none")]);
        assert!(!dir.exists());
    }
}

/// WebKitGTK ships with media capture (and WebRTC) disabled and denies permission requests nobody
/// handles, so getUserMedia (voice notes, QR scanning) would never work on Linux. macOS and
/// Windows ask the user through the OS instead.
#[cfg(target_os = "linux")]
fn enable_media_capture(webview: tauri::webview::PlatformWebview) {
    use webkit2gtk::glib::prelude::*;
    use webkit2gtk::{PermissionRequestExt, SettingsExt, UserMediaPermissionRequest, WebViewExt};
    let view = webview.inner();
    if let Some(settings) = WebViewExt::settings(&view) {
        settings.set_enable_media_stream(true);
        settings.set_enable_mediasource(true);
        // Voice calls (WebRTC). Set as a property so older WebKitGTK builds without it still work.
        if settings.find_property("enable-webrtc").is_some() {
            if !settings.property::<bool>("enable-webrtc") {
                settings.set_property("enable-webrtc", true);
                // The page was created before this setting: reload so it gets RTCPeerConnection.
                view.reload();
            }
        } else {
            log::warn!("this WebKitGTK has no WebRTC support: voice calls are unavailable");
        }
    }
    view.connect_permission_request(|_, request| {
        if request.downcast_ref::<UserMediaPermissionRequest>().is_some() {
            request.allow();
            return true;
        }
        false
    });
}

/// The app's own pages (the bundled UI, or the dev server in debug builds). The webview may
/// navigate only there: a message link, a dropped file or injected markup must never replace
/// the app with another page that could then call the commands.
fn is_app_url(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    let app_origin = match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost"),
        _ => false,
    };
    app_origin || (cfg!(debug_assertions) && dev_url.is_some_and(|dev| dev.origin() == url.origin()))
}

/// Creates the main window (configured with `"create": false` in tauri.conf.json) with the
/// navigation guard. New windows (window.open, ctrl/cmd-click on a link) are never created:
/// web links go to the system browser instead.
fn create_main_window(app: &tauri::App) -> tauri::Result<()> {
    let Some(config) = app.config().app.windows.iter().find(|w| w.label == "main").cloned() else {
        return Err(tauri::Error::WindowNotFound);
    };
    let dev_url = app.config().build.dev_url.clone();
    let builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.on_navigation(move |url| {
        let allowed = is_app_url(url, dev_url.as_ref());
        if !allowed {
            log::warn!("blocked navigation to {}://{}", url.scheme(), url.host_str().unwrap_or(""));
        }
        allowed
    });
    #[cfg(desktop)]
    let builder = {
        let handle = app.handle().clone();
        builder.on_new_window(move |url, _| {
            if matches!(url.scheme(), "http" | "https") {
                use tauri_plugin_opener::OpenerExt;
                if let Err(e) = handle.opener().open_url(url.as_str(), None::<&str>) {
                    log::warn!("open link: {e}");
                }
            } else {
                log::warn!("blocked new window for {}:", url.scheme());
            }
            tauri::webview::NewWindowResponse::Deny
        })
    };
    // macOS 14 and later suspend a page some minutes after its window is hidden; messages and
    // calls must keep arriving there (tray.rs).
    let builder = builder.background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    // A page that starts over (a profile opened or closed, a crash of the UI) has forgotten the
    // compressed videos it was going to send.
    let builder = builder.on_page_load(|_, payload| {
        if payload.event() == tauri::webview::PageLoadEvent::Started {
            video_shrink::page_started();
        }
    });
    builder.build()?;
    Ok(())
}

struct TauriEvents(AppHandle);

impl EventSink for TauriEvents {
    fn emit(&self, event: &str, payload: serde_json::Value) {
        if let Err(e) = self.0.emit(event, payload) {
            log::warn!("emit {event}: {e}");
        }
    }
}

/// Crash reporting (Sentry) for release builds outside the Mac App Store: panics with their stack traces only. No IP
/// address or other personal data, and the device name is replaced by a fixed label.
/// `version` is the app's version (tauri.conf.json), not the crate's: reports then say which
/// build they come from.
fn init_sentry(version: &str) -> Option<sentry::ClientInitGuard> {
    // The Mac App Store build (scripts/build-mas.sh sets DIALOG_STORE_BUILD) reports nothing:
    // its store page says the app collects no data, and that page is shared with the iPhone app.
    if cfg!(debug_assertions) || option_env!("DIALOG_STORE_BUILD").is_some() {
        return None;
    }
    let mut options = sentry::ClientOptions::default();
    options.release = Some(format!("dialog-desktop@{version}").into());
    options.send_default_pii = false;
    options.server_name = Some("desktop".into());
    options.max_breadcrumbs = 0;
    Some(sentry::init(("https://4f7f66bdfaeb3fcdbd9b481365af0e47@o667654.ingest.us.sentry.io/4512205463486464", options)))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Two TLS crypto providers end up in the build (ring for the chat core, aws-lc-rs through
    // Sentry), so rustls cannot pick one on its own and every connection would fail: choose ring.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut context = tauri::generate_context!();
    // Kept for the whole run: dropping it would stop reporting.
    let _sentry = init_sentry(&context.package_info().version.to_string());
    // RUST_LOG overrides it. The core's debug lines are for development builds only.
    let log_filter = if cfg!(debug_assertions) { "info,chat_core=debug" } else { "info" };
    let _ = env_logger::Builder::from_env(env_logger::Env::default().default_filter_or(log_filter)).try_init();
    // Videos that a crash left waiting to be sent.
    video_shrink::clean_at_start();
    // Auto-updates only in builds configured with an update signing key (updater.rs).
    let updates = updater::configure(&mut context);
    let mut builder = tauri::Builder::default();
    if updates {
        builder = builder.plugin(updater::plugin());
    }
    // Windows and Linux start the app again to open a link (links.rs): the copy already
    // running takes it and comes to the front, and the new one exits. Not with a data folder
    // of its own (CHATAPP_DATA_DIR), where several copies run side by side on purpose.
    // macOS hands a link to the running app by itself.
    if !cfg!(target_os = "macos") && std::env::var_os("CHATAPP_DATA_DIR").filter(|v| !v.is_empty()).is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let mut link = false;
            for arg in &args {
                if arg.starts_with("dialog://") {
                    links::deliver(app, arg);
                    link = true;
                }
            }
            if !link {
                tray::show_main(app);
            }
        }));
    }
    builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .register_asynchronous_uri_scheme_protocol("chatmedia", |ctx, request, responder| {
            // Media of the active profile only (it follows profile switches).
            let active = ctx.app_handle().try_state::<profiles::Profiles>().map(|p| (p.core(), p.data_dir()));
            std::thread::spawn(move || {
                let response = match &active {
                    Some((core, dir)) => media::serve(core, dir, &request),
                    None => tauri::http::Response::builder().status(503).body(Vec::new()).expect("valid response"),
                };
                responder.respond(response);
            });
        })
        .setup(move |app| {
            let data_dir = data_dir(app.handle())?;
            std::fs::create_dir_all(&data_dir)?;
            app.manage(picked::Picked::default());
            app.manage(transfers::Transfers::default());
            app.manage(links::Links::default());
            app.manage(attention::Clicked::default());
            app.manage(tray::Tray::default());
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                // An AppImage has no installer to register the scheme.
                #[cfg(target_os = "linux")]
                if let Err(e) = app.deep_link().register_all() {
                    log::warn!("cannot register the dialog:// scheme: {e}");
                }
                if let Ok(Some(urls)) = app.deep_link().get_current() {
                    for url in urls {
                        links::deliver(app.handle(), url.as_str());
                    }
                }
                let handle = app.handle().clone();
                app.deep_link().on_open_url(move |event| {
                    for url in event.urls() {
                        links::deliver(&handle, url.as_str());
                    }
                });
            }
            // Starts on the start screen (a blank profile); the accounts on this computer are
            // opened from there with their password (profiles.rs).
            // The system keyring holds one thing: the key of an account whose "remember the
            // password on this computer" is on (keystore.rs). Mobile builds of this shell have
            // none (the mobile app is the Flutter one).
            #[cfg(any(target_os = "macos", target_os = "windows", target_os = "linux"))]
            let secrets: chat_core::secrets::Secrets = Some(Arc::new(keystore::SystemKeyring::new(app.config().identifier.clone())));
            #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
            let secrets: chat_core::secrets::Secrets = None;
            let profiles = profiles::Profiles::start_with_secrets(
                data_dir,
                default_server_url(),
                platform().to_string(),
                Arc::new(TauriEvents(app.handle().clone())),
                secrets,
            )?;
            app.manage(profiles);
            idle::spawn(app.handle().clone());
            #[cfg(target_os = "macos")]
            mac_notify::init(app.handle().clone());
            create_main_window(app)?;
            tray::create(app.handle());
            if updates {
                updater::spawn_check(app.handle().clone());
            }
            #[cfg(target_os = "linux")]
            for window in app.webview_windows().values() {
                window.with_webview(enable_media_capture)?;
            }
            Ok(())
        })
        .invoke_handler(commands::handler())
        // Closing the window hides it while the app runs in the background (tray.rs). Otherwise it
        // quits, and a direct file transfer would stop: ask before closing (transfers.rs).
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" && tray::hides_on_close(window.app_handle()) {
                    api.prevent_close();
                    tray::hide_main(window.app_handle());
                    return;
                }
                if window.app_handle().try_state::<transfers::Transfers>().is_some_and(|t| t.guard_close(window.app_handle())) {
                    api.prevent_close();
                }
            }
        })
        .build(context)
        .expect("error while building Dialog")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = &event {
                // `code` is set when the app itself decided to exit (after the user agreed).
                if code.is_none() && app.try_state::<transfers::Transfers>().is_some_and(|t| t.guard_close(app)) {
                    api.prevent_exit();
                }
            }
            // A click on the Dock icon while the window is hidden.
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { has_visible_windows: false, .. } = &event {
                tray::show_main(app);
            }
            if let tauri::RunEvent::Exit = event {
                video_shrink::clean_at_exit();
                // Temporary mode: received files must not outlive the session (the in-memory
                // tables go away with the process; startup wipes again after a crash).
                if let Some(profiles) = app.try_state::<profiles::Profiles>() {
                    tauri::async_runtime::block_on(profiles.exit());
                }
            }
        });
}
