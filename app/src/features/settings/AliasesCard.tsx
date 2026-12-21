import { modals } from "@mantine/modals";
import { IconAt, IconPlus, IconQrcode } from "@tabler/icons-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { TextField } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { QrCode } from "../../components/QrCode";
import { api, parseError } from "../../lib/api";
import type { AliasList } from "../../lib/types";
import { userLink, userLinksAvailable } from "../../lib/userLinkParse";
import { usernameProblem } from "../../lib/username";
import { errorText, notifyOk } from "../../store/actions";
import { useApp } from "../../store/app";
import { CopyButton } from "../../components/CopyButton";

/** The alias' own link as a QR code (same format as the username link). */
function AliasQr({ alias }: { alias: string }) {
  const { t } = useTranslation();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api
      .getAliasLink({ alias })
      .then((l) => alive && setLink(l.link))
      .catch((e) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [alias]);

  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 12 }}>
      <div style={{ minHeight: 200, display: "flex", alignItems: "center" }}>{link && <QrCode value={link} size={200} />}</div>
      {error && <div className="error-text">{error}</div>}
      <div className="hint" style={{ fontSize: 13, textAlign: "center", lineHeight: 1.45 }}>
        {t("settings.username.linkHint")}
      </div>
      {link && (
        <CopyButton value={link}>
          {({ copied, copy }) => (
            <button type="button" className="chip-btn" onClick={copy}>
              <Icon name={copied ? "check" : "copy"} size={15} />
              {copied ? t("qr.linkCopied") : t("qr.copyLink")}
            </button>
          )}
        </CopyButton>
      )}
    </div>
  );
}

/** The display name of one alias: set, change or (empty) remove it. */
function AliasNameForm({ alias, name, onSaved }: { alias: string; name: string; onSaved: (next: AliasList) => void }) {
  const { t } = useTranslation();
  const [value, setValue] = useState(name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      style={{ display: "flex", flexDirection: "column", gap: 12 }}
      onSubmit={(e) => {
        e.preventDefault();
        if (busy) return;
        setBusy(true);
        api
          .setAliasName({ alias, name: value.trim() || null })
          .then((next) => {
            onSaved(next);
            notifyOk(t("settings.aliases.nameSaved"));
            modals.closeAll();
          })
          .catch((e) => {
            setError(errorText(e));
            setBusy(false);
          });
      }}
    >
      <TextField
        label={t("settings.aliases.nameLabel")}
        value={value}
        maxLength={ALIAS_NAME_MAX}
        autoFocus
        autoComplete="off"
        data-autofocus
        onChange={(e) => setValue(e.currentTarget.value)}
        error={error}
        description={t("settings.aliases.nameHint")}
      />
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
        <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => modals.closeAll()}>
          {t("common.cancel")}
        </button>
        <button type="submit" className="btn btn-primary" data-size="sm" disabled={busy}>
          {t("common.save")}
        </button>
      </div>
    </form>
  );
}

/** Longest display name of an alias (the server's limit). */
const ALIAS_NAME_MAX = 64;

/**
 * Settings → Account: username aliases. More names that lead to this account, one for each
 * app or place the user is reachable from; the conversation of whoever writes after finding
 * one says which (ViaAliasLine).
 */
export function AliasesCard() {
  const { t } = useTranslation();
  const webLinks = useApp((s) => userLinksAvailable(s.appState?.account?.server_url));
  const [list, setList] = useState<AliasList | null>(null);
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    api
      .listAliases()
      .then((l) => alive.current && setList(l))
      .catch((e) => alive.current && setError(errorText(e)));
    return () => {
      alive.current = false;
    };
  }, []);

  const problem = usernameProblem(value);
  const aliases = list?.aliases ?? [];
  const limit = list?.limit ?? null;
  const full = limit !== null && aliases.length >= limit;

  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.addAlias({ alias: value, name: name.trim() || null });
      if (!alive.current) return;
      setList(next);
      setAdding(false);
      notifyOk(t("settings.aliases.added", { alias: value }));
      setValue("");
      setName("");
    } catch (e) {
      const { code } = parseError(e);
      setError(
        code === "conflict"
          ? t("settings.aliases.taken")
          : code === "alias_limit"
            ? t("settings.aliases.limit", { limit: limit ?? aliases.length })
            : code === "invalid_input"
              ? t("settings.username.invalid")
              : errorText(e),
      );
    } finally {
      setBusy(false);
    }
  };

  const remove = (alias: string) =>
    modals.openConfirmModal({
      title: t("settings.aliases.removeTitle", { alias }),
      children: <div className="hint" style={{ fontSize: 14 }}>{t("settings.aliases.removeBody")}</div>,
      labels: { confirm: t("common.remove"), cancel: t("common.cancel") },
      confirmProps: { color: "red" },
      onConfirm: () => {
        setError(null);
        api
          .removeAlias({ alias })
          .then((next) => {
            if (alive.current) setList(next);
            notifyOk(t("settings.aliases.removed", { alias }));
          })
          .catch((e) => alive.current && setError(errorText(e)));
      },
    });

  const editName = (alias: string, current: string) =>
    modals.open({
      title: `@${alias}`,
      centered: true,
      size: 440,
      children: <AliasNameForm alias={alias} name={current} onSaved={(next) => alive.current && setList(next)} />,
    });

  const showQr = (alias: string) => modals.open({ title: `@${alias}`, centered: true, children: <AliasQr alias={alias} /> });

  return (
    <div className="list-card" data-aliases-card>
      <div className="list-card-row" style={{ alignItems: "flex-start" }}>
        <span className="ic" style={{ paddingTop: 2 }}>
          <IconAt size={19} />
        </span>
        <div className="flex1">
          <div className="list-card-title">
            {t("settings.aliases.title")}
            {limit !== null && (
              <span className="badge-soft" data-tone="muted">
                {t("settings.aliases.count", { count: aliases.length, limit })}
              </span>
            )}
          </div>
          <div className="list-card-sub">{t("settings.aliases.hint")}</div>
        </div>
      </div>
      <div className="list-card-body" style={{ borderBottom: 0, display: "flex", flexDirection: "column", gap: 8 }}>
        {aliases.map(({ alias, name: aliasName }) => (
          <div key={alias} className="alias-row" data-alias={alias}>
            <span className="alias-names">
              {aliasName && <bdi className="alias-name truncate">{aliasName}</bdi>}
              <span className="username-value truncate">@{alias}</span>
            </span>
            {/* Like the username: on the official server "copy" gives the public link. */}
            <CopyButton value={webLinks ? userLink(alias) : `@${alias}`}>
              {({ copied, copy }) =>
                webLinks ? (
                  <button type="button" className="chip-btn" onClick={copy}>
                    <Icon name={copied ? "check" : "copy"} size={15} />
                    {copied ? t("qr.linkCopied") : t("qr.copyLink")}
                  </button>
                ) : (
                  <button type="button" className="icon-btn" onClick={copy} aria-label={t("common.copy")}>
                    <Icon name={copied ? "check" : "copy"} size={15} />
                  </button>
                )
              }
            </CopyButton>
            <button type="button" className="icon-btn" onClick={() => showQr(alias)} aria-label={t("settings.username.linkShow")} title={t("settings.username.linkShow")}>
              <IconQrcode size={16} />
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={() => editName(alias, aliasName ?? "")}
              aria-label={t("settings.aliases.editName")}
              title={t("settings.aliases.editName")}
            >
              <Icon name="edit" size={15} />
            </button>
            <span style={{ flex: 1 }} />
            <button type="button" className="chip-btn" data-tone="danger" onClick={() => remove(alias)}>
              {t("common.remove")}
            </button>
          </div>
        ))}
        {adding ? (
          <form
            style={{ display: "flex", flexDirection: "column", gap: 10 }}
            onSubmit={(e) => {
              e.preventDefault();
              if (value && !problem && !busy) void add();
            }}
          >
            <TextField
              label={t("settings.aliases.label")}
              value={value}
              maxLength={32}
              autoFocus
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              left={<span className="username-prefix">@</span>}
              onChange={(e) => {
                setValue(e.currentTarget.value.trim().replace(/^@/, "").toLowerCase());
                setError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setAdding(false);
                }
              }}
              error={problem ? t(problem) : error}
              description={t("settings.username.rules")}
            />
            <TextField
              label={t("settings.aliases.nameLabel")}
              value={name}
              maxLength={ALIAS_NAME_MAX}
              autoComplete="off"
              onChange={(e) => setName(e.currentTarget.value)}
              description={t("settings.aliases.nameHint")}
            />
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => setAdding(false)}>
                {t("common.cancel")}
              </button>
              <button type="submit" className="btn btn-primary" data-size="sm" disabled={busy || !value || !!problem}>
                {t("common.add")}
              </button>
            </div>
          </form>
        ) : full ? (
          <div className="hint" style={{ fontSize: 13 }}>{t("settings.aliases.limit", { limit })}</div>
        ) : (
          list && (
            <button
              type="button"
              className="chip-btn"
              style={{ alignSelf: "flex-start" }}
              onClick={() => {
                setValue("");
                setName("");
                setError(null);
                setAdding(true);
              }}
            >
              <IconPlus size={15} />
              {t("settings.aliases.add")}
            </button>
          )
        )}
        {!adding && error && <div className="error-text">{error}</div>}
        <div className="hint" style={{ fontSize: 12.5, lineHeight: 1.4 }}>
          {t("settings.aliases.sameAccount")}
        </div>
      </div>
    </div>
  );
}
