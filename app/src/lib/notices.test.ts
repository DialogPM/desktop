import { describe, expect, it } from "vitest";
import { allRead, EMPTY_NOTICES, fromList, withNotice, withoutDownload, withoutNotice, withProgress, withUnread } from "./notices";
import type { Notice } from "./types";

const notice = (id: number, read = false, created_at = id * 1000): Notice => ({
  id,
  title: `Notice ${id}`,
  body: "Line 1\nLine 2",
  created_at,
  received_at: created_at,
  read,
});

describe("notices", () => {
  it("starts unsupported and empty: an older core shows nothing", () => {
    expect(EMPTY_NOTICES).toEqual({ supported: false, notices: [], unread: 0 });
  });

  it("takes the list newest first and the core's unread count", () => {
    const s = fromList({ notices: [notice(1, true), notice(3), notice(2)], unread: 2 });
    expect(s.supported).toBe(true);
    expect(s.notices.map((n) => n.id)).toEqual([3, 2, 1]);
    expect(s.unread).toBe(2);
    // Garbage counts are not shown as a badge.
    expect(fromList({ notices: [], unread: -4 }).unread).toBe(0);
    expect(fromList({ notices: [], unread: Number.NaN }).unread).toBe(0);
  });

  it("counts a new notice once, even when it arrives twice", () => {
    let s = fromList({ notices: [notice(1, true)], unread: 0 });
    s = withNotice(s, notice(2));
    expect(s.unread).toBe(1);
    expect(s.notices.map((n) => n.id)).toEqual([2, 1]);
    s = withNotice(s, notice(2));
    expect(s.unread).toBe(1);
    expect(s.notices).toHaveLength(2);
    // The same notice, now read on another device.
    s = withNotice(s, notice(2, true));
    expect(s.unread).toBe(0);
    // A notice that arrives already read does not count.
    s = withNotice(s, notice(5, true));
    expect(s.unread).toBe(0);
    expect(s.notices[0].id).toBe(5);
  });

  it("follows notices_changed; zero marks the list read", () => {
    let s = fromList({ notices: [notice(2), notice(1)], unread: 2 });
    s = withUnread(s, 1);
    expect(s.unread).toBe(1);
    expect(s.notices.every((n) => !n.read)).toBe(true);
    s = withUnread(s, 0);
    expect(s.unread).toBe(0);
    expect(s.notices.every((n) => n.read)).toBe(true);
  });

  it("opening the view reads everything", () => {
    const s = allRead(fromList({ notices: [notice(2), notice(1)], unread: 2 }));
    expect(s.unread).toBe(0);
    expect(s.notices.every((n) => n.read)).toBe(true);
  });

  it("deleting an unread notice lowers the count, a read one does not", () => {
    let s = fromList({ notices: [notice(3), notice(2, true), notice(1)], unread: 2 });
    s = withoutNotice(s, 2);
    expect(s.unread).toBe(2);
    s = withoutNotice(s, 3);
    expect(s.unread).toBe(1);
    expect(s.notices.map((n) => n.id)).toEqual([1]);
    // Unknown ids change nothing.
    expect(withoutNotice(s, 42)).toBe(s);
  });
});

describe("the video of a notice", () => {
  const video = { mime: "video/mp4", size: 1000, local_path: null };

  it("comes with the notice and is replaced by the downloaded one", () => {
    let s = fromList({ notices: [{ ...notice(1, true), media: video }], unread: 0 });
    s = withNotice(s, { ...notice(1, true), media: { ...video, local_path: "/media/notice-1.mp4" } });
    expect(s.notices[0].media?.local_path).toBe("/media/notice-1.mp4");
    expect(s.unread).toBe(0);
  });

  it("shows progress only while it is being downloaded", () => {
    const running = { 1: { done: 0, total: 1000, failed: false } };
    expect(withProgress(running, 1, 400, 1000)[1]).toEqual({ done: 400, total: 1000, failed: false });
    expect(withProgress(running, 1, 4000, 1000)[1].done).toBe(1000);
    // Not asked for here, already failed, or nonsense: as it was.
    expect(withProgress(running, 2, 400, 1000)).toBe(running);
    const failed = { 1: { done: 400, total: 1000, failed: true } };
    expect(withProgress(failed, 1, 500, 1000)).toBe(failed);
    expect(withProgress(running, 1, 1, 0)).toBe(running);
  });

  it("forgets a finished download", () => {
    const d = { 1: { done: 0, total: 1, failed: false }, 2: { done: 0, total: 1, failed: false } };
    expect(Object.keys(withoutDownload(d, 1))).toEqual(["2"]);
    expect(withoutDownload(d, 9)).toBe(d);
  });
});
