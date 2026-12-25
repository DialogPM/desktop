// Video messages: short round clips recorded in the chat with the front camera. On the wire one
// is an ordinary video with `note` set, so apps from before it show a normal video.
//
// The clip is recorded and kept in memory only (never a temporary file) and handed to the core
// as bytes. The camera is let go of the moment the recording stops.

import { availableChoice, refreshDevices, useDevicePrefs, withDevice } from "./mediaDevices";
import { pickedFromFile, toOutgoingAttachment } from "./platform";
import type { OutgoingAttachment } from "./types";
import { pickedVideoFrame } from "./videoFrame";

export const NOTE_MAX_MS = 60_000;
/** Shorter than this is a slip of the finger, not a message (as for voice messages). */
export const NOTE_MIN_MS = 700;

// About 9 MB for a whole minute.
const VIDEO_BITS = 1_000_000;
const AUDIO_BITS = 64_000;

const FORMATS = [
  // Plays everywhere, also in the phones' own players. WebKit records this; Chromium does where
  // the system has the encoders.
  "video/mp4;codecs=avc1.42E01F,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01E,mp4a.40.2",
  "video/mp4;codecs=avc1.42E01F,opus",
  // Whatever this webview puts in an MP4.
  "video/mp4",
  // WebKitGTK, and Chromium without H.264.
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

/** What to record in: the most widely playable format this webview offers; null: none. */
export function noteFormat(supported: (type: string) => boolean): string | null {
  return FORMATS.find(supported) ?? null;
}

/** The camera (the one chosen for calls, else the front one) and the microphone. */
export async function openNoteCamera(): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("unsupported");
  // Square and modest: shown at the size of a hand. A camera that cannot do it gives what it
  // has, and the circle crops it.
  const video: MediaTrackConstraints = {
    facingMode: "user",
    width: { ideal: 480 },
    height: { ideal: 480 },
    aspectRatio: { ideal: 1 },
    frameRate: { ideal: 30, max: 30 },
  };
  const audio = { echoCancellation: true, noiseSuppression: true };
  const chosen = availableChoice(await refreshDevices(), "videoinput", useDevicePrefs.getState().camera);
  if (chosen) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video: withDevice(video, chosen) });
    } catch (e) {
      // Permission refused: the default camera would be refused too.
      if (e instanceof DOMException && e.name === "NotAllowedError") throw e;
      console.warn("chosen camera unavailable", e);
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio, video });
}

// Not every webview announces the start, and one that breaks may never announce the end: neither
// may leave the recorder waiting for ever.
const START_LIMIT = 1500;
const STOP_LIMIT = 5000;
const atMost = (p: Promise<void>, ms: number) => Promise.race([p, new Promise<void>((resolve) => window.setTimeout(resolve, ms))]);

export interface NoteRecording {
  /** Settles when the recorder has really started. */
  started: Promise<void>;
  /** Ends the recording; the clip, or null when the webview delivered nothing. */
  stop: () => Promise<Blob | null>;
}

/** `onEnded`: the recording ended by itself (the camera was unplugged, or an error). */
export function recordNote(stream: MediaStream, onEnded: () => void): NoteRecording {
  const mimeType = typeof MediaRecorder === "undefined" ? null : noteFormat((f) => MediaRecorder.isTypeSupported(f));
  if (!mimeType) throw new Error("no recording format");
  const rec = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: VIDEO_BITS, audioBitsPerSecond: AUDIO_BITS });
  const parts: Blob[] = [];
  let asked = false;
  rec.ondataavailable = (e) => {
    if (e.data.size) parts.push(e.data);
  };
  const stopped = new Promise<void>((resolve) => {
    rec.onstop = () => {
      resolve();
      if (!asked) onEnded();
    };
  });
  const started = new Promise<void>((resolve) => {
    rec.onstart = () => resolve();
  });
  rec.start();
  console.info(`video message: recording ${rec.mimeType || mimeType}`);
  return {
    started: atMost(started, START_LIMIT),
    stop: async () => {
      asked = true;
      if (rec.state !== "inactive") rec.stop();
      await atMost(stopped, STOP_LIMIT);
      // Without the codecs: the core and the other apps go by the plain type.
      const type = (rec.mimeType || mimeType).split(";")[0].trim();
      const clip = new Blob(parts, { type });
      return clip.size ? clip : null;
    },
  };
}

/** The clip as it is sent: with a frame of it, its size and its length. */
export async function noteAttachment(clip: Blob, ms: number, size: { width: number; height: number } | null): Promise<OutgoingAttachment> {
  const ext = clip.type === "video/mp4" ? "mp4" : "webm";
  const name = `video-${new Date().toISOString().replace(/[:.]/g, "-")}.${ext}`;
  const file = pickedFromFile(new File([clip], name, { type: clip.type }));
  try {
    const frame = await pickedVideoFrame(file);
    // The measured length: a recording often does not say its own.
    return await toOutgoingAttachment(file, "video", { ...size, ...frame, duration_ms: Math.min(Math.round(ms), NOTE_MAX_MS), note: true });
  } finally {
    URL.revokeObjectURL(file.url);
  }
}
