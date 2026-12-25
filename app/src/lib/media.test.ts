import { describe, expect, it, vi } from "vitest";

vi.mock("./api", () => ({ IS_TAURI: false }));
vi.mock("./ipc", () => ({ invoke: vi.fn(), IS_WEB: false }));
vi.mock("./staleBinary", () => ({ reportIfMissingCommand: vi.fn() }));

import { mimeOf, safeMime } from "./media";

describe("types of blob: URLs", () => {
  it("never lets a file that can run as a page keep its type", () => {
    for (const m of ["image/svg+xml", "IMAGE/SVG+XML; charset=utf-8", "text/html", "application/xhtml+xml", "text/xml", "application/pdf", "", undefined]) {
      expect(safeMime(m), String(m)).toBe("application/octet-stream");
    }
    expect(mimeOf("/m/a.svg")).toBe("application/octet-stream");
    expect(mimeOf("/m/a.svg", "image/svg+xml")).toBe("application/octet-stream");
    expect(mimeOf("/m/a.html", "text/html")).toBe("application/octet-stream");
  });

  it("keeps the hint for pictures, audio and video", () => {
    expect(mimeOf("/m/a.avif", "image/avif")).toBe("image/avif");
    expect(mimeOf("/m/a", "audio/webm;codecs=opus")).toBe("audio/webm;codecs=opus");
    expect(mimeOf("/m/a.flac", "audio/flac")).toBe("audio/flac");
    expect(mimeOf("/m/a.mkv", "video/x-matroska")).toBe("video/x-matroska");
    expect(mimeOf("/m/a.webm", "audio/webm")).toBe("audio/webm");
    expect(mimeOf("/m/a.png", "text/html")).toBe("image/png");
  });
});
