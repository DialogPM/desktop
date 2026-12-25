//! Videos sent compressed: a large one is re-encoded at 720p (H.264 / AAC in MP4) by the
//! system's own encoder, without the location and other metadata, like the iPhone app does.
//! Anything that fails, or does not come out smaller, answers none and the original is sent.
//!
//! The copies are in the clear, so they do not outlive their use: they are in a folder of this
//! run that only the user can read, and go away when the UI says they were sent, when its page
//! starts over (which is also what opening or closing a profile does), when the app exits and,
//! after a crash, at the next start. A copy that is being made or sent is never removed.
//! macOS only: elsewhere `video_shrink_supported` is false and the UI does not offer it.

use std::collections::HashMap;
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{LazyLock, Mutex};

use tauri::ipc::{InvokeBody, Request};
use tauri::State;

use crate::picked::{Picked, PickedFileDto};

/// One at a time, so that progress and cancelling are about the right one.
static BUSY: AtomicBool = AtomicBool::new(false);
static CANCELLED: AtomicBool = AtomicBool::new(false);

/// Which page of the UI is asking: a copy made for one that is gone is not kept.
static PAGE: AtomicU64 = AtomicU64::new(0);

/// Largest video taken as bytes (dropped or pasted): the whole of it is in memory. A picked file
/// is read by the encoder from disk and has no limit here.
const MAX_BYTES: usize = 2 * 1024 * 1024 * 1024;
/// Bytes copied at a time from the request to the disk.
const PIECE: usize = 8 * 1024 * 1024;

const LOCK: &str = "lock";

/// The folders of all running copies of the app (each user has their own temporary folder).
fn root() -> PathBuf {
    std::env::temp_dir().join("dialog-video")
}

/// Where the copies of this run wait until they are sent.
fn folder() -> PathBuf {
    static RUN: LazyLock<String> = LazyLock::new(|| uuid::Uuid::new_v4().simple().to_string());
    root().join(&*RUN)
}

/// Creates a run's folder, for the user only, and locks it for as long as the file returned
/// lives: that is how another copy of the app knows that it is in use (`sweep_runs`).
fn create_folder(dir: &Path) -> std::io::Result<File> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    std::os::unix::fs::DirBuilderExt::mode(&mut builder, 0o700);
    builder.create(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for d in dir.parent().into_iter().chain([dir]) {
            std::fs::set_permissions(d, std::fs::Permissions::from_mode(0o700))?;
        }
    }
    let lock = private_file(&dir.join(LOCK))?;
    lock.try_lock()?;
    Ok(lock)
}

/// The folder of this run, created again if the system cleaned it away.
fn ensure_folder() -> std::io::Result<PathBuf> {
    static HELD: Mutex<Option<File>> = Mutex::new(None);
    let dir = folder();
    let mut held = HELD.lock().unwrap();
    if held.is_none() || !dir.join(LOCK).exists() {
        *held = Some(create_folder(&dir)?);
    }
    Ok(dir)
}

/// A new file that only the user can read.
fn private_file(path: &Path) -> std::io::Result<File> {
    let mut options = File::options();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)
}

/// Removes what runs that are over left in `root`; the folder of a running copy is locked.
fn sweep_runs(root: &Path) {
    // Not through a link: only our own folder is emptied.
    if !std::fs::symlink_metadata(root).is_ok_and(|m| m.is_dir()) {
        return;
    }
    for entry in std::fs::read_dir(root).into_iter().flatten().flatten() {
        let path = entry.path();
        if !entry.file_type().is_ok_and(|t| t.is_dir()) {
            let _ = std::fs::remove_file(&path);
            continue;
        }
        let lock = File::open(path.join(LOCK));
        if lock.as_ref().is_ok_and(|f| f.try_lock().is_err()) {
            continue;
        }
        if let Err(e) = std::fs::remove_dir_all(&path) {
            log::warn!("compressed videos of an earlier run: {e}");
        }
    }
}

pub fn clean_at_start() {
    if video_shrink_supported() {
        sweep_runs(&root());
    }
}

/// Nothing is sent after this: everything of this run goes.
pub fn clean_at_exit() {
    if video_shrink_supported() {
        video_shrink_cancel();
        let _ = std::fs::remove_dir_all(folder());
        // Only when no other copy of the app has a folder in it.
        let _ = std::fs::remove_dir(root());
    }
}

/// The UI started over: the copies it had are nobody's, except those being sent right now.
pub fn page_started() {
    PAGE.fetch_add(1, Ordering::SeqCst);
    if video_shrink_supported() {
        video_shrink_cancel();
        COPIES.disown_all();
    }
}

/// The copies that exist.
static COPIES: LazyLock<Copies> = LazyLock::new(Copies::default);

#[derive(Default)]
struct Copies(Mutex<HashMap<PathBuf, Copy_>>);

#[derive(Default)]
struct Copy_ {
    /// The UI has it and will say when it is done with it.
    owned: bool,
    /// Commands reading it now.
    readers: usize,
}

impl Copies {
    fn add(&self, path: PathBuf) {
        self.0.lock().unwrap().insert(path, Copy_ { owned: true, readers: 0 });
    }

    /// Changes one copy and deletes it if nobody needs it any more.
    fn change(&self, path: &Path, f: impl FnOnce(&mut Copy_)) {
        let mut g = self.0.lock().unwrap();
        let Some(c) = g.get_mut(path) else { return };
        f(c);
        if !c.owned && c.readers == 0 {
            g.remove(path);
            let _ = std::fs::remove_file(path);
        }
    }

    fn disown_all(&self) {
        let all: Vec<PathBuf> = self.0.lock().unwrap().keys().cloned().collect();
        for path in all {
            self.change(&path, |c| c.owned = false);
        }
    }

    /// Keeps `path`, if it is a copy, until the result is dropped.
    fn hold(&self, path: &Path) -> Option<Held<'_>> {
        self.0.lock().unwrap().get_mut(path)?.readers += 1;
        Some(Held(self, path.to_path_buf()))
    }
}

pub struct Held<'a>(&'a Copies, PathBuf);

impl Drop for Held<'_> {
    fn drop(&mut self) {
        self.0.change(&self.1, |c| c.readers -= 1);
    }
}

/// Keeps the copies among a command's attachments (`path`, already resolved by picked.rs) while
/// the command runs.
pub fn hold_attachments(req: &serde_json::Value) -> Vec<Held<'static>> {
    let list = req.get("attachments").and_then(|a| a.as_array());
    list.into_iter().flatten().filter_map(|a| COPIES.hold(Path::new(a.get("path")?.as_str()?))).collect()
}

/// `BUSY` for as long as it lives.
struct Turn;

impl Turn {
    fn take() -> Option<Turn> {
        (!BUSY.swap(true, Ordering::SeqCst)).then_some(Turn)
    }
}

impl Drop for Turn {
    fn drop(&mut self) {
        BUSY.store(false, Ordering::SeqCst);
    }
}

#[tauri::command]
pub fn video_shrink_supported() -> bool {
    cfg!(target_os = "macos")
}

/// Compresses a picked file (its token in the "path" header) or the bytes in the body (a
/// dropped or pasted file). Returns the copy, to be handed to `video_shrink_forget` after use.
#[tauri::command]
pub async fn video_shrink(picked: State<'_, Picked>, request: Request<'_>) -> Result<Option<PickedFileDto>, String> {
    let page = PAGE.load(Ordering::SeqCst);
    let token = request.headers().get("path").and_then(|v| v.to_str().ok()).map(str::to_owned);
    let source = match (&token, request.body()) {
        (Some(t), _) => Source::File(picked.file(t).ok_or("invalid_input: path must be a picked file")?),
        (None, InvokeBody::Raw(b)) if !b.is_empty() => Source::Bytes(b),
        _ => return Err("invalid_input: no video".into()),
    };
    if matches!(source, Source::Bytes(b) if too_large(b.len())) {
        return Err("payload_too_large: the video is too large to be compressed from memory".into());
    }
    if !video_shrink_supported() {
        return Ok(None);
    }
    let _turn = Turn::take().ok_or("busy: a video is being compressed")?;
    CANCELLED.store(false, Ordering::SeqCst);
    let Ok(dir) = ensure_folder() else { return Ok(None) };
    let id = uuid::Uuid::new_v4().simple();
    // `_own` deletes our copy of the bytes, however this ends.
    let (input, _own) = match source {
        Source::File(p) => (p, None),
        Source::Bytes(b) => {
            // The name is only for the system to recognise the container; it looks at the content.
            let ext = if b.get(4..12) == Some(b"ftypqt  ") { "mov" } else { "mp4" };
            let p = dir.join(format!("{id}-in.{ext}"));
            let own = Temporary(p.clone());
            if write_pieces(&p, b).await.is_err() {
                return Ok(None);
            }
            (p, Some(own))
        }
    };
    let output = dir.join(format!("{id}.mp4"));
    let out = tauri::async_runtime::spawn_blocking(move || shrink(&input, output)).await.map_err(|e| format!("internal: {e}"))?;
    let Some(copy) = out else { return Ok(None) };
    COPIES.add(copy.clone());
    // The page that asked is gone: nobody would ever send or forget it.
    if PAGE.load(Ordering::SeqCst) != page {
        COPIES.change(&copy, |c| c.owned = false);
        return Ok(None);
    }
    Ok(Some(picked.issue(copy)))
}

fn too_large(len: usize) -> bool {
    len > MAX_BYTES
}

/// Writes the bytes of a request to a new private file, without a second copy of all of them.
async fn write_pieces(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = private_file(path).map_err(|e| e.to_string())?;
    for piece in bytes.chunks(PIECE) {
        if CANCELLED.load(Ordering::SeqCst) {
            return Err("cancelled".into());
        }
        let piece = piece.to_vec();
        file = tauri::async_runtime::spawn_blocking(move || file.write_all(&piece).map(|_| file))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A file deleted when this goes away.
struct Temporary(PathBuf);

impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

/// 0 to 1, of the video being compressed.
#[tauri::command]
pub fn video_shrink_progress() -> f32 {
    encoder::progress()
}

#[tauri::command]
pub fn video_shrink_cancel() {
    CANCELLED.store(true, Ordering::SeqCst);
    encoder::cancel();
}

/// Deletes a copy made here; any other file is left alone.
#[tauri::command]
pub fn video_shrink_forget(picked: State<'_, Picked>, path: String) {
    if let Some(p) = picked.file(&path) {
        COPIES.change(&p, |c| c.owned = false);
    }
}

enum Source<'a> {
    File(PathBuf),
    Bytes(&'a [u8]),
}

/// Encodes `input` into `output`: `None`, with nothing left behind, unless it came out smaller.
fn shrink(input: &Path, output: PathBuf) -> Option<PathBuf> {
    let output = Temporary(output);
    let size = |p: &Path| std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
    let ok = !CANCELLED.load(Ordering::SeqCst) && encoder::run(input, &output.0) && !CANCELLED.load(Ordering::SeqCst);
    if !ok || size(&output.0) == 0 || size(&output.0) >= size(input) {
        return None;
    }
    // The encoder makes the file itself, in a folder that is already the user's only.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&output.0, std::fs::Permissions::from_mode(0o600)).ok()?;
    }
    let path = output.0.clone();
    std::mem::forget(output);
    Some(path)
}

#[cfg(not(target_os = "macos"))]
mod encoder {
    pub fn run(_: &std::path::Path, _: &std::path::Path) -> bool {
        false
    }
    pub fn progress() -> f32 {
        0.0
    }
    pub fn cancel() {}
}

#[cfg(target_os = "macos")]
mod encoder {
    use std::path::Path;
    use std::sync::{mpsc, Mutex};

    use block2::RcBlock;
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::runtime::{AnyObject, Bool};
    use objc2::{class, msg_send};
    use objc2_foundation::NSString;

    // The classes are looked up at run time; this only loads the framework.
    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    struct Session(Retained<AnyObject>);
    // Progress and cancelling are documented as safe from any thread; nothing else is shared.
    unsafe impl Send for Session {}
    static CURRENT: Mutex<Option<Session>> = Mutex::new(None);

    const COMPLETED: isize = 3;

    fn file_url(path: &Path) -> Option<Retained<AnyObject>> {
        let path = NSString::from_str(path.to_str()?);
        unsafe { msg_send![class!(NSURL), fileURLWithPath: &*path] }
    }

    pub fn run(input: &Path, output: &Path) -> bool {
        autoreleasepool(|_| {
            let (Some(from), Some(to)) = (file_url(input), file_url(output)) else { return false };
            // The values of AVAssetExportPreset1280x720 and AVFileTypeMPEG4.
            let preset = NSString::from_str("AVAssetExportPreset1280x720");
            let mp4 = NSString::from_str("public.mpeg-4");
            let nothing: Option<&AnyObject> = None;
            let (tx, rx) = mpsc::channel::<()>();
            let session: Retained<AnyObject> = unsafe {
                let asset: Option<Retained<AnyObject>> = msg_send![class!(AVURLAsset), URLAssetWithURL: &*from, options: nothing];
                let Some(asset) = asset else { return false };
                let session: Option<Retained<AnyObject>> =
                    msg_send![class!(AVAssetExportSession), exportSessionWithAsset: &*asset, presetName: &*preset];
                let Some(session) = session else { return false };
                // Setting a type the session does not support throws.
                let types: Option<Retained<AnyObject>> = msg_send![&*session, supportedFileTypes];
                let Some(types) = types else { return false };
                let can: Bool = msg_send![&*types, containsObject: &*mp4];
                if !can.as_bool() {
                    return false;
                }
                let filter: Option<Retained<AnyObject>> = msg_send![class!(AVMetadataItemFilter), metadataItemFilterForSharing];
                let _: () = msg_send![&*session, setOutputURL: &*to];
                let _: () = msg_send![&*session, setOutputFileType: &*mp4];
                let _: () = msg_send![&*session, setShouldOptimizeForNetworkUse: Bool::YES];
                let _: () = msg_send![&*session, setMetadataItemFilter: filter.as_deref()];
                session
            };
            *CURRENT.lock().unwrap() = Some(Session(session.clone()));
            let done = RcBlock::new(move || {
                let _ = tx.send(());
            });
            let _: () = unsafe { msg_send![&*session, exportAsynchronouslyWithCompletionHandler: &*done] };
            // Cancelled between the first check and the start: nobody else would stop it.
            if super::CANCELLED.load(std::sync::atomic::Ordering::SeqCst) {
                cancel();
            }
            let _ = rx.recv();
            *CURRENT.lock().unwrap() = None;
            let status: isize = unsafe { msg_send![&*session, status] };
            status == COMPLETED
        })
    }

    pub fn progress() -> f32 {
        CURRENT.lock().unwrap().as_ref().map_or(0.0, |s| unsafe { msg_send![&*s.0, progress] })
    }

    pub fn cancel() {
        if let Some(s) = CURRENT.lock().unwrap().as_ref() {
            let _: () = unsafe { msg_send![&*s.0, cancelExport] };
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn large_videos_are_taken_up_to_the_limit() {
        assert!(!too_large(500 * 1024 * 1024));
        assert!(!too_large(MAX_BYTES));
        assert!(too_large(MAX_BYTES + 1));
    }

    /// Finished runs are removed, with loose files; the folder of a running copy stays.
    #[test]
    fn only_finished_runs_are_swept() {
        let root = tempfile::tempdir().unwrap();
        let (live, dead) = (root.path().join("live"), root.path().join("dead"));
        let _held = create_folder(&live).unwrap();
        drop(create_folder(&dead).unwrap());
        for dir in [&live, &dead] {
            std::fs::write(dir.join("a.mp4"), b"video").unwrap();
        }
        std::fs::write(root.path().join("loose-in.mov"), b"video").unwrap();
        sweep_runs(root.path());
        assert!(live.join("a.mp4").exists());
        assert!(!dead.exists());
        assert!(!root.path().join("loose-in.mov").exists());
    }

    #[cfg(unix)]
    #[test]
    fn copies_are_for_the_user_only() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join("videos").join("run");
        let _held = create_folder(&dir).unwrap();
        let file = dir.join("x-in.mp4");
        let bytes = vec![5u8; PIECE + 3];
        tauri::async_runtime::block_on(write_pieces(&file, &bytes)).unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), bytes);
        let mode = |p: &Path| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!((mode(&root.path().join("videos")), mode(&dir), mode(&file)), (0o700, 0o700, 0o600));
        // A linked folder is not followed.
        let link = root.path().join("link");
        std::os::unix::fs::symlink(&dir, &link).unwrap();
        sweep_runs(&link);
        assert!(file.exists());
    }

    /// A page that starts over loses its copies, but not the one being sent until it was.
    #[test]
    fn a_copy_being_sent_outlives_its_page() {
        let dir = tempfile::tempdir().unwrap();
        let (idle, sending) = (dir.path().join("idle.mp4"), dir.path().join("sending.mp4"));
        let copies = Copies::default();
        for p in [&idle, &sending] {
            std::fs::write(p, b"video").unwrap();
            copies.add(p.clone());
        }
        let first = copies.hold(&sending).unwrap();
        let second = copies.hold(&sending).unwrap();
        assert!(copies.hold(&dir.path().join("other.mp4")).is_none());
        copies.disown_all();
        assert!(!idle.exists());
        drop(first);
        assert!(sending.exists());
        drop(second);
        assert!(!sending.exists());
    }
}
