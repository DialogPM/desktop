// What may be entered as a proxy, checked while it is typed. The core has the last word
// (chat-core proxy.rs), with the same rules.

import type { ProxyInput } from "./types";

export type ProxyProblem = "proxy.badHost" | "proxy.badPort" | "proxy.badUsername";

export interface ProxyDraft {
  enabled: boolean;
  host: string;
  port: string;
  username: string;
  password: string;
}

/** Host name, IPv4 or IPv6 (with or without brackets). "socks5://" in front of it is accepted;
 *  another scheme, a port, a user name or a path is not. */
export function validHost(input: string): boolean {
  let h = input.trim();
  const scheme = /^([^:/]*):\/\//.exec(h);
  if (scheme) {
    if (!/^socks5h?$/i.test(scheme[1])) return false;
    h = h.slice(scheme[0].length).replace(/\/+$/, "");
  }
  const v6 = /^\[(.*)\]$/.exec(h)?.[1] ?? h;
  if (v6.includes(":")) return /^[0-9a-f:.]+$/i.test(v6) && URL.canParse(`http://[${v6}]`);
  if (!h || h.length > 253 || /[\s%[\]/\\?#@<>^|]/.test(h)) return false;
  return URL.canParse(`http://${h}`);
}

/** 1 to 65535, else null. */
export function parsePort(input: string): number | null {
  const s = input.trim();
  const n = /^\d{1,5}$/.test(s) ? Number(s) : 0;
  return n >= 1 && n <= 65535 ? n : null;
}

/** What is wrong with the draft, field by field. */
export function proxyProblems(d: ProxyDraft): { host?: ProxyProblem; port?: ProxyProblem; username?: ProxyProblem } {
  return {
    ...(!validHost(d.host) && { host: "proxy.badHost" as const }),
    ...(parsePort(d.port) === null && { port: "proxy.badPort" as const }),
    ...(d.password && !d.username.trim() && { username: "proxy.badUsername" as const }),
  };
}

/** What goes to the core: an empty password field next to a saved password keeps that one. */
export function proxyInput(d: ProxyDraft, hasPassword: boolean): ProxyInput {
  return {
    enabled: d.enabled,
    host: d.host.trim(),
    port: parsePort(d.port) ?? 0,
    username: d.username.trim(),
    ...((d.password || !hasPassword) && { password: d.password }),
  };
}
