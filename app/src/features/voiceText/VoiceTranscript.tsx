// The text of a voice message (store/voiceText.ts): the button at the end of its player that offers
// to turn the feature on, and, once it is on, the text under the player.

import { Loader } from "@mantine/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import type { Attachment, Message } from "../../lib/types";
import {
  cancelTranscript,
  ensureVoiceText,
  isOffered,
  isReady,
  langName,
  recallTranscript,
  takeWaiting,
  setVoiceTextPrefs,
  transcribe,
  useVoiceText,
  VOICE_TEXT,
  waitFor,
} from "../../store/voiceText";
import { downloadAttachment } from "../conversation/attachmentActions";
import { TranslateLine, useShownTranslation } from "../translate/TranslateLine";
import { openEnableVoiceText } from "./EnableDialog";
import { SpokenLangMenu } from "./SpokenLangMenu";

/** Whether voice messages have a button for their text: their player is then wider. */
export function useVoiceTextShown(): boolean {
  useEffect(ensureVoiceText, []);
  return useVoiceText((s) => isReady(s) || isOffered(s));
}

/** At the end of the player while the feature is off. */
export function TranscribeOffer({ message, a, disabled }: { message: Message; a: Attachment; disabled?: boolean }) {
  const { t } = useTranslation();
  const offered = useVoiceText((s) => isOffered(s) && !s.waiting[message.id]);
  if (!VOICE_TEXT || !offered) return null;
  const ask = () => {
    const wait = () => {
      waitFor(message.id);
      if (!a.local_path) downloadAttachment(message, a);
    };
    // Already being turned on: this message gets its text as well.
    if (useVoiceText.getState().enabling) wait();
    else openEnableVoiceText(wait);
  };
  return (
    <button
      type="button"
      className="voice-text-offer"
      title={t("voiceText.on")}
      aria-label={`${t("voiceText.transcribe")}: ${t("voiceText.enable")}`}
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={ask}
    >
      <Icon name="transcript" size={17} strokeWidth={2.2} />
    </button>
  );
}

/** Under the player: how far turning the feature on is, for the message it was turned on from. */
function Enabling() {
  const { t } = useTranslation();
  const name = useVoiceText((s) => langName(s, s.enabling ?? ""));
  const testing = useVoiceText((s) => s.testing);
  const part = useVoiceText((s) => (s.testing ? 1 : s.total > 0 ? Math.min(1, s.received / s.total) : 0));
  return (
    <div className="voice-text-loading" role="status">
      <div className="voice-text-loading-head">
        <Icon name="download" size={14} strokeWidth={2.2} />
        <span className="flex1">{testing ? t("voiceText.checking") : t("voiceText.downloading", { name })}</span>
        {!testing && <span className="mono">{Math.round(part * 100)}%</span>}
      </div>
      <div className="voice-text-bar">
        <span style={{ width: `${part * 100}%` }} />
      </div>
      <div className="voice-text-soon">{t("voiceText.soon")}</div>
    </div>
  );
}

export function TranscriptSection({ message, a, disabled }: { message: Message; a: Attachment; disabled?: boolean }) {
  const { t } = useTranslation();
  const { id, outgoing } = message;
  const path = a.local_path;
  const ready = useVoiceText(isReady);
  const enabling = useVoiceText((s) => s.enabling !== null && !!s.waiting[id]);
  const auto = useVoiceText((s) => s.prefs.auto);
  const now = useVoiceText((s) => s.transcripts[id]);
  const lang = useVoiceText((s) => (now ? langName(s, now.lang) : ""));
  const translated = useShownTranslation(message);
  const [open, setOpen] = useState(true);
  // Its text was asked for before the recording was on this computer.
  const wanted = useRef(false);
  const startedAlone = useRef(false);

  // The text from before. Without one, a message that waited for the feature is transcribed, and
  // a received one by itself if the user wants that.
  useEffect(() => {
    if (!ready) return;
    let gone = false;
    if (takeWaiting(id)) wanted.current = true;
    void recallTranscript(id).then(() => {
      if (gone || !path || useVoiceText.getState().transcripts[id]) return;
      if (wanted.current) wanted.current = false;
      else if (auto && !outgoing) startedAlone.current = true;
      else return;
      void transcribe({ id }, { local_path: path });
    });
    return () => {
      gone = true;
    };
  }, [ready, id, path, auto, outgoing]);

  // Scrolled past before its turn came: it starts again when it is back on screen.
  useEffect(
    () => () => {
      if (startedAlone.current) cancelTranscript(id);
    },
    [id],
  );

  const write = useCallback(
    (inLang?: string) => {
      startedAlone.current = false;
      setOpen(true);
      // The language chosen for one message is the one of the next ones too.
      if (inLang) setVoiceTextPrefs({ lang: inLang });
      void transcribe({ id }, { local_path: path }, inLang);
    },
    [id, path],
  );

  if (!VOICE_TEXT) return null;
  if (!ready) return enabling ? <Enabling /> : null;
  if (!path) return null;

  const running = now?.state === "running";
  const done = now?.state === "done";
  const body = now?.state === "failed" ? t("voiceText.failed") : done && !now.text ? t("voiceText.nothing") : (now?.text ?? "");
  const press = () => {
    if (running) cancelTranscript(id);
    else if (done) setOpen(!open);
    else write();
  };
  return (
    <div className="voice-text" inert={disabled} onClick={(e) => e.stopPropagation()}>
      <button type="button" className="voice-text-btn" aria-expanded={done ? open : undefined} title={running ? t("common.cancel") : undefined} onClick={press}>
        {running ? <Loader size={14} color="currentColor" /> : <Icon name="transcript" size={16} strokeWidth={2.2} />}
        <span>{running ? t("voiceText.working") : t("voiceText.transcribe")}</span>
        {running && now.part > 0 && <span className="mono voice-text-part">{Math.round(now.part * 100)}%</span>}
        <span className="voice-text-chev" data-open={(done && open) || undefined}>
          <Icon name={running ? "x" : "chevron"} size={15} strokeWidth={2.2} />
        </span>
      </button>
      {body && open && (
        <>
          <div className="voice-text-body" data-plain={!!now?.text || undefined} dir="auto">
            {translated?.text ?? body}
          </div>
          {!running && <TranslateLine message={message} disabled={disabled} />}
          {!running && (
            <div className="voice-text-foot">
              <Icon name="monitor" size={13} />
              <span>
                {t("voiceText.onDevice")} · {lang}
              </span>
              <SpokenLangMenu selected={now?.lang ?? ""} onPick={write}>
                <button type="button" className="voice-text-link">
                  {t("voiceText.otherLang")}
                </button>
              </SpokenLangMenu>
            </div>
          )}
        </>
      )}
    </div>
  );
}
