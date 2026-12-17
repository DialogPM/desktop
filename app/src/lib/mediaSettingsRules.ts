// Pure helpers of the media settings and reply privately (no backend: the mock and tests use them).

import type { AutoMediaKind, MediaSettings, MediaSettingsPatch, Message } from "./types";

export const AUTO_MEDIA_KINDS: AutoMediaKind[] = ["photos", "videos", "voice", "files"];

/** A patch applied to the settings, as the core does: absent fields stay as they are. */
export function mergeMediaSettings(cur: MediaSettings, patch: MediaSettingsPatch): MediaSettings {
  const auto = { ...cur.auto_download };
  for (const k of AUTO_MEDIA_KINDS) {
    const p = patch.auto_download?.[k];
    if (p) auto[k] = { wifi: p.wifi ?? auto[k].wifi, cellular: p.cellular ?? auto[k].cellular };
  }
  return { ...cur, high_quality: patch.high_quality ?? cur.high_quality, auto_download: auto };
}

/** Reply privately is offered on someone else's message in a group (never a view-once one, a
 * deleted one or a notice). */
export function canReplyPrivately(m: Message, conversationKind: string | undefined): boolean {
  return conversationKind === "group" && !m.outgoing && !m.deleted && !m.view_once && m.kind !== "system";
}
