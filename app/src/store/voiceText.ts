// Voice to text: the text of voice messages, and dictation. All of it happens on this computer, in
// the native side of the app (app/src-tauri/src/asr.rs, crates/voice-text); only the language
// packs are downloaded. The mobile app does the same (mobile/lib/state/voice_text.dart).
//
// Nothing of it shows unless the computer can do it: enough memory, a processor with what the
// recognizer needs, and a speed test, run once when the feature is turned on. Dictation asks more
// than the text of voice messages does, so the test answers for each. It only counts while the
// window is on screen: behind others the system may slow the app down. The feature is off until the
// user turns it on, in Settings or from a voice message, which has a button for it meanwhile
// (`isOffered`). The web client has none of it.
//
// The text of a voice message is kept by the core next to the message, on this device only
// (chat-core engine/transcripts.rs), and here while the app runs.

import { create } from "zustand";
import i18n from "../i18n";
import { api, onEvent, parseError } from "../lib/api";
import type { AsrPack } from "../lib/backend";
import { IS_WEB } from "../lib/ipc";
import type { Attachment, Message } from "../lib/types";

/** Whether this build of the app has the feature at all. */
export const VOICE_TEXT = !IS_WEB;

export interface SpeechLang {
  code: string;
  /** Its own name for itself. */
  name: string;
}

export interface Transcript {
  state: "running" | "done" | "failed";
  text: string;
  lang: string;
  /** While running: how much of the recording was heard, 0 to 1. */
  part: number;
}

/** What is written so far of a dictation: `done` stays as it is, `open` may still change. */
export interface DictatedText {
  done: string;
  open: string;
}

/** How turning the feature on, or getting a language, ended. */
export type VoiceTextResult = "ok" | "slow" | "noSpace" | "failed" | "stopped";

/** Kept on this computer, for every account on it. */
export interface VoiceTextPrefs {
  on: boolean;
  /** Received voice messages are transcribed by themselves. */
  auto: boolean;
  dictation: boolean;
  /** The microphone button dictates: the last of the two that was used. */
  micDictates: boolean;
  /** The language the user chose; null: the app's. */
  lang: string | null;
  /** The result of the speed test; "": not tested. "below <version>": too slow, until the next version. */
  speed: string;
  /** What it measured, in times faster than speech. */
  full: number | null;
  live: number | null;
}

const BOTH = "ok";
const TEXT_ONLY = "text";
const slowHere = () => `below ${__APP_VERSION__}`;

const KEY = "chatapp-voice-text";
const DEFAULTS: VoiceTextPrefs = { on: false, auto: false, dictation: true, micDictates: false, lang: null, speed: "", full: null, live: null };

function loadPrefs(): VoiceTextPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<VoiceTextPrefs>) };
  } catch {
    /* defaults */
  }
  return DEFAULTS;
}

export interface VoiceTextState {
  prefs: VoiceTextPrefs;
  packs: AsrPack[];
  /** What this computer lacks, whatever its speed; null: nothing. */
  missing: string | null;
  loaded: boolean;
  /** The pack being downloaded, and how far it is. */
  downloading: string | null;
  received: number;
  total: number;
  /** The speed test runs, or waits for the window to be on screen again. */
  testing: boolean;
  /** The language the feature is being turned on with: from the download to the end of the test. */
  enabling: string | null;
  /** The voice messages to be transcribed once the feature is on. */
  waiting: Record<string, true>;
  transcripts: Record<string, Transcript>;
}

export const useVoiceText = create<VoiceTextState>()(() => ({
  prefs: loadPrefs(),
  packs: [],
  missing: null,
  loaded: false,
  downloading: null,
  received: 0,
  total: 0,
  testing: false,
  enabling: null,
  waiting: {},
  transcripts: {},
}));

const get = useVoiceText.getState;
const set = useVoiceText.setState;

export function setVoiceTextPrefs(patch: Partial<VoiceTextPrefs>) {
  const prefs = { ...get().prefs, ...patch };
  set({ prefs });
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* kept while the app runs */
  }
}

// --- what can be done (selectors) ---

const isTooSlow = (s: VoiceTextState) => s.prefs.speed === slowHere();
/** Tested, and fast enough for the text of voice messages. */
const isTested = (s: VoiceTextState) => s.prefs.speed === BOTH || s.prefs.speed === TEXT_ONLY;
const hasPack = (s: VoiceTextState) => s.packs.some((p) => p.installed);

/** Whether this computer may have the feature at all, as far as is known without trying. */
export const isCapable = (s: VoiceTextState) => VOICE_TEXT && s.loaded && s.missing === null && !isTooSlow(s);

/** On, and everything it needs is here. */
export const isReady = (s: VoiceTextState) => isCapable(s) && s.prefs.on && isTested(s) && hasPack(s);

/** Whether a voice message offers to turn the feature on. */
export const isOffered = (s: VoiceTextState) => isCapable(s) && !isReady(s);

/** Tested, and not fast enough for dictation, only for the text of voice messages. */
export const isTextOnly = (s: VoiceTextState) => s.prefs.speed === TEXT_ONLY;

export const canDictate = (s: VoiceTextState) => isReady(s) && !isTextOnly(s) && s.prefs.dictation;

/** Whether the message field has a button for dictation: to use it, or to turn the feature on. */
export const showsDictation = (s: VoiceTextState) => canDictate(s) || (isOffered(s) && !isTextOnly(s) && s.prefs.dictation);

/** Something is being downloaded or tried out. */
export const isBusy = (s: VoiceTextState) => s.downloading !== null || s.testing || s.enabling !== null;

// --- languages ---

function once(packs: AsrPack[]): SpeechLang[] {
  const seen = new Set<string>();
  return packs.flatMap((p) => p.langs.filter((l) => !seen.has(l.code) && !!seen.add(l.code)));
}

/** The languages on this computer, each once. */
export const spokenLangs = (s: Pick<VoiceTextState, "packs">) => once(s.packs.filter((p) => p.installed));

/** Every other language. */
export function otherLangs(s: Pick<VoiceTextState, "packs">): SpeechLang[] {
  const have = new Set(spokenLangs(s).map((l) => l.code));
  return once(s.packs).filter((l) => !have.has(l.code));
}

/** The pack a language is in: the one on this computer, else the first one offered. */
export function packOf(s: Pick<VoiceTextState, "packs">, code: string): AsrPack | undefined {
  const has = s.packs.filter((p) => p.langs.some((l) => l.code === code));
  return has.find((p) => p.installed) ?? has[0];
}

export const langName = (s: Pick<VoiceTextState, "packs">, code: string) => once(s.packs).find((l) => l.code === code)?.name ?? code;

/** The language the user means to speak: the chosen one, else the app's, else English. */
export function preferredLang(s: Pick<VoiceTextState, "packs" | "prefs">): string {
  return [s.prefs.lang, i18n.language].find((code): code is string => !!code && !!packOf(s, code)) ?? "en";
}

/** The language used when none is asked for: the preferred one if it is on this computer. */
export function usedLang(s: Pick<VoiceTextState, "packs" | "prefs">): string {
  const here = spokenLangs(s);
  const want = preferredLang(s);
  return !here.length || here.some((l) => l.code === want) ? want : here[0].code;
}

/** Languages worth offering first: the user's own, then widely spoken ones. Never one that is on
 *  this computer. */
export function suggestedLangs(s: VoiceTextState, count = 4): SpeechLang[] {
  const system = typeof navigator === "undefined" ? [] : navigator.languages.map((l) => l.split("-")[0]);
  const first = [preferredLang(s), i18n.language, ...system, "en", "es", "fr", "de", "ru", "ar"];
  const rank = (l: SpeechLang) => {
    // The pack being downloaded stays in sight.
    if (s.downloading && packOf(s, l.code)?.id === s.downloading) return -1;
    const i = first.indexOf(l.code);
    return i < 0 ? first.length : i;
  };
  return otherLangs(s)
    .map((l) => ({ l, r: rank(l) }))
    .sort((a, b) => a.r - b.r)
    .slice(0, count)
    .map((x) => x.l);
}

// --- start ---

let bound = false;

function bind() {
  if (bound) return;
  bound = true;
  void onEvent("asr", (e) => {
    const s = get();
    if (e.type === "download") {
      if (e.id === s.downloading) set({ received: e.received, total: e.total });
    } else if (e.type === "progress") {
      const now = s.transcripts[e.id];
      if (now?.state === "running") put(e.id, { ...now, text: e.text, part: e.part });
    } else dictations.get(e.id)?.({ done: e.done, open: e.open });
  });
  // Texts of messages that are gone, or of an account that was left, do not stay around.
  void onEvent("message_deleted", (e) => forget(e.message_id));
  void onEvent("message", (e) => {
    if (e.message.deleted) forget(e.message.id);
  });
  const all = () => {
    for (const [id, t] of Object.entries(get().transcripts)) if (t.state === "running") void quiet(api.asrCancel({ id }));
    asked.clear();
    set({ transcripts: {}, waiting: {} });
  };
  void onEvent("conversations_reset", all);
  void onEvent("logged_out", all);
}

const quiet = (p: Promise<unknown>) => p.catch(() => undefined);

let loading: Promise<void> | null = null;

/** Asks what the computer can do and which packs it has. Never throws. */
export function loadVoiceText(): Promise<void> {
  if (!VOICE_TEXT) return Promise.resolve();
  bind();
  return (loading ??= api
    .asrStatus()
    .then(
      (st) => set({ packs: st.packs, missing: st.missing, loaded: true }),
      (e: unknown) => console.warn("voice to text", parseError(e).code),
    )
    .finally(() => {
      loading = null;
    }));
}

/** Asked once, where a voice message or the message field first may show it. */
export function ensureVoiceText() {
  if (VOICE_TEXT && !get().loaded) void loadVoiceText();
}

// --- language packs ---

/** Downloads the pack of a language. The first one is followed by the speed test, which decides
 *  whether the feature is available on this computer. */
export async function downloadLang(code: string): Promise<VoiceTextResult> {
  const pack = packOf(get(), code);
  if (!pack || get().downloading) return "failed";
  if (!pack.installed) {
    set({ downloading: pack.id, received: 0, total: pack.size });
    let result: VoiceTextResult = "ok";
    try {
      await api.asrDownload({ id: pack.id });
    } catch (e) {
      const { code: why } = parseError(e);
      result = why === "cancelled" ? "stopped" : why === "no_space" ? "noSpace" : "failed";
    }
    await loadVoiceText();
    set({ downloading: null });
    if (result !== "ok") return result;
  }
  return isTested(get()) ? "ok" : test(code);
}

export function stopDownload() {
  const id = get().downloading;
  if (id) void quiet(api.asrDownloadStop({ id }));
}

/** Measures how fast the computer is and remembers what it can do. The languages stay here
 *  whatever the result. */
async function test(code: string): Promise<VoiceTextResult> {
  set({ testing: true });
  try {
    const r = await measure(code);
    const verdict = r.dictates
      ? BOTH
      : // Voice messages worked before: another try, for dictation, does not take them away.
        r.transcribes || isTested(get())
        ? TEXT_ONLY
        : slowHere();
    const slow = verdict === slowHere();
    setVoiceTextPrefs({ speed: verdict, full: r.full, live: r.live, ...(slow ? { on: false } : {}) });
    return slow ? "slow" : "ok";
  } catch (e) {
    console.warn("voice to text: the speed test failed", parseError(e).code);
    return "failed";
  } finally {
    set({ testing: false });
  }
}

const onScreen = () => typeof document === "undefined" || !document.hidden;

/** One test with the window on screen from its start to its end; any other is thrown away, also if
 *  it failed, and made again once the window is back. */
async function measure(lang: string) {
  for (;;) {
    if (!onScreen()) {
      await new Promise<void>((back) => {
        const look = () => {
          if (!onScreen()) return;
          document.removeEventListener("visibilitychange", look);
          back();
        };
        document.addEventListener("visibilitychange", look);
      });
    }
    let left = false;
    const leave = () => {
      left ||= !onScreen();
    };
    if (typeof document !== "undefined") document.addEventListener("visibilitychange", leave);
    try {
      const r = await api.asrProbe({ lang });
      if (!left) return r;
    } catch (e) {
      if (!left) throw e;
    } finally {
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", leave);
    }
  }
}

/** The computer counts as not tested: turning the feature on tests it again. */
export function forgetSlow() {
  if (isTooSlow(get())) setVoiceTextPrefs({ speed: "" });
}

/** Tests again whether the computer is fast enough for dictation. */
export async function retryDictation() {
  const s = get();
  if (!isBusy(s) && isReady(s) && isTextOnly(s)) await test(usedLang(s));
}

/** Turns the feature on, getting the preferred language first when none is here. `code`: the
 *  language the user chose for it, which becomes the preferred one. */
export async function turnOn(code?: string): Promise<VoiceTextResult> {
  if (isBusy(get())) return "failed";
  if (code && code !== preferredLang(get())) setVoiceTextPrefs({ lang: code });
  const chosen = code ?? usedLang(get());
  set({ enabling: chosen });
  let result: VoiceTextResult = "failed";
  try {
    result = await downloadLang(chosen);
    if (result === "ok") setVoiceTextPrefs({ on: true });
    return result;
  } finally {
    // After a failure the messages wait no longer; otherwise each takes its turn (takeWaiting).
    set({ enabling: null, ...(result === "ok" ? {} : { waiting: {} }) });
  }
}

export function turnOff() {
  setVoiceTextPrefs({ on: false });
  // It leaves the memory by itself too, after a while without use.
  void quiet(api.asrUnload());
}

export async function deletePack(id: string) {
  await quiet(api.asrDelete({ id }));
  await loadVoiceText();
  if (!hasPack(get()) && get().prefs.on) setVoiceTextPrefs({ on: false });
}

// --- voice messages ---

/** The messages whose kept text was asked for. */
const asked = new Map<string, Promise<void>>();

function put(id: string, t: Transcript) {
  set((s) => ({ transcripts: { ...s.transcripts, [id]: t } }));
}

function without<T>(all: Record<string, T>, id: string): Record<string, T> {
  if (!(id in all)) return all;
  const { [id]: _gone, ...rest } = all;
  return rest;
}

function forget(id: string) {
  asked.delete(id);
  const s = get();
  if (!(id in s.transcripts) && !(id in s.waiting)) return;
  cancelTranscript(id);
  set({ transcripts: without(s.transcripts, id), waiting: without(s.waiting, id) });
}

/** This voice message is transcribed once the feature is on, if it is on screen then. */
export function waitFor(id: string) {
  set((s) => ({ waiting: { ...s.waiting, [id]: true } }));
}

/** The feature is on: true once for a message that waited for it. */
export function takeWaiting(id: string): boolean {
  const s = get();
  if (!isReady(s) || !(id in s.waiting)) return false;
  set({ waiting: without(s.waiting, id) });
  return true;
}

/** Fetches the text kept from before, once. */
export function recallTranscript(id: string): Promise<void> {
  if (get().transcripts[id]) return Promise.resolve();
  const before = asked.get(id);
  if (before) return before;
  const now = api.transcriptGet({ message_id: id }).then(
    (t) => {
      if (t && asked.get(id) === now && !get().transcripts[id]) put(id, { state: "done", text: t.text, lang: t.lang, part: 1 });
    },
    // It can be made again.
    () => undefined,
  );
  asked.set(id, now);
  return now;
}

/** Writes down what a voice message says, in `inLang` or the usual language. */
export async function transcribe(m: Pick<Message, "id">, a: Pick<Attachment, "local_path">, inLang?: string) {
  const s = get();
  if (!isReady(s) || !a.local_path || s.transcripts[m.id]?.state === "running") return;
  const lang = inLang ?? usedLang(s);
  // The text there is, until another language gives a new one.
  const before = s.transcripts[m.id]?.state === "done" ? s.transcripts[m.id] : null;
  put(m.id, { state: "running", text: "", lang, part: 0 });
  try {
    const text = await api.asrTranscribe({ id: m.id, path: a.local_path, lang });
    // The message was deleted meanwhile.
    if (!get().transcripts[m.id]) return;
    put(m.id, { state: "done", text, lang, part: 1 });
    await quiet(api.transcriptSet({ message_id: m.id, text, lang }));
  } catch (e) {
    const { code } = parseError(e);
    if (get().transcripts[m.id]?.state !== "running") return;
    if (code !== "cancelled") {
      console.warn("voice to text", code);
      put(m.id, { state: "failed", text: "", lang, part: 0 });
    } else if (before) put(m.id, before);
    else set((now) => ({ transcripts: without(now.transcripts, m.id) }));
  }
}

export function cancelTranscript(id: string) {
  if (get().transcripts[id]?.state === "running") void quiet(api.asrCancel({ id }));
}

// --- dictation ---

const dictations = new Map<string, (t: DictatedText) => void>();
let next = 0;

export const joinText = (...parts: string[]) =>
  parts
    .map((p) => p.trim())
    .filter(Boolean)
    .join(" ");

/** One stretch of speech in one language, on its way to text. There is one at a time: another one
 *  starts `after` the one before has ended. Sound given before the recognizer is ready waits here. */
export class Dictation {
  readonly lang: string;
  /** The latest text. */
  text: DictatedText = { done: "", open: "" };
  private readonly id = `d${next++}-${Date.now().toString(36)}`;
  private readonly ready: Promise<void>;
  private readonly onFailed: () => void;
  private waiting: Int16Array[] = [];
  private rate = 0;
  private sending: Promise<void> | null = null;
  private over = false;

  constructor(o: { lang: string; onText: (t: DictatedText) => void; onFailed: () => void; after?: Promise<unknown> }) {
    this.lang = o.lang;
    this.onFailed = o.onFailed;
    bind();
    dictations.set(this.id, (t) => {
      if (this.over) return;
      this.text = t;
      o.onText(t);
    });
    this.ready = this.open(o.after);
  }

  get all() {
    return joinText(this.text.done, this.text.open);
  }

  private async open(after?: Promise<unknown>) {
    try {
      await after;
      if (!this.over) await api.asrDictate({ id: this.id, lang: this.lang });
    } catch (e) {
      this.fail(e);
    }
  }

  private fail(e: unknown) {
    if (this.over) return;
    console.warn("dictation", parseError(e).code);
    this.drop();
    this.onFailed();
  }

  /** The next piece of the microphone. */
  hear(pcm: Int16Array, rate: number) {
    if (this.over) return;
    this.waiting.push(pcm);
    this.rate = rate;
    this.sending ??= this.send().finally(() => {
      this.sending = null;
    });
  }

  /** One piece after the other: calls made at once may overtake each other. */
  private async send() {
    await this.ready;
    while (this.waiting.length && !this.over) {
      // About a second at most: what waited for the model comes in parts too.
      const pieces = this.waiting.splice(0, 12);
      const all = new Int16Array(pieces.reduce((n, p) => n + p.length, 0));
      let at = 0;
      for (const p of pieces) {
        all.set(p, at);
        at += p.length;
      }
      try {
        await api.asrHear({ id: this.id, rate: this.rate, pcm: new Uint8Array(all.buffer) });
      } catch (e) {
        this.fail(e);
      }
    }
  }

  /** Ends it and gives the whole text; what was already there if the recognizer failed. */
  async finish(): Promise<string> {
    if (this.over) return this.all;
    await this.ready;
    await this.sending;
    if (this.over) return this.all;
    this.over = true;
    dictations.delete(this.id);
    try {
      return await api.asrFinish({ id: this.id });
    } catch {
      return this.all;
    }
  }

  /** Ends it for nothing. */
  drop() {
    if (this.over) return;
    this.over = true;
    this.waiting = [];
    dictations.delete(this.id);
    void quiet(api.asrDrop({ id: this.id }));
  }
}
