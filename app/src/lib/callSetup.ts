// How a call is set up quickly (the same as mobile/lib/state/call_setup.dart), in what
// store/calls.ts does:
// - The caller's candidates go out while the other side rings, right after the offer and to every
//   device of the peer, so the connection starts with the answer instead of after it. They carry
//   this computer's addresses: only to someone whose chat is accepted here (a contact, a chat we
//   started before or wrote in, an accepted request). For anyone else they wait for the answer.
// - The side that is called asks for the servers and opens its peer connection while it rings, and
//   gathers its own candidates. Nothing goes to the caller before the answer, and nothing of the
//   caller's is given to the connection either: its candidates, and the offer itself, would make
//   this computer send to addresses the caller chose, which tells them ours.
//
// The server's operator can turn off either (lib/callSettings.ts `callRules`): the candidates then
// always wait for the answer, and the connection is opened with it.

import { MAX_REMOTE_ICE } from "./callChecks";

/** Whether our candidates wait. `accepted`: the peer's chat was accepted before this call;
 *  `offerSent`: our first offer is out; `peerKnown`: we know which device we talk to (after the
 *  answer, so also in a restart). */
export function holdLocalIce(c: { outgoing: boolean; peerKnown: boolean; accepted: boolean; offerSent: boolean }): boolean {
  return c.outgoing && !c.peerKnown && !(c.accepted && c.offerSent);
}

/** Whether the device that answered gets the `early` candidates it was sent while ringing once
 *  more: it drops those that came before it knew of the call. Not when both together would use up
 *  what it takes in one call, and leave no room for later ones. */
export function resendEarlyIce(early: number): boolean {
  return early * 2 <= MAX_REMOTE_ICE;
}

/** Whether a connection opened before the microphone finds this computer's real addresses. A web
 *  view hides them from a page that may not use the microphone, and decides it as the connection
 *  is opened: there it is opened with the answer, as the microphone is. */
export async function canOpenAhead(): Promise<boolean> {
  try {
    return (await navigator.permissions.query({ name: "microphone" as PermissionName })).state === "granted";
  } catch {
    return false;
  }
}
