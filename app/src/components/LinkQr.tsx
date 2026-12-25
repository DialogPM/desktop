import { modals } from "@mantine/modals";
import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import i18n from "../i18n";
import { IS_WEB } from "../lib/ipc";
import { saveQrImage, shareQr } from "../lib/share";
import { attempt, notifyOk } from "../store/actions";
import { CopyButton } from "./CopyButton";
import { Icon } from "./Icon";
import { QrCode } from "./QrCode";

/** The browser's share sheet (the web client; the desktop webviews have none that is useful). */
const CAN_SHARE = IS_WEB && typeof navigator.share === "function";

/** A link as a QR code, with the link itself, "Copy link" and "Save as image". `shareText` is
 *  what the share sheet sends (the link alone by default); `children` go under the buttons. */
export function LinkQr({ link, title, fileName, shareText, hint, children }: { link: string; title: string; fileName: string; shareText?: string; hint?: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const qrRef = useRef<HTMLDivElement>(null);
  const svg = () => qrRef.current?.querySelector("svg") ?? null;
  const save = () =>
    void attempt(async () => {
      const el = svg();
      if (el && (await saveQrImage(el, fileName))) notifyOk(t("qr.saved"));
    });
  return (
    <div className="link-qr">
      <div ref={qrRef}>
        <QrCode value={link} />
      </div>
      <div className="invite-link-text" data-testid="link-qr-link" dir="ltr">
        {link}
      </div>
      {hint && <div className="hint link-qr-hint">{hint}</div>}
      <div className="link-qr-buttons">
        <CopyButton value={link}>
          {({ copied, copy }) => (
            <button type="button" className="btn btn-secondary" data-size="sm" onClick={copy}>
              <Icon name={copied ? "check" : "copy"} size={16} />
              {copied ? t("qr.linkCopied") : t("qr.copyLink")}
            </button>
          )}
        </CopyButton>
        <button type="button" className="btn btn-secondary" data-size="sm" onClick={save}>
          <Icon name="download" size={16} />
          {t("qr.saveImage")}
        </button>
        {CAN_SHARE && (
          <button type="button" className="btn btn-secondary" data-size="sm" onClick={() => void shareQr({ link: shareText ?? link, title, svg: svg(), fileName })}>
            <Icon name="share" size={16} />
            {t("qr.share")}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

/** "Show QR code" of a group invite or call link, over the dialog it was opened from. */
export function openLinkQr(link: string, name: string) {
  modals.open({ title: name || i18n.t("qr.title"), children: <LinkQr link={link} title={name} fileName="qr.png" />, size: 420 });
}

/** The "Show QR code" button that stands next to a link. */
export function ShowQrButton({ link, name }: { link: string; name: string }) {
  const { t } = useTranslation();
  return (
    <button type="button" className="btn btn-secondary" data-size="sm" style={{ alignSelf: "flex-start" }} onClick={() => openLinkQr(link, name)}>
      <Icon name="qr" size={16} />
      {t("qr.showCode")}
    </button>
  );
}
