//! Disk side of direct file transfers (the bytes travel over a WebRTC data channel in the UI).
//!
//! As with attachments (picked.rs), the UI never names a path: it reads only files the user
//! chose in the open dialog and writes only into a folder the user chose in the folder dialog,
//! under names this module cleans. A file being received is written as `<name>.part` and gets
//! its name when it is whole; a `.part` left by an interrupted transfer is continued when the
//! same file (name and size) is received into the same folder again.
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
use std::sync::Mutex;

use chat_core::transfer_crypto::{parse_key, FileCipher, PLAIN};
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

/// A file being sent: read in order from where the receiver asked.
struct Outgoing {
    file: File,
    cipher: FileCipher,
}

struct Incoming {
    file: File,
    cipher: FileCipher,
    part: PathBuf,
    dir: PathBuf,
    name: String,
    size: u64,
    written: u64,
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
    incoming: HashMap<String, Incoming>,
    /// A transfer is running: closing the app asks first (see `guard_close`).
    busy: bool,
}

#[derive(Default)]
pub struct Transfers(Mutex<State_>);

impl Transfers {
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

/// A received name as a plain file name: no path, nothing special to a file system, not empty,
/// and never one of ours in progress.
fn clean_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or("");
    let cleaned: String = base
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .take(200)
        .collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        "file".into()
    } else if cleaned.ends_with(PART) {
        format!("{cleaned}_")
    } else {
        cleaned
    }
}

/// `name` in `dir`, or `name (1)`, `name (2)`... when taken.
fn free_path(dir: &Path, name: &str) -> PathBuf {
    let first = dir.join(name);
    if !first.exists() {
        return first;
    }
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => (&name[..i], &name[i..]),
        _ => (name, ""),
    };
    (1..10_000).map(|n| dir.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).unwrap_or(first)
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

/// Opens `<name>.part` in the chosen folder for a file of `size` bytes.
#[tauri::command]
pub async fn transfer_begin(profiles: State<'_, Profiles>, transfers: State<'_, Transfers>, folder: String, name: String, size: u64, transfer: String, index: u32) -> Result<BeginDto, String> {
    let key = transfer_key(&profiles, &transfer).await?;
    let dir = transfers.0.lock().unwrap().folders.get(&folder).cloned().ok_or("invalid_input: folder must come from the folder dialog")?;
    let name = clean_name(&name);
    let part = dir.join(format!("{name}{PART}"));
    let (part2, dir2) = (part.clone(), dir.clone());
    let (file, written, cipher) = tauri::async_runtime::spawn_blocking(move || -> Result<(File, u64, FileCipher), String> {
        let mut file = OpenOptions::new().create(true).read(true).write(true).truncate(false).open(&part2).map_err(|e| format!("io: {e}"))?;
        let mut have = file.metadata().map_err(|e| format!("io: {e}"))?.len();
        // More than the whole file: not the same file, start over.
        if have > size {
            file.set_len(0).map_err(|e| format!("io: {e}"))?;
            have = 0;
        }
        // What is there is read once, for its fingerprint; writing goes on right after it.
        let mut cipher = FileCipher::new(&key, &transfer, index);
        file.seek(SeekFrom::Start(0)).map_err(|e| format!("io: {e}"))?;
        absorb(&mut file, &mut cipher, have)?;
        file.seek(SeekFrom::Start(have)).map_err(|e| format!("io: {e}"))?;
        let _ = dir2;
        Ok((file, have, cipher))
    })
    .await
    .map_err(|e| format!("io: {e}"))??;
    let file_id = id();
    let hash = cipher.fingerprint();
    transfers.0.lock().unwrap().incoming.insert(file_id.clone(), Incoming { file, cipher, part, dir, name, size, written });
    Ok(BeginDto { file: file_id, offset: written, hash })
}

/// Opens the sealed records of the raw body and appends them to the file named by the
/// `x-transfer-file` header; returns the bytes written so far. A record that is not the next
/// one of this file, and more than the announced size, are refused.
#[tauri::command]
pub async fn transfer_write(transfers: State<'_, Transfers>, request: Request<'_>) -> Result<u64, String> {
    let file_id = request.headers().get("x-transfer-file").and_then(|v| v.to_str().ok()).ok_or("invalid_input: no file")?.to_string();
    let InvokeBody::Raw(bytes) = request.body() else { return Err("invalid_input: raw bytes expected".into()) };
    let mut g = transfers.0.lock().unwrap();
    let inc = g.incoming.get_mut(&file_id).ok_or("not_found: no such file")?;
    let plain = inc.cipher.open(bytes).ok_or("invalid_input: not the next record of this file")?;
    if inc.written + plain.len() as u64 > inc.size {
        return Err("invalid_input: more bytes than announced".into());
    }
    inc.file.write_all(&plain).map_err(|e| format!("io: {e}"))?;
    inc.written += plain.len() as u64;
    Ok(inc.written)
}

/// What is on disk is not the beginning of the sender's file: the file starts over.
#[tauri::command]
pub async fn transfer_restart(transfers: State<'_, Transfers>, file: String) -> Result<(), String> {
    let mut g = transfers.0.lock().unwrap();
    let inc = g.incoming.get_mut(&file).ok_or("not_found: no such file")?;
    inc.file.set_len(0).map_err(|e| format!("io: {e}"))?;
    inc.file.seek(SeekFrom::Start(0)).map_err(|e| format!("io: {e}"))?;
    inc.cipher.reset();
    inc.written = 0;
    Ok(())
}

/// The file is whole and its fingerprint is the sender's (`hash`): gives it its name (or
/// `name (1)`... when taken) and returns that name. A file with another fingerprint is removed.
#[tauri::command]
pub async fn transfer_finish(transfers: State<'_, Transfers>, file: String, hash: String) -> Result<String, String> {
    let inc = transfers.0.lock().unwrap().incoming.remove(&file).ok_or("not_found: no such file")?;
    if inc.written != inc.size {
        return Err("invalid_input: the file is not whole".into());
    }
    if !inc.cipher.fingerprint().eq_ignore_ascii_case(&hash) {
        drop(inc.file);
        let _ = std::fs::remove_file(&inc.part);
        return Err("invalid_input: fingerprint: the file is not the one that was sent".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        inc.file.sync_all().map_err(|e| format!("io: {e}"))?;
        drop(inc.file);
        let dest = free_path(&inc.dir, &inc.name);
        std::fs::rename(&inc.part, &dest).map_err(|e| format!("io: {e}"))?;
        Ok(dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(inc.name))
    })
    .await
    .map_err(|e| format!("io: {e}"))?
}

/// Stops writing a file. Its `.part` stays, to be continued, unless `discard`.
#[tauri::command]
pub async fn transfer_close(transfers: State<'_, Transfers>, file: String, discard: bool) -> Result<(), String> {
    if let Some(inc) = transfers.0.lock().unwrap().incoming.remove(&file) {
        let _ = inc.file.sync_all();
        drop(inc.file);
        if discard {
            let _ = std::fs::remove_file(&inc.part);
        }
    }
    Ok(())
}

/// Shows the chosen folder in the file manager.
#[tauri::command]
pub async fn transfer_reveal(app: AppHandle, transfers: State<'_, Transfers>, folder: String) -> Result<(), String> {
    let dir = transfers.0.lock().unwrap().folders.get(&folder).cloned().ok_or("invalid_input: folder must come from the folder dialog")?;
    app.opener().open_path(dir.to_string_lossy(), None::<&str>).map_err(|e| format!("io: {e}"))
}

#[derive(Serialize, Deserialize)]
struct KeptSource {
    path: PathBuf,
    name: String,
    size: u64,
}

/// What the core keeps for us about an open transfer.
#[derive(Serialize, Deserialize, Default)]
struct Kept {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sources: Option<Vec<KeptSource>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder: Option<PathBuf>,
}

/// Keeps what this side needs to go on with `transfer` after a restart: the files it offered
/// (`sources`, in the offer's order) or the folder it receives into.
#[tauri::command]
pub async fn transfer_remember(profiles: State<'_, Profiles>, transfers: State<'_, Transfers>, transfer: String, sources: Option<Vec<String>>, folder: Option<String>) -> Result<(), String> {
    let kept = {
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
        Kept { sources, folder }
    };
    let local = serde_json::to_string(&kept).map_err(|e| format!("internal: {e}"))?;
    profiles.dispatch("file_transfer_local_set", json!({ "transfer_id": transfer, "local": local })).await.map(|_| ())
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
    }

    #[test]
    fn taken_names_get_a_number() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(free_path(dir.path(), "a.txt"), dir.path().join("a.txt"));
        std::fs::write(dir.path().join("a.txt"), b"x").unwrap();
        assert_eq!(free_path(dir.path(), "a.txt"), dir.path().join("a (1).txt"));
        std::fs::write(dir.path().join("a (1).txt"), b"x").unwrap();
        assert_eq!(free_path(dir.path(), "a.txt"), dir.path().join("a (2).txt"));
        std::fs::write(dir.path().join("noext"), b"x").unwrap();
        assert_eq!(free_path(dir.path(), "noext"), dir.path().join("noext (1)"));
    }
}
