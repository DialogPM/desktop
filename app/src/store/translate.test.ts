// Translation of received messages with a stand-in for the native side, which knows a language by
// its start ("en: ...") and translates by writing "ro<" in front: when there is a button, what a
// click does, the question, what happens by itself, the settings, and the web client without it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KeptTranslation, MtEvent, TextRange } from "../lib/backend";
import type { Message } from "../lib/types";

const web = vi.hoisted(() => ({ IS_WEB: false }));
const lang = vi.hoisted(() => ({ language: "ro" }));
const handlers = vi.hoisted(() => new Map<string, ((p: unknown) => void)[]>());
const app = vi.hoisted(() => ({ messages: {} as Record<string, Message>, convMessages: {} as Record<string, { ids: string[] }> }));
const voice = vi.hoisted(() => ({ transcripts: {} as Record<string, { state: string; text: string }> }));
const side = vi.hoisted(() => ({
  missing: null as string | null,
  here: new Set<string>(),
  ok: true,
  kept: new Map<string, { source: string; translation: KeptTranslation }>(),
  ui: new Map<string, string>(),
}));
const api = vi.hoisted(() => ({
  mtStatus: vi.fn(async () => ({ missing: side.missing, langs: ["ro", "en", "de", "hu", "it"].map((code) => ({ code, on_disk: side.here.has(code) ? 9 : 0 })) })),
  mtPair: vi.fn(async ({ from }: { from: string }) => ({ status: from === "xx" ? "unavailable" : side.here.has(from) ? "installed" : "download" })),
  mtDownload: vi.fn(async ({ from }: { from: string }) => void side.here.add(from)),
  mtDownloadStop: vi.fn(async () => null),
  mtDelete: vi.fn(async ({ lang: l }: { lang: string }) => void side.here.delete(l)),
  mtProbe: vi.fn(async () => ({ seconds: side.ok ? 0.1 : 9, ok: side.ok })),
  mtDetect: vi.fn(async ({ text, before, own, to, picked }: { text: string; before: string[]; own: string[]; to: string; picked?: boolean }) => {
    const found = /^(\w\w): /.exec([text, ...before].find((t) => /^\w\w: /.test(t)) ?? "")?.[1] ?? null;
    const guess = found && !own.includes(found) ? found : null;
    if (picked) return { offer: null, guess: found === to ? null : found };
    return { offer: text.endsWith("?!") ? null : guess, guess };
  }),
  mtTranslate: vi.fn(async ({ text, to, mentions }: { id: string; to: string; text: string; mentions: TextRange[] }) => ({
    text: `${to}< ${text}`,
    numbers_differ: text.includes("7"),
    mentions: mentions.map(([s, n]): TextRange => [s + 4, n]),
  })),
  mtCancel: vi.fn(async () => null),
  translationGet: vi.fn(async ({ message_id, source, to }: { message_id: string; source: string; to?: string }) => {
    const k = side.kept.get(message_id);
    return k?.source === source && (to ? k.translation.to === to : k.translation.picked) ? k.translation : null;
  }),
  translationSet: vi.fn(async (r: { message_id: string; source: string; translation: KeptTranslation }) => !!side.kept.set(r.message_id, r)),
  localUiGet: vi.fn(async ({ key }: { key: string }) => side.ui.get(key) ?? null),
  localUiSet: vi.fn(async ({ key, value }: { key: string; value: string }) => void side.ui.set(key, value)),
  sendMessage: vi.fn(),
}));

vi.mock("../lib/ipc", () => web);
vi.mock("../i18n", () => ({ default: Object.assign(lang, { t: (k: string) => k }) }));
vi.mock("./app", () => ({ getApp: () => app }));
vi.mock("./voiceText", () => ({ useVoiceText: { getState: () => voice } }));
vi.mock("../lib/api", () => ({
  api,
  onEvent: async (name: string, h: (p: unknown) => void) => {
    handlers.set(name, [...(handlers.get(name) ?? []), h]);
    return () => undefined;
  },
  parseError: (e: unknown) => ({ code: String(e).split(":")[0], message: String(e) }),
}));

const emit = (name: string, p: unknown = null) => handlers.get(name)?.forEach((h) => h(p));
const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

type Store = typeof import("./translate");
let v: Store;
const s = () => v.useTranslate.getState();
let at = 0;

/** A message of Ana's, the newest one of its chat. */
function message(id: string, text: string | null, more: Partial<Message> = {}): Message {
  const m = { id, conversation_id: "c1", sender_account_id: "ana", sent_at: ++at, outgoing: false, deleted: false, kind: "text", text, ...more } as Message;
  app.messages[id] = m;
  (app.convMessages[m.conversation_id] ??= { ids: [] }).ids.push(id);
  return m;
}
const of = (m: Message) => v.translatableOf(m)!;
/** It comes on screen. */
async function look(m: Message) {
  const t = v.translatableOf(m);
  if (t) await v.look(t);
  await settle();
}
const button = (m: Message) => v.offers(s(), v.translatableOf(m));
const shown = (m: Message) => v.shownOf(s(), m)?.text ?? m.text;
/** Does not wait for a translation that takes longer. */
const click = async (m: Message) => {
  void v.toggle(of(m));
  await settle();
};

async function start() {
  vi.resetModules();
  handlers.clear();
  v = await import("./translate");
  await v.loadTranslate();
}

beforeEach(async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, x: string) => void saved.set(k, x) });
  vi.stubGlobal("__APP_VERSION__", "1.0.0");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.clearAllMocks();
  Object.assign(app, { messages: {}, convMessages: {} });
  voice.transcripts = {};
  Object.assign(side, { missing: null, here: new Set(["en"]), ok: true });
  side.kept.clear();
  side.ui.clear();
  web.IS_WEB = false;
  lang.language = "ro";
  await start();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the button", () => {
  it("is under received messages in another language only", async () => {
    const yes = message("1", "en: hello there");
    const no = [
      message("2", "ro: bună ziua"),
      message("3", "👍"),
      message("4", "en: mine", { outgoing: true }),
      message("5", "en: gone", { deleted: true }),
      message("6", "en: once", { view_once: {} as Message["view_once"] }),
      message("7", "en: a poll", { poll: {} as Message["poll"] }),
      message("8", null),
      message("9", "en: joined", { kind: "system" }),
      message("10", "en: an assistant", { assistant: "notice" }),
    ];
    expect(button(yes)).toBe(false);
    for (const m of [yes, ...no]) await look(m);
    expect(button(yes)).toBe(true);
    expect(no.filter(button)).toEqual([]);
    expect(shown(yes)).toBe("en: hello there");
    expect(api.mtTranslate).not.toHaveBeenCalled();
  });

  it("is nowhere on a computer that cannot translate, nor is the menu entry", async () => {
    side.missing = "memory";
    await start();
    const m = message("1", "en: hello there");
    await look(m);
    expect([button(m), v.canAsk(s(), m), v.isPossible(s())]).toEqual([false, false, false]);
    expect(api.mtDetect).not.toHaveBeenCalled();
  });

  it("is not in the web client, which asks nothing of the native side", async () => {
    web.IS_WEB = true;
    vi.clearAllMocks();
    await start();
    v.ensureTranslate();
    await v.loadTranslateChats();
    const m = message("1", "en: hello there");
    await look(m);
    expect([button(m), v.canAsk(s(), m), v.isPossible(s())]).toEqual([false, false, false]);
    for (const f of Object.values(api)) expect(f).not.toHaveBeenCalled();
  });

  it("goes with the languages the user reads, the chat, and its own switch", async () => {
    const m = message("1", "en: hello there");
    await look(m);
    v.addOwn("en");
    await look(m);
    expect(button(m)).toBe(false);
    v.removeOwn("en");
    await look(m);
    expect(button(m)).toBe(true);
    v.setChat("c1", "never");
    expect(button(m)).toBe(false);
    v.setChat("c1", null);
    v.setButton(false);
    expect([button(m), v.canAsk(s(), m)]).toEqual([false, true]);
  });

  it("is not there when the app is in a language that has no models", async () => {
    lang.language = "sw";
    const m = message("1", "en: hello there");
    await look(m);
    expect([v.targetOf(s()), button(m)]).toEqual([null, false]);
  });

  it("a message is judged once, together with what the same person wrote before", async () => {
    message("1", "en: we wait");
    message("2", "de: ich auch", { sender_account_id: "ion" });
    message("3", "en: mine", { outgoing: true });
    const m = message("4", "hurry");
    await Promise.all([look(m), look(m)]);
    await look(m);
    expect(api.mtDetect).toHaveBeenCalledTimes(1);
    expect(api.mtDetect.mock.calls[0][0]).toMatchObject({ text: "hurry", before: ["en: we wait"], own: ["ro"], to: "ro" });
    expect(button(m)).toBe(true);
  });
});

describe("replies", () => {
  const quote = (m: Message) => ({ id: m.id, sender_name: "", kind: "text", text: m.text, thumbnail: null }) as Message["reply_to"];

  it("a received one is judged by its own text, not by the one it quotes", async () => {
    const mine = message("1", "ro: unde ne vedem", { outgoing: true });
    const plain = message("2", "en: at the station");
    const reply = message("3", "en: at the station", { reply_to: quote(mine) });
    const own = message("4", "ro: la gară", { reply_to: quote(plain) });
    for (const m of [plain, reply, own]) await look(m);
    expect([plain, reply, own].map(button)).toEqual([true, true, false]);
  });

  it("the button stays when the user answers, and is under what comes after", async () => {
    const a = message("1", "en: how are you");
    const b = message("2", "en: are you coming");
    for (const m of [a, b]) await look(m);
    await click(b);
    const mine = message("3", "ro: vin imediat", { outgoing: true, reply_to: quote(a) });
    emit("message", { conversation_id: "c1", message: mine, is_new_incoming: false });
    // The rows are drawn anew.
    for (const m of [a, b]) {
      v.leave(m.id);
      await look(m);
    }
    const c = message("4", "en: see you there", { reply_to: quote(mine) });
    emit("message", { conversation_id: "c1", message: c, is_new_incoming: true });
    await look(c);
    expect([a, b, mine, c].map(button)).toEqual([true, true, false, true]);
    expect(shown(b)).toBe("ro< en: are you coming");
  });
});

describe("a click", () => {
  it("puts the translation in place, the next one the original; it is kept", async () => {
    const m = message("1", "en: hello @Ana", { mentions: [{ account_id: "a", start: 10, length: 4 }] });
    await look(m);
    await click(m);
    expect(v.shownOf(s(), m)).toMatchObject({ text: "ro< en: hello @Ana", from: "en", mentions: [{ account_id: "a", start: 14, length: 4 }] });
    await click(m);
    expect(shown(m)).toBe(m.text);
    await click(m);
    expect(shown(m)).toBe("ro< en: hello @Ana");
    expect(api.mtTranslate).toHaveBeenCalledTimes(1);
    // After a restart the core has it.
    await start();
    await look(m);
    await click(m);
    expect(shown(m)).toBe("ro< en: hello @Ana");
    expect(api.mtTranslate).toHaveBeenCalledTimes(1);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("gets the language first, shows how far it is, tries the computer once", async () => {
    let finish = () => undefined as void;
    api.mtDownload.mockImplementationOnce(({ from }) => new Promise((r) => (finish = () => (side.here.add(from), r()))));
    const m = message("1", "de: guten Tag");
    await look(m);
    await click(m);
    expect(s().downloading).toEqual({ from: "de", to: "ro" });
    emit("mt", { type: "download", from: "de", to: "ro", received: 5, total: 20 } satisfies MtEvent);
    emit("mt", { type: "download", from: "hu", to: "ro", received: 9, total: 20 } satisfies MtEvent);
    expect([s().received, s().total]).toEqual([5, 20]);
    finish();
    await settle();
    expect([shown(m), s().downloading, s().langs.de]).toEqual(["ro< de: guten Tag", null, 9]);
    const next = message("2", "de: und du");
    await look(next);
    await click(next);
    expect([api.mtDownload.mock.calls.length, api.mtProbe.mock.calls.length]).toEqual([1, 1]);
  });

  it("while it downloads or translates stops it and leaves the original", async () => {
    let fail = (_: string) => undefined as void;
    api.mtDownload.mockImplementationOnce(() => new Promise((_, no) => (fail = no)));
    const m = message("1", "de: guten Tag");
    await look(m);
    await click(m);
    await click(m);
    expect(api.mtDownloadStop).toHaveBeenCalledTimes(1);
    fail("cancelled: stopped");
    await settle();
    expect([shown(m), v.translationOf(s(), of(m))]).toEqual([m.text, undefined]);

    side.here.add("de");
    let done = (_: { text: string; numbers_differ: boolean; mentions: TextRange[] }) => undefined as void;
    api.mtTranslate.mockImplementationOnce(() => new Promise((r) => (done = r)));
    await click(m);
    expect(v.translationOf(s(), of(m))?.state).toBe("working");
    const { id } = api.mtTranslate.mock.calls[0][0];
    await click(m);
    expect(api.mtCancel).toHaveBeenCalledWith({ id });
    done({ text: "late", numbers_differ: false, mentions: [] });
    await settle();
    expect([shown(m), side.kept.size]).toEqual([m.text, 0]);
    // Asked again it has a name of its own: the first try may still be ending.
    await click(m);
    expect(shown(m)).toBe("ro< de: guten Tag");
    expect(api.mtTranslate.mock.calls[1][0].id).not.toBe(id);
  });

  it("that fails keeps the message and says so; the next one tries again", async () => {
    const m = message("1", "en: hello there");
    await look(m);
    for (const [error, note] of [["failed: x", "translate.failed"], ["too_long: x", "translate.tooLong"]]) {
      api.mtTranslate.mockRejectedValueOnce(error);
      await click(m);
      expect(v.translationOf(s(), of(m))).toMatchObject({ state: "failed", note });
      expect(shown(m)).toBe(m.text);
    }
    await click(m);
    expect(shown(m)).toBe("ro< en: hello there");
  });

  it("whose download fails says why", async () => {
    const m = message("1", "de: guten Tag");
    await look(m);
    for (const [error, note] of [["no_space: x", "voiceText.noSpace"], ["network: x", "voiceText.downloadFailed"]]) {
      api.mtDownload.mockRejectedValueOnce(error);
      await click(m);
      expect(v.translationOf(s(), of(m))?.note).toBe(note);
    }
    expect(v.questionIn(s(), "c1")).toBeNull();
  });

  it("on a computer found too slow: it goes away until it is tried again or the app is newer", async () => {
    side.ok = false;
    const m = message("1", "en: hello there");
    await look(m);
    await click(m);
    expect([button(m), v.isCapable(s()), v.isPossible(s()), v.isTooSlow(s())]).toEqual([false, false, true, true]);
    side.ok = true;
    v.retrySpeed();
    await click(m);
    expect(shown(m)).toBe("ro< en: hello there");
    v.useTranslate.setState((x) => ({ prefs: { ...x.prefs, speed: "below 0.9.0" } }));
    expect(v.isCapable(s())).toBe(true);
  });

  it("only counts a speed test that had the window on screen", async () => {
    const page = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal("document", page);
    api.mtProbe.mockImplementationOnce(async () => {
      page.hidden = true;
      page.dispatchEvent(new Event("visibilitychange"));
      return { seconds: 9, ok: false };
    });
    const m = message("1", "en: hello there");
    await look(m);
    await click(m);
    expect([s().testing, api.mtProbe.mock.calls.length]).toEqual([true, 1]);
    page.hidden = false;
    page.dispatchEvent(new Event("visibilitychange"));
    await settle();
    expect([s().prefs.speed, api.mtProbe.mock.calls.length, shown(m)]).toEqual(["ok", 2, "ro< en: hello there"]);
  });

  it("knows that numbers may differ", async () => {
    const m = message("1", "en: at 7 sharp");
    await look(m);
    await click(m);
    expect(v.shownOf(s(), m)?.numbersDiffer).toBe(true);
  });

  it("in the menu translates also where there is no button, by the likeliest language", async () => {
    const m = message("1", "en: ok?!");
    const unknown = message("2", "hm");
    await look(m);
    expect(button(m)).toBe(false);
    await v.ask(of(m));
    expect(shown(m)).toBe("ro< en: ok?!");
    app.convMessages = {};
    await v.ask(of(unknown));
    expect(v.translationOf(s(), of(unknown))?.note).toBe("translate.unknown");
  });
});

describe("into another language", () => {
  const hasPick = (m: Message) => v.canPick(s(), m);

  it("a message without a button is translated in place, and back; the default stays", async () => {
    const m = message("1", "ro: bună ziua");
    await look(m);
    expect([button(m), hasPick(m), hasPick(message("2", "en: mine", { outgoing: true })), hasPick(message("3", null))]).toEqual([false, true, false, false]);
    await v.pick(of(m), "en");
    expect([shown(m), button(m)]).toEqual(["en< ro: bună ziua", true]);
    expect(v.translationOf(s(), of(m))).toMatchObject({ from: "ro", to: "en", picked: true });
    expect([v.targetOf(s()), s().prefs.to, s().prefs.skip, v.questionIn(s(), "c1")]).toEqual(["ro", null, [], null]);
    await click(m);
    expect([shown(m), button(m)]).toEqual([m.text, true]);
    await click(m);
    expect(shown(m)).toBe("en< ro: bună ziua");
    expect(api.mtTranslate).toHaveBeenCalledTimes(1);
  });

  it("is remembered with the message; the default one never shows in its place", async () => {
    const [a, b] = [message("1", "ro: bună ziua"), message("2", "en: hello")];
    await look(a);
    await look(b);
    await click(b);
    await v.pick(of(a), "en");
    await v.pick(of(b), "de");
    expect(shown(b)).toBe("de< en: hello");
    await start();
    for (const m of [a, b]) await look(m);
    expect([shown(a), button(a), shown(b)]).toEqual([a.text, true, b.text]);
    await click(a);
    await click(b);
    expect([shown(a), shown(b)]).toEqual(["en< ro: bună ziua", "de< en: hello"]);
    expect(api.mtTranslate).toHaveBeenCalledTimes(3);
    // Back to the default one.
    await v.pick(of(b), "ro");
    expect(shown(b)).toBe("ro< en: hello");
  });

  it("a translation kept as the default one is not taken for a picked one", async () => {
    const m = message("1", "en: hello");
    await look(m);
    await click(m);
    v.setTarget("de");
    await look(m);
    expect(v.translationOf(s(), of(m))).toBeUndefined();
    await click(m);
    expect(shown(m)).toBe("de< en: hello");
  });

  it("comes before what happens by itself after a restart; “Stop” takes it back", async () => {
    const m = message("1", "en: hello");
    await v.pick(of(m), "de");
    await start();
    v.setAuto(true);
    await Promise.all([look(m), look(m)]);
    expect(shown(m)).toBe("de< en: hello");
    expect(api.mtTranslate).toHaveBeenCalledTimes(1);
    v.stopAuto("c1", "en");
    expect(shown(m)).toBe(m.text);
  });

  it("says so when the message is in that language already, or in an unknown one", async () => {
    const [a, b] = [message("1", "hm"), message("2", "ro: bună ziua")];
    for (const m of [a, b]) {
      await v.pick(of(m), "ro");
      expect(v.translationOf(s(), of(m))).toMatchObject({ state: "failed", note: "translate.unknown" });
      expect([shown(m), button(m)]).toEqual([m.text, true]);
    }
    expect(api.mtTranslate).not.toHaveBeenCalled();
  });

  it("gets the language first; a failed download is repeated for the same language", async () => {
    const m = message("1", "de: guten Tag");
    await look(m);
    api.mtDownload.mockRejectedValueOnce("network: x");
    await v.pick(of(m), "en");
    expect(v.translationOf(s(), of(m))?.note).toBe("voiceText.downloadFailed");
    await click(m);
    expect(shown(m)).toBe("en< de: guten Tag");
    expect(api.mtDownload.mock.calls.map(([r]) => r)).toEqual([{ from: "de", to: "en" }, { from: "de", to: "en" }]);
  });

  it("takes the place of a translation that is going on", async () => {
    let done = (_: { text: string; numbers_differ: boolean; mentions: TextRange[] }) => undefined as void;
    api.mtTranslate.mockImplementationOnce(() => new Promise((r) => (done = r)));
    const m = message("1", "en: hello");
    await look(m);
    await click(m);
    await v.pick(of(m), "de");
    expect(api.mtCancel).toHaveBeenCalledWith({ id: api.mtTranslate.mock.calls[0][0].id });
    done({ text: "late", numbers_differ: false, mentions: [] });
    await settle();
    expect([shown(m), side.kept.get("1")?.translation.to]).toEqual(["de< en: hello", "de"]);
  });

  it("the default language and those picked last come first, also after a restart", async () => {
    const m = message("1", "en: hello");
    for (const l of ["de", "hu", "it", "ro", "de", "xx"]) await v.pick(of(m), l);
    await start();
    expect([s().prefs.recent, v.firstPicks(s())]).toEqual([["de", "ro", "it"], ["ro", "de", "it"]]);
  });

  it("is there without a default language; not in the web client or on a computer that cannot translate", async () => {
    lang.language = "sw";
    const m = message("1", "en: hello");
    expect([v.canAsk(s(), m), hasPick(m)]).toEqual([false, true]);
    await v.pick(of(m), "de");
    expect([shown(m), button(m)]).toEqual(["de< en: hello", true]);
    side.missing = "memory";
    await v.loadTranslate();
    expect(hasPick(m)).toBe(false);
    side.missing = null;
    web.IS_WEB = true;
    await start();
    v.useTranslate.setState({ loaded: true, langs: { de: 1 } });
    expect(hasPick(m)).toBe(false);
  });

  it("works for the words of a voice message", async () => {
    const m = message("1", null, { kind: "voice" });
    expect(hasPick(m)).toBe(false);
    voice.transcripts["1"] = { state: "done", text: "en: hello" };
    expect(hasPick(m)).toBe(true);
    await v.pick(of(m), "de");
    expect(shown(m)).toBe("de< en: hello");
  });
});

describe("by itself", () => {
  it("is asked once for a language; yes translates what is there and what comes", async () => {
    const [a, b] = [message("1", "en: one"), message("2", "en: two")];
    await look(a);
    await look(b);
    await click(a);
    expect(v.questionIn(s(), "c1")).toBe("en");
    v.answer("c1", true);
    expect(v.questionIn(s(), "c1")).toBeNull();
    await look(b);
    expect([shown(b), v.autoIn(s(), "c1"), v.isAuto(s()), v.onlyFrom(s())]).toEqual(["ro< en: two", "en", true, ["en"]]);
  });

  it("no is for good, for that language alone", async () => {
    const [a, b] = [message("1", "en: one"), message("2", "en: two")];
    await look(a);
    await click(a);
    v.answer("c1", false);
    await start();
    await look(b);
    await click(b);
    expect([v.questionIn(s(), "c1"), v.isAuto(s())]).toEqual([null, false]);
    side.here.add("de");
    const c = message("3", "de: drei");
    await look(c);
    await click(c);
    expect(v.questionIn(s(), "c1")).toBe("de");
  });

  it("“Stop” ends it: the originals are back, one click from the translation", async () => {
    v.useTranslate.setState((x) => ({ prefs: { ...x.prefs, always: ["en"] } }));
    const m = message("1", "en: one");
    await look(m);
    expect(shown(m)).toBe("ro< en: one");
    v.stopAuto("c1", "en");
    expect([shown(m), v.autoIn(s(), "c1"), v.isAuto(s()), button(m)]).toEqual([m.text, null, false, true]);
    await click(m);
    expect(shown(m)).toBe("ro< en: one");
    expect(api.mtTranslate).toHaveBeenCalledTimes(1);
  });

  it("with every language on, “Stop” leaves out one", async () => {
    side.here.add("de");
    v.setAuto(true);
    const [a, b] = [message("1", "en: one"), message("2", "de: zwei")];
    await look(a);
    await look(b);
    expect([shown(a), shown(b), v.autoIn(s(), "c1")]).toEqual(["ro< en: one", "ro< de: zwei", "de"]);
    v.stopAuto("c1", "de");
    expect([shown(a), shown(b), s().prefs.auto, s().prefs.off]).toEqual(["ro< en: one", b.text, true, ["de"]]);
  });

  it("the newest message comes first, and one that left the screen is passed over", async () => {
    v.setAuto(true);
    let first = () => undefined as void;
    api.mtTranslate.mockImplementationOnce(({ text }) => new Promise((r) => (first = () => r({ text, numbers_differ: false, mentions: [] }))));
    const all = ["1", "2", "3", "4"].map((id) => message(id, `en: ${id}`));
    for (const m of all) await look(m);
    v.leave("3");
    first();
    await settle();
    expect(api.mtTranslate.mock.calls.map(([r]) => r.text)).toEqual(["en: 1", "en: 4", "en: 2"]);
  });

  it("never downloads a language or shows an error", async () => {
    v.setAuto(true);
    const [a, b] = [message("1", "de: eins"), message("2", "en: two")];
    api.mtTranslate.mockRejectedValueOnce("failed: x");
    await look(a);
    await look(b);
    await look(b);
    expect(api.mtDownload).not.toHaveBeenCalled();
    expect(api.mtTranslate).toHaveBeenCalledTimes(1);
    expect(s().translations).toEqual({});
    // Asked for, the language comes, and with it what waited for it.
    const c = message("3", "de: drei");
    await look(c);
    await click(c);
    await look(a);
    expect([shown(a), shown(c)]).toEqual(["ro< de: eins", "ro< de: drei"]);
  });

  it("one chat can be left out, or be the only one; the choice is in the database", async () => {
    v.setChat("c1", "always");
    const [here, there] = [message("1", "en: here"), message("2", "en: there", { conversation_id: "c2" })];
    await look(here);
    await look(there);
    expect([shown(here), shown(there)]).toEqual(["ro< en: here", there.text]);
    await start();
    expect(s().chats).toEqual({});
    await v.loadTranslateChats();
    expect(s().chats).toEqual({ c1: "always" });
    v.stopAuto("c1", "en");
    expect(side.ui.get("translate_chats")).toBe("{}");
  });

  it("the rules, in their order", () => {
    const p = { ...s().prefs, always: ["en"], off: ["de"] };
    expect(v.translateRule(p, "en", "never")).toBe("never");
    expect(v.translateRule(p, "de", "always")).toBe("auto");
    expect(v.translateRule(p, "en", undefined)).toBe("auto");
    expect(v.translateRule(p, "hu", undefined)).toBe("offer");
    expect(v.translateRule({ ...p, auto: true }, "hu", undefined)).toBe("auto");
    expect(v.translateRule({ ...p, auto: true }, "de", undefined)).toBe("offer");
  });
});

describe("voice messages", () => {
  it("are translated from what was written down", async () => {
    const m = message("1", null, { kind: "voice" });
    expect(v.canAsk(s(), m)).toBe(false);
    voice.transcripts["1"] = { state: "running", text: "en: he" };
    expect(v.translatableOf(m)).toBeNull();
    voice.transcripts["1"] = { state: "done", text: "en: hello" };
    await look(m);
    await click(m);
    expect(shown(m)).toBe("ro< en: hello");
    // Written down again in another language: another text.
    voice.transcripts["1"] = { state: "done", text: "de: hallo" };
    expect(shown(m)).toBeNull();
  });
});

describe("what does not stay", () => {
  it("a deleted message, an edited text, and an account that was left", async () => {
    const [a, b, c] = [message("1", "en: one"), message("2", "en: two"), message("3", "en: three")];
    for (const m of [a, b, c]) {
      await look(m);
      await click(m);
    }
    emit("message_deleted", { conversation_id: "c1", message_id: "1" });
    emit("message", { message: { ...b, deleted: true } });
    expect(Object.keys(s().translations)).toEqual(["3"]);
    const edited = { ...c, text: "en: four" };
    expect([shown(edited), button(edited)]).toEqual(["en: four", false]);
    v.setChat("c1", "always");
    emit("logged_out");
    expect(s()).toMatchObject({ translations: {}, judged: {}, chats: {}, questions: {}, alone: {} });
  });
});

describe("the settings", () => {
  it("another language to translate into; the one before stays among those the user reads", async () => {
    const m = message("1", "en: hello");
    await look(m);
    await click(m);
    v.setTarget("de");
    expect([shown(m), v.targetOf(s()), v.ownLangs(s())]).toEqual([m.text, "de", ["de", "ro"]]);
    v.setTarget("ro");
    expect(v.ownLangs(s())).toEqual(["ro", "de"]);
  });

  it("are kept on this computer; a language can be deleted", async () => {
    v.setAuto(true);
    v.addOwn("it");
    v.setButton(false);
    await start();
    expect(s().prefs).toMatchObject({ auto: true, skip: ["it"], button: false });
    expect(s().langs.en).toBe(9);
    await v.deleteLang("en");
    expect(s().langs.en).toBe(0);
  });
});
