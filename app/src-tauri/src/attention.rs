//! Getting the user's attention: system notifications (natively on macOS, src/mac_notify.rs)
//! and incoming calls, which bring the window to the front and bounce the Dock icon / flash
//! the taskbar until answered.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, UserAttentionType};

/// The chat a notification is about, and the account it belongs to. Never logged (no `Debug`).
#[derive(Clone, Serialize, Deserialize)]
pub struct ChatTarget {
    pub account_id: String,
    pub conversation_id: String,
}

/// The chat of the last notification clicked, until the UI is unlocked and takes it. Kept here
/// because opening an account reloads the page.
#[derive(Default)]
pub struct Clicked(Mutex<Option<ChatTarget>>);

/// Told to the UI (without the chat) when a notification was clicked.
const CLICKED_EVENT: &str = "notification_clicked";

/// A notification was clicked: the window comes back and the UI opens the chat, if it has one
/// (app/src/lib/notificationOpen.ts).
pub(crate) fn clicked(app: &AppHandle, target: Option<ChatTarget>) {
    if let Some(state) = app.try_state::<Clicked>() {
        *state.0.lock().unwrap_or_else(|e| e.into_inner()) = target;
        let _ = app.emit(CLICKED_EVENT, ());
    }
    crate::tray::show_main(app);
}

/// Called by the UI once it can open a chat: the one of the notification clicked last, if any.
#[tauri::command]
pub fn take_notification_chat(clicked: tauri::State<'_, Clicked>) -> Option<ChatTarget> {
    clicked.0.lock().unwrap_or_else(|e| e.into_inner()).take()
}

/// Notification permission: "granted", "denied", "default", or "plugin" where the
/// notification plugin handles notifications (not in a macOS app bundle). `request` asks the
/// user when not decided yet.
#[tauri::command]
pub async fn notify_permission(request: bool) -> String {
    log::info!("notifications: permission check (request={request})");
    #[cfg(target_os = "macos")]
    if crate::mac_notify::available() {
        if request && crate::mac_notify::permission_state().await == "default" {
            crate::mac_notify::request_permission().await;
        }
        return crate::mac_notify::permission_state().await.to_string();
    }
    let _ = request;
    "plugin".to_string()
}

/// Shows a system notification; a click on it brings the window back and opens the chat in
/// `target`. Returns false where it
/// could not be shown this way (macOS outside an app bundle): the UI then uses the plugin,
/// whose notifications do not report clicks.
#[tauri::command]
pub fn notify_show(app: AppHandle, title: String, body: String, target: Option<ChatTarget>) -> bool {
    #[cfg(target_os = "macos")]
    {
        let _ = app;
        let native = crate::mac_notify::available();
        if native {
            crate::mac_notify::show(&title, &body, target);
        }
        native
    }
    #[cfg(target_os = "windows")]
    {
        show_toast(app, &title, &body, target)
    }
    #[cfg(target_os = "linux")]
    {
        show_bubble(app, title, body, target);
        true
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
    {
        let _ = (app, title, body, target);
        false
    }
}

/// The same toast the notification plugin shows (silent: the app plays its own sounds), with
/// the click reported.
#[cfg(target_os = "windows")]
fn show_toast(app: AppHandle, title: &str, body: &str, target: Option<ChatTarget>) -> bool {
    use tauri_winrt_notification::Toast;
    // The app's own id works only once installed (the installer registers it).
    let built_here = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.ends_with("target/debug") || dir.ends_with("target/release")))
        .unwrap_or(false);
    let id = if built_here { Toast::POWERSHELL_APP_ID.to_string() } else { app.config().identifier.clone() };
    let shown = Toast::new(&id)
        .title(title)
        .text1("")
        .text2(body)
        .sound(None)
        .on_activated(move |_| {
            clicked(&app, target.clone());
            Ok(())
        })
        .show();
    if let Err(e) = &shown {
        log::warn!("notification: {e:?}");
    }
    shown.is_ok()
}

/// Notifications whose click is waited for, each on a thread with its own bus connection. Some
/// desktops keep a notification for as long as nobody dismisses it, so only so many are followed.
#[cfg(target_os = "linux")]
static FOLLOWED: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
#[cfg(target_os = "linux")]
const MAX_FOLLOWED: usize = 20;

/// The body of a freedesktop notification is markup (links, images, bold): the text of a message
/// must stay text. The summary is plain text by the specification.
#[cfg(any(target_os = "linux", test))]
fn escape_markup(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;")
}

#[cfg(target_os = "linux")]
fn show_bubble(app: AppHandle, title: String, body: String, target: Option<ChatTarget>) {
    use std::sync::atomic::Ordering;
    std::thread::spawn(move || {
        let mut n = notify_rust::Notification::new();
        n.summary(&title).body(&escape_markup(&body)).auto_icon().action("default", "");
        let handle = match n.show() {
            Ok(handle) => handle,
            Err(e) => {
                log::warn!("notification: {e}");
                return;
            }
        };
        if FOLLOWED.fetch_add(1, Ordering::SeqCst) < MAX_FOLLOWED {
            handle.wait_for_action(|action| {
                if action == "default" {
                    clicked(&app, target);
                }
            });
        }
        FOLLOWED.fetch_sub(1, Ordering::SeqCst);
    });
}

/// An incoming call rings (`on`) or stopped ringing: the window comes to the front (also
/// when minimized or hidden) and the Dock icon bounces / the taskbar button flashes until the
/// app is focused.
#[tauri::command]
pub fn call_attention(app: AppHandle, on: bool) {
    let Some(window) = app.get_webview_window("main") else { return };
    if on {
        crate::tray::show_main(&app);
        let _ = window.request_user_attention(Some(UserAttentionType::Critical));
    } else {
        let _ = window.request_user_attention(None);
    }
}

/// How the window was before a call answered by itself put it in full screen.
#[derive(Clone, Copy)]
struct WindowBefore {
    fullscreen: bool,
    minimized: bool,
    visible: bool,
}

/// Set while an auto-answered call holds the window in full screen (one call at a time).
static BEFORE_AUTO_ANSWER: std::sync::Mutex<Option<WindowBefore>> = std::sync::Mutex::new(None);
/// Bumped by every auto-answered call that takes the window: a restore still waiting for the
/// previous call's full screen to end must not minimize or hide the window under the new one.
static AUTO_ANSWER_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// How long the window is given to be out of full screen before it is minimized or hidden
/// again. On macOS leaving full screen is an animation that moves the window out of its own
/// space, and tao reports the window as out of full screen as soon as it is asked, not when the
/// animation ends; if the call ended while entering was still animating, tao runs the exit
/// after it (two animations). Minimizing or hiding in the middle is ignored or leaves an empty
/// space behind, so it waits for both.
#[cfg(target_os = "macos")]
pub(crate) const LEAVE_FULLSCREEN_WAIT: std::time::Duration = std::time::Duration::from_millis(2000);
#[cfg(not(target_os = "macos"))]
pub(crate) const LEAVE_FULLSCREEN_WAIT: std::time::Duration = std::time::Duration::from_millis(300);

/// Auto-answer with "full screen when answering" on (a computer connected to a TV): `on`
/// shows the window, un-minimizes it, brings it forward and puts it in full screen, remembering
/// how it was; `!on` (the call ended) puts it back. If the user left full screen by hand during
/// the call, the window is theirs: it is left as it is.
#[tauri::command]
pub fn auto_answer_window(app: AppHandle, on: bool) {
    let Some(window) = app.get_webview_window("main") else { return };
    let mut before = BEFORE_AUTO_ANSWER.lock().unwrap_or_else(|e| e.into_inner());
    if on {
        AUTO_ANSWER_GENERATION.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        if before.is_none() {
            *before = Some(WindowBefore {
                fullscreen: window.is_fullscreen().unwrap_or(false),
                minimized: window.is_minimized().unwrap_or(false),
                visible: window.is_visible().unwrap_or(true),
            });
        }
        crate::tray::show_main(&app);
        let _ = window.set_fullscreen(true);
        return;
    }
    let Some(prev) = before.take() else { return };
    drop(before);
    let fullscreen = window.is_fullscreen().unwrap_or(false);
    if !prev.fullscreen && !fullscreen {
        // Left by hand during the call (or the system refused it): not undone behind the user.
        return;
    }
    let generation = AUTO_ANSWER_GENERATION.load(std::sync::atomic::Ordering::SeqCst);
    std::thread::spawn(move || {
        if !prev.fullscreen {
            let _ = window.set_fullscreen(false);
            if prev.minimized || !prev.visible {
                std::thread::sleep(LEAVE_FULLSCREEN_WAIT);
            }
        }
        if AUTO_ANSWER_GENERATION.load(std::sync::atomic::Ordering::SeqCst) != generation {
            return;
        }
        if prev.minimized {
            let _ = window.minimize();
        } else if !prev.visible {
            crate::tray::hide_main(&app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::escape_markup;

    #[test]
    fn a_message_is_not_markup() {
        assert_eq!(escape_markup("<a href=\"https://x\">hi</a> & <img src='y'/>"), "&lt;a href=\"https://x\"&gt;hi&lt;/a&gt; &amp; &lt;img src='y'/&gt;");
        assert_eq!(escape_markup("&lt;b&gt;"), "&amp;lt;b&amp;gt;", "already escaped text is shown as written");
        assert_eq!(escape_markup("Salut!"), "Salut!");
    }
}
