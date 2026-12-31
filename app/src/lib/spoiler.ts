// Photos and videos sent behind a spoiler (Attachment.spoiler, engine/spoiler.rs): covered
// everywhere until the person reveals them on this device.

import type { Attachment } from "./types";

/** Behind a spoiler not opened here: neither the file nor its thumbnail may show as it is. */
export function isCovered(a: Pick<Attachment, "spoiler" | "revealed"> | null | undefined): boolean {
  return !!a?.spoiler && !a.revealed;
}
