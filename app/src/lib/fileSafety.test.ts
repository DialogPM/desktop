import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { isFileDangerous } from "./fileSafety";

describe("files that are asked about before they are saved", () => {
  it("knows programs, disk images, documents with macros and web pages", () => {
    for (const n of ["setup.exe", "a.ISO", "a.img", "a.vhdx", "bill.docm", "a.xlsm", "a.xlsb", "page.html", "logo.svg", "x.mobileconfig", "pc.rdp", "notes.one", "setup.exe. "]) {
      expect(isFileDangerous(n), n).toBe(true);
    }
    for (const n of ["a.pdf", "a.docx", "a.xlsx", "photo.jpg", "film.mkv", "html", "a.exe.txt"]) expect(isFileDangerous(n), n).toBe(false);
    expect(isFileDangerous("invoice\u202efdp.txt")).toBe(true);
  });

  it("has the same list on the phone", () => {
    const list = (path: string, from: string, to: string) => {
      const src = readFileSync(resolve(__dirname, path), "utf8");
      const start = src.indexOf(from);
      expect(start, path).toBeGreaterThan(0);
      const body = src.slice(start, src.indexOf(to, start)).replace(/\/\/.*$/gm, "");
      return [...body.matchAll(/["']([a-z0-9-]+)["']/g)].map((m) => m[1]).sort();
    };
    const desktop = list("fileSafety.ts", "DANGEROUS_EXTENSIONS = new Set([", "]);");
    expect(desktop.length).toBeGreaterThan(100);
    expect(list("../../../mobile/lib/features/conversation/attachments.dart", "_dangerousExtensions = {", "};")).toEqual(desktop);
  });
});
