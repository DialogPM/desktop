// Group invite links in their three forms (chat-core engine/invites.rs):
// https://dialog.pm/join/#<secret> (what admins share on the official server; the secret is in
// the fragment, which never reaches the website), dialog://join/<secret> (what that page hands
// to the installed app) and chatapp://join/<secret> (other servers, and older versions).

const SECRET = "[A-Za-z0-9_-]{22}(?![A-Za-z0-9_-])";
const SOURCE = `(?:chatapp://join/|dialog://join/|https://dialog\\.pm/join/#)${SECRET}`;

/** An invite link inside some text (links in messages, pasted text). */
export const INVITE_LINK_RE = new RegExp(SOURCE);
/** Every invite link in a text. */
export const INVITE_LINKS_RE = new RegExp(SOURCE, "g");
const WHOLE = new RegExp(`^${SOURCE}$`);

/** Whether `href` is an invite link and nothing else. */
export function isInviteLink(href: string): boolean {
  return WHOLE.test(href);
}

/** Whether the link is one of the web forms, which name a group of the official server only. */
export function isWebInviteLink(href: string): boolean {
  return isInviteLink(href) && !href.startsWith("chatapp://");
}

/** A public group's name as typed ("@name"), or null. */
export function publicGroupName(text: string): string | null {
  const m = /^@([a-z][a-z0-9_.]{2,31})$/i.exec(text.trim());
  return m && !m[1].includes("..") ? m[1].toLowerCase() : null;
}
