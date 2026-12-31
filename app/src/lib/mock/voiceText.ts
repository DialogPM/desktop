// Speech to text in mock mode: downloads that take a few seconds, and always the same words.

import type { AsrEvent, AsrPack } from "../backend";
import type { Backend } from "../api";

const MB = 1024 * 1024;
const pack = (id: string, size: number, langs: [string, string][]): AsrPack => ({
  id,
  size: size * MB,
  installed: false,
  on_disk: 0,
  langs: langs.map(([code, name]) => ({ code, name })),
});

const SAID = "Hi! I'll be at the station around half past seven, but I think the train is late. Could you get some bread and milk?";

type Api = Pick<
  Backend,
  | "asrStatus"
  | "asrDownload"
  | "asrDownloadStop"
  | "asrDelete"
  | "asrProbe"
  | "asrTranscribe"
  | "asrCancel"
  | "asrDictate"
  | "asrHear"
  | "asrFinish"
  | "asrDrop"
  | "asrUnload"
  | "transcriptGet"
  | "transcriptSet"
>;

export function voiceTextMock(emit: (e: AsrEvent) => void): Api {
  const packs = [
    pack("ro-sq", 38, [["ro", "Română"], ["sq", "Shqip"]]),
    pack("en-es-it-pt", 33, [["en", "English"], ["es", "Español"], ["it", "Italiano"], ["pt", "Português"]]),
    pack("fr-de", 33, [["fr", "Français"], ["de", "Deutsch"]]),
    pack("el", 36, [["el", "Ελληνικά"]]),
  ];
  const kept = new Map<string, { text: string; lang: string }>();
  let stopped = false;
  let pieces = 0;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const words = (n: number) => SAID.split(" ").slice(0, n).join(" ");
  return {
    asrStatus: async () => ({ packs: structuredClone(packs), missing: null }),
    async asrDownload({ id }) {
      const p = packs.find((x) => x.id === id)!;
      stopped = false;
      for (let i = 1; i <= 20; i++) {
        await wait(150);
        if (stopped) return Promise.reject("cancelled: stopped");
        emit({ type: "download", id, received: (p.size * i) / 20, total: p.size });
      }
      Object.assign(p, { installed: true, on_disk: p.size });
      return null;
    },
    async asrDownloadStop() {
      stopped = true;
      return null;
    },
    async asrDelete({ id }) {
      Object.assign(packs.find((x) => x.id === id)!, { installed: false, on_disk: 0 });
      return null;
    },
    async asrProbe() {
      await wait(800);
      return { full: 41.5, live: 8.2, transcribes: true, dictates: true };
    },
    async asrTranscribe({ id }) {
      for (const n of [6, 14]) {
        await wait(400);
        emit({ type: "progress", id, text: words(n), part: n / 23 });
      }
      await wait(300);
      return SAID;
    },
    asrCancel: async () => null,
    async asrDictate() {
      pieces = 0;
      await wait(500);
      return null;
    },
    async asrHear({ id }) {
      const n = Math.floor(++pieces / 4);
      emit({ type: "dictation", id, done: words(n - 3 > 0 ? n - 3 : 0), open: words(n).slice(words(n - 3 > 0 ? n - 3 : 0).length) });
      return null;
    },
    asrFinish: async () => words(Math.floor(pieces / 4)),
    asrDrop: async () => null,
    asrUnload: async () => null,
    transcriptGet: async ({ message_id }) => kept.get(message_id) ?? null,
    async transcriptSet({ message_id, text, lang }) {
      kept.set(message_id, { text, lang });
      return true;
    },
  };
}
