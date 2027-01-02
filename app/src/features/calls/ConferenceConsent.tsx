// What a conference asks its people (store/groupCalls.ts): whether they agree to be recorded, over
// the whole call screen, and the organiser, whether it stays out of captures as someone wishes.

import { useTranslation } from "react-i18next";
import { agreeToRecording, answerCaptureRequest, leaveGroupCall, type GroupCallUi } from "../../store/groupCalls";
import "./call-links.css";
import "./conference-consent.css";

/** Agree or leave; without an answer the core leaves after a while. */
export function RecordingConsent({ call }: { call: GroupCallUi }) {
  const { t } = useTranslation();
  if (call.consentTo.length === 0) return null;
  return (
    <div className="gcall-consent">
      <div className="gcall-consent-card" role="alertdialog" aria-labelledby="gcall-consent-text" data-testid="recording-consent">
        <p id="gcall-consent-text">{t("recording.wants", { name: call.consentTo.join(", ") })}</p>
        <div className="gcall-consent-actions">
          <button type="button" className="btn btn-secondary" onClick={() => void leaveGroupCall()}>
            {t("groupCall.leave")}
          </button>
          <button type="button" className="btn btn-primary" autoFocus onClick={agreeToRecording}>
            {t("recording.agree")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** One request at a time, in the order the core gives them. */
export function CaptureRequest({ call }: { call: GroupCallUi }) {
  const { t } = useTranslation();
  const first = call.captureRequests[0];
  if (!first) return null;
  return (
    <div className="lobby" role="status" aria-live="polite" data-testid="capture-request">
      <div className="lobby-head">
        <span className="flex1">{t("call.noCapture.wants", { name: first.name })}</span>
        <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => answerCaptureRequest(first.accountId, false)}>
          {t("call.decline")}
        </button>
        <button type="button" className="btn btn-primary" data-size="sm" onClick={() => answerCaptureRequest(first.accountId, true)}>
          {t("call.noCapture.allow")}
        </button>
      </div>
    </div>
  );
}
