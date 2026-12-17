// Continuous playback of voice messages: when one ends, the next message of the chat plays
// on its own if it is a voice message not played yet (in this run of the app: whether a voice
// message was played is not stored). Same rule on mobile (mobile/lib/features/conversation/voice.dart).

import type { Message } from "./types";

type VoiceLike = Pick<Message, "id" | "kind" | "deleted" | "view_once" | "attachments">;

/** The voice message to play after `currentId`, or null (the next message is something else). */
export function nextVoiceId(
  ids: readonly string[],
  messages: Readonly<Record<string, VoiceLike | undefined>>,
  currentId: string,
  played: ReadonlySet<string>,
): string | null {
  const i = ids.indexOf(currentId);
  if (i < 0 || i + 1 >= ids.length) return null;
  const m = messages[ids[i + 1]];
  if (!m || m.kind !== "voice" || m.deleted || m.view_once || played.has(m.id)) return null;
  return m.attachments.length > 0 ? m.id : null;
}
