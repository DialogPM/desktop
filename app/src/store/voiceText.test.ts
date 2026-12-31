// Voice to text with a stand-in for the native side: turning it on from a voice message, the
// verdicts of the speed test, the text of a message, dictation, and the web client without it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AsrEvent, AsrPack } from "../lib/backend";

const web = vi.hoisted(() => ({ IS_WEB: false }));
const handlers = vi.hoisted(() => new Map<string, (p: unknown) => void>());
const kept = vi.hoisted(() => new Map<string, { text: string; lang: string }>());
const side = vi.hoisted(() => ({
  missing: null as string | null,
  packs: [] as AsrPack[],
  speed: { full: 40, live: 8, transcribes: true, dictates: true },
}));
const api = vi.hoisted(() => ({
  asrStatus: vi.fn(async () => ({ packs: structuredClone(side.packs), missing: side.missing })),
  asrDownload: vi.fn(async ({ id }: { id: string }) => {
    side.packs.find((p) => p.id === id)!.installed = true;
    return null;
  }),
  asrDownloadStop: vi.fn(async () => null),
  asrDelete: vi.fn(async ({ id }: { id: string }) => {
    side.packs.find((p) => p.id === id)!.installed = false;
    return null;
  }),
  asrProbe: vi.fn(async () => side.speed),
  asrTranscribe: vi.fn(async (_: { id: string; path: string; lang: string }) => "Bună ziua."),
  asrCancel: vi.fn(async () => null),
  asrDictate: vi.fn(async () => null),
  asrHear: vi.fn(async (_: { id: string; rate: number; pcm: Uint8Array }) => null),
  asrFinish: vi.fn(async () => "Ne vedem acasă."),
  asrDrop: vi.fn(async () => null),
  asrUnload: vi.fn(async () => null),
  transcriptGet: vi.fn(async ({ message_id }: { message_id: string }) => kept.get(message_id) ?? null),
  transcriptSet: vi.fn(async (t: { message_id: string; text: string; lang: string }) => {
    kept.set(t.message_id, { text: t.text, lang: t.lang });
    return true;
  }),
  sendMessage: vi.fn(),
}));

vi.mock("../lib/ipc", () => web);
vi.mock("../i18n", () => ({ default: { language: "ro", t: (k: string) => k } }));
vi.mock("../lib/api", () => ({
  api,
  onEvent: async (name: string, h: (p: unknown) => void) => {
    handlers.set(name, h);
    return () => undefined;
  },
  parseError: (e: unknown) => ({ code: String(e).split(":")[0], message: String(e) }),
}));

const pack = (id: string, langs: [string, string][]): AsrPack => ({ id, size: 40, installed: false, on_disk: 40, langs: langs.map(([code, name]) => ({ code, name })) });
const emit = (e: AsrEvent) => handlers.get("asr")!(e);

type Store = typeof import("./voiceText");
let v: Store;
const s = () => v.useVoiceText.getState();
const settle = () => new Promise((r) => setTimeout(r, 0));
const VOICE = { local_path: "/media/a.m4a" };

/** The app starts: a new store over the same localStorage and the same native side. */
async function start() {
  vi.resetModules();
  handlers.clear();
  v = await import("./voiceText");
  await v.loadVoiceText();
}

beforeEach(async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, x: string) => void saved.set(k, x) });
  vi.stubGlobal("__APP_VERSION__", "1.0.0");
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.clearAllMocks();
  kept.clear();
  web.IS_WEB = false;
  side.missing = null;
  side.speed = { full: 40, live: 8, transcribes: true, dictates: true };
  side.packs = [pack("ro-sq", [["ro", "Română"], ["sq", "Shqip"]]), pack("en-es", [["en", "English"], ["es", "Español"]])];
  await start();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("turning it on", () => {
  it("is off, and offered on voice messages and beside the microphone", () => {
    expect(v.isReady(s())).toBe(false);
    expect(v.isOffered(s())).toBe(true);
    expect(v.showsDictation(s())).toBe(true);
    expect(v.canDictate(s())).toBe(false);
  });

  it("downloads the chosen language, tests the computer, and then the message that asked is next", async () => {
    let finish = () => undefined as void;
    api.asrDownload.mockImplementationOnce(({ id }) => new Promise((r) => (finish = () => ((side.packs.find((p) => p.id === id)!.installed = true), r(null)))));
    v.waitFor("m1");
    const on = v.turnOn("es");
    expect(s()).toMatchObject({ enabling: "es", downloading: "en-es" });
    emit({ type: "download", id: "en-es", received: 10, total: 40 });
    expect(s().received).toBe(10);
    expect(v.takeWaiting("m1")).toBe(false);
    finish();
    expect(await on).toBe("ok");
    expect(api.asrProbe).toHaveBeenCalledWith({ lang: "es" });
    expect(v.isReady(s())).toBe(true);
    expect(v.isOffered(s())).toBe(false);
    expect(v.usedLang(s())).toBe("es");
    expect(v.takeWaiting("m1")).toBe(true);
    expect(v.takeWaiting("m1")).toBe(false);
  });

  it("stays on after a restart, without another download or test", async () => {
    await v.turnOn();
    vi.clearAllMocks();
    await start();
    expect(v.isReady(s())).toBe(true);
    expect(api.asrDownload).not.toHaveBeenCalled();
    expect(api.asrProbe).not.toHaveBeenCalled();
  });

  it("is offered again on every voice message once it was turned off", async () => {
    await v.turnOn();
    v.turnOff();
    expect(v.isOffered(s())).toBe(true);
    expect(await v.turnOn()).toBe("ok");
    expect(api.asrDownload).toHaveBeenCalledTimes(1);
  });

  it("a stopped or failed download leaves it off, and nothing waits", async () => {
    for (const [error, result] of [["cancelled: stopped", "stopped"], ["no_space: full", "noSpace"], ["network: gone", "failed"]]) {
      api.asrDownload.mockRejectedValueOnce(error);
      v.waitFor("m1");
      expect(await v.turnOn()).toBe(result);
      expect(s()).toMatchObject({ enabling: null, downloading: null, waiting: {} });
      expect(v.isOffered(s())).toBe(true);
    }
  });
});

describe("the speed test", () => {
  it("fast enough only for messages: no dictation, until another try", async () => {
    side.speed = { full: 4, live: 1.2, transcribes: true, dictates: false };
    expect(await v.turnOn()).toBe("ok");
    expect(v.isReady(s())).toBe(true);
    expect(v.isTextOnly(s())).toBe(true);
    expect(v.showsDictation(s())).toBe(false);
    // A worse result of another try does not take the messages away.
    side.speed = { full: 2, live: 1, transcribes: false, dictates: false };
    await v.retryDictation();
    expect(v.isReady(s())).toBe(true);
    side.speed = { full: 9, live: 5, transcribes: true, dictates: true };
    await v.retryDictation();
    expect(v.canDictate(s())).toBe(true);
    expect(s().prefs).toMatchObject({ full: 9, live: 5 });
  });

  it("too slow: hidden, with the language kept and another try possible", async () => {
    side.speed = { full: 1, live: 0.4, transcribes: false, dictates: false };
    expect(await v.turnOn()).toBe("slow");
    expect(v.isCapable(s())).toBe(false);
    expect(v.isOffered(s())).toBe(false);
    expect(v.spokenLangs(s()).map((l) => l.code)).toEqual(["ro", "sq"]);
    v.forgetSlow();
    expect(v.isOffered(s())).toBe(true);
    // The next version of the app asks again too.
    await v.turnOn();
    vi.stubGlobal("__APP_VERSION__", "1.0.1");
    expect(v.isOffered(s())).toBe(true);
  });

  it("does not count while the window is hidden", async () => {
    const doc = Object.assign(new EventTarget(), { hidden: false });
    const show = (on: boolean) => {
      doc.hidden = !on;
      doc.dispatchEvent(new Event("visibilitychange"));
    };
    vi.stubGlobal("document", doc);
    api.asrProbe.mockImplementationOnce(async () => {
      show(false);
      return { full: 0.1, live: 0.1, transcribes: false, dictates: false };
    });
    const on = v.turnOn();
    await settle();
    await settle();
    expect(s().testing).toBe(true);
    expect(api.asrProbe).toHaveBeenCalledTimes(1);
    show(true);
    expect(await on).toBe("ok");
    expect(api.asrProbe).toHaveBeenCalledTimes(2);
  });

  it("nothing is offered where something is missing", async () => {
    side.missing = "memory";
    await start();
    expect(v.isOffered(s())).toBe(false);
    expect(v.showsDictation(s())).toBe(false);
  });
});

describe("the text of a voice message", () => {
  beforeEach(() => v.turnOn());

  it("is written with progress, shown and kept", async () => {
    api.asrTranscribe.mockImplementationOnce(async ({ id }) => {
      emit({ type: "progress", id, text: "Bună", part: 0.5 });
      expect(s().transcripts.m1).toMatchObject({ state: "running", text: "Bună", part: 0.5 });
      return "Bună ziua.";
    });
    await v.transcribe({ id: "m1" }, VOICE);
    expect(api.asrTranscribe).toHaveBeenCalledWith({ id: "m1", path: VOICE.local_path, lang: "ro" });
    expect(s().transcripts.m1).toMatchObject({ state: "done", text: "Bună ziua.", lang: "ro" });
    // After a restart it comes from the core.
    vi.clearAllMocks();
    await start();
    await Promise.all([v.recallTranscript("m1"), v.recallTranscript("m1")]);
    expect(api.transcriptGet).toHaveBeenCalledTimes(1);
    expect(s().transcripts.m1).toMatchObject({ state: "done", text: "Bună ziua." });
    expect(api.asrTranscribe).not.toHaveBeenCalled();
  });

  it("stopped, the text from before is back; failed, it says so", async () => {
    await v.transcribe({ id: "m1" }, VOICE);
    api.asrTranscribe.mockRejectedValueOnce("cancelled: stopped");
    await v.transcribe({ id: "m1" }, VOICE, "sq");
    expect(s().transcripts.m1).toMatchObject({ state: "done", lang: "ro" });
    api.asrTranscribe.mockRejectedValueOnce("unsupported: no audio");
    await v.transcribe({ id: "m2" }, VOICE);
    expect(s().transcripts.m2.state).toBe("failed");
  });

  it("goes with the message and with the account", async () => {
    await v.transcribe({ id: "m1" }, VOICE);
    await v.transcribe({ id: "m2" }, VOICE);
    handlers.get("message_deleted")!({ conversation_id: "c", message_id: "m1" });
    expect(Object.keys(s().transcripts)).toEqual(["m2"]);
    handlers.get("logged_out")!({});
    expect(s().transcripts).toEqual({});
  });
});

describe("dictation", () => {
  beforeEach(() => v.turnOn());

  it("hears every piece in order, also what was said before it was ready, and is never sent", async () => {
    let ready = () => undefined as void;
    api.asrDictate.mockImplementationOnce(() => new Promise((r) => (ready = () => r(null))));
    const seen: string[] = [];
    const d = new v.Dictation({ lang: "ro", onText: (t) => seen.push(v.joinText(t.done, t.open)), onFailed: () => undefined });
    d.hear(Int16Array.of(1, 2), 48_000);
    d.hear(Int16Array.of(3), 48_000);
    await settle();
    expect(api.asrHear).not.toHaveBeenCalled();
    ready();
    await settle();
    d.hear(Int16Array.of(4), 48_000);
    const id = (api.asrDictate.mock.calls as unknown as [{ id: string }][])[0][0].id;
    emit({ type: "dictation", id, done: "Ne vedem", open: "acas" });
    expect(seen).toEqual(["Ne vedem acas"]);
    expect(await d.finish()).toBe("Ne vedem acasă.");
    const heard = api.asrHear.mock.calls.map(([r]) => r);
    expect(heard.every((r) => r.id === id && r.rate === 48_000)).toBe(true);
    expect(heard.flatMap((r) => [...new Int16Array(r.pcm.buffer)])).toEqual([1, 2, 3, 4]);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("what was written stays when the recognizer fails", async () => {
    const failed = vi.fn();
    const d = new v.Dictation({ lang: "ro", onText: () => undefined, onFailed: failed });
    await settle();
    const id = (api.asrDictate.mock.calls as unknown as [{ id: string }][])[0][0].id;
    emit({ type: "dictation", id, done: "Ne vedem", open: "" });
    api.asrHear.mockRejectedValueOnce("internal: stopped");
    d.hear(Int16Array.of(1), 48_000);
    await settle();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(await d.finish()).toBe("Ne vedem");
  });

  it("the microphone button remembers what it did last", async () => {
    expect(s().prefs.micDictates).toBe(false);
    v.setVoiceTextPrefs({ micDictates: true });
    await start();
    expect(s().prefs.micDictates).toBe(true);
  });
});

it("the web client has none of it and asks for nothing", async () => {
  web.IS_WEB = true;
  vi.clearAllMocks();
  await start();
  v.ensureVoiceText();
  expect(v.VOICE_TEXT).toBe(false);
  expect(api.asrStatus).not.toHaveBeenCalled();
  expect(v.isOffered(s()) || v.isReady(s()) || v.showsDictation(s())).toBe(false);
});

it("deleting the last language turns it off", async () => {
  await v.turnOn();
  await v.deletePack("ro-sq");
  expect(s().prefs.on).toBe(false);
  expect(v.isOffered(s())).toBe(true);
});

it("offers the user's own languages first, and the one being downloaded before them", async () => {
  vi.stubGlobal("navigator", { languages: ["es-MX"] });
  expect(v.suggestedLangs(s()).map((l) => l.code)).toEqual(["ro", "es", "en", "sq"]);
  v.useVoiceText.setState({ downloading: "en-es" });
  expect(v.suggestedLangs(s(), 2).map((l) => l.code)).toEqual(["en", "es"]);
});
