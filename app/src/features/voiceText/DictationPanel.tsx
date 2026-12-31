// Dictation, in place of the message field: what is said shows as text while it is said. Ended, the
// text goes to the message field, to be corrected and sent like any other (Composer.tsx); it is
// never sent by itself. The sound goes from the microphone to the recognizer in this app and is
// not kept (lib/dictationMic.ts, store/voiceText.ts).

import { Tooltip } from "@mantine/core";
import { notifications } from "@mantine/notifications";
import { IconPlayerStopFilled } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import i18n from "../../i18n";
import { formatDuration } from "../../lib/format";
import { pausePlayback } from "../../lib/playingNow";
import { useCall } from "../../store/calls";
import { useGroupCall } from "../../store/groupCalls";
import { joinText, langName, setVoiceTextPrefs, usedLang, useVoiceText, type DictatedText } from "../../store/voiceText";
import { DictationSession } from "./dictationSession";
import { SpokenLangMenu } from "./SpokenLangMenu";

const NOTHING: DictatedText = { done: "", open: "" };
const LEVELS = 30;

const inCall = () => useCall.getState().call !== null || useGroupCall.getState().call !== null;

/** Whether the microphone is taken by a call. */
export function useInCall(): boolean {
  const one = useCall((s) => s.call !== null);
  const group = useGroupCall((s) => s.call !== null);
  return one || group;
}

interface Props {
  /** Told of every change: what there is, should the chat be left. */
  onText: (text: string) => void;
  /** It is over; `send`: the user pressed Send. An empty text: nothing was said. */
  onDone: (text: string, send: boolean) => void;
  onCancel: () => void;
}

export function DictationPanel({ onText, onDone, onCancel }: Props) {
  const { t } = useTranslation();
  const session = useRef<DictationSession | null>(null);
  const [text, setText] = useState<DictatedText>(NOTHING);
  const [levels, setLevels] = useState<number[]>([]);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [closing, setClosing] = useState(false);
  const [lang, setLang] = useState(() => usedLang(useVoiceText.getState()));
  const name = useVoiceText((s) => langName(s, lang));
  const box = useRef<HTMLDivElement>(null);
  const handlers = useRef({ onText, onDone, onCancel });
  useEffect(() => {
    handlers.current = { onText, onDone, onCancel };
  });

  const end = async (send: boolean) => {
    const s = session.current;
    if (!s || s.over) return;
    setClosing(true);
    const said = await s.finish();
    // Left meanwhile: the chat has what was shown last.
    if (session.current === s) handlers.current.onDone(said, send);
  };
  const endRef = useRef(end);
  useEffect(() => {
    endRef.current = end;
  });

  useEffect(() => {
    // What plays in the chat would be heard too.
    pausePlayback();
    let first = true;
    const s = new DictationSession(usedLang(useVoiceText.getState()), {
      text: (now) => {
        setText(now);
        handlers.current.onText(joinText(now.done, now.open));
      },
      sound: (level) => {
        if (first) setStartedAt(Date.now());
        first = false;
        setLevels((l) => [...l.slice(1 - LEVELS), level]);
      },
      failed: () => {
        notifications.show({ color: "red", message: i18n.t("voiceText.dictationStopped") });
        void endRef.current(false);
      },
    });
    session.current = s;
    s.open(() => void endRef.current(false)).catch((e: unknown) => {
      if (s.over) return;
      console.warn("microphone unavailable", e instanceof Error ? e.name : "");
      notifications.show({ color: "red", message: i18n.t("voice.micError") });
      s.drop();
      handlers.current.onCancel();
    });
    // A call takes the microphone; what was said is kept.
    const onCall = () => {
      if (inCall()) void endRef.current(false);
    };
    const off = [useCall.subscribe(onCall), useGroupCall.subscribe(onCall)];
    return () => {
      off.forEach((f) => f());
      session.current = null;
      if (!s.over) s.drop();
    };
  }, []);

  useEffect(() => {
    if (startedAt === null || closing) return;
    const timer = window.setInterval(() => setElapsed(Date.now() - startedAt), 250);
    return () => window.clearInterval(timer);
  }, [startedAt, closing]);

  useEffect(() => {
    box.current?.scrollTo({ top: box.current.scrollHeight });
  }, [text]);

  const cancel = () => {
    session.current?.drop();
    onCancel();
  };

  const speak = (code: string) => {
    setLang(code);
    setVoiceTextPrefs({ lang: code });
    void session.current?.speak(code);
  };

  const listening = startedAt !== null && !closing;
  const empty = !text.done && !text.open;
  return (
    <div className="dictation" role="group" aria-label={t("voiceText.dictation")}>
      <div className="dictation-top">
        <span className="dictation-dot" data-on={listening || undefined} />
        <span className="dictation-state">{closing ? t("voiceText.working") : listening ? t("voiceText.listening") : t("voiceText.starting")}</span>
        <span className="mono dictation-time">{formatDuration(elapsed)}</span>
        <div className="dictation-wave" aria-hidden>
          {levels.map((v, i) => (
            <i key={i} style={{ height: `${Math.max(14, v * 100)}%` }} />
          ))}
        </div>
        <span className="dictation-local" title={t("voiceText.local")}>
          <Icon name="monitor" size={14} />
          <span>{t("voiceText.local")}</span>
        </span>
        <SpokenLangMenu selected={lang} onPick={speak}>
          <button type="button" className="dictation-lang" disabled={closing} aria-label={`${t("voiceText.spoken")}: ${name}`}>
            <Icon name="globe" size={15} />
            {name}
            <Icon name="chevron" size={14} style={{ transform: "rotate(90deg)" }} />
          </button>
        </SpokenLangMenu>
      </div>
      <div className="dictation-main">
        <Tooltip label={t("voiceText.discard")}>
          <button type="button" className="composer-round dictation-x" disabled={closing} onClick={cancel} aria-label={t("voiceText.discard")}>
            <Icon name="x" size={20} />
          </button>
        </Tooltip>
        <div className="dictation-text" ref={box} dir="auto" aria-live="polite">
          {text.done}
          {text.done && text.open && " "}
          <span className="dictation-open">{text.open}</span>
          {!closing && <span className="dictation-caret" aria-hidden />}
        </div>
        <button type="button" className="btn btn-secondary dictation-stop" autoFocus disabled={closing} onClick={() => void end(false)}>
          <IconPlayerStopFilled size={16} />
          {t("agent.stop")}
        </button>
        <Tooltip label={t("composer.send")}>
          <button type="button" className="composer-send" disabled={closing || empty} onClick={() => void end(true)} aria-label={t("composer.send")}>
            <Icon name="send" size={19} />
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
