// Chat folders (lib/chatFolders.ts): the editor, "Add to folder" from a chat's menu and the
// list in Settings → Chats → Folders.

import { Popover, TextInput } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconArrowDown, IconArrowUp, IconFolder, IconFolderPlus } from "@tabler/icons-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { EmojiPicker } from "../../components/EmojiPicker";
import { CheckBox, ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { UserAvatar } from "../../components/UserAvatar";
import {
  chatRef,
  folderName,
  isFolderMember,
  MAX_FOLDER_NAME,
  missingPresets,
  moveFolder,
  newFolderId,
  presetFolder,
  saveChatFolders,
  useChatFolders,
  withChat,
  type FolderPreset,
} from "../../lib/chatFolders";
import type { ChatFolder, Conversation } from "../../lib/types";
import { attempt } from "../../store/actions";
import { getApp, setApp, useApp } from "../../store/app";
import i18n from "../../i18n";

function emptyFolder(): ChatFolder {
  return { id: newFolderId(), name: "", emoji: null, preset: null, direct: false, groups: false, unread_only: false, muted: true, include: [], exclude: [] };
}

/** Saves the list; false when the core refused it (the error is shown). */
async function save(folders: ChatFolder[]): Promise<boolean> {
  return !!(await attempt(async () => {
    await saveChatFolders(folders);
    return true;
  }));
}

/** Opens the editor of a folder (a new one when none is given; `include` starts its chats). */
export function openFolderEditor(folder?: ChatFolder, include: string[] = []) {
  const t = i18n.t.bind(i18n);
  const { folders, max } = useChatFolders.getState();
  if (!folder && folders.length >= max) {
    modals.openConfirmModal({
      title: t("folders.title"),
      children: <div className="hint">{t("folders.limit", { count: max })}</div>,
      labels: { confirm: t("common.ok"), cancel: t("common.cancel") },
    });
    return;
  }
  modals.open({
    title: folder ? t("folders.edit") : t("folders.new"),
    size: "md",
    children: <FolderEditor initial={folder ?? { ...emptyFolder(), include }} isNew={!folder} />,
  });
}

function FolderEditor({ initial, isNew }: { initial: ChatFolder; isNew: boolean }) {
  const { t } = useTranslation();
  const [f, setF] = useState<ChatFolder>(initial);
  const [picking, setPicking] = useState<"include" | "exclude" | null>(null);
  const [busy, setBusy] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const conversations = useApp((s) => s.conversations);
  const byRef = useMemo(() => {
    const m = new Map<string, Conversation>();
    for (const c of Object.values(conversations)) {
      const r = chatRef(c);
      if (r) m.set(r, c);
    }
    return m;
  }, [conversations]);

  const name = f.name.trim();
  const valid = (!!name || !!f.preset) && (f.direct || f.groups || f.include.length > 0);

  const submit = async () => {
    if (!valid || busy) return;
    setBusy(true);
    const cur = useChatFolders.getState().folders;
    const next = isNew ? [...cur, f] : cur.map((x) => (x.id === f.id ? f : x));
    const ok = await save(next);
    setBusy(false);
    if (ok) modals.closeAll();
  };

  const remove = async () => {
    const ok = await save(useChatFolders.getState().folders.filter((x) => x.id !== f.id));
    if (ok) {
      if (getApp().chatFilter === `folder:${f.id}`) setApp({ chatFilter: "all" });
      modals.closeAll();
    }
  };

  if (picking) {
    return (
      <ChatPicker
        title={picking === "include" ? t("folders.includeTitle") : t("folders.excludeTitle")}
        selected={f[picking]}
        onDone={(refs) => {
          const other = picking === "include" ? "exclude" : "include";
          setF((cur) => ({ ...cur, [picking]: refs, [other]: cur[other].filter((r) => !refs.includes(r)) }));
          setPicking(null);
        }}
        onCancel={() => setPicking(null)}
      />
    );
  }

  const chatList = (key: "include" | "exclude") => (
    <>
      <div className="sub-label" style={{ marginTop: 6 }}>
        {key === "include" ? t("folders.included") : t("folders.excluded")}
      </div>
      <div className="list-card">
        {f[key].map((r) => {
          const c = byRef.get(r);
          return (
            <div key={r} className="folder-chat-row">
              <UserAvatar name={c?.title ?? "?"} path={c?.avatar_path ?? null} seed={c?.id ?? r} size={30} group={r.startsWith("group:")} />
              <span className="flex1 folder-chat-name">{c?.title ?? t("folders.unknownChat")}</span>
              <button
                type="button"
                className="icon-btn"
                aria-label={t("folders.removeChat")}
                onClick={() => setF((cur) => ({ ...cur, [key]: cur[key].filter((x) => x !== r) }))}
              >
                <Icon name="x" size={15} />
              </button>
            </div>
          );
        })}
        <button type="button" className="toggle-row" onClick={() => setPicking(key)}>
          <span className="ic">
            <Icon name="plus" size={19} />
          </span>
          <div className="flex1 toggle-label">{key === "include" ? t("folders.addChats") : t("folders.excludeChats")}</div>
        </button>
      </div>
    </>
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "flex-end" }}>
        <Popover opened={emojiOpen} onChange={setEmojiOpen} position="bottom-start" withinPortal shadow="lg">
          <Popover.Target>
            <button type="button" className="btn btn-secondary folder-emoji-btn" aria-label={t("folders.emoji")} onClick={() => setEmojiOpen((o) => !o)}>
              {f.emoji || <IconFolder size={20} />}
            </button>
          </Popover.Target>
          <Popover.Dropdown p={0}>
            <EmojiPicker
              onPick={(e) => {
                setF((cur) => ({ ...cur, emoji: e }));
                setEmojiOpen(false);
              }}
            />
            {f.emoji && (
              <button type="button" className="link-btn" style={{ margin: 8 }} onClick={() => (setF((cur) => ({ ...cur, emoji: null })), setEmojiOpen(false))}>
                {t("folders.noEmoji")}
              </button>
            )}
          </Popover.Dropdown>
        </Popover>
        <TextInput
          style={{ flex: 1 }}
          label={t("folders.name")}
          placeholder={f.preset ? t(`folders.preset.${f.preset}`) : t("folders.namePlaceholder")}
          value={f.name}
          maxLength={MAX_FOLDER_NAME}
          data-autofocus
          onChange={(e) => {
            const v = e.currentTarget.value;
            setF((cur) => ({ ...cur, name: v }));
          }}
          onKeyDown={(e) => e.key === "Enter" && void submit()}
        />
      </div>
      <div className="sub-label">{t("folders.rules")}</div>
      <div className="list-card">
        <ToggleRow icon={<Icon name="user" size={19} />} label={t("folders.ruleDirect")} on={f.direct} onToggle={() => setF((c) => ({ ...c, direct: !c.direct }))} />
        <ToggleRow icon={<Icon name="users" size={19} />} label={t("folders.ruleGroups")} on={f.groups} onToggle={() => setF((c) => ({ ...c, groups: !c.groups }))} />
        <ToggleRow
          icon={<Icon name="chat" size={19} />}
          label={t("folders.ruleUnread")}
          sub={t("folders.ruleUnreadHint")}
          on={f.unread_only}
          onToggle={() => setF((c) => ({ ...c, unread_only: !c.unread_only }))}
        />
        <ToggleRow icon={<Icon name="mute" size={19} />} label={t("folders.ruleMuted")} on={f.muted} onToggle={() => setF((c) => ({ ...c, muted: !c.muted }))} />
      </div>
      {chatList("include")}
      {chatList("exclude")}
      {!valid && <div className="hint">{!name && !f.preset ? t("folders.needName") : t("folders.needChats")}</div>}
      <div className="dialog-actions">
        {!isNew && (
          <button type="button" className="btn btn-danger" style={{ marginRight: "auto" }} onClick={() => void remove()} disabled={busy}>
            {t("folders.delete")}
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void submit()} disabled={!valid || busy}>
          {t("common.save")}
        </button>
      </div>
    </div>
  );
}

/** Picks chats (archived ones too) for a folder's list. */
export function ChatPicker({ title, selected, onDone, onCancel }: { title: string; selected: string[]; onDone: (refs: string[]) => void; onCancel: () => void }) {
  const { t } = useTranslation();
  const conversations = useApp((s) => s.conversations);
  const [picked, setPicked] = useState<string[]>(selected);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const list = useMemo(
    () =>
      Object.values(conversations)
        .filter((c) => !c.call_link && !!chatRef(c) && (!q || c.title.toLowerCase().includes(q)))
        .sort((a, b) => (b.last_message?.sent_at ?? b.updated_at) - (a.last_message?.sent_at ?? a.updated_at)),
    [conversations, q],
  );
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      <div className="sub-label">{title}</div>
      <TextInput placeholder={t("chats.search")} value={query} onChange={(e) => setQuery(e.currentTarget.value)} data-autofocus />
      <div className="folder-picker-list">
        {list.map((c) => {
          const r = chatRef(c)!;
          const on = picked.includes(r);
          return (
            <button
              type="button"
              key={c.id}
              className="option-row"
              role="checkbox"
              aria-checked={on}
              onClick={() => setPicked((cur) => (on ? cur.filter((x) => x !== r) : [...cur, r]))}
            >
              <CheckBox on={on} />
              <UserAvatar name={c.title} path={c.avatar_path} seed={c.id} size={30} group={c.kind === "group"} />
              <span>{c.title}</span>
            </button>
          );
        })}
        {list.length === 0 && <div className="hint">{t("folders.noChats")}</div>}
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-secondary" onClick={onCancel}>
          {t("common.cancel")}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => onDone(picked)}>
          {t("common.ok")}
        </button>
      </div>
    </div>
  );
}

/** "Add to folder" from a chat's menu: the folders, each ticked when the chat is in it. */
export function openAddToFolder(conv: Conversation) {
  const t = i18n.t.bind(i18n);
  const ref = chatRef(conv);
  if (!ref) return;
  modals.open({ title: t("folders.addTo"), children: <AddToFolder conv={conv} chat={ref} /> });
}

function AddToFolder({ conv, chat }: { conv: Conversation; chat: string }) {
  const { t } = useTranslation();
  const { folders, max } = useChatFolders();
  const [busy, setBusy] = useState(false);
  const toggle = async (f: ChatFolder) => {
    if (busy) return;
    setBusy(true);
    await save(withChat(folders, f.id, chat, !isFolderMember(f, conv)));
    setBusy(false);
  };
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
      {conv.archived && <div className="hint">{t("folders.archivedHint")}</div>}
      <div>
        {folders.map((f) => {
          // Whether the chat belongs to the folder, not whether it shows there now (an archived,
          // read or muted chat may not): the tick must be there to take it out.
          const on = isFolderMember(f, conv);
          return (
            <button type="button" key={f.id} className="option-row" role="checkbox" aria-checked={on} disabled={busy} onClick={() => void toggle(f)}>
              <CheckBox on={on} />
              <span>
                {f.emoji ? `${f.emoji} ` : ""}
                {folderName(f, t)}
              </span>
            </button>
          );
        })}
      </div>
      <div className="dialog-actions">
        {folders.length < max && (
          <button
            type="button"
            className="btn btn-secondary"
            style={{ marginRight: "auto" }}
            onClick={() => {
              modals.closeAll();
              openFolderEditor(undefined, [chat]);
            }}
          >
            <IconFolderPlus size={18} />
            {t("folders.new")}
          </button>
        )}
        <button type="button" className="btn btn-primary" onClick={() => modals.closeAll()}>
          {t("common.ok")}
        </button>
      </div>
    </div>
  );
}

/** Settings → Chats → Folders: the list (order, edit, remove) and the suggested folders. */
export function FoldersSettings() {
  const { t } = useTranslation();
  const { folders, max } = useChatFolders();
  const suggested = missingPresets(folders);
  const full = folders.length >= max;
  const addPreset = (p: FolderPreset) => void save([...folders, presetFolder(p)]);
  return (
    <>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("folders.title")}
      </div>
      <div className="list-card">
        <div className="list-card-body" style={{ paddingBottom: 0 }}>
          <div className="hint">{t("folders.hint", { count: max })}</div>
        </div>
        {folders.map((f, i) => (
          <div key={f.id} className="folder-row">
            <span className="ic">{f.emoji || <IconFolder size={19} />}</span>
            <button type="button" className="flex1 folder-row-name" onClick={() => openFolderEditor(f)}>
              {folderName(f, t)}
            </button>
            <button type="button" className="icon-btn" aria-label={t("folders.moveUp")} disabled={i === 0} onClick={() => void save(moveFolder(folders, f.id, -1))}>
              <IconArrowUp size={16} />
            </button>
            <button type="button" className="icon-btn" aria-label={t("folders.moveDown")} disabled={i === folders.length - 1} onClick={() => void save(moveFolder(folders, f.id, 1))}>
              <IconArrowDown size={16} />
            </button>
            <button type="button" className="icon-btn" aria-label={t("folders.edit")} onClick={() => openFolderEditor(f)}>
              <Icon name="edit" size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              aria-label={t("folders.delete")}
              onClick={() => {
                void save(folders.filter((x) => x.id !== f.id)).then((ok) => {
                  if (ok && getApp().chatFilter === `folder:${f.id}`) setApp({ chatFilter: "all" });
                });
              }}
            >
              <Icon name="trash" size={16} />
            </button>
          </div>
        ))}
        <button type="button" className="toggle-row" onClick={() => openFolderEditor()} disabled={full}>
          <span className="ic">
            <IconFolderPlus size={19} />
          </span>
          <div className="flex1">
            <div className="toggle-label">{t("folders.new")}</div>
            {full && <div className="toggle-sub">{t("folders.limit", { count: max })}</div>}
          </div>
        </button>
      </div>
      {suggested.length > 0 && !full && (
        <>
          <div className="sub-label" style={{ marginTop: 8 }}>
            {t("folders.suggested")}
          </div>
          <div className="list-card">
            {suggested.map((p) => (
              <div key={p} className="folder-row">
                <span className="ic">
                  <IconFolder size={19} />
                </span>
                <div className="flex1">
                  <div className="toggle-label">{t(`folders.preset.${p}`)}</div>
                  <div className="toggle-sub">{t(`folders.presetHint.${p}`)}</div>
                </div>
                <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => addPreset(p)}>
                  {t("common.add")}
                </button>
              </div>
            ))}
          </div>
        </>
      )}
    </>
  );
}
