// A poll inside a message: the question, its options with their votes, and buttons to vote.
// Votes are attached to the poll like reactions; each person has one current vote (changed
// or withdrawn while the poll is open), and only the author closes the poll. Votes are seen by
// everyone in the chat (there are no anonymous polls; see crates/chat-core/src/engine/polls.rs).

import { modals } from "@mantine/modals";
import { IconChartBar } from "@tabler/icons-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import { nameOfOther } from "../../lib/messageText";
import type { Message } from "../../lib/types";
import { attempt } from "../../store/actions";
import { upsertMessage, useApp } from "../../store/app";
import { pollPercents, toggleChoice } from "./pollText";
import "./polls.css";

export function PollCard({ message, disabled, canVote }: { message: Message; disabled?: boolean; canVote: boolean }) {
  const { t } = useTranslation();
  const me = useApp((s) => s.details?.account.account_id);
  const p = message.poll!;
  const [busy, setBusy] = useState(false);
  // A multiple-choice vote is put together first, then sent; a single choice is sent at once.
  const [draft, setDraft] = useState<string[] | null>(null);
  const open = !p.closed && canVote && !disabled && !message.deleted;
  const chosen = draft ?? p.my_choice;
  const percents = pollPercents(p);
  const order = p.options.map((o) => o.id);

  const vote = async (options: string[]) => {
    if (busy) return;
    setBusy(true);
    const res = await attempt(() => api.pollVote({ message_id: message.id, options }));
    if (res) upsertMessage(res);
    setDraft(null);
    setBusy(false);
  };

  const tap = (id: string) => {
    if (!open || busy) return;
    if (p.multi) setDraft((cur) => toggleChoice(cur ?? p.my_choice, id, true, order));
    else void vote(toggleChoice(chosen, id, false, order));
  };

  const close = () =>
    modals.openConfirmModal({
      title: t("poll.close"),
      children: t("poll.closeConfirm"),
      labels: { confirm: t("poll.close"), cancel: t("common.cancel") },
      onConfirm: () =>
        void attempt(async () => {
          upsertMessage(await api.pollClose({ message_id: message.id }));
        }),
    });

  const showVoters = (optionIndex: number) => {
    const o = p.options[optionIndex];
    if (o.voters.length === 0) return;
    modals.open({
      title: o.label,
      children: (
        <div className="poll-voters">
          {o.voters.map((v) => (
            <div key={v.account_id} className="poll-voter">
              {v.account_id === me ? t("common.you") : nameOfOther(v.name, t("common.you"))}
            </div>
          ))}
        </div>
      ),
    });
  };

  const draftChanged = draft !== null && draft.join() !== p.my_choice.join();
  const status = p.closed ? t("poll.closed") : p.multi ? t("poll.multiHint") : t("poll.singleHint");

  return (
    <div className="poll-card" data-closed={p.closed} onClick={(e) => e.stopPropagation()}>
      <div className="poll-head">
        <IconChartBar size={14} />
        <span>{t("poll.label")}</span>
        <span className="poll-status" data-closed={p.closed}>
          {status}
        </span>
      </div>
      <div className="poll-question">{p.question}</div>
      <div className="poll-options" role={p.multi ? "group" : "radiogroup"} aria-label={p.question}>
        {p.options.map((o, i) => {
          const on = chosen.includes(o.id);
          return (
            <div key={o.id} className="poll-option" data-on={on}>
              <button
                type="button"
                className="poll-option-btn"
                role={p.multi ? "checkbox" : "radio"}
                aria-checked={on}
                data-poll-option={o.id}
                disabled={!open || busy}
                onClick={() => tap(o.id)}
              >
                <span className="poll-mark" data-shape={p.multi ? "box" : "dot"}>
                  {on && <Icon name="check" size={12} strokeWidth={2.6} />}
                </span>
                <span className="poll-option-label">{o.label}</span>
                <span className="poll-count">{o.votes}</span>
              </button>
              <button
                type="button"
                className="poll-bar"
                aria-label={t("poll.whoVoted", { option: o.label })}
                onClick={() => showVoters(i)}
                disabled={o.votes === 0}
              >
                <span className="poll-bar-fill" style={{ width: `${percents[i]}%` }} />
              </button>
            </div>
          );
        })}
      </div>
      <div className="poll-foot">
        <span>{t("poll.voted", { count: p.voters })}</span>
        {open && p.multi && draftChanged && (
          <button type="button" className="poll-link" data-poll-send disabled={busy} onClick={() => void vote(draft ?? [])}>
            {t("poll.vote")}
          </button>
        )}
        {open && !draftChanged && p.my_choice.length > 0 && (
          <button type="button" className="poll-link" disabled={busy} onClick={() => void vote([])}>
            {t("poll.withdraw")}
          </button>
        )}
        {!p.closed && p.mine && !disabled && (
          <button type="button" className="poll-link" data-poll-close onClick={close}>
            {t("poll.close")}
          </button>
        )}
      </div>
    </div>
  );
}
