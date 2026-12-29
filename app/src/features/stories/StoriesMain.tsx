// The main pane of the Stories tab: the open story, the composer, or neither.

import { useTranslation } from "react-i18next";
import { Icon } from "../../components/Icon";
import { setComposing, useStories } from "../../store/stories";
import { StoryComposer } from "./StoryComposer";
import { StoryViewer } from "./StoryViewer";
import "./stories.css";

export function StoriesMain() {
  const open = useStories((s) => s.open);
  const composing = useStories((s) => s.composing);
  if (open) return <StoryViewer open={open} />;
  return composing ? <StoryComposer /> : <StoriesEmpty />;
}

export function StoriesEmpty() {
  const { t } = useTranslation();
  return (
    <div className="empty-main">
      <div className="logo-tile">
        <Icon name="stories" size={34} />
      </div>
      <div className="empty-title">{t("stories.title")}</div>
      <div className="empty-sub">{t("stories.footer")}</div>
      <button type="button" className="btn btn-primary" data-size="md" style={{ marginTop: 10 }} onClick={() => setComposing(true)}>
        <Icon name="plus" size={18} />
        {t("stories.newTitle")}
      </button>
    </div>
  );
}
