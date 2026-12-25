// A frame of a video, shown before it is played: sent with the video as its thumbnail, or taken
// from one that is already here. Everything stays in memory, and it is best effort: a video this
// webview cannot decode simply has no picture. The core makes its own small copy of the frame
// (sanitize.rs `video_thumbnail`), whatever this gives it.

import { api } from "./api";
import { forgetMediaSrc, resolveMediaSrc } from "./media";
import type { PickedFile } from "./platform";
import type { OutgoingAttachment } from "./types";

export type VideoFrame = Pick<OutgoingAttachment, "thumbnail" | "width" | "height" | "duration_ms">;

const MAX_SIDE = 320;
/** Reading the file and finding the frame: sending waits at most this long for it. */
const TIME_LIMIT = 6000;

/** Where to look, in seconds: the very first frame is often black. */
export function frameTime(duration: number): number {
  return Number.isFinite(duration) && duration > 0 ? Math.min(1, duration / 2) : 1;
}

/** The size of the frame: at most `MAX_SIDE` on the longest side, never enlarged. */
export function frameSize(width: number, height: number): { width: number; height: number } {
  const k = Math.min(1, MAX_SIDE / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

function event(video: HTMLVideoElement, name: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("too late"));
    video.addEventListener(name, () => resolve(), { once: true, signal });
    video.addEventListener("error", () => reject(new Error("not playable")), { once: true, signal });
    signal.addEventListener("abort", () => reject(new Error("too late")), { once: true });
  });
}

function draw(video: HTMLVideoElement): string | undefined {
  const canvas = document.createElement("canvas");
  Object.assign(canvas, frameSize(video.videoWidth, video.videoHeight));
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  // Nothing was painted (no decoded frame yet): no picture rather than a black one.
  if (ctx.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data[3] === 0) return undefined;
  return canvas.toDataURL("image/jpeg", 0.75);
}

/** Fills `out` as things become known, so that running out of time keeps the size at least. */
async function read(src: string, out: VideoFrame, signal: AbortSignal): Promise<void> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  try {
    const loaded = event(video, "loadeddata", signal);
    video.src = src;
    await loaded;
    if (!video.videoWidth || !video.videoHeight) return;
    out.width = video.videoWidth;
    out.height = video.videoHeight;
    if (Number.isFinite(video.duration) && video.duration > 0) out.duration_ms = Math.round(video.duration * 1000);
    const seeked = event(video, "seeked", signal);
    video.currentTime = frameTime(video.duration);
    await seeked;
    // Some webviews announce the seek before the new frame can be drawn. A video that is not on
    // the page may never report its frames: then a moment is enough.
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, 150);
      video.requestVideoFrameCallback?.(() => resolve());
    });
    out.thumbnail = draw(video);
  } finally {
    // Lets go of the decoder and the file at once, not when it is collected.
    video.removeAttribute("src");
    video.load();
  }
}

async function within(work: (out: VideoFrame, signal: AbortSignal) => Promise<void>): Promise<VideoFrame> {
  const out: VideoFrame = {};
  const late = new AbortController();
  let timer = 0;
  const limit = new Promise<void>((resolve) => {
    timer = window.setTimeout(() => {
      late.abort();
      resolve();
    }, TIME_LIMIT);
  });
  try {
    await Promise.race([work(out, late.signal), limit]);
  } catch (e) {
    console.info("no frame from this video", e);
  } finally {
    window.clearTimeout(timer);
  }
  // A copy: what is still running must not change it.
  return { ...out };
}

/** The frame, size and duration of a video about to be sent; what could not be found is missing. */
export function pickedVideoFrame(f: PickedFile): Promise<VideoFrame> {
  return within(async (out, signal) => {
    const path = f.url ? undefined : f.path;
    try {
      const src = path ? await resolveMediaSrc(path, f.mime, true) : f.url;
      if (src) await read(src, out, signal);
    } finally {
      // The whole video was read into memory only for this.
      if (path) forgetMediaSrc(path);
    }
  });
}

const tried = new Set<string>();
let queue: Promise<void> = Promise.resolve();

/**
 * Takes a frame of a video that is on this device and has none (from before they were sent with
 * one), already loaded at `src`, so that next time it is shown without reading the file. Once per
 * attachment while the app runs, one at a time.
 */
export function keepVideoFrame(messageId: string, attachmentId: string, src: string) {
  if (tried.has(attachmentId)) return;
  tried.add(attachmentId);
  queue = queue.then(async () => {
    const { thumbnail } = await within((out, signal) => read(src, out, signal));
    if (thumbnail) await api.setAttachmentThumbnail({ message_id: messageId, attachment_id: attachmentId, thumbnail }).catch(() => undefined);
  });
}
