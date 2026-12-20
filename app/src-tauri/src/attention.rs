//! Getting the user's attention: system notifications (natively on macOS, src/mac_notify.rs)
//! and incoming calls, which bring the window to the front and bounce the Dock icon / flash
//! the taskbar until answered.

use tauri::{AppHandle, Manager, UserAttentionType};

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

/// Shows a system notification (macOS app bundle; elsewhere the UI uses the plugin).
#[tauri::command]
pub fn notify_show(title: String, body: String) {
    #[cfg(target_os = "macos")]
    crate::mac_notify::show(&title, &body);
    #[cfg(not(target_os = "macos"))]
    let _ = (title, body);
}

/// An incoming call rings (`on`) or stopped ringing: the window comes to the front (also
/// when minimized or hidden) and the Dock icon bounces / the taskbar button flashes until the
/// app is focused.
#[tauri::command]
pub fn call_attention(app: AppHandle, on: bool) {
    let Some(window) = app.get_webview_window("main") else { return };
    if on {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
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
const LEAVE_FULLSCREEN_WAIT: std::time::Duration = std::time::Duration::from_millis(2000);
#[cfg(not(target_os = "macos"))]
const LEAVE_FULLSCREEN_WAIT: std::time::Duration = std::time::Duration::from_millis(300);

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
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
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
            let _ = window.hide();
        }
    });
}
