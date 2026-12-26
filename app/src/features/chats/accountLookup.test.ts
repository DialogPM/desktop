import { describe, expect, it, vi } from "vitest";
import { accountQueryKind, isAccountQuery } from "./accountLookup";

// Loading the real one starts the interface texts, which need a document.
vi.mock("../../lib/api", () => ({ api: {} }));

describe("account search", () => {
  it("asks the server by itself only for what is surely an account", () => {
    for (const q of ["@ana", " @Ana.Pop ", "4155 5501 2345 6789", "4155550123456789", "+40 722 123 456", "0722123456"]) expect(isAccountQuery(q), q).toBe(true);
  });

  it("keeps a search in one's own chats on this device", () => {
    for (const q of ["ana", "doctor", "salary", "@an", "two words", "4155 5501", "0722", "+40 722", "2026"]) expect(isAccountQuery(q), q).toBe(false);
    // Offered on a click, since it may be a username.
    expect(accountQueryKind("doctor")).toBe("username");
    expect(accountQueryKind("two words")).toBeNull();
  });
});
