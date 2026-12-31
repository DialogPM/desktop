// What voice to text shows: the button on voice messages, the text under them, the buttons beside
// the message field, the settings; and what a dictation leaves in the message field.

import { MantineProvider } from "@mantine/core";
import { createElement, type ComponentType } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AsrPack } from "../../lib/backend";
import type { Attachment, Message } from "../../lib/types";

const web = vi.hoisted(() => ({ IS_WEB: false }));
const mic = vi.hoisted(() => ({ sound: null as null | ((pcm: Int16Array, rate: number, level: number) => void), closed: 0 }));
const api = vi.hoisted(() => ({
  asrDictate: vi.fn(async () => null),
  asrHear: vi.fn(async () => null),
  asrFinish: vi.fn(async () => "Ne vedem acasă."),
  asrDrop: vi.fn(async () => null),
}));

vi.mock("../../lib/ipc", () => web);
vi.mock("../../lib/api", () => ({ api, USE_MOCK: false, IS_TAURI: false, onEvent: async () => () => undefined, parseError: (e: unknown) => ({ code: "", message: String(e) }) }));
vi.mock("../../i18n", () => ({ default: { language: "en", t: (k: string) => k } }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k} ${Object.values(o).join(" ")}` : k) }) }));
vi.mock("../../lib/hooks", () => ({ useLocale: () => "en" }));
vi.mock("../../lib/platform", () => ({ openExternal: vi.fn() }));
vi.mock("../../store/calls", () => ({ useCall: (f: (s: unknown) => unknown) => f({ call: null }) }));
vi.mock("../../store/groupCalls", () => ({ useGroupCall: (f: (s: unknown) => unknown) => f({ call: null }) }));
vi.mock("../conversation/attachmentActions", () => ({ downloadAttachment: vi.fn() }));
vi.mock("../../lib/dictationMic", () => ({
  openDictationMic: async (o: { onSound: typeof mic.sound }) => {
    mic.sound = o.onSound;
    return { finish: async () => undefined, close: () => void mic.closed++ };
  },
}));
// Rendered on the server, a store gives its first state; here it is to give the present one.
vi.mock("zustand", async (original) => {
  const { createStore } = await original<typeof import("zustand")>();
  const make = (init: Parameters<typeof createStore>[0]) => {
    const store = createStore(init as never) as { getState: () => unknown };
    return Object.assign((pick?: (s: unknown) => unknown) => (pick ? pick(store.getState()) : store.getState()), store);
  };
  return { createStore, create: (init?: never) => (init ? make(init) : make) };
});

const pack = (id: string, installed: boolean, langs: [string, string][]): AsrPack => ({ id, size: 40e6, installed, on_disk: installed ? 41e6 : 0, langs: langs.map(([code, name]) => ({ code, name })) });
const PACKS = [pack("ro-sq", true, [["ro", "Română"], ["sq", "Shqip"]]), pack("en-es", false, [["en", "English"], ["es", "Español"]])];
const VOICE = { kind: "voice", local_path: "/media/a.m4a" } as unknown as Attachment;
const message = (outgoing: boolean) => ({ id: "m1", outgoing }) as Message;

type Store = typeof import("../../store/voiceText");
let v: Store;
const html = <P extends object>(c: ComponentType<P>, props: P) =>
  renderToStaticMarkup(createElement(MantineProvider, null, createElement(c as ComponentType<object>, props))).replace(/<style.*?<\/style>/gs, "");
const prefs = (p: object) => v.useVoiceText.setState((s) => ({ prefs: { ...s.prefs, ...p } }));
const turnedOn = () => prefs({ on: true, lang: "ro", speed: "ok", full: 40, live: 8 });

async function start() {
  vi.resetModules();
  v = await import("../../store/voiceText");
  v.useVoiceText.setState({ loaded: true, missing: null, packs: structuredClone(PACKS) });
}

beforeEach(async () => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
  vi.stubGlobal("__APP_VERSION__", "1.0.0");
  vi.clearAllMocks();
  web.IS_WEB = false;
  mic.sound = null;
  mic.closed = 0;
  await start();
});

describe("a voice message", () => {
  const offer = async (outgoing = false) => html((await import("./VoiceTranscript")).TranscribeOffer, { message: message(outgoing), a: VOICE });
  const section = async () => html((await import("./VoiceTranscript")).TranscriptSection, { message: message(false), a: VOICE });

  it("has the button while the feature is off, sent or received", async () => {
    expect(await offer(false)).toContain("voice-text-offer");
    expect(await offer(true)).toContain("voice-text-offer");
    expect(await section()).toBe("");
  });

  it("shows how far the download is on the message that asked for it", async () => {
    v.useVoiceText.setState({ enabling: "ro", downloading: "ro-sq", received: 10, total: 40, waiting: { m1: true } });
    expect(await offer()).toBe("");
    expect(await section()).toContain("25%");
  });

  it("shows its text once the feature is on", async () => {
    turnedOn();
    expect(await offer()).toBe("");
    expect(await section()).toContain("voiceText.transcribe");
    v.useVoiceText.setState({ transcripts: { m1: { state: "done", text: "Bună ziua.", lang: "ro", part: 1 } } });
    const shown = await section();
    expect(shown).toContain("Bună ziua.");
    expect(shown).toContain("Română");
  });
});

describe("the buttons of the message field", () => {
  const buttons = async () => html((await import("./MicButtons")).MicButtons, { onVoice: () => undefined, onDictate: () => undefined });
  const round = (s: string) => /class="composer-send" aria-label="([^"]+)"/.exec(s)?.[1];

  it("have dictation beside the microphone, also while the feature is off", async () => {
    const s = await buttons();
    expect(s).toContain("voiceText.dictation");
    expect(round(s)).toBe("voice.record");
  });

  it("change places after a dictation", async () => {
    turnedOn();
    prefs({ micDictates: true });
    const s = await buttons();
    expect(round(s)).toBe("voiceText.dictation");
    expect(s).toContain("kinds.voice");
    // Turned off in Settings, only the microphone is left.
    prefs({ dictation: false });
    expect(await buttons()).not.toContain("voiceText.dictation");
  });
});

describe("dictation", () => {
  it("puts the text in the message field and sends nothing by itself", async () => {
    const { DictationSession, dictationEnded } = await import("./dictationSession");
    const session = new DictationSession("ro", { text: () => undefined, sound: () => undefined, failed: () => undefined });
    await session.open(() => undefined);
    mic.sound!(Int16Array.of(1, 2), 48_000, 0.5);
    const said = await session.finish();
    const field = { fill: vi.fn(), send: vi.fn() };
    dictationEnded(said, false, field);
    expect(field.fill).toHaveBeenCalledWith("Ne vedem acasă.");
    expect(field.send).not.toHaveBeenCalled();
    dictationEnded(said, true, field);
    expect(field.send).toHaveBeenCalledTimes(1);
    dictationEnded(" ", true, field);
    expect(field.send).toHaveBeenCalledTimes(1);
  });

  it("discarded, closes the microphone and forgets", async () => {
    const { DictationSession } = await import("./dictationSession");
    const session = new DictationSession("ro", { text: () => undefined, sound: () => undefined, failed: () => undefined });
    await session.open(() => undefined);
    session.drop();
    expect(mic.closed).toBe(1);
    expect(api.asrDrop).toHaveBeenCalledTimes(1);
    expect(api.asrFinish).not.toHaveBeenCalled();
  });
});

describe("the settings", () => {
  const settings = async () => html((await import("./VoiceTextSection")).VoiceTextSection, {});

  it("off: the switch and the languages, not what the feature is used for", async () => {
    const s = await settings();
    expect(s).toContain("voiceText.onHint");
    expect(s).toContain("Română, Shqip");
    expect(s).toContain("message.download");
    expect(s).not.toContain("voiceText.autoHint");
  });

  it("on: the measured speed, both switches and the language", async () => {
    turnedOn();
    const s = await settings();
    expect(s).toContain("voiceText.speed 40 8.0");
    expect(s).toContain("voiceText.autoHint");
    expect(s).toContain("voiceText.dictationHint");
    expect(s).toContain("voiceText.isDefault");
  });

  it("downloading: the amounts and a button that stops it", async () => {
    v.useVoiceText.setState({ downloading: "en-es", received: 10e6, total: 40e6 });
    const s = await settings();
    expect(s).toContain("voiceText.progress");
    expect(s).toContain("voiceText.stopDownload");
  });

  it("too slow: says so, with another try; not possible at all: without one", async () => {
    prefs({ speed: "below 1.0.0", full: 1, live: 0.4 });
    const slow = await settings();
    expect(slow).toContain("voiceText.slow");
    expect(slow).toContain("profile.cameraRetry");
    v.useVoiceText.setState({ missing: "memory" });
    const never = await settings();
    expect(never).toContain("memory");
    expect(never).not.toContain("profile.cameraRetry");
  });
});

it("the web client shows none of it", async () => {
  web.IS_WEB = true;
  await start();
  turnedOn();
  const { TranscribeOffer, TranscriptSection } = await import("./VoiceTranscript");
  const { MicButtons } = await import("./MicButtons");
  expect(html(TranscribeOffer, { message: message(false), a: VOICE })).toBe("");
  expect(html(TranscriptSection, { message: message(false), a: VOICE })).toBe("");
  expect(html(MicButtons, { onVoice: () => undefined, onDictate: () => undefined })).not.toContain("voiceText.dictation");
});
