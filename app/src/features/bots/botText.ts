// Text rules of bots, kept apart from the components so they can be tested without a DOM.

import type { BotCommand } from "../../lib/types";

/** The name a bot's address must have: a username that ends in "bot". */
export const looksLikeBotName = (name: string) => /^[a-z][a-z0-9_.]{1,28}bot$/.test(name);

/** The command being typed: "/" at the very start, up to the first space. */
export function commandQuery(text: string): string | null {
  const m = /^\/([a-z0-9_]*)$/i.exec(text);
  return m ? m[1].toLowerCase() : null;
}

export function matchingCommands(commands: BotCommand[], query: string | null): BotCommand[] {
  if (query === null) return [];
  return commands.filter((c) => c.command.startsWith(query));
}

/** Address part typed by the user -> the bot's username ("alerte server" -> "alerte_server_bot"). */
export function botSlug(input: string): string {
  return input
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[_0-9]+|_+$/g, "")
    .replace(/_?bot$/, "")
    .slice(0, 28);
}

export type Lang = "curl" | "js" | "py";

/** One word of a POSIX shell command: nothing in single quotes is special but the quote itself. */
const shellQuote = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

/** The server's address, or a placeholder when it is not a plain web address. */
function apiBase(base: string): string {
  try {
    const u = new URL(base);
    if (/^https?:$/.test(u.protocol) && !u.username && !u.password) return `${u.origin}${u.pathname}`.replace(/\/+$/, "");
  } catch {
    /* not an address */
  }
  return "https://<SERVER>";
}

/**
 * A program that sends a message as the bot, to be copied and run by its owner. The token and
 * the chat id come from the server: one that does not look like one is left out, and every
 * value is quoted for the language it goes into.
 */
export function snippet(lang: Lang, base: string, token: string | null, chat: string | null, text: string): string {
  const id = (v: string | null, placeholder: string) => (v && /^[A-Za-z0-9:_-]{1,200}$/.test(v) ? v : placeholder);
  const url = `${apiBase(base)}/bot/${id(token, "<TOKEN>")}/sendMessage`;
  const to = id(chat, "<CHAT_ID>");
  if (lang === "curl") return `curl ${shellQuote(url)} \\\n  -d ${shellQuote(`chat_id=${to}`)} \\\n  --data-urlencode ${shellQuote(`text=${text}`)}`;
  // A JSON string is also a string of JavaScript and of Python.
  const q = JSON.stringify;
  if (lang === "js")
    return `await fetch(${q(url)}, {\n  method: "POST",\n  headers: { "Content-Type": "application/json" },\n  body: JSON.stringify({ chat_id: ${q(to)}, text: ${q(text)} })\n});`;
  return `import requests\n\nrequests.post(\n    ${q(url)},\n    json={"chat_id": ${q(to)}, "text": ${q(text)}},\n)`;
}
