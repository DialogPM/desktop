// Turning the camera on during a one-to-one call that started as a voice call (store/calls.ts).
//
// The camera's video section is added to the call's peer connection with a "renegotiate" offer
// (the same one a shared screen uses), so the media stays on the call's DTLS-SRTP connection,
// whose fingerprint travels in the end-to-end encrypted signaling. Nobody's camera starts by
// itself: each side adds its own camera when its user asks for it.
//
// A peer on an older version would answer the offer but never show the video (its call screen
// stays a voice call). So each side says what it can do in the call's first offer / answer
// (`caps`), and the camera starts only when the peer said "camera".

/** What this client can do during a call, sent in the call's offer and its answer:
 *  - "camera": shows a camera turned on during a voice call (also in group calls);
 *  - "group": follows a one-to-one call into a group call when a person is added (the "move"
 *    signal, store/calls.ts). */
export const CALL_CAPS: readonly string[] = ["camera", "group"];

function hasCap(data: Record<string, unknown> | null | undefined, cap: string): boolean {
  const caps = data?.caps;
  return Array.isArray(caps) && caps.length <= 16 && caps.includes(cap);
}

/** Whether the peer's offer / answer says it shows a camera turned on during a voice call.
 *  Missing (an older version) or malformed: no. */
export function peerSupportsCamera(data: Record<string, unknown> | null | undefined): boolean {
  return hasCap(data, "camera");
}

/** Whether the peer's offer / answer says it follows the call into a group call when a person
 *  is added. Missing (an older version) or malformed: no. */
export function peerSupportsGroup(data: Record<string, unknown> | null | undefined): boolean {
  return hasCap(data, "group");
}

/** Name of the group created for a call that a person was added to: everyone's name, as all of
 *  them will see it (at most 100 characters, the limit of a group name). */
export function callGroupName(names: string[]): string {
  const name = names.map((n) => n.trim()).filter(Boolean).join(", ");
  return [...name].slice(0, 100).join("") || "Call";
}

/** A "move" from the peer: the group and the group call the one-to-one call continues in. */
export function moveTarget(data: Record<string, unknown> | null | undefined): { groupId: string; callId: string } | null {
  const groupId = data?.group_id;
  const callId = data?.call_id;
  if (typeof groupId !== "string" || typeof callId !== "string") return null;
  if (!/^[0-9a-fA-F-]{36}$/.test(groupId) || !/^[A-Za-z0-9-]{1,64}$/.test(callId)) return null;
  return { groupId, callId };
}

/** The call's video section as seen from our side (null: the call has none yet). */
export interface VideoSection {
  /** What we negotiated last (RTCRtpTransceiver.currentDirection). */
  currentDirection: string | null;
  /** What we ask for (RTCRtpTransceiver.direction). */
  direction: string;
  /** Our sender has a track (the camera, or a shared screen). */
  hasTrack: boolean;
}

/** How our camera gets onto the call:
 *  - "add": the call has no video section of ours in use: `addTrack` (which also takes over a
 *    section that so far only receives, and names our stream in it), then a new offer;
 *  - "replace": our sender was already sending (a screen shared earlier): only its track changes;
 *  - "replace-offer": our sender exists but the section does not send any more: track, direction
 *    and a new offer. */
export function cameraPlan(section: VideoSection | null): "add" | "replace" | "replace-offer" {
  if (!section) return "add";
  const sent = section.currentDirection === "sendrecv" || section.currentDirection === "sendonly";
  if (!sent && !section.hasTrack) return "add";
  return section.direction === "sendrecv" || section.direction === "sendonly" ? "replace" : "replace-offer";
}

/** The call screen shows the video layout (the peer's picture full-window, ours in a corner). */
export function videoLayout(call: { video: boolean; cameraOn: boolean; remoteCameraOn: boolean; screenOn: boolean; remoteScreenOn: boolean }): boolean {
  return call.video || call.cameraOn || call.remoteCameraOn || call.screenOn || call.remoteScreenOn;
}
