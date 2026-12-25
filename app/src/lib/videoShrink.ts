// Compressing a video before it is sent (app/src-tauri/src/video_shrink.rs): the system's own
// encoder, 720p. Only where the desktop app has one (macOS today); when it fails, or the copy
// is not smaller, the original is sent.

import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import { IS_TAURI } from "./api";
import type { PickedFile } from "./platform";

/** Videos up to this size are sent as they are (the phone app's limit too). */
export const SHRINK_ABOVE = 8 * 1024 * 1024;

let supported: Promise<boolean> | null = null;
export function canShrinkVideos(): Promise<boolean> {
  return (supported ??= IS_TAURI ? tauriInvoke<boolean>("video_shrink_supported").catch(() => false) : Promise.resolve(false));
}

export const worthShrinking = (f: PickedFile): boolean => f.mime.startsWith("video/") && (f.size ?? 0) > SHRINK_ABOVE;

export const shrunkName = (name: string): string => `${name.replace(/\.[^.]*$/, "")}.mp4`;

/** The videos of one send: stopping them, by sending the originals or by giving up. */
export class ShrinkJob {
  original = false;
  cancelled = false;

  get stopped(): boolean {
    return this.original || this.cancelled;
  }
  sendOriginal() {
    this.original = true;
    this.stop();
  }
  cancel() {
    this.cancelled = true;
    this.stop();
  }
  private stop() {
    void tauriInvoke("video_shrink_cancel").catch(() => {});
  }
}

/** A smaller copy of the video (to pass to `forgetShrunk` once sent), or null to send it as it is. */
export async function shrinkVideo(f: PickedFile, job: ShrinkJob, onProgress: (p: number) => void): Promise<PickedFile | null> {
  if (job.stopped) return null;
  const timer = window.setInterval(() => {
    void tauriInvoke<number>("video_shrink_progress").then((p) => onProgress(Math.min(1, p)), () => {});
  }, 300);
  try {
    const out = f.path
      ? await tauriInvoke<PickedCopy | null>("video_shrink", new Uint8Array(), { headers: { path: f.path } })
      : f.file
        ? await tauriInvoke<PickedCopy | null>("video_shrink", new Uint8Array(await f.file.arrayBuffer()))
        : null;
    if (!out) return null;
    const copy: PickedFile = { name: shrunkName(f.name), mime: "video/mp4", size: out.size, path: out.path, url: "" };
    if (!job.stopped) return copy;
    forgetShrunk(copy);
    return null;
  } catch (e) {
    console.warn("video not compressed", e);
    return null;
  } finally {
    window.clearInterval(timer);
  }
}

interface PickedCopy {
  path: string;
  size: number | null;
}

/** Deletes a copy made by `shrinkVideo`. */
export function forgetShrunk(f: PickedFile) {
  if (f.path) void tauriInvoke("video_shrink_forget", { path: f.path }).catch(() => {});
}
