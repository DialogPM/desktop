// In-memory implementation of the `backend` API and events, used in the browser
// and when VITE_MOCK=1. It simulates latency, delivery/read receipts, typing and replies.

import { isCovered } from "../spoiler";
import { BRAND_NAME } from "../../brand";
import type { Backend, EventName, Unlisten } from "../api";
import type { EventPayloads, GroupCallInfo } from "../backend";
import type {
  GuardSettings,
  HiddenClosePolicy,
  KtAlert,
  Alias,
  AliasList,
  AccountInfo,
  Attachment,
  BotInfo,
  BotSubscriber,
  OwnedBot,
  Prompt,
  CallSettings,
  AutoAnswer,
  CallLogEntry,
  MediaRetention,
  MediaSettings,
  ChatFolder,
  ChatFolders,
  NotificationProfile,
  NotificationProfiles,
  DefaultDisappearing,
  ConnectionState,
  Contact,
  Conversation,
  FoundAccount,
  GroupInfo,
  Message,
  MessageStatus,
  ProfileCard,
  ScheduledMessage,
  SystemEvent,
  ProxySettings,
} from "../types";
import { buildDb, DEFAULT_SERVER, formatNumber, ME_ID, MY_NUMBER, newId, preview, type DirectoryEntry, type MockDb } from "./data";
import { photo, WORDS } from "./media";
import { isVideoNote } from "../messageText";
import { SAMPLE_VIDEO } from "./sampleVideo";
import { discriminatorValid } from "../username";
import { mergeMediaSettings } from "../mediaSettingsRules";
import { createAssistantMock } from "./assistant";
import { createSessionsMock } from "./sessions";
import { translateMock } from "./translate";
import { voiceTextMock } from "./voiceText";
import { createStoriesMock } from "./stories";

const SESSION_KEY = "chatapp.mock.session";

// ---------------------------------------------------------------------------
// event bus
// ---------------------------------------------------------------------------

type Handler = (payload: unknown) => void;
const listeners = new Map<string, Set<Handler>>();

export function mockOn<K extends EventName>(event: K, handler: (p: EventPayloads[K]) => void): Unlisten {
  const set = listeners.get(event) ?? new Set<Handler>();
  // Wrap so that subscribing the same function twice yields two independent subscriptions
  // (like Tauri's listen), otherwise an early unsubscribe would remove both.
  const wrapped: Handler = (p) => handler(p as EventPayloads[K]);
  set.add(wrapped);
  listeners.set(event, set);
  return () => set.delete(wrapped);
}

function emit<K extends EventName>(event: K, payload: EventPayloads[K]) {
  // Deliver asynchronously, like real Tauri events. Clone to avoid shared mutation.
  const copy = structuredClone(payload);
  setTimeout(() => listeners.get(event)?.forEach((h) => h(copy)), 0);
}

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const latency = () => sleep(80 + Math.random() * 120);
const fail = (code: string, message: string): never => {
  throw `${code}: ${message}`;
};
const clone = <T>(v: T): T => structuredClone(v);

let db: MockDb | null = null;
let connection: ConnectionState = "offline";
let mockProxy: ProxySettings = { supported: true, enabled: false, host: "", port: 0, username: "", has_password: false, broken: false };
let loggedIn = readSession();
let timers: number[] = [];
let mockTemporary = false;
/** Earlier versions of edited messages (see getEditHistory). */
const editHistory: Record<string, { text: string; at: number }[]> = {};

/** Key transparency alerts of the preview: "?kt=<kind>" (see KtAlert), or "?kt=false-fork". */
let ktAlerts: KtAlert[] | null = null;

function ktScenario(): string | null {
  try {
    return new URLSearchParams(window.location.search).get("kt");
  } catch {
    return null;
  }
}

function mockKtAlerts(): KtAlert[] {
  if (ktAlerts) return ktAlerts;
  const scenario = ktScenario();
  if (!scenario) return (ktAlerts = []);
  const kind = (scenario === "false-fork" ? "fork" : scenario) as KtAlert["kind"];
  const named = kind === "split_view" || kind === "key_mismatch";
  const head = (tree_size: number) => ({ tree_size, root_hash: "", timestamp: 0, signature: "" });
  ktAlerts = [
    {
      kind,
      account_id: named ? ([...data().contacts.keys()][0] ?? null) : null,
      detail: "",
      at: Date.now() - 3 * 3600_000,
      evidence: kind === "fork" || kind === "split_view" ? { ours: head(127), theirs: head(132) } : undefined,
    },
  ];
  return ktAlerts;
}

function readSession(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get("mock") === "fresh") localStorage.removeItem(SESSION_KEY);
    if (params.get("mock") === "ready") localStorage.setItem(SESSION_KEY, "1");
    return localStorage.getItem(SESSION_KEY) === "1";
  } catch {
    return false;
  }
}

function writeSession(v: boolean) {
  loggedIn = v;
  try {
    if (v) localStorage.setItem(SESSION_KEY, "1");
    else localStorage.removeItem(SESSION_KEY);
  } catch {
    /* ignore */
  }
}

function data(): MockDb {
  if (!loggedIn) fail("unauthorized", "Not logged in");
  if (!db) {
    db = buildDb();
    startSession();
  }
  return db;
}

function account(): AccountInfo {
  return data().details.account;
}

function mockCallSettings(): CallSettings {
  const fallback: CallSettings = { allow_calls: true, relay_only: false, low_data: "mobile", calls_from: "everyone", relay_policy: "user" };
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem("mock.callSettings") ?? "{}") as Partial<CallSettings>) };
  } catch {
    return fallback;
  }
}

function mockAutoAnswer(): AutoAnswer {
  const fallback: AutoAnswer = { enabled: false, who: "listed", video: true, accounts: [] };
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem("mock.autoAnswer") ?? "{}") as Partial<AutoAnswer>) };
  } catch {
    return fallback;
  }
}

const MOCK_MEDIA_SETTINGS: MediaSettings = {
  high_quality: false,
  auto_download: {
    photos: { wifi: true, cellular: true },
    videos: { wifi: false, cellular: false },
    voice: { wifi: true, cellular: true },
    files: { wifi: false, cellular: false },
  },
  metered: false,
};

function mockMediaSettings(): MediaSettings {
  try {
    return { ...MOCK_MEDIA_SETTINGS, ...(JSON.parse(localStorage.getItem("mock.mediaSettings") ?? "{}") as Partial<MediaSettings>) };
  } catch {
    return MOCK_MEDIA_SETTINGS;
  }
}

function mockMediaRetention(): MediaRetention {
  const days = Number(localStorage.getItem("mock.mediaRetention") ?? 30);
  let last_check = null;
  try {
    last_check = JSON.parse(localStorage.getItem("mock.mediaCheck") ?? "null") as MediaRetention["last_check"];
  } catch {
    /* none */
  }
  return { days: [1, 7, 14, 30].includes(days) ? days : 30, options: [1, 7, 14, 30], max_days: 30, last_check };
}

const MOCK_TIMER_OPTIONS = [0, 600, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86400, 7 * 86400, 90 * 86400];

/** Notification profiles; the mock knows only the profile turned on by hand (no schedules). */
function mockProfiles(): NotificationProfiles {
  let profiles: NotificationProfile[] = [];
  let manual: { id: string | null; until: number } = { id: null, until: 0 };
  try {
    profiles = JSON.parse(localStorage.getItem("mock.profiles") ?? "[]") as NotificationProfile[];
    manual = JSON.parse(localStorage.getItem("mock.profileOn") ?? "null") ?? manual;
  } catch {
    /* none */
  }
  const on = manual.id && manual.until > Date.now() && profiles.some((p) => p.id === manual.id);
  return { profiles, active: on ? { id: manual.id!, until: manual.until, manual: true } : null, schedule_ends: {}, max: 10 };
}

function mockChatFolders(): ChatFolders {
  try {
    const saved = localStorage.getItem("mock.chatFolders");
    if (saved) return { folders: JSON.parse(saved) as ChatFolder[], max: 10, untouched: false };
  } catch {
    /* none */
  }
  // The starting folders of the core (engine/chat_folders.rs): Unread and Groups.
  const preset = (id: string, p: string): ChatFolder => ({
    id,
    name: "",
    preset: p,
    direct: p === "unread",
    groups: true,
    unread_only: p === "unread",
    muted: true,
    include: [],
    exclude: [],
  });
  return { folders: [preset("00000000-0000-4000-8000-0000000f0001", "unread"), preset("00000000-0000-4000-8000-0000000f0002", "groups")], max: 10, untouched: true };
}

function mockDefaultTimer(): DefaultDisappearing {
  const seconds = Number(localStorage.getItem("mock.defaultTimer") ?? 0);
  return { seconds: MOCK_TIMER_OPTIONS.includes(seconds) ? seconds : 0, options: MOCK_TIMER_OPTIONS };
}

function later(ms: number, fn: () => void) {
  timers.push(window.setTimeout(fn, ms));
}

function setConnection(s: ConnectionState) {
  connection = s;
  emit("connection", s);
}

function startSession() {
  setConnection("connecting");
  later(900, () => setConnection(navigator.onLine === false ? "offline" : "online"));
  // A first incoming message a little after start, then occasionally.
  later(15_000, () => simulateIncoming("conv-luca", "Are you coming tomorrow? 🚆"));
  // A notice from the server operator, to see how one arrives.
  later(25_000, () => {
    const d = data();
    if (d.notices.some((n) => n.id === 3)) return;
    const now = Date.now();
    const n = {
      id: 3,
      title: "Update required",
      body: `This version of ${BRAND_NAME} will stop working on the server next month.\nPlease update the app from Settings → About.`,
      created_at: now,
      received_at: now,
      read: false,
    };
    d.notices.unshift(n);
    emit("notice", clone(n));
    emit("notices_changed", { unread: d.notices.filter((x) => !x.read).length });
  });
  const loop = () => {
    later(75_000 + Math.random() * 60_000, () => {
      const pool = ["conv-hiking", "conv-maria", "conv-luca", "conv-family", "conv-ioana"];
      const lines = ["👍", "Ok!", "Call you later", "Look at this 😄", "Where are you?", "Great idea!"];
      simulateIncoming(pool[Math.floor(Math.random() * pool.length)], lines[Math.floor(Math.random() * lines.length)]);
      loop();
    });
  };
  loop();
}

if (typeof window !== "undefined") {
  window.addEventListener("offline", () => loggedIn && setConnection("offline"));
  window.addEventListener("online", () => {
    if (!loggedIn) return;
    setConnection("connecting");
    later(700, () => setConnection("online"));
  });
}

function conv(id: string): Conversation {
  return data().conversations.get(id) ?? fail("not_found", "Conversation not found");
}

function list(id: string): Message[] {
  return data().messages.get(id) ?? [];
}

/** Fingerprint in the mock's own contact link. */
const MOCK_KEY_FP = "bW9ja2tleWZpbmdlcnByaW";

function findMessage(id: string): Message {
  for (const msgs of data().messages.values()) {
    const m = msgs.find((x) => x.id === id);
    if (m) return m;
  }
  return fail("not_found", "Message not found");
}

function contactOf(id: string): Contact {
  return data().contacts.get(id) ?? fail("not_found", "Contact not found");
}

const USERNAME_RE = /^[a-z][a-z0-9_.]{2,31}$/;
/** Username aliases of the mock account (the demo message request came through the first). */
const MOCK_ALIAS_LIMIT = 3;
let myAliases: Alias[] = [{ alias: "dialog_app", name: "Dialog app support", created_at: Date.now() - 30 * 86_400_000 }];
/** A display name as the core cleans it: one space between words, at most 64 characters. */
const aliasName = (name?: string | null) => name?.trim().replace(/\s+/g, " ").slice(0, 64) || null;
const aliasList = (): AliasList => ({ aliases: clone(myAliases), limit: MOCK_ALIAS_LIMIT });

/** Mock username links: handle -> username (the real core encrypts the name, see username_link.rs). */
const usernameLinks = new Map<string, string>();
let myUsernameLink: { handle: string; username: string } | null = null;
const usernameLinkUrl = (handle: string) => `chatapp://u?s=${encodeURIComponent(account().server_url)}#${handle}`;

/** Looks an account up in the mock server directory by number or username (like the core). */
function lookup(query: string): DirectoryEntry | null {
  const d = data();
  const q = query.trim();
  const digits = q.replace(/\D/g, "");
  if (/^[\d\s-]+$/.test(q)) {
    if (digits.length !== 16) return null;
    if (digits === account().number) {
      return { account_id: ME_ID, number: digits, username: d.details.username, profile_name: d.profile.name, avatar_path: d.profile.avatar_path };
    }
    const known = d.directory.find((e) => e.number === digits);
    if (known) return known;
    // Any other number "exists" unless it starts with 0 or 1111 (same rule as addContactByNumber).
    if (digits.startsWith("0") || digits.startsWith("1111")) return null;
    const found: DirectoryEntry = { account_id: `acc-${digits.slice(-6)}`, number: digits, username: null, profile_name: null, avatar_path: null };
    d.directory.push(found);
    return found;
  }
  const u = q.replace(/^@/, "").toLowerCase();
  if (!USERNAME_RE.test(u)) return null;
  if (d.details.username === u || myAliases.some((a) => a.alias === u)) {
    return { account_id: ME_ID, number: account().number, username: u, profile_name: d.profile.name, avatar_path: d.profile.avatar_path };
  }
  return d.directory.find((e) => e.username === u) ?? null;
}

// ---------------------------------------------------------------------------
// bots (the real ones: crates/chat-core/src/engine/bots.rs)
// ---------------------------------------------------------------------------

interface MockBot {
  bot: OwnedBot;
  subs: BotSubscriber[];
  /** Our own chat with it. */
  state: BotInfo["state"];
  mine: boolean;
  deleted: boolean;
}

const mockToken = () => {
  const c = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz0123456789_-";
  return Array.from({ length: 43 }, () => c[Math.floor(Math.random() * c.length)]).join("");
};
const mockChatId = () => Array.from({ length: 32 }, () => "0123456789abcdef"[Math.floor(Math.random() * 16)]).join("");

const mockBots = new Map<string, MockBot>(
  (
    [
      {
        bot: { id: "bot-alerte", username: "alerte_server_bot", name: "Alerte server", about: "Îți scrie când un server nu răspunde sau rămâne fără spațiu.", commands: [], created_at: Date.now() - 20 * 86_400_000, disabled: false, subscribers: 1, token: mockToken() },
        subs: [{ chat_id: mockChatId(), since: Date.now() - 13 * 86_400_000, mine: false }],
        state: "none",
        mine: true,
        deleted: false,
      },
      {
        bot: { id: "bot-comenzi", username: "comenzi_fv_bot", name: "Comenzi magazin", about: "Anunță fiecare comandă nouă de pe site.", commands: [], created_at: Date.now() - 50 * 86_400_000, disabled: false, subscribers: 2, token: null },
        subs: [
          { chat_id: mockChatId(), since: Date.now() - 53 * 86_400_000, mine: false },
          { chat_id: mockChatId(), since: Date.now() - 53 * 86_400_000, mine: false },
        ],
        state: "none",
        mine: true,
        deleted: false,
      },
      {
        bot: {
          id: "bot-meteo",
          username: "meteo_bot",
          name: "Meteo",
          about: "Prognoza zilei și avertizări de vreme rea.",
          commands: [
            { command: "azi", description: "Prognoza pentru azi" },
            { command: "maine", description: "Prognoza pentru mâine" },
            { command: "avertizari", description: "Avertizări în vigoare" },
            { command: "oras", description: "Schimbă orașul" },
          ],
          created_at: Date.now() - 90 * 86_400_000,
          disabled: false,
          subscribers: 0,
          token: null,
        },
        subs: [],
        state: "none",
        mine: false,
        deleted: false,
      },
    ] satisfies MockBot[]
  ).map((b) => [b.bot.id, b]),
);

function mockBot(id: string): MockBot {
  return mockBots.get(id) ?? fail("not_found", "this bot no longer exists");
}

function ownBot(id: string): MockBot {
  const b = mockBot(id);
  return b.mine ? b : fail("not_found", "this bot no longer exists");
}

function botInfo(b: MockBot): BotInfo {
  const { id, username, name, about, commands } = b.bot;
  return { id, username, name, about, commands: clone(commands), state: b.state, mine: b.mine, deleted: b.deleted };
}

/** The conversation with a bot, created when missing. */
function botConversation(b: MockBot): Conversation {
  const d = data();
  let c = [...d.conversations.values()].find((x) => x.peer_account_id === b.bot.id);
  if (!c) {
    c = {
      id: `conv-${b.bot.id}`,
      kind: "direct",
      title: b.bot.name,
      avatar_path: null,
      peer_account_id: b.bot.id,
      peer_number: null,
      group_id: null,
      member_count: null,
      is_admin: false,
      left: false,
      last_message: null,
      unread_count: 0,
      unread_mentions: 0,
      muted_until: null,
      archived: false,
      pinned: false,
      disappearing_seconds: 0,
      screenshot_notices: true,
      blocked: false,
      draft: null,
      updated_at: Date.now(),
      accepted: true,
      peer_is_contact: false,
    };
    d.conversations.set(c.id, c);
    d.messages.set(c.id, []);
  }
  c.title = b.bot.name;
  c.bot = botInfo(b);
  emit("conversation_updated", clone(c));
  return c;
}

function botSays(b: MockBot, text: string, isNew = true, extra: Partial<Message> = {}) {
  const c = botConversation(b);
  const from = { account_id: b.bot.id, display_name: b.bot.name } as Contact;
  const m = { ...incoming(c.id, from, text), ...extra };
  addMessage(m, isNew);
}

/** A picture as a bot sends it (shown like any image attachment). */
function botPhoto(seed: number): Partial<Message> {
  return {
    kind: "image",
    attachments: [
      { id: newId("att"), mime: "image/jpeg", file_name: "photo", size: 180_000, width: 960, height: 640, duration_ms: null, waveform: null, thumbnail: null, local_path: photo(seed), download_state: "done", progress: null },
    ],
  };
}

function botNote(b: MockBot, type: string) {
  const c = botConversation(b);
  const now = Date.now();
  const m = incoming(c.id, { account_id: "", display_name: "" } as Contact, "");
  addMessage({ ...m, kind: "system", text: null, sender_account_id: "", sender_name: "", system: { type, actor_name: null, target_names: [], value: null } as SystemEvent, sent_at: now, received_at: now });
}

const BOT_ANSWERS: Record<string, string> = {
  start: "*Salut!*\nDe acum primești aici prognoza și avertizările. Scrie / ca să vezi comenzile.",
  azi: "*Azi, București*\nSoare cu nori trecători, 14° / 6°. Vânt slab din nord-vest.",
  maine: "*Mâine, București*\nPloaie după-amiază, 11° / 5°. Ia o umbrelă.",
  avertizari: "Nicio avertizare în vigoare pentru zona ta.",
  oras: "Trimite-mi numele orașului.",
};

/** The preview starts with one bot already in the chat list, so a bot row can be seen at once. */
let botChatSeeded = false;
function seedBotChat() {
  if (botChatSeeded) return;
  botChatSeeded = true;
  const b = mockBot("bot-meteo");
  b.state = "active";
  botNote(b, "bot_started");
  botSays(b, "*Cod galben de vânt*\nValabil azi, 14:00 – 22:00.", true, { ...botPhoto(3), buttons: [[{ text: "Am văzut", data: "ok" }, { text: "Detalii", url: "https://example.org/avertizari" }]] });
}

/** The preview starts with an agent that asked a few structured questions (features/prompts). */
let agentChatSeeding: Promise<void> | null = null;
const AGENT_ID = "acc-agent";
/**
 * Every caller waits for the same seeding: two list requests at once (start of the session and
 * the reload after the history sync) used to get a list without the agent from the second one,
 * which then overwrote the first and the row came back only with the next update.
 */
function seedAgentChat(): Promise<void> {
  return (agentChatSeeding ??= seedAgentChatOnce());
}
async function seedAgentChatOnce() {
  const agent = ensureContact({ account_id: AGENT_ID, number: "7300118245509316", username: "plati_agent", profile_name: "Agent plăți", avatar_path: null });
  const c = await mockBackend.openDirectConversation({ account_id: AGENT_ID });
  seedAgentSessions(c, agent);
  // The agent announced its "/" commands (features/agent).
  conv(c.id).commands = AGENT_COMMANDS;
  const ask = (minutesAgo: number, p: Omit<Prompt, "state" | "answer" | "allow_text" | "expires_at"> & Partial<Prompt>, isNew = false) => {
    const prompt: Prompt = { allow_text: false, expires_at: null, state: "open", answer: null, ...p };
    const at = Date.now() - minutesAgo * 60_000;
    addMessage({ ...incoming(c.id, agent, prompt.text), sent_at: at, received_at: at, prompt }, isNew);
  };
  ask(190, { kind: "confirm", text: "Trimit raportul lunar către contabilitate?", options: [{ id: "approve", label: "" }, { id: "deny", label: "" }], state: "answered", answer: { options: ["approve"], text: null, at: Date.now() - 185 * 60_000 } });
  ask(120, { kind: "confirm", text: "Repornesc serverul de facturare acum?", options: [{ id: "approve", label: "" }, { id: "deny", label: "" }], state: "expired", expires_at: Date.now() - 110 * 60_000 });
  ask(60, { kind: "single", text: "Din ce cont plătesc chiria?", options: [{ id: "ron", label: "Cont curent RON" }, { id: "eur", label: "Cont EUR" }, { id: "card", label: "Card de credit" }], state: "cancelled" });
  ask(12, { kind: "multi", text: "Ce facturi plătesc azi?", options: [{ id: "f1", label: "Electrica · 312,40 lei" }, { id: "f2", label: "Digi · 89,00 lei" }, { id: "f3", label: "Apa Nova · 147,15 lei" }], allow_text: true });
  ask(1, { kind: "confirm", text: "Aprobi plata facturii 1042 către Studio Lumen?\n200,00 lei din contul curent.", options: [{ id: "approve", label: "Plătește" }, { id: "deny", label: "Nu plăti" }], expires_at: Date.now() + 14 * 60_000 }, true);
}

/**
 * The agent's conversation has sessions on (features/sessions): an earlier conversation from
 * before sessions, then sessions spread over the last weeks (one pinned, one with an unread
 * answer); the structured requests above land in today's session, the current one.
 */
function seedAgentSessions(c: Conversation, agent: Contact) {
  const DAY = 86_400_000;
  const at = (daysAgo: number, hour: number, minute = 0) => {
    const d = new Date(Date.now() - daysAgo * DAY);
    d.setHours(hour, minute, 0, 0);
    return d.getTime();
  };
  const say = (outgoing: boolean, text: string, when: number, sessionId: string | null, isNew = false) => {
    const m: Message = { ...incoming(c.id, agent, text), sent_at: when, received_at: when, session_id: sessionId };
    if (outgoing) Object.assign(m, { outgoing: true, sender_account_id: ME_ID, sender_name: "You", status: "read" });
    addMessage(m, isNew);
  };
  // Before sessions: one continuous chat.
  say(true, "Salut! Poți să-mi urmărești facturile lunare?", at(44, 10, 12), null);
  say(false, "Sigur. Îți scriu aici când apare o factură nouă și îți cer aprobarea înainte să plătesc ceva.", at(44, 10, 13), null);
  // `c` is a copy (openDirectConversation returns clones): the stored conversation is changed.
  sessionsMock.seedEnable(conv(c.id), at(40, 9));
  const session = (title: string, daysAgo: number, hour: number, lines: [boolean, string][], opts: { pinned?: boolean; unreadLast?: boolean } = {}) => {
    const id = sessionsMock.seed(c.id, { title, title_source: "auto", pinned: !!opts.pinned, created_at: at(daysAgo, hour) });
    lines.forEach(([out, text], i) => say(out, text, at(daysAgo, hour, i * 2), id, !!opts.unreadLast && i === lines.length - 1 && !out));
    return id;
  };
  session("Declarația unică 2025", 36, 18, [
    [true, "Ce termen are declarația unică anul acesta?"],
    [false, "25 mai. Pot pregăti formularul cu veniturile din chirie și ți-l trimit să-l verifici."],
  ]);
  session("Buget vacanță Grecia", 12, 21, [
    [true, "Cât am cheltuit pe cazare în vacanța din Grecia?"],
    [false, "1.840 lei pe cazare, din cardul de credit, în trei plăți."],
  ]);
  session("Abonamente de anulat", 4, 17, [
    [true, "Ce abonamente plătesc lunar și nu le-am mai folosit?"],
    [false, "Trei: HBO Max (40 lei), revista Dilema (25 lei) și sala de la birou (180 lei)."],
    [true, "Anulează-le pe primele două."],
    [false, "Gata, le-am anulat. Sala rămâne activă."],
  ], { pinned: true });
  session("Raport lunar contabilitate", 1, 16, [
    [true, "Pregătește raportul lunar pentru contabilitate."],
    [false, "Gata: 14 facturi, 6.312,40 lei în total. Ți-l trimit spre aprobare mâine dimineață."],
  ], { unreadLast: true });
  // Today's session, current: the structured requests (seedAgentChat) are added to it.
  const today = sessionsMock.seed(c.id, { title: "Plăți facturi luna aceasta", title_source: "auto", created_at: Date.now() - 200 * 60_000 });
  say(true, "Plătește facturile de utilități de luna aceasta.", Date.now() - 200 * 60_000, today);
}

/** The demo agent's "/" commands (features/agent). */
const AGENT_COMMANDS = [
  { command: "stop", description: "Oprește ce face agentul acum" },
  { command: "status", description: "Ce face agentul și în ce sesiune" },
  { command: "new", description: "Despre sesiunile noi: încep fără memoria celorlalte" },
];

/** A task the demo agent is working on: its timers, so Stop can cancel them. */
interface AgentRun {
  timers: number[];
  sessionId: string | null;
  status: string;
}
const agentRuns = new Map<string, AgentRun>();
let agentRunCount = 0;

function agentSays(convId: string, text: string, sessionId: string | null, extra: Partial<Message> = {}) {
  const agent = data().contacts.get(AGENT_ID);
  if (!agent) return;
  addMessage({ ...incoming(convId, agent, text), session_id: sessionId, ...extra }, true);
}

/** Ends the running task (Stop, /stop): typing off, "Oprit." in the session it worked in. */
function agentStopRun(convId: string, answer = true): boolean {
  const run = agentRuns.get(convId);
  const agent = data().contacts.get(AGENT_ID);
  if (!run || !agent) return false;
  run.timers.forEach((id) => window.clearTimeout(id));
  agentRuns.delete(convId);
  typing(convId, agent, false);
  if (answer) agentSays(convId, "Oprit.", run.sessionId);
  return true;
}

/**
 * The demo agent works like a real one: its status changes a few times while it "works"
 * (typing with a status), then it answers, every other time after asking for a permission with
 * "Always approve". Everything lands in the session the user wrote in.
 */
function agentReply(m: Message) {
  if (m.kind !== "text" || !m.text?.trim()) return;
  const agent = data().contacts.get(AGENT_ID);
  if (!agent) return;
  const convId = m.conversation_id;
  const sessionId = m.session_id ?? null;
  const cmd = /^\/([a-z0-9_]+)\s*$/.exec(m.text.trim())?.[1];
  if (cmd === "stop") {
    if (!agentStopRun(convId)) later(400, () => agentSays(convId, "Nu lucram la nimic.", sessionId));
    return;
  }
  if (cmd === "status") {
    const run = agentRuns.get(convId);
    later(400, () => agentSays(convId, run ? `Lucrez: ${run.status}` : "Nu lucrez la nimic acum. Scrie-mi ce să fac.", sessionId));
    return;
  }
  if (cmd === "new") {
    later(400, () => agentSays(convId, "O sesiune nouă începe curat: nu știu nimic din celelalte sesiuni.", sessionId));
    return;
  }
  // A new task while one runs: the old one is dropped (a real agent would queue it).
  agentStopRun(convId, false);
  const run: AgentRun = { timers: [], sessionId, status: "" };
  agentRuns.set(convId, run);
  const at = (ms: number, fn: () => void) => run.timers.push(window.setTimeout(fn, ms));
  const work = (status: string) => {
    run.status = status;
    typing(convId, agent, true, status);
  };
  const steps = ["Citesc facturile…", "Bash: verific soldul", "Bash: verific soldul", "Edit: raport-plati.md"];
  steps.forEach((st, i) => at(600 + i * 1800, () => work(st)));
  const ask = agentRunCount++ % 2 === 0;
  at(600 + steps.length * 1800, () => {
    agentRuns.delete(convId);
    typing(convId, agent, false);
    if (ask) {
      const prompt: Prompt = {
        kind: "confirm",
        text: "Bash: plătesc factura Digi (89,00 lei) din contul curent?",
        options: [{ id: "approve", label: "" }, { id: "always", label: "" }, { id: "deny", label: "" }],
        allow_text: false,
        expires_at: Date.now() + 15 * 60_000,
        state: "open",
        answer: null,
      };
      agentSays(convId, prompt.text, sessionId, { prompt });
    } else {
      agentSays(convId, "Gata: soldul e 4.212,90 lei, iar raportul de plăți e actualizat.", sessionId);
    }
  });
}

function botAnswer(b: MockBot, text: string) {
  const cmd = /^\/([a-z0-9_]+)/.exec(text.trim())?.[1];
  const answer = cmd ? (BOT_ANSWERS[cmd] ?? `Nu cunosc comanda /${cmd}.`) : b.bot.commands.length ? `Am notat: „${text.trim()}”.` : null;
  if (!answer) return;
  const extra: Partial<Message> =
    cmd === "avertizari"
      ? { ...botPhoto(3), buttons: [[{ text: "Detalii", url: "https://example.org/avertizari" }]] }
      : cmd === "oras"
        ? { buttons: [[{ text: "București", data: "oras:bucuresti" }, { text: "Cluj", data: "oras:cluj" }], [{ text: "Alt oraș", data: "oras:alt" }]] }
        : {};
  later(700, () => b.state === "active" && !b.deleted && botSays(b, cmd === "avertizari" ? "*Cod galben de vânt*\nValabil azi, 14:00 – 22:00." : answer, true, extra));
}

/** Returns the contact for a directory entry, creating it when needed. */
function ensureContact(e: DirectoryEntry, name?: string): Contact {
  const d = data();
  const existing = d.contacts.get(e.account_id);
  if (existing) return existing;
  const local = name?.trim() || null;
  const c: Contact = {
    account_id: e.account_id,
    number: e.number,
    profile_name: e.profile_name,
    local_name: local,
    display_name: local ?? e.profile_name ?? formatNumber(e.number),
    about: null,
    avatar_path: e.avatar_path,
    phone: null,
    blocked: false,
    verified: false,
  };
  d.contacts.set(c.account_id, c);
  d.presence.set(c.account_id, { online: false, last_seen: Date.now() - 3_600_000 });
  if (!d.directory.some((x) => x.account_id === e.account_id)) d.directory.push(e);
  emit("contact_updated", clone(c));
  return c;
}

function refreshConversation(c: Conversation) {
  const msgs = list(c.id);
  const last = msgs[msgs.length - 1];
  c.last_message = last ? preview(last) : null;
  if (c.locked && c.last_message) c.last_message = { ...c.last_message, text: null, sender_name: null };
  if (last) c.updated_at = Math.max(c.updated_at, last.sent_at);
  sessionsMock.sync(c);
  emit("conversation_updated", clone(c));
}

/** One person's vote on a poll of the mock (replaces their earlier one; [] withdraws it). */
function mockVote(m: Message, accountId: string, name: string, chosen: string[]) {
  const p = m.poll;
  if (!p || p.closed) return;
  for (const o of p.options) {
    o.voters = o.voters.filter((v) => v.account_id !== accountId);
    if (chosen.includes(o.id)) o.voters.push({ account_id: accountId, name });
    o.votes = o.voters.length;
  }
  if (accountId === ME_ID) p.my_choice = chosen;
  p.voters = new Set(p.options.flatMap((o) => o.voters.map((v) => v.account_id))).size;
  emitMessage(m);
}

// --- live locations and map tiles (features/conversation/LiveLocation.tsx, maps.tsx) -------

function activeLiveLocations() {
  const out = [];
  for (const msgs of data().messages.values()) {
    for (const m of msgs) {
      const l = m.live_location;
      if (m.outgoing && !m.deleted && l?.active && l.until > Date.now()) {
        out.push({ message_id: m.id, conversation_id: m.conversation_id, conversation_name: conv(m.conversation_id).title, until: l.until, this_device: false });
      }
    }
  }
  return out;
}

let liveTicker = 0;
/** Incoming live locations of the preview move a little every 20 s. */
function startLiveTicker() {
  if (liveTicker || typeof window === "undefined") return;
  liveTicker = window.setInterval(() => {
    for (const msgs of data().messages.values()) {
      for (const m of msgs) {
        const l = m.live_location;
        if (!m.outgoing && l?.active && m.location) {
          if (l.until <= Date.now()) {
            m.live_location = { ...l, active: false, ended_at: l.until };
            m.location = null;
          } else {
            m.location = { ...m.location, lat: m.location.lat + 0.0006, lng: m.location.lng + 0.0004 };
            m.live_location = { ...l, updated_at: Date.now() };
          }
          emitMessage(m);
        }
      }
    }
  }, 20_000);
}

/** A tile of the preview: a plain grid (the preview never contacts a tile server). */
function mockTile(z: number, x: number, y: number): string {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d")!;
  g.fillStyle = (x + y) % 2 ? "#e8eef0" : "#edf2e8";
  g.fillRect(0, 0, 256, 256);
  g.strokeStyle = "rgba(120,120,120,.35)";
  g.strokeRect(0.5, 0.5, 255, 255);
  g.fillStyle = "rgba(90,90,90,.6)";
  g.font = "12px sans-serif";
  g.fillText(`${z}/${x}/${y}`, 8, 18);
  return c.toDataURL("image/png").split(",")[1];
}

function emitMessage(m: Message, isNew = false) {
  emit("message", { conversation_id: m.conversation_id, message: clone(m), is_new_incoming: isNew });
}

function addMessage(m: Message, isNew = false) {
  sessionsMock.assign(m, isNew);
  const msgs = list(m.conversation_id);
  msgs.push(m);
  msgs.sort((a, b) => a.sent_at - b.sent_at);
  emitMessage(m, isNew);
  const c = conv(m.conversation_id);
  if (isNew) c.unread_count += 1;
  if (c.archived && isNew && !(c.muted_until !== null)) c.archived = false;
  refreshConversation(c);
  sessionsMock.touched(c.id);
}

function setStatus(m: Message, status: MessageStatus) {
  const order: MessageStatus[] = ["pending", "sent", "delivered", "read"];
  if (m.status === "failed" && status !== "sent") return;
  if (order.indexOf(status) <= order.indexOf(m.status) && m.status !== "failed") return;
  m.status = status;
  emitMessage(m);
  const c = conv(m.conversation_id);
  if (c.last_message?.id === m.id) refreshConversation(c);
}

function typing(convId: string, who: Contact, on: boolean, status?: string) {
  emit("typing", { conversation_id: convId, account_id: who.account_id, sender_name: who.display_name, typing: on, ...(status !== undefined ? { status } : {}) });
}

function incoming(convId: string, from: Contact, text: string): Message {
  const now = Date.now();
  return {
    id: newId(),
    conversation_id: convId,
    sender_account_id: from.account_id,
    sender_name: from.display_name,
    outgoing: false,
    kind: "text",
    text,
    attachments: [],
    location: null,
    contacts: [],
    reply_to: null,
    reactions: [],
    status: "read",
    sent_at: now,
    received_at: now,
    edited_at: null,
    deleted: false,
    forwarded: false,
    expires_at: null,
    system: null,
    mentions: [],
    mentions_me: false,
    pinned_until: null,
    starred: false,
  };
}

function peersOf(c: Conversation): Contact[] {
  const d = data();
  if (c.kind === "direct") return c.peer_account_id ? [contactOf(c.peer_account_id)] : [];
  const g = d.groups.get(c.id);
  return (g?.members ?? []).filter((m) => !m.is_me).map((m) => d.contacts.get(m.account_id)).filter((x): x is Contact => !!x);
}

function simulateIncoming(convId: string, text: string) {
  if (!db || !loggedIn || connection !== "online") return;
  const c = db.conversations.get(convId);
  if (!c || c.blocked || c.left) return;
  const peers = peersOf(c);
  const who = peers[Math.floor(Math.random() * peers.length)];
  if (!who) return;
  typing(convId, who, true);
  later(2500, () => {
    typing(convId, who, false);
    const m = incoming(convId, who, text);
    addMessage(m, true);
    assistantMock.onIncoming(m);
  });
}

const REPLIES = ["Sounds good! 👍", "Haha 😄", "Ok, talk later", "Nice!", "Thanks!", "Perfect, see you there", "🙌"];

/** View-once media sent from here, by message id (the message itself carries no path). */
const viewOnceMedia = new Map<string, string>();

/** Seconds a view-once message may stay visible once opened (crates/chat-core view_once.rs). */
const VISIBLE_FOR_CHOICES = [5, 10, 30, 60, 300];

/** The message to quote is a view-once one (the core refuses quoting it). */
function reqQuotesViewOnce(id: string | undefined): boolean {
  if (!id) return false;
  try {
    return !!findMessage(id).view_once;
  } catch {
    return false;
  }
}

function simulateDelivery(m: Message) {
  const c = conv(m.conversation_id);
  later(350, () => setStatus(m, connection === "online" ? "sent" : "pending"));
  if (connection !== "online") return;
  later(1200, () => setStatus(m, "delivered"));
  const peers = peersOf(c);
  const presence = peers.map((p) => data().presence.get(p.account_id));
  if (presence.some((p) => p?.online)) {
    later(2600, () => setStatus(m, "read"));
    if (!c.blocked && Math.random() < 0.75) {
      const onlinePeers = peers.filter((_, i) => presence[i]?.online);
      const who = onlinePeers[Math.floor(Math.random() * onlinePeers.length)];
      later(3400, () => typing(c.id, who, true));
      later(6200, () => {
        typing(c.id, who, false);
        addMessage({ ...incoming(c.id, who, REPLIES[Math.floor(Math.random() * REPLIES.length)]), session_id: m.session_id ?? null }, true);
      });
    }
  }
}

function systemMessage(convId: string, system: SystemEvent): Message {
  const m = incoming(convId, { account_id: ME_ID, display_name: "You" } as Contact, "");
  return { ...m, kind: "system", text: null, system, outgoing: false };
}

function groupConv(id: string): { c: Conversation; g: GroupInfo } {
  const c = conv(id);
  const g = data().groups.get(id) ?? fail("not_found", "Group not found");
  return { c, g };
}

let mockGroupCall: GroupCallInfo | null = null;
let mockCallsSeenAt = 0;

/** Call entries of every chat, newest first, one row each (the mock does not group them). */
function mockCallRows(): CallLogEntry[] {
  const rows: CallLogEntry[] = [];
  for (const msgs of data().messages.values()) {
    for (const m of msgs) {
      if (m.system?.type !== "call" && m.system?.type !== "group_call") continue;
      let v: { status?: string; duration_ms?: number; video?: boolean; joined?: boolean } = {};
      try {
        v = JSON.parse(m.system.value ?? "{}");
      } catch {
        // Unreadable entry: an incoming call.
      }
      const c = data().conversations.get(m.conversation_id);
      const mine = m.system.actor_name === "You";
      const group = m.system.type === "group_call";
      const direction: CallLogEntry["direction"] = mine
        ? "outgoing"
        : group
          ? v.joined ? "incoming" : "missed"
          : v.status === "answered" ? "incoming" : v.status === "declined" ? "declined" : "missed";
      rows.push({
        id: m.id,
        message_ids: [m.id],
        conversation_id: m.conversation_id,
        group,
        peer_account_id: c?.peer_account_id ?? null,
        direction,
        status: v.status ?? "",
        video: !!v.video,
        at: m.sent_at,
        duration_ms: v.duration_ms ?? 0,
        count: 1,
        unseen: false,
      });
    }
  }
  return rows.sort((a, b) => b.at - a.at);
}

function emitGroup(c: Conversation, g: GroupInfo) {
  c.title = g.name;
  c.avatar_path = g.avatar_path;
  c.member_count = g.members.length;
  c.is_admin = g.my_role === "admin";
  emit("group_updated", clone(g));
  refreshConversation(c);
}

function requireAdmin(g: GroupInfo) {
  if (g.my_role !== "admin") fail("forbidden", "Only admins can do that");
}

function randomNumber(): string {
  let s = String(1 + Math.floor(Math.random() * 9));
  while (s.length < 16) s += Math.floor(Math.random() * 10);
  return s;
}

function validServerUrl(url: string) {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    return u;
  } catch {
    return fail("invalid_input", "Invalid server URL");
  }
}

// Accounts saved on this computer (the native shell keeps them in profiles.json).
const PROFILES_KEY = "chatapp-mock-profiles";
const MOCK_PROFILE_ID = "mock-me";
type MockProfile = ProfileCard & { hidden: boolean };

function readProfiles(): MockProfile[] {
  try {
    return JSON.parse(localStorage.getItem(PROFILES_KEY) ?? "[]") as MockProfile[];
  } catch {
    return [];
  }
}

function writeProfiles(list: MockProfile[]) {
  try {
    localStorage.setItem(PROFILES_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

function saveMockProfile() {
  const list = readProfiles().filter((p) => p.id !== MOCK_PROFILE_ID);
  const old = readProfiles().find((p) => p.id === MOCK_PROFILE_ID);
  list.push({
    id: MOCK_PROFILE_ID,
    label: old?.hidden ? null : (db?.profile.name ?? "Me"),
    last4: old?.hidden ? null : MY_NUMBER.slice(-4),
    server_host: old?.hidden ? null : new URL(DEFAULT_SERVER).host,
    last_used: Date.now(),
    hidden: old?.hidden ?? false,
  });
  writeProfiles(list);
}

function afterLogin() {
  saveMockProfile();
  writeSession(true);
  db = null;
  timers.forEach(clearTimeout);
  timers = [];
  data();
}

function historySync() {
  let records = 0;
  const step = () => {
    records += 40 + Math.floor(Math.random() * 60);
    const done = records > 400;
    emit("history_sync", { done, records });
    if (!done) later(500, step);
  };
  later(1200, step);
}

// ---------------------------------------------------------------------------
// the API
// ---------------------------------------------------------------------------

let linkCancelled = false;

/** Versions the mock server announces for the update prompt (off unless set in localStorage). */
function mockAnnouncedVersions(): { client_latest: string | null; client_min: string | null } {
  try {
    const v = JSON.parse(localStorage.getItem("chatapp-mock-update") ?? "{}") as { latest?: string; min?: string };
    return { client_latest: v.latest ?? null, client_min: v.min ?? null };
  } catch {
    return { client_latest: null, client_min: null };
  }
}

/** Sessions in direct conversations (mock/sessions.ts). */
const sessionsMock = createSessionsMock({ conv, list, emit, fail, latency, refresh: refreshConversation });

/** The virtual assistant (mock/assistant.ts). */
const assistantMock = createAssistantMock({
  emit,
  conv,
  list,
  addMessage,
  incoming,
  contactOf,
  typing,
  later,
  latency,
  sleep,
  fail,
  meId: ME_ID,
  profileName: () => data().profile.name || "Alex",
});

/** The device's guard in the mock (in memory only). */
const mockGuard: { duress: string | null; failed: number; settings: GuardSettings; hiddenClose: HiddenClosePolicy } = {
  duress: null,
  failed: 0,
  settings: { max_attempts: 0, wipe: "hidden", options: [0, 3, 5, 10, 20], duress_all: false },
  hiddenClose: "bg60",
};

/** The attachments of a message that are "on this device" (storage usage). */
const mockStored = (m: Message) => (m.deleted || m.view_once ? [] : m.attachments.filter((a) => a.local_path && a.download_state === "done"));
/** Index of its kind: photos, videos, voice, files. */
const mockStorageKind = (mime: string) => (mime.startsWith("image/") ? 0 : mime.startsWith("video/") ? 1 : mime.startsWith("audio/") ? 2 : 3);

const mockScheduled = new Map<string, { s: ScheduledMessage; message: Omit<Parameters<Backend["scheduleMessage"]>[0], "send_at"> }>();
const scheduledTimers = new Map<string, number>();

function scheduledIn(conversationId: string): ScheduledMessage[] {
  return [...mockScheduled.values()].map((e) => e.s).filter((s) => s.conversation_id === conversationId).sort((a, b) => a.send_at - b.send_at);
}

function armScheduled(id: string, fire: (id: string) => void) {
  window.clearTimeout(scheduledTimers.get(id));
  const e = mockScheduled.get(id);
  if (!e) return;
  scheduledTimers.set(id, window.setTimeout(() => fire(id), Math.min(Math.max(e.s.send_at - Date.now(), 0), 2_000_000_000)));
}

const mockBackup: import("../types").LocalBackupSettings = {
  folder: null,
  schedule: "off",
  keep: 2,
  include_media: true,
  purge_on_emergency: false,
  last_backup_at: null,
  last_file: null,
  last_size: null,
  last_error: null,
};

const localUi = new Map<string, string>();

const storiesMock = createStoriesMock({
  contacts: () => [...data().contacts.values()],
  send: async (accountId, text) => {
    const c = await mockBackend.openDirectConversation({ account_id: accountId });
    return mockBackend.sendMessage({ conversation_id: c.id, text });
  },
  emit,
  fail,
  latency,
});

export const mockBackend: Backend = {
  ...storiesMock,
  ...assistantMock.api,
  ...sessionsMock.api,
  ...voiceTextMock((e) => emit("asr", e)),
  ...translateMock((e) => emit("mt", e)),
  async getState() {
    await latency();
    return {
      status: loggedIn ? "ready" : "no_account",
      account: loggedIn ? account() : null,
      default_server_url: DEFAULT_SERVER,
      local_protected: true,
    };
  },
  async confirmMnemonicSaved() {
    await latency();
  },
  async listProfiles() {
    await latency();
    return readProfiles()
      .filter((p) => !p.hidden)
      .sort((a, b) => b.last_used - a.last_used)
      .map(({ hidden: _hidden, ...card }) => card);
  },
  async openProfile(req) {
    await sleep(500);
    if (!readProfiles().some((p) => p.id === req.id)) fail("not_found", "No such profile");
    if (req.password.length < 8) fail("invalid_password", "Wrong password");
    writeSession(true);
    saveMockProfile();
  },
  async openProfileByNumber(req) {
    await sleep(500);
    const found = req.number.replace(/\D/g, "") === MY_NUMBER && readProfiles().some((p) => p.id === MOCK_PROFILE_ID);
    if (!found || req.password.length < 8) fail("invalid_password", "Wrong account number or password");
    writeSession(true);
    saveMockProfile();
  },
  async closeProfile() {
    await latency();
    writeSession(false);
    timers.forEach(clearTimeout);
    timers = [];
    db = null;
    connection = "offline";
  },
  async forgetProfile(req) {
    await latency();
    writeProfiles(readProfiles().filter((p) => p.id !== req.id));
  },
  async switchProfile() {
    fail("password_required", "open this account with its password first");
  },
  async openProfileAuto() {
    fail("password_required", "this account asks for its password");
  },
  async autoOpenProfiles() {
    return { opened: false };
  },
  async checkRevoked() {
    return { wiped: [] };
  },
  async currentProfile() {
    const p = loggedIn ? readProfiles().find((x) => x.id === MOCK_PROFILE_ID) : undefined;
    return { registered: !!p, visible: p ? !p.hidden : true };
  },
  async proxyGet() {
    return { ...mockProxy };
  },
  async proxySet({ password, ...req }) {
    await latency();
    mockProxy = { ...mockProxy, ...req, has_password: password === undefined ? mockProxy.has_password && !!req.username : !!password, broken: false };
    return { ...mockProxy };
  },
  async proxyTest() {
    await sleep(700);
    fail("proxy_unreachable", "there is no proxy in the browser preview");
  },
  async appLockUnlock(req) {
    await sleep(500);
    if (mockGuard.duress && req.password === mockGuard.duress) {
      const hiddenActive = readProfiles().some((p) => p.id === MOCK_PROFILE_ID && p.hidden);
      writeProfiles(readProfiles().filter((p) => !p.hidden));
      mockGuard.failed = 0;
      if (hiddenActive) writeSession(false);
      return { unlocked: true, closed: hiddenActive };
    }
    if (await this.verifyPassword({ password: req.password })) {
      mockGuard.failed = 0;
      return { unlocked: true, closed: false };
    }
    mockGuard.failed += 1;
    if (mockGuard.settings.max_attempts > 0 && mockGuard.failed >= mockGuard.settings.max_attempts) {
      mockGuard.failed = 0;
      const all = mockGuard.settings.wipe === "all";
      const hiddenActive = readProfiles().some((p) => p.id === MOCK_PROFILE_ID && p.hidden);
      writeProfiles(all ? [] : readProfiles().filter((p) => !p.hidden));
      if (all || hiddenActive) writeSession(false);
      return { unlocked: false, closed: all || hiddenActive };
    }
    return { unlocked: false, closed: false };
  },
  async guardGet() {
    await latency();
    return { ...mockGuard.settings };
  },
  async guardSetDuress(req) {
    await sleep(400);
    if (req.duress.length < 4 || req.duress === req.password) fail("invalid_input", "the emergency password must differ from the account password");
    if (!(await this.verifyPassword({ password: req.password }))) fail("invalid_password", "Wrong password");
    mockGuard.duress = req.duress;
  },
  async guardClearDuress(req) {
    await sleep(400);
    if (!(await this.verifyPassword({ password: req.password }))) fail("invalid_password", "Wrong password");
    mockGuard.duress = null;
  },
  async guardSetDuressAll(req) {
    await sleep(400);
    if (!(await this.verifyPassword({ password: req.password }))) fail("invalid_password", "Wrong password");
    mockGuard.settings = { ...mockGuard.settings, duress_all: req.all };
    return { ...mockGuard.settings };
  },
  async guardSetAttempts(req) {
    await sleep(400);
    if (!mockGuard.settings.options.includes(req.max_attempts)) fail("invalid_input", "unsupported number of attempts");
    if (!(await this.verifyPassword({ password: req.password }))) fail("invalid_password", "Wrong password");
    mockGuard.settings = { ...mockGuard.settings, max_attempts: req.max_attempts, wipe: req.wipe };
    mockGuard.failed = 0;
    return { ...mockGuard.settings };
  },
  async getHiddenClose() {
    await latency();
    return { policy: mockGuard.hiddenClose, options: ["bg0", "bg60", "bg300", "lock", "manual"] };
  },
  async setHiddenClose(req) {
    await latency();
    mockGuard.hiddenClose = req.policy;
    return { policy: req.policy, options: ["bg0", "bg60", "bg300", "lock", "manual"] };
  },
  async setProfileVisible(req) {
    await latency();
    writeProfiles(readProfiles().map((p) => (p.id === MOCK_PROFILE_ID ? { ...p, hidden: !req.visible } : p)));
    saveMockProfile();
  },
  async checkServer(url) {
    await sleep(500 + Math.random() * 400);
    const u = validServerUrl(url);
    if (/offline|invalid|down/.test(u.hostname)) fail("network", `Could not connect to ${u.hostname}`);
    const isDefault = url.replace(/\/$/, "") === DEFAULT_SERVER;
    return {
      url: url.replace(/\/$/, ""),
      name: isDefault ? BRAND_NAME : `${BRAND_NAME} @ ${u.hostname}`,
      version: isDefault ? "1.0.0" : "0.9.4",
      registration_enabled: !/closed|private/.test(u.hostname),
      phone_verification_enabled: isDefault,
      max_attachment_bytes: 100 * 1024 * 1024,
      max_devices: 6,
      // The update prompt, for previews: localStorage "chatapp-mock-update" = {"latest":"9.9.9"}
      // (and/or "min").
      ...mockAnnouncedVersions(),
    };
  },
  async register(req) {
    await sleep(900);
    if (req.password.length < 8) fail("invalid_input", "Password too short");
    const u = validServerUrl(req.server_url);
    if (/closed|private/.test(u.hostname)) fail("registration_disabled", "Registration is closed on this server");
    afterLogin();
    const d = data();
    d.details.account = { account_id: ME_ID, number: randomNumber(), device_id: 1, server_url: req.server_url };
    d.devices[0].name = req.device_name;
    const mnemonic = Array.from({ length: 24 }, () => WORDS[Math.floor(Math.random() * WORDS.length)]);
    return { account: clone(d.details.account), mnemonic, seed_passphrase: !!req.seed_passphrase };
  },
  async login(req) {
    await sleep(800);
    if (!/^\d{16}$/.test(req.number)) fail("invalid_input", "Account number must have 16 digits");
    if (req.password === "wrong" || req.number === "0000000000000000") fail("invalid_password", "Wrong account number or password");
    afterLogin();
    const d = data();
    d.details.account = { account_id: ME_ID, number: req.number, device_id: 4, server_url: req.server_url };
    historySync();
    return clone(d.details.account);
  },
  // Device linking by QR (mock): codes resolve after a short delay.
  async linkCreate(req) {
    await latency();
    linkCancelled = false;
    return `chatapp://link?id=${"a".repeat(32)}&k=${"b".repeat(43)}&s=${encodeURIComponent(req.server_url)}`;
  },
  async linkClaim(req) {
    await latency();
    if (!req.link.startsWith("chatapp://link?")) fail("invalid_input", "This is not a device link code");
    linkCancelled = false;
  },
  async linkWait() {
    for (let i = 0; i < 20; i++) {
      await sleep(200);
      if (linkCancelled) fail("gone", "cancelled");
    }
    afterLogin();
    const d = data();
    d.details.account = { account_id: ME_ID, number: "4821093755128830", device_id: 5, server_url: DEFAULT_SERVER };
    historySync();
    return clone(d.details.account);
  },
  async linkCancel() {
    linkCancelled = true;
  },
  async linkOffer() {
    await latency();
    linkCancelled = false;
    return `chatapp://link?id=${"c".repeat(32)}&k=${"d".repeat(43)}&s=${encodeURIComponent(DEFAULT_SERVER)}`;
  },
  async linkCode() {
    return "123 456";
  },
  async linkOfferWait() {
    for (let i = 0; i < 15; i++) {
      await sleep(200);
      if (linkCancelled) fail("gone", "cancelled");
    }
    return "Pixel 8";
  },
  async linkInspect(req) {
    await latency();
    if (!req.link.startsWith("chatapp://link?")) fail("invalid_input", "This is not a device link code");
    return "Ubuntu Desktop";
  },
  async linkApprove() {
    await latency();
  },
  async verifyPassword(req) {
    await latency();
    return req.password.length >= 8 && req.password !== "wrong password";
  },
  async recover(req) {
    await sleep(1000);
    if (req.mnemonic.length !== 24 || req.mnemonic.some((w) => !/^[a-z]{3,8}$/.test(w))) {
      fail("invalid_mnemonic", "The recovery phrase is not valid");
    }
    afterLogin();
    const d = data();
    d.details.account = { account_id: ME_ID, number: req.number, device_id: 4, server_url: req.server_url };
    historySync();
    return clone(d.details.account);
  },
  async logout() {
    await sleep(300);
    writeProfiles(readProfiles().filter((p) => p.id !== MOCK_PROFILE_ID));
    writeSession(false);
    timers.forEach(clearTimeout);
    timers = [];
    db = null;
    connection = "offline";
  },
  async getConnectionState() {
    return connection;
  },
  async checkConnection() {},

  // --- account ---------------------------------------------------------------
  async getAccountDetails() {
    await latency();
    return clone(data().details);
  },
  async changePassword(req) {
    await sleep(600);
    if (req.old_password === "wrong") fail("invalid_password", "Current password is wrong");
    if (req.new_password.length < 8) fail("invalid_input", "Password too short");
  },
  async revealMnemonic(req) {
    await latency();
    if (req.password.length < 8) fail("invalid_password", "Wrong password");
    return "alter exist increase spice exchange point video silver doctor shield rapid mean sniff destroy dinosaur question hair suffer charge lobster hen orbit canyon velvet".split(" ");
  },
  async deleteAccount(req) {
    await sleep(700);
    if (req.password === "wrong") fail("invalid_password", "Wrong password");
    await mockBackend.logout();
  },
  async setPrivacy(req) {
    await latency();
    const d = data();
    d.details.privacy = { ...d.details.privacy, ...req };
    return clone(d.details.privacy);
  },
  async getDnd() {
    await latency();
    const until = Number(localStorage.getItem("mock.dnd") ?? 0);
    return { until: until > Date.now() ? until : 0 };
  },
  async setDnd({ until }) {
    await latency();
    const v = until > Date.now() ? until : 0;
    localStorage.setItem("mock.dnd", String(v));
    emit("dnd_changed", { until: v });
    return { until: v };
  },
  async getCallSettings() {
    await latency();
    return mockCallSettings();
  },
  async setCallSettings(req) {
    await latency();
    const v = { ...mockCallSettings(), ...req };
    localStorage.setItem("mock.callSettings", JSON.stringify(v));
    emit("call_settings_changed", v);
    return v;
  },
  async getAutoAnswer() {
    await latency();
    return mockAutoAnswer();
  },
  async setAutoAnswer({ password, accounts, ...rest }) {
    await latency();
    if (password.length < 8 || password === "wrong password") throw new Error("invalid_password: wrong password");
    const cur = mockAutoAnswer();
    let list = cur.accounts;
    if (accounts) {
      if (accounts.length > 20) throw new Error("invalid_input: at most 20 accounts can answer by themselves");
      if (accounts.includes(ME_ID)) throw new Error("invalid_input: our own account cannot be listed");
      // Every account listed (again) is confirmed with the key we hold now.
      list = [...new Set(accounts)].map((account_id) => ({ account_id, suspended: false }));
    }
    const v: AutoAnswer = { ...cur, ...Object.fromEntries(Object.entries(rest).filter(([, x]) => x !== undefined)), accounts: list };
    localStorage.setItem("mock.autoAnswer", JSON.stringify(v));
    emit("auto_answer_changed", v);
    return v;
  },
  async getMediaSettings() {
    await latency();
    return mockMediaSettings();
  },
  async setMediaSettings(req) {
    await latency();
    const v = mergeMediaSettings(mockMediaSettings(), req);
    localStorage.setItem("mock.mediaSettings", JSON.stringify(v));
    emit("media_settings_changed", v);
    return v;
  },
  async getMediaRetention() {
    await latency();
    return mockMediaRetention();
  },
  async setMediaRetention({ days }) {
    await latency();
    if (![1, 7, 14, 30].includes(days)) throw new Error("invalid_input: media retention must be 1, 7, 14 or 30 days");
    localStorage.setItem("mock.mediaRetention", String(days));
    const v = mockMediaRetention();
    emit("media_retention_changed", v);
    return v;
  },
  async getNotificationProfiles() {
    await latency();
    return mockProfiles();
  },
  async setNotificationProfiles({ profiles }) {
    await latency();
    if (profiles.length > 10) throw new Error("invalid_input: too many profiles");
    if (profiles.some((p) => !p.name.trim())) throw new Error("invalid_input: invalid profile name");
    localStorage.setItem("mock.profiles", JSON.stringify(profiles.map((p) => ({ ...p, name: p.name.trim() }))));
    const v = mockProfiles();
    emit("notification_profiles_changed", v);
    return v;
  },
  async setNotificationProfileActive({ profile_id, until }) {
    await latency();
    if (until === -1) throw new Error("invalid_input: the profile has no schedule");
    localStorage.setItem("mock.profileOn", JSON.stringify({ id: profile_id, until: profile_id ? until : 0 }));
    const v = mockProfiles();
    emit("notification_profiles_changed", v);
    return v;
  },
  async setReadIncognito({ conversation_id, on }) {
    await latency();
    const c = conv(conversation_id);
    c.read_incognito = on;
    refreshConversation(c);
  },
  async getChatFolders() {
    await latency();
    return mockChatFolders();
  },
  async setChatFolders({ folders }) {
    await latency();
    if (folders.length > 10) throw new Error("invalid_input: too many folders");
    if (folders.some((f) => !f.name.trim() && !f.preset)) throw new Error("invalid_input: a folder needs a name");
    if (folders.some((f) => !f.direct && !f.groups && f.include.length === 0)) throw new Error("invalid_input: a folder needs chats");
    localStorage.setItem("mock.chatFolders", JSON.stringify(folders.map((f) => ({ ...f, name: f.name.trim() }))));
    const v = mockChatFolders();
    emit("chat_folders_changed", v);
    return v;
  },
  async getDefaultDisappearing() {
    await latency();
    return mockDefaultTimer();
  },
  async setDefaultDisappearing({ seconds }) {
    await latency();
    if (!MOCK_TIMER_OPTIONS.includes(seconds)) throw new Error("invalid_input: invalid default disappearing timer");
    localStorage.setItem("mock.defaultTimer", String(seconds));
    const v = mockDefaultTimer();
    emit("default_disappearing_changed", v);
    return v;
  },
  async runMediaCheck() {
    await latency();
    const v = { removed: 0, checked_at: Date.now() };
    localStorage.setItem("mock.mediaCheck", JSON.stringify(v));
    emit("media_check", v);
    return v;
  },
  async storageUsage() {
    await latency();
    const names = ["photos", "videos", "voice", "files", "recordings", "other", "database"] as const;
    const empty = () => names.map((category) => ({ category, size: 0, files: 0, clearable: 0, permanent: 0 }));
    const categories = empty();
    const conversations = [];
    for (const [conversation_id, msgs] of data().messages) {
      const list = empty();
      for (const a of msgs.flatMap(mockStored)) {
        for (const l of [categories, list]) {
          const c = l[mockStorageKind(a.mime)];
          c.size += a.size;
          c.files += 1;
          c.clearable += a.size;
        }
      }
      const size = list.reduce((n, c) => n + c.size, 0);
      if (size) conversations.push({ conversation_id, size, files: list.reduce((n, c) => n + c.files, 0), clearable: size, permanent: 0, categories: list.filter((c) => c.files) });
    }
    categories[5] = { category: "other", size: 1_200_000, files: 14, clearable: 0, permanent: 0 };
    categories[6] = { category: "database", size: 18_400_000, files: 1, clearable: 0, permanent: 0 };
    conversations.sort((a, b) => b.size - a.size);
    const sum = (k: "size" | "clearable" | "permanent") => categories.reduce((n, c) => n + c[k], 0);
    return { total: sum("size"), clearable: sum("clearable"), permanent: sum("permanent"), categories, conversations };
  },
  async storageClear(req) {
    await latency();
    const out = { freed: 0, files: 0, messages: 0, kept_permanent: 0 };
    const kinds = ["photos", "videos", "voice", "files"] as const;
    for (const [cid, msgs] of data().messages) {
      if (req.conversation_ids && !req.conversation_ids.includes(cid)) continue;
      for (const m of msgs) {
        if (req.before !== undefined && m.sent_at >= req.before) continue;
        const gone = mockStored(m).filter((a) => !req.categories || req.categories.includes(kinds[mockStorageKind(a.mime)]));
        if (!gone.length) continue;
        out.messages += 1;
        for (const a of gone) {
          out.freed += a.size;
          out.files += 1;
          if (req.dry_run) continue;
          a.local_path = null;
          a.download_state = "pending";
        }
        if (!req.dry_run) emit("message", { conversation_id: cid, message: clone(m), is_new_incoming: false });
      }
    }
    return out;
  },
  async reminderShownAt(name) {
    const v = localStorage.getItem(`mock.reminder.${name}`);
    return v ? Number(v) : null;
  },
  async markReminderShown(name) {
    localStorage.setItem(`mock.reminder.${name}`, String(Date.now()));
  },
  async setBackupEnabled(req) {
    await latency();
    data().details.backup_enabled = req.enabled;
  },
  async requestPhoneCode(req) {
    await sleep(600);
    if (!/^\+?[\d\s-]{7,}$/.test(req.phone)) fail("invalid_input", "Invalid phone number");
  },
  async verifyPhone(req) {
    await sleep(600);
    if (req.code !== "123456") fail("invalid_input", "Wrong code (use 123456 in mock mode)");
    const d = data();
    d.details.phone = req.phone;
    d.details.phone_verified = true;
  },
  async removePhone() {
    await latency();
    const d = data();
    d.details.phone = null;
    d.details.phone_verified = false;
    d.details.discoverable_by_phone = false;
  },
  async setDiscoverable(req) {
    await latency();
    const d = data();
    if (req.discoverable && !d.details.phone_verified) fail("invalid_input", "Verify a phone number first");
    d.details.discoverable_by_phone = req.discoverable;
  },
  async setInactiveDeletion(req) {
    await latency();
    data().details.inactive_delete_days = req.days;
    return req.days;
  },
  async totpSetup() {
    await latency();
    return { secret: "JBSWY3DPEHPK3PXP", uri: `otpauth://totp/${encodeURIComponent(BRAND_NAME)}:demo?secret=JBSWY3DPEHPK3PXP&issuer=${encodeURIComponent(BRAND_NAME)}` };
  },
  async totpEnable() {
    await latency();
    data().details.totp_enabled = true;
  },
  async totpDisable() {
    await latency();
    data().details.totp_enabled = false;
  },
  async setUsername(req) {
    await sleep(350);
    const d = data();
    if (req.username === null || req.username.trim() === "") {
      d.details.username = null;
      return null;
    }
    const u = req.username.trim().replace(/^@/, "").toLowerCase();
    if (!USERNAME_RE.test(u)) fail("invalid_input", "Invalid username");
    if (!discriminatorValid(u)) fail("invalid_input", "Invalid username number");
    // "admin" and "support" are reserved, directory names belong to other accounts.
    if (["admin", "support", "chatapp"].includes(u) || myAliases.some((a) => a.alias === u) || d.directory.some((e) => e.username === u && e.account_id !== ME_ID)) {
      fail("conflict", "This username is already taken");
    }
    d.details.username = u;
    return u;
  },
  async listDevices() {
    await latency();
    return clone(data().devices);
  },
  async unlinkDevice(req) {
    await latency();
    const d = data();
    d.devices = d.devices.filter((x) => x.device_id !== req.device_id);
    emit("devices_changed", null);
  },
  async renameDevice(req) {
    await latency();
    const cur = data().devices.find((x) => x.current);
    if (cur) cur.name = req.name;
    emit("devices_changed", null);
  },
  async deviceAlerts() {
    await latency();
    return [];
  },
  async dismissDeviceAlerts() {
    await latency();
    emit("device_alerts", []);
  },
  async phoneMoved() {
    await latency();
    return false;
  },
  async dismissPhoneMoved() {
    await latency();
    emit("phone_moved", false);
  },
  async loginWaitApproval() {
    await latency();
    return fail("gone", "no login is waiting for approval");
  },
  async loginCancelApproval() {
    await latency();
  },
  async listLoginRequests() {
    await latency();
    return [];
  },
  async answerLoginRequest() {
    await latency();
    emit("login_requests", []);
  },
  async setLoginApproval(req) {
    await latency();
    data().details.login_approval = req.enabled;
  },
  async updateStatus() {
    return { enabled: false, available: null };
  },
  async checkUpdate() {
    return { enabled: false, available: null };
  },
  async installUpdate() {
    await latency();
    return fail("forbidden", "updates are not configured in this build");
  },
  async reportSpam(req) {
    await latency();
    return mockBackend.setBlocked({ account_id: req.account_id, blocked: req.block ?? true });
  },
  async ktStatus() {
    await latency();
    return { enabled: true, tree_size: 132, checked_at: Date.now(), own_status: "verified", monitored: 132, alerts: mockKtAlerts() };
  },
  async ktContactStatus(req) {
    await latency();
    return { account_id: req.account_id, status: "verified", tree_size: 42, checked_at: Date.now() };
  },
  async ktCheckNow() {
    await latency();
    // "?kt=false-fork": the server proves the two heads consistent and the alert is withdrawn.
    if (ktScenario() === "false-fork" && ktAlerts?.length) {
      ktAlerts = [];
      emit("kt_alerts", []);
    }
    return mockBackend.ktStatus();
  },
  async ktDismissAlerts() {
    await latency();
    ktAlerts = [];
    emit("kt_alerts", []);
  },

  // --- notices from the server operator ----------------------------------------
  async listNotices() {
    await latency();
    const notices = data().notices;
    return { notices: clone(notices), unread: notices.filter((n) => !n.read).length };
  },
  async markNoticesRead() {
    await latency();
    data().notices.forEach((n) => (n.read = true));
    emit("notices_changed", { unread: 0 });
    return { unread: 0 };
  },
  async downloadNoticeMedia(req) {
    const n = data().notices.find((x) => x.id === req.id);
    if (!n?.media) return fail("not_found", "the notice has no media");
    const total = n.media.size;
    for (let i = 0; i <= 10; i++) {
      emit("notice_media_progress", { id: req.id, done: Math.round((total * i) / 10), total });
      await new Promise((r) => setTimeout(r, 200));
    }
    // There is no file in the mock: the player shows that it cannot be played.
    n.media.local_path = "data:video/mp4;base64,";
    return clone(n);
  },
  async deleteNotice(req) {
    await latency();
    const d = data();
    if (!d.notices.some((n) => n.id === req.id)) fail("not_found", "Notice not found");
    d.notices = d.notices.filter((n) => n.id !== req.id);
    emit("notices_changed", { unread: d.notices.filter((n) => !n.read).length });
    return {};
  },

  // --- profile ---------------------------------------------------------------
  async getProfile() {
    await latency();
    return clone(data().profile);
  },
  async setProfile(req) {
    await latency();
    const p = data().profile;
    if (req.name !== undefined) p.name = req.name;
    if (req.about !== undefined) p.about = req.about;
    if (req.avatar_path !== undefined) p.avatar_path = req.avatar_path || null;
    if (req.avatar_data_base64) {
      const b64 = req.avatar_data_base64;
      p.avatar_path = b64.startsWith("data:") ? b64 : `data:image/jpeg;base64,${b64}`;
    }
    emit("profile_updated", clone(p));
    return clone(p);
  },

  // --- contacts ------------------------------------------------------------
  async listContacts() {
    await latency();
    return clone([...data().contacts.values()]);
  },
  async listBlocked() {
    await latency();
    return clone([...data().contacts.values()].filter((c) => c.blocked));
  },
  async findAccount(req): Promise<FoundAccount | null> {
    await sleep(250 + Math.random() * 200);
    const e = lookup(req.query);
    if (!e) return null;
    const known = data().contacts.get(e.account_id);
    const isMe = e.account_id === ME_ID;
    return {
      account_id: e.account_id,
      number: e.number,
      username: e.username,
      display_name: isMe ? `${e.profile_name || formatNumber(e.number)} (You)` : (known?.display_name ?? (e.username ? `@${e.username}` : formatNumber(e.number))),
      avatar_path: known?.avatar_path ?? e.avatar_path,
      is_me: isMe,
      official: isMe ? (data().profile.official ?? null) : (known?.official ?? e.official ?? null),
    };
  },
  async addContactByQuery(req) {
    await sleep(400);
    const e = lookup(req.query);
    if (!e) return fail("not_found", "No account found");
    if (e.account_id === ME_ID) fail("invalid_input", "That is your own account");
    return clone(ensureContact(e, req.name));
  },
  async getContact(req) {
    await latency();
    return clone(contactOf(req.account_id));
  },
  async addContactByNumber(req) {
    await sleep(500);
    if (!/^\d{16}$/.test(req.number)) fail("invalid_input", "Account number must have 16 digits");
    if (req.number === account().number) fail("invalid_input", "That is your own account number");
    const d = data();
    const existing = [...d.contacts.values()].find((c) => c.number === req.number);
    if (existing) return clone(existing);
    if (req.number.startsWith("0") || req.number.startsWith("1111")) fail("not_found", "No account with this number");
    const c: Contact = {
      account_id: `acc-${req.number.slice(-6)}`,
      number: req.number,
      profile_name: "New contact",
      local_name: req.name || null,
      display_name: req.name || "New contact",
      about: null,
      avatar_path: null,
      phone: null,
      blocked: false,
      verified: false,
    };
    d.contacts.set(c.account_id, c);
    d.presence.set(c.account_id, { online: false, last_seen: Date.now() - 3_600_000 });
    emit("contact_updated", clone(c));
    return clone(c);
  },
  async renameContact(req) {
    await latency();
    const c = contactOf(req.account_id);
    c.local_name = req.name?.trim() || null;
    c.display_name = c.local_name ?? c.profile_name ?? c.number;
    data().contacts.set(c.account_id, c);
    emit("contact_updated", clone(c));
    for (const cv of data().conversations.values()) {
      if (cv.peer_account_id === c.account_id) {
        cv.title = c.display_name;
        // Naming someone (or saving them without a name) makes them a contact, as in the engine.
        cv.peer_is_contact = true;
        refreshConversation(cv);
      }
    }
    return clone(c);
  },
  async botFind(req) {
    await latency();
    const u = req.username.trim().replace(/^@/, "").toLowerCase();
    const b = [...mockBots.values()].find((x) => x.bot.username === u && !x.deleted);
    if (!b) fail("not_found", "no bot with this username");
    return botInfo(b!);
  },
  async botOpen(req) {
    await latency();
    return clone(botConversation(mockBot(req.bot_id)));
  },
  async botStart(req) {
    await latency();
    const b = mockBot(req.bot_id);
    if (b.deleted) fail("not_found", "this bot no longer exists");
    const restart = b.state === "stopped";
    b.state = "active";
    if (b.mine && !b.subs.some((x) => x.mine)) b.subs.unshift({ chat_id: mockChatId(), since: Date.now(), mine: true });
    b.bot.subscribers = b.subs.length;
    botNote(b, restart ? "bot_restarted" : "bot_started");
    if (!restart) later(600, () => botSays(b, b.mine ? "*Salut!*\nDe acum primești aici notificările acestui bot." : BOT_ANSWERS.start));
    return clone(botConversation(b));
  },
  async botStop(req) {
    await latency();
    const b = mockBot(req.bot_id);
    if (b.state === "active") botNote(b, "bot_stopped");
    b.state = "stopped";
    b.subs = b.subs.filter((x) => !x.mine);
    b.bot.subscribers = b.subs.length;
    return clone(botConversation(b));
  },
  async botPress(req) {
    await latency();
    const m = findMessage(req.message_id);
    const b = mockBot(m.sender_account_id);
    if (!m.buttons?.flat().some((x) => x.data === req.data)) fail("invalid_input", "this message has no such button");
    if (b.state !== "active") fail("forbidden", "start the bot first");
    const city = { "oras:bucuresti": "București", "oras:cluj": "Cluj" }[req.data];
    later(500, () => botSays(b, city ? `Am setat orașul: *${city}*.` : "Trimite-mi numele orașului."));
  },
  async promptAnswer(req) {
    await latency();
    const m = findMessage(req.message_id);
    const p = m.prompt;
    if (!p) {
      fail("invalid_input", "this message is not a request");
      return clone(m);
    }
    if (m.outgoing) fail("invalid_input", "only the recipient answers a request");
    if (p.state !== "open") fail("invalid_input", "this request is closed");
    if (p.expires_at != null && p.expires_at <= Date.now()) fail("invalid_input", "this request has expired");
    const options = p.options.map((o) => o.id).filter((id) => req.options.includes(id));
    const text = p.allow_text ? req.text?.trim() || null : null;
    if ((p.kind !== "multi" && options.length > 1) || (options.length === 0 && !text)) fail("invalid_input", "this is not an answer to the request");
    p.state = "answered";
    p.answer = { options, text, at: Date.now() };
    emitMessage(m);
    refreshConversation(conv(m.conversation_id));
    if (m.sender_account_id === AGENT_ID) {
      const from = data().contacts.get(AGENT_ID)!;
      const answer = options.includes("deny") ? "Am înțeles, nu fac nimic." : options.includes("always") ? "Plătit. Nu te mai întreb pentru plăți în sesiunea aceasta." : "Mulțumesc, mă ocup acum.";
      later(900, () => addMessage({ ...incoming(m.conversation_id, from, answer), session_id: m.session_id ?? null }, true));
    }
    return clone(m);
  },
  async botsList() {
    await latency();
    return clone([...mockBots.values()].filter((b) => b.mine && !b.deleted).map((b) => b.bot));
  },
  async botCreate(req) {
    await latency();
    const username = req.username.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_.]{2,29}bot$/.test(username)) fail("invalid_input", "a bot's username has 5-32 characters and ends in \"bot\"");
    if ([...mockBots.values()].some((b) => b.bot.username === username) || username.startsWith("admin")) fail("conflict", "this username is taken");
    const token = mockToken();
    const bot: OwnedBot = { id: newId("bot"), username, name: req.name.trim(), about: req.about.trim(), commands: [], created_at: Date.now(), disabled: false, subscribers: 0, token };
    mockBots.set(bot.id, { bot, subs: [], state: "none", mine: true, deleted: false });
    return clone({ bot, token });
  },
  async botUpdate(req) {
    await latency();
    const b = ownBot(req.bot_id);
    if (req.name !== undefined) b.bot.name = req.name.trim();
    if (req.about !== undefined) b.bot.about = req.about.trim();
    if (req.commands) b.bot.commands = clone(req.commands);
    if ([...data().conversations.values()].some((c) => c.peer_account_id === b.bot.id)) botConversation(b);
    return clone(b.bot);
  },
  async botResetToken(req) {
    await latency();
    const b = ownBot(req.bot_id);
    b.bot.token = mockToken();
    return b.bot.token;
  },
  async botDelete(req) {
    await latency();
    const b = ownBot(req.bot_id);
    b.deleted = true;
    b.state = "none";
    if ([...data().conversations.values()].some((c) => c.peer_account_id === b.bot.id)) botConversation(b);
  },
  async botSubscribers(req) {
    await latency();
    return clone(ownBot(req.bot_id).subs);
  },
  async botSendTest(req) {
    await latency();
    const b = ownBot(req.bot_id);
    const sub = b.subs.find((x) => x.chat_id === req.chat_id);
    if (!sub) fail("invalid_input", "chat not found");
    if (!req.text.trim()) fail("invalid_input", "text must not be empty");
    if (sub!.mine) botSays(b, req.text);
  },
  async setBlocked(req) {
    await latency();
    const c = contactOf(req.account_id);
    c.blocked = req.blocked;
    emit("contact_updated", clone(c));
    for (const cv of data().conversations.values()) {
      if (cv.peer_account_id === c.account_id) {
        cv.blocked = req.blocked;
        refreshConversation(cv);
      }
    }
    return clone(c);
  },
  async importContacts() {
    await sleep(1200);
    return { total: 184, with_phone: 152, matched: 7, unchecked: 0 };
  },
  async getMyContactLink() {
    await latency();
    const a = account();
    return `chatapp://add?n=${a.number}&s=${encodeURIComponent(a.server_url)}&k=${MOCK_KEY_FP}`;
  },
  async addContactFromLink(req) {
    await sleep(400);
    if (req.link.trim().startsWith("chatapp://u")) {
      const found = await mockBackend.resolveUsernameLink(req);
      return mockBackend.addContactByQuery({ query: found.username ?? "" });
    }
    let url: URL;
    try {
      url = new URL(req.link.trim());
    } catch {
      return fail("invalid_input", `This is not a ${BRAND_NAME} contact link`);
    }
    const n = url.searchParams.get("n") ?? "";
    const s = url.searchParams.get("s") ?? "";
    if (url.protocol !== "chatapp:" || !/^\d{16}$/.test(n)) fail("invalid_input", `This is not a ${BRAND_NAME} contact link`);
    if (s && s.replace(/\/$/, "") !== account().server_url.replace(/\/$/, "")) {
      fail("different_server", `This contact uses another server (${s})`);
    }
    // The mock's rule for keys: an all-"A" fingerprint is a wrong key.
    const k = url.searchParams.get("k");
    if (k === "A".repeat(22)) fail("key_mismatch", "The key in the code is not the key of this account");
    const c = await mockBackend.addContactByNumber({ number: n });
    if (k && req.source === "camera") {
      const stored = contactOf(c.account_id);
      stored.verified = true;
      stored.trust_origin = { kind: "scanned", by_account_id: null, by_name: null, at: Date.now() };
      emit("contact_updated", clone(stored));
      return clone(stored);
    }
    return c;
  },
  async addSharedContact(req) {
    const m = findMessage(req.message_id);
    const card = m.contacts.find((c) => c.account_id === req.account_id);
    if (!card) return fail("not_found", "No such contact card in this message");
    const c = await mockBackend.addContactByNumber({ number: card.number, name: card.name });
    if (card.key_fp && !m.outgoing) {
      const stored = contactOf(c.account_id);
      if (!stored.verified) {
        stored.trust_origin = { kind: "introduced", by_account_id: m.sender_account_id, by_name: m.sender_name, at: Date.now() };
        emit("contact_updated", clone(stored));
      }
      return clone(stored);
    }
    return c;
  },
  async getUsernameLink() {
    await latency();
    const u = data().details.username;
    if (!u) return null;
    if (!myUsernameLink || myUsernameLink.username !== u) return mockBackend.resetUsernameLink();
    return { link: usernameLinkUrl(myUsernameLink.handle), username: u };
  },
  async resetUsernameLink() {
    await latency();
    const u = data().details.username;
    if (!u) return null;
    if (myUsernameLink) usernameLinks.delete(myUsernameLink.handle);
    myUsernameLink = { handle: newId(), username: u };
    usernameLinks.set(myUsernameLink.handle, u);
    return { link: usernameLinkUrl(myUsernameLink.handle), username: u };
  },
  async resolveUsernameLink(req) {
    await sleep(300);
    const handle = req.link.trim().split("#")[1] ?? "";
    const u = usernameLinks.get(handle);
    if (!req.link.trim().startsWith("chatapp://u") || !handle) return fail("invalid_input", "Not a username link");
    if (!u || u !== data().details.username) return fail("not_found", "This username link is no longer valid");
    const found = await mockBackend.findAccount({ query: u });
    return found ?? fail("not_found", "This username link is no longer valid");
  },
  async listAliases() {
    await latency();
    return aliasList();
  },
  async addAlias(req) {
    await sleep(300);
    const d = data();
    const a = req.alias.trim().replace(/^@/, "").toLowerCase();
    if (!USERNAME_RE.test(a) || !discriminatorValid(a)) fail("invalid_input", "Invalid alias");
    if (myAliases.some((x) => x.alias === a)) {
      if (req.name != null) myAliases = myAliases.map((x) => (x.alias === a ? { ...x, name: aliasName(req.name) } : x));
      return aliasList();
    }
    if (["admin", "support", "chatapp"].includes(a) || a === d.details.username || d.directory.some((e) => e.username === a)) {
      fail("conflict", "This username is taken");
    }
    if (myAliases.length >= MOCK_ALIAS_LIMIT) fail("alias_limit", `An account can have at most ${MOCK_ALIAS_LIMIT} aliases`);
    myAliases = [...myAliases, { alias: a, name: aliasName(req.name), created_at: Date.now() }];
    return aliasList();
  },
  async setAliasName(req) {
    await sleep(250);
    if (!myAliases.some((x) => x.alias === req.alias)) fail("not_found", "Unknown alias");
    myAliases = myAliases.map((x) => (x.alias === req.alias ? { ...x, name: aliasName(req.name) } : x));
    return aliasList();
  },
  async removeAlias(req) {
    await latency();
    if (!myAliases.some((x) => x.alias === req.alias)) fail("not_found", "Unknown alias");
    myAliases = myAliases.filter((x) => x.alias !== req.alias);
    return aliasList();
  },
  async getAliasLink(req) {
    await latency();
    if (!myAliases.some((x) => x.alias === req.alias)) fail("not_found", "Unknown alias");
    return { link: usernameLinkUrl(`alias-${req.alias}`), username: req.alias };
  },
  async getSafetyNumber(req) {
    await latency();
    const c = contactOf(req.account_id);
    let h = 0;
    for (const ch of c.account_id + MY_NUMBER) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    const groups: string[] = [];
    for (let i = 0; i < 12; i++) {
      h = (h * 1103515245 + 12345) >>> 0;
      groups.push(String(h % 100000).padStart(5, "0"));
    }
    return { digits: groups.join(" "), qr_payload: btoa(`safety:${c.account_id}:${groups.join("")}`), verified: c.verified };
  },
  async setVerified(req) {
    await latency();
    const c = contactOf(req.account_id);
    c.verified = req.verified;
    if (!req.verified) c.trust_origin = null;
    else if (c.trust_origin?.kind !== "scanned") c.trust_origin = { kind: "compared", by_account_id: null, by_name: null, at: Date.now() };
    emit("contact_updated", clone(c));
    return clone(c);
  },
  async watchPresence(req) {
    const d = data();
    for (const id of req.account_ids) {
      const p = d.presence.get(id);
      if (p) {
        const hidden = d.details.privacy.last_seen === "nobody";
        emit("presence", { account_id: id, online: p.online, last_seen: hidden ? null : p.last_seen });
      }
    }
  },

  // --- conversations ---------------------------------------------------------
  async listConversations() {
    await latency();
    seedBotChat();
    await seedAgentChat();
    return clone([...data().conversations.values()]);
  },
  async getConversation(req) {
    await latency();
    return clone(conv(req.conversation_id));
  },
  async openDirectConversation(req) {
    await latency();
    const d = data();
    const existing = [...d.conversations.values()].find((c) => c.peer_account_id === req.account_id);
    if (existing) return clone(existing);
    // An account found in the directory (by number or username) becomes a contact when opened.
    const entry = d.directory.find((e) => e.account_id === req.account_id);
    const ct = d.contacts.get(req.account_id) ?? (entry ? ensureContact(entry) : contactOf(req.account_id));
    const c: Conversation = {
      id: `conv-${ct.account_id.slice(4)}`,
      kind: "direct",
      title: ct.display_name,
      avatar_path: ct.avatar_path,
      peer_account_id: ct.account_id,
      peer_number: ct.number,
      group_id: null,
      member_count: null,
      is_admin: false,
      left: false,
      last_message: null,
      unread_count: 0,
      unread_mentions: 0,
      muted_until: null,
      archived: false,
      pinned: false,
      disappearing_seconds: mockDefaultTimer().seconds,
      screenshot_notices: true,
      blocked: ct.blocked,
      draft: null,
      updated_at: Date.now(),
      accepted: true,
      peer_is_contact: d.contacts.has(ct.account_id),
    };
    d.conversations.set(c.id, c);
    d.messages.set(c.id, []);
    emit("conversation_updated", clone(c));
    return clone(c);
  },
  async openNoteToSelf() {
    const c = await this.openDirectConversation({ account_id: ME_ID });
    const stored = conv(c.id);
    stored.note_to_self = true;
    stored.title = "Note to Self";
    stored.disappearing_seconds = 0;
    refreshConversation(stored);
    return clone(stored);
  },
  // Scheduled messages: kept in memory and sent by a timer (the core keeps them encrypted).
  async scheduleMessage(req) {
    await latency();
    const c = conv(req.conversation_id);
    if (req.send_at < Date.now() - 300_000) fail("invalid_input", "the scheduled time has passed");
    if (!req.text?.trim() && !req.attachments?.length) fail("invalid_input", "empty message");
    const { send_at, ...message } = req;
    const s: ScheduledMessage = {
      id: newId(),
      conversation_id: c.id,
      send_at,
      text: req.text?.trim() || null,
      mentions: req.mentions ?? [],
      reply_to: req.reply_to ?? null,
      attachments: (req.attachments ?? []).map((a) => ({ kind: a.kind, file_name: a.file_name, mime: a.mime, size: 1 })),
      has_location: !!req.location,
      contacts: req.contact_ids?.length ?? 0,
      view_once: !!req.view_once,
      silent: !!req.silent,
      error: null,
      created_at: Date.now(),
    };
    mockScheduled.set(s.id, { s, message });
    armScheduled(s.id, (id) => void this.sendScheduledNow({ id }));
    c.scheduled_count = scheduledIn(c.id).length;
    refreshConversation(c);
    return clone(s);
  },
  async listScheduledMessages(req) {
    return clone(scheduledIn(req.conversation_id));
  },
  async updateScheduledMessage(req) {
    const e = mockScheduled.get(req.id) ?? fail("not_found", "scheduled message not found");
    if (req.send_at !== undefined) e.s.send_at = req.send_at;
    if (req.text !== undefined) e.s.text = req.text.trim() || null;
    armScheduled(req.id, (id) => void this.sendScheduledNow({ id }));
    return clone(e.s);
  },
  async sendScheduledNow(req) {
    const e = mockScheduled.get(req.id) ?? fail("not_found", "scheduled message not found");
    mockScheduled.delete(req.id);
    window.clearTimeout(scheduledTimers.get(req.id));
    const m = await this.sendMessage({ ...e.message, text: e.s.text ?? undefined });
    const c = conv(e.s.conversation_id);
    c.scheduled_count = scheduledIn(c.id).length;
    refreshConversation(c);
    return m;
  },
  async deleteScheduledMessage(req) {
    const e = mockScheduled.get(req.id) ?? fail("not_found", "scheduled message not found");
    mockScheduled.delete(req.id);
    window.clearTimeout(scheduledTimers.get(req.id));
    const c = conv(e.s.conversation_id);
    c.scheduled_count = scheduledIn(c.id).length;
    refreshConversation(c);
  },
  async acceptConversation(req) {
    await latency();
    const c = conv(req.conversation_id);
    c.accepted = true;
    emit("conversation_updated", clone(c));
    return clone(c);
  },
  async setConversationSettings(req) {
    await latency();
    const c = conv(req.conversation_id);
    const { conversation_id: _id, ...patch } = req;
    if (patch.disappearing_seconds !== undefined && patch.disappearing_seconds !== c.disappearing_seconds) {
      const m = systemMessage(c.id, {
        type: "disappearing_changed",
        actor_name: "You",
        target_names: [],
        value: String(patch.disappearing_seconds),
      });
      Object.assign(c, patch);
      addMessage(m);
    }
    if (patch.screenshot_notices !== undefined && patch.screenshot_notices !== c.screenshot_notices) {
      if (c.kind === "group" && data().groups.get(c.id)?.my_role !== "admin") fail("forbidden", "only group admins change screenshot notices");
      c.screenshot_notices = patch.screenshot_notices;
      addMessage(
        systemMessage(c.id, { type: "screenshot_notices_changed", actor_name: "You", target_names: [], value: patch.screenshot_notices ? "on" : "off" }),
      );
    }
    Object.assign(c, patch);
    refreshConversation(c);
    return clone(c);
  },
  async localUiGet(req) {
    return localUi.get(req.key) ?? null;
  },
  async localUiSet(req) {
    if (req.value === null) localUi.delete(req.key);
    else localUi.set(req.key, req.value);
  },
  async setDraft(req) {
    const c = data().conversations.get(req.conversation_id);
    if (c && c.draft !== req.draft) {
      c.draft = req.draft;
      refreshConversation(c);
    }
  },
  async deleteConversation(req) {
    await latency();
    const d = data();
    const c = d.conversations.get(req.conversation_id);
    // An active group is never removed (we would lose it): only cleared.
    if (c?.kind === "group" && !c.left) return this.clearConversation(req);
    d.conversations.delete(req.conversation_id);
    d.messages.delete(req.conversation_id);
    emit("conversation_removed", { conversation_id: req.conversation_id });
  },
  async deleteConversationForEveryone(req) {
    await this.deleteConversation(req);
  },
  async unlock() {
    await latency();
  },
  async protectLocalData() {
    await latency();
  },
  async setAutoUnlock() {
    await latency();
  },
  async resetLocalData() {
    await latency();
  },
  async getTemporaryMode() {
    return mockTemporary;
  },
  async setTemporaryMode(req) {
    await latency();
    mockTemporary = req.enabled;
    emit("conversations_reset", null);
  },
  async wipeAllConversations(req) {
    if (!(await this.verifyPassword({ password: req.password }))) fail("invalid_password", "Wrong password");
    for (const id of [...data().conversations.keys()]) await this.deleteConversation({ conversation_id: id });
  },
  async clearGroupForEveryone(req) {
    const g = data().groups.get(req.conversation_id);
    if (!(await this.verifyPassword({ password: req.password }))) fail("invalid_password", "Wrong password");
    if (g?.my_role !== "admin") fail("forbidden", "Only group admins can clear the history for everyone");
    await this.clearConversation(req);
  },
  async clearConversation(req) {
    await latency();
    const c = conv(req.conversation_id);
    data().messages.set(c.id, []);
    c.unread_count = 0;
    refreshConversation(c);
    sessionsMock.touched(c.id);
  },

  // --- messages ----------------------------------------------------------------
  async getMessages(req) {
    await latency();
    const limit = req.limit ?? 50;
    const all = req.session_id ? sessionsMock.filter(req.conversation_id, req.session_id, list(req.conversation_id)) : list(req.conversation_id);
    const older = req.before === undefined ? all : all.filter((m) => m.sent_at < req.before!);
    return clone(older.slice(-limit).reverse());
  },
  async sendMessage(req) {
    await latency();
    const c = conv(req.conversation_id);
    if (c.blocked) fail("forbidden", "You blocked this contact");
    const g = data().groups.get(c.id);
    if (c.left) fail("forbidden", "You are not a member of this group");
    if (g?.ended) fail("forbidden", "This group was ended");
    if (g?.settings.only_admins_send && g.my_role !== "admin") fail("forbidden", "Only admins can send messages");
    const now = Date.now();
    const attachments: Attachment[] = (req.attachments ?? []).map((a) => ({
      id: newId("att"),
      mime: a.mime,
      file_name: a.file_name,
      size: a.data_base64 ? Math.floor((a.data_base64.length * 3) / 4) : 250_000,
      width: a.width ?? null,
      height: a.height ?? null,
      duration_ms: a.duration_ms ?? null,
      waveform: a.waveform ?? null,
      thumbnail: (a.kind === "video" && a.thumbnail) || null,
      note: a.kind === "video" && !!a.note && !req.view_once,
      spoiler: (a.kind === "image" || a.kind === "video") && !a.note && !!a.spoiler,
      revealed: false,
      local_path: a.data_base64 ? `data:${a.mime};base64,${a.data_base64}` : (a.path ?? null),
      download_state: "done",
      progress: null,
    }));
    const contacts = (req.contact_ids ?? []).map((id) => {
      const ct = data().contacts.get(id) ?? fail("not_found", "Contact not found");
      return { account_id: ct.account_id, number: ct.number, name: ct.profile_name ?? ct.display_name };
    });
    const kind: Message["kind"] = req.location
      ? "location"
      : req.attachments?.length
        ? req.attachments[0].kind
        : contacts.length
          ? "contact"
          : "text";
    const onceText = !!req.view_once && !req.attachments?.length;
    if (onceText) {
      if (!req.text?.trim() || req.location || contacts.length) fail("invalid_input", "a view-once text is text alone");
    } else if (req.view_once) {
      const k = req.attachments?.[0]?.kind;
      if (req.attachments?.length !== 1 || (k !== "image" && k !== "video" && k !== "voice") || req.text?.trim() || req.location || contacts.length)
        fail("invalid_input", "view-once needs exactly one photo, video or voice message and no text");
    }
    if (req.visible_for && (!req.view_once || !VISIBLE_FOR_CHOICES.includes(req.visible_for)))
      fail("invalid_input", "a visibility time is for view-once messages, from the offered choices");
    if (reqQuotesViewOnce(req.reply_to)) fail("invalid_input", "a view-once message cannot be quoted");
    const reply = req.reply_to ? findMessage(req.reply_to) : null;
    const m: Message = {
      id: newId(),
      conversation_id: c.id,
      sender_account_id: ME_ID,
      sender_name: "You",
      outgoing: true,
      kind,
      text: req.text?.trim() ? req.text : null,
      attachments,
      location: req.location ?? null,
      contacts,
      reply_to: reply
        ? {
            id: reply.id,
            sender_name: reply.outgoing ? "You" : reply.sender_name,
            kind: reply.kind,
            text: reply.text ?? reply.location?.name ?? null,
            note: isVideoNote(reply),
            ...(isCovered(reply.attachments[0]) ? { spoiler: true } : {}),
            thumbnail: isCovered(reply.attachments[0]) ? null : reply.attachments[0]?.thumbnail ?? (reply.kind === "image" ? (reply.attachments[0]?.local_path ?? null) : null),
          }
        : null,
      reactions: [],
      status: "pending",
      sent_at: now,
      received_at: now,
      edited_at: null,
      deleted: false,
      forwarded: false,
      expires_at: c.disappearing_seconds ? now + c.disappearing_seconds * 1000 : null,
      system: null,
      mentions: req.mentions ?? [],
      mentions_me: false,
      everyone: req.everyone ?? null,
      pinned_until: null,
      starred: false,
      ...(req.wants_human ? { wants_human: true } : {}),
      ...(req.silent ? { silent: true } : {}),
    };
    if (req.view_once) {
      // The sender keeps no viewable copy.
      m.view_once = "unopened";
      m.visible_for = req.visible_for || null;
      m.text = null;
      m.mentions = [];
      for (const a of m.attachments) {
        a.local_path = null;
        a.thumbnail = null;
      }
    }
    if (req.everyone) {
      if (!c.can_mention_everyone) fail("forbidden", "only group admins can mention everyone");
      if ((c.everyone_wait_until ?? 0) > now) fail("rate_limited", "everyone in this group was mentioned a short time ago");
      c.everyone_wait_until = now + 10 * 60_000;
    }
    c.draft = null;
    const toBot = c.peer_account_id ? mockBots.get(c.peer_account_id) : undefined;
    if (toBot) {
      if (toBot.deleted || toBot.state !== "active") fail("forbidden", "start the bot first");
      if (kind !== "text") fail("invalid_input", "bots receive text messages only");
      addMessage(m);
      later(250, () => setStatus(m, "sent"));
      botAnswer(toBot, m.text ?? "");
      return clone(m);
    }
    addMessage(m);
    simulateDelivery(m);
    assistantMock.onOwnSend(m);
    if (c.peer_account_id === AGENT_ID) agentReply(m);
    if (m.view_once) {
      later(6000, () => {
        if (m.status !== "read" || m.deleted) return;
        m.view_once = "opened";
        emitMessage(m);
        refreshConversation(conv(m.conversation_id));
      });
    }
    return clone(m);
  },
  async editMessage(req) {
    await latency();
    const m = findMessage(req.message_id);
    if (!m.outgoing) fail("forbidden", "Only your own messages can be edited");
    const history = (editHistory[m.id] ??= []);
    if (history.length >= 10) fail("invalid_input", "this message cannot be edited again");
    history.push({ text: m.text ?? "", at: m.edited_at ?? m.sent_at });
    m.text = req.text;
    m.mentions = req.mentions ?? [];
    m.everyone = req.everyone ?? null;
    m.edited_at = Date.now();
    emitMessage(m);
    refreshConversation(conv(m.conversation_id));
    return clone(m);
  },
  async deleteMessage(req) {
    await latency();
    const m = findMessage(req.message_id);
    if (req.for_everyone) {
      // Group admins delete anyone's message for everyone.
      const g = data().groups.get(m.conversation_id);
      const asAdmin = !m.outgoing && g?.my_role === "admin" && m.kind !== "system";
      if (!m.outgoing && !asAdmin) fail("invalid_input", "only your own messages can be deleted for everyone");
      if (asAdmin) m.deleted_by = "You";
      m.poll = null;
      m.deleted = true;
      m.text = null;
      m.attachments = [];
      m.location = null;
      m.reactions = [];
      emitMessage(m);
    } else {
      const msgs = list(m.conversation_id);
      msgs.splice(msgs.indexOf(m), 1);
      emit("message_deleted", { conversation_id: m.conversation_id, message_id: m.id });
    }
    refreshConversation(conv(m.conversation_id));
    sessionsMock.touched(m.conversation_id);
  },
  async setGroupInvite(req) {
    await latency();
    const { g } = groupConv(req.conversation_id);
    if (g.my_role !== "admin") fail("forbidden", "Only admins can manage the invite link");
    g.invite_approval = req.approval ?? g.invite_approval;
    g.invite_link = req.enabled ? (req.reset || !g.invite_link ? `https://dialog.pm/join/#${newId("inv").slice(-22).padEnd(22, "x")}` : g.invite_link) : null;
    if (!g.invite_link) g.public_name = g.public_link = null;
    return clone(g);
  },
  async setGroupPublic(req) {
    await latency();
    const { g } = groupConv(req.conversation_id);
    if (g.my_role !== "admin") fail("forbidden", "Only admins can make the group public");
    if (req.name === "taken") fail("conflict", "this name is taken");
    if (req.name && !g.invite_link) g.invite_link = `https://dialog.pm/join/#${newId("inv").slice(-22).padEnd(22, "x")}`;
    g.public_name = req.name;
    g.public_link = req.name ? `https://dialog.pm/@${req.name}` : null;
    return clone(g);
  },
  async findPublicGroup() {
    await latency();
    return null;
  },
  async previewGroupInvite() {
    return fail("not_found", "Invite links are not available in the demo");
  },
  async joinGroupByLink() {
    return fail("not_found", "Invite links are not available in the demo");
  },
  async cancelJoinRequest() {},
  async groupJoinRequests() {
    return [];
  },
  async approveJoinRequest(req) {
    return clone(groupConv(req.conversation_id).g);
  },
  async rejectJoinRequest(req) {
    return clone(groupConv(req.conversation_id).g);
  },
  async groupBans() {
    return [];
  },
  async unbanGroupMember(req) {
    return clone(groupConv(req.conversation_id).g);
  },
  async pinMessage(req) {
    await latency();
    const m = findMessage(req.message_id);
    // 0: until unpinned (crates/chat-core/src/engine/marks.rs FOREVER).
    m.pinned_until = req.seconds == null ? null : req.seconds === 0 ? 253_402_300_799_000 : Date.now() + req.seconds * 1000;
    const pinned = list(m.conversation_id)
      .filter((x) => x.pinned_until && x.pinned_until > Date.now())
      .sort((a, b) => (b === m ? 1 : 0) - (a === m ? 1 : 0));
    for (const old of pinned.slice(3)) {
      old.pinned_until = null;
      emitMessage(old);
    }
    emitMessage(m);
    emit("pins_changed", { conversation_id: m.conversation_id });
    return clone(m);
  },
  async starMessage(req) {
    await latency();
    const m = findMessage(req.message_id);
    m.starred = req.starred;
    emitMessage(m);
    return clone(m);
  },
  async revealSpoiler(req) {
    await latency();
    const m = findMessage(req.message_id);
    if (!m.view_once) m.attachments = m.attachments.map((a) => (a.spoiler ? { ...a, revealed: true } : a));
    emitMessage(m);
    return clone(m);
  },
  async pinnedMessages(req) {
    return clone(list(req.conversation_id).filter((m) => m.pinned_until && m.pinned_until > Date.now()));
  },
  async starredMessages() {
    const all = [...data().messages.values()].flat().filter((m) => m.starred && !data().conversations.get(m.conversation_id)?.locked);
    return clone(all.sort((a, b) => b.sent_at - a.sent_at));
  },
  async pollSend(req) {
    await latency();
    const c = conv(req.conversation_id);
    if (c.bot) fail("invalid_input", "bots receive text messages only");
    const g = data().groups.get(c.id);
    if (c.left) fail("forbidden", "You are not a member of this group");
    if (g?.ended) fail("forbidden", "This group was ended");
    if (g?.settings.only_admins_send && g.my_role !== "admin") fail("forbidden", "Only admins can send messages");
    const labels = req.options.map((o) => o.trim()).filter(Boolean);
    if (!req.question.trim() || labels.length < 2 || labels.length > 12) fail("invalid_input", "a poll needs a question and 2-12 options");
    const now = Date.now();
    const reply = req.reply_to ? findMessage(req.reply_to) : null;
    const m: Message = {
      id: newId(),
      conversation_id: c.id,
      sender_account_id: ME_ID,
      sender_name: "You",
      outgoing: true,
      kind: "text",
      text: `📊 ${req.question.trim()}\n\n${labels.map((l, i) => `${i + 1}. ${l}`).join("\n")}`,
      attachments: [],
      location: null,
      contacts: [],
      reply_to: reply ? { id: reply.id, sender_name: reply.outgoing ? "You" : reply.sender_name, kind: reply.kind, text: reply.text, thumbnail: null } : null,
      reactions: [],
      status: "sent",
      sent_at: now,
      received_at: now,
      edited_at: null,
      deleted: false,
      forwarded: false,
      expires_at: c.disappearing_seconds ? now + c.disappearing_seconds * 1000 : null,
      system: null,
      mentions: [],
      mentions_me: false,
      pinned_until: null,
      starred: false,
      poll: {
        question: req.question.trim(),
        multi: req.multi,
        options: labels.map((label, i) => ({ id: String(i + 1), label, votes: 0, voters: [] })),
        closed: false,
        closed_at: null,
        voters: 0,
        my_choice: [],
        mine: true,
      },
    };
    addMessage(m);
    // Someone else votes a moment later, so the preview shows votes coming in.
    const other = g?.members.find((x) => !x.is_me) ?? (c.peer_account_id ? { account_id: c.peer_account_id, display_name: c.title } : null);
    if (other) later(1500, () => mockVote(m, other.account_id, other.display_name, ["1"]));
    return clone(m);
  },
  async pollVote(req) {
    await latency();
    const m = findMessage(req.message_id);
    if (!m.poll || m.deleted) fail("invalid_input", "this message is not a poll");
    if (m.poll!.closed) fail("invalid_input", "this poll is closed");
    const ids = m.poll!.options.map((o) => o.id);
    const chosen = ids.filter((id) => req.options.includes(id));
    if (!m.poll!.multi && chosen.length > 1) fail("invalid_input", "this is not a vote on the poll");
    mockVote(m, ME_ID, "You", chosen);
    return clone(m);
  },
  async liveLocationsActive() {
    await latency();
    startLiveTicker();
    return activeLiveLocations();
  },
  async liveLocationStop(req) {
    await latency();
    const m = findMessage(req.message_id);
    const l = m.live_location;
    if (!l || m.deleted) fail("invalid_input", "not a live location");
    if (!m.outgoing) fail("invalid_input", "only the one who shares a live location stops it");
    if (l!.active) {
      m.live_location = { ...l!, active: false, ended_at: Date.now(), kept: req.keep_last };
      if (!req.keep_last) m.location = null;
      emitMessage(m);
      emit("live_locations", activeLiveLocations());
    }
    return clone(m);
  },
  async mapInfo() {
    await latency();
    return { available: true, max_zoom: 17, attribution: "© OpenStreetMap contributors" };
  },
  async mapTile(req) {
    return mockTile(req.z, req.x, req.y);
  },
  async pollClose(req) {
    await latency();
    const m = findMessage(req.message_id);
    if (!m.poll) fail("invalid_input", "this message is not a poll");
    if (!m.outgoing) fail("invalid_input", "only the author closes a poll");
    m.poll!.closed = true;
    m.poll!.closed_at = Date.now();
    emitMessage(m);
    return clone(m);
  },
  async cloneGroup(req) {
    const { g } = groupConv(req.conversation_id);
    if (g.settings.hide_members && g.my_role !== "admin") fail("forbidden", "only admins can copy a group whose member list is hidden");
    return mockBackend.createGroup({
      name: req.name?.trim() || g.name,
      description: g.description,
      member_account_ids: g.members.filter((m) => !m.is_me).map((m) => m.account_id),
      settings: { ...g.settings },
    });
  },
  async react(req) {
    await latency();
    const m = findMessage(req.message_id);
    m.reactions = m.reactions.filter((r) => !r.is_me);
    if (req.emoji) m.reactions.push({ emoji: req.emoji, account_id: ME_ID, sender_name: "You", is_me: true });
    emitMessage(m);
    return clone(m);
  },
  async forwardMessages(req) {
    await latency();
    const src = req.message_ids.map(findMessage).sort((a, b) => a.sent_at - b.sent_at);
    if (src.some((m) => m.view_once)) fail("invalid_input", "view-once media cannot be forwarded");
    for (const cid of req.conversation_ids) {
      for (const s of src) {
        const now = Date.now();
        const m: Message = {
          ...clone(s),
          id: newId(),
          conversation_id: cid,
          sender_account_id: ME_ID,
          sender_name: "You",
          outgoing: true,
          reply_to: null,
          reactions: [],
          status: "pending",
          sent_at: now,
          received_at: now,
          edited_at: null,
          forwarded: true,
          silent: !!req.silent,
          // A poll goes as a new poll: the same question and options, no votes.
          poll: s.poll
            ? { ...clone(s.poll), options: s.poll.options.map((o) => ({ ...o, votes: 0, voters: [] })), closed: false, closed_at: null, voters: 0, my_choice: [], mine: true }
            : s.poll,
        };
        addMessage(m);
        simulateDelivery(m);
      }
    }
  },
  async markUnread(req) {
    await latency();
    const c = conv(req.conversation_id);
    c.marked_unread = true;
    refreshConversation(c);
  },
  async markRead(req) {
    const marked = data().conversations.get(req.conversation_id);
    if (marked?.marked_unread) {
      marked.marked_unread = false;
      refreshConversation(marked);
    }
    if (data().conversations.get(req.conversation_id)?.read_incognito) return;
    if (data().conversations.has(req.conversation_id)) sessionsMock.markRead(req.conversation_id);
    const c = data().conversations.get(req.conversation_id);
    if (c && c.unread_count > 0) {
      c.unread_count = 0;
      refreshConversation(c);
    }
  },
  async sendTyping() {
    /* nothing to simulate */
  },
  async agentStop(req) {
    await latency();
    const c = conv(req.conversation_id);
    if (c.kind !== "direct") fail("invalid_input", "only a direct conversation has an agent to stop");
    // Like the real agent: it stops after a moment and says so.
    if (c.peer_account_id === AGENT_ID) later(700, () => agentStopRun(c.id));
    return null;
  },
  async retryMessage(req) {
    await latency();
    const m = findMessage(req.message_id);
    m.status = "pending";
    emitMessage(m);
    refreshConversation(conv(m.conversation_id));
    later(300, () => {
      m.status = "sent";
      emitMessage(m);
      simulateDelivery(m);
    });
    return clone(m);
  },
  async getEditHistory(req) {
    await latency();
    const m = findMessage(req.message_id);
    if (m.deleted || !m.edited_at) return [];
    return [...(editHistory[m.id] ?? []), { text: m.text ?? "", at: m.edited_at }];
  },
  async getMessageInfo(req) {
    await latency();
    const m = findMessage(req.message_id);
    const c = conv(m.conversation_id);
    const receipts = peersOf(c).map((p, i) => {
      const st: MessageStatus = m.status === "read" ? (i % 3 === 2 ? "delivered" : "read") : m.status;
      return {
        account_id: p.account_id,
        display_name: p.display_name,
        avatar_path: p.avatar_path,
        status: st,
        delivered_at: st === "delivered" || st === "read" ? m.sent_at + 1500 + i * 700 : null,
        read_at: st === "read" ? m.sent_at + 60_000 + i * 45_000 : null,
      };
    });
    return { message: clone(m), receipts };
  },
  async downloadAttachment(req) {
    const m = findMessage(req.message_id);
    const a = m.attachments.find((x) => x.id === req.attachment_id) ?? fail("not_found", "Attachment not found");
    a.download_state = "downloading";
    a.progress = 0;
    emitMessage(m);
    for (let p = 0.2; p <= 1.0001; p += 0.2) {
      await sleep(250);
      a.progress = Math.min(1, p);
      emitMessage(m);
    }
    a.download_state = "done";
    a.progress = null;
    a.local_path =
      a.mime.startsWith("image/") && a.thumbnail
        ? a.thumbnail.replace('viewBox="0 0 12 8"', 'viewBox="0 0 12 8" width="1200" height="800"')
        : a.mime.startsWith("video/")
          ? SAMPLE_VIDEO
          : `data:${a.mime};charset=utf-8,${encodeURIComponent(`Sample file: ${a.file_name}\n`)}`;
    emitMessage(m);
  },
  async setAttachmentThumbnail(req) {
    await latency();
    const m = findMessage(req.message_id);
    const a = m.attachments.find((x) => x.id === req.attachment_id);
    if (!a?.mime.startsWith("video/") || a.thumbnail || !a.local_path || a.expired_at || m.deleted || m.view_once) return;
    a.thumbnail = req.thumbnail;
    emitMessage(m);
  },
  async openViewOnce(req) {
    await sleep(600);
    const m = findMessage(req.message_id);
    if (!m.view_once || m.outgoing) fail("invalid_input", "not an incoming view-once message");
    if (m.view_once !== "unopened") fail("invalid_input", "this view-once media was already opened");
    const a = m.attachments[0] ?? fail("not_found", "Attachment not found");
    m.view_once = "opened";
    emitMessage(m);
    refreshConversation(conv(m.conversation_id));
    const path = viewOnceMedia.get(m.id) ?? photo(m.sent_at % 7, a.width ?? 1200, a.height ?? 800);
    viewOnceMedia.set(m.id, path);
    return clone({ ...a, local_path: path, download_state: "done" as const, progress: null });
  },
  async viewOnceDone(req) {
    await latency();
    viewOnceMedia.delete(req.message_id);
  },
  async openViewOnceText(req) {
    await sleep(300);
    const m = findMessage(req.message_id);
    if (!m.view_once || m.outgoing || m.attachments.length) fail("invalid_input", "not a received view-once text");
    if (m.view_once !== "unopened") fail("invalid_input", "this view-once message was already opened");
    m.view_once = "opened";
    emitMessage(m);
    refreshConversation(conv(m.conversation_id));
    return { text: "The spare key is under the blue flower pot. Don't tell Luca 🤫", visible_for: m.visible_for ?? null };
  },
  async reportScreenCapture(req) {
    await latency();
    const c = conv(req.conversation_id);
    const msgs = list(c.id);
    const applies = req.view_once
      ? msgs.some((m) => !!m.view_once)
      : c.screenshot_notices && (c.disappearing_seconds > 0 || msgs.some((m) => m.kind !== "system" && m.expires_at !== null));
    if (!applies) return false;
    addMessage(systemMessage(c.id, { type: "screen_captured", actor_name: "You", target_names: [], value: req.kind }));
    return true;
  },
  async saveAttachment(req) {
    await latency();
    const m = findMessage(req.message_id);
    const a = m.attachments.find((x) => x.id === req.attachment_id) ?? fail("not_found", "Attachment not found");
    if (!a.local_path) fail("not_found", "Attachment not downloaded");
    if (req.dest_path.startsWith("browser-download:")) {
      const link = document.createElement("a");
      link.href = a.local_path!;
      link.download = req.dest_path.slice("browser-download:".length);
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
  },
  async exportConversation(req) {
    await latency();
    conv(req.conversation_id);
    // The browser preview has no archive writer: the transcript is downloaded either way.
    if (req.dest_path.startsWith("browser-download:")) {
      const url = URL.createObjectURL(new Blob([req.text], { type: "text/plain;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = req.dest_path.slice("browser-download:".length).replace(/\.zip$/, ".txt");
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    }
    return { media_exported: req.media?.length ?? 0, media_skipped: 0 };
  },
  async requestAttachmentFromDevices() {
    await latency();
  },
  async localBackupSettings() {
    await latency();
    return { ...mockBackup };
  },
  async localBackupSetSettings(req) {
    await latency();
    Object.assign(mockBackup, req, req.folder !== undefined ? { folder: req.folder || null } : {});
    return { ...mockBackup };
  },
  async localBackupRun() {
    await latency();
    if (!mockBackup.folder) fail("invalid_input", "backup_no_folder");
    const created_at = Date.now();
    Object.assign(mockBackup, { last_backup_at: created_at, last_file: "dialog-backup-preview.dlgbackup", last_size: 1024, last_error: null });
    return { path: "dialog-backup-preview.dlgbackup", file_name: "dialog-backup-preview.dlgbackup", size: 1024, created_at, messages: 0, media: 0 };
  },
  async localBackupInspect() {
    await latency();
    return { created_at: Date.now(), with_media: true };
  },
  async localBackupRestore() {
    await latency();
    return { records: 0, messages: 0, media: 0, media_skipped: 0 };
  },
  async searchMessages(req) {
    await latency();
    const q = req.query.toLowerCase();
    const out: Message[] = [];
    for (const [cid, msgs] of data().messages) {
      if (req.conversation_id ? cid !== req.conversation_id : data().conversations.get(cid)?.locked) continue;
      for (const m of msgs) if (!m.deleted && m.text?.toLowerCase().includes(q)) out.push(m);
    }
    return clone(out.sort((a, b) => b.sent_at - a.sent_at).slice(0, req.limit ?? 50));
  },
  async listMedia(req) {
    await latency();
    const msgs = list(req.conversation_id).filter((m) =>
      !m.deleted && !m.view_once && (req.kind === "media" ? m.kind === "image" || m.kind === "video" : m.kind === "file"),
    );
    return clone(msgs.reverse().slice(0, req.limit ?? 100));
  },

  // --- groups ------------------------------------------------------------------
  // The mock has no calls to move: a new group every time.
  async groupForCall(req) {
    return mockBackend.createGroup({ name: req.name, member_account_ids: req.account_ids });
  },
  async createGroup(req) {
    await sleep(400);
    const d = data();
    const id = newId("grp");
    const c: Conversation = {
      id: `conv-${id}`,
      kind: "group",
      title: req.name,
      avatar_path: req.avatar_path ?? null,
      peer_account_id: null,
      peer_number: null,
      group_id: id,
      member_count: req.member_account_ids.length + 1,
      is_admin: true,
      left: false,
      last_message: null,
      unread_count: 0,
      unread_mentions: 0,
      muted_until: null,
      archived: false,
      pinned: false,
      disappearing_seconds: req.settings?.disappearing_seconds ?? mockDefaultTimer().seconds,
      screenshot_notices: true,
      blocked: false,
      draft: null,
      updated_at: Date.now(),
      accepted: true,
      peer_is_contact: false,
    };
    d.conversations.set(c.id, c);
    d.messages.set(c.id, []);
    d.groups.set(c.id, {
      conversation_id: c.id,
      group_id: id,
      name: req.name,
      description: req.description ?? "",
      avatar_path: req.avatar_path ?? null,
      members: [
        { account_id: ME_ID, number: account().number, display_name: "You", avatar_path: null, role: "admin", is_me: true },
        ...req.member_account_ids.map((aid) => {
          const ct = contactOf(aid);
          return { account_id: aid, number: ct.number, display_name: ct.display_name, avatar_path: ct.avatar_path, role: "member" as const, is_me: false };
        }),
      ],
      member_count: req.member_account_ids.length + 1,
      members_hidden: false,
      my_role: "admin",
      settings: { only_admins_send: false, only_admins_edit: false, disappearing_seconds: 0, hide_members: false, member_names: "number", ...req.settings },
      created_by: ME_ID,
      created_at: Date.now(),
      invite_link: null,
      invite_approval: false,
      public_name: null,
      public_link: null,
      join_requests: 0,
    });
    addMessage(systemMessage(c.id, { type: "group_created", actor_name: "You", target_names: [], value: req.name }));
    return clone(c);
  },
  async getGroupInfo(req) {
    await latency();
    return clone(groupConv(req.conversation_id).g);
  },
  async updateGroup(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    if (g.settings.only_admins_edit && g.my_role !== "admin" && (req.name || req.description !== undefined || req.avatar_path !== undefined)) {
      fail("forbidden", "Only admins can edit group info");
    }
    if (req.settings) {
      requireAdmin(g);
      g.settings = { ...g.settings, ...req.settings };
    }
    if (req.name !== undefined && req.name !== g.name) {
      g.name = req.name;
      addMessage(systemMessage(c.id, { type: "group_renamed", actor_name: "You", target_names: [], value: req.name }));
    }
    if (req.description !== undefined) g.description = req.description;
    if (req.avatar_path !== undefined) {
      g.avatar_path = req.avatar_path || null;
      addMessage(systemMessage(c.id, { type: "group_avatar_changed", actor_name: "You", target_names: [], value: null }));
    }
    emitGroup(c, g);
    return clone(g);
  },
  async addGroupMembers(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    requireAdmin(g);
    const added = req.account_ids.filter((id) => !g.members.some((m) => m.account_id === id)).map(contactOf);
    for (const ct of added) {
      g.members.push({ account_id: ct.account_id, number: ct.number, display_name: ct.display_name, avatar_path: ct.avatar_path, role: "member", is_me: false });
    }
    if (added.length) {
      addMessage(systemMessage(c.id, { type: "group_member_added", actor_name: "You", target_names: added.map((a) => a.display_name), value: null }));
    }
    emitGroup(c, g);
    return clone(g);
  },
  async removeGroupMember(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    requireAdmin(g);
    const mem = g.members.find((m) => m.account_id === req.account_id) ?? fail("not_found", "Member not found");
    g.members = g.members.filter((m) => m !== mem);
    addMessage(systemMessage(c.id, { type: "group_member_removed", actor_name: "You", target_names: [mem.display_name], value: null }));
    if (req.delete_messages) {
      for (const m of list(c.id).filter((x) => x.sender_account_id === mem.account_id && !x.deleted && x.kind !== "system")) {
        Object.assign(m, { deleted: true, text: null, attachments: [], deleted_by: "You" });
        emitMessage(m);
      }
    }
    emitGroup(c, g);
    return clone(g);
  },
  async setMemberLabel(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    const mem = g.members.find((m) => m.account_id === req.account_id) ?? fail("not_found", "Member not found");
    if (!mem.is_me) requireAdmin(g);
    else if (g.settings.labels_admins_only) requireAdmin(g);
    mem.label = req.label?.trim() ? req.label.trim() : null;
    emitGroup(c, g);
    return clone(g);
  },
  async setLabelsAdminsOnly(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    requireAdmin(g);
    g.settings.labels_admins_only = req.admins_only;
    emitGroup(c, g);
    return clone(g);
  },
  async endGroup(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    requireAdmin(g);
    g.ended = { by: ME_ID, by_name: "You", at: Date.now() };
    g.invite_link = null;
    g.public_name = null;
    g.public_link = null;
    addMessage(systemMessage(c.id, { type: "group_ended", actor_name: "You", target_names: [], value: null }));
    emitGroup(c, g);
    return clone(g);
  },
  async deleteEndedGroup(req) {
    await latency();
    await this.leaveGroup({ conversation_id: req.conversation_id });
    await this.deleteConversation({ conversation_id: req.conversation_id });
  },
  async setGroupAdmin(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    requireAdmin(g);
    const mem = g.members.find((m) => m.account_id === req.account_id) ?? fail("not_found", "Member not found");
    mem.role = req.admin ? "admin" : "member";
    addMessage(
      systemMessage(c.id, {
        type: req.admin ? "group_admin_granted" : "group_admin_revoked",
        actor_name: "You",
        target_names: [mem.display_name],
        value: null,
      }),
    );
    emitGroup(c, g);
    return clone(g);
  },
  async leaveGroup(req) {
    await latency();
    const { c, g } = groupConv(req.conversation_id);
    g.members = g.members.filter((m) => !m.is_me);
    g.my_role = null;
    c.left = true;
    c.is_admin = false;
    addMessage(systemMessage(c.id, { type: "group_member_left", actor_name: "You", target_names: [], value: null }));
    emitGroup(c, g);
  },

  // Voice calls need a real peer: the mock only records history.
  async callSignal() {
    await latency();
  },
  async recordCall(req) {
    await latency();
    const c = data().conversations.get(req.conversation_id) ?? fail("not_found", "Conversation not found");
    addMessage(
      systemMessage(c.id, {
        type: "call",
        actor_name: req.caller_account_id === ME_ID ? "You" : c.title,
        target_names: [],
        value: JSON.stringify({ status: req.status, duration_ms: req.duration_ms, video: !!req.video }),
      }),
    );
  },
  async getIceServers() {
    return { ice_servers: [], ttl: 0 };
  },
  async prepareIceServers() {
    return { ice_servers: [], ttl: 0 };
  },
  // The call log, from the call entries of the chats (as the core does).
  async callLog(req) {
    await latency();
    const rows = mockCallRows();
    return rows
      .filter((r) => req.filter !== "missed" || r.direction === "missed")
      .map((r) => ({ ...r, unseen: r.direction === "missed" && r.at > mockCallsSeenAt }));
  },
  async callLogUnseen() {
    return { unseen: mockCallRows().filter((r) => r.direction === "missed" && r.at > mockCallsSeenAt).length };
  },
  async callLogMarkSeen() {
    mockCallsSeenAt = Date.now();
    emit("call_log", { unseen: 0 });
    return { unseen: 0 };
  },
  async callLogDelete(req) {
    for (const [cid, msgs] of data().messages) {
      for (const m of msgs) if (req.message_ids.includes(m.id)) emit("message_deleted", { conversation_id: cid, message_id: m.id });
      data().messages.set(cid, msgs.filter((m) => !req.message_ids.includes(m.id)));
    }
    emit("call_log", { unseen: 0 });
  },
  async callLogClear() {
    for (const [cid, msgs] of data().messages) data().messages.set(cid, msgs.filter((m) => m.system?.type !== "call" && m.system?.type !== "group_call"));
    emit("call_log", { unseen: 0 });
  },
  // Direct file transfers need a real peer: the mock only keeps the entry.
  async fileTransferOffer(req) {
    await latency();
    const c = data().conversations.get(req.conversation_id) ?? fail("not_found", "Conversation not found");
    if (c.kind !== "direct") fail("invalid_input", "direct transfers are for one-to-one chats");
    const id = crypto.randomUUID();
    const m = systemMessage(c.id, {
      type: "file_transfer",
      actor_name: "You",
      target_names: [],
      value: JSON.stringify({ id, files: req.files, status: "offered", from_me: true, device: null }),
    });
    m.id = `sys-ft-${id}`;
    addMessage(m);
    return { transfer_id: id, message_id: m.id };
  },
  async fileTransferSignal() {
    await latency();
  },
  async fileTransferStatus(req) {
    const id = `sys-ft-${req.transfer_id}`;
    const m = [...data().messages.values()].flat().find((x) => x.id === id);
    if (!m?.system?.value) return fail("not_found", "no such transfer");
    const entry = JSON.parse(m.system.value) as { status: string; device: number | null };
    if (entry.status !== "offered" && entry.status !== "active") return;
    entry.status = req.status;
    if (req.device != null) entry.device = req.device;
    m.system = { ...m.system, value: JSON.stringify(entry) };
    emitMessage(m);
  },
  // Call ratings go nowhere in the mock.
  async callFeedback() {
    await latency();
  },
  // Group calls: the mock has no other participants; joining shows a call with only us.
  async groupCallStart(req) {
    await latency();
    const c = data().conversations.get(req.conversation_id) ?? fail("not_found", "Conversation not found");
    if (!c.group_id) fail("invalid", "not a group");
    mockGroupCall = {
      group_id: c.group_id ?? "",
      conversation_id: c.id,
      call_id: newId(),
      started_by: ME_ID,
      started_at: Date.now(),
      video: req.video,
      participants: [{ account_id: ME_ID, device_id: 1, me: true, relay: false }],
      joined: true,
      ringing: false,
      ended: false,
      max_participants: 8,
    };
    emit("group_call", mockGroupCall);
    return clone(mockGroupCall);
  },
  async groupCallJoin(req) {
    await latency();
    if (!mockGroupCall || mockGroupCall.call_id !== req.call_id) return fail("not_found", "this call is over");
    return clone(mockGroupCall);
  },
  async groupCallLeave(req) {
    await latency();
    const call = mockGroupCall;
    if (!call || call.conversation_id !== req.conversation_id) return;
    mockGroupCall = null;
    emit("group_call", { ...call, participants: [], joined: false, ended: true });
    addMessage(
      systemMessage(call.conversation_id, {
        type: "group_call",
        actor_name: "You",
        target_names: [],
        value: JSON.stringify({ duration_ms: Date.now() - call.started_at, joined: true }),
      }),
    );
  },
  async groupCallDecline() {
    await latency();
  },
  async groupCallHeartbeat() {},
  async groupCallsActive() {
    return mockGroupCall ? [clone(mockGroupCall)] : [];
  },
  async groupCallState(req) {
    return mockGroupCall?.conversation_id === req.conversation_id ? clone(mockGroupCall) : null;
  },
  // Conferences and recording need a real server: not in the demo.
  async groupCallRecording() {
    return fail("forbidden", "Recording is not available in the demo");
  },
  async createConference() {
    return fail("forbidden", "Conferences are not available in the demo");
  },
  async listConferences() {
    return [];
  },
  async getConference() {
    return null;
  },
  async cancelConference() {
    return fail("forbidden", "Conferences are not available in the demo");
  },
  // Call links need a real server too.
  async createCallLink() {
    return fail("forbidden", "Call links are not available in the demo");
  },
  async listCallLinks() {
    return [];
  },
  async getCallLink() {
    return null;
  },
  async updateCallLink() {
    return fail("forbidden", "Call links are not available in the demo");
  },
  async resetCallLink() {
    return fail("forbidden", "Call links are not available in the demo");
  },
  async setCallLinkOn() {
    return fail("forbidden", "Call links are not available in the demo");
  },
  async deleteCallLink() {
    return fail("forbidden", "Call links are not available in the demo");
  },
  async recordingBegin() {
    return fail("forbidden", "Recording is not available in the demo");
  },
  async recordingAppend() {
    return fail("forbidden", "Recording is not available in the demo");
  },
  async recordingFinish() {
    return fail("forbidden", "Recording is not available in the demo");
  },
  async recordingsList() {
    return [];
  },
  async recordingDelete() {},
  async recordingSend() {
    return fail("forbidden", "Recording is not available in the demo");
  },
  async recordingExport() {},
  async groupCallSignal() {
    await latency();
  },
  // The demo has no media server: its group calls are never large.
  async groupCallSfu() {
    return fail("not_found", "not in a large call");
  },
  async groupCallSfuJoin() {
    return fail("not_found", "not in a large call");
  },
  async groupCallKeys() {
    return [];
  },
};

// Debug helpers for manual testing in the browser console.
if (typeof window !== "undefined") {
  (window as unknown as { __chatappMock: unknown }).__chatappMock = {
    emit,
    incoming: simulateIncoming,
    loggedOut: (reason: "device_removed" | "account_deleted" | "logout" = "device_removed") => {
      writeSession(false);
      timers.forEach(clearTimeout);
      timers = [];
      db = null;
      emit("logged_out", { reason });
    },
  };
}
