// Declining an incoming 1:1 call with a message: one of four short ones or the user's own words,
// sent as an ordinary message in the chat with the caller.

import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { api } from "../../lib/api";
import { attempt } from "../../store/actions";
import { upsertMessage, useApp } from "../../store/app";
import { declineCall, type CallState } from "../../store/calls";
import { isRequest } from "../conversation/requestActions";

const REPLIES = ["cantTalk", "callBack", "meeting", "callLater"] as const;

export function DeclineWithMessage({ call }: { call: CallState }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  // Not to someone whose request we have not accepted: a message would accept it.
  const allowed = useApp((s) => {
    const conv = s.conversations[call.conversationId];
    return !!conv && !isRequest(conv) && !conv.blocked && !conv.bot;
  });
  if (!allowed) return null;
  const send = (message: string) => {
    const body = message.trim();
    if (!body) return;
    void declineCall();
    void attempt(() => api.sendMessage({ conversation_id: call.conversationId, text: body })).then((m) => m && upsertMessage(m));
  };
  if (!open) {
    return (
      <button type="button" className="link-btn call-decline-more" onClick={() => setOpen(true)}>
        <Icon name="chat" size={15} />
        {t("call.declineWith.title")}
      </button>
    );
  }
  return (
    <div className="call-decline-replies" role="group" aria-label={t("call.declineWith.title")}>
      {REPLIES.map((r) => (
        <button type="button" key={r} onClick={() => send(t(`call.declineWith.${r}`))}>
          {t(`call.declineWith.${r}`)}
        </button>
      ))}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
      >
        <input autoFocus value={text} maxLength={500} placeholder={t("call.declineWith.own")} aria-label={t("call.declineWith.own")} onChange={(e) => setText(e.currentTarget.value)} />
        <button type="submit" disabled={!text.trim()} aria-label={t("call.declineWith.send")} title={t("call.declineWith.send")}>
          <Icon name="send" size={18} />
        </button>
      </form>
    </div>
  );
}
