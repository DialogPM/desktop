// "Rate the call quality": a small dialog shown now and then after a one-to-one call
// (store/callFeedback.ts decides when). Stars, and for a low rating what went wrong; the answer
// is sent without saying who the call was with. The call's technical statistics
// (lib/callStats.ts) go with it only when "Include technical call statistics" is ticked (by
// default for a low rating and after a call that could not connect or dropped).

import { Checkbox, Modal } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { ISSUES_MAX_STARS, issuesFor, statsTicked, type CallIssue } from "../../lib/callFeedback";
import { closeCallFeedback, sendCallFeedback, useCallFeedback } from "../../store/callFeedback";
import { useCall } from "../../store/calls";
import { useGroupCall } from "../../store/groupCalls";

const STARS = [1, 2, 3, 4, 5];

export function CallFeedbackPrompt() {
  const pending = useCallFeedback((s) => s.pending);
  // Ringing counts too: both stores hold a call from its first ring.
  const direct = useCall((s) => s.call !== null);
  const group = useGroupCall((s) => s.call !== null);
  const inCall = direct || group;

  // A new call takes the screen: the question is dropped, not shown again after it.
  useEffect(() => {
    if (inCall) closeCallFeedback();
  }, [inCall, pending]);
  // Leaving the main screen (lock, log out) drops it as well.
  useEffect(() => closeCallFeedback, []);

  if (!pending || inCall) return null;
  return <Dialog video={pending.video} trouble={pending.trouble} hasStats={pending.stats !== null} />;
}

// Mounted per question, so every question starts with nothing chosen.
function Dialog({ video, trouble, hasStats }: { video: boolean; trouble: boolean; hasStats: boolean }) {
  const { t } = useTranslation();
  const [stars, setStars] = useState(0);
  // The box as set by hand (null: untouched, its default follows the stars, lib/callFeedback.ts).
  const [statsChosen, setStatsChosen] = useState<boolean | null>(null);
  const withStats = statsTicked(stars, trouble, statsChosen);
  const [issues, setIssues] = useState<CallIssue[]>([]);
  const low = stars >= 1 && stars <= ISSUES_MAX_STARS;

  const toggle = (issue: CallIssue) =>
    setIssues((list) => (list.includes(issue) ? list.filter((i) => i !== issue) : [...list, issue]));

  return (
    <Modal opened onClose={closeCallFeedback} withCloseButton={false} centered size="sm">
      <div className="call-fb">
        <h3 className="call-fb-title">{t("call.feedback.title")}</h3>
        <div className="call-fb-stars" role="group" aria-label={t("call.feedback.title")}>
          {STARS.map((n) => (
            <button
              key={n}
              type="button"
              className="call-fb-star"
              data-on={n <= stars}
              aria-label={t("call.feedback.rating", { n })}
              aria-pressed={n === stars}
              onClick={() => setStars(n)}
            >
              <svg width={34} height={34} viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 3.2l2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z" />
              </svg>
            </button>
          ))}
        </div>
        {low && (
          <div className="call-fb-issues">
            <div className="call-fb-question">{t("call.feedback.whatWrong")}</div>
            <div className="call-fb-chips">
              {issuesFor(video).map((issue) => {
                const on = issues.includes(issue);
                return (
                  <button
                    key={issue}
                    type="button"
                    className="call-fb-chip"
                    aria-pressed={on}
                    onClick={() => toggle(issue)}
                  >
                    {on && <Icon name="check" size={14} strokeWidth={2.4} />}
                    {t(`call.feedback.issues.${issue}`)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {hasStats && (
          <Checkbox
            className="call-fb-stats"
            label={t("call.feedback.includeStats")}
            description={t("call.feedback.includeStatsHint")}
            checked={withStats}
            onChange={(e) => setStatsChosen(e.currentTarget.checked)}
          />
        )}
        <p className="hint call-fb-privacy">{t("call.feedback.privacy")}</p>
        <div className="dialog-actions">
          <button type="button" className="btn btn-secondary" onClick={closeCallFeedback}>
            {t("call.feedback.notNow")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={stars === 0}
            onClick={() => sendCallFeedback(stars, low ? issues : [], withStats)}
          >
            {t("call.feedback.send")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
