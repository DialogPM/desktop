//! Files that came from other people, saved where the user chose: marked the way a browser marks
//! a download, so the system warns before a received program is opened (Gatekeeper on macOS,
//! SmartScreen on Windows). Linux has no such mark.
//!
//! The App Sandbox of the Mac App Store build puts the mark on every file the app writes and does
//! not let the app change it, so nothing is done there.

use std::path::{Path, PathBuf};

use serde_json::Value;

/// Where a command saves something received, by its request (paths already resolved, picked.rs):
/// an attachment, or a conversation exported with its media.
pub fn destination(command: &str, req: &Value) -> Option<PathBuf> {
    let received = match command {
        "save_attachment" => true,
        "export_conversation" => req["archive"].as_bool() == Some(true),
        _ => false,
    };
    received.then(|| req["dest_path"].as_str().map(PathBuf::from)).flatten()
}

/// Marks a file. A disk that cannot hold the mark (FAT, some network drives) keeps the file
/// without it: saving never fails because of it.
pub fn mark(path: &Path) {
    if option_env!("DIALOG_STORE_BUILD").is_some() {
        return;
    }
    if let Err(e) = write_mark(path) {
        log::warn!("the saved file is not marked as received: {e}");
    }
}

#[cfg(target_os = "macos")]
fn write_mark(path: &Path) -> std::io::Result<()> {
    use std::ffi::{c_char, c_int, c_void, CString};
    use std::os::unix::ffi::OsStrExt;
    extern "C" {
        fn setxattr(path: *const c_char, name: *const c_char, value: *const c_void, size: usize, position: u32, options: c_int) -> c_int;
    }
    let path = CString::new(path.as_os_str().as_bytes())?;
    // Flags (downloaded, not looked at by the user yet), time in hex, the app that saved it.
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let value = format!("0081;{now:08x};Dialog;");
    // Replaces the mark of an earlier file under this name, which the user may have approved.
    // SAFETY: both strings end in NUL and `value` is read for its own length only.
    let done = unsafe { setxattr(path.as_ptr(), c"com.apple.quarantine".as_ptr(), value.as_ptr().cast(), value.len(), 0, 0) };
    if done == 0 { Ok(()) } else { Err(std::io::Error::last_os_error()) }
}

#[cfg(target_os = "windows")]
fn write_mark(path: &Path) -> std::io::Result<()> {
    // The "mark of the web": zone 3 is the Internet.
    let mut stream = path.as_os_str().to_os_string();
    stream.push(":Zone.Identifier");
    std::fs::write(stream, "[ZoneTransfer]\r\nZoneId=3\r\n")
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn write_mark(_path: &Path) -> std::io::Result<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn only_what_was_received_is_marked() {
        let dest = Some(PathBuf::from("/tmp/x"));
        assert_eq!(destination("save_attachment", &json!({ "dest_path": "/tmp/x" })), dest);
        assert_eq!(destination("export_conversation", &json!({ "dest_path": "/tmp/x", "archive": true })), dest);
        assert_eq!(destination("export_conversation", &json!({ "dest_path": "/tmp/x", "archive": false })), None);
        assert_eq!(destination("recording_export", &json!({ "dest_path": "/tmp/x" })), None);
        assert_eq!(destination("save_attachment", &Value::Null), None);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_marked_file_is_quarantined() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a b.command");
        std::fs::write(&file, b"x").unwrap();
        write_mark(&file).unwrap();
        write_mark(&file).unwrap();
        let out = std::process::Command::new("/usr/bin/xattr").arg("-p").arg("com.apple.quarantine").arg(&file).output().unwrap();
        let value = String::from_utf8(out.stdout).unwrap();
        assert!(value.starts_with("0081;") && value.contains(";Dialog;"), "{value}");
        assert!(write_mark(&dir.path().join("none")).is_err());
    }
}
