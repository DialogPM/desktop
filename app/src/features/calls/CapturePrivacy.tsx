import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { captureBlockable, groupPrivacyLine, privacyLine } from "../../lib/callPrivacy";
import { callRulesOf, useCallSettings } from "../../lib/callSettings";
import { protectCall, type CallState } from "../../store/calls";
import { protectGroupCall, type GroupCallUi } from "../../store/groupCalls";

/** "No captures" under the call's status: the button that asks for it, and once someone in the
 *  call asked, one quiet line that stays until the call ends. No button while the server's operator
 *  has these calls turned off. */
function Pill({ text, onAsk }: { text: string; onAsk?: () => void }) {
  if (onAsk) {
    return (
      <button type="button" className="call-privacy" onClick={onAsk}>
        <Icon name="shield" size={14} />
        {text}
      </button>
    );
  }
  return (
    <div className="call-privacy" data-on role="status">
      <Icon name="shield" size={14} />
      {text}
    </div>
  );
}

export function CapturePrivacy({ call }: { call: CallState }) {
  const { t } = useTranslation();
  const offered = useCallSettings((s) => callRulesOf(s).no_capture);
  const line = privacyLine(call.privacy, captureBlockable());
  if (line === "off") return call.phase === "incoming" || !offered ? null : <Pill text={t("call.noCapture.button")} onAsk={protectCall} />;
  return <Pill text={line === "blocked" ? t("call.noCapture.blocked") : line === "peer_cannot" ? t("call.noCapture.peerCannot", { name: call.peerName }) : t("call.noCapture.button")} />;
}

export function GroupCapturePrivacy({ call }: { call: GroupCallUi }) {
  const { t } = useTranslation();
  const { privacy } = call;
  const offered = useCallSettings((s) => callRulesOf(s).no_capture);
  const line = groupPrivacyLine(privacy, captureBlockable());
  if (line === "off") return !offered ? null : <Pill text={t("call.noCapture.button")} onAsk={protectGroupCall} />;
  if (line === "asking") return <Pill text={t("call.noCapture.asked")} />;
  if (line === "blocked") return <Pill text={t("call.noCapture.blocked")} />;
  if (line === "on") return <Pill text={t("call.noCapture.button")} />;
  const [name, ...more] = privacy.cannot;
  return <Pill text={more.length === 0 ? t("call.noCapture.peerCannot", { name: name || t("common.someone") }) : t("call.noCapture.devicesCannot", { n: privacy.cannot.length })} />;
}
