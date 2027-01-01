// The quick settings of translation, for the message whose button was held or clicked with the other
// mouse button. What turns translation on there also translates that message.

import { modals } from "@mantine/modals";
import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import i18n from "../../i18n";
import { openSettings } from "../../store/actions";
import { useApp } from "../../store/app";
import { ask, setChat, useTranslate, type ChatTranslation, type Translatable } from "../../store/translate";
import { openTranslateInto } from "./TranslateInto";
import { AutoTranslateRow, Choice, OwnLanguagesRow, TargetRow, ValueRow } from "./rows";

const MODAL_ID = "translate-quick";

export function openTranslateDialog(text: Translatable) {
  // Holding the button and the other mouse button may both ask for it.
  modals.close(MODAL_ID);
  modals.open({
    modalId: MODAL_ID,
    size: 440,
    centered: true,
    withCloseButton: false,
    padding: 0,
    radius: 18,
    "aria-label": i18n.t("settings.translate.title"),
    children: <TranslateDialog text={text} onClose={() => modals.close(MODAL_ID)} />,
  });
}

const CHOICES: { choice: ChatTranslation | null; key: string }[] = [
  { choice: null, key: "translate.same" },
  { choice: "always", key: "translate.always" },
  { choice: "never", key: "translate.never" },
];

export function TranslateDialog({ text, onClose }: { text: Translatable; onClose: () => void }) {
  const { t } = useTranslation();
  const chat = useApp((s) => s.conversations[text.chat]);
  const here = useTranslate((s) => s.chats[text.chat] ?? null);
  return (
    <div className="translate-dialog">
      <div className="translate-dialog-top">
        <span className="translate-dialog-icon">
          <Icon name="translate" size={19} />
        </span>
        <h2 className="flex1">{t("settings.translate.title")}</h2>
        <button type="button" className="icon-btn" data-tone="muted" onClick={onClose} aria-label={t("common.close")}>
          <Icon name="x" size={20} />
        </button>
      </div>
      <div className="list-card translate-card">
        <AutoTranslateRow onChange={(on) => on && void ask(text)} />
        <TargetRow />
        <OwnLanguagesRow />
        {chat && (
          <ValueRow
            title={t(chat.kind === "group" ? "translate.group" : "translate.chat", { name: chat.title })}
            value={t(CHOICES.find((c) => c.choice === here)!.key)}
          >
            {CHOICES.map(({ choice, key }) => (
              <Choice
                key={key}
                on={choice === here}
                title={t(key)}
                onPick={() => {
                  setChat(text.chat, choice);
                  if (choice === "always") void ask(text);
                }}
              />
            ))}
          </ValueRow>
        )}
      </div>
      <div className="list-card translate-card translate-this">
        <button
          type="button"
          className="list-card-row translate-value-row"
          onClick={() => {
            onClose();
            openTranslateInto(text);
          }}
        >
          <div className="flex1 list-card-title">{t("translate.intoThis")}</div>
          <span className="translate-value">
            <Icon name="chevron" size={16} />
          </span>
        </button>
      </div>
      <button
        type="button"
        className="translate-all"
        onClick={() => {
          onClose();
          openSettings("translate");
        }}
      >
        {t("translate.all")}
        <Icon name="chevron" size={15} />
      </button>
    </div>
  );
}
