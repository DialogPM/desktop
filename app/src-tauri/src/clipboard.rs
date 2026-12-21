//! Text copied out of the app goes to the system clipboard marked as private, so that clipboard
//! history, cloud clipboard sync and clipboard monitoring (which on-device assistants read)
//! leave it alone:
//! - macOS: the item also carries `org.nspasteboard.ConcealedType` (the convention clipboard
//!   managers honour) and is written for this Mac only (not handed to nearby devices);
//! - Windows: the formats `ExcludeClipboardContentFromMonitorProcessing`,
//!   `CanIncludeInClipboardHistory` = 0 and `CanUploadToCloudClipboard` = 0;
//! - Linux (X11, and Wayland through XWayland): `x-kde-passwordManagerHint` = `secret`.
//!
//! The UI routes every text copy here (lib/clipboard.ts); when this fails it falls back to the
//! webview's own clipboard, so copying never stops working.

/// Puts `text` on the clipboard, marked as above. Runs on the main thread (sync command).
#[tauri::command]
pub fn clipboard_write_text(text: String) -> Result<(), String> {
    write_text(&text)
}

#[cfg(target_os = "macos")]
fn write_text(text: &str) -> Result<(), String> {
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    /// NSPasteboardContentsCurrentHostOnly: kept off other devices (the shared clipboard).
    const CURRENT_HOST_ONLY: usize = 1 << 0;

    unsafe {
        let pasteboard: Option<Retained<AnyObject>> = msg_send![class!(NSPasteboard), generalPasteboard];
        let pasteboard = pasteboard.ok_or("no pasteboard")?;
        // Clears the pasteboard, like clearContents, with the options for what comes next.
        let _: isize = msg_send![&*pasteboard, prepareForNewContentsWithOptions: CURRENT_HOST_ONLY];
        let string = NSString::from_str(text);
        let plain = NSString::from_str("public.utf8-plain-text");
        let ok: Bool = msg_send![&*pasteboard, setString: &*string, forType: &*plain];
        if !ok.as_bool() {
            return Err("the pasteboard refused the text".into());
        }
        let concealed = NSString::from_str("org.nspasteboard.ConcealedType");
        let empty = NSString::from_str("");
        let marked: Bool = msg_send![&*pasteboard, setString: &*empty, forType: &*concealed];
        if !marked.as_bool() {
            // Never leave the text there unmarked: the caller falls back to a plain copy.
            let _: isize = msg_send![&*pasteboard, clearContents];
            return Err("the pasteboard refused the concealed marker".into());
        }
    }
    Ok(())
}

#[cfg(target_os = "windows")]
fn write_text(text: &str) -> Result<(), String> {
    use arboard::SetExtWindows;
    // Opened, written and closed in one go: Windows keeps the data after the handle is dropped.
    let mut clipboard = arboard::Clipboard::new().map_err(|e| e.to_string())?;
    clipboard
        .set()
        .exclude_from_monitoring()
        .exclude_from_history()
        .exclude_from_cloud()
        .text(text)
        .map_err(|e| e.to_string())
}

#[cfg(target_os = "linux")]
fn write_text(text: &str) -> Result<(), String> {
    use arboard::SetExtLinux;
    use std::sync::Mutex;
    // On X11 the owner of the selection serves it to whoever pastes: the clipboard is kept for
    // the life of the app (dropping the last one would hand the text to a clipboard manager).
    static CLIPBOARD: Mutex<Option<arboard::Clipboard>> = Mutex::new(None);
    let mut guard = CLIPBOARD.lock().unwrap_or_else(|e| e.into_inner());
    if guard.is_none() {
        *guard = Some(arboard::Clipboard::new().map_err(|e| e.to_string())?);
    }
    let clipboard = guard.as_mut().ok_or("no clipboard")?;
    clipboard.set().exclude_from_history().text(text).map_err(|e| e.to_string())
}

#[cfg(not(any(target_os = "macos", target_os = "windows", target_os = "linux")))]
fn write_text(_text: &str) -> Result<(), String> {
    Err("unsupported".into())
}
