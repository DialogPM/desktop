// Microphone, camera and speaker of calls (1:1 and group calls).
//
// The choice is kept on this device only (localStorage, never synced: another computer has
// other devices). A device that is not plugged in when a call starts, or that goes away during
// the call, is replaced by the system's default and the user is told; the choice itself stays,
// so the device is used again once it is back.
//
// Switching during a call never renegotiates: the new track replaces the old one on every
// sender (RTCRtpSender.replaceTrack), for the one peer connection of a 1:1 call or for every
// pair of a group call. A new microphone goes through the voice effects / noise reduction like
// the old one (CallVoiceFx.micChanged).
//
// The speaker is chosen with HTMLMediaElement.setSinkId, which not every webview has (WebKit on
// macOS and Linux, Safari): there the choice is hidden and the system's output is used.

import { create } from "zustand";

export type DeviceKind = "audioinput" | "videoinput" | "audiooutput";

export interface MediaDeviceEntry {
  deviceId: string;
  kind: DeviceKind;
  label: string;
}

export interface DevicePrefs {
  /** Chosen device ids; null: the system's default. */
  mic: string | null;
  camera: string | null;
  speaker: string | null;
}

const PREFS_KEY = "chatapp-media-devices";
const EMPTY: DevicePrefs = { mic: null, camera: null, speaker: null };

/** Reads the saved choice; anything malformed counts as "default". */
export function parsePrefs(raw: string | null): DevicePrefs {
  if (!raw) return { ...EMPTY };
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const id = (x: unknown) => (typeof x === "string" && x.length > 0 && x.length <= 512 ? x : null);
    return { mic: id(v?.mic), camera: id(v?.camera), speaker: id(v?.speaker) };
  } catch {
    return { ...EMPTY };
  }
}

function loadPrefs(): DevicePrefs {
  try {
    return parsePrefs(localStorage.getItem(PREFS_KEY));
  } catch {
    return { ...EMPTY };
  }
}

export const useDevicePrefs = create<
  DevicePrefs & {
    setPref: (kind: keyof DevicePrefs, id: string | null) => void;
  }
>()((set, get) => ({
  ...loadPrefs(),
  setPref: (kind, id) => {
    set({ [kind]: id } as Partial<DevicePrefs>);
    const { mic, camera, speaker } = get();
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify({ mic, camera, speaker }));
    } catch {
      /* ignore */
    }
  },
}));

/** The devices this computer has, refreshed when one is plugged in or out. */
export const useDeviceList = create<{ devices: MediaDeviceEntry[] }>(() => ({
  devices: [],
}));

/** Devices of one kind, without the "default" / "communications" aliases of Chromium (the same
 *  devices again) and with a name for those the system has not named yet (no permission). */
export function devicesOf(all: readonly MediaDeviceEntry[], kind: DeviceKind): MediaDeviceEntry[] {
  const seen = new Set<string>();
  const out: MediaDeviceEntry[] = [];
  for (const d of all) {
    if (d.kind !== kind || !d.deviceId || d.deviceId === "default" || d.deviceId === "communications" || seen.has(d.deviceId)) continue;
    seen.add(d.deviceId);
    out.push(d);
  }
  return out;
}

/** The device name, or "Microphone 2" when the system has not named it yet. */
export function deviceLabel(d: MediaDeviceEntry, index: number, t: (key: string, opts?: Record<string, unknown>) => string): string {
  if (d.label) return d.label;
  const key = d.kind === "audioinput" ? "call.devices.micN" : d.kind === "videoinput" ? "call.devices.cameraN" : "call.devices.speakerN";
  return t(key, { n: index + 1 });
}

/** The saved device if it is plugged in, else null (the system's default). */
export function availableChoice(all: readonly MediaDeviceEntry[], kind: DeviceKind, preferred: string | null): string | null {
  if (!preferred) return null;
  return devicesOf(all, kind).some((d) => d.deviceId === preferred) ? preferred : null;
}

/** The camera after `current` (wrapping around), for the "switch camera" button; null with
 *  fewer than two cameras. */
export function nextCamera(all: readonly MediaDeviceEntry[], current: string | null | undefined): string | null {
  const cams = devicesOf(all, "videoinput");
  if (cams.length < 2) return null;
  const at = cams.findIndex((d) => d.deviceId === current);
  return cams[(at + 1) % cams.length].deviceId;
}

/** Whether the device a track was opened on is still there. A track whose device id is unknown
 *  (some webviews do not say) only counts as gone once it has ended. */
export function trackDeviceGone(all: readonly MediaDeviceEntry[], kind: DeviceKind, track: { readyState: string; getSettings?: () => MediaTrackSettings }): boolean {
  if (track.readyState === "ended") return true;
  const id = track.getSettings?.().deviceId;
  if (!id || id === "default") return false;
  // An empty list means the system would not tell us (no permission yet): nothing is gone.
  const list = devicesOf(all, kind);
  return list.length > 0 && !list.some((d) => d.deviceId === id);
}

/** The output to move the call's sound to after a plug-in / plug-out; undefined: no change.
 *  The one in use went away: the default. The chosen one came back: that one. */
export function speakerAfterChange(all: readonly MediaDeviceEntry[], current: string | null, preferred: string | null): string | null | undefined {
  const outs = devicesOf(all, "audiooutput");
  // No outputs listed: the webview does not tell (or cannot choose), nothing to do.
  if (outs.length === 0) return undefined;
  if (current && !outs.some((d) => d.deviceId === current)) return null;
  if (preferred && preferred !== current && outs.some((d) => d.deviceId === preferred)) return preferred;
  return undefined;
}

/** Constraints for a device: an exact id when one is chosen, else the base constraints. */
export function withDevice(base: MediaTrackConstraints, deviceId: string | null): MediaTrackConstraints {
  if (!deviceId) return { ...base };
  // A chosen camera is not "the user-facing one": the facing mode would conflict with it.
  const { facingMode: _facing, ...rest } = base;
  return { ...rest, deviceId: { exact: deviceId } };
}

/** The webview can send a call's sound to a chosen output. */
export function speakerSelectionSupported(): boolean {
  return typeof HTMLMediaElement !== "undefined" && typeof (HTMLMediaElement.prototype as { setSinkId?: unknown }).setSinkId === "function";
}

/** Sends an element's sound to the chosen output (no-op where the webview cannot). */
export async function applySpeaker(el: HTMLMediaElement, deviceId: string | null): Promise<void> {
  const sink = (el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> }).setSinkId;
  if (typeof sink !== "function") return;
  try {
    await sink.call(el, deviceId ?? "");
  } catch (e) {
    console.warn("speaker selection", e);
    // A device that vanished meanwhile: back to the default output.
    if (deviceId) await sink.call(el, "").catch(() => undefined);
  }
}

/** The speaker to use now: the saved one if plugged in, else the default. */
export function currentSpeaker(): string | null {
  return availableChoice(useDeviceList.getState().devices, "audiooutput", useDevicePrefs.getState().speaker);
}

/** Asks the system for its devices (labels only after a microphone / camera permission). */
export async function refreshDevices(): Promise<MediaDeviceEntry[]> {
  if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const list = await navigator.mediaDevices.enumerateDevices();
    const devices = list.map((d) => ({
      deviceId: d.deviceId,
      kind: d.kind as DeviceKind,
      label: d.label,
    }));
    useDeviceList.setState({ devices });
    return devices;
  } catch (e) {
    console.warn("enumerate devices", e);
    return useDeviceList.getState().devices;
  }
}

type DeviceListener = (devices: MediaDeviceEntry[]) => void;
const listeners = new Set<DeviceListener>();

/** Calls `fn` with the new list whenever a device is plugged in or out. Returns the unsubscribe. */
export function onDeviceChange(fn: DeviceListener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** getUserMedia with the chosen device; a chosen device that cannot be opened (unplugged, in use)
 *  falls back to the default one. `fellBack` tells the caller to say so. */
export async function openDevice(kind: "audio" | "video", base: MediaTrackConstraints, deviceId: string | null): Promise<{ stream: MediaStream; fellBack: boolean }> {
  if (deviceId) {
    try {
      return {
        stream: await navigator.mediaDevices.getUserMedia({
          [kind]: withDevice(base, deviceId),
        }),
        fellBack: false,
      };
    } catch (e) {
      // Permission refused: the default device would be refused too.
      if (e instanceof DOMException && e.name === "NotAllowedError") throw e;
      console.warn(`chosen ${kind} device unavailable`, e);
    }
  }
  return {
    stream: await navigator.mediaDevices.getUserMedia({ [kind]: { ...base } }),
    fellBack: !!deviceId,
  };
}

/** Puts `next` in `stream` in place of `prev` (stopped), keeping the stream object: peer
 *  connections were given it and the screens show it. */
export function swapTrack(stream: MediaStream, prev: MediaStreamTrack | undefined, next: MediaStreamTrack) {
  if (prev) {
    next.enabled = prev.enabled;
    stream.removeTrack(prev);
    prev.onended = null;
    prev.stop();
  }
  stream.addTrack(next);
}

/** Opens `deviceId` (or the default) and puts it in the call's stream in place of the current
 *  track of that kind. Null when nothing could be opened, or when `stillWanted` says the call
 *  ended (or changed) while the system opened the device. The caller then hands `next` to its
 *  senders (`prev` is stopped but still identifies them). */
export async function replaceDeviceTrack(
  stream: MediaStream,
  kind: "audio" | "video",
  base: MediaTrackConstraints,
  deviceId: string | null,
  stillWanted: () => boolean,
): Promise<{
  prev: MediaStreamTrack | undefined;
  next: MediaStreamTrack;
  fellBack: boolean;
} | null> {
  let opened: { stream: MediaStream; fellBack: boolean };
  try {
    opened = await openDevice(kind, base, deviceId);
  } catch (e) {
    console.warn(`call: ${kind} device could not be opened`, e);
    return null;
  }
  const next = kind === "audio" ? opened.stream.getAudioTracks()[0] : opened.stream.getVideoTracks()[0];
  if (!next || !stillWanted()) {
    opened.stream.getTracks().forEach((t) => t.stop());
    return null;
  }
  const prev = kind === "audio" ? stream.getAudioTracks()[0] : stream.getVideoTracks()[0];
  swapTrack(stream, prev, next);
  return { prev, next, fellBack: opened.fellBack };
}

let watched = false;

/** Starts following plug-in / plug-out (once; the calls register their listeners). */
export function watchDevices() {
  if (watched || typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) return;
  watched = true;
  navigator.mediaDevices.addEventListener("devicechange", () => {
    void refreshDevices().then((devices) => listeners.forEach((l) => l(devices)));
  });
  void refreshDevices();
}
