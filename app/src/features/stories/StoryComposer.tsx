// A new story: how it will look on the left, its photo, words and link on the right. Without a
// photo it is a text on a coloured background. An account that may post for everybody chooses
// who sees it, and for how long.

import { useEffect, useRef, useState, type DragEvent } from "react";
import { useTranslation } from "react-i18next";
import { notifications } from "@mantine/notifications";
import { RadioDot, TextAreaField, TextField } from "../../components/Field";
import { Icon } from "../../components/Icon";
import { PaneHeader } from "../../components/PaneHeader";
import { api } from "../../lib/api";
import { useIsMobile } from "../../lib/hooks";
import { pickedFromFile, pickFiles, type PickedFile } from "../../lib/platform";
import { STORY_BACKGROUNDS, STORY_LINK_MAX, STORY_TEXT_MAX, publicDurations, storyDurationLabel, storyLink, storyTextSize, storyVisibleFor } from "../../lib/stories";
import type { StoryPostRequest } from "../../lib/types";
import { attempt } from "../../store/actions";
import { loadStories, setComposing, useStories } from "../../store/stories";
import { releasePicked } from "../conversation/outgoingMedia";
import { storyPhoto } from "./storyPhoto";

interface Photo {
  file: PickedFile;
  data: NonNullable<StoryPostRequest["photo"]>;
}

export function StoryComposer() {
  const { t } = useTranslation();
  const mobile = useIsMobile();
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [text, setText] = useState("");
  const [link, setLink] = useState("");
  const [linkWrong, setLinkWrong] = useState(false);
  const [background, setBackground] = useState<string>(STORY_BACKGROUNDS[0]);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const durations = useStories((s) => publicDurations(s.feed));
  const [chosen, setChosen] = useState<number | null>(null);
  /** How long everybody sees it (seconds), null: friends only. The right to it may go meanwhile. */
  const publicFor = chosen !== null && durations.includes(chosen) ? chosen : null;
  const field = useRef<HTMLTextAreaElement>(null);
  const alive = useRef(true);

  const photoRef = useRef(photo);
  useEffect(() => {
    photoRef.current = photo;
  }, [photo]);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (photoRef.current) releasePicked(photoRef.current.file);
    };
  }, []);

  const take = async (file: PickedFile | undefined) => {
    if (!file) return;
    try {
      const data = await storyPhoto(file);
      if (!alive.current) return releasePicked(file);
      if (photoRef.current) releasePicked(photoRef.current.file);
      setPhoto({ file, data });
    } catch (e) {
      console.warn("story photo", e);
      releasePicked(file);
      notifications.show({ color: "red", message: t("annotate.loadFailed") });
    }
  };
  const choose = async () => take((await attempt(() => pickFiles({ kind: "image" })))?.[0]);
  const removePhoto = () => {
    if (photo) releasePicked(photo.file);
    setPhoto(null);
  };

  const words = text.trim();
  const url = storyLink(link);
  const canPublish = !busy && (!!photo || !!words);
  const publish = async () => {
    if (!canPublish) return;
    if (link.trim() && !url) {
      setLinkWrong(true);
      return;
    }
    setBusy(true);
    const req: StoryPostRequest = photo ? { kind: "photo", photo: photo.data } : { kind: "text", background };
    if (words) req.text = words;
    if (url) req.link = url.href;
    if (publicFor !== null) Object.assign(req, { audience: "everyone", duration_seconds: publicFor } satisfies Partial<StoryPostRequest>);
    const posted = await attempt(() => api.storyPost(req));
    if (!alive.current) return;
    setBusy(false);
    if (!posted) {
      // Perhaps we may no longer post for everybody: the feed says so.
      if (publicFor !== null) void loadStories();
      return;
    }
    void loadStories();
    setComposing(false);
  };

  const onDrag = (e: DragEvent) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setOver(true);
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
    if (file) void take(pickedFromFile(file));
  };

  return (
    <div className="story-new" data-dropzone onDragEnter={onDrag} onDragOver={onDrag} onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setOver(false)} onDrop={onDrop}>
      <PaneHeader
        title={t("stories.newTitle")}
        onBack={mobile ? () => setComposing(false) : undefined}
        right={
          !mobile && (
            <button type="button" className="icon-btn" data-size="40" onClick={() => setComposing(false)} aria-label={t("common.close")}>
              <Icon name="x" size={20} />
            </button>
          )
        }
      />
      <div className="pane-scroll story-new-scroll">
        <div className="story-new-look">
          <div className="story-preview" data-over={over} style={photo ? undefined : { background }}>
            {photo ? (
              <>
                <img src={photo.file.url} alt={t("kinds.photo")} draggable={false} />
                {words && <div className="story-shade" data-at="bottom" />}
              </>
            ) : (
              <div className="story-text" style={{ fontSize: storyTextSize(words) }}>
                <p dir="auto" data-empty={!words}>{words || t("stories.write")}</p>
              </div>
            )}
            <div className="story-bottom">
              {url && (
                <span className="story-link">
                  <Icon name="link" size={15} />
                  <span className="truncate" dir="ltr">
                    {url.hostname + (url.pathname === "/" ? "" : url.pathname)}
                  </span>
                </span>
              )}
              {photo && words && <p className="story-caption" dir="auto">{words}</p>}
            </div>
          </div>
          <div className="story-new-tools">
            <button type="button" className="btn btn-secondary" onClick={() => void choose()}>
              <Icon name="image" size={18} />
              {t(photo ? "stories.chooseOther" : "profile.choosePhoto")}
            </button>
            {photo ? (
              <button type="button" className="btn btn-secondary" onClick={removePhoto}>
                <Icon name="x" size={16} />
                {t("profile.removePhoto")}
              </button>
            ) : (
              <button type="button" className="btn btn-secondary" onClick={() => field.current?.focus()}>
                <Icon name="text" size={18} />
                {t("annotate.addText")}
              </button>
            )}
          </div>
        </div>
        <div className="story-new-options">
          <TextAreaField
            ref={field}
            label={t(photo ? "group.description" : "annotate.text")}
            placeholder={t(photo ? "composer.caption" : "stories.write")}
            description={[...text].length > STORY_TEXT_MAX - 100 ? `${[...text].length} / ${STORY_TEXT_MAX}` : undefined}
            rows={3}
            autoFocus={!mobile}
            value={text}
            onChange={(e) => setText([...e.target.value].slice(0, STORY_TEXT_MAX).join(""))}
          />
          <TextField
            label={t("stories.addLink")}
            left={<Icon name="link" size={17} />}
            placeholder="https://"
            inputMode="url"
            dir="ltr"
            maxLength={STORY_LINK_MAX}
            value={link}
            error={linkWrong ? t("assistant.conn.errUrl") : undefined}
            onChange={(e) => {
              setLink(e.target.value);
              setLinkWrong(false);
            }}
            onBlur={() => setLinkWrong(!!link.trim() && !storyLink(link))}
          />
          {!photo && (
            <div className="field">
              <div className="field-label">{t("stories.background")}</div>
              <div className="story-colors">
                {STORY_BACKGROUNDS.map((c, i) => (
                  <button key={c} type="button" style={{ background: c }} aria-pressed={c === background} aria-label={`${t("stories.background")} ${i + 1}`} onClick={() => setBackground(c)}>
                    {c === background && <Icon name="check" size={18} />}
                  </button>
                ))}
              </div>
            </div>
          )}
          <div className="field">
            <div className="field-label">{t("stories.audience")}</div>
            {durations.length > 0 ? (
              <AudienceChoice durations={durations} value={publicFor} onChange={setChosen} />
            ) : (
              <div className="story-audience">
                <Icon name="users" size={20} />
                <div>
                  <div className="row-title">{t("stories.friends")}</div>
                  <div className="row-sub">{t("stories.visible")}</div>
                </div>
              </div>
            )}
          </div>
          <div className="story-new-end">
            <button type="button" className="btn btn-secondary" onClick={() => setComposing(false)}>
              {t("common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={!canPublish} onClick={() => void publish()}>
              <Icon name="send" size={18} />
              {t("stories.publish")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** Friends, or everybody for one of `durations`. `value`: seconds for everybody, null for friends. */
function AudienceChoice({ durations, value, onChange }: { durations: number[]; value: number | null; onChange: (v: number | null) => void }) {
  const { t } = useTranslation();
  const visible = storyVisibleFor(value ?? durations[0]);
  const choices = [
    { key: "friends", icon: "users", on: value === null, pick: null, label: t("stories.friends"), sub: t("stories.visible") },
    { key: "everyone", icon: "globe", on: value !== null, pick: value ?? durations[0], label: t("stories.everyone"), sub: t(visible.key, { count: visible.count }) },
  ] as const;
  return (
    <>
      <div className="story-audiences" role="radiogroup" aria-label={t("stories.audience")}>
        {choices.map((c) => (
          <button key={c.key} type="button" className="story-audience" role="radio" aria-checked={c.on} onClick={() => onChange(c.pick)}>
            <Icon name={c.icon} size={20} />
            <span>
              <span className="row-title">{c.label}</span>
              <span className="row-sub">{c.sub}</span>
            </span>
            <RadioDot on={c.on} />
          </button>
        ))}
      </div>
      {value !== null && (
        <>
          <div className="story-durations">
            {durations.map((s) => {
              const { key, count } = storyDurationLabel(s);
              return (
                <button key={s} type="button" className="chip" data-active={s === value} aria-pressed={s === value} onClick={() => onChange(s)}>
                  {t(key, { count })}
                </button>
              );
            })}
          </div>
          <div className="story-public-note">
            <Icon name="alert" size={16} />
            <span>{t("stories.publicNote")}</span>
          </div>
        </>
      )}
    </>
  );
}
