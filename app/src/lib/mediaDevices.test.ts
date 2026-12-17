import { describe, expect, it } from "vitest";
import { availableChoice, devicesOf, nextCamera, parsePrefs, speakerAfterChange, swapTrack, trackDeviceGone, withDevice, type MediaDeviceEntry } from "./mediaDevices";

const dev = (kind: MediaDeviceEntry["kind"], deviceId: string, label = ""): MediaDeviceEntry => ({ kind, deviceId, label });

const LIST: MediaDeviceEntry[] = [
  dev("audioinput", "default", "Default - Built-in"),
  dev("audioinput", "communications", "Communications - Built-in"),
  dev("audioinput", "mic-a", "Built-in"),
  dev("audioinput", "mic-b", "USB headset"),
  dev("videoinput", "cam-a", "FaceTime HD"),
  dev("videoinput", "cam-b", "USB camera"),
  dev("videoinput", "cam-c", "Desk camera"),
  dev("audiooutput", "default", "Default"),
  dev("audiooutput", "out-a", "Speakers"),
  dev("audiooutput", "out-b", "Headphones"),
];

describe("device list", () => {
  it("leaves out the default / communications aliases and duplicates", () => {
    expect(devicesOf(LIST, "audioinput").map((d) => d.deviceId)).toEqual(["mic-a", "mic-b"]);
    expect(devicesOf([...LIST, dev("audioinput", "mic-a")], "audioinput")).toHaveLength(2);
    // Without permission some webviews list devices with empty ids: nothing to choose from.
    expect(devicesOf([dev("audioinput", "")], "audioinput")).toEqual([]);
  });

  it("uses a saved device only while it is plugged in", () => {
    expect(availableChoice(LIST, "audioinput", "mic-b")).toBe("mic-b");
    expect(availableChoice(LIST, "audioinput", "mic-z")).toBeNull();
    expect(availableChoice(LIST, "audioinput", null)).toBeNull();
    // An id of another kind does not count.
    expect(availableChoice(LIST, "videoinput", "mic-b")).toBeNull();
  });

  it("cycles through the cameras", () => {
    expect(nextCamera(LIST, "cam-a")).toBe("cam-b");
    expect(nextCamera(LIST, "cam-c")).toBe("cam-a");
    // Unknown current camera: the first one.
    expect(nextCamera(LIST, undefined)).toBe("cam-a");
    expect(nextCamera([dev("videoinput", "cam-a")], "cam-a")).toBeNull();
  });
});

describe("saved choice", () => {
  it("reads only well-formed ids", () => {
    expect(parsePrefs(null)).toEqual({
      mic: null,
      camera: null,
      speaker: null,
    });
    expect(parsePrefs("not json")).toEqual({
      mic: null,
      camera: null,
      speaker: null,
    });
    expect(parsePrefs(JSON.stringify({ mic: "mic-b", camera: 3, speaker: "" }))).toEqual({ mic: "mic-b", camera: null, speaker: null });
    expect(parsePrefs(JSON.stringify({ mic: "x".repeat(600) })).mic).toBeNull();
  });
});

describe("constraints", () => {
  const base: MediaTrackConstraints = {
    width: { ideal: 1280 },
    facingMode: "user",
  };
  it("asks for the exact device and drops the facing mode", () => {
    expect(withDevice(base, "cam-b")).toEqual({
      width: { ideal: 1280 },
      deviceId: { exact: "cam-b" },
    });
  });
  it("keeps the base for the default device", () => {
    expect(withDevice(base, null)).toEqual(base);
  });
});

describe("unplugged devices", () => {
  const track = (deviceId: string | undefined, readyState = "live") => ({
    readyState,
    getSettings: () => ({ deviceId }),
  });
  it("notices a device in use that is gone", () => {
    expect(trackDeviceGone(LIST, "audioinput", track("mic-b"))).toBe(false);
    expect(trackDeviceGone(LIST, "audioinput", track("mic-z"))).toBe(true);
    expect(trackDeviceGone(LIST, "audioinput", track("mic-a", "ended"))).toBe(true);
  });
  it("does not guess when the system says nothing", () => {
    expect(trackDeviceGone(LIST, "audioinput", track(undefined))).toBe(false);
    expect(trackDeviceGone([], "audioinput", track("mic-a"))).toBe(false);
  });
  it("moves the sound back to the default and to the chosen speaker when it returns", () => {
    expect(speakerAfterChange(LIST, "out-z", "out-z")).toBeNull();
    expect(speakerAfterChange(LIST, null, "out-b")).toBe("out-b");
    expect(speakerAfterChange(LIST, "out-b", "out-b")).toBeUndefined();
    expect(speakerAfterChange(LIST, null, null)).toBeUndefined();
    // A webview that lists no outputs (cannot choose one): nothing changes.
    expect(speakerAfterChange([], "out-b", "out-b")).toBeUndefined();
  });
});

describe("swapping a track", () => {
  class FakeTrack {
    enabled = true;
    stopped = false;
    onended: (() => void) | null = null;
    constructor(readonly id: string) {}
    stop() {
      this.stopped = true;
    }
  }
  class FakeStream {
    tracks: FakeTrack[] = [];
    addTrack(t: FakeTrack) {
      this.tracks.push(t);
    }
    removeTrack(t: FakeTrack) {
      this.tracks = this.tracks.filter((x) => x !== t);
    }
  }
  it("keeps the stream, stops the old track and carries over mute", () => {
    const stream = new FakeStream();
    const old = new FakeTrack("old");
    old.enabled = false;
    stream.addTrack(old);
    const next = new FakeTrack("new");
    swapTrack(stream as unknown as MediaStream, old as unknown as MediaStreamTrack, next as unknown as MediaStreamTrack);
    expect(stream.tracks.map((t) => t.id)).toEqual(["new"]);
    expect(old.stopped).toBe(true);
    expect(next.enabled).toBe(false);
  });
});
