import { describe, expect, it } from "vitest";
import { CALL_CAPS, callGroupName, cameraPlan, moveTarget, peerSupportsCamera, peerSupportsGroup, videoLayout } from "./callCamera";

describe("adding a person", () => {
  it("needs a peer that follows the call into a group call", () => {
    expect(peerSupportsGroup({ sdp: "v=0", caps: [...CALL_CAPS] })).toBe(true);
    expect(peerSupportsGroup({ sdp: "v=0", caps: ["camera"] })).toBe(false);
    expect(peerSupportsGroup({ sdp: "v=0" })).toBe(false);
    expect(peerSupportsGroup(null)).toBe(false);
  });

  it("names the new group after everyone in the call", () => {
    expect(callGroupName(["Alex", " Bianca ", "", "Carla"])).toBe("Alex, Bianca, Carla");
    expect([...callGroupName(["x".repeat(80), "y".repeat(80)])].length).toBe(100);
    expect(callGroupName(["", " "])).toBe("Call");
  });

  it("accepts a move only with a group id and a call id", () => {
    const groupId = "0b7e5c5e-8f0a-4b0e-9d67-0d2d0f1c2a3b";
    expect(moveTarget({ group_id: groupId, call_id: "abc-1" })).toEqual({ groupId, callId: "abc-1" });
    expect(moveTarget({ group_id: "nope", call_id: "abc-1" })).toBeNull();
    expect(moveTarget({ group_id: groupId, call_id: "a/b" })).toBeNull();
    expect(moveTarget({ group_id: groupId })).toBeNull();
    expect(moveTarget(null)).toBeNull();
  });
});

describe("peerSupportsCamera", () => {
  it("is true only when the peer said so", () => {
    expect(peerSupportsCamera({ sdp: "v=0", caps: ["camera"] })).toBe(true);
    expect(peerSupportsCamera({ sdp: "v=0", caps: ["other", "camera"] })).toBe(true);
    expect(peerSupportsCamera({ sdp: "v=0", caps: [...CALL_CAPS] })).toBe(true);
  });

  it("treats an older version (no caps) and malformed values as no", () => {
    expect(peerSupportsCamera({ sdp: "v=0", video: false })).toBe(false);
    expect(peerSupportsCamera({ sdp: "v=0", caps: [] })).toBe(false);
    expect(peerSupportsCamera({ sdp: "v=0", caps: "camera" })).toBe(false);
    expect(peerSupportsCamera({ sdp: "v=0", caps: { camera: true } })).toBe(false);
    expect(peerSupportsCamera({ sdp: "v=0", caps: Array(17).fill("camera") })).toBe(false);
    expect(peerSupportsCamera(null)).toBe(false);
    expect(peerSupportsCamera(undefined)).toBe(false);
  });
});

describe("cameraPlan", () => {
  it("adds the video section in a plain voice call", () => {
    expect(cameraPlan(null)).toBe("add");
  });

  it("takes over a section that only receives (the peer turned its camera on first)", () => {
    expect(cameraPlan({ currentDirection: "recvonly", direction: "recvonly", hasTrack: false })).toBe("add");
    // Not negotiated yet (the peer's offer is being answered).
    expect(cameraPlan({ currentDirection: null, direction: "recvonly", hasTrack: false })).toBe("add");
  });

  it("only swaps the track where we already send (after a shared screen)", () => {
    expect(cameraPlan({ currentDirection: "sendrecv", direction: "sendrecv", hasTrack: false })).toBe("replace");
    expect(cameraPlan({ currentDirection: "sendonly", direction: "sendonly", hasTrack: true })).toBe("replace");
  });

  it("offers again when our sender is there but the section stopped sending", () => {
    expect(cameraPlan({ currentDirection: "sendrecv", direction: "recvonly", hasTrack: false })).toBe("replace-offer");
    expect(cameraPlan({ currentDirection: "recvonly", direction: "inactive", hasTrack: true })).toBe("replace-offer");
  });
});

describe("videoLayout", () => {
  const voice = { video: false, cameraOn: false, remoteCameraOn: false, screenOn: false, remoteScreenOn: false };

  it("keeps a voice call on the voice screen", () => {
    expect(videoLayout(voice)).toBe(false);
  });

  it("switches when either camera or screen is on, and back when all are off", () => {
    expect(videoLayout({ ...voice, cameraOn: true })).toBe(true);
    expect(videoLayout({ ...voice, remoteCameraOn: true })).toBe(true);
    expect(videoLayout({ ...voice, screenOn: true })).toBe(true);
    expect(videoLayout({ ...voice, remoteScreenOn: true })).toBe(true);
  });

  it("keeps a video call on the video screen with both cameras off", () => {
    expect(videoLayout({ ...voice, video: true })).toBe(true);
  });
});
