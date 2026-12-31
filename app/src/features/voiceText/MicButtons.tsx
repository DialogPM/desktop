// The buttons at the end of the empty message field: the round one, which records a voice message
// or dictates, whichever was used last, and beside it the other of the two. While voice to text is
// off, the one for dictation offers to turn it on. Where there is no voice to text (the web
// client, a computer that cannot do it), only the microphone is left.

import { Tooltip } from "@mantine/core";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { canDictate, ensureVoiceText, isBusy, setVoiceTextPrefs, showsDictation, useVoiceText, VOICE_TEXT } from "../../store/voiceText";
import { useInCall } from "./DictationPanel";
import { openEnableVoiceText } from "./EnableDialog";

export function MicButtons({ onVoice, onDictate }: { onVoice: () => void; onDictate: () => void }) {
  const { t } = useTranslation();
  useEffect(ensureVoiceText, []);
  const shown = useVoiceText(showsDictation) && VOICE_TEXT;
  const can = useVoiceText(canDictate);
  const busy = useVoiceText((s) => isBusy(s) && !canDictate(s));
  const part = useVoiceText((s) => (s.enabling && !s.testing && s.total > 0 ? Math.round(Math.min(1, s.received / s.total) * 100) : null));
  const inCall = useInCall();
  const swapped = useVoiceText((s) => s.prefs.micDictates) && can && !inCall;

  const voice = () => {
    if (can && !inCall) setVoiceTextPrefs({ micDictates: false });
    onVoice();
  };
  const dictate = () => {
    if (!can) return openEnableVoiceText();
    setVoiceTextPrefs({ micDictates: true });
    onDictate();
  };

  return (
    <>
      {shown && (
        <Tooltip label={swapped ? t("voice.record") : busy ? t("voiceText.checking") : t("voiceText.dictateHint")} disabled={busy && part !== null}>
          <button
            type="button"
            className="composer-dictate"
            disabled={!swapped && (busy || inCall)}
            aria-haspopup={can ? undefined : "dialog"}
            // The words are not shown in a narrow window.
            aria-label={swapped ? t("kinds.voice") : t("voiceText.dictation")}
            onClick={swapped ? voice : dictate}
          >
            <Icon name={swapped ? "mic" : "transcript"} size={18} strokeWidth={2.2} />
            <span>{swapped ? t("kinds.voice") : busy && part !== null ? `${part}%` : t("voiceText.dictation")}</span>
          </button>
        </Tooltip>
      )}
      <Tooltip label={swapped ? t("voiceText.dictation") : t("voice.record")}>
        <button type="button" className="composer-send" onClick={swapped ? dictate : voice} aria-label={swapped ? t("voiceText.dictation") : t("voice.record")}>
          <Icon name={swapped ? "transcript" : "mic"} size={19} />
        </button>
      </Tooltip>
    </>
  );
}
