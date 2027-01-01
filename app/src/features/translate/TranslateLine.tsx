// Translation of a received message in its bubble (store/translate.ts): the button on its time row,
// and, under the newest messages of a chat, the question after the first translation, or the line
// that says it happens by itself.

import { Loader } from "@mantine/core";
import { useEffect, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { useLongPress } from "../../lib/hooks";
import { capitalized, languageName } from "../../lib/languageNames";
import type { Message } from "../../lib/types";
import {
  answer,
  autoIn,
  ensureTranslate,
  leave,
  look,
  offers,
  ownLangs,
  questionIn,
  shownOf,
  stopAuto,
  targetOf,
  toggle,
  TRANSLATE,
  translatableOf,
  translationOf,
  useTranslate,
  type Translatable,
  type Translation,
} from "../../store/translate";
import { useVoiceText } from "../../store/voiceText";
import { openTranslateDialog } from "./TranslateDialog";

/** The translation shown in place of a message; undefined: the message as it was written. */
export const useShownTranslation = (m: Message): Translation | undefined => useTranslate((s) => shownOf(s, m));

interface LineProps {
  message: Message;
  disabled?: boolean;
  /** The time and its marks, at the end of the row. */
  children?: ReactNode;
}

/** The row under a text: the button and what it says at the start, the time at the end. While it is
 *  on screen the language of the text is found out, and the text translated if that happens by
 *  itself. */
export function TranslateLine(props: LineProps) {
  return TRANSLATE && !props.message.outgoing ? <Line {...props} /> : props.children;
}

function Line({ message, disabled, children }: LineProps) {
  useEffect(ensureTranslate, []);
  // The words of a voice message come and change on their own.
  useVoiceText((s) => (message.kind === "voice" ? s.transcripts[message.id] : undefined));
  const text = translatableOf(message);
  const offered = useTranslate((s) => offers(s, text));
  // What decides whether it is translated by itself.
  const prefs = useTranslate((s) => s.prefs);
  const langs = useTranslate((s) => s.langs);
  const chats = useTranslate((s) => s.chats);
  const own = ownLangs({ prefs, langs }).join(" ");
  const { id } = message;
  const words = text?.text;
  useEffect(() => {
    const t = translatableOf(message);
    if (!t) return;
    void look(t);
    return () => leave(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new object for the same text is no reason to look again
  }, [id, words, prefs, langs, chats, own]);
  if (!text || !offered) return children;
  return (
    <div className="translate-line" inert={disabled}>
      <TranslateButton text={text} />
      {children}
    </div>
  );
}

/** The icon, with a soft background and "Translated" while the translation is shown. While
 *  something is going on it says what, and a click stops it. */
export function TranslateButton({ text }: { text: Translatable }) {
  const { t } = useTranslation();
  const now = useTranslate((s) => translationOf(s, text));
  const testing = useTranslate((s) => s.testing);
  const getting = useTranslate((s) => s.downloading !== null) && now?.state === "loading";
  const part = useTranslate((s) => (getting && s.total > 0 ? Math.min(1, s.received / s.total) : null));
  const target = useTranslate(targetOf);
  const settings = () => openTranslateDialog(text);
  const long = useLongPress(settings, 450, true);

  const on = now?.state === "done" && now.shown;
  const busy = now?.state === "loading" || now?.state === "working";
  let says: string | null = null;
  if (now?.state === "loading") says = t(getting ? "translate.getting" : testing ? "voiceText.checking" : "translate.working");
  // By itself it happens quietly.
  else if (now?.state === "working") says = now.alone ? null : t("translate.working");
  else if (now?.state === "failed") says = t(now.note ?? "translate.failed");
  else if (on) says = now.numbersDiffer ? `${t("translate.done")} · ${t("translate.numbers")}` : t("translate.done");

  let label = on ? t("translate.labelDone", { lang: languageName(now.from) }) : t("translate.label", { lang: languageName(now?.to ?? target ?? "") });
  if (busy && says) label = `${says} ${t("common.cancel")}`;
  else if (now?.state === "failed" || (on && now.numbersDiffer)) label = `${says}. ${label}`.replace("..", ".");

  const stop = (e: PointerEvent | MouseEvent) => e.stopPropagation();
  return (
    <button
      type="button"
      className="translate-btn"
      data-on={on || undefined}
      data-failed={now?.state === "failed" || undefined}
      aria-pressed={busy ? undefined : on}
      aria-label={label}
      aria-keyshortcuts="Shift+Enter"
      title={busy ? t("common.cancel") : label}
      {...long.handlers}
      onPointerDown={(e) => {
        // The bubble has a long press of its own.
        stop(e);
        long.handlers.onPointerDown(e);
      }}
      onClick={(e) => {
        stop(e);
        if (!long.consumeClick()) void toggle(text);
      }}
      onContextMenu={(e) => {
        stop(e);
        e.preventDefault();
        long.handlers.onPointerCancel();
        settings();
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== "Enter" || !e.shiftKey) return;
        e.preventDefault();
        settings();
      }}
    >
      <span className="translate-icon">
        {busy && says ? (
          <>
            <Loader size={20} color="currentColor" />
            <Icon name="x" size={10} strokeWidth={2.6} />
          </>
        ) : (
          <Icon name="translate" size={16} />
        )}
      </span>
      {says && (
        <span className="translate-says" role={now?.state === "failed" ? "alert" : undefined}>
          {says}
          {part !== null && <span className="mono"> {Math.round(part * 100)}%</span>}
        </span>
      )}
    </button>
  );
}

/** What is under the messages of a chat now: its height is part of the list's. */
export const useTranslateFooter = (chat: string): string =>
  useTranslate((s) => {
    const asked = questionIn(s, chat);
    return asked ? `ask ${asked}` : `auto ${autoIn(s, chat) ?? ""}`;
  });

/** Under the newest message of a chat: the question, once for each language, or which language is
 *  translated by itself. */
export function TranslateFooter({ conversationId }: { conversationId: string }) {
  const { t } = useTranslation();
  const asked = useTranslate((s) => questionIn(s, conversationId));
  const auto = useTranslate((s) => autoIn(s, conversationId));
  if (!TRANSLATE || (!asked && !auto)) return null;
  return (
    <div className="msg-lane translate-foot">
      {asked ? (
        <div className="translate-ask" role="group" aria-label={t("translate.ask", { lang: languageName(asked) })}>
          <span role="status">{t("translate.ask", { lang: languageName(asked) })}</span>
          <button type="button" data-yes onClick={() => answer(conversationId, true)}>
            {t("settings.calls.lowData_always")}
          </button>
          <button type="button" onClick={() => answer(conversationId, false)}>
            {t("call.stats.no")}
          </button>
        </div>
      ) : (
        auto && (
          <div className="translate-auto">
            <Icon name="translate" size={13} />
            <span>{capitalized(t("translate.autoLine", { lang: languageName(auto) }))} ·</span>
            <button type="button" onClick={() => stopAuto(conversationId, auto)}>
              {t("agent.stop")}
            </button>
          </div>
        )
      )}
    </div>
  );
}
