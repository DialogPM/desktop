//! Disk side of direct file transfers (the bytes travel over a WebRTC data channel in the UI).
//!
//! As with attachments (picked.rs), the UI never names a path: it reads only files the user
//! chose in the open dialog and writes only into a folder the user chose in the folder dialog,
//! under names this module cleans. A file being received is written as `<name>.part` and gets
//! its name when it is whole; a `.part` left by an interrupted transfer is continued when the
//! same file (name and size) is received into the same folder again. A `.part` that the transfer
//! did not make itself is only ever added to: when it is not the beginning of the file, the
//! transfer takes another name, and when the transfer is given up it is left as it was found.
//!
//! The UI never holds a file's bytes in the clear either: what it gets to send and what it
//! hands over to be written are sealed records (chat_core::transfer_crypto), made and opened
//! here with the transfer's key, which this module asks the core for and the UI never sees.
//! The fingerprint of each file is kept along the way: of what is already on disk when a
//! transfer continues, and of the whole file at the end.
//!
//! What is needed to go on after the app was restarted (the paths of the files offered, the
//! folder chosen) is kept by the core in the account's encrypted database, not in a file of
//! ours; `transfer_restore` turns it back into tokens.

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use chat_core::transfer_crypto::{parse_key, FileCipher, PLAIN, RECORD};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::picked::Picked;
use crate::profiles::Profiles;

/// File bytes sealed by one read: 16 records, about 1 MiB.
const READ_BLOCK: usize = 16 * PLAIN;
const PART: &str = ".part";
/// Most sealed bytes in one write. The UI writes once it holds 1 MiB (WRITE_BLOCK in
/// app/src/lib/transferProtocol.ts), so at most that and one more record.
const MAX_WRITE: usize = 17 * RECORD;
/// Names tried (`name (1)`, `name (2)`...) before giving up.
const MAX_NAMES: u32 = 10_000;

/// A file being sent: read in order from where the receiver asked.
struct Outgoing {
    file: File,
    cipher: FileCipher,
}

struct Incoming {
    part: Part,
    cipher: FileCipher,
    dir: PathBuf,
    name: String,
    size: u64,
    written: u64,
    /// Finished or stopped: what still waits to be written is refused.
    over: bool,
}

/// An open `.part`.
struct Part {
    file: File,
    path: PathBuf,
    /// Its length when it was found, if this transfer did not make it.
    found: Option<u64>,
}

impl Part {
    /// Removes the file, or leaves it as it was found.
    fn discard(&self) {
        let _ = match self.found {
            None => std::fs::remove_file(&self.path),
            Some(len) => self.file.set_len(len),
        };
    }
}

/// A file being received. Its writes wait for each other in the order they came (the lock is
/// fair), without holding up anything else.
struct Slot {
    transfer: String,
    index: u32,
    part: PathBuf,
    /// `None` while what is on disk is being read.
    incoming: Option<Arc<tokio::sync::Mutex<Incoming>>>,
}

#[derive(Default)]
struct State_ {
    /// Files offered by this device, by id (kept while the app runs).
    sources: HashMap<String, PathBuf>,
    /// Sources being read, by source id.
    outgoing: HashMap<String, Outgoing>,
    /// Folders chosen for received files, by token.
    folders: HashMap<String, PathBuf>,
    /// Files being received, by id.
    incoming: HashMap<String, Slot>,
    /// What the core keeps about the open transfers, by transfer (see `Kept`).
    kept: HashMap<String, Kept>,
    /// A transfer is running: closing the app asks first (see `guard_close`).
    busy: bool,
}

#[derive(Default)]
pub struct Transfers(Mutex<State_>, Gates);

#[derive(Default)]
struct Gates {
    /// One `.part` is chosen at a time, so that two transfers never take the same.
    choosing: tokio::sync::Mutex<()>,
    /// What is kept reaches the core in the order it changed.
    keeping: tokio::sync::Mutex<()>,
}

impl Transfers {
    fn receiving(&self, file: &str) -> Result<Arc<tokio::sync::Mutex<Incoming>>, String> {
        self.0.lock().unwrap().incoming.get(file).and_then(|s| s.incoming.clone()).ok_or_else(|| "not_found: no such file".into())
    }

    /// Changes what is kept about a transfer and hands it to the core.
    async fn keep(&self, profiles: &Profiles, transfer: &str, change: impl FnOnce(&mut Kept)) -> Result<(), String> {
        let _turn = self.1.keeping.lock().await;
        let local = {
            let mut g = self.0.lock().unwrap();
            let kept = g.kept.entry(transfer.to_string()).or_default();
            change(kept);
            serde_json::to_string(kept).map_err(|e| format!("internal: {e}"))?
        };
        profiles.dispatch("file_transfer_local_set", json!({ "transfer_id": transfer, "local": local })).await.map(|_| ())
    }

    /// Remembers the `.part` a transfer made. Without it (the core has no such transfer any
    /// more) the file is treated as someone else's after a restart.
    async fn keep_part(&self, profiles: &Profiles, transfer: &str, index: u32, part: &Path) {
        let Some(name) = part.file_name().map(|n| n.to_string_lossy().into_owned()) else { return };
        if let Err(e) = self.keep(profiles, transfer, |k| k.part = Some((index, name))).await {
            log::warn!("transfer: the partial file is not remembered: {e}");
        }
    }

    /// Whether closing the app must wait for the user's word: a transfer is running. The UI is
    /// told (`transfer_close_blocked`) and asks; on yes it stops the transfers and calls
    /// `transfer_quit`.
    pub fn guard_close(&self, app: &AppHandle) -> bool {
        let busy = self.0.lock().unwrap().busy;
        if busy {
            let _ = app.emit("transfer_close_blocked", ());
        }
        busy
    }
}

/// The UI says whether a transfer is running.
#[tauri::command]
pub async fn transfer_busy(transfers: State<'_, Transfers>, busy: bool) -> Result<(), String> {
    transfers.0.lock().unwrap().busy = busy;
    Ok(())
}

/// Closes the app after the user agreed to stop the running transfers.
#[tauri::command]
pub async fn transfer_quit(app: AppHandle, transfers: State<'_, Transfers>) -> Result<(), String> {
    transfers.0.lock().unwrap().busy = false;
    app.exit(0);
    Ok(())
}

fn id() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// A name without the invisible characters that change the direction of text: with them
/// "photo\u{202e}gpj.exe" is shown as "photoexe.jpg".
pub(crate) fn without_bidi(name: &str) -> String {
    name.chars().filter(|c| !matches!(c, '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}')).collect()
}

/// Names Windows keeps for devices, with any extension ("nul.txt" too).
fn is_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").trim_end().to_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$") {
        return true;
    }
    let Some(port) = stem.strip_prefix("COM").or_else(|| stem.strip_prefix("LPT")) else { return false };
    let mut digits = port.chars();
    matches!((digits.next(), digits.next()), (Some('0'..='9' | '¹' | '²' | '³'), None))
}

/// A received name as a plain file name: no path, nothing special to a file system, nothing that
/// hides its real ending, not empty, and never one of ours in progress. The same on every
/// system, since the folder may be on a disk of another one.
fn clean_name(name: &str) -> String {
    let name = without_bidi(name);
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .take(200)
        .collect();
    let mut cleaned = cleaned.trim().trim_end_matches(|c: char| c == '.' || c.is_whitespace()).to_string();
    if is_reserved(&cleaned) {
        cleaned.insert(0, '_');
    }
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "file".into()
    } else if cleaned.ends_with(PART) {
        format!("{cleaned}_")
    } else {
        cleaned
    }
}

/// `name`, then `name (1)`, `name (2)`...: `count` names in all.
fn numbered(name: &str, count: u32) -> impl Iterator<Item = String> + '_ {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (0..count).map(move |n| if n == 0 { name.to_string() } else { format!("{stem} ({n}){ext}") })
}

/// The first of `count` names that is free in `dir`. A link counts as taken, wherever it leads.
fn free_path(dir: &Path, name: &str, count: u32) -> Result<PathBuf, String> {
    numbered(name, count)
        .map(|n| dir.join(n))
        .find(|p| std::fs::symlink_metadata(p).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound))
        .ok_or_else(|| "io: no free name for the file in this folder".into())
}

/// Makes a new `.part` under the first free name; never opens one that is there.
fn new_part(dir: &Path, name: &str) -> Result<Part, String> {
    for n in numbered(name, MAX_NAMES) {
        let path = dir.join(format!("{n}{PART}"));
        match OpenOptions::new().create_new(true).read(true).write(true).open(&path) {
            Ok(file) => return Ok(Part { file, path, found: None }),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
            Err(e) => return Err(format!("io: {e}")),
        }
    }
    Err("io: no free name for the file in this folder".into())
}

/// Opens a `.part` that is there, changing nothing. `None` when there is none; a link, or
/// anything else that is not a plain file, is refused.
fn open_part(path: &Path) -> Result<Option<File>, String> {
    let meta = match std::fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("io: {e}")),
    };
    let refused = || "io: the partial file is a link or not a plain file".to_string();
    if !meta.file_type().is_file() {
        return Err(refused());
    }
    let file = OpenOptions::new().read(true).write(true).open(path).map_err(|e| format!("io: {e}"))?;
    // The file opened is the one looked at: no link took its place in between.
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let opened = file.metadata().map_err(|e| format!("io: {e}"))?;
        if (opened.dev(), opened.ino()) != (meta.dev(), meta.ino()) {
            return Err(refused());
        }
    }
    Ok(Some(file))
}

/// The `.part` to receive `name` (of `size` bytes) into: the one this transfer made earlier
/// (`made`), else the one found under the file's name, else a new one. `in_use` are those of
/// other transfers.
fn choose_part(dir: &Path, name: &str, size: u64, made: Option<&str>, in_use: &[PathBuf]) -> Result<Part, String> {
    if let Some(path) = made.and_then(|m| Path::new(m).file_name()).map(|m| dir.join(m)) {
        if let Some(file) = open_part(&path)? {
            // More than the whole file: start over.
            if file.metadata().map_err(|e| format!("io: {e}"))?.len() > size {
                file.set_len(0).map_err(|e| format!("io: {e}"))?;
            }
            return Ok(Part { file, path, found: None });
        }
    }
    let path = dir.join(format!("{name}{PART}"));
    if !in_use.contains(&path) {
        if let Some(file) = open_part(&path)? {
            let len = file.metadata().map_err(|e| format!("io: {e}"))?.len();
            if len <= size {
                return Ok(Part { file, path, found: Some(len) });
            }
        }
    }
    new_part(dir, name)
}

#[derive(Serialize)]
pub struct SourceDto {
    id: String,
    name: String,
    size: u64,
}

/// Turns files picked in the open dialog (their tokens) into transfer sources.
#[tauri::command]
pub async fn transfer_sources(picked: State<'_, Picked>, transfers: State<'_, Transfers>, tokens: Vec<String>) -> Result<Vec<SourceDto>, String> {
    let mut out = Vec::with_capacity(tokens.len());
    for token in tokens {
        let path = picked.file(&token).ok_or("invalid_input: not a picked file")?;
        let meta = std::fs::metadata(&path).map_err(|e| format!("io: {e}"))?;
        if !meta.is_file() {
            return Err("invalid_input: not a file".into());
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
        let id = id();
        transfers.0.lock().unwrap().sources.insert(id.clone(), path);
        out.push(SourceDto { id, name, size: meta.len() });
    }
    Ok(out)
}

/// Forgets sources (the transfer is over).
#[tauri::command]
pub async fn transfer_forget(transfers: State<'_, Transfers>, ids: Vec<String>) -> Result<(), String> {
    let mut g = transfers.0.lock().unwrap();
    for id in ids {
        g.sources.remove(&id);
        g.outgoing.remove(&id);
    }
    Ok(())
}

/// The key of an open transfer, from the active account's core.
async fn transfer_key(profiles: &Profiles, transfer: &str) -> Result<[u8; 32], String> {
    let v = profiles.dispatch("file_transfer_key", json!({ "transfer_id": transfer })).await?;
    v["key"].as_str().and_then(parse_key).ok_or_else(|| "not_found: no such transfer".to_string())
}

/// Reads `len` bytes from where `file` stands into the cipher's fingerprint.
fn absorb(file: &mut File, cipher: &mut FileCipher, len: u64) -> Result<(), String> {
    let mut left = len;
    let mut buf = vec![0u8; 1 << 20];
    while left > 0 {
        let want = left.min(buf.len() as u64) as usize;
        file.read_exact(&mut buf[..want]).map_err(|e| format!("io: {e}"))?;
        cipher.absorb(&buf[..want]);
        left -= want as u64;
    }
    Ok(())
}

#[derive(Serialize)]
pub struct HashDto {
    /// Fingerprint (SHA-256, hex) of the file up to where it stands.
    hash: String,
}

/// Gets a source ready to be sent from `offset`: returns the fingerprint of what comes before
/// (the receiver names its own; they must be the same for the transfer to continue there).
#[tauri::command]
pub async fn transfer_seal_begin(profiles: State<'_, Profiles>, transfers: State<'_, Transfers>, id: String, transfer: String, index: u32, offset: u64) -> Result<HashDto, String> {
    let path = transfers.0.lock().unwrap().sources.get(&id).cloned().ok_or("not_found: no such source")?;
    let key = transfer_key(&profiles, &transfer).await?;
    let out = tauri::async_runtime::spawn_blocking(move || -> Result<Outgoing, String> {
        let mut file = File::open(&path).map_err(|e| format!("io: {e}"))?;
        let mut cipher = FileCipher::new(&key, &transfer, index);
        absorb(&mut file, &mut cipher, offset)?;
        Ok(Outgoing { file, cipher })
    })
    .await
    .map_err(|e| format!("io: {e}"))??;
    let hash = out.cipher.fingerprint();
    transfers.0.lock().unwrap().outgoing.insert(id, out);
    Ok(HashDto { hash })
}

/// The next sealed records of a source, as raw bytes: whole records, the last one of the file
/// short. Empty when the file has ended.
#[tauri::command]
pub async fn transfer_seal_next(transfers: State<'_, Transfers>, id: String) -> Result<Response, String> {
    let mut out = transfers.0.lock().unwrap().outgoing.remove(&id).ok_or("not_found: source not begun")?;
    let (out, sealed) = tauri::async_runtime::spawn_blocking(move || -> Result<(Outgoing, Vec<u8>), String> {
        let mut plain = Vec::with_capacity(READ_BLOCK);
        (&mut out.file).take(READ_BLOCK as u64).read_to_end(&mut plain).map_err(|e| format!("io: {e}"))?;
        let mut sealed = Vec::with_capacity(plain.len() + plain.len() / PLAIN * 28 + 28);
        out.cipher.seal(&plain, &mut sealed);
        Ok((out, sealed))
    })
    .await
    .map_err(|e| format!("io: {e}"))??;
    let mut g = transfers.0.lock().unwrap();
    // Forgotten meanwhile (the transfer was stopped): it stays forgotten.
    if g.sources.contains_key(&id) {
        g.outgoing.insert(id, out);
    }
    Ok(Response::new(sealed))
}

#[derive(Serialize)]
pub struct SealedDto {
    /// Fingerprint of everything read.
    hash: String,
    /// Bytes of the file read: its size, when it is the file that was offered.
    size: u64,
}

/// The source was read to its end: its fingerprint, for the receiver to compare.
#[tauri::command]
pub async fn transfer_seal_end(transfers: State<'_, Transfers>, id: String) -> Result<SealedDto, String> {
    let out = transfers.0.lock().unwrap().outgoing.remove(&id).ok_or("not_found: source not begun")?;
    Ok(SealedDto { hash: out.cipher.fingerprint(), size: out.cipher.position() })
}

#[derive(Serialize)]
pub struct FolderDto {
    token: String,
    name: String,
}

/// Folder dialog for received files; a token stands for the folder.
#[tauri::command]
pub async fn transfer_pick_folder(app: AppHandle, transfers: State<'_, Transfers>) -> Result<Option<FolderDto>, String> {
    let Some(path) = app.dialog().file().blocking_pick_folder().and_then(|f| f.into_path().ok()) else { return Ok(None) };
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| path.to_string_lossy().into_owned());
    let token = format!("transfer-folder:{}", id());
    transfers.0.lock().unwrap().folders.insert(token.clone(), path);
    Ok(Some(FolderDto { token, name }))
}

#[derive(Serialize)]
pub struct BeginDto {
    file: String,
    /// Bytes already there from an interrupted transfer: the sender continues from here.
    offset: u64,
    /// Fingerprint of those bytes.
    hash: String,
}

/// Opens `<name>.part` in the chosen folder for a file of `size` bytes (see `choose_part`).
#[tauri::command]
pub async fn transfer_begin(profiles: State<'_, Profiles>, transfers: State<'_, Transfers>, folder: String, name: String, size: u64, transfer: String, index: u32) -> Result<BeginDto, String> {
    let key = transfer_key(&profiles, &transfer).await?;
    let dir = transfers.0.lock().unwrap().folders.get(&folder).cloned().ok_or("invalid_input: folder must come from the folder dialog")?;
    let name = clean_name(&name);
    let file_id = id();
    let mut part = {
        let _turn = transfers.1.choosing.lock().await;
        let (made, in_use) = {
            let g = transfers.0.lock().unwrap();
            let made = g.kept.get(&transfer).and_then(|k| k.part.clone()).filter(|(i, _)| *i == index).map(|(_, n)| n);
            // Its own may still be open for a moment, from the connection that was lost.
            let others = g.incoming.values().filter(|s| (s.transfer.as_str(), s.index) != (transfer.as_str(), index));
            (made, others.map(|s| s.part.clone()).collect::<Vec<_>>())
        };
        let (dir, name) = (dir.clone(), name.clone());
        let part = tauri::async_runtime::spawn_blocking(move || choose_part(&dir, &name, size, made.as_deref(), &in_use))
            .await
            .map_err(|e| format!("io: {e}"))??;
        let slot = Slot { transfer: transfer.clone(), index, part: part.path.clone(), incoming: None };
        transfers.0.lock().unwrap().incoming.insert(file_id.clone(), slot);
        part
    };
    if part.found.is_none() {
        transfers.keep_part(&profiles, &transfer, index, &part.path).await;
    }
    let read = tauri::async_runtime::spawn_blocking(move || -> Result<(Part, u64, FileCipher), String> {
        let have = part.file.metadata().map_err(|e| format!("io: {e}"))?.len();
        // What is there is read once, for its fingerprint; writing goes on right after it.
        let mut cipher = FileCipher::new(&key, &transfer, index);
        absorb(&mut part.file, &mut cipher, have)?;
        Ok((part, have, cipher))
    })
    .await
    .unwrap_or_else(|e| Err(format!("io: {e}")));
    let mut g = transfers.0.lock().unwrap();
    let (part, written, cipher) = match read {
        Ok(r) => r,
        Err(e) => {
            g.incoming.remove(&file_id);
            return Err(e);
        }
    };
    let hash = cipher.fingerprint();
    if let Some(slot) = g.incoming.get_mut(&file_id) {
        slot.incoming = Some(Arc::new(tokio::sync::Mutex::new(Incoming { part, cipher, dir, name, size, written, over: false })));
    }
    Ok(BeginDto { file: file_id, offset: written, hash })
}

/// Opens the sealed records of the raw body and appends them to the file named by the
/// `x-transfer-file` header; returns the bytes written so far. A record that is not the next
/// one of this file, and more than the announced size, are refused.
#[tauri::command]
pub async fn transfer_write(transfers: State<'_, Transfers>, request: Request<'_>) -> Result<u64, String> {
    let file_id = request.headers().get("x-transfer-file").and_then(|v| v.to_str().ok()).ok_or("invalid_input: no file")?.to_string();
    let InvokeBody::Raw(bytes) = request.body() else { return Err("invalid_input: raw bytes expected".into()) };
    if bytes.len() > MAX_WRITE {
        return Err("payload_too_large: too many bytes in one write".into());
    }
    let mut inc = transfers.receiving(&file_id)?.lock_owned().await;
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || inc.write(&bytes)).await.map_err(|e| format!("io: {e}"))?
}

impl Incoming {
    /// Opens the next records and puts them on disk; returns the bytes written so far.
    fn write(&mut self, sealed: &[u8]) -> Result<u64, String> {
        if self.over {
            return Err("not_found: no such file".into());
        }
        let plain = self.cipher.open(sealed).ok_or("invalid_input: not the next record of this file")?;
        if self.written + plain.len() as u64 > self.size {
            return Err("invalid_input: more bytes than announced".into());
        }
        self.part.file.write_all(&plain).map_err(|e| format!("io: {e}"))?;
        self.written += plain.len() as u64;
        Ok(self.written)
    }

    /// Starts the file over: in the same `.part` if this transfer made it, else in a new one.
    fn restart(&mut self) -> Result<(), String> {
        if self.over {
            return Err("not_found: no such file".into());
        }
        if self.part.found.is_some() {
            let new = new_part(&self.dir, &self.name)?;
            std::mem::replace(&mut self.part, new).discard();
        } else {
            self.part.file.set_len(0).map_err(|e| format!("io: {e}"))?;
            self.part.file.seek(SeekFrom::Start(0)).map_err(|e| format!("io: {e}"))?;
        }
        self.cipher.reset();
        self.written = 0;
        Ok(())
    }

    /// Gives the whole file its name, which is returned.
    fn finish(&mut self, hash: &str) -> Result<String, String> {
        if std::mem::replace(&mut self.over, true) {
            return Err("not_found: no such file".into());
        }
        if self.written != self.size {
            return Err("invalid_input: the file is not whole".into());
        }
        if !self.cipher.fingerprint().eq_ignore_ascii_case(hash) {
            self.part.discard();
            return Err("invalid_input: fingerprint: the file is not the one that was sent".into());
        }
        self.part.file.sync_all().map_err(|e| format!("io: {e}"))?;
        // Before it has a name that can be opened.
        crate::quarantine::mark(&self.part.path);
        let dest = free_path(&self.dir, &self.name, MAX_NAMES)?;
        std::fs::rename(&self.part.path, &dest).map_err(|e| format!("io: {e}"))?;
        Ok(dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| self.name.clone()))
    }

    fn close(&mut self, discard: bool) {
        if std::mem::replace(&mut self.over, true) {
            return;
        }
        if discard {
            self.part.discard();
        } else {
            let _ = self.part.file.sync_all();
        }
    }
}

/// What is on disk is not the beginning of the sender's file: the file starts over.
#[tauri::command]
pub async fn transfer_restart(profiles: State<'_, Profiles>, transfers: State<'_, Transfers>, file: String) -> Result<(), String> {
    let mut inc = transfers.receiving(&file)?.lock_owned().await;
    let part = tauri::async_runtime::spawn_blocking(move || inc.restart().map(|_| inc.part.path.clone()))
        .await
        .map_err(|e| format!("io: {e}"))??;
    let moved = match transfers.0.lock().unwrap().incoming.get_mut(&file) {
        Some(slot) if slot.part != part => {
            slot.part = part.clone();
            Some((slot.transfer.clone(), slot.index))
        }
        _ => None,
    };
    if let Some((transfer, index)) = moved {
        transfers.keep_part(&profiles, &transfer, index, &part).await;
    }
    Ok(())
}

/// The file is whole and its fingerprint is the sender's (`hash`): gives it its name (or
/// `name (1)`... when taken) and returns that name. A file with another fingerprint is removed.
#[tauri::command]
pub async fn transfer_finish(transfers: State<'_, Transfers>, file: String, hash: String) -> Result<String, String> {
    let mut inc = transfers.receiving(&file)?.lock_owned().await;
    let done = tauri::async_runtime::spawn_blocking(move || inc.finish(&hash)).await;
    transfers.0.lock().unwrap().incoming.remove(&file);
    done.map_err(|e| format!("io: {e}"))?
}

/// Stops writing a file. Its `.part` stays, to be continued, unless `discard`.
#[tauri::command]
pub async fn transfer_close(transfers: State<'_, Transfers>, file: String, discard: bool) -> Result<(), String> {
    let Ok(inc) = transfers.receiving(&file) else { return Ok(()) };
    let mut inc = inc.lock_owned().await;
    let done = tauri::async_runtime::spawn_blocking(move || inc.close(discard)).await;
    transfers.0.lock().unwrap().incoming.remove(&file);
    done.map_err(|e| format!("io: {e}"))
}

/// Shows the chosen folder in the file manager.
#[tauri::command]
pub async fn transfer_reveal(app: AppHandle, transfers: State<'_, Transfers>, folder: String) -> Result<(), String> {
    let dir = transfers.0.lock().unwrap().folders.get(&folder).cloned().ok_or("invalid_input: folder must come from the folder dialog")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| format!("io: {e}"))
}

#[derive(Clone, Serialize, Deserialize)]
struct KeptSource {
    path: PathBuf,
    name: String,
    size: u64,
}

/// What the core keeps for us about an open transfer.
#[derive(Clone, Serialize, Deserialize, Default)]
struct Kept {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sources: Option<Vec<KeptSource>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<PathBuf>,
    /// The `.part` this transfer made for the file it is at (the file's index, the name).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    part: Option<(u32, String)>,
}

/// Keeps what this side needs to go on with `transfer` after a restart: the files it offered
/// (`sources`, in the offer's order) or the folder it receives into.
#[tauri::command]
pub async fn transfer_remember(profiles: State<'_, Profiles>, transfers: State<'_, Transfers>, transfer: String, sources: Option<Vec<String>>, folder: Option<String>) -> Result<(), String> {
    let (sources, folder) = {
        let g = transfers.0.lock().unwrap();
        let sources = match sources {
            Some(ids) => Some(
                ids.iter()
                    .map(|id| {
                        let path = g.sources.get(id).cloned().ok_or("not_found: no such source")?;
                        let size = std::fs::metadata(&path).map(|m| m.len()).map_err(|e| format!("io: {e}"))?;
                        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "file".into());
                        Ok(KeptSource { path, name, size })
                    })
                    .collect::<Result<Vec<_>, String>>()?,
            ),
            None => None,
        };
        let folder = match folder {
            Some(token) => Some(g.folders.get(&token).cloned().ok_or("invalid_input: folder must come from the folder dialog")?),
            None => None,
        };
        (sources, folder)
    };
    transfers
        .keep(&profiles, &transfer, |k| {
            k.sources = sources;
            k.folder = folder;
        })
        .await
}

#[derive(Serialize)]
pub struct RestoredDto {
    conversation_id: Value,
    account_id: Value,
    entry: Value,
    /// The files offered, as sources again; `None` when one of them is no longer what it was.
    sources: Option<Vec<SourceDto>>,
    /// The folder received into, as a token again; `None` when it is gone.
    folder: Option<String>,
}

/// The open transfers of the active account that can go on after a restart, with their files
/// and folders known to this module again.
#[tauri::command]
pub async fn transfer_restore(profiles: State<'_, Profiles>, transfers: State<'_, Transfers>) -> Result<Vec<RestoredDto>, String> {
    let list = profiles.dispatch("file_transfers_resumable", Value::Null).await?;
    let mut out = Vec::new();
    for item in list.as_array().cloned().unwrap_or_default() {
        let kept: Kept = item["local"].as_str().and_then(|l| serde_json::from_str(l).ok()).unwrap_or_default();
        let mut g = transfers.0.lock().unwrap();
        if let Some(id) = item["entry"]["id"].as_str() {
            g.kept.entry(id.to_string()).or_insert_with(|| kept.clone());
        }
        let sources = kept.sources.and_then(|list| {
            // Every file must still be there with the size that was offered.
            if !list.iter().all(|s| std::fs::metadata(&s.path).is_ok_and(|m| m.is_file() && m.len() == s.size)) {
                return None;
            }
            Some(
                list.into_iter()
                    .map(|s| {
                        let id = id();
                        g.sources.insert(id.clone(), s.path);
                        SourceDto { id, name: s.name, size: s.size }
                    })
                    .collect(),
            )
        });
        let folder = kept.folder.filter(|f| f.is_dir()).map(|path| {
            let token = format!("transfer-folder:{}", id());
            g.folders.insert(token.clone(), path);
            token
        });
        out.push(RestoredDto { conversation_id: item["conversation_id"].clone(), account_id: item["account_id"].clone(), entry: item["entry"].clone(), sources, folder });
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_plain() {
        assert_eq!(clean_name("../../.ssh/authorized_keys"), "authorized_keys");
        assert_eq!(clean_name("C:\\Windows\\x.dll"), "x.dll");
        assert_eq!(clean_name(".."), "file");
        assert_eq!(clean_name("   "), "file");
        assert_eq!(clean_name("a:b*c?.txt"), "a_b_c_.txt");
        assert_eq!(clean_name("movie.part"), "movie.part_");
        assert_eq!(clean_name("trailing..."), "trailing");
        assert_eq!(clean_name("trailing. . ."), "trailing");
    }

    #[test]
    fn names_do_not_hide_their_ending() {
        assert_eq!(clean_name("photo\u{202e}gpj.exe"), "photogpj.exe");
        assert_eq!(clean_name("\u{2066}a\u{2069}\u{200f}.txt"), "a.txt");
        assert_eq!(clean_name("\u{202e}"), "file");
        // Letters of right-to-left scripts stay.
        assert_eq!(clean_name("שלום.txt"), "שלום.txt");
    }

    #[test]
    fn device_names_of_windows_are_avoided() {
        for name in ["CON", "nul.txt", "Aux.tar.gz", "com1", "LPT9.log", "COM¹", "prn .txt", "nul. "] {
            let clean = clean_name(name);
            assert!(clean.starts_with('_'), "{name}: {clean}");
        }
        for name in ["console.txt", "COM10", "COM", "nullable.rs", "a.con"] {
            assert_eq!(clean_name(name), name);
        }
    }

    #[test]
    fn taken_names_get_a_number() {
        let dir = tempfile::tempdir().unwrap();
        let free = |name: &str| free_path(dir.path(), name, MAX_NAMES).unwrap();
        assert_eq!(free("a.txt"), dir.path().join("a.txt"));
        std::fs::write(dir.path().join("a.txt"), b"x").unwrap();
        assert_eq!(free("a.txt"), dir.path().join("a (1).txt"));
        std::fs::write(dir.path().join("a (1).txt"), b"x").unwrap();
        assert_eq!(free("a.txt"), dir.path().join("a (2).txt"));
        std::fs::write(dir.path().join("noext"), b"x").unwrap();
        assert_eq!(free("noext"), dir.path().join("noext (1)"));
        // Every name taken: an error, never a file that is there.
        assert!(free_path(dir.path(), "a.txt", 2).is_err());
    }

    const KEY: [u8; 32] = [9; 32];

    fn incoming(dir: &Path, name: &str, size: u64, made: Option<&str>) -> Incoming {
        let mut part = choose_part(dir, name, size, made, &[]).unwrap();
        let written = part.file.metadata().unwrap().len();
        let mut cipher = FileCipher::new(&KEY, "t", 0);
        absorb(&mut part.file, &mut cipher, written).unwrap();
        Incoming { part, cipher, dir: dir.to_path_buf(), name: name.into(), size, written, over: false }
    }

    fn sealed(before: &[u8], plain: &[u8]) -> (Vec<u8>, String) {
        let mut c = FileCipher::new(&KEY, "t", 0);
        c.absorb(before);
        let mut out = Vec::new();
        c.seal(plain, &mut out);
        (out, c.fingerprint())
    }

    #[test]
    fn receives_in_order_and_continues() {
        let dir = tempfile::tempdir().unwrap();
        let mut inc = incoming(dir.path(), "a.bin", 6, None);
        assert!(inc.part.found.is_none());
        assert_eq!(inc.write(&sealed(b"", b"abc").0), Ok(3));
        assert!(inc.write(&sealed(b"", b"abc").0).is_err(), "not the next record");
        inc.close(false);
        assert!(inc.write(&sealed(b"abc", b"def").0).is_err(), "closed");
        // Offered again: goes on from what is there.
        let mut inc = incoming(dir.path(), "a.bin", 6, None);
        assert_eq!((inc.written, inc.part.found), (3, Some(3)));
        let (records, hash) = sealed(b"abc", b"def");
        assert_eq!(inc.write(&records), Ok(6));
        assert_eq!(inc.finish(&hash).unwrap(), "a.bin");
        assert_eq!(std::fs::read(dir.path().join("a.bin")).unwrap(), b"abcdef");
        assert!(!dir.path().join("a.bin.part").exists());
    }

    /// A `.part` this transfer did not make is never cut, overwritten or removed.
    #[test]
    fn a_part_found_there_is_left_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let found = dir.path().join("a.bin.part");
        std::fs::write(&found, b"theirs").unwrap();
        let intact = || assert_eq!(std::fs::read(&found).unwrap(), b"theirs");
        // Longer than the file: another name.
        let inc = incoming(dir.path(), "a.bin", 3, None);
        assert_eq!(inc.part.path, dir.path().join("a (1).bin.part"));
        intact();
        inc.part.discard();
        assert!(!dir.path().join("a (1).bin.part").exists(), "its own is removed");
        // In use by another transfer: another name.
        let other = choose_part(dir.path(), "a.bin", 10, None, &[found.clone()]).unwrap();
        assert_ne!(other.path, found);
        other.discard();
        // Not the beginning of the file: it starts over in another one.
        let mut inc = incoming(dir.path(), "a.bin", 10, None);
        inc.write(&sealed(b"theirs", b"xy").0).unwrap();
        inc.restart().unwrap();
        intact();
        assert_eq!((inc.written, inc.part.found), (0, None));
        inc.close(true);
        // Given up, or not what was sent.
        let mut inc = incoming(dir.path(), "a.bin", 8, None);
        inc.write(&sealed(b"theirs", b"xy").0).unwrap();
        assert!(inc.finish("00").is_err());
        intact();
        assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    /// The `.part` the transfer made earlier is found again by its name, whatever that is.
    #[test]
    fn its_own_part_is_continued_or_started_over() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.bin.part"), b"theirs").unwrap();
        let own = dir.path().join("a (1).bin.part");
        std::fs::write(&own, b"abc").unwrap();
        let inc = incoming(dir.path(), "a.bin", 6, Some("a (1).bin.part"));
        assert_eq!((inc.part.path.as_path(), inc.written, inc.part.found), (own.as_path(), 3, None));
        let inc = incoming(dir.path(), "a.bin", 2, Some("a (1).bin.part"));
        assert_eq!((inc.part.path.as_path(), inc.written), (own.as_path(), 0));
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_part_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("precious");
        std::fs::write(&target, b"keep").unwrap();
        std::os::unix::fs::symlink(&target, dir.path().join("a.bin.part")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("nowhere"), dir.path().join("b.bin.part")).unwrap();
        for name in ["a.bin", "b.bin"] {
            assert!(choose_part(dir.path(), name, 100, None, &[]).is_err());
            assert!(choose_part(dir.path(), name, 100, Some(&format!("{name}.part")), &[]).is_err());
        }
        assert_eq!(std::fs::read(&target).unwrap(), b"keep");
        assert!(!dir.path().join("nowhere").exists());
        // A link under the final name is taken, even one that leads nowhere.
        std::os::unix::fs::symlink(dir.path().join("nowhere"), dir.path().join("c.bin")).unwrap();
        assert_eq!(free_path(dir.path(), "c.bin", 2).unwrap(), dir.path().join("c (1).bin"));
    }

    /// The UI's largest write fits: just under 1 MiB waiting, then one more record.
    #[test]
    fn the_largest_write_of_the_ui_fits() {
        let ts = include_str!("../../src/lib/transferProtocol.ts");
        assert!(ts.contains("export const CHUNK = 64 * 1024;") && ts.contains("export const WRITE_BLOCK = 1024 * 1024;"));
        assert_eq!(MAX_WRITE, 1024 * 1024 + 64 * 1024);
    }
}
