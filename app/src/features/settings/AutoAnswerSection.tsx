// Settings → Privacy → Calls → "Auto-answer" (lib/autoAnswer.ts): this computer takes one-to-one
// calls by itself. Deliberately one plain row at the end of the calls settings, with no badge or
// hint anywhere else: whoever needs it looks for it. Everything is edited in a draft and saved
// at once with the account password (the core asks for it on every change, even turning it off).
// "Full screen when answering" is this computer's window preference (lib/appearance.ts, never
// in the core): saved with the same Save, without the password when it is the only change.

import { Modal } from "@mantine/core";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { RadioDot, ToggleRow } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { askPassword } from "../../components/PasswordPrompt";
import { UserAvatar } from "../../components/UserAvatar";
import { parseError } from "../../lib/api";
import { useAppearance } from "../../lib/appearance";
import { AUTO_ANSWER_AVAILABLE, AUTO_ANSWER_MAX, setAutoAnswer, useAutoAnswer } from "../../lib/autoAnswer";
import type { AutoAnswerPatch, AutoAnswerWho } from "../../lib/types";
import { errorText } from "../../store/actions";
import { getApp, useApp } from "../../store/app";
import { ContactPicker } from "../chats/ContactPicker";

const WHO: { value: AutoAnswerWho; label: string }[] = [
  { value: "anyone", label: "autoAnswer.whoAnyone" },
  { value: "contacts", label: "autoAnswer.whoContacts" },
  { value: "listed", label: "autoAnswer.whoListed" },
];

/** A chosen account in the draft. `confirm`: a suspended one the user added again (saved with
 *  the key we hold for it now). */
interface Entry {
  account_id: string;
  suspended: boolean;
  confirm: boolean;
}

/** The row at the end of the calls settings (desktop app only). */
export function AutoAnswerRow() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  if (!AUTO_ANSWER_AVAILABLE) return null;
  return (
    <>
      <div className="list-card" style={{ marginTop: 10 }}>
        <button type="button" className="list-card-row" onClick={() => setOpen(true)}>
          <div className="flex1">
            <div className="list-card-title">{t("autoAnswer.title")}</div>
          </div>
          <span className="list-card-chev">
            <Icon name="chevron" size={17} />
          </span>
        </button>
      </div>
      {open && <AutoAnswerDialog onClose={() => setOpen(false)} />}
    </>
  );
}

/** Name and avatar of an account: our contact, else the direct chat with it. */
function usePerson(accountId: string): { name: string; avatar: string | null } {
  const contact = useApp((s) => s.contacts[accountId]);
  const conv = useApp((s) => Object.values(s.conversations).find((c) => c.kind === "direct" && c.peer_account_id === accountId));
  return { name: contact?.display_name ?? conv?.title ?? accountId, avatar: contact?.avatar_path ?? conv?.avatar_path ?? null };
}

function nameOf(accountId: string): string {
  const s = getApp();
  return s.contacts[accountId]?.display_name ?? Object.values(s.conversations).find((c) => c.peer_account_id === accountId)?.title ?? accountId;
}

function AutoAnswerDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const saved = useAutoAnswer();
  const [enabled, setEnabled] = useState(saved.enabled);
  const [who, setWho] = useState<AutoAnswerWho>(saved.who);
  const [video, setVideo] = useState(saved.video);
  const savedFullscreen = useAppearance((s) => s.autoAnswerFullscreen);
  const setSavedFullscreen = useAppearance((s) => s.setAutoAnswerFullscreen);
  const [fullscreen, setFullscreen] = useState(savedFullscreen);
  const [entries, setEntries] = useState<Entry[]>(() => saved.accounts.map((a) => ({ ...a, confirm: false })));
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ids = entries.map((e) => e.account_id);
  const listChanged = ids.length !== saved.accounts.length || ids.some((id, i) => id !== saved.accounts[i]?.account_id) || entries.some((e) => e.confirm);
  const coreDirty = enabled !== saved.enabled || who !== saved.who || video !== saved.video || listChanged;
  const dirty = coreDirty || fullscreen !== savedFullscreen;

  const pick = (next: string[]) => {
    const kept = new Map(entries.map((e) => [e.account_id, e]));
    // Someone picked here is chosen now, with the key we hold for them.
    setEntries(next.slice(0, AUTO_ANSWER_MAX).map((id) => kept.get(id) ?? { account_id: id, suspended: false, confirm: false }));
  };

  const save = async () => {
    setError(null);
    const patch: Omit<AutoAnswerPatch, "password"> = {};
    if (enabled !== saved.enabled) patch.enabled = enabled;
    if (who !== saved.who) patch.who = who;
    if (video !== saved.video) patch.video = video;
    // The list is sent only when it changed: the core confirms every suspended account it is
    // given with its current key, so one the user did not add again is left out, never
    // confirmed in passing.
    if (listChanged) patch.accounts = entries.filter((e) => !e.suspended || e.confirm).map((e) => e.account_id);
    if (!coreDirty) {
      setSavedFullscreen(fullscreen);
      onClose();
      return;
    }
    const password = await askPassword({ title: t("autoAnswer.title"), description: t("autoAnswer.passwordPrompt"), confirmLabel: t("common.save") });
    if (password === null) return;
    setBusy(true);
    try {
      await setAutoAnswer({ password, ...patch });
      setSavedFullscreen(fullscreen);
      onClose();
    } catch (e) {
      setError(saveError(e, t));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal opened onClose={onClose} title={t("autoAnswer.title")} centered size={460}>
      {picking ? (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="hint">{t("autoAnswer.accountsLimit")}</div>
          <ContactPicker selected={ids} onChange={pick} includeChats height={320} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-primary" onClick={() => setPicking(false)}>
              {t("common.ok")}
            </button>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div className="hint" style={{ fontSize: 13.5 }}>
            {t("autoAnswer.hint")}
          </div>
          <div className="list-card">
            <div className="list-card-row" style={{ padding: 0 }}>
              <ToggleRow label={t("autoAnswer.enable")} on={enabled} onToggle={() => setEnabled(!enabled)} />
            </div>
          </div>

          <div className="sub-label">{t("autoAnswer.who")}</div>
          <div role="radiogroup" aria-label={t("autoAnswer.who")}>
            {WHO.map((o) => (
              <button type="button" key={o.value} className="option-row" role="radio" aria-checked={who === o.value} onClick={() => setWho(o.value)}>
                <RadioDot on={who === o.value} />
                <span>{t(o.label)}</span>
              </button>
            ))}
          </div>
          {who === "anyone" && (
            <div className="hint" style={{ color: "var(--warn-ink)" }}>
              {t("autoAnswer.whoAnyoneHint")}
            </div>
          )}

          {who === "listed" && (
            <>
              <div className="sub-label">
                {t("autoAnswer.accounts")} · {entries.length}/{AUTO_ANSWER_MAX}
              </div>
              {entries.length > 0 && (
                <div className="list-card">
                  {entries.map((e) => (
                    <AccountRow
                      key={e.account_id}
                      entry={e}
                      onConfirm={() => setEntries(entries.map((x) => (x.account_id === e.account_id ? { ...x, confirm: true } : x)))}
                      onRemove={() => setEntries(entries.filter((x) => x.account_id !== e.account_id))}
                    />
                  ))}
                </div>
              )}
              <button type="button" className="btn btn-secondary" disabled={entries.length >= AUTO_ANSWER_MAX} onClick={() => setPicking(true)}>
                {t("autoAnswer.addAccount")}
              </button>
            </>
          )}

          <div className="list-card">
            <div className="list-card-row" style={{ padding: 0 }}>
              <ToggleRow label={t("autoAnswer.video")} sub={t("autoAnswer.videoHint")} on={video} onToggle={() => setVideo(!video)} />
            </div>
            <div className="list-card-row" style={{ padding: 0 }}>
              <ToggleRow label={t("autoAnswer.fullscreen")} sub={t("autoAnswer.fullscreenHint")} on={fullscreen} onToggle={() => setFullscreen(!fullscreen)} />
            </div>
          </div>

          {error && <div className="error-text">{error}</div>}
          <div className="dialog-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              {t("common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={!dirty || busy} onClick={() => void save()}>
              {t("common.save")}
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

function AccountRow({ entry, onConfirm, onRemove }: { entry: Entry; onConfirm: () => void; onRemove: () => void }) {
  const { t } = useTranslation();
  const { name, avatar } = usePerson(entry.account_id);
  const waiting = entry.suspended && !entry.confirm;
  return (
    <div className="list-card-row" style={{ cursor: "default", gap: 10 }}>
      <UserAvatar name={name} path={avatar} seed={entry.account_id} size={32} />
      <div className="flex1" style={{ minWidth: 0 }}>
        <div className="list-card-title truncate">{name}</div>
        {waiting && (
          <>
            <div className="list-card-sub" style={{ marginTop: 2, color: "var(--warn-ink)" }}>
              {t("autoAnswer.suspended")}
            </div>
            <button type="button" className="link-btn" style={{ marginTop: 4 }} onClick={onConfirm}>
              {t("autoAnswer.addAgain")}
            </button>
          </>
        )}
      </div>
      <button type="button" className="icon-btn" onClick={onRemove} aria-label={t("common.remove")}>
        <Icon name="x" size={16} />
      </button>
    </div>
  );
}

/** The core's refusal in words: an account we hold no key for yet (named), more than 20 or one
 *  that cannot be chosen, a wrong password. */
function saveError(e: unknown, t: (k: string, o?: Record<string, unknown>) => string): string {
  const { code, message } = parseError(e);
  if (code === "not_found") {
    const id = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i.exec(message)?.[0];
    return id ? `${nameOf(id)}: ${t("autoAnswer.noKey")}` : t("autoAnswer.noKey");
  }
  if (code === "invalid_input" && /at most/.test(message)) return t("autoAnswer.accountsLimit");
  if (code === "invalid_password") return t("password.wrong");
  return errorText(e);
}
