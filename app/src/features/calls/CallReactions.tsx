// Emoji reactions during a call: the button with six quick ones and the full picker, and the
// reactions floating over a tile (lib/callReactions.ts).

import { Popover } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { EmojiPicker } from "../../components/EmojiPicker";
import { Icon } from "../../components/Icon";
import { QUICK_REACTIONS, useCallReactions } from "../../lib/callReactions";

export function ReactionButton({ onReact, disabled, small }: { onReact: (emoji: string) => void; disabled?: boolean; small?: boolean }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [more, setMore] = useState(false);
  return (
    // Above the call screen (z-index 400).
    <Popover
      opened={open}
      onChange={(o) => {
        setOpen(o);
        if (!o) setMore(false);
      }}
      position="top"
      withinPortal
      zIndex={1000}
      shadow="md"
    >
      <Popover.Target>
        <button
          type="button"
          className="call-btn"
          data-tone="soft"
          data-size={small ? "sm" : undefined}
          data-testid="call-reactions"
          disabled={disabled}
          aria-label={t("call.reactions")}
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          <Icon name="smile" size={small ? 20 : 24} />
          <span>{t("call.reactions")}</span>
        </button>
      </Popover.Target>
      <Popover.Dropdown p={6}>
        <div className="call-reaction-bar" role="group" aria-label={t("call.reactions")}>
          {QUICK_REACTIONS.map((e) => (
            <button type="button" key={e} className="call-reaction-quick" aria-label={e} onClick={() => onReact(e)}>
              {e}
            </button>
          ))}
          <button type="button" className="call-reaction-quick" data-active={more} aria-label={t("call.moreEmoji")} title={t("call.moreEmoji")} onClick={() => setMore((m) => !m)}>
            <Icon name="plus" size={18} />
          </button>
        </div>
        {more && (
          <EmojiPicker
            height={220}
            onPick={(e) => {
              onReact(e);
              setMore(false);
            }}
          />
        )}
      </Popover.Dropdown>
    </Popover>
  );
}

/** The reactions of one sender (a peer's key, "me", or "peer" in a one-to-one call) floating
 *  up over its tile; the same emoji again shows as "×n". */
export function FloatingReactions({ sender, className }: { sender: string; className?: string }) {
  const items = useCallReactions((s) => s.items);
  const mine = items.filter((r) => r.sender === sender);
  if (mine.length === 0) return null;
  return (
    <div className={`call-reactions ${className ?? ""}`} aria-live="polite">
      {mine.map((r) => (
        // Keyed by count too: a repeat starts the float again.
        <span key={`${r.id}:${r.count}`} className="call-reaction">
          {r.emoji}
          {r.count > 1 && <small>×{r.count}</small>}
        </span>
      ))}
    </div>
  );
}
