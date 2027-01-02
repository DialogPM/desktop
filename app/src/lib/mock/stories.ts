// Stories in the mock backend: a text, a photo and a video from two contacts, two public ones from an
// official account that is no contact, and whatever is posted here. With "?stories=public" in the
// address this account may post public stories itself.

import type { Backend } from "../api";
import type { EventPayloads } from "../backend";
import type { Contact, Message, Story, StoryAuthor, StoryFeed } from "../types";
import { STORY_BACKGROUNDS } from "../stories";
import { newId } from "./data";
import { SAMPLE_VIDEO, SAMPLE_VIDEO_POSTER } from "./sampleVideo";

const HOUR = 3_600_000;
const PICTURE = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 16"><rect width="9" height="16" fill="#7fb4d8"/><path d="M0 16V9l3-3 3 4 3-2v8z" fill="#3e6b4f"/></svg>')}`;

const PUBLIC_DURATIONS = [86_400, 172_800, 259_200, 604_800];

function mayPostPublic(): boolean {
  try {
    return new URLSearchParams(window.location.search).get("stories") === "public";
  } catch {
    return false;
  }
}

type StoriesApi = Pick<
  Backend,
  "storiesSupported" | "storiesFeed" | "storyPost" | "storyRetry" | "storyDelete" | "storyDownload" | "storyMarkSeen" | "storyLike" | "storyReply" | "storyViewers"
>;

export interface StoriesMockDeps {
  contacts: () => Contact[];
  /** Sends an ordinary message to a contact. */
  send: (accountId: string, text: string) => Promise<Message>;
  emit: <K extends keyof EventPayloads>(event: K, payload: EventPayloads[K]) => void;
  fail: (code: string, message: string) => never;
  latency: () => Promise<unknown>;
}

export function createStoriesMock(d: StoriesMockDeps): StoriesApi {
  const mine: Story[] = [];
  let authors: StoryAuthor[] | null = null;
  const clone = <T>(v: T): T => structuredClone(v);

  const story = (authorId: string, ageHours: number, extra: Partial<Story>): Story => {
    const created_at = Date.now() - ageHours * HOUR;
    return {
      id: newId(),
      author_id: authorId,
      is_me: false,
      kind: "text",
      text: "",
      background: STORY_BACKGROUNDS[1],
      link: null,
      photo: null,
      created_at,
      expires_at: created_at + 24 * HOUR,
      seen: false,
      liked: false,
      state: null,
      views: 0,
      likes: 0,
      public: false,
      can_like: !extra.is_me && !extra.public,
      ...extra,
    };
  };
  const picture = (url: string): Story["photo"] => ({ width: 900, height: 1600, size: 1000, thumbnail: null, local_path: url, download_state: "done" });

  function people(): StoryAuthor[] {
    if (authors) return authors;
    const [a, b] = d.contacts().filter((c) => !c.blocked);
    const of = (c: Contact | undefined, stories: (id: string) => Story[]): StoryAuthor[] =>
      c ? [{ account_id: c.account_id, name: c.display_name, avatar_path: c.avatar_path, has_new: true, stories: stories(c.account_id) }] : [];
    const news = "0c4f1f0e-5d0b-4d0e-9a57-3c1f6b1e7a10";
    authors = [
      {
        account_id: news,
        name: "Harbor News",
        avatar_path: null,
        official: "News",
        public: true,
        has_new: true,
        stories: [
          story(news, 26, { public: true, text: "The harbour is open again.", kind: "photo", background: null, photo: picture(PICTURE), expires_at: Date.now() + 70 * HOUR }),
          story(news, 2, { public: true, text: "The summer timetable starts on Monday", link: "https://example.org/timetable", expires_at: Date.now() + 46 * HOUR }),
        ],
      },
      ...of(a, (id) => [
        story(id, 3, { text: "Up at six, and it was worth it.", kind: "photo", background: null, photo: picture(PICTURE) }),
        story(id, 1, { text: "The route, for whoever asks", link: "https://example.org/route" }),
      ]),
      ...of(b, (id) => [
        story(id, 5, { text: "Good morning!", background: STORY_BACKGROUNDS[2] }),
        story(id, 4, { text: "On the way", kind: "video", background: null, photo: { ...picture(SAMPLE_VIDEO)!, width: 480, height: 270, duration_ms: 4000, thumbnail: SAMPLE_VIDEO_POSTER } }),
      ]),
    ];
    return authors;
  }
  const find = (id: string): Story => [...mine, ...people().flatMap((a) => a.stories)].find((s) => s.id === id) ?? d.fail("not_found", "this story is no longer available");
  const changed = () => d.emit("stories_changed", null);

  return {
    async storiesSupported() {
      await d.latency();
      return true;
    },
    async storiesFeed(): Promise<StoryFeed> {
      await d.latency();
      const list = people().map((a) => ({ ...a, has_new: a.stories.some((s) => !s.seen) }));
      const can_post_public = mayPostPublic();
      return clone({ supported: true, can_post_public, public_durations: can_post_public ? PUBLIC_DURATIONS : [], mine, authors: list });
    },
    async storyPost(req) {
      await d.latency();
      if (req.kind === "text" && !req.text && !req.link) return d.fail("invalid_input", "an empty story");
      const everyone = req.audience === "everyone";
      if (everyone && !mayPostPublic()) return d.fail("forbidden", "this account does not post public stories");
      const s = story("me", 0, {
        is_me: true,
        seen: true,
        state: "sending",
        public: everyone,
        expires_at: Date.now() + (everyone ? (req.duration_seconds ?? 86_400) * 1000 : 24 * HOUR),
        kind: req.kind,
        text: req.text ?? "",
        background: req.background ?? null,
        link: req.link ?? null,
        photo: req.photo ? picture(req.photo.data_base64 ? `data:image/png;base64,${req.photo.data_base64}` : PICTURE) : null,
      });
      mine.push(s);
      setTimeout(() => {
        s.state = "sent";
        s.views = 1;
        changed();
      }, 900);
      return clone(s);
    },
    async storyRetry(req) {
      const s = find(req.story_id);
      s.state = "sent";
      changed();
      return clone(s);
    },
    async storyDelete(req) {
      await d.latency();
      const i = mine.findIndex((s) => s.id === req.story_id);
      if (i >= 0) mine.splice(i, 1);
      changed();
    },
    async storyDownload(req) {
      return clone(find(req.story_id));
    },
    async storyMarkSeen(req) {
      find(req.story_id).seen = true;
      changed();
    },
    async storyLike(req) {
      const s = find(req.story_id);
      if (s.public) return d.fail("invalid_input", "a public story has no likes");
      s.liked = req.liked;
      return clone(s);
    },
    async storyReply(req) {
      const s = find(req.story_id);
      const m = await d.send(s.author_id, req.text);
      m.story = { story_id: s.id, kind: s.kind, text: s.text, checked: true, available: true };
      return m;
    },
    async storyViewers(req) {
      const s = find(req.story_id);
      if (s.public) return { views: s.views, likes: 0, receipts: true, count_only: true, viewers: [] };
      const [c] = d.contacts();
      const viewers = s.views && c ? [{ account_id: c.account_id, name: c.display_name, avatar_path: c.avatar_path, viewed_at: Date.now(), liked: false }] : [];
      return { views: s.views, likes: s.likes, receipts: true, viewers };
    },
  };
}
