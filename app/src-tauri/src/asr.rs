//! Speech to text (crates/voice-text) for the UI (app/src/store/voiceText.ts): the commands
//! `asr_*` and the event `asr`.
//!
//! Everything happens on this computer. A recording is read from the active profile's media,
//! decrypted in memory only; dictation gets the microphone from the page as raw 16-bit samples.
//! The recognition itself runs on its own thread, the calls here only wait for it. Packs are
//! downloaded over the same route as everything else (the user's proxy).

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::ipc::{InvokeBody, Request};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;
use voice_text::audio::{from_pcm16, Resampler};
use voice_text::engine::{Engine, Listener, Live};
use voice_text::{cpu, packs};

use crate::profiles::Profiles;

/// The most sound one call may bring, in bytes: some ten seconds. The page sends about a tenth of
/// a second.
const MAX_PIECE: usize = 1 << 20;

pub struct Asr {
    /// Beside the profiles, not inside one: the packs hold nothing personal, serve every account
    /// here, and are in no backup of an account.
    dir: PathBuf,
    engine: Engine,
    /// The download going on, to be stopped.
    download: Mutex<Option<(String, Arc<Notify>)>>,
    /// The dictation being heard, with what brings its sound to the rate recognition takes: a page
    /// has the microphone at the rate of the computer's sound card.
    hearing: Mutex<Option<(String, u32, Resampler)>>,
}

struct Events(AppHandle);

impl Events {
    fn emit(&self, payload: Value) {
        if let Err(e) = self.0.emit("asr", payload) {
            log::warn!("emit asr: {e}");
        }
    }
}

impl Listener for Events {
    fn progress(&self, id: &str, text: &str, part: f64) {
        self.emit(json!({ "type": "progress", "id": id, "text": text, "part": part }));
    }

    fn dictation(&self, id: &str, live: &Live) {
        self.emit(json!({ "type": "dictation", "id": id, "done": live.done, "open": live.open }));
    }

    fn working(&self, on: bool) {
        if let Some(mt) = self.0.try_state::<crate::mt::Mt>() {
            mt.hold(on);
        }
    }
}

impl Asr {
    /// Starts nothing yet: the thread comes with the first request.
    pub fn new(app: AppHandle, data_dir: &Path) -> Self {
        Self::with_listener(data_dir, Arc::new(Events(app)))
    }

    fn with_listener(data_dir: &Path, listener: Arc<dyn Listener>) -> Self {
        Self { dir: data_dir.join("voice-packs"), engine: Engine::new(listener), download: Mutex::default(), hearing: Mutex::default() }
    }

    /// Translation (crate::mt) is about to load its models: the one for speech leaves the memory.
    pub fn make_room(&self) {
        self.engine.unload();
    }

    fn downloads(&self) -> MutexGuard<'_, Option<(String, Arc<Notify>)>> {
        self.download.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Takes the only place there is for a download: the first packs would fetch the files they
    /// share twice.
    fn begin(&self, id: &str) -> Result<Downloading<'_>, String> {
        let mut now = self.downloads();
        if now.is_some() {
            return Err("busy: another pack is being downloaded".into());
        }
        let stop = Arc::new(Notify::new());
        *now = Some((id.to_string(), stop.clone()));
        Ok(Downloading { asr: self, stop })
    }

    fn stop_download(&self, id: Option<&str>) {
        if let Some((now, stop)) = &*self.downloads() {
            if id.is_none_or(|id| id == now) {
                stop.notify_one();
            }
        }
    }

    fn hear(&self, id: &str, rate: u32, pcm: &[u8]) -> Result<(), String> {
        if pcm.len() > MAX_PIECE {
            return Err("payload_too_large: too much sound at once".into());
        }
        let mut samples = Vec::new();
        {
            let mut hearing = self.hearing.lock().unwrap_or_else(|e| e.into_inner());
            if hearing.as_ref().is_none_or(|(now, at, _)| now != id || *at != rate) {
                let resampler = Resampler::new(rate).ok_or_else(|| format!("invalid_input: sound at {rate} Hz"))?;
                *hearing = Some((id.to_string(), rate, resampler));
            }
            if let Some((_, _, resampler)) = hearing.as_mut() {
                resampler.push(&from_pcm16(pcm), &mut samples);
            }
        }
        self.engine.hear(id, samples)
    }

    fn status(&self) -> Value {
        let mut v = packs::catalog(&self.dir);
        // Where the system does not say how much memory there is, the speed test decides alone.
        let low = cpu::total_memory().is_some_and(|bytes| bytes <= cpu::LOW_MEMORY);
        v["missing"] = json!(cpu::missing().or(low.then_some("memory")));
        v
    }

    fn delete(&self, id: &str) -> Result<(), String> {
        if self.downloads().as_ref().is_some_and(|(now, _)| now == id) {
            return Err("busy: this pack is being downloaded".into());
        }
        self.engine.unload();
        packs::delete(&self.dir, id)
    }
}

/// Gives the place back, however the download ends.
struct Downloading<'a> {
    asr: &'a Asr,
    stop: Arc<Notify>,
}

impl Drop for Downloading<'_> {
    fn drop(&mut self) {
        *self.asr.downloads() = None;
    }
}

/// The page starts over (a profile opened or closed) and has forgotten what it asked for. What was
/// downloaded so far stays for the next time.
pub fn page_started(app: &AppHandle) {
    if let Some(asr) = app.try_state::<Asr>() {
        asr.stop_download(None);
    }
}

#[derive(Deserialize)]
pub struct IdReq {
    id: String,
}

#[derive(Deserialize)]
pub struct LangReq {
    lang: String,
}

#[derive(Deserialize)]
pub struct TranscribeReq {
    id: String,
    path: String,
    lang: String,
}

#[derive(Deserialize)]
pub struct DictateReq {
    id: String,
    lang: String,
}

#[derive(Serialize)]
pub struct Measured {
    full: f64,
    live: f64,
    transcribes: bool,
    dictates: bool,
}

/// The packs, and what this computer lacks (`missing`; null: nothing).
#[tauri::command]
pub async fn asr_status(asr: State<'_, Asr>) -> Result<Value, String> {
    Ok(asr.status())
}

#[tauri::command]
pub async fn asr_download(app: AppHandle, asr: State<'_, Asr>, req: IdReq) -> Result<(), String> {
    let now = asr.begin(&req.id)?;
    let cut = chat_core::proxy::Cut::new();
    let client = chat_core::platform::http::outside_client_builder(Duration::from_secs(20), Duration::from_secs(2 * 3600))
        .build()
        .map_err(|e| format!("internal: {e}"))?;
    let events = Events(app);
    let tell = |received: u64, total: u64| events.emit(json!({ "type": "download", "id": req.id, "received": received, "total": total }));
    tokio::select! {
        biased;
        () = now.stop.notified() => Err("cancelled: stopped".into()),
        done = cut.run(packs::download(&client, packs::BASE_URL, &asr.dir, &req.id, tell)) => done.map_err(|e| e.to_string())?,
    }
}

#[tauri::command]
pub async fn asr_download_stop(asr: State<'_, Asr>, req: IdReq) -> Result<(), String> {
    asr.stop_download(Some(&req.id));
    Ok(())
}

#[tauri::command]
pub async fn asr_delete(asr: State<'_, Asr>, req: IdReq) -> Result<(), String> {
    asr.delete(&req.id)
}

#[tauri::command]
pub async fn asr_probe(asr: State<'_, Asr>, req: LangReq) -> Result<Measured, String> {
    let speed = asr.engine.probe(&asr.dir, &req.lang).await?;
    log::info!("speech recognition: {:.1}x full, {:.1}x live", speed.full, speed.live);
    Ok(Measured { full: speed.full, live: speed.live, transcribes: speed.transcribes(), dictates: speed.dictates() })
}

/// The text of a voice message; `id` comes back with the progress.
#[tauri::command]
pub async fn asr_transcribe(profiles: State<'_, Profiles>, asr: State<'_, Asr>, req: TranscribeReq) -> Result<String, String> {
    let recording = crate::media::read_stored(&profiles, req.path).await?;
    asr.engine.transcribe(&req.id, &asr.dir, &req.lang, recording).await
}

#[tauri::command]
pub async fn asr_cancel(asr: State<'_, Asr>, req: IdReq) -> Result<(), String> {
    asr.engine.cancel(&req.id);
    Ok(())
}

/// Returns once the recognizer is ready to hear.
#[tauri::command]
pub async fn asr_dictate(asr: State<'_, Asr>, req: DictateReq) -> Result<(), String> {
    asr.engine.dictate(&req.id, &asr.dir, &req.lang).await
}

/// The next piece of the microphone: mono 16-bit little-endian samples as the raw body of the
/// call, with the dictation and the sample rate in its headers.
#[tauri::command]
pub async fn asr_hear(asr: State<'_, Asr>, request: Request<'_>) -> Result<(), String> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok());
    let id = header("x-dictation").ok_or("invalid_input: no dictation")?;
    let rate = header("x-rate").and_then(|v| v.parse().ok()).ok_or("invalid_input: no sample rate")?;
    let InvokeBody::Raw(pcm) = request.body() else { return Err("invalid_input: raw bytes expected".into()) };
    asr.hear(id, rate, pcm)
}

#[tauri::command]
pub async fn asr_finish(asr: State<'_, Asr>, req: IdReq) -> Result<String, String> {
    asr.engine.finish(&req.id).await
}

#[tauri::command]
pub async fn asr_drop(asr: State<'_, Asr>, req: IdReq) -> Result<(), String> {
    asr.engine.drop_dictation(&req.id);
    Ok(())
}

#[tauri::command]
pub async fn asr_unload(asr: State<'_, Asr>) -> Result<(), String> {
    asr.engine.unload();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Quiet;
    impl Listener for Quiet {
        fn progress(&self, _: &str, _: &str, _: f64) {}
        fn dictation(&self, _: &str, _: &Live) {}
    }

    #[test]
    fn the_packs_are_beside_the_profiles_and_listed() {
        let tmp = tempfile::tempdir().unwrap();
        let asr = Asr::with_listener(tmp.path(), Arc::new(Quiet));
        let v = asr.status();
        assert!(v["packs"].as_array().unwrap().iter().all(|p| p["installed"] == false));
        assert!(!tmp.path().join("voice-packs").exists(), "nothing is made before a download");
        std::fs::create_dir(tmp.path().join("voice-packs")).unwrap();
        for f in ["ro-sq.tzf", "silero_vad.onnx", "tinypar.tpar"] {
            std::fs::write(tmp.path().join("voice-packs").join(f), b"x").unwrap();
        }
        let installed = |v: &Value| v["packs"].as_array().unwrap().iter().filter(|p| p["installed"] == true).count();
        assert_eq!(installed(&asr.status()), 1);
        asr.delete("ro-sq.tzf").unwrap();
        assert_eq!(installed(&asr.status()), 0);
    }

    #[test]
    fn sound_is_checked_before_it_is_heard() {
        let tmp = tempfile::tempdir().unwrap();
        let asr = Asr::with_listener(tmp.path(), Arc::new(Quiet));
        assert!(asr.hear("d1", 1, &[0; 8]).unwrap_err().starts_with("invalid_input: "));
        assert!(asr.hear("d1", 48_000, &vec![0; MAX_PIECE + 1]).unwrap_err().starts_with("payload_too_large: "));
        assert!(asr.hear("d1", 48_000, &[0; 8]).unwrap_err().starts_with("cancelled: "), "nobody dictates");
    }

    /// With the packs of crates/voice-text/tests/with_a_pack.rs: a dictation at the rate of a sound
    /// card, handed over the way the page does it.
    #[tokio::test]
    async fn dictation_at_the_rate_of_the_sound_card() {
        let (Some(packs), Some(clip)) = (std::env::var_os("VOICE_TEXT_PACKS"), std::env::var_os("VOICE_TEXT_CLIP_48K")) else { return };
        let tmp = tempfile::tempdir().unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(packs, tmp.path().join("voice-packs")).unwrap();
        let asr = Asr::with_listener(tmp.path(), Arc::new(Quiet));
        asr.engine.dictate("d", &asr.dir, "ro").await.unwrap();
        // A WAV file with the usual header of 44 bytes.
        for piece in std::fs::read(clip).unwrap()[44..].chunks(8192) {
            asr.hear("d", 48_000, piece).unwrap();
        }
        let text = asr.engine.finish("d").await.unwrap();
        println!("{text}");
        assert!(text.split_whitespace().count() > 10, "{text}");
    }

    #[tokio::test]
    async fn one_download_at_a_time_which_can_be_stopped() {
        let tmp = tempfile::tempdir().unwrap();
        let asr = Asr::with_listener(tmp.path(), Arc::new(Quiet));
        let now = asr.begin("ro-sq.tzf").unwrap();
        assert!(asr.begin("el.tzf").err().unwrap().starts_with("busy: "));
        assert!(asr.delete("ro-sq.tzf").unwrap_err().starts_with("busy: "));
        asr.stop_download(Some("el.tzf"));
        assert!(tokio::time::timeout(Duration::from_millis(20), now.stop.notified()).await.is_err(), "another one");
        asr.stop_download(Some("ro-sq.tzf"));
        tokio::time::timeout(Duration::from_secs(1), now.stop.notified()).await.unwrap();
        drop(now);
        assert!(asr.begin("el.tzf").is_ok());
    }
}
