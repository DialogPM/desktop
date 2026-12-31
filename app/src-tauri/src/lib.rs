//! Tauri shell: starts the chat core and exposes it to the web UI as commands and events.

mod asr;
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
mod mt;
mod picked;
mod profiles;
mod quarantine;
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

/// Creates the data folder for this user only, and closes one made by an earlier version, which
/// other users of the computer could read (the databases are encrypted, but not the list of
/// profiles). New files need nothing more: nobody else can enter the folder. Of the old ones, those
/// next to the databases are closed too; the media deeper down is only behind the folders.
fn private_data_dir(dir: &std::path::Path) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let close = |path: &std::path::Path, mode: u32| {
            if let Err(e) = std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)) {
                log::warn!("permissions of {}: {e}", path.display());
            }
        };
        close(dir, 0o700);
        let mut folders = vec![dir.to_path_buf()];
        // The base folder, "profiles" and the folder of each profile.
        for depth in 0..3 {
            for folder in std::mem::take(&mut folders) {
                for entry in std::fs::read_dir(folder).into_iter().flatten().flatten() {
                    // Of the entry itself, not of what a link leads to.
                    let Ok(kind) = entry.file_type() else { continue };
                    if kind.is_dir() {
                        close(&entry.path(), 0o700);
                        if depth > 0 || entry.file_name() == "profiles" {
                            folders.push(entry.path());
                        }
                    } else if kind.is_file() {
                        close(&entry.path(), 0o600);
                    }
                }
            }
        }
    }
    Ok(())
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
    use super::{migrate_legacy_data_dir, private_data_dir, LEGACY_IDENTIFIERS};

    #[cfg(unix)]
    #[test]
    fn the_data_folder_is_closed_to_other_users() {
        use std::os::unix::fs::PermissionsExt;
        let tmp = tempfile::tempdir().unwrap();
        let open = |p: &std::path::Path, mode| std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode)).unwrap();
        let mode = |p: &std::path::Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let dir = tmp.path().join("new").join("dialog");
        private_data_dir(&dir).unwrap();
        assert_eq!(mode(&dir), 0o700);
        // An install of an earlier version.
        let profile = dir.join("profiles/p1");
        std::fs::create_dir_all(profile.join("media")).unwrap();
        let files = [dir.join("profiles.json"), profile.join("chat.db"), profile.join("chat.db-wal")];
        for f in &files {
            std::fs::write(f, b"x").unwrap();
            open(f, 0o644);
        }
        let outside = tmp.path().join("outside");
        std::fs::write(&outside, b"x").unwrap();
        open(&outside, 0o644);
        std::os::unix::fs::symlink(&outside, dir.join("link")).unwrap();
        open(&dir, 0o755);
        private_data_dir(&dir).unwrap();
        for f in &files {
            assert_eq!(mode(f), 0o600, "{}", f.display());
        }
        for d in [dir.clone(), dir.join("profiles"), profile.clone(), profile.join("media")] {
            assert_eq!(mode(&d), 0o700, "{}", d.display());
        }
        assert_eq!(mode(&outside), 0o644, "not through a link");
    }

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
///
/// Only the microphone and the camera, and only for the app's own page.
#[cfg(target_os = "linux")]
fn enable_media_capture(webview: tauri::webview::PlatformWebview, dev_url: Option<tauri::Url>) {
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
    view.connect_permission_request(move |view, request| {
        // Anything else is left to WebKitGTK, which denies it.
        if request.downcast_ref::<UserMediaPermissionRequest>().is_none() {
            return false;
        }
        let page = view.uri().and_then(|uri| tauri::Url::parse(uri.as_str()).ok());
        if page.is_some_and(|url| is_app_url(&url, dev_url.as_ref())) {
            request.allow();
        } else {
            log::warn!("denied the microphone or camera to a page that is not the app's");
            request.deny();
        }
        true
    });
}

/// The app's own pages (the bundled UI, or the dev server in debug builds). The webview may
/// navigate only there: a message link, a dropped file or injected markup must never replace
/// the app with another page that could then call the commands.
fn is_app_url(url: &tauri::Url, dev_url: Option<&tauri::Url>) -> bool {
    is_bundled_ui(url, cfg!(any(target_os = "windows", target_os = "android")))
        || (cfg!(debug_assertions) && dev_url.is_some_and(|dev| dev.origin() == url.origin()))
}

/// The address Tauri serves the bundled UI at: http://tauri.localhost where the webview has no
/// schemes of its own (`over_http`: Windows and Android; https only with `useHttpsScheme`, which
/// is not set), tauri://localhost elsewhere. Never with a port: that would be another server.
fn is_bundled_ui(url: &tauri::Url, over_http: bool) -> bool {
    let (scheme, host) = if over_http { ("http", "tauri.localhost") } else { ("tauri", "localhost") };
    url.scheme() == scheme && url.host_str() == Some(host) && url.port().is_none()
}

#[cfg(test)]
mod navigation_tests {
    use super::{is_app_url, is_bundled_ui};

    #[test]
    fn only_the_bundled_ui_is_the_app() {
        let is = |u: &str, over_http| is_bundled_ui(&tauri::Url::parse(u).unwrap(), over_http);
        assert!(is("tauri://localhost/index.html#x", false));
        assert!(is("http://tauri.localhost/", true));
        assert!(is("http://tauri.localhost:80/", true), "the default port");
        // The address of another system, another port or scheme.
        assert!(!is("http://tauri.localhost/", false));
        assert!(!is("tauri://localhost/", true));
        for (u, over_http) in [
            ("http://tauri.localhost:8080/", true),
            ("https://tauri.localhost/", true),
            ("tauri://localhost:8080/", false),
            ("tauri://evil/", false),
            ("http://tauri.localhost.evil.example/", true),
            ("https://dialog.pm/", true),
            ("file:///etc/passwd", false),
        ] {
            assert!(!is(u, over_http), "{u}");
        }
    }

    #[test]
    fn the_dev_server_only_in_debug_builds() {
        let url = |u: &str| tauri::Url::parse(u).unwrap();
        let dev = url("http://localhost:1420");
        assert_eq!(is_app_url(&url("http://localhost:1420/x"), Some(&dev)), cfg!(debug_assertions));
        assert!(!is_app_url(&url("http://localhost:1421/"), Some(&dev)));
        assert!(!is_app_url(&url("http://localhost:1420/"), None));
    }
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
    // compressed videos it was going to send, and the language pack it was downloading.
    let builder = builder.on_page_load(|webview, payload| {
        if payload.event() == tauri::webview::PageLoadEvent::Started {
            video_shrink::page_started();
            asr::page_started(webview.app_handle());
            mt::page_started(webview.app_handle());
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

/// What is left of a report before it is sent: the kind of error and the functions it went
/// through. A panic's message can quote what the code was working on (slicing a string at a wrong
/// place prints the string), so no text goes along.
fn scrub_report(mut event: sentry::protocol::Event<'static>) -> sentry::protocol::Event<'static> {
    event.message = None;
    event.logentry = None;
    event.culprit = None;
    event.transaction = None;
    event.user = None;
    event.request = None;
    event.extra.clear();
    event.breadcrumbs.values.clear();
    let stacks = event.exception.values.iter_mut().flat_map(|e| {
        e.value = None;
        if let Some(m) = &mut e.mechanism {
            m.description = None;
            m.data.clear();
        }
        [&mut e.stacktrace, &mut e.raw_stacktrace]
    });
    let threads = event.threads.values.iter_mut().flat_map(|t| [&mut t.stacktrace, &mut t.raw_stacktrace]);
    for frame in stacks.chain(threads).chain([&mut event.stacktrace]).flatten().flat_map(|s| s.frames.iter_mut()) {
        frame.vars.clear();
    }
    event
}

#[cfg(test)]
mod report_tests {
    use super::scrub_report;
    use sentry::protocol::{Event, Exception, Frame, LogEntry, Stacktrace};

    #[test]
    fn a_report_says_where_not_what() {
        let frame = Frame { function: Some("chat_core::parse".into()), vars: [("s".to_string(), "secret".into())].into(), ..Default::default() };
        let stack = Stacktrace { frames: vec![frame], ..Default::default() };
        let mut event = Event { message: Some("secret".into()), logentry: Some(LogEntry { message: "secret".into(), params: vec!["secret".into()] }), ..Default::default() };
        event.extra.insert("x".into(), "secret".into());
        event.exception.values.push(Exception {
            ty: "panic".into(),
            value: Some("byte index 1 is not a char boundary; it is inside 'ă' of `secret`".into()),
            stacktrace: Some(stack),
            ..Default::default()
        });
        let out = scrub_report(event);
        assert!(!serde_json::to_string(&out).unwrap().contains("secret"));
        let e = &out.exception.values[0];
        assert_eq!(e.ty, "panic");
        assert_eq!(e.stacktrace.as_ref().unwrap().frames[0].function.as_deref(), Some("chat_core::parse"));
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
    // With the user's proxy on nothing connects around it (chat_core::proxy), so no report is
    // sent; nor before that setting is read.
    options.before_send = Some(Arc::new(|event| chat_core::proxy::direct_allowed().then(|| scrub_report(event))));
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
            private_data_dir(&data_dir)?;
            app.manage(picked::Picked::default());
            app.manage(transfers::Transfers::default());
            app.manage(links::Links::default());
            app.manage(attention::Clicked::default());
            app.manage(tray::Tray::default());
            app.manage(asr::Asr::new(app.handle().clone(), &data_dir));
            app.manage(mt::Mt::new(&data_dir));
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
                let dev_url = app.config().build.dev_url.clone();
                window.with_webview(move |webview| enable_media_capture(webview, dev_url))?;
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
