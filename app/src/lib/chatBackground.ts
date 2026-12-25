// The background of the chats: one for all of them and, if the user wants, another for a single
// chat. A preset (its colours are in features/conversation/background.css) or a picture of the
// user's, blurred and faded as they like. On this device only: kept in the core's encrypted
// database (crates/chat-core/src/engine/local_ui.rs), never synced nor sent.

import { create } from "zustand";
import { api } from "./api";

/** The same ids as in the phone app. "none" is the plain look of the theme. */
export const BACKGROUND_PRESETS = ["none", "sand", "sky", "mint", "rose", "graphite", "dusk", "dawn"] as const;
export type BackgroundPreset = (typeof BACKGROUND_PRESETS)[number];

/** `blur` in px (0-20), `dim` in percent of the theme's own colour laid over the picture (0-90). */
export type ChatBackground = { preset: BackgroundPreset } | { preset: "image"; blur: number; dim: number };

export const NEW_IMAGE = { preset: "image", blur: 0, dim: 35 } as const;

/** What a background is for: every chat, or one of them (its id). */
export type BackgroundTarget = "default" | (string & {});

interface Stored {
  base: ChatBackground;
  chats: Record<string, ChatBackground>;
}

interface BackgroundStore extends Stored {
  /** The core keeps them (an older one does not): without it nothing is offered. */
  available: boolean;
  /** Object URLs of the pictures loaded so far, by target. */
  images: Record<string, string>;
}

const KEY = "chat_background";
const imageKey = (target: BackgroundTarget) => `${KEY}_image:${target}`;
const NONE: ChatBackground = { preset: "none" };

const number = (v: unknown, max: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : fallback);

/** A background read back from storage; null when it makes no sense. */
export function parseBackground(v: unknown): ChatBackground | null {
  if (typeof v !== "object" || v === null) return null;
  const { preset, blur, dim } = v as Record<string, unknown>;
  if (preset === "image") return { preset, blur: number(blur, 20, NEW_IMAGE.blur), dim: number(dim, 90, NEW_IMAGE.dim) };
  const known = BACKGROUND_PRESETS.find((p) => p === preset);
  return known ? { preset: known } : null;
}

export function parseStored(raw: string | null): Stored {
  const out: Stored = { base: NONE, chats: {} };
  if (!raw) return out;
  try {
    const v = JSON.parse(raw) as Partial<Record<keyof Stored, unknown>>;
    out.base = parseBackground(v.base) ?? NONE;
    for (const [id, b] of Object.entries(v.chats ?? {})) {
      const parsed = parseBackground(b);
      if (parsed) out.chats[id] = parsed;
    }
  } catch {
    /* unreadable: the plain look */
  }
  return out;
}

const empty = (): BackgroundStore => ({ base: NONE, chats: {}, available: false, images: {} });
export const useChatBackgrounds = create<BackgroundStore>(empty);

/** Bumped when the account changes: answers for the one before are dropped. */
let session = 0;
let saveTimer: number | undefined;

export function resetChatBackgrounds() {
  session++;
  window.clearTimeout(saveTimer);
  Object.values(useChatBackgrounds.getState().images).forEach((u) => URL.revokeObjectURL(u));
  useChatBackgrounds.setState(empty(), true);
}

/** Reads them once signed in; those of chats that no longer exist are dropped. */
export async function loadChatBackgrounds(chatIds: string[]) {
  resetChatBackgrounds();
  const mine = session;
  try {
    const stored = parseStored(await api.localUiGet({ key: KEY }));
    if (mine !== session) return;
    useChatBackgrounds.setState({ ...stored, available: true });
    const gone = chatIds.length ? Object.keys(stored.chats).filter((id) => !chatIds.includes(id)) : [];
    for (const id of gone) await setChatBackground(id, null);
  } catch {
    /* older core: not offered */
  }
}

/** Loads the picture of a target, if it has one that is not loaded yet. */
export async function loadBackgroundImage(target: BackgroundTarget) {
  if (useChatBackgrounds.getState().images[target]) return;
  const mine = session;
  const data = await api.localUiGet({ key: imageKey(target) }).catch(() => null);
  if (!data || mine !== session || useChatBackgrounds.getState().images[target]) return;
  putImage(target, dataUrlBlob(data));
}

function dataUrlBlob(url: string): Blob {
  const bytes = Uint8Array.from(atob(url.slice(url.indexOf(",") + 1)), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: "image/jpeg" });
}

function putImage(target: BackgroundTarget, blob: Blob | null) {
  const images = { ...useChatBackgrounds.getState().images };
  if (images[target]) URL.revokeObjectURL(images[target]);
  delete images[target];
  if (blob) images[target] = URL.createObjectURL(blob);
  useChatBackgrounds.setState({ images });
}

async function save() {
  window.clearTimeout(saveTimer);
  const { base, chats } = useChatBackgrounds.getState();
  await api.localUiSet({ key: KEY, value: JSON.stringify({ base, chats } satisfies Stored) });
}

function put(target: BackgroundTarget, b: ChatBackground | null) {
  if (target === "default") {
    useChatBackgrounds.setState({ base: b ?? NONE });
    return;
  }
  const chats = { ...useChatBackgrounds.getState().chats };
  if (b) chats[target] = b;
  else delete chats[target];
  useChatBackgrounds.setState({ chats });
}

/** Chooses a preset, or with null goes back: to the default one (a chat), to the plain look
 *  (the default). The picture that was there is deleted. */
export async function setChatBackground(target: BackgroundTarget, b: { preset: BackgroundPreset } | null) {
  put(target, b);
  await save();
  putImage(target, null);
  await api.localUiSet({ key: imageKey(target), value: null });
}

/** Uses a picture, made small enough and without what the file says about itself (place, camera). */
export async function setBackgroundImage(target: BackgroundTarget, file: Blob) {
  const data = await shrink(file);
  await api.localUiSet({ key: imageKey(target), value: data });
  putImage(target, dataUrlBlob(data));
  put(target, NEW_IMAGE);
  await save();
}

/** Blur and dim of the picture in use; saved a moment after the slider stops. */
export function adjustBackgroundImage(target: BackgroundTarget, patch: { blur?: number; dim?: number }) {
  const s = useChatBackgrounds.getState();
  const cur = target === "default" ? s.base : s.chats[target];
  if (cur?.preset !== "image") return;
  put(target, { ...cur, ...patch });
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void save().catch(() => undefined), 400);
}

const MAX_SIDE = 1920;

/** The picture as a JPEG data URL, at most `MAX_SIDE` on its longer side. */
async function shrink(file: Blob): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no canvas");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}
