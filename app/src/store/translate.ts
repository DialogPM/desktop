// Translation of received messages: texts, and what a voice message says once it is written down
// (store/voiceText.ts). All of it happens on this computer, in the native side of the app
// (app/src-tauri/src/mt.rs, crates/translate-text); only the languages are downloaded. The mobile
// app does the same (mobile/lib/state/translate.dart).
//
// The app never translates or sends anything in the user's name.
//
// Nothing of it shows before there is a message in a language the user does not read. That is
// judged here when such a message comes on screen (`look`); then it gets a small button. A message
// is translated when the user asks for it, or by itself for the languages the user said so
// (`translateRule`). The first translation from a language is followed by that question, once
// (`questionIn`).
//
// For a single message the user can pick another language to translate into, whatever language the
// message is in (`pick`). That changes nothing for the others, and is remembered with the message.
//
// It is not offered on a computer that lacks what the engine needs, or that a short test, run with
// the first language, found too slow. The web client has none of it.
//
// Translations are kept by the core next to the message, on this device only (chat-core
// engine/translations.rs), and here while the app runs. So are the choices made for single chats,
// which are nobody's business: they are in the encrypted database, not among the preferences.

import { create } from "zustand";
import i18n from "../i18n";
import { api, onEvent, parseError } from "../lib/api";
import type { KeptTranslation, TextRange } from "../lib/backend";
import { IS_WEB } from "../lib/ipc";
import { shownMentions } from "../lib/mentions";
import { wholeOnScreen } from "../lib/onScreen";
import type { Mention, Message } from "../lib/types";
import { getApp } from "./app";
import { useVoiceText } from "./voiceText";

/** Whether this build of the app has the feature at all. */
export const TRANSLATE = !IS_WEB;

/** What happens with messages in some language in some chat: nothing (and no button), a button for
 *  the user to ask, or a translation by itself. */
export type TranslateRule = "never" | "offer" | "auto";

/** The user's choice for one chat; without one it is as everywhere. */
export type ChatTranslation = "always" | "never";

/** Kept on this computer, for every account on it. */
export interface TranslatePrefs {
  /** Every language is translated by itself, except those in `off`. */
  auto: boolean;
  /** The language to translate into; null: the app's. */
  to: string | null;
  /** The other languages the user reads. */
  skip: string[];
  /** Languages translated by themselves whatever `auto` says. */
  always: string[];
  off: string[];
  /** Languages the question was asked for. */
  asked: string[];
  /** The languages last picked for a single message, the latest first. */
  recent: string[];
  /** The button under messages. */
  button: boolean;
  /** The result of the speed test; "": not tested. "below <version>": too slow, until the next version. */
  speed: string;
}

const slowHere = () => `below ${__APP_VERSION__}`;

const KEY = "chatapp-translate";
const CHATS_KEY = "translate_chats";
const DEFAULTS: TranslatePrefs = { auto: false, to: null, skip: [], always: [], off: [], asked: [], recent: [], button: true, speed: "" };

function loadPrefs(): TranslatePrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<TranslatePrefs>) };
  } catch {
    /* defaults */
  }
  return DEFAULTS;
}

/** The chat's own choice counts first, then the one for the language, then the general one. */
export function translateRule(p: TranslatePrefs, lang: string, chat: ChatTranslation | undefined): TranslateRule {
  if (chat) return chat === "never" ? "never" : "auto";
  return p.always.includes(lang) || (p.auto && !p.off.includes(lang)) ? "auto" : "offer";
}

/** A text that can be translated: a message, or the words of a voice message. */
export interface Translatable {
  id: string;
  chat: string;
  at: number;
  text: string;
  mentions: Mention[];
}

/** Null for what is never translated: our own messages, deleted ones, those for one look only, and
 *  texts that are not a person's words to us (polls, notes of the app). */
export function translatableOf(m: Message | undefined): Translatable | null {
  if (!m || m.outgoing || m.deleted || m.view_once || m.kind === "system" || m.assistant === "notice" || m.poll || m.prompt) return null;
  const { id, conversation_id: chat, sent_at: at } = m;
  if (m.kind === "voice") {
    const t = useVoiceText.getState().transcripts[id];
    return t?.state === "done" && t.text.trim() ? { id, chat, at, text: t.text, mentions: [] } : null;
  }
  return m.text?.trim() ? { id, chat, at, text: m.text, mentions: shownMentions(m) } : null;
}

export interface Translation {
  /** "loading": the language or the speed test comes first. */
  state: "loading" | "working" | "done" | "failed";
  /** The text it belongs to: an edited message has another one. */
  source: string;
  from: string;
  to: string;
  /** The user chose `to` for this text alone. */
  picked: boolean;
  text: string;
  mentions: Mention[];
  numbersDiffer: boolean;
  /** In place of the message now; else the message is shown as it was written. */
  shown: boolean;
  /** Made without being asked for. */
  alone: boolean;
  /** Failed: why, a key of the strings. */
  note?: string;
}

/** What was found out about the language of a text: the one to offer a translation from, and the
 *  likeliest one when the user asks for it anyway. */
interface Judged {
  source: string;
  offer: string | null;
  guess: string | null;
}

export interface TranslateState {
  prefs: TranslatePrefs;
  loaded: boolean;
  /** What this computer lacks, whatever its speed; null: nothing. */
  missing: string | null;
  /** The space each language takes on this computer; 0: not here. */
  langs: Record<string, number>;
  /** The languages being downloaded for a translation, and how far that is. */
  downloading: { from: string; to: string } | null;
  received: number;
  total: number;
  /** The speed test runs, or waits for the window to be on screen again. */
  testing: boolean;
  judged: Record<string, Judged>;
  translations: Record<string, Translation>;
  chats: Record<string, ChatTranslation>;
  /** By chat: the question that is open, and the language last translated by itself. */
  questions: Record<string, string>;
  alone: Record<string, { at: number; lang: string }>;
}

const session = () => ({ judged: {}, translations: {}, chats: {}, questions: {}, alone: {} });

export const useTranslate = create<TranslateState>()(() => ({
  prefs: loadPrefs(),
  loaded: false,
  missing: null,
  langs: {},
  downloading: null,
  received: 0,
  total: 0,
  testing: false,
  ...session(),
}));

const get = useTranslate.getState;
const set = useTranslate.setState;

/** Texts to translate by themselves, on screen now. */
const queue = new Map<string, { t: Translatable; lang: string }>();
let running = false;
/** Those that did not work by themselves: not tried again without being asked for. */
const gaveUp = new Set<string>();
/** The try each unfinished translation belongs to; it is also its name on the native side. */
const tries = new Map<string, string>();
let tried = 0;

const quiet = (p: Promise<unknown>) => void p.catch(() => undefined);

function without<T>(from: Record<string, T>, ...keys: string[]): Record<string, T> {
  const rest = { ...from };
  for (const k of keys) delete rest[k];
  return rest;
}

function setPrefs(patch: Partial<TranslatePrefs>) {
  const prefs = { ...get().prefs, ...patch };
  set({ prefs });
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* kept while the app runs */
  }
}

// --- what can be done (selectors) ---

/** The speed test found this computer too slow. Forgotten with the next version, and by `retrySpeed`. */
export const isTooSlow = (s: TranslateState) => s.prefs.speed === slowHere();

/** Whether this computer may translate at all: one found too slow can be tested again. */
export const isPossible = (s: TranslateState) => TRANSLATE && s.loaded && s.missing === null;

/** Whether it can, as far as is known. */
export const isCapable = (s: TranslateState) => isPossible(s) && !isTooSlow(s);

/** The language to translate into: the chosen one, else the app's. Null when there are no models
 *  for it and none was chosen. */
export const targetOf = (s: Pick<TranslateState, "prefs" | "langs">): string | null =>
  [s.prefs.to, i18n.language].find((code): code is string => !!code && code in s.langs) ?? null;

/** The languages the user reads. */
export const ownLangs = (s: Pick<TranslateState, "prefs" | "langs">): string[] => {
  const to = targetOf(s);
  return [...new Set([...(to ? [to] : []), ...s.prefs.skip])];
};

const isAble = (s: TranslateState) => isCapable(s) && targetOf(s) !== null;

/** The switch "translate by itself": on when any language is. */
export const isAuto = (s: Pick<TranslateState, "prefs">) => s.prefs.auto || s.prefs.always.length > 0;

/** Languages translated by themselves while the others are not. */
export const onlyFrom = (s: Pick<TranslateState, "prefs">) => (s.prefs.auto ? [] : s.prefs.always);

const ruleOf = (s: TranslateState, chat: string, lang: string) => translateRule(s.prefs, lang, s.chats[chat]);

/** The translation of a text, finished or not. */
export function translationOf(s: TranslateState, t: Translatable | null): Translation | undefined {
  const now = t ? s.translations[t.id] : undefined;
  return now?.source === t?.text ? now : undefined;
}

/** Whether a text gets the button. */
export function offers(s: TranslateState, t: Translatable | null): boolean {
  if (!t || !isCapable(s)) return false;
  if (translationOf(s, t)) return true;
  if (!isAble(s)) return false;
  const judged = s.judged[t.id];
  if (judged?.source !== t.text || !judged.offer) return false;
  const rule = ruleOf(s, t.chat, judged.offer);
  return rule === "auto" || (rule === "offer" && s.prefs.button);
}

/** Whether the menu of a message has "Translate". */
export const canAsk = (s: TranslateState, m: Message) => isAble(s) && translatableOf(m) !== null;

/** Whether it has "Translate into…", which needs no language to translate into by default. */
export const canPick = (s: TranslateState, m: Message) => isCapable(s) && translatableOf(m) !== null;

/** The languages to offer first for a single message: the default one and those picked last. */
export const firstPicks = (s: Pick<TranslateState, "prefs" | "langs">): string[] => {
  const to = targetOf(s);
  return [...new Set([...(to ? [to] : []), ...s.prefs.recent])].filter((l) => l in s.langs);
};

/** What a message shows in place of its own text; undefined: that text. */
export function shownOf(s: TranslateState, m: Message | undefined): Translation | undefined {
  // The rest is only looked at for messages that have one: this runs for every bubble.
  if (!m || !s.translations[m.id]?.shown) return undefined;
  const now = translationOf(s, translatableOf(m));
  return now?.shown ? now : undefined;
}

/** The language of the open question in a chat. */
export function questionIn(s: TranslateState, chat: string): string | null {
  const lang = s.questions[chat];
  // Not when it was answered meanwhile in the settings.
  return isAble(s) && lang && ruleOf(s, chat, lang) === "offer" ? lang : null;
}

/** The language that is translated by itself in a chat, by its newest message. */
export function autoIn(s: TranslateState, chat: string): string | null {
  const lang = s.alone[chat]?.lang;
  return isAble(s) && lang && ruleOf(s, chat, lang) === "auto" ? lang : null;
}

// --- settings ---

/** What was judged depends on the languages the user reads. */
function setLangs(patch: Partial<TranslatePrefs>) {
  gaveUp.clear();
  set({ judged: {} });
  setPrefs(patch);
}

export function setTarget(code: string) {
  const before = targetOf(get());
  if (code === before) return;
  dropTranslations();
  set({ alone: {} });
  // Who chooses another language than the app's still reads the app's; that can be taken back.
  const skip = new Set([...get().prefs.skip, ...(before ? [before] : [])]);
  skip.delete(code);
  setLangs({ to: code, skip: [...skip] });
}

export const addOwn = (code: string) => setLangs({ skip: [...new Set([...get().prefs.skip, code])] });
export const removeOwn = (code: string) => setLangs({ skip: get().prefs.skip.filter((l) => l !== code) });
export const setButton = (button: boolean) => setPrefs({ button });

export function setAuto(auto: boolean) {
  gaveUp.clear();
  setPrefs({ auto, always: [], off: [] });
  if (!auto) backToOriginal(() => true);
}

/** The answer to the question under the messages. */
export function answer(chat: string, always: boolean) {
  const lang = get().questions[chat];
  if (!lang) return;
  // The same question, still open in another chat, has its answer too.
  set((s) => ({ questions: Object.fromEntries(Object.entries(s.questions).filter(([, l]) => l !== lang)) }));
  if (!always) return;
  gaveUp.clear();
  const { prefs } = get();
  setPrefs({ always: [...new Set([...prefs.always, lang])], off: prefs.off.filter((l) => l !== lang) });
}

/** "Stop" under the messages: no longer by itself from this language, nor in this chat. */
export function stopAuto(chat: string, lang: string) {
  if (get().chats[chat] === "always") setChat(chat, null);
  const { prefs } = get();
  setPrefs({ always: prefs.always.filter((l) => l !== lang), ...(prefs.auto ? { off: [...new Set([...prefs.off, lang])] } : {}) });
  backToOriginal((t) => t.from === lang);
}

/** What was translated without being asked for is shown as it was written. */
function backToOriginal(which: (t: Translation) => boolean) {
  queue.clear();
  set((s) => ({
    translations: Object.fromEntries(Object.entries(s.translations).map(([id, t]) => [id, t.alone && t.shown && which(t) ? { ...t, shown: false } : t])),
  }));
}

/** Bumped when the account changes: answers for the one before are dropped. */
let account = 0;

/** The choices for single chats, of the account that is open. */
export async function loadTranslateChats() {
  if (!TRANSLATE) return;
  const mine = account;
  try {
    const stored: unknown = JSON.parse((await api.localUiGet({ key: CHATS_KEY })) ?? "{}");
    if (mine !== account || !stored || typeof stored !== "object") return;
    set({ chats: Object.fromEntries(Object.entries(stored).filter(([, v]) => v === "always" || v === "never")) });
  } catch {
    /* as everywhere */
  }
}

export function setChat(chat: string, choice: ChatTranslation | null) {
  gaveUp.clear();
  set((s) => ({ chats: { ...without(s.chats, chat), ...(choice ? { [chat]: choice } : {}) } }));
  quiet(api.localUiSet({ key: CHATS_KEY, value: JSON.stringify(get().chats) }));
}

// --- the computer and its languages ---

let bound = false;

function bind() {
  if (bound) return;
  bound = true;
  void onEvent("mt", (e) => {
    const now = get().downloading;
    if (e.type === "download" && now?.from === e.from && now.to === e.to) set({ received: e.received, total: e.total });
  });
  // Translations of messages that are gone, or of an account that was left, do not stay.
  void onEvent("message_deleted", (e) => forget(e.message_id));
  void onEvent("message", (e) => {
    if (e.message.deleted) forget(e.message.id);
  });
  void onEvent("conversations_reset", () => {
    leaveAccount();
    void loadTranslateChats();
  });
  void onEvent("logged_out", leaveAccount);
}

let loading: Promise<void> | null = null;

/** Asks what the computer can do and which languages it has. Never throws. */
export function loadTranslate(): Promise<void> {
  if (!TRANSLATE) return Promise.resolve();
  bind();
  return (loading ??= api
    .mtStatus()
    .then(
      (st) => set({ missing: st.missing, langs: Object.fromEntries(st.langs.map((l) => [l.code, l.on_disk])), loaded: true }),
      (e: unknown) => console.warn("translation", parseError(e).code),
    )
    .finally(() => {
      loading = null;
    }));
}

/** Asked once, where the first message may show it. */
export function ensureTranslate() {
  if (TRANSLATE && !get().loaded) void loadTranslate();
}

/** By message: the answer to whether a language was picked for it before, asked once. */
const remembered = new Map<string, { source: string; answer: Promise<void> }>();

/** Gives up a translation that is not finished. */
function drop(id: string) {
  const mine = tries.get(id);
  tries.delete(id);
  if (mine && get().translations[id]?.state === "working") quiet(api.mtCancel({ id: mine }));
}

function forget(id: string) {
  drop(id);
  queue.delete(id);
  remembered.delete(id);
  set((s) => (id in s.translations || id in s.judged ? { translations: without(s.translations, id), judged: without(s.judged, id) } : s));
}

function dropTranslations() {
  for (const id of [...tries.keys()]) drop(id);
  queue.clear();
  remembered.clear();
  set({ translations: {} });
}

/** Nothing of an account stays with the next one. */
export function leaveAccount() {
  account++;
  dropTranslations();
  gaveUp.clear();
  set(session());
}

export async function deleteLang(lang: string) {
  await api.mtDelete({ lang }).catch((e: unknown) => console.warn("translation", parseError(e).code));
  await loadTranslate();
}

export const stopLangDownload = () => quiet(api.mtDownloadStop());

/** The computer counts as not tested: the next translation tests it again. */
export function retrySpeed() {
  if (isTooSlow(get())) setPrefs({ speed: "" });
}

/** The user stopped it: nothing to say. */
const STOPPED = "";

let probing: Promise<string | null> | null = null;

/** Tests the computer, once. Null when it is fast enough, else what to say. */
function test(from: string, to: string): Promise<string | null> {
  if (get().prefs.speed === "ok") return Promise.resolve(null);
  set({ testing: true });
  return (probing ??= wholeOnScreen(() => api.mtProbe({ from, to }))
    .then(({ ok }) => {
      setPrefs({ speed: ok ? "ok" : slowHere() });
      return ok ? null : "translate.slow";
    })
    .finally(() => {
      probing = null;
      set({ testing: false });
    }));
}

let downloads: Promise<unknown> = Promise.resolve();

/** Sees to it that the languages are here and the computer was tested. Null when all is well, else
 *  the key of what went wrong, or STOPPED. */
async function prepare(wanted: () => boolean, from: string, to: string, download: boolean): Promise<string | null> {
  const { status } = await api.mtPair({ from, to });
  if (status === "unavailable") return "translate.failed";
  if (status === "download") {
    if (!download) return STOPPED;
    // One at a time: whoever comes second may find its language already here.
    const mine = downloads.then(() => (wanted() ? getLang(from, to) : STOPPED));
    downloads = mine.catch(() => undefined);
    const wrong = await mine;
    if (wrong !== null) return wrong;
  }
  return test(from, to);
}

async function getLang(from: string, to: string): Promise<string | null> {
  set({ downloading: { from, to }, received: 0, total: 0 });
  try {
    await api.mtDownload({ from, to });
    // Messages that waited for this language to be translated by themselves.
    gaveUp.clear();
    return null;
  } catch (e) {
    const { code } = parseError(e);
    return code === "cancelled" ? STOPPED : code === "no_space" ? "voiceText.noSpace" : "voiceText.downloadFailed";
  } finally {
    set({ downloading: null });
    await loadTranslate();
  }
}

// --- the language of a message ---

const judging = new Map<string, Promise<Judged | null>>();

function judge(t: Translatable): Promise<Judged | null> {
  const known = get().judged[t.id];
  if (known?.source === t.text) return Promise.resolve(known);
  // Asked again before the answer is there: the same answer.
  const own = ownLangs(get()).join(" ");
  const key = JSON.stringify([t.id, t.text, own]);
  let answer = judging.get(key);
  if (!answer) {
    answer = askLanguage(t, own).finally(() => judging.delete(key));
    judging.set(key, answer);
  }
  return answer;
}

const ranges = (mentions: Mention[]) => mentions.map((m): TextRange => [m.start, m.length]);

async function askLanguage(t: Translatable, own: string): Promise<Judged | null> {
  const to = targetOf(get());
  if (!to) return null;
  try {
    const { offer, guess } = await api.mtDetect({ text: t.text, mentions: ranges(t.mentions), before: before(t), own: own.split(" "), to });
    const judged = { source: t.text, offer, guess };
    // Not when the languages were changed meanwhile.
    if (ownLangs(get()).join(" ") === own) set((s) => ({ judged: { ...s.judged, [t.id]: judged } }));
    return judged;
  } catch (e) {
    console.warn("translation", parseError(e).code);
    return null;
  }
}

/** The two texts the same person sent before this one, newest first: a short message is judged
 *  together with them. */
function before(t: Translatable): string[] {
  const { messages, convMessages } = getApp();
  const ids = convMessages[t.chat]?.ids ?? [];
  const sender = messages[t.id]?.sender_account_id;
  const out: string[] = [];
  let at = ids.lastIndexOf(t.id);
  for (let n = 0; at > 0 && n < 20 && out.length < 2; n++) {
    const m = messages[ids[--at]];
    const text = m?.sender_account_id === sender ? translatableOf(m)?.text : undefined;
    if (text) out.push(text);
  }
  return out;
}

/** Brings back the translation into a language that was picked for this text before the app was
 *  started: it has its button again, and is shown where messages are translated by themselves. */
function remember(t: Translatable, auto: () => boolean): Promise<void> {
  const known = remembered.get(t.id);
  if (known?.source === t.text) return known.answer;
  const mine = account;
  const answer: Promise<void> = api.translationGet({ message_id: t.id, source: t.text }).then(
    (kept) => {
      // Not when the user asked for something else meanwhile.
      if (!kept?.picked || mine !== account || remembered.get(t.id)?.answer !== answer || gaveUp.has(t.id) || translationOf(get(), t)) return;
      const alone = auto();
      put(t.id, finished(t, kept, { shown: alone, alone }));
    },
    () => undefined,
  );
  remembered.set(t.id, { source: t.text, answer });
  return answer;
}

/** A text came on screen, or the settings changed while it is there: finds out its language, and
 *  translates it if that is to happen by itself. */
export async function look(t: Translatable) {
  if (!isCapable(get())) return;
  const lang = (await judge(t))?.offer;
  const auto = () => !!lang && ruleOf(get(), t.chat, lang) === "auto";
  await remember(t, auto);
  const s = get();
  if (!lang || !auto() || gaveUp.has(t.id) || translationOf(s, t)) return;
  queue.set(t.id, { t, lang });
  void run();
}

/** A text left the screen: it is not translated by itself any more. */
export const leave = (id: string) => void queue.delete(id);

// --- translations ---

function put(id: string, t: Translation | null) {
  set((s) => ({ translations: t ? { ...s.translations, [id]: t } : without(s.translations, id) }));
}

const made = (t: Translatable, state: Translation["state"], from: string, to: string, more: Partial<Translation> = {}): Translation => ({
  state,
  source: t.text,
  from,
  to,
  picked: false,
  text: "",
  mentions: [],
  numbersDiffer: false,
  shown: false,
  alone: false,
  ...more,
});

const finished = (t: Translatable, kept: KeptTranslation, more: Partial<Translation>): Translation =>
  made(t, "done", kept.from, kept.to, {
    picked: !!kept.picked,
    text: kept.text,
    numbersDiffer: kept.numbers_differ,
    mentions: t.mentions.flatMap((m, i) => {
      const at = kept.mentions[i];
      return at?.[1] ? [{ account_id: m.account_id, start: at[0], length: at[1] }] : [];
    }),
    ...more,
  });

/** Ends what is going on with a text. */
function stop(t: Translatable) {
  const was = translationOf(get(), t)?.state;
  drop(t.id);
  put(t.id, null);
  // Another message may wait for the same language.
  if (was === "loading" && !Object.values(get().translations).some((o) => o.state === "loading")) stopLangDownload();
}

/** The button or the menu: translates, goes back to the original, or stops what is going on. */
export async function toggle(t: Translatable) {
  const now = translationOf(get(), t);
  if (now?.state === "failed" && now.picked) return pick(t, now.to);
  if (!now || now.state === "failed") return request(t);
  if (now.state === "done") return put(t.id, { ...now, shown: !now.shown });
  stop(t);
}

/** The user wants this text translated now, whatever the rules say. */
export async function ask(t: Translatable) {
  const now = translationOf(get(), t);
  if (!now || now.state === "failed") return request(t);
  if (now.state === "done" && !now.shown) put(t.id, { ...now, shown: true });
}

/** The user wants this one text in the language `to`, whatever language it is in. The default and
 *  what happens with other messages stay as they are. */
export async function pick(t: Translatable, to: string) {
  const s = get();
  if (!isCapable(s) || !(to in s.langs)) return;
  setPrefs({ recent: [to, ...s.prefs.recent.filter((l) => l !== to)].slice(0, 3) });
  const now = translationOf(s, t);
  if (now?.to === to && now.state === "done" && now.picked) return put(t.id, { ...now, shown: true });
  if (now?.state === "loading" || now?.state === "working") stop(t);
  // Not by itself at the same time.
  queue.delete(t.id);
  gaveUp.add(t.id);
  let from: string | null;
  try {
    const { offer, guess } = await api.mtDetect({ text: t.text, mentions: ranges(t.mentions), before: before(t), own: [], to, picked: true });
    from = offer ?? guess;
  } catch (e) {
    console.warn("translation", parseError(e).code);
    return put(t.id, made(t, "failed", "", to, { picked: true, note: "translate.failed" }));
  }
  if (!from) return put(t.id, made(t, "failed", "", to, { picked: true, note: "translate.unknown" }));
  await translate(t, from, to, { picked: true });
}

async function request(t: Translatable) {
  const to = targetOf(get());
  if (!to || !isAble(get())) return;
  // Not by itself at the same time.
  queue.delete(t.id);
  gaveUp.add(t.id);
  const judged = await judge(t);
  const from = judged?.offer ?? judged?.guess;
  if (!from) return put(t.id, made(t, "failed", "", to, { note: judged ? "translate.unknown" : "translate.failed" }));
  if (await translate(t, from, to)) maybeAsk(t.chat, from);
}

/** After the first translation from a language, once: whether to do that always. */
function maybeAsk(chat: string, lang: string) {
  const s = get();
  if (s.prefs.asked.includes(lang) || ruleOf(s, chat, lang) !== "offer") return;
  set({ questions: { ...s.questions, [chat]: lang } });
  setPrefs({ asked: [...s.prefs.asked, lang] });
}

/** True when the translation is there. */
async function translate(t: Translatable, from: string, to: string, how: { alone?: boolean; picked?: boolean } = {}): Promise<boolean> {
  const { alone = false, picked = false } = how;
  const mine = `${t.id}#${++tried}`;
  drop(t.id);
  tries.set(t.id, mine);
  // Of what was started here, not of a later try with the same message.
  const wanted = () => tries.get(t.id) === mine;
  const fail = (note: string) => {
    if (!wanted()) return false;
    tries.delete(t.id);
    if (alone) gaveUp.add(t.id);
    put(t.id, alone || note === STOPPED ? null : made(t, "failed", from, to, { picked, note }));
    return false;
  };
  put(t.id, made(t, alone ? "working" : "loading", from, to, { alone, picked }));
  try {
    let kept: KeptTranslation | null = await api.translationGet({ message_id: t.id, source: t.text, to }).catch(() => null);
    if (!wanted()) return false;
    if (!kept) {
      const wrong = await prepare(wanted, from, to, !alone);
      if (wrong !== null) return fail(wrong);
      if (!wanted()) return false;
      put(t.id, made(t, "working", from, to, { alone, picked }));
      const text = await api.mtTranslate({ id: mine, from, to, text: t.text, mentions: ranges(t.mentions) });
      // The message was deleted meanwhile, or this was stopped.
      if (!wanted()) return false;
      kept = { ...text, from, to, picked };
      quiet(api.translationSet({ message_id: t.id, source: t.text, translation: kept }));
    } else if (picked && !kept.picked) {
      // Made before as the default one; from now on it is this message's own.
      kept = { ...kept, picked };
      quiet(api.translationSet({ message_id: t.id, source: t.text, translation: kept }));
    }
    tries.delete(t.id);
    // By itself: unless that was turned off in the meantime.
    put(t.id, finished(t, kept, { shown: !alone || ruleOf(get(), t.chat, from) === "auto", alone }));
    if (alone && t.at >= (get().alone[t.chat]?.at ?? 0)) set((s) => ({ alone: { ...s.alone, [t.chat]: { at: t.at, lang: from } } }));
    return true;
  } catch (e) {
    const { code } = parseError(e);
    console.warn("translation", code);
    return fail(code === "cancelled" ? STOPPED : code === "too_long" ? "translate.tooLong" : "translate.failed");
  }
}

/** One after the other, the newest message first. */
async function run() {
  if (running) return;
  running = true;
  try {
    while (queue.size && isAble(get())) {
      const { t, lang } = [...queue.values()].reduce((a, b) => (b.t.at > a.t.at ? b : a));
      queue.delete(t.id);
      const s = get();
      const to = targetOf(s);
      if (to && !translationOf(s, t) && !gaveUp.has(t.id) && ruleOf(s, t.chat, lang) === "auto") await translate(t, lang, to, { alone: true });
    }
  } finally {
    running = false;
  }
}
