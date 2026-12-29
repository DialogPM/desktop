import { Tooltip } from "@mantine/core";
import { useDebouncedValue } from "@mantine/hooks";
import { IconArchive, IconBellCog, IconLink, IconMoonStars, IconPhoneIncoming, IconStar } from "@tabler/icons-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Virtuoso, type VirtuosoHandle } from "react-virtuoso";
import { Icon } from "../../components/Icon";
import { AdaptiveMenu } from "../../components/Menus";
import { UserAvatar } from "../../components/UserAvatar";
import { api } from "../../lib/api";
import { formatListTime } from "../../lib/format";
import { useIsMobile, useLocale } from "../../lib/hooks";
import { isolate, isVideoNote, previewText } from "../../lib/messageText";
import type { Conversation, Message } from "../../lib/types";
import { openConversation, openNoteToSelf, openNotices, openSettings } from "../../store/actions";
import { setApp, useApp, type ChatFilter } from "../../store/app";
import { accountQueryKind } from "./accountLookup";
import { AccountLookupRow } from "./AccountLookupRow";
import { ChatListItem } from "./ChatListItem";
import { ConvOfficialBadge } from "./ConvOfficialBadge";
import { openInviteFriends } from "./InviteFriends";
import { openMyQr } from "./MyQrModal";
import { matchesNoteToSelf, NewChatPane, NoteToSelfRow } from "./NewChatPane";
import { NewGroupPane } from "./NewGroupPane";
import { StarredPane } from "./StarredPane";
import { NoticesPane } from "../notices/NoticesPane";
import { CallsPane, NewCallPane } from "../calls/CallsPane";
import { StoriesPane } from "../stories/StoriesPane";
import { useNotices } from "../../store/notices";
import { openJoinLink } from "../groups/InviteDialogs";
import { openConferences, openNewConference } from "../conferences/Conferences";
import { isRequest } from "../conversation/requestActions";
import { isEmptyChat } from "./emptyChat";
import { dndUntilText, useDnd } from "../../lib/dnd";
import { useAppLock } from "../../lib/appLock";
import { setVisibleChats } from "../../lib/shortcuts";
import { useAutoAnswer } from "../../lib/autoAnswer";
import { activeProfile, profileUntilText, useProfiles } from "../../lib/notificationProfiles";
import { lockAppNow } from "../lock/lockNow";
import { toggleDnd } from "../settings/dndDialog";
import { TransferBar } from "../transfers/TransferBar";
import { folderName, folderOfFilter, folderUnread, inFolder, useChatFolders } from "../../lib/chatFolders";
import { openFolderEditor } from "./folders";

/** Left pane: the chat list, or the "new chat" / "new group" flows. */
export function Sidebar() {
  const sidebar = useApp((s) => s.sidebar);
  if (sidebar === "new_chat") return <NewChatPane />;
  if (sidebar === "new_group") return <NewGroupPane />;
  if (sidebar === "starred") return <StarredPane />;
  if (sidebar === "notices") return <NoticesPane />;
  if (sidebar === "stories") return <StoriesPane />;
  if (sidebar === "calls") return <CallsPane />;
  if (sidebar === "new_call") return <NewCallPane />;
  return <ChatsPane />;
}

function sortConversations(list: Conversation[]): Conversation[] {
  return list.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const ta = a.last_message?.sent_at ?? a.updated_at;
    const tb = b.last_message?.sent_at ?? b.updated_at;
    return tb - ta;
  });
}

function ChatsPane() {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const conversations = useApp((s) => s.conversations);
  const activeId = useApp((s) => s.activeId);
  const filter = useApp((s) => s.chatFilter);
  const temporary = useApp((s) => s.temporaryMode);
  const dndUntil = useDnd((s) => s.until);
  const autoAnswer = useAutoAnswer((s) => s.enabled);
  const canLock = useAppLock((s) => s.enabled);
  const listRef = useRef<VirtuosoHandle>(null);
  const profiles = useProfiles();
  const onProfile = activeProfile(profiles);
  const noticesSupported = useNotices((s) => s.supported);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();

  // A direct chat with nothing in it (opened and never written to, emptied by its timer or by
  // a delete from the other side) is not listed until it has a message; the open one stays.
  // A call link's group is listed with the calls instead (features/calls/CallLinks.tsx).
  const shown = useMemo(
    () => Object.values(conversations).filter((c) => c.id === activeId || (!isEmptyChat(c) && !c.call_link)),
    [conversations, activeId],
  );

  const { folders, max: maxFolders } = useChatFolders();
  // A filter left pointing to a folder removed (here or on another device) shows everything.
  const folder = folderOfFilter(filter, folders);
  const current: ChatFilter = filter.startsWith("folder:") && !folder ? "all" : filter;

  const counts = useMemo(() => {
    const all = shown;
    return {
      archived: all.filter((c) => c.archived).length,
      requests: all.filter(isRequest).length,
    };
  }, [shown]);
  const folderCounts = useMemo(() => {
    const now = Date.now();
    return Object.fromEntries(folders.map((f) => [f.id, folderUnread(f, shown, now)]));
  }, [folders, shown]);

  const list = useMemo(() => {
    // A search still finds them.
    const all = q ? Object.values(conversations).filter((c) => !c.call_link) : shown;
    const digits = /^[\d\s-]+$/.test(q) ? q.replace(/\D/g, "") : "";
    // Note to Self is found by its name in English too, and comes first.
    if (q)
      return sortConversations(
        all.filter((c) => c.title.toLowerCase().includes(q) || (c.note_to_self && "note to self".includes(q)) || (!!digits && !!c.peer_number?.includes(digits))),
      ).sort((a, b) => Number(!!b.note_to_self) - Number(!!a.note_to_self));
    let out: Conversation[];
    if (current === "archived") out = all.filter((c) => c.archived);
    else if (current === "requests") out = all.filter(isRequest);
    else if (folder) {
      const now = Date.now();
      out = all.filter((c) => inFolder(folder, c, now));
    } else out = all.filter((c) => !c.archived);
    return sortConversations(out);
  }, [conversations, shown, current, folder, q]);

  // The order the shortcuts "next chat" and "chat 1…9" follow (lib/shortcuts.ts).
  useEffect(() => {
    setVisibleChats(
      list.map((c) => c.id),
      (index) => listRef.current?.scrollIntoView({ index }),
    );
  }, [list]);

  // "All", the user's folders (lib/chatFolders.ts; the starting ones are Unread and Groups),
  // then Archived.
  const filters: { key: ChatFilter; label: string; count?: number }[] = [
    { key: "all", label: t("chats.filter.all") },
    ...folders.map((f) => ({
      key: `folder:${f.id}` as ChatFilter,
      label: `${f.emoji ? `${f.emoji} ` : ""}${folderName(f, t)}`,
      count: folderCounts[f.id],
    })),
    { key: "archived", label: t("chats.filter.archived"), count: counts.archived },
  ];
  // Message requests get their own filter while there are any (they also stay in "all").
  if (counts.requests > 0 || current === "requests") filters.splice(1, 0, { key: "requests", label: t("chats.filter.requests"), count: counts.requests });

  return (
    <>
      <div className="list-head">
        <div className="list-title">
          {t("chats.title")}
          {temporary && (
            <Tooltip label={t("temporary.badgeHint")}>
              <span className="temp-pill" onClick={() => openSettings("privacy")}>
                {t("temporary.badge")}
              </span>
            </Tooltip>
          )}
          {dndUntil > 0 && (
            <Tooltip label={`${t("dnd.on")} · ${dndUntilText(dndUntil)}`}>
              <button type="button" className="dnd-pill" onClick={() => openSettings("notifications")} aria-label={t("dnd.on")}>
                <IconMoonStars size={13} />
                {t("dnd.badge")}
              </button>
            </Tooltip>
          )}
          {autoAnswer && (
            // Whoever uses this computer can see that it answers calls by itself.
            <Tooltip label={t("autoAnswer.active")}>
              <button type="button" className="dnd-pill" onClick={() => openSettings("privacy")} aria-label={t("autoAnswer.active")}>
                <IconPhoneIncoming size={13} />
              </button>
            </Tooltip>
          )}
          {onProfile && profiles.active && (
            <Tooltip label={`${t("notifProfiles.on")} · ${profileUntilText(profiles.active.until)}`}>
              <button type="button" className="dnd-pill" onClick={() => openSettings("notifications")} aria-label={`${t("notifProfiles.on")}: ${onProfile.name}`}>
                {onProfile.emoji ?? <IconBellCog size={13} />}
                {onProfile.name}
              </button>
            </Tooltip>
          )}
        </div>
        <div className="list-head-actions">
          <Tooltip label={t("newChat.title")}>
            <button type="button" className="icon-btn" data-tone="primary" onClick={() => setApp({ sidebar: "new_chat" })} aria-label={t("newChat.title")}>
              <Icon name="plus" size={21} />
            </button>
          </Tooltip>
          <AdaptiveMenu
            target={
              <button type="button" className="icon-btn" aria-label={t("common.more")}>
                <Icon name="more" size={19} />
              </button>
            }
            actions={[
              { key: "group", label: t("newGroup.title"), icon: <Icon name="users" size={18} />, onClick: () => setApp({ sidebar: "new_group" }) },
              { key: "qr", label: t("qr.myCode"), icon: <Icon name="qr" size={18} />, onClick: () => openMyQr() },
              { key: "scan", label: t("qr.scan"), icon: <Icon name="scan" size={18} />, onClick: () => openMyQr("scan") },
              { key: "invite", label: t("inviteFriends.title"), icon: <Icon name="share" size={18} />, onClick: openInviteFriends },
              { key: "conference", label: t("conference.newTitle"), icon: <Icon name="video" size={18} />, onClick: () => openNewConference() },
              { key: "conferences", label: t("conference.listTitle"), icon: <Icon name="clock" size={18} />, onClick: () => openConferences() },
              { key: "join", label: t("invite.joinTitle"), icon: <IconLink size={18} />, onClick: () => openJoinLink() },
              {
                key: "dnd",
                label: dndUntil > 0 ? t("dnd.turnOff") : t("dnd.menu"),
                icon: <IconMoonStars size={18} />,
                onClick: toggleDnd,
              },
              ...(profiles.profiles.length > 0 || onProfile
                ? [{ key: "profiles", label: t("notifProfiles.title"), icon: <IconBellCog size={18} />, onClick: () => openSettings("notifications") }]
                : []),
              { key: "starred", label: t("star.title"), icon: <IconStar size={18} />, onClick: () => setApp({ sidebar: "starred" }) },
              ...(noticesSupported ? [{ key: "notices", label: t("notices.title"), icon: <Icon name="bell" size={18} />, onClick: openNotices }] : []),
              {
                key: "archived",
                label: t("chats.filter.archived"),
                icon: <IconArchive size={18} />,
                onClick: () => setApp({ chatFilter: "archived" }),
              },
              { key: "lock", label: t("lock.now"), icon: <Icon name="lock" size={18} />, hidden: !canLock, onClick: lockAppNow },
              { key: "settings", label: t("settings.title"), icon: <Icon name="gear" size={18} />, onClick: () => openSettings(mobile ? null : "account") },
            ]}
          />
        </div>
      </div>
      <div className="list-search">
        <div className="search-box">
          <Icon name="search" size={17} />
          <input
            placeholder={t("chats.search")}
            value={query}
            aria-label={t("chats.search")}
            data-chat-search
            onChange={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
          />
          {query && (
            <button type="button" className="icon-btn" onClick={() => setQuery("")} aria-label={t("common.clear")}>
              <Icon name="x" size={15} />
            </button>
          )}
        </div>
      </div>
      {!q && (
        <div className="filters" role="tablist">
          {filters.map(({ key, label, count }) => (
            <button
              type="button"
              key={key}
              role="tab"
              aria-selected={current === key}
              className="chip"
              data-active={current === key}
              onClick={() => setApp({ chatFilter: key })}
              onContextMenu={(e) => {
                const f = folderOfFilter(key, folders);
                if (!f) return;
                e.preventDefault();
                openFolderEditor(f);
              }}
            >
              {label}
              {!!count && <span className="chip-count">{count}</span>}
            </button>
          ))}
          {folders.length < maxFolders && (
            <Tooltip label={t("folders.new")}>
              <button type="button" className="chip chip-add" onClick={() => openFolderEditor()} aria-label={t("folders.new")}>
                <Icon name="plus" size={15} />
              </button>
            </Tooltip>
          )}
        </div>
      )}
      {q && <div style={{ height: 8 }} />}
      <div className="list-body">
        {q ? (
          <SearchResults query={q} raw={query.trim()} conversations={list} activeId={activeId} onClear={() => setQuery("")} />
        ) : list.length === 0 ? (
          <EmptyList filter={current} />
        ) : (
          <Virtuoso
            ref={listRef}
            style={{ height: "100%" }}
            data={list}
            computeItemKey={(_, c) => c.id}
            itemContent={(_, c) => <ChatListItem conv={c} active={c.id === activeId && !mobile} />}
            components={{ Footer: ListFooter }}
          />
        )}
      </div>
      <TransferBar />
    </>
  );
}

function ListFooter() {
  const { t } = useTranslation();
  return (
    <div className="list-footer lock-note">
      <Icon name="lock" size={13} />
      {t("chats.e2eFooter")}
    </div>
  );
}

function EmptyList({ filter }: { filter: ChatFilter }) {
  const { t } = useTranslation();
  return (
    <div className="list-empty">
      <span>{t(filter.startsWith("folder:") ? "chats.empty.folder" : `chats.empty.${filter}`)}</span>
      {filter !== "all" && (
        <button type="button" className="link-btn" onClick={() => setApp({ chatFilter: "all" })}>
          {t("chats.showAll")}
        </button>
      )}
    </div>
  );
}

function SearchResults({
  query,
  raw,
  conversations,
  activeId,
  onClear,
}: {
  query: string;
  raw: string;
  conversations: Conversation[];
  activeId: string | null;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const locale = useLocale();
  const convs = useApp((s) => s.conversations);
  const [debounced] = useDebouncedValue(query, 250);
  const [messages, setMessages] = useState<Message[]>([]);

  useEffect(() => {
    let cancelled = false;
    if (debounced.length < 2) {
      queueMicrotask(() => !cancelled && setMessages([]));
      return;
    }
    api
      .searchMessages({ query: debounced, limit: 50 })
      .then((res) => !cancelled && setMessages(res))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [debounced]);

  return (
    <div className="pane-scroll" style={{ height: "100%" }}>
      <AccountLookupRow query={raw} onOpened={onClear} />
      {/* Never written to yet: offered at the top, like in "New chat". */}
      {matchesNoteToSelf(query, t("noteToSelf.title")) && !conversations.some((c) => c.note_to_self) && (
        <NoteToSelfRow
          onClick={() => {
            onClear();
            void openNoteToSelf();
          }}
        />
      )}
      {conversations.length > 0 && <div className="section-label">{t("chats.searchChats")}</div>}
      {conversations.map((c) => (
        <ChatListItem key={c.id} conv={c} active={c.id === activeId} />
      ))}
      {messages.length > 0 && <div className="section-label">{t("chats.searchMessages")}</div>}
      {messages.map((m) => {
        const c = convs[m.conversation_id];
        if (!c) return null;
        return (
          <button
            type="button"
            key={m.id}
            className="chat-row"
            onClick={() => {
              openConversation(c.id);
              setApp({ highlightId: m.id });
            }}
          >
            <UserAvatar name={c.title} path={c.avatar_path} seed={c.id} size={50} group={c.kind === "group"} note={!!c.note_to_self} />
            <div className="chat-row-body">
              <div className="chat-row-top">
                <span className="chat-row-name">{c.title}</span>
                <ConvOfficialBadge conversationId={c.id} />
                <span className="chat-row-time">{formatListTime(m.sent_at, locale, t)}</span>
              </div>
              <div className="chat-row-bottom">
                <span className="chat-row-preview">
                  {m.outgoing ? `${t("common.you")}: ` : c.kind === "group" ? `${isolate(m.sender_name)}: ` : ""}
                  <Highlighted text={previewText(m.kind, m.text, t, null, isVideoNote(m))} query={query} />
                </span>
              </div>
            </div>
          </button>
        );
      })}
      {conversations.length === 0 && messages.length === 0 && !(accountQueryKind(raw) === "number" || accountQueryKind(raw) === "phone" || raw.startsWith("@")) && (
        <div className="list-empty">{t("chats.noResults")}</div>
      )}
    </div>
  );
}

export function Highlighted({ text, query }: { text: string; query: string }) {
  const i = text.toLowerCase().indexOf(query.toLowerCase());
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + query.length)}</mark>
      {text.slice(i + query.length)}
    </>
  );
}
