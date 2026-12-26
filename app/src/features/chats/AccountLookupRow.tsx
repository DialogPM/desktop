// "Start a conversation" row shown above search results when the query looks like an
// account number or a username: the account is looked up in the server directory.

import { Loader } from "@mantine/core";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { OfficialBadge } from "../../components/OfficialBadge";
import { UserAvatar } from "../../components/UserAvatar";
import { formatAccountNumber } from "../../lib/format";
import { api } from "../../lib/api";
import type { BotInfo } from "../../lib/types";
import { BotBadge } from "../bots/BotBadge";
import { openBot } from "../bots/botActions";
import { looksLikeBotName } from "../bots/botText";
import { openDirect } from "../../store/actions";
import { useApp } from "../../store/app";
import { accountQueryKind, isAccountQuery, useAccountLookup } from "./accountLookup";

/**
 * The lookup row. A plain word (no "@", could just be something searched in the chats) is not sent
 * to the server: the row offers to look for an account of that name, on a click.
 */
export function AccountLookupRow({ query, onOpened }: { query: string; onOpened?: () => void }) {
  const { t } = useTranslation();
  // The plain word the user asked to look for; typing on takes it back.
  const [asked, setAsked] = useState<string | null>(null);
  const ask = isAccountQuery(query) || asked === query;
  const lookup = useAccountLookup(ask ? query : "");
  const kind = accountQueryKind(query);
  const [busy, setBusy] = useState(false);
  const myName = useApp((s) => s.profile?.name);
  // No account has this username: it may be a bot's (their names end in "bot").
  const botName = kind === "username" && lookup?.state === "done" && !lookup.found && looksLikeBotName(lookup.query) ? lookup.query : null;
  const [botHit, setBotHit] = useState<BotInfo | null>(null);
  useEffect(() => {
    if (!botName) return;
    let alive = true;
    api
      .botFind({ username: botName })
      .then((b) => alive && setBotHit(b))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [botName]);
  const bot = botName && botHit?.username === botName ? botHit : null;
  if (!kind) return null;
  if (!ask) {
    return (
      <div className="lookup">
        <div className="section-label">{t("lookup.title")}</div>
        <button type="button" className="row lookup-row" data-lookup-ask onClick={() => setAsked(query)}>
          <span className="row-icon" data-tone="soft">
            <Icon name="search" size={19} />
          </span>
          <div className="flex1">
            <div className="row-title truncate">{kind === "username" ? `@${query.trim().toLowerCase()}` : query.trim()}</div>
          </div>
          <span className="lookup-go">{t("info.search")}</span>
        </button>
      </div>
    );
  }
  if (!lookup) return null;
  const found = lookup.state === "done" ? lookup.found : null;
  if (bot) {
    return (
      <div className="lookup">
        <div className="section-label">{t("lookup.title")}</div>
        <button
          type="button"
          className="row lookup-row"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            const opened = await openBot(bot.id);
            setBusy(false);
            if (opened) onOpened?.();
          }}
        >
          <UserAvatar name={bot.name} seed={bot.id} size={44} bot />
          <div className="flex1">
            <div className="row-title name-badges">
              <span className="truncate">{bot.name}</span>
              <BotBadge small />
            </div>
            <div className="row-sub truncate mono-num">@{bot.username}</div>
          </div>
          <span className="lookup-go">
            <Icon name="chat" size={15} />
            {t("bots.lookupOpen")}
          </span>
        </button>
      </div>
    );
  }

  let body;
  if (lookup.state === "loading") {
    body = (
      <div className="row lookup-row" data-state="loading">
        <span className="row-icon" data-tone="soft">
          <Loader size={18} color="var(--accent-text)" />
        </span>
        <div className="flex1">
          <div className="row-title">{t("lookup.searching")}</div>
          <div className="row-sub truncate">{kind === "number" ? formatAccountNumber(lookup.query) : kind === "phone" ? lookup.query : `@${lookup.query}`}</div>
        </div>
      </div>
    );
  } else if (!found) {
    body = (
      <div className="row lookup-row" data-state="empty">
        <span className="row-icon" data-tone="soft">
          <Icon name={lookup.state === "error" ? "alert" : "search"} size={19} />
        </span>
        <div className="flex1">
          <div className="row-title">{lookup.state === "error" ? t("lookup.error") : t("lookup.notFound")}</div>
          <div className="row-sub">{kind === "number" ? t("lookup.notFoundNumber") : kind === "phone" ? t("lookup.notFoundPhone") : t("lookup.notFoundUsername")}</div>
        </div>
      </div>
    );
  } else {
    // Our own account: show our profile name (the core may add a "(You)" suffix) and a "You" badge.
    const name = found.is_me ? myName || formatAccountNumber(found.number) : found.display_name;
    const sub = [found.username && found.display_name !== `@${found.username}` ? `@${found.username}` : null, formatAccountNumber(found.number)]
      .filter(Boolean)
      .join(" · ");
    body = (
      <button
        type="button"
        className="row lookup-row"
        disabled={found.is_me || busy}
        onClick={async () => {
          setBusy(true);
          await openDirect(found.account_id);
          setBusy(false);
          onOpened?.();
        }}
      >
        <UserAvatar name={name} path={found.avatar_path} seed={found.is_me ? "me" : found.account_id} size={44} />
        <div className="flex1">
          <div className="row-title name-badges">
            <span className="truncate">{name}</span>
            <OfficialBadge label={found.official} />
          </div>
          <div className="row-sub truncate mono-num">{sub}</div>
        </div>
        {found.is_me ? (
          <span className="badge-soft" data-tone="muted">
            {t("lookup.isMe")}
          </span>
        ) : (
          <span className="lookup-go">
            <Icon name="chat" size={15} />
            {t("lookup.start")}
          </span>
        )}
      </button>
    );
  }

  return (
    <div className="lookup">
      <div className="section-label">{t("lookup.title")}</div>
      {body}
    </div>
  );
}
