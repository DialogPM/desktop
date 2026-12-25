import { Loader } from "@mantine/core";
import { modals } from "@mantine/modals";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "../../components/CopyButton";
import { Icon } from "../../components/Icon";
import { LinkQr } from "../../components/LinkQr";
import i18n from "../../i18n";
import { api } from "../../lib/api";
import { userLink, userLinksAvailable } from "../../lib/userLinkParse";
import { errorText, openSettings } from "../../store/actions";
import { useApp } from "../../store/app";

/** "Invite friends": a short invitation with the user's own link (dialog.pm/@name, which leads
 *  to the app and then to a chat with them) and its QR code. Nothing is sent by the app. */
function InviteFriends() {
  const { t } = useTranslation();
  const username = useApp((s) => s.details?.username ?? null);
  // The web links name accounts of the official server; elsewhere the username link of the app.
  const web = useApp((s) => userLinksAvailable(s.appState?.account?.server_url));
  const [appLink, setAppLink] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (web || !username) return;
    let alive = true;
    api
      .getUsernameLink()
      .then((l) => alive && setAppLink(l?.link ?? null))
      .catch((e: unknown) => alive && setError(errorText(e)));
    return () => {
      alive = false;
    };
  }, [web, username]);

  if (!username) {
    return (
      <div className="link-qr">
        <div className="hint link-qr-hint">{t("inviteFriends.needName")}</div>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            modals.closeAll();
            openSettings("account");
          }}
        >
          {t("settings.username.set")}
        </button>
      </div>
    );
  }
  const link = web ? userLink(username) : appLink;
  if (error) return <div className="error-text">{error}</div>;
  if (!link) return <Loader m="lg" />;
  const text = t("inviteFriends.text", { link });
  return (
    <LinkQr link={link} title={t("inviteFriends.title")} fileName={`${username}-qr.png`} shareText={text}>
      <div className="invite-text" data-testid="invite-text">
        {text}
      </div>
      <CopyButton value={text}>
        {({ copied, copy }) => (
          <button type="button" className="btn btn-primary" style={{ width: "100%" }} onClick={copy}>
            <Icon name={copied ? "check" : "copy"} size={16} />
            {copied ? t("common.copied") : t("inviteFriends.copyText")}
          </button>
        )}
      </CopyButton>
    </LinkQr>
  );
}

export function openInviteFriends() {
  modals.open({ title: i18n.t("inviteFriends.title"), children: <InviteFriends />, size: 420 });
}
