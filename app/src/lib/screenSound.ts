// The computer's (or a tab's) sound while sharing the screen. Asked for only where the webview
// can leave our own sound out of it (`restrictOwnAudio`: Chromium on Windows and macOS): what
// the whole computer plays includes the voices of this very call, and sending those back would
// make everyone hear themselves. The sound is mixed into our voice (lib/voiceFx.ts).

const SCREEN: MediaTrackConstraints = { frameRate: { ideal: 15, max: 30 } };

/** "Share with sound" can be offered here. */
export function screenSoundSupported(): boolean {
  const c = navigator.mediaDevices?.getSupportedConstraints?.() as Record<string, boolean> | undefined;
  return typeof navigator.mediaDevices?.getDisplayMedia === "function" && !!c?.restrictOwnAudio && typeof AudioContext !== "undefined";
}

/** What to ask the system's picker for. */
export function displayOptions(sound: boolean): DisplayMediaStreamOptions {
  if (!sound) return { video: SCREEN, audio: false };
  const audio = { restrictOwnAudio: true, echoCancellation: false, noiseSuppression: false, autoGainControl: false };
  return { video: SCREEN, audio, systemAudio: "include" } as DisplayMediaStreamOptions;
}

/** The sound of a capture, if it can be sent without the call's own voices in it: another tab's,
 *  or the computer's with ours left out. Any other is stopped and dropped. */
export function usableSound(stream: MediaStream): MediaStreamTrack | null {
  const track = stream.getAudioTracks()[0];
  if (!track) return null;
  const surface = (stream.getVideoTracks()[0]?.getSettings() as { displaySurface?: string } | undefined)?.displaySurface;
  const ours = (track.getSettings() as { restrictOwnAudio?: boolean }).restrictOwnAudio;
  if (surface === "browser" || ours === true) return track;
  track.stop();
  stream.removeTrack(track);
  return null;
}
