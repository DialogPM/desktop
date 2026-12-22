// Notices from the operator of our server (signed; the core stores only those that pass the
// signature check). The state updates themselves are in lib/notices.ts.

import { create } from "zustand";
import { api } from "../lib/api";
import {
  allRead,
  EMPTY_NOTICES,
  fromList,
  withNotice,
  withoutDownload,
  withoutNotice,
  withProgress,
  withUnread,
  type NoticeDownloads,
  type NoticesState,
} from "../lib/notices";
import type { Notice } from "../lib/types";

interface Store extends NoticesState {
  /** The notices view is on screen (new ones are read as they arrive). */
  viewOpen: boolean;
  /** Videos on their way, by notice id. Kept here: the download goes on when the view closes. */
  downloads: NoticeDownloads;
}

export const useNotices = create<Store>()(() => ({ ...EMPTY_NOTICES, viewOpen: false, downloads: {} }));

const state = (): NoticesState => {
  const { supported, notices, unread } = useNotices.getState();
  return { supported, notices, unread };
};

/** Loaded with the session. Any error (above all an older core without notices) means "none". */
export async function loadNotices() {
  try {
    useNotices.setState(fromList(await api.listNotices()));
  } catch (e) {
    console.info("notices unavailable", e);
    useNotices.setState({ ...EMPTY_NOTICES });
  }
}

export function resetNotices() {
  useNotices.setState({ ...EMPTY_NOTICES, viewOpen: false, downloads: {} });
}

export function applyNotice(n: Notice) {
  useNotices.setState(withNotice(state(), n));
}

export function applyNoticesUnread(unread: number) {
  // A core that sends events knows notices, even if the first list failed (e.g. still offline).
  useNotices.setState({ ...withUnread(state(), unread), supported: true });
}

/** Opening the view reads everything; the core's answer (and notices_changed) confirms it. */
export function markNoticesRead() {
  if (state().unread === 0) return;
  useNotices.setState(allRead(state()));
  api
    .markNoticesRead()
    .then((r) => useNotices.setState(withUnread(state(), r?.unread ?? 0)))
    .catch((e) => console.warn("mark notices read", e));
}

/** Downloads the video of a notice, once at a time. A failure is shown on the video itself. */
export async function downloadNoticeVideo(n: Notice): Promise<void> {
  const { downloads } = useNotices.getState();
  if (!n.media || n.media.local_path || (downloads[n.id] && !downloads[n.id].failed)) return;
  const total = n.media.size;
  useNotices.setState({ downloads: { ...downloads, [n.id]: { done: 0, total, failed: false } } });
  try {
    const got = await api.downloadNoticeMedia({ id: n.id });
    const s = useNotices.getState();
    // Not brought back when it was deleted meanwhile (or the session ended).
    if (s.notices.some((x) => x.id === n.id)) useNotices.setState(withNotice(state(), got));
    useNotices.setState({ downloads: withoutDownload(s.downloads, n.id) });
  } catch (e) {
    console.warn("notice video", e);
    const d = useNotices.getState().downloads;
    if (d[n.id]) useNotices.setState({ downloads: { ...d, [n.id]: { ...d[n.id], failed: true } } });
  }
}

export function applyNoticeProgress(p: { id: number; done: number; total: number }) {
  useNotices.setState({ downloads: withProgress(useNotices.getState().downloads, p.id, p.done, p.total) });
}

/** Throws when the core refuses (the caller shows the error: the view only exists with a core that knows notices). */
export async function deleteNotice(id: number): Promise<void> {
  await api.deleteNotice({ id });
  useNotices.setState({ ...withoutNotice(state(), id), downloads: withoutDownload(useNotices.getState().downloads, id) });
}

export function setNoticesViewOpen(viewOpen: boolean) {
  useNotices.setState({ viewOpen });
}
