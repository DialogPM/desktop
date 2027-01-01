// Translation in mock mode: languages told apart by a few words, a download of a few seconds, and
// a "translation" that is the same text with the language in front.

import type { KeptTranslation, MtEvent } from "../backend";
import type { Backend } from "../api";

const CODES = "en ro it de es fr pt nl pl tr ru uk ar fa hi id vi zh zh-Hant ja ko bn bg fi ms cs hr sq el hu lv he ta sv da nb sk sr-Latn te ca et lt".split(" ");
const WORDS: Record<string, RegExp> = {
  en: /\b(the|you|is|are|we|to|and|i'll|see|it|for|at)\b/gi,
  de: /\b(der|die|das|ich|ist|und|wir|nicht|du|ein|zu|um)\b/gi,
  ro: /\b(și|să|este|nu|la|ne|pe|cu|mâine|sunt|un)\b/gi,
};
const SIZE = 12_200_000;

type Api = Pick<
  Backend,
  | "mtStatus"
  | "mtPair"
  | "mtDownload"
  | "mtDownloadStop"
  | "mtDelete"
  | "mtProbe"
  | "mtDetect"
  | "mtTranslate"
  | "mtCancel"
  | "translationGet"
  | "translationSet"
>;

export function translateMock(emit: (e: MtEvent) => void): Api {
  const here = new Set<string>();
  const kept = new Map<string, { source: string; translation: KeptTranslation }>();
  let stopped = false;
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const missing = (from: string, to: string) => [from, to].filter((l) => l !== "en" && !here.has(l));
  return {
    mtStatus: async () => ({ missing: null, langs: CODES.map((code) => ({ code, on_disk: here.has(code) ? 18_000_000 : 0 })) }),
    async mtPair({ from, to }) {
      const n = missing(from, to).length;
      return n ? { status: "download", bytes: n * SIZE } : { status: "installed" };
    },
    async mtDownload({ from, to }) {
      const langs = missing(from, to);
      const total = langs.length * SIZE;
      stopped = false;
      for (let i = 1; i <= 15; i++) {
        await wait(150);
        if (stopped) return Promise.reject("cancelled: stopped");
        emit({ type: "download", from, to, received: (total * i) / 15, total });
      }
      for (const l of langs) here.add(l);
      return null;
    },
    async mtDownloadStop() {
      stopped = true;
      return null;
    },
    async mtDelete({ lang }) {
      here.delete(lang);
      return null;
    },
    async mtProbe() {
      await wait(500);
      return { seconds: 0.01, ok: true };
    },
    async mtDetect({ text, own, to, picked }) {
      const [best] = Object.entries(WORDS)
        .map(([code, re]) => ({ code, n: text.match(re)?.length ?? 0 }))
        .sort((a, b) => b.n - a.n);
      const guess = best.n > 0 && !own.includes(best.code) && !(picked && best.code === to) ? best.code : null;
      return { offer: best.n > 1 ? guess : null, guess };
    },
    async mtTranslate({ text, to, mentions }) {
      await wait(400);
      const front = `${to}: `;
      return { text: front + text, numbers_differ: /\d{3}/.test(text), mentions: mentions.map(([s, n]) => [s + front.length, n]) };
    },
    mtCancel: async () => null,
    async translationGet({ message_id, source, to }) {
      const k = kept.get(message_id);
      return k?.source === source && (to ? k.translation.to === to : k.translation.picked) ? k.translation : null;
    },
    async translationSet({ message_id, source, translation }) {
      kept.set(message_id, { source, translation });
      return true;
    },
  };
}
