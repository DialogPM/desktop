//! Running in the background: closing the main window hides it instead of quitting, and an icon
//! in the menu bar (macOS) or the system tray (Windows, Linux) opens it again, locks the app or
//! quits. The core and the web page keep running while the window is hidden, so messages, their
//! notifications and calls arrive as with a minimized window.
//!
//! The choice ("keep running in the background when the window is closed", on by default) and
//! the menu texts live in the UI (app/src/lib/background.ts), which sends them here with
//! `tray_update`. On Linux a tray may not exist (no indicator library, or a desktop that shows
//! no tray icons): then the window closes and the app quits, since nothing could bring it back.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use serde::Deserialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{TrayIcon, TrayIconBuilder};
use tauri::{AppHandle, Emitter, Manager, Wry};

/// Told to the UI with `true` when the window is hidden and `false` when it shows again. The
/// page cannot always tell by itself: on Windows a hidden window keeps reporting "visible".
const HIDDEN_EVENT: &str = "main_window_hidden";
/// "Lock now" in the tray menu: the lock is the UI's (app/src/lib/appLock.ts).
const LOCK_EVENT: &str = "tray_lock";

struct Icon {
    tray: TrayIcon<Wry>,
    open: MenuItem<Wry>,
    lock: MenuItem<Wry>,
    quit: MenuItem<Wry>,
}

struct State_ {
    background: bool,
    icon: Option<Icon>,
}

pub struct Tray(Mutex<State_>);

impl Default for Tray {
    fn default() -> Self {
        Self(Mutex::new(State_ { background: true, icon: None }))
    }
}

/// Bumped when the window is shown: a hide still waiting for full screen to end gives up.
static SHOWN: AtomicU64 = AtomicU64::new(0);

/// Creates the icon. Called once at startup, on the main thread. Without one (see
/// `library_present`) the app works as if running in the background were off.
pub fn create(app: &AppHandle) {
    if !library_present() {
        log::info!("tray: no indicator library, closing the window quits");
        return;
    }
    match build(app) {
        Ok(icon) => app.state::<Tray>().0.lock().unwrap_or_else(|e| e.into_inner()).icon = Some(icon),
        Err(e) => log::warn!("tray: {e}"),
    }
}

fn build(app: &AppHandle) -> tauri::Result<Icon> {
    // English until the UI has loaded and sends the texts in its language.
    let open = MenuItem::with_id(app, "tray-open", "Open", true, None::<&str>)?;
    let lock = MenuItem::with_id(app, "tray-lock", "Lock now", false, None::<&str>)?;
    let quit = MenuItem::with_id(app, "tray-quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &lock, &PredefinedMenuItem::separator(app)?, &quit])?;
    let mut builder = TrayIconBuilder::with_id("main")
        .menu(&menu)
        .tooltip(&app.package_info().name)
        // Windows: a click opens the window and the right button the menu, as other apps there
        // do. macOS and Linux open the menu.
        .show_menu_on_left_click(!cfg!(target_os = "windows"))
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray-open" => show_main(app),
            "tray-lock" => {
                let _ = app.emit(LOCK_EVENT, ());
            }
            "tray-quit" => quit_app(app),
            _ => {}
        });
    if let Some(icon) = icon(app, false) {
        builder = builder.icon(icon).icon_as_template(cfg!(target_os = "macos"));
    }
    #[cfg(target_os = "windows")]
    {
        use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
        builder = builder.on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        });
    }
    Ok(Icon { tray: builder.build(app)?, open, lock, quit })
}

/// Quit from the tray: a running file transfer asks first, in the window (transfers.rs).
fn quit_app(app: &AppHandle) {
    if app.try_state::<crate::transfers::Transfers>().is_some_and(|t| t.guard_close(app)) {
        show_main(app);
        return;
    }
    app.exit(0);
}

/// Brings the main window back, whether hidden, minimized or behind other windows.
pub fn show_main(app: &AppHandle) {
    SHOWN.fetch_add(1, Ordering::SeqCst);
    // The whole app hidden with Cmd+H.
    #[cfg(target_os = "macos")]
    let _ = app.show();
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
    let _ = app.emit(HIDDEN_EVENT, false);
}

/// Whether closing the window hides it: the setting is on and the icon to bring it back is there.
pub fn hides_on_close(app: &AppHandle) -> bool {
    let Some(tray) = app.try_state::<Tray>() else { return false };
    let on = {
        let state = tray.0.lock().unwrap_or_else(|e| e.into_inner());
        state.background && state.icon.is_some()
    };
    on && host_present()
}

/// Hides the main window. On macOS a window in full screen leaves it first: hidden there, it
/// would leave an empty black space behind.
pub fn hide_main(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    if cfg!(target_os = "macos") && window.is_fullscreen().unwrap_or(false) {
        let shown = SHOWN.load(Ordering::SeqCst);
        let app = app.clone();
        std::thread::spawn(move || {
            let _ = window.set_fullscreen(false);
            std::thread::sleep(crate::attention::LEAVE_FULLSCREEN_WAIT);
            if SHOWN.load(Ordering::SeqCst) == shown {
                let _ = window.hide();
                let _ = app.emit(HIDDEN_EVENT, true);
            }
        });
        return;
    }
    let _ = window.hide();
    let _ = app.emit(HIDDEN_EVENT, true);
}

/// What the UI decides about the tray.
#[derive(Deserialize)]
pub struct TrayUpdate {
    /// Keep running when the window is closed.
    background: bool,
    /// The app lock is on and the app is not locked already.
    can_lock: bool,
    open: String,
    lock: String,
    quit: String,
}

/// Applies the setting and the menu texts. Returns whether running in the background is
/// possible here (always on macOS and Windows; on Linux only with a tray).
#[tauri::command]
pub async fn tray_update(tray: tauri::State<'_, Tray>, update: TrayUpdate) -> Result<bool, String> {
    // The menu is changed without holding the lock: those calls wait for the main thread,
    // which takes the same lock when the window is closed.
    let items = {
        let mut state = tray.0.lock().unwrap_or_else(|e| e.into_inner());
        state.background = update.background;
        state.icon.as_ref().map(|i| (i.open.clone(), i.lock.clone(), i.quit.clone()))
    };
    let Some((open, lock, quit)) = items else { return Ok(false) };
    let applied = open
        .set_text(&update.open)
        .and_then(|()| lock.set_text(&update.lock))
        .and_then(|()| quit.set_text(&update.quit))
        .and_then(|()| lock.set_enabled(update.can_lock));
    if let Err(e) = applied {
        log::warn!("tray menu: {e}");
    }
    Ok(host_present())
}

/// Unread messages on the icon: the number beside it in the macOS menu bar, a red dot on it
/// elsewhere, and the number in the tooltip.
pub fn set_unread(app: &AppHandle, count: u32) {
    let Some(state) = app.try_state::<Tray>() else { return };
    let tray = state.0.lock().unwrap_or_else(|e| e.into_inner()).icon.as_ref().map(|i| i.tray.clone());
    let Some(tray) = tray else { return };
    let name = &app.package_info().name;
    let _ = tray.set_tooltip(Some(if count > 0 { format!("{name} ({count})") } else { name.clone() }));
    #[cfg(target_os = "macos")]
    let _ = tray.set_title((count > 0).then(|| if count > 99 { "99+".to_string() } else { count.to_string() }));
    #[cfg(not(target_os = "macos"))]
    let _ = tray.set_icon(icon(app, count > 0));
}

/// The menu bar of macOS takes a one-colour drawing that it tints itself.
#[cfg(target_os = "macos")]
fn icon(_app: &AppHandle, _dot: bool) -> Option<Image<'static>> {
    let (rgba, size) = bubble_rgba();
    Some(Image::new_owned(rgba, size, size))
}

#[cfg(not(target_os = "macos"))]
fn icon(app: &AppHandle, dot: bool) -> Option<Image<'static>> {
    let base = app.default_window_icon()?;
    let (w, h) = (base.width(), base.height());
    let mut rgba = base.rgba().to_vec();
    if dot {
        draw_dot(&mut rgba, w, h);
    }
    Some(Image::new_owned(rgba, w, h))
}

/// How much of the pixel a shape covers, from the signed distance to its edge (inside < 0).
fn coverage(distance: f32) -> f32 {
    (0.5 - distance).clamp(0.0, 1.0)
}

/// A chat bubble with three dots, black on transparent, 36 px (18 pt on a Retina screen).
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn bubble_rgba() -> (Vec<u8>, u32) {
    const SIZE: u32 = 36;
    let mut px = vec![0u8; (SIZE * SIZE * 4) as usize];
    for y in 0..SIZE {
        for x in 0..SIZE {
            let (fx, fy) = (x as f32 + 0.5, y as f32 + 0.5);
            // Rounded rectangle from (3, 5) to (33, 27), radius 9.
            let (qx, qy) = ((fx - 18.0).abs() - (15.0 - 9.0), (fy - 16.0).abs() - (11.0 - 9.0));
            let rect = qx.max(0.0).hypot(qy.max(0.0)) + qx.max(qy).min(0.0) - 9.0;
            // The tail: a triangle under the left side.
            let tail = (9.0 - fx).max(fy - 33.0).max((fx - 9.0) + (fy - 25.0) - 8.0);
            let mut a = coverage(rect).max(if fy > 20.0 { coverage(tail) } else { 0.0 });
            for cx in [11.0, 18.0, 25.0] {
                a = a.min(1.0 - coverage((fx - cx).hypot(fy - 16.0) - 2.2));
            }
            px[((y * SIZE + x) * 4 + 3) as usize] = (a * 255.0) as u8;
        }
    }
    (px, SIZE)
}

/// A red dot over the lower right corner of an icon.
#[cfg_attr(target_os = "macos", allow(dead_code))]
fn draw_dot(rgba: &mut [u8], w: u32, h: u32) {
    let r = w.min(h) as f32 * 0.24;
    let (cx, cy) = (w as f32 - r - 0.5, h as f32 - r - 0.5);
    for y in 0..h {
        for x in 0..w {
            let a = coverage((x as f32 + 0.5 - cx).hypot(y as f32 + 0.5 - cy) - r);
            let i = ((y * w + x) * 4) as usize;
            if a <= 0.0 || i + 4 > rgba.len() {
                continue;
            }
            for (c, red) in [0xE5u8, 0x48, 0x4D].into_iter().enumerate() {
                rgba[i + c] = (f32::from(red) * a + f32::from(rgba[i + c]) * (1.0 - a)) as u8;
            }
            rgba[i + 3] = rgba[i + 3].max((a * 255.0) as u8);
        }
    }
}

/// The indicator library is loaded when the first icon is made, and the crate that does it
/// panics when there is none: looked up here first, by the same names.
#[cfg(target_os = "linux")]
fn library_present() -> bool {
    ["libayatana-appindicator3.so.1", "libappindicator3.so.1", "libayatana-appindicator3.so", "libappindicator3.so"]
        .iter()
        // Loading a system library runs its initializers; these only register GTK types.
        .any(|name| unsafe { libloading::Library::new(name) }.map(std::mem::forget).is_ok())
}

#[cfg(not(target_os = "linux"))]
fn library_present() -> bool {
    true
}

/// Whether something shows tray icons now. On Linux that is the desktop (or an extension of
/// it) owning this name on the session bus; asked every time, since it can come and go.
#[cfg(target_os = "linux")]
fn host_present() -> bool {
    use webkit2gtk::gio;
    use webkit2gtk::glib::prelude::*;
    let Ok(bus) = gio::bus_get_sync(gio::BusType::Session, None::<&gio::Cancellable>) else { return false };
    bus.call_sync(
        Some("org.freedesktop.DBus"),
        "/org/freedesktop/DBus",
        "org.freedesktop.DBus",
        "NameHasOwner",
        Some(&("org.kde.StatusNotifierWatcher",).to_variant()),
        None,
        gio::DBusCallFlags::NONE,
        500,
        None::<&gio::Cancellable>,
    )
    .ok()
    .and_then(|reply| reply.get::<(bool,)>())
    .is_some_and(|(owned,)| owned)
}

#[cfg(not(target_os = "linux"))]
fn host_present() -> bool {
    true
}

#[cfg(test)]
mod tests {
    use super::{bubble_rgba, draw_dot};

    #[test]
    fn the_menu_bar_icon_is_a_black_bubble_with_holes() {
        let (px, size) = bubble_rgba();
        let alpha = |x: u32, y: u32| px[((y * size + x) * 4 + 3) as usize];
        assert_eq!(px.len(), (size * size * 4) as usize);
        assert!(px.chunks(4).all(|p| p[..3] == [0, 0, 0]));
        assert_eq!(alpha(0, 0), 0);
        assert_eq!(alpha(18, 8), 255);
        assert_eq!(alpha(18, 16), 0, "the middle dot is a hole");
        assert!(alpha(10, 29) > 0, "the tail");
        assert_eq!(alpha(30, 31), 0);
    }

    #[test]
    fn the_dot_is_drawn_in_the_corner_only() {
        let mut px = vec![0u8; 32 * 32 * 4];
        draw_dot(&mut px, 32, 32);
        assert_eq!(px[3], 0);
        let i = (24 * 32 + 24) * 4;
        assert_eq!(px[i..i + 4], [0xE5, 0x48, 0x4D, 0xFF]);
    }
}
