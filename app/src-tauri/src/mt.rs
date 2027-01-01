//! Translation of received messages (crates/translate-text) for the UI
//! (app/src/store/translate.ts): the commands `mt_*` and the event `mt`.
//!
//! Texts come in and go out through these calls and are not written anywhere: the UI has the core
//! keep a finished translation. Languages are downloaded over the same route as everything else
//! (the user's proxy).
//!
//! Speech recognition (crate::asr) and translation never work at the same time, nor have their
//! models in memory together: recognition holds the translator while it works ([`Mt::hold`]), and
//! a translation has the recognizer free its model first.

use std::ops::Range;
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;
use translate_text::detect::{self, Detector};
use translate_text::engine::{Device, Engine};
use translate_text::packs::{self, Status};
use translate_text::{message, probe};
use voice_text::cpu;

use crate::asr::Asr;

/// Tells languages apart. Part of the program, so that every kind of installation has it; read
/// when the first message is judged.
static DETECTOR: LazyLock<Result<Detector, String>> =
    LazyLock::new(|| Detector::new(include_bytes!("../../../crates/translate-text/data/lid.176.ftz")));

pub struct Mt {
    /// Beside the profiles, like the packs for speech: they hold nothing personal and serve every
    /// account here.
    dir: PathBuf,
    engine: Engine,
    /// What stops the download going on.
    download: Mutex<Option<Arc<Notify>>>,
}

impl Mt {
    /// Starts nothing yet: the thread comes with the first translation.
    pub fn new(data_dir: &Path) -> Self {
        let device = Device {
            prepare_thread: || {
                cpu::prepare_thread();
            },
            thread_seconds: cpu::thread_seconds,
        };
        Self { dir: data_dir.join("translate-packs"), engine: Engine::new(device), download: Mutex::default() }
    }

    /// Speech recognition starts (true) or stops working.
    pub fn hold(&self, on: bool) {
        self.engine.hold(on);
    }

    fn downloads(&self) -> MutexGuard<'_, Option<Arc<Notify>>> {
        self.download.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Takes the only place there is for a download: two languages may need the same files.
    fn begin(&self) -> Result<Downloading<'_>, String> {
        let mut now = self.downloads();
        if now.is_some() {
            return Err("busy: another language is being downloaded".into());
        }
        let stop = Arc::new(Notify::new());
        *now = Some(stop.clone());
        Ok(Downloading { mt: self, stop })
    }

    fn stop_download(&self) {
        if let Some(stop) = &*self.downloads() {
            stop.notify_one();
        }
    }

    fn status(&self) -> Value {
        json!({ "missing": translate_text::missing(cpu::total_memory()), "langs": packs::catalog(&self.dir) })
    }

    fn pair(&self, from: &str, to: &str) -> Value {
        match packs::pair_status(&self.dir, from, to) {
            Status::Unavailable => json!({ "status": "unavailable" }),
            Status::NeedsDownload { bytes } => json!({ "status": "download", "bytes": bytes }),
            Status::Installed => json!({ "status": "installed" }),
        }
    }

    fn delete(&self, lang: &str) -> Result<(), String> {
        if self.downloads().is_some() {
            return Err("busy: a language is being downloaded".into());
        }
        self.engine.unload();
        packs::delete(&self.dir, lang)
    }

    async fn translate(&self, req: &TranslateReq) -> Result<Translated, String> {
        let t = self.engine.translate(&req.id, &self.dir, &req.from, &req.to, &req.text, in_bytes(&req.text, &req.mentions)).await?;
        let mentions = t.mentions.iter().map(|m| [message::to_utf16(&t.text, m.start), t.text[m.clone()].encode_utf16().count()]).collect();
        Ok(Translated { text: t.text, numbers_differ: t.numbers_differ, mentions })
    }
}

/// Gives the place back, however the download ends.
struct Downloading<'a> {
    mt: &'a Mt,
    stop: Arc<Notify>,
}

impl Drop for Downloading<'_> {
    fn drop(&mut self) {
        *self.mt.downloads() = None;
    }
}

/// The page starts over (a profile opened or closed) and has forgotten what it asked for. What was
/// downloaded so far stays for the next time.
pub fn page_started(app: &AppHandle) {
    if let Some(mt) = app.try_state::<Mt>() {
        mt.stop_download();
    }
}

/// Mentions as the page has them, start and length in UTF-16 units, in bytes. One that does not
/// fit the text becomes an empty one, so that the order stays.
fn in_bytes(text: &str, mentions: &[[usize; 2]]) -> Vec<Range<usize>> {
    let place = |[start, len]: &[usize; 2]| Some(message::from_utf16(text, *start)?..message::from_utf16(text, start.checked_add(*len)?)?);
    mentions.iter().map(|m| place(m).unwrap_or(0..0)).collect()
}

#[derive(Deserialize)]
pub struct PairReq {
    from: String,
    to: String,
}

#[derive(Deserialize)]
pub struct LangReq {
    lang: String,
}

#[derive(Deserialize)]
pub struct IdReq {
    id: String,
}

#[derive(Deserialize)]
pub struct DetectReq {
    text: String,
    mentions: Vec<[usize; 2]>,
    /// What the same person wrote just before it: a short message is judged together with that.
    before: Vec<String>,
    /// The languages the user reads.
    own: Vec<String>,
    to: String,
    /// The user picked `to` for this message: it is translated from whatever else it may be in.
    #[serde(default)]
    picked: bool,
}

#[derive(Deserialize)]
pub struct TranslateReq {
    id: String,
    from: String,
    to: String,
    text: String,
    mentions: Vec<[usize; 2]>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Detected {
    /// The language to offer a translation from.
    offer: Option<String>,
    /// The likeliest one, for a user who asks for the translation anyway.
    guess: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Measured {
    seconds: f64,
    ok: bool,
}

#[derive(Debug, Serialize)]
pub struct Translated {
    text: String,
    numbers_differ: bool,
    mentions: Vec<[usize; 2]>,
}

fn language_of(req: &DetectReq) -> Result<Detected, String> {
    let own_words = message::words(&req.text, &in_bytes(&req.text, &req.mentions));
    let before: Vec<String> = req.before.iter().map(|t| message::words(t, &[])).collect();
    let sample = detect::sample(&own_words, &before);
    if sample.is_empty() {
        return Ok(Detected::default());
    }
    let detector = DETECTOR.as_ref().map_err(Clone::clone)?;
    let scores = detector.scores(&sample);
    let words = message::count(&sample);
    let mut offer = detect::offer(&scores, words, &req.own, &req.to);
    // A few words that lean to a foreign language: once more, with what the same person wrote before.
    if let (None, Some(lean)) = (&offer, detect::lean(&scores, words, &req.own, &req.to)) {
        if let Some(wide) = detect::wider(&own_words, &before) {
            offer = detect::offer_leaning(&detector.scores(&wide), message::count(&wide), &lean, &req.own, &req.to);
        }
    }
    let guess = if req.picked { detect::source(&scores, &req.to) } else { detect::guess(&scores, &req.own, &req.to) };
    Ok(Detected { offer: offer.map(|(l, _)| l), guess: guess.map(|(l, _)| l) })
}

/// What this computer lacks (`missing`; null: nothing), and the languages with the space each takes.
#[tauri::command]
pub async fn mt_status(mt: State<'_, Mt>) -> Result<Value, String> {
    Ok(mt.status())
}

/// Whether a language can be translated into another, and what is left to download for it.
#[tauri::command]
pub async fn mt_pair(mt: State<'_, Mt>, req: PairReq) -> Result<Value, String> {
    Ok(mt.pair(&req.from, &req.to))
}

#[tauri::command]
pub async fn mt_download(app: AppHandle, mt: State<'_, Mt>, req: PairReq) -> Result<(), String> {
    let now = mt.begin()?;
    let cut = chat_core::proxy::Cut::new();
    let client = chat_core::platform::http::outside_client_builder(Duration::from_secs(20), Duration::from_secs(2 * 3600))
        .build()
        .map_err(|e| format!("internal: {e}"))?;
    let tell = |received: u64, total: u64| {
        let payload = json!({ "type": "download", "from": req.from, "to": req.to, "received": received, "total": total });
        if let Err(e) = app.emit("mt", payload) {
            log::warn!("emit mt: {e}");
        }
    };
    tokio::select! {
        biased;
        () = now.stop.notified() => Err("cancelled: stopped".into()),
        done = cut.run(packs::download(&client, packs::BASE_URL, &mt.dir, &req.from, &req.to, tell)) => done.map_err(|e| e.to_string())?,
    }
}

#[tauri::command]
pub async fn mt_download_stop(mt: State<'_, Mt>) -> Result<(), String> {
    mt.stop_download();
    Ok(())
}

#[tauri::command]
pub async fn mt_delete(mt: State<'_, Mt>, req: LangReq) -> Result<(), String> {
    mt.delete(&req.lang)
}

/// Whether this computer translates fast enough, found out with a language that is here.
#[tauri::command]
pub async fn mt_probe(asr: State<'_, Asr>, mt: State<'_, Mt>, req: PairReq) -> Result<Measured, String> {
    asr.make_room();
    let seconds = mt.engine.probe(&mt.dir, &req.from, &req.to).await?;
    log::info!("translation: {seconds:.2} s of work for a sentence");
    Ok(Measured { seconds, ok: seconds <= probe::MAX_SECONDS })
}

/// The language of a message.
#[tauri::command]
pub async fn mt_detect(req: DetectReq) -> Result<Detected, String> {
    language_of(&req)
}

#[tauri::command]
pub async fn mt_translate(asr: State<'_, Asr>, mt: State<'_, Mt>, req: TranslateReq) -> Result<Translated, String> {
    asr.make_room();
    mt.translate(&req).await
}

#[tauri::command]
pub async fn mt_cancel(mt: State<'_, Mt>, req: IdReq) -> Result<(), String> {
    mt.engine.cancel(&req.id);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_languages_are_beside_the_profiles_and_listed() {
        let tmp = tempfile::tempdir().unwrap();
        let mt = Mt::new(tmp.path());
        assert_eq!(mt.status()["langs"].as_array().unwrap().len(), 42);
        assert_eq!(mt.pair("sw", "ro")["status"], "unavailable");
        let pair = mt.pair("de", "ro");
        assert!(pair["status"] == "download" && pair["bytes"].as_u64().unwrap() > 20_000_000);
        let req = TranslateReq { id: "1".into(), from: "en".into(), to: "ro".into(), text: "hi".into(), mentions: vec![] };
        let e = mt.translate(&req).await.unwrap_err();
        assert!(e.starts_with("no_pack: "), "{e}");
        mt.delete("de").unwrap();
        assert!(!tmp.path().join("translate-packs").exists(), "nothing is made before a download");
    }

    #[tokio::test]
    async fn one_download_at_a_time_which_can_be_stopped() {
        let tmp = tempfile::tempdir().unwrap();
        let mt = Mt::new(tmp.path());
        mt.stop_download();
        let now = mt.begin().unwrap();
        assert!(mt.begin().err().unwrap().starts_with("busy: "));
        assert!(mt.delete("de").unwrap_err().starts_with("busy: "));
        mt.stop_download();
        tokio::time::timeout(Duration::from_secs(1), now.stop.notified()).await.unwrap();
        drop(now);
        assert!(mt.begin().is_ok());
    }

    #[test]
    fn the_language_of_a_message() {
        let ask = |text: &str, mentions: Vec<[usize; 2]>, before: &[&str]| {
            let before = before.iter().map(|t| t.to_string()).collect();
            language_of(&DetectReq { text: text.into(), mentions, before, own: vec!["ro".into()], to: "ro".into(), picked: false }).unwrap()
        };
        let en = Detected { offer: Some("en".into()), guess: Some("en".into()) };
        assert_eq!(ask("👍 Ana, are you coming with us tomorrow?", vec![[3, 3]], &[]), en);
        assert_eq!(ask("hurry up", vec![], &["we are waiting for you https://a.example"]), en);
        assert_eq!(ask("ne vedem mâine la gară cu toții", vec![], &[]).offer, None);
        assert_eq!(ask("👍 https://a.example", vec![], &[]), Detected::default());
        // A few words that are not sure alone get their offer from what the same person wrote before,
        let earlier = ["Are we still meeting tomorrow at the station?"];
        for text in ["I am on my way", "Good idea, let's do it"] {
            assert_eq!(ask(text, vec![], &[]).offer, None, "{text}");
            assert_eq!(ask(text, vec![], &earlier).offer.as_deref(), Some("en"), "{text}");
        }
        // but not words of the user's language after a foreign sentence.
        for text in ["sunt pe drum acum", "bine, ne vedem acolo", "da, sigur că vin"] {
            assert_eq!(ask(text, vec![], &earlier).offer, None, "{text}");
        }
    }

    #[test]
    fn the_language_of_a_message_to_translate_into_a_picked_one() {
        let from = |text: &str, to: &str| {
            let d = language_of(&DetectReq { text: text.into(), mentions: vec![], before: vec![], own: vec![], to: to.into(), picked: true }).unwrap();
            d.offer.or(d.guess)
        };
        let en = "Are we still meeting tomorrow at the station?";
        assert_eq!(from(en, "ro").as_deref(), Some("en"));
        assert_eq!(from("Good idea", "ro").as_deref(), Some("en"));
        assert_eq!(from(en, "en"), None);
        assert_eq!(from("👍", "ro"), None);
    }

    #[test]
    fn mentions_are_counted_as_the_page_counts() {
        let t = "👍 Ana și Ion";
        let m = in_bytes(t, &[[3, 3], [1, 2], [10, 3], [usize::MAX, 1]]);
        assert_eq!(m.iter().map(|m| &t[m.clone()]).collect::<Vec<_>>(), ["Ana", "", "Ion", ""]);
    }

    /// With the languages of a directory that has them (`TRANSLATE_PACKS_DIR`, as this program
    /// keeps them): real messages, and how long they take.
    #[tokio::test]
    async fn real_messages_into_romanian() {
        let Some(dir) = std::env::var_os("TRANSLATE_PACKS_DIR") else { return };
        let mut mt = Mt::new(Path::new("/nowhere"));
        mt.dir = dir.into();
        for (n, (from, text)) in [
            ("en", "Are we meeting tomorrow at the station? The train leaves at 18:45."),
            ("en", "I bought the tickets, 2 for you and 1 for me."),
            ("de", "Morgen bringe ich die Unterlagen mit. Kannst du mich um 9 Uhr abholen?"),
        ]
        .into_iter()
        .enumerate()
        {
            let req = DetectReq { text: text.into(), mentions: vec![], before: vec![], own: vec!["ro".into()], to: "ro".into(), picked: false };
            assert_eq!(language_of(&req).unwrap().offer.as_deref(), Some(from));
            let clock = std::time::Instant::now();
            let t = mt.translate(&TranslateReq { id: n.to_string(), from: from.into(), to: "ro".into(), text: text.into(), mentions: vec![] }).await.unwrap();
            println!("{from}, {:.0} ms: {text:?} -> {:?} (numbers differ: {})", clock.elapsed().as_secs_f64() * 1e3, t.text, t.numbers_differ);
            assert!(!t.numbers_differ);
        }
        for from in ["en", "de"] {
            println!("probe {from}: {:.3} s", mt.engine.probe(&mt.dir, from, "ro").await.unwrap());
        }
    }
}
