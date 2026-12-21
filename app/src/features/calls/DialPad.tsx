// The dial pad of "Start a call" (CallsPane.tsx, NewCallPane): an account number is dialed
// with the keys, the keyboard or a paste, and once its 16 digits are there it is looked up with
// the same directory lookup as "New chat" (chats/accountLookup.ts, findAccount), so dialing
// reveals no more than typing the number in a search box. A call goes only to an account that
// was found, and never to ourselves or to someone we blocked.

import { Loader, Tooltip } from "@mantine/core";
import { IconBackspace } from "@tabler/icons-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { OfficialBadge } from "../../components/OfficialBadge";
import { UserAvatar } from "../../components/UserAvatar";
import { canExist, formatDialed, isComplete, NUMBER_DIGITS, pasteNumber, pressDigit } from "../../lib/dialPad";
import type { FoundAccount } from "../../lib/types";
import { useApp } from "../../store/app";
import { useAccountLookup } from "../chats/accountLookup";
import "./dial-pad.css";

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
/** Holding the delete key this long clears the whole number. */
const HOLD_MS = 550;

/** A short tick under the finger on touch screens (where the platform has one). */
const tick = (e: React.PointerEvent) => {
  if (e.pointerType === "touch") navigator.vibrate?.(8);
};

/** Keys typed into a field (a dialog over the pane, for one) are not the pad's. */
function typedInField(e: Event): boolean {
  const el = e.target as HTMLElement | null;
  return !!el && (el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName));
}

export function DialPad({ onCall, onClose }: { onCall: (accountId: string, video: boolean) => Promise<void>; onClose: () => void }) {
  const { t } = useTranslation();
  const [digits, setDigits] = useState("");
  const [busy, setBusy] = useState(false);
  /** The key last pressed on the keyboard, lit for a moment like a tapped one. */
  const [lit, setLit] = useState<string | null>(null);
  const complete = isComplete(digits);
  // Only a whole number that can exist is looked up (debounced in useAccountLookup): never
  // a part of one, so the lookup budget is spent once per number dialed.
  const lookup = useAccountLookup(canExist(digits) ? digits : "");
  const found: FoundAccount | null = lookup?.state === "done" ? lookup.found : null;
  const blocked = useApp((s) => (found ? !!s.contacts[found.account_id]?.blocked : false));
  const myName = useApp((s) => s.profile?.name);
  const callable = !!found && !found.is_me && !blocked && !busy;

  const call = useCallback(
    async (video: boolean) => {
      if (!found || found.is_me || blocked || busy) return;
      setBusy(true);
      try {
        await onCall(found.account_id, video);
      } finally {
        setBusy(false);
      }
    },
    [found, blocked, busy, onCall],
  );

  const press = (d: string) => setDigits((n) => pressDigit(n, d));
  const back = () => setDigits((n) => n.slice(0, -1));

  // The keyboard: digits, Backspace (with Ctrl/Alt/Cmd: everything), Enter calls, Escape closes.
  const flash = useRef<number | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (typedInField(e) || e.defaultPrevented) return;
      const mod = e.ctrlKey || e.metaKey || e.altKey;
      if (/^\d$/.test(e.key) && !mod) {
        e.preventDefault();
        press(e.key);
      } else if (e.key === "Backspace" || e.key === "Delete") {
        e.preventDefault();
        if (mod) setDigits("");
        else back();
      } else if (e.key === "Enter") {
        if ((e.target as HTMLElement | null)?.tagName === "BUTTON") return;
        e.preventDefault();
        void call(false);
        return;
      } else if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      } else return;
      setLit(/^\d$/.test(e.key) ? e.key : "back");
      if (flash.current !== null) window.clearTimeout(flash.current);
      flash.current = window.setTimeout(() => setLit(null), 140);
    };
    const onPaste = (e: ClipboardEvent) => {
      if (typedInField(e)) return;
      const text = e.clipboardData?.getData("text") ?? "";
      setDigits((n) => {
        const next = pasteNumber(n, text);
        return next ?? n;
      });
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("paste", onPaste);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("paste", onPaste);
    };
  }, [call, onClose]);
  useEffect(() => () => void (flash.current !== null && window.clearTimeout(flash.current)), []);

  // Delete: a tap removes a digit, holding it clears the number.
  const hold = useRef<{ timer: number; fired: boolean } | null>(null);
  const holdStart = (e: React.PointerEvent) => {
    tick(e);
    const h = { fired: false, timer: 0 };
    h.timer = window.setTimeout(() => {
      h.fired = true;
      if (e.pointerType === "touch") navigator.vibrate?.(15);
      setDigits("");
    }, HOLD_MS);
    hold.current = h;
  };
  const holdEnd = () => {
    if (hold.current) window.clearTimeout(hold.current.timer);
  };

  let result: React.ReactNode;
  if (!complete) {
    result = <div className="dial-hint">{digits ? t("dialPad.count", { n: digits.length, total: NUMBER_DIGITS }) : t("dialPad.placeholder")}</div>;
  } else if (!lookup || (lookup.state === "done" && !lookup.found) || lookup.state === "error") {
    const error = lookup?.state === "error";
    result = (
      <div className="dial-result" data-state="empty">
        <span className="row-icon" data-tone="soft">
          <Icon name={error ? "alert" : "search"} size={19} />
        </span>
        <div className="flex1">
          <div className="row-title">{error ? t("lookup.error") : t("lookup.notFound")}</div>
          {!error && <div className="row-sub">{t("lookup.notFoundNumber")}</div>}
        </div>
      </div>
    );
  } else if (lookup.state === "loading" || !found) {
    result = (
      <div className="dial-result" data-state="loading">
        <span className="row-icon" data-tone="soft">
          <Loader size={18} color="var(--accent-text)" />
        </span>
        <div className="flex1 row-title">{t("lookup.searching")}</div>
      </div>
    );
  } else {
    const name = found.is_me ? myName || formatDialed(found.number) : found.display_name;
    const sub = found.is_me ? t("dialPad.self") : blocked ? t("dialPad.blocked") : found.username && found.display_name !== `@${found.username}` ? `@${found.username}` : null;
    result = (
      <div className="dial-result" data-state="found">
        <UserAvatar name={name} path={found.avatar_path} seed={found.is_me ? "me" : found.account_id} size={44} />
        <div className="flex1">
          <div className="row-title name-badges">
            <span className="truncate">{name}</span>
            <OfficialBadge label={found.official} />
          </div>
          {sub && (
            <div className="row-sub truncate" dir="auto">
              {sub}
            </div>
          )}
        </div>
        {found.is_me ? (
          <span className="badge-soft" data-tone="muted">
            {t("lookup.isMe")}
          </span>
        ) : (
          blocked && (
            <span className="badge-soft" data-tone="danger">
              {t("chat.block.blocked")}
            </span>
          )
        )}
      </div>
    );
  }

  const key = (d: string) => (
    <button key={d} type="button" className="dial-key" data-lit={lit === d} onPointerDown={tick} onClick={() => press(d)} aria-label={d}>
      {d}
    </button>
  );

  return (
    <div className="dial-pad">
      <div className="dial-number" dir="ltr" role="status" aria-label={t("dialPad.number")} data-empty={!digits}>
        {digits ? formatDialed(digits) : "•••• •••• •••• ••••"}
      </div>
      <div className="dial-result-slot" aria-live="polite">
        {result}
      </div>
      <div className="dial-keys" dir="ltr">
        {KEYS.map(key)}
        <span aria-hidden />
        {key("0")}
        <button
          type="button"
          className="dial-key"
          data-kind="delete"
          data-lit={lit === "back"}
          disabled={!digits}
          aria-label={t("dialPad.delete")}
          title={t("dialPad.delete")}
          onPointerDown={holdStart}
          onPointerUp={holdEnd}
          onPointerLeave={holdEnd}
          onPointerCancel={holdEnd}
          onContextMenu={(e) => e.preventDefault()}
          onClick={() => {
            if (hold.current?.fired) {
              hold.current = null;
              return;
            }
            back();
          }}
        >
          <IconBackspace size={24} stroke={1.7} />
        </button>
      </div>
      <div className="dial-actions" dir="ltr">
        <Tooltip label={t("call.startVideo")}>
          <button type="button" className="dial-call" data-kind="video" disabled={!callable} onClick={() => void call(true)} aria-label={t("call.startVideo")}>
            <Icon name="video" size={22} />
          </button>
        </Tooltip>
        <Tooltip label={t("call.start")}>
          <button type="button" className="dial-call" data-kind="voice" disabled={!callable} onClick={() => void call(false)} aria-label={t("call.start")}>
            {busy ? <Loader size={20} color="currentColor" /> : <Icon name="phone" size={24} />}
          </button>
        </Tooltip>
        <span aria-hidden />
      </div>
    </div>
  );
}
