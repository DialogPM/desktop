import { describe, expect, it } from "vitest";
import { parsePort, proxyInput, proxyProblems, validHost, type ProxyDraft } from "./proxyRules";

const draft = (p: Partial<ProxyDraft> = {}): ProxyDraft => ({ enabled: true, host: "proxy.example", port: "1080", username: "", password: "", ...p });

describe("proxy rules", () => {
  it.each(["proxy.example", "localhost", "10.0.0.1", "::1", "[2001:db8::1]", " proxy.example ", "socks5://proxy.example", "SOCKS5H://10.0.0.1/"])("takes the host %s", (h) => {
    expect(validHost(h)).toBe(true);
  });

  it.each(["", " ", "http://proxy.example", "https://10.0.0.1", "socks4://proxy.example", "proxy.example:1080", "user@proxy.example", "proxy.example/path", "a b", "[::1", "1:2", "a%2eb"])(
    "refuses the host '%s'",
    (h) => {
      expect(validHost(h)).toBe(false);
    },
  );

  it("takes ports from 1 to 65535", () => {
    expect(["1", " 1080 ", "65535"].map(parsePort)).toEqual([1, 1080, 65535]);
    for (const p of ["", "0", "65536", "-1", "1.5", "1e3", "99999", "abc"]) expect(parsePort(p)).toBeNull();
  });

  it("says what is wrong", () => {
    expect(proxyProblems(draft())).toEqual({});
    expect(proxyProblems(draft({ host: "http://x", port: "0", password: "p" }))).toEqual({ host: "proxy.badHost", port: "proxy.badPort", username: "proxy.badUsername" });
    expect(proxyProblems(draft({ username: "u", password: "p" }))).toEqual({});
  });

  it("keeps the saved password when the field is left empty", () => {
    expect(proxyInput(draft({ username: "u" }), true)).not.toHaveProperty("password");
    expect(proxyInput(draft({ username: "u" }), false).password).toBe("");
    expect(proxyInput(draft({ username: "u", password: "p " }), true).password).toBe("p ");
  });
});
