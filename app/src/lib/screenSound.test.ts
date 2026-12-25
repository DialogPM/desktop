import { describe, expect, it } from "vitest";
import { displayOptions, usableSound } from "./screenSound";

function capture(surface: string, audio?: { restrictOwnAudio?: boolean }) {
  const sound = audio && { stopped: false, getSettings: () => audio, stop() { this.stopped = true; } };
  let tracks = sound ? [sound] : [];
  return {
    sound,
    stream: {
      getAudioTracks: () => tracks,
      getVideoTracks: () => [{ getSettings: () => ({ displaySurface: surface }) }],
      removeTrack: () => (tracks = []),
    } as unknown as MediaStream,
  };
}

describe("screen sound", () => {
  it("asks for sound only when wanted", () => {
    expect(displayOptions(false).audio).toBe(false);
    expect(displayOptions(true)).toMatchObject({ audio: { restrictOwnAudio: true }, systemAudio: "include" });
  });

  it("never sends the call's own voices back", () => {
    expect(usableSound(capture("monitor").stream)).toBeNull();
    expect(usableSound(capture("browser", {}).stream)).not.toBeNull();
    expect(usableSound(capture("monitor", { restrictOwnAudio: true }).stream)).not.toBeNull();
    const all = capture("monitor", { restrictOwnAudio: false });
    expect(usableSound(all.stream)).toBeNull();
    expect(all.sound?.stopped).toBe(true);
    expect(all.stream.getAudioTracks()).toEqual([]);
  });
});
