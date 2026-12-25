// Choosing the background of the chats (Settings → Appearance) or of one chat (its menu), and
// drawing it behind the messages. The choice lives in lib/chatBackground.ts.

import { modals } from "@mantine/modals";
import { IconPhotoPlus } from "@tabler/icons-react";
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { RangeRow } from "../../components/RangeRow";
import i18n from "../../i18n";
import {
  adjustBackgroundImage,
  BACKGROUND_PRESETS,
  loadBackgroundImage,
  setBackgroundImage,
  setChatBackground,
  useChatBackgrounds,
  type BackgroundTarget,
  type ChatBackground,
} from "../../lib/chatBackground";
import type { Conversation } from "../../lib/types";
import { attempt, notifyError } from "../../store/actions";

const cssImage = (url: string) => `url("${url}")`;

/** The background a chat shows, and its picture once loaded. */
function useShownBackground(conversationId: string) {
  const own = useChatBackgrounds((s) => s.chats[conversationId]);
  const base = useChatBackgrounds((s) => s.base);
  const b = own ?? base;
  const target = own ? conversationId : "default";
  const url = useChatBackgrounds((s) => s.images[target]);
  useEffect(() => {
    if (b.preset === "image") void loadBackgroundImage(target);
  }, [b.preset, target]);
  return { b, url };
}

/** Attributes of the element around the messages that carry the background (background.css). */
export function useBackgroundProps(conversationId: string): { "data-bg"?: string } {
  const { b, url } = useShownBackground(conversationId);
  if (b.preset === "none") return {};
  if (b.preset !== "image") return { "data-bg": b.preset };
  return url ? { "data-bg": "image" } : {};
}

/** The picture behind the messages, first inside the message list. Real elements with the
 *  picture set on them directly: the macOS webview does not draw one that reaches a
 *  pseudo-element through a custom property. */
export function BackgroundPicture({ conversationId }: { conversationId: string }) {
  const { b, url } = useShownBackground(conversationId);
  if (b.preset !== "image" || !url) return null;
  // Past the edges, where a blur would fade to nothing.
  const pic: CSSProperties = { backgroundImage: cssImage(url), inset: -2 * b.blur, filter: b.blur ? `blur(${b.blur}px)` : undefined };
  return (
    <div className="chat-bg-layer" aria-hidden>
      <div className="chat-bg-pic" style={pic} />
      <div className="chat-bg-dim" style={{ opacity: b.dim / 100 }} />
    </div>
  );
}

function SwatchCard({ on, label, onClick, children }: { on: boolean; label: string; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" className="choice-card" data-kind="style" data-on={on} aria-pressed={on} onClick={onClick}>
      {children}
      <div className="choice-label">{label}</div>
    </button>
  );
}

function BackgroundPicker({ target }: { target: BackgroundTarget }) {
  const { t } = useTranslation();
  const forChat = target !== "default";
  const own: ChatBackground | undefined = useChatBackgrounds((s) => (forChat ? s.chats[target] : s.base));
  const url = useChatBackgrounds((s) => s.images[target]);
  const fileRef = useRef<HTMLInputElement>(null);
  const image = own?.preset === "image" ? own : null;
  useEffect(() => {
    if (image) void loadBackgroundImage(target);
  }, [image, target]);

  const pick = (file: File | undefined) => {
    if (file) void setBackgroundImage(target, file).catch(() => notifyError(i18n.t("chatBackground.badImage")));
  };
  const bubbles = (
    <>
      <i style={{ alignSelf: "flex-start", background: "var(--bubble-in)" }} />
      <i style={{ alignSelf: "flex-end", background: "var(--bubble-out)" }} />
    </>
  );
  return (
    <div className="bg-picker">
      <div className="card-grid style-grid">
        {BACKGROUND_PRESETS.map((p) => (
          <SwatchCard key={p} on={own?.preset === p} label={t(`chatBackground.preset.${p}`)} onClick={() => void attempt(() => setChatBackground(target, { preset: p }))}>
            <div className="style-swatch bg-swatch" data-bg={p} aria-hidden>
              {bubbles}
            </div>
          </SwatchCard>
        ))}
        <SwatchCard on={!!image} label={t("chatBackground.image")} onClick={() => fileRef.current?.click()}>
          <div className="style-swatch bg-swatch" style={image && url ? { backgroundImage: cssImage(url) } : undefined} aria-hidden>
            {image && url ? bubbles : <IconPhotoPlus size={22} stroke={1.7} className="bg-swatch-add" />}
          </div>
        </SwatchCard>
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          pick(e.currentTarget.files?.[0]);
          e.currentTarget.value = "";
        }}
      />
      {image && (
        <>
          <RangeRow label={t("chatBackground.blur")} value={image.blur} max={20} text={`${image.blur}`} onChange={(blur) => adjustBackgroundImage(target, { blur })} />
          <RangeRow label={t("chatBackground.dim")} value={image.dim} max={90} step={5} text={`${image.dim}%`} onChange={(dim) => adjustBackgroundImage(target, { dim })} />
        </>
      )}
      <div className="hint">{t("chatBackground.hint")}</div>
      {(forChat ? !!own : own?.preset !== "none") && (
        <button type="button" className="btn btn-secondary" style={{ alignSelf: "flex-start" }} onClick={() => void attempt(() => setChatBackground(target, null))}>
          {forChat ? t("chatBackground.useDefault") : t("chatBackground.reset")}
        </button>
      )}
    </div>
  );
}

/** Settings → Appearance: the background of every chat that has none of its own. */
export function DefaultChatBackground() {
  const { t } = useTranslation();
  const available = useChatBackgrounds((s) => s.available);
  if (!available) return null;
  return (
    <>
      <div className="sub-label" style={{ marginTop: 8 }}>
        {t("chatBackground.title")}
      </div>
      <BackgroundPicker target="default" />
    </>
  );
}

export function openChatBackground(conv: Conversation) {
  modals.open({ title: i18n.t("chatBackground.forChat", { name: conv.title }), children: <BackgroundPicker target={conv.id} />, size: 520 });
}
