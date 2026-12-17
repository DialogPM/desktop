import { describe, expect, it, vi } from "vitest";
import { PipController, pipSupported, type PipDocument, type PipMediaSession } from "./usePictureInPicture";

class FakeDoc implements PipDocument {
  pictureInPictureEnabled = true;
  pictureInPictureElement: Element | null = null;
  visibilityState: DocumentVisibilityState = "visible";
  listeners = new Map<string, Set<() => void>>();
  exitPictureInPicture = vi.fn(async () => {
    const el = this.pictureInPictureElement;
    this.pictureInPictureElement = null;
    if (el) this.fire("leavepictureinpicture");
  });
  addEventListener(type: string, l: () => void) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: () => void) {
    this.listeners.get(type)?.delete(l);
  }
  fire(type: string) {
    for (const l of this.listeners.get(type) ?? []) l();
  }
  count(type: string) {
    return this.listeners.get(type)?.size ?? 0;
  }
}

function fakeVideo(doc: FakeDoc, opts: { refuse?: boolean } = {}) {
  const v = {
    isConnected: true,
    requestPictureInPicture: vi.fn(async () => {
      if (opts.refuse) throw new DOMException("no gesture", "NotAllowedError");
      doc.pictureInPictureElement = v as unknown as Element;
      doc.fire("enterpictureinpicture");
    }),
  };
  return v as typeof v & HTMLVideoElement;
}

function fakeSession() {
  const handlers = new Map<string, (() => void) | null>();
  const session: PipMediaSession = { setActionHandler: (a, h) => void handlers.set(a, h) };
  return { session, handlers };
}

describe("pipSupported", () => {
  it("is false without a document or with the API off", () => {
    expect(pipSupported(undefined)).toBe(false);
    const doc = new FakeDoc();
    doc.pictureInPictureEnabled = false;
    expect(pipSupported(doc)).toBe(false);
  });
});

describe("PipController", () => {
  it("toggles the window on the video and reports it", async () => {
    const doc = new FakeDoc();
    const video = fakeVideo(doc);
    const onActive = vi.fn();
    const c = new PipController(doc, () => video, undefined, onActive);
    c.update(true, () => video);
    await c.toggle();
    expect(video.requestPictureInPicture).toHaveBeenCalledOnce();
    expect(c.active).toBe(true);
    expect(onActive).toHaveBeenLastCalledWith(true);
    await c.toggle();
    expect(doc.exitPictureInPicture).toHaveBeenCalledOnce();
    expect(onActive).toHaveBeenLastCalledWith(false);
  });

  it("does nothing while disabled", async () => {
    const doc = new FakeDoc();
    const video = fakeVideo(doc);
    const c = new PipController(doc, () => video, undefined);
    expect(await c.enter()).toBe(false);
    expect(video.requestPictureInPicture).not.toHaveBeenCalled();
  });

  it("tries to enter when the page is hidden, ignoring a refusal", async () => {
    const doc = new FakeDoc();
    const video = fakeVideo(doc, { refuse: true });
    const c = new PipController(doc, () => video, undefined);
    c.update(true, () => video);
    doc.visibilityState = "hidden";
    doc.fire("visibilitychange");
    await Promise.resolve();
    expect(video.requestPictureInPicture).toHaveBeenCalledOnce();
    expect(c.active).toBe(false);
  });

  it("registers the media session action while enabled", async () => {
    const doc = new FakeDoc();
    const video = fakeVideo(doc);
    const { session, handlers } = fakeSession();
    const c = new PipController(doc, () => video, session);
    c.update(true, () => video);
    handlers.get("enterpictureinpicture")!();
    await Promise.resolve();
    expect(video.requestPictureInPicture).toHaveBeenCalledOnce();
    c.update(false, () => video);
    expect(handlers.get("enterpictureinpicture")).toBeNull();
    expect(doc.count("visibilitychange")).toBe(0);
  });

  it("closes the window when disabled (call ended) or disposed", async () => {
    const doc = new FakeDoc();
    const video = fakeVideo(doc);
    const c = new PipController(doc, () => video, undefined);
    c.update(true, () => video);
    await c.enter();
    c.update(false, () => null);
    expect(doc.exitPictureInPicture).toHaveBeenCalledOnce();
    c.update(true, () => video);
    await c.enter();
    c.dispose();
    expect(doc.exitPictureInPicture).toHaveBeenCalledTimes(2);
    expect(doc.count("enterpictureinpicture")).toBe(0);
  });

  it("follows a replaced video, or closes when there is none", async () => {
    const doc = new FakeDoc();
    const first = fakeVideo(doc);
    const c = new PipController(doc, () => first, undefined);
    c.update(true, () => first);
    await c.enter();
    // The element was replaced (re-rendered): the window moves to the new one.
    first.isConnected = false;
    const second = fakeVideo(doc);
    c.update(true, () => second);
    await Promise.resolve();
    expect(second.requestPictureInPicture).toHaveBeenCalledOnce();
    expect(doc.pictureInPictureElement).toBe(second);
    // No remote video any more: the window closes.
    second.isConnected = false;
    c.update(true, () => null);
    await Promise.resolve();
    expect(doc.pictureInPictureElement).toBeNull();
  });
});
