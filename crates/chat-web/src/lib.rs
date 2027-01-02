//! The client core in the browser: chat-core compiled to WebAssembly, run in a dedicated Web
//! Worker (app/src/lib/web/worker.ts). The same profiles, commands and events as the desktop
//! app (app/src-tauri), through one entry point: [`invoke`].
//!
//! Files: a web page has no file paths. A file the user picks is copied into the core's file
//! store (chat_core::platform::web::fs) under a fresh name and handed to the UI only as a token,
//! like the desktop's native dialogs do (app/src-tauri/src/picked.rs); a file the core writes
//! for the user (saving an attachment, exporting a chat) goes to a save token's place in the
//! store, from where the worker hands it to the page as a download ([`take_saved`]).

#![cfg(target_arch = "wasm32")]

use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;

use chat_core::platform::fs;
use chat_core::profiles::Profiles;
use chat_core::EventSink;
use serde_json::Value;
use wasm_bindgen::prelude::*;

/// Base directory of the profiles in the file store.
const BASE: &str = "/dialog";
/// Picked files and save targets. Unlike what the core keeps, these are in the clear: a picked
/// file goes away when the command that took it is done ([`InUse`]), and all of them when the app
/// locks, the page goes away ([`forget_picked`]), a profile closes, and at every start.
const TMP: &str = "/tmp";
const OPEN: &str = "picked-file:";
const SAVE: &str = "picked-save:";
/// Bound on remembered picks (old ones are forgotten and deleted first).
const MAX_PICKS: usize = 256;
/// Largest media file handed to the page at once.
const MAX_MEDIA: usize = 200 * 1024 * 1024;

thread_local! {
    static PROFILES: RefCell<Option<Rc<Profiles>>> = const { RefCell::new(None) };
    static ON_EVENT: RefCell<Option<js_sys::Function>> = const { RefCell::new(None) };
    /// token -> path in the file store, oldest first.
    static PICKS: RefCell<(HashMap<String, PathBuf>, Vec<String>)> = RefCell::new(Default::default());
    /// Tokens a running command is reading or writing, with how many commands do.
    static USED: RefCell<HashMap<String, usize>> = RefCell::new(Default::default());
    /// Tokens forgotten while in use: deleted when the last command using them is over.
    static DOOMED: RefCell<HashSet<String>> = RefCell::new(Default::default());
}

use std::rc::Rc;

struct Events;

impl EventSink for Events {
    fn emit(&self, event: &str, payload: Value) {
        ON_EVENT.with(|f| {
            if let Some(f) = f.borrow().as_ref() {
                let _ = f.call2(&JsValue::NULL, &JsValue::from_str(event), &JsValue::from_str(&payload.to_string()));
            }
        });
    }
}

struct ConsoleLog;

impl log::Log for ConsoleLog {
    fn enabled(&self, m: &log::Metadata) -> bool {
        m.level() <= log::Level::Info || m.target().starts_with("chat_core")
    }

    fn log(&self, r: &log::Record) {
        if !self.enabled(r.metadata()) {
            return;
        }
        let line = JsValue::from_str(&format!("[{}] {}: {}", r.level(), r.target(), r.args()));
        match r.level() {
            log::Level::Error => web_sys::console::error_1(&line),
            log::Level::Warn => web_sys::console::warn_1(&line),
            _ => web_sys::console::log_1(&line),
        }
    }

    fn flush(&self) {}
}

static LOGGER: ConsoleLog = ConsoleLog;

fn err(code: &str, message: &str) -> JsValue {
    JsValue::from_str(&format!("{code}: {message}"))
}

fn profiles() -> Result<Rc<Profiles>, JsValue> {
    PROFILES.with(|p| p.borrow().clone()).ok_or_else(|| err("internal", "the core is not started"))
}

/// Opens the store (OPFS) and starts the profiles on the start screen, like the desktop app at
/// launch. `on_event(name, payload_json)` receives the core's events. The page must hold the
/// store's Web Lock first (one tab at a time).
#[wasm_bindgen]
pub async fn start(default_server_url: String, platform: String, on_event: js_sys::Function) -> Result<(), JsValue> {
    std::panic::set_hook(Box::new(|info| {
        web_sys::console::error_1(&JsValue::from_str(&format!("core panic: {info}")));
    }));
    let _ = log::set_logger(&LOGGER).map(|_| log::set_max_level(log::LevelFilter::Info));
    if PROFILES.with(|p| p.borrow().is_some()) {
        return Ok(());
    }
    chat_core::platform::web::install("dialog").await.map_err(|e| err("storage_unavailable", &e))?;
    let _ = fs::remove_dir_all(TMP);
    ON_EVENT.with(|f| *f.borrow_mut() = Some(on_event));
    let profiles = Profiles::start(PathBuf::from(BASE), default_server_url, platform, Arc::new(Events)).map_err(|e| JsValue::from_str(&e.to_string()))?;
    PROFILES.with(|p| *p.borrow_mut() = Some(Rc::new(profiles)));
    Ok(())
}

/// Runs a command of app/src/lib/backend.ts: the result as JSON text, except `read_media`
/// (the file's bytes). Errors are strings "<code>: <message>".
#[wasm_bindgen]
pub async fn invoke(cmd: String, req: String) -> Result<JsValue, JsValue> {
    let profiles = profiles()?;
    let mut req: Value = if req.is_empty() { Value::Null } else { serde_json::from_str(&req).map_err(|e| err("invalid_input", &e.to_string()))? };
    if cmd == "read_media" {
        let path = req.get("path").and_then(Value::as_str).unwrap_or_default().to_string();
        return read_media(&profiles, &path).await.map(|b| js_sys::Uint8Array::from(&b[..]).into());
    }
    let used = InUse::new(tokens(&cmd, &req));
    resolve_request(&cmd, &mut req)?;
    let out = match profiles.invoke(&cmd, req).await {
        Ok(out) => out,
        Err(e) => {
            used.failed();
            return Err(JsValue::from_str(&e));
        }
    };
    // The core has its own (encrypted) copy now. After an error the pick stays, to try again.
    if cmd != "local_backup_inspect" {
        used.consumed();
    }
    if matches!(cmd.as_str(), "profile_close" | "profile_switch" | "logout") {
        forget_picked();
    }
    Ok(JsValue::from_str(&out.to_string()))
}

/// Deletes every picked file: the app locked, or its page is going away. One that a command is
/// reading right now goes when that command is over.
#[wasm_bindgen]
pub fn forget_picked() {
    let all: Vec<String> = PICKS.with(|p| p.borrow().1.clone());
    for token in all.iter().filter(|t| t.starts_with(OPEN)) {
        forget(token);
    }
}

/// The picked files and the save target named by a command's request.
fn tokens(command: &str, req: &Value) -> Vec<String> {
    let mut found: Vec<&Value> = Vec::new();
    match command {
        "send_message" | "schedule_message" => {
            found.extend(req.get("attachments").and_then(Value::as_array).into_iter().flatten().filter_map(|a| a.get("path")));
        }
        "story_post" => found.extend(["photo", "video"].iter().filter_map(|m| req.get(m)?.get("path"))),
        _ => found.extend(["avatar_path", "path", "dest_path"].iter().filter_map(|f| req.get(f))),
    }
    let known = |t: &&str| PICKS.with(|p| p.borrow().0.contains_key(*t));
    found.into_iter().filter_map(Value::as_str).filter(known).map(str::to_string).collect()
}

/// The tokens of a running command: their files are not deleted under it.
struct InUse(Vec<String>);

impl InUse {
    fn new(tokens: Vec<String>) -> Self {
        USED.with(|u| {
            for t in &tokens {
                *u.borrow_mut().entry(t.clone()).or_default() += 1;
            }
        });
        Self(tokens)
    }

    /// The command took what it needed: its picked files go (a saved file waits for [`take_saved`]).
    fn consumed(self) {
        for t in self.0.iter().filter(|t| t.starts_with(OPEN)) {
            forget(t);
        }
    }

    /// Nothing will be downloaded: what may have been written so far goes.
    fn failed(self) {
        for t in self.0.iter().filter(|t| t.starts_with(SAVE)) {
            forget(t);
        }
    }
}

impl Drop for InUse {
    fn drop(&mut self) {
        for t in &self.0 {
            let last = USED.with(|u| {
                let mut u = u.borrow_mut();
                let n = u.get(t).copied().unwrap_or(1) - 1;
                if n == 0 {
                    u.remove(t);
                } else {
                    u.insert(t.clone(), n);
                }
                n == 0
            });
            if last && DOOMED.with(|d| d.borrow_mut().remove(t)) {
                forget(t);
            }
        }
    }
}

/// A file the user picked (its bytes, read by the page): stored, returned as an open token.
#[wasm_bindgen]
pub fn put_picked(name: String, data: Vec<u8>) -> Result<String, JsValue> {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let path = Path::new(TMP).join("picked").join(&id).join(safe_name(&name));
    fs::write(&path, data).map_err(|e| err("internal", &e.to_string()))?;
    Ok(register(OPEN, &id, path))
}

/// A place for a file the core will write for the user (`default_name`): a save token.
#[wasm_bindgen]
pub fn save_target(default_name: String) -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    let path = Path::new(TMP).join("save").join(&id).join(safe_name(&default_name));
    register(SAVE, &id, path)
}

/// The file written to a save token's place, removed from the store (None if nothing was).
#[wasm_bindgen]
pub fn take_saved(token: String) -> Option<Vec<u8>> {
    let path = PICKS.with(|p| p.borrow().0.get(&token).cloned())?;
    let data = fs::read(&path).ok();
    forget(&token);
    data
}

fn safe_name(name: &str) -> String {
    let n: String = Path::new(name)
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default()
        .chars()
        .filter(|c| !c.is_control() && *c != '/' && *c != '\\')
        .take(200)
        .collect();
    if n.is_empty() || n == "." || n == ".." { "file".into() } else { n }
}

fn register(prefix: &str, id: &str, path: PathBuf) -> String {
    let token = format!("{prefix}{id}");
    let old = PICKS.with(|p| {
        let mut p = p.borrow_mut();
        p.0.insert(token.clone(), path);
        p.1.push(token.clone());
        (p.1.len() > MAX_PICKS).then(|| p.1.remove(0))
    });
    if let Some(old) = old {
        forget(&old);
    }
    token
}

/// Deletes a token's file, or has it deleted once no command uses it.
fn forget(token: &str) {
    if USED.with(|u| u.borrow().contains_key(token)) {
        DOOMED.with(|d| d.borrow_mut().insert(token.to_string()));
        return;
    }
    let path = PICKS.with(|p| {
        let mut p = p.borrow_mut();
        p.1.retain(|t| t != token);
        p.0.remove(token)
    });
    if let Some(dir) = path.as_deref().and_then(Path::parent) {
        let _ = fs::remove_dir_all(dir);
    }
}

fn picked(token: &str, prefix: &str) -> Option<PathBuf> {
    token.starts_with(prefix).then(|| PICKS.with(|p| p.borrow().0.get(token).cloned())).flatten()
}

/// Replaces tokens in a command request with their paths in the store; any other path is
/// refused (as on the desktop, app/src-tauri/src/picked.rs).
fn resolve_request(command: &str, req: &mut Value) -> Result<(), JsValue> {
    let open = |v: &mut Value, field: &str, allow_empty: bool| -> Result<(), JsValue> {
        let Some(Value::String(s)) = v.get(field).cloned() else { return Ok(()) };
        if s.is_empty() && allow_empty {
            return Ok(());
        }
        let path = picked(&s, OPEN).ok_or_else(|| err("invalid_input", &format!("{field} must be a picked file")))?;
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
        // The photo or video of a story (engine/stories.rs); a text story has none.
        "story_post" => {
            for media in ["photo", "video"] {
                if let Some(m) = req.get_mut(media) {
                    open(m, "path", false)?;
                }
            }
        }
        "set_profile" | "create_group" | "update_group" => open(req, "avatar_path", true)?,
        "import_contacts" => open(req, "path", false)?,
        // A backup file to restore (engine/backup.rs); the browser has no folder to write
        // backups to, so none can be set.
        "local_backup_inspect" | "local_backup_restore" => {
            if req.get("path").is_none() {
                return Err(err("invalid_input", "path must be a picked file"));
            }
            open(req, "path", false)?
        }
        "local_backup_set_settings" | "local_backup_run" => return Err(err("unsupported", "backups to a folder are not available in the browser")),
        "save_attachment" | "export_conversation" | "recording_export" => {
            let Some(Value::String(s)) = req.get("dest_path").cloned() else { return Ok(()) };
            let path = picked(&s, SAVE).ok_or_else(|| err("invalid_input", "dest_path must come from the save dialog"))?;
            req["dest_path"] = Value::String(path.to_string_lossy().into_owned());
        }
        _ => {}
    }
    Ok(())
}

/// Like the desktop's media protocol (app/src-tauri/src/media.rs): a picked image (preview
/// before sending), or an encrypted file in the active profile's media directories, decrypted
/// by its core.
async fn read_media(profiles: &Profiles, path: &str) -> Result<Vec<u8>, JsValue> {
    if let Some(p) = picked(path, OPEN) {
        let data = fs::read(&p).map_err(|e| err("not_found", &e.to_string()))?;
        if data.len() > MAX_MEDIA {
            return Err(err("payload_too_large", "media file is too large"));
        }
        return Ok(data);
    }
    let p = Path::new(path);
    if p.components().any(|c| !matches!(c, std::path::Component::RootDir | std::path::Component::Normal(_))) {
        return Err(err("forbidden", "media unavailable"));
    }
    let root = profiles.data_dir();
    let inside = ["media", "media-temp"].iter().any(|d| p.starts_with(root.join(d)));
    if !inside || !fs::is_file(p) {
        return Err(err("forbidden", "media unavailable"));
    }
    let owned = p.to_path_buf();
    let bytes = profiles
        .core()
        .run(move |i| async move { i.read_media_file(&owned).await })
        .await
        .map_err(|e| JsValue::from_str(&e.to_string()))?;
    if bytes.len() > MAX_MEDIA {
        return Err(err("payload_too_large", "media file is too large"));
    }
    Ok(bytes)
}
