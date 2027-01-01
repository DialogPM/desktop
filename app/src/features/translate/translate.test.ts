// What translation shows: the button on the time row of a bubble and on the text of a voice
// message, what is under the messages, the quick settings, the settings page and the menus.

import { MantineProvider } from "@mantine/core";
import { readdirSync, readFileSync } from "node:fs";
import { createElement, type ComponentType, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Message } from "../../lib/types";

const web = vi.hoisted(() => ({ IS_WEB: false }));
const modals = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn(), openConfirmModal: vi.fn() }));
const hold = vi.hoisted(() => ({ now: () => undefined as void, fired: false }));
const settings = vi.hoisted(() => ({ openSettings: vi.fn() }));
const app = vi.hoisted(() => ({ messages: {}, convMessages: {}, contacts: {}, groups: {}, conversations: { c1: { id: "c1", kind: "direct", title: "Ana" }, g1: { id: "g1", kind: "group", title: "Munte" } } }));

vi.mock("../../lib/ipc", () => web);
vi.mock("../../lib/api", () => ({
  api: { mtStatus: () => new Promise(() => undefined), localUiSet: async () => null },
  IS_TAURI: false,
  USE_MOCK: false,
  onEvent: async () => () => undefined,
  parseError: (e: unknown) => ({ code: "", message: String(e) }),
}));
const words = (k: string, o?: Record<string, unknown>) => (o ? `${k} ${Object.values(o).join(" ")}` : k);
vi.mock("../../i18n", () => ({ LANGUAGES: [], default: { language: "en", t: (k: string) => k } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: words }) }));
vi.mock("../../lib/hooks", () => ({
  useLocale: () => "en",
  useLongPress: (f: () => void) => {
    hold.now = f;
    return {
      handlers: { onPointerDown: () => undefined, onPointerMove: () => undefined, onPointerUp: () => undefined, onPointerCancel: () => undefined, onPointerLeave: () => undefined },
      consumeClick: () => hold.fired,
    };
  },
}));
vi.mock("../../lib/platform", () => ({ openExternal: vi.fn(), copyText: vi.fn(async () => false) }));
vi.mock("@mantine/modals", () => ({ modals }));
vi.mock("../../store/actions", () => settings);
vi.mock("../../store/app", () => ({ getApp: () => app, useApp: (f: (s: unknown) => unknown) => f(app) }));
vi.mock("../conversation/attachmentActions", () => ({ downloadAttachment: vi.fn() }));
// Rendered on the server, a store gives its first state; here it is to give the present one.
vi.mock("zustand", async (original) => {
  const { createStore } = await original<typeof import("zustand")>();
  const make = (init: Parameters<typeof createStore>[0]) => {
    const store = createStore(init as never) as { getState: () => unknown };
    return Object.assign((pick?: (s: unknown) => unknown) => (pick ? pick(store.getState()) : store.getState()), store);
  };
  return { createStore, create: (init?: never) => (init ? make(init) : make) };
});

type Store = typeof import("../../store/translate");
type Lines = typeof import("./TranslateLine");
let v: Store;
let line: Lines;
const html = <P extends object>(c: ComponentType<P>, props: P) =>
  renderToStaticMarkup(createElement(MantineProvider, null, createElement(c as ComponentType<object>, props))).replace(/<style.*?<\/style>/gs, "");
const message = (more: Partial<Message> = {}) => ({ id: "m1", conversation_id: "c1", sender_account_id: "ana", sent_at: 1, kind: "text", text: "Hallo", ...more }) as Message;
const prefs = (p: object) => v.useTranslate.setState((s) => ({ prefs: { ...s.prefs, ...p } }));
const translated = (more: object = {}) =>
  v.useTranslate.setState({
    translations: { m1: { state: "done", source: "Hallo", from: "de", to: "en", picked: false, text: "Hello", mentions: [], numbersDiffer: false, shown: true, alone: false, ...more } },
  });
const row = (m = message()) => html(line.TranslateLine, { message: m, children: createElement("i", null, "12:30") });

async function start() {
  vi.resetModules();
  v = await import("../../store/translate");
  line = await import("./TranslateLine");
  v.useTranslate.setState({ loaded: true, missing: null, langs: { en: 0, de: 18e6, ro: 0, hu: 0 }, judged: { m1: { source: "Hallo", offer: "de", guess: "de" } } });
}

beforeEach(async () => {
  vi.stubGlobal("__APP_VERSION__", "1.0.0");
  vi.clearAllMocks();
  web.IS_WEB = false;
  hold.fired = false;
  await start();
});

describe("on the time row", () => {
  it("the icon alone, before the time, with what it does as its name", () => {
    const h = row();
    expect(h).toMatch(/<button[^>]*aria-pressed="false"[^>]*aria-label="translate\.label English"/);
    expect(h).not.toContain("translate-says");
    expect(h.indexOf("translate-btn")).toBeLessThan(h.indexOf("12:30"));
  });

  it("only the time where there is nothing to translate", () => {
    const plain = html((() => createElement("i", null, "12:30")) as ComponentType<object>, {});
    expect(row(message({ outgoing: true }))).toBe(plain);
    v.useTranslate.setState({ judged: {} });
    expect(row()).toBe(plain);
    v.useTranslate.setState({ judged: { m1: { source: "Hallo", offer: "de", guess: "de" } }, missing: "memory" });
    expect(row()).toBe(plain);
  });

  it("“Translated”, pressed, while the translation is shown; numbers may differ", () => {
    translated();
    expect(row()).toMatch(/data-on="true"[^>]*aria-pressed="true"[^>]*aria-label="translate\.labelDone German"/);
    expect(row()).toContain("translate.done");
    expect(row()).not.toContain("translate.numbers");
    translated({ numbersDiffer: true });
    expect(row()).toContain("translate.done · translate.numbers");
    translated({ shown: false });
    expect(row()).toContain('aria-pressed="false"');
  });

  it("how far the language is, that it translates, and what went wrong", () => {
    translated({ state: "loading", shown: false });
    v.useTranslate.setState({ downloading: { from: "de", to: "en" }, received: 5, total: 20 });
    expect(row()).toMatch(/translate\.getting.*25%/);
    expect(row()).not.toContain("aria-pressed");
    v.useTranslate.setState({ downloading: null, testing: true });
    expect(row()).toContain("voiceText.checking");
    translated({ state: "working", shown: false });
    expect(row()).toContain("translate.working");
    translated({ state: "working", shown: false, alone: true });
    expect(row()).not.toContain("translate-says");
    translated({ state: "failed", shown: false, note: "translate.tooLong" });
    expect(row()).toMatch(/role="alert">translate\.tooLong/);
  });

  it("a click translates; holding it, the other mouse button and Shift+Enter open the quick settings", async () => {
    const press = (line.TranslateButton({ text: v.translatableOf(message())! }) as ReactElement<Record<string, (e: object) => void>>).props;
    const event = { stopPropagation: vi.fn(), preventDefault: vi.fn() };
    translated({ shown: false });
    press.onClick(event);
    expect(v.useTranslate.getState().translations.m1.shown).toBe(true);
    expect(modals.open).not.toHaveBeenCalled();
    press.onContextMenu(event);
    expect(modals.open).toHaveBeenCalledTimes(1);
    expect(modals.open.mock.calls[0][0]).toMatchObject({ centered: true, size: 440 });
    // The menu of the message does not open as well.
    expect(event.stopPropagation).toHaveBeenCalledTimes(2);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);
    hold.now();
    press.onKeyDown({ ...event, key: "Enter", shiftKey: true });
    press.onKeyDown({ ...event, key: "Enter", shiftKey: false });
    expect(modals.open).toHaveBeenCalledTimes(3);
    // The click that ends the holding is not one.
    hold.fired = true;
    press.onClick(event);
    expect(v.useTranslate.getState().translations.m1.shown).toBe(true);
  });

  it("nothing in the web client", async () => {
    web.IS_WEB = true;
    await start();
    expect(row()).not.toContain("button");
    v.useTranslate.setState({ questions: { c1: "de" } });
    expect(html(line.TranslateFooter, { conversationId: "c1" })).toBe("");
  });
});

describe("in the bubble of a reply", () => {
  const quote = (text: string) => ({ id: "m0", sender_name: "You", kind: "text", text, thumbnail: null });
  const bubble = async (more: Partial<Message> = {}) => {
    const { MessageRow } = await import("../conversation/MessageBubble");
    Object.assign(app, { messages: { m1: message({ attachments: [], reactions: [], contacts: [], mentions: [], ...more } as Partial<Message>) } });
    return html(MessageRow as unknown as ComponentType<object>, { id: "m1", first: true, group: false, selecting: false, selected: false, highlighted: false });
  };

  it("the icon is there with a quote as without one", async () => {
    expect(await bubble()).toContain("translate-btn");
    const h = await bubble({ reply_to: quote("Unde ne vedem?") as Message["reply_to"] });
    expect(h).toMatch(/reply-block.*Unde ne vedem\?.*Hallo.*translate-btn/);
    expect(await bubble({ reply_to: quote("Hallo") as Message["reply_to"], outgoing: true })).not.toContain("translate-btn");
  });

  it("the translation takes the place of the reply, not of what it quotes", async () => {
    translated();
    const h = await bubble({ reply_to: quote("Unde ne vedem?") as Message["reply_to"] });
    expect(h).toMatch(/Unde ne vedem\?.*Hello.*translate-btn/);
    expect(h).not.toContain("Hallo");
  });
});

describe("under the messages", () => {
  const foot = () => html(line.TranslateFooter, { conversationId: "c1" });
  it("nothing, the question, or the line with “Stop”", () => {
    expect(foot()).toBe("");
    v.useTranslate.setState({ alone: { c1: { at: 1, lang: "de" } } });
    expect(foot()).toBe("");
    prefs({ always: ["de"] });
    expect(foot()).toContain("Translate.autoLine German");
    expect(foot()).toContain("agent.stop");
    prefs({ always: [] });
    v.useTranslate.setState({ questions: { c1: "de" } });
    expect(foot()).toMatch(/translate\.ask German.*settings\.calls\.lowData_always.*call\.stats\.no/);
  });
});

describe("a voice message", () => {
  it("shows the translation of its text in place, with the button under it", async () => {
    const { useVoiceText } = await import("../../store/voiceText");
    const { TranscriptSection } = await import("../voiceText/VoiceTranscript");
    useVoiceText.setState((s) => ({
      loaded: true,
      packs: [{ id: "de", size: 1, installed: true, on_disk: 1, langs: [{ code: "de", name: "Deutsch" }] }],
      prefs: { ...s.prefs, on: true, speed: "ok" },
      transcripts: { m1: { state: "done", text: "Hallo", lang: "de", part: 1 } },
    }));
    const a = { local_path: "/a.m4a" } as never;
    const show = (m: Message) => html(TranscriptSection, { message: m, a });
    const m = message({ kind: "voice", text: null });
    expect(show(m)).toMatch(/>Hallo<.*translate-btn/);
    expect(show(message({ kind: "voice", text: null, outgoing: true }))).not.toContain("translate-btn");
    translated();
    expect(show(m)).toContain(">Hello<");
    expect(show(m)).not.toContain(">Hallo<");
  });
});

describe("the menu of a message", () => {
  it("translates or shows the original, and copies what is on screen", async () => {
    const { messageActions } = await import("../conversation/messageActions");
    const { copyText } = await import("../../lib/platform");
    const of = (key: string, m = message()) => messageActions({ attachments: [], reactions: [], ...m } as Message, words as never).find((a) => a.key === key)!;
    expect(of("translate")).toMatchObject({ label: "translate.do", hidden: false });
    expect(of("translate", message({ outgoing: true })).hidden).toBe(true);
    of("copy").onClick();
    translated();
    expect(of("translate").label).toBe("translate.original");
    of("copy").onClick();
    expect(vi.mocked(copyText).mock.calls).toEqual([["Hallo"], ["Hello"]]);
    of("translate").onClick();
    expect(v.useTranslate.getState().translations.m1.shown).toBe(false);
  });
});

describe("into another language", () => {
  const list = async () => html((await import("./TranslateInto")).TranslateInto, { text: v.translatableOf(message())!, onClose: () => undefined });
  const names = (h: string) => [...h.matchAll(/class="flex1">([^<]+)<\/span>/g)].map((m) => m[1]);

  it("is in the menu of a message that has no button, and opens the languages", async () => {
    const { messageActions } = await import("../conversation/messageActions");
    const of = (m: Message) => messageActions({ attachments: [], reactions: [], ...m } as Message, words as never).find((a) => a.key === "translateInto")!;
    v.useTranslate.setState({ judged: {} });
    expect(row()).not.toContain("translate-btn");
    expect(of(message())).toMatchObject({ label: "translate.into", hidden: false });
    expect([of(message({ outgoing: true })).hidden, of(message({ text: null })).hidden]).toEqual([true, true]);
    of(message()).onClick();
    expect(modals.open.mock.calls[0][0]).toMatchObject({ "aria-label": "translate.intoThis", withCloseButton: false });
  });

  it("the default language and the recent ones first, then the others by name; the one shown is marked", async () => {
    prefs({ recent: ["ro"] });
    expect(names(await list())).toEqual(["English", "Romanian", "German", "Hungarian"]);
    expect(await list()).toMatch(/>English<\/span><span[^>]*>translate\.yours/);
    expect(await list()).not.toContain('aria-checked="true"');
    translated({ to: "hu", picked: true });
    expect(await list()).toMatch(/aria-checked="true"[^>]*>(?:(?!<button).)*Hungarian/);
  });

  it("the button names the language of this message", () => {
    translated({ to: "hu", picked: true, shown: false });
    expect(row()).toContain('aria-label="translate.label Hungarian"');
  });
});

describe("the settings", () => {
  it("the quick ones: the switch, both languages, this chat, and the way to all of them", async () => {
    const { TranslateDialog } = await import("./TranslateDialog");
    const show = (chat: string) => html(TranslateDialog, { text: v.translatableOf(message({ conversation_id: chat }))!, onClose: () => undefined });
    v.useTranslate.setState({ chats: { c1: "never" } });
    prefs({ skip: ["ro"] });
    const h = show("c1");
    expect(h).toMatch(/role="switch" aria-checked="false"/);
    expect(h).toContain("English, Romanian");
    expect(h).toMatch(/translate\.chat Ana.*translate\.never/);
    expect(h).toContain("translate.intoThis");
    expect(h).toContain("translate.all");
    expect(show("g1")).toMatch(/translate\.group Munte.*translate\.same/);
  });

  it("the page: what the user reads, the button, and the languages here or on their way", async () => {
    const { TranslateSection } = await import("./TranslateSection");
    prefs({ skip: ["ro"], always: ["hu"] });
    v.useTranslate.setState({ downloading: { from: "hu", to: "en" }, received: 5, total: 20 });
    const h = html(TranslateSection, {});
    expect(h).toContain("translate.onlyFrom Hungarian");
    expect(h).toMatch(/English<.*translate\.yours.*aria-label="message\.delete: Romanian"/);
    expect(h).toMatch(/translate\.downloaded.*German.*18.*aria-valuenow="25"/);
    expect(h).toContain("translate.note");
  });

  it("the page of a computer found too slow says so and can test it again", async () => {
    const { TranslateSection } = await import("./TranslateSection");
    prefs({ speed: "below 1.0.0" });
    const h = html(TranslateSection, {});
    expect(h).toMatch(/translate\.slow.*profile\.cameraRetry/);
    expect(h).toContain("German");
    expect(h).not.toContain("translate.auto");
  });
});

it("every language of the app has every text, with the same places in it", () => {
  const dir = new URL("../../locales/", import.meta.url);
  const read = (f: string) => JSON.parse(readFileSync(new URL(f, dir), "utf8")) as { translate: Record<string, string>; settings: { translate: Record<string, string> } };
  const places = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort().join();
  const en = read("en.json");
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  expect(files.length).toBe(46);
  for (const f of files) {
    const l = read(f);
    expect(Object.keys(l.translate), f).toEqual(Object.keys(en.translate));
    for (const [k, text] of Object.entries(l.translate)) expect([f, k, places(text), !!text.trim()]).toEqual([f, k, places(en.translate[k]), true]);
    expect([!!l.settings.translate.title, !!l.settings.translate.hint], f).toEqual([true, true]);
  }
});
