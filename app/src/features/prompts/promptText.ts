// Words for structured requests (PromptCard, chat list, notifications).

import type { TFunction } from "i18next";
import type { Prompt, PromptOption, PromptState } from "../../lib/types";

/** What a button says: the sender's label, or our words for an unlabeled approve / always / deny. */
export function promptOptionLabel(o: PromptOption, t: TFunction): string {
  if (o.label) return o.label;
  if (o.id === "approve") return t("prompt.approve");
  if (o.id === "always") return t("prompt.always");
  if (o.id === "deny") return t("prompt.deny");
  return o.id;
}

/** The state now: an open request past its deadline is expired, whatever was stored. */
export function promptState(p: Pick<Prompt, "state" | "expires_at">, now = Date.now()): PromptState {
  return p.state === "open" && p.expires_at != null && p.expires_at <= now ? "expired" : p.state;
}

/** One line for the chat list and notifications: "Request: Deploy to production?". */
export function promptPreview(question: string | null | undefined, t: TFunction): string {
  const q = (question ?? "").replace(/\s+/g, " ").trim();
  return q ? `${t("prompt.label")}: ${q}` : t("prompt.label");
}

const CONFIRM_ORDER = ["approve", "always", "deny"];

/** The buttons of a confirm request in the order shown: approve, always (when offered), deny. */
export function confirmOptions(options: PromptOption[]): PromptOption[] {
  const rank = (o: PromptOption) => {
    const i = CONFIRM_ORDER.indexOf(o.id);
    return i < 0 ? CONFIRM_ORDER.length : i;
  };
  return [...options].sort((a, b) => rank(a) - rank(b));
}

/** The tone and icon of a confirm button: approving ones are green, "always" the softer one. */
export function confirmTone(id: string): "approve" | "always" | "deny" {
  return id === "approve" ? "approve" : id === "always" ? "always" : "deny";
}
