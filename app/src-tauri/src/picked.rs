//! Files the user picked in a native dialog, handed to the web UI only as opaque tokens.
//!
//! The UI never sees or sends raw file system paths: commands that read a file (attachments,
//! avatars, contact import) or write one (saving an attachment, exporting a conversation or a
//! call recording) accept only tokens issued
//! here, after the user chose the file. Script injected into the webview therefore cannot
//! make the app read `~/.ssh/id_rsa` or write into `~/Library/LaunchAgents`.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

const OPEN: &str = "picked-file:";
const SAVE: &str = "picked-save:";
const DIR: &str = "picked-dir:";
/// Bound on remembered picks (old ones are forgotten first).
const MAX_PICKS: usize = 512;

#[derive(Default)]
pub struct Picked(Mutex<(HashMap<String, PathBuf>, Vec<String>)>);

impl Picked {
    fn register(&self, prefix: &str, path: PathBuf) -> String {
        let token = format!("{prefix}{}", uuid::Uuid::new_v4().simple());
        let mut g = self.0.lock().unwrap();
        g.0.insert(token.clone(), path);
        g.1.push(token.clone());
        if g.1.len() > MAX_PICKS {
            let old = g.1.remove(0);
            g.0.remove(&old);
        }
        token
    }

    /// A token for a file the app itself made from a picked one (video_shrink.rs).
    pub fn issue(&self, path: PathBuf) -> PickedFileDto {
        dto(self, path)
    }

    /// The picked file behind an open token.
    pub fn file(&self, token: &str) -> Option<PathBuf> {
        token.starts_with(OPEN).then(|| self.0.lock().unwrap().0.get(token).cloned()).flatten()
    }

    /// The folder behind a folder token.
    fn folder(&self, token: &str) -> Option<PathBuf> {
        token.starts_with(DIR).then(|| self.0.lock().unwrap().0.get(token).cloned()).flatten()
    }

    /// The destination behind a save token (single use).
    fn save_target(&self, token: &str) -> Option<PathBuf> {
        token.starts_with(SAVE).then(|| self.0.lock().unwrap().0.remove(token)).flatten()
    }

    /// Replaces the tokens in a command request with the real paths; any other path is refused.
    pub fn resolve_request(&self, command: &str, req: &mut Value) -> Result<(), String> {
        let open = |v: &mut Value, field: &str, allow_empty: bool| -> Result<(), String> {
            let Some(Value::String(s)) = v.get(field).cloned() else { return Ok(()) };
            if s.is_empty() && allow_empty {
                return Ok(());
            }
            let path = self.file(&s).ok_or_else(|| format!("invalid_input: {field} must be a picked file"))?;
            v[field] = Value::String(path.to_string_lossy().into_owned());
            Ok(())
        };
        match command {
            // A scheduled message is a message too (engine/scheduled.rs).
            "send_message" | "schedule_message" => {
                if let Some(Value::Array(atts)) = req.get_mut("attachments") {
                    for a in atts {
                        open(a, "path", false)?;
                    }
                }
            }
            // The photo of a story (engine/stories.rs); a text story has none.
            "story_post" => {
                if let Some(photo) = req.get_mut("photo") {
                    open(photo, "path", false)?;
                }
            }
            // "" removes the avatar.
            "set_profile" | "create_group" | "update_group" => open(req, "avatar_path", true)?,
            "import_contacts" => open(req, "path", false)?,
            // A backup file to read (engine/backup.rs).
            "local_backup_inspect" | "local_backup_restore" => {
                if req.get("path").is_none() {
                    return Err("invalid_input: path must be a picked file".into());
                }
                open(req, "path", false)?
            }
            // The backup folder: from the folder dialog, or "" to forget it.
            "local_backup_set_settings" => {
                if let Some(Value::String(s)) = req.get("folder").cloned() {
                    if !s.is_empty() {
                        let path = self.folder(&s).ok_or("invalid_input: folder must come from the folder dialog")?;
                        req["folder"] = Value::String(path.to_string_lossy().into_owned());
                    }
                }
            }
            "save_attachment" | "export_conversation" | "recording_export" => {
                let Some(Value::String(s)) = req.get("dest_path").cloned() else { return Ok(()) };
                let path = self.save_target(&s).ok_or("invalid_input: dest_path must come from the save dialog")?;
                req["dest_path"] = Value::String(path.to_string_lossy().into_owned());
            }
            _ => {}
        }
        Ok(())
    }
}

#[derive(Serialize)]
pub struct PickedFileDto {
    /// Opaque token used in place of the path.
    path: String,
    name: String,
    size: Option<u64>,
}

fn dto(picked: &Picked, path: PathBuf) -> PickedFileDto {
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let size = std::fs::metadata(&path).ok().map(|m| m.len());
    PickedFileDto { path: picked.register(OPEN, path), name, size }
}

/// Native open dialog; returns tokens for the chosen files.
#[tauri::command]
pub async fn pick_files(
    app: AppHandle,
    picked: State<'_, Picked>,
    multiple: bool,
    extensions: Option<Vec<String>>,
) -> Result<Vec<PickedFileDto>, String> {
    let mut d = app.dialog().file();
    if let Some(ext) = &extensions {
        let ext: Vec<&str> = ext.iter().map(String::as_str).collect();
        d = d.add_filter("files", &ext);
    }
    let paths: Vec<PathBuf> = if multiple {
        d.blocking_pick_files().unwrap_or_default().into_iter().filter_map(|f| f.into_path().ok()).collect()
    } else {
        d.blocking_pick_file().and_then(|f| f.into_path().ok()).into_iter().collect()
    };
    Ok(paths.into_iter().map(|p| dto(&picked, p)).collect())
}

/// Native folder dialog; returns a token for the folder and its name.
#[tauri::command]
pub async fn pick_folder(app: AppHandle, picked: State<'_, Picked>) -> Result<Option<PickedFileDto>, String> {
    let Some(path) = app.dialog().file().blocking_pick_folder().and_then(|f| f.into_path().ok()) else { return Ok(None) };
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string_lossy().into_owned());
    Ok(Some(PickedFileDto { path: picked.register(DIR, path), name, size: None }))
}

/// Native save dialog; returns a single-use token for the destination.
#[tauri::command]
pub async fn pick_save_path(app: AppHandle, picked: State<'_, Picked>, default_name: String) -> Result<Option<String>, String> {
    let name = std::path::Path::new(&default_name).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    // The sender chose the name: its end must be shown at its end.
    let name = crate::transfers::without_bidi(&name);
    let path = app.dialog().file().set_file_name(&name).blocking_save_file().and_then(|f| f.into_path().ok());
    Ok(path.map(|p| picked.register(SAVE, p)))
}

/// Saves a picture the UI drew (a QR code) where the user chooses. False when they cancel.
#[tauri::command]
pub async fn save_png(app: AppHandle, default_name: String, data: Vec<u8>) -> Result<bool, String> {
    if !data.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("invalid_input: not a PNG".into());
    }
    let name = std::path::Path::new(&default_name).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let Some(path) = app.dialog().file().set_file_name(&name).add_filter("PNG", &["png"]).blocking_save_file().and_then(|f| f.into_path().ok()) else {
        return Ok(false);
    };
    std::fs::write(path, data).map_err(|e| format!("internal: {e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// The backup commands take a folder and files only as tokens from the dialogs.
    #[test]
    fn backups_go_only_to_a_picked_folder_and_read_only_picked_files() {
        let picked = Picked::default();
        let mut raw = json!({ "folder": "/Users/someone/Library/LaunchAgents" });
        assert!(picked.resolve_request("local_backup_set_settings", &mut raw).is_err());
        let file = picked.register(OPEN, PathBuf::from("/tmp/x.dlgbackup"));
        let mut not_dir = json!({ "folder": file });
        assert!(picked.resolve_request("local_backup_set_settings", &mut not_dir).is_err(), "a file token is not a folder");
        let dir = picked.register(DIR, PathBuf::from("/tmp/backups"));
        let mut ok = json!({ "folder": dir, "keep": 3 });
        picked.resolve_request("local_backup_set_settings", &mut ok).unwrap();
        assert_eq!(ok["folder"], "/tmp/backups");
        let mut forget = json!({ "folder": "" });
        picked.resolve_request("local_backup_set_settings", &mut forget).unwrap();
        let mut other = json!({ "schedule": "daily" });
        picked.resolve_request("local_backup_set_settings", &mut other).unwrap();
        for command in ["local_backup_inspect", "local_backup_restore"] {
            assert!(picked.resolve_request(command, &mut json!({ "path": "/etc/passwd" })).is_err());
            assert!(picked.resolve_request(command, &mut json!({})).is_err());
            let mut req = json!({ "path": file });
            picked.resolve_request(command, &mut req).unwrap();
            assert_eq!(req["path"], "/tmp/x.dlgbackup");
        }
    }

    /// The photo of a story comes from the file dialog; its bytes, or no photo, need none.
    #[test]
    fn a_story_photo_is_only_a_picked_file() {
        let picked = Picked::default();
        let mut raw = json!({ "kind": "photo", "photo": { "path": "/Users/someone/.ssh/id_rsa" } });
        assert!(picked.resolve_request("story_post", &mut raw).is_err());
        let file = picked.register(OPEN, PathBuf::from("/tmp/photo.jpg"));
        let mut req = json!({ "kind": "photo", "photo": { "path": file } });
        picked.resolve_request("story_post", &mut req).unwrap();
        assert_eq!(req["photo"]["path"], "/tmp/photo.jpg");
        for mut ok in [json!({ "kind": "photo", "photo": { "data_base64": "AAAA" } }), json!({ "kind": "text", "text": "hi" }), json!({ "kind": "text", "photo": null })] {
            let before = ok.clone();
            picked.resolve_request("story_post", &mut ok).unwrap();
            assert_eq!(ok, before);
        }
    }

    /// Every command that writes a file for the user takes its destination only as a save token.
    #[test]
    fn writes_go_only_to_a_destination_from_the_save_dialog() {
        for command in ["save_attachment", "export_conversation", "recording_export"] {
            let picked = Picked::default();
            let mut raw = json!({ "id": "x", "dest_path": "/tmp/anywhere.plist" });
            assert!(picked.resolve_request(command, &mut raw).is_err(), "{command}: raw path");

            // A token of a file picked for reading is not a destination.
            let open = picked.register(OPEN, PathBuf::from("/tmp/read.txt"));
            let mut req = json!({ "id": "x", "dest_path": open });
            assert!(picked.resolve_request(command, &mut req).is_err(), "{command}: open token");

            let token = picked.register(SAVE, PathBuf::from("/tmp/chosen.bin"));
            let mut req = json!({ "id": "x", "dest_path": token });
            picked.resolve_request(command, &mut req).unwrap();
            assert_eq!(req["dest_path"], "/tmp/chosen.bin", "{command}");
            // Single use.
            let mut again = json!({ "id": "x", "dest_path": token });
            assert!(picked.resolve_request(command, &mut again).is_err(), "{command}: reused token");
        }
    }
}
