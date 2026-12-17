// Checks on remote call signals before they reach WebRTC. Mirrors
// crates/chat-core/src/engine/call_checks.rs (the core already drops what fails these; this is
// the second line of defense): at most one audio and one video section over UDP/TLS/RTP/SAVPF,
// no data channels, a single SHA-256 DTLS fingerprint, a=setup present, ≤16 KB; ICE candidates
// capped and reduced to the fields WebRTC needs. Codec lines (VP8, VP9, H.264, AV1, H.265 and
// their fmtp) pass as long as the size and line limits hold (lib/callVideo.ts orders them).

export const MAX_SDP_BYTES = 16 * 1024;
const MAX_SDP_LINE = 2048;
const MAX_SDP_CANDIDATES = 50;
/** Remote ICE candidates accepted per call. */
export const MAX_REMOTE_ICE = 50;
const MAX_CANDIDATE_BYTES = 512;
const MAX_SDP_MID = 32;
const MAX_UFRAG = 256;
const MAX_M_LINES = 2;
const PROTO = "UDP/TLS/RTP/SAVPF";
/** The one section of a direct file transfer (store/transfers.ts): a data channel. */
const DATA_PROTO = "UDP/DTLS/SCTP";
const ICE_OPTIONS = new Set(["trickle", "renomination", "ice2"]);
const SETUP = new Set(["actpass", "active", "passive"]);

interface Section {
  fingerprints: string[];
  setup: boolean;
}

function byteLength(s: string): number {
  return new TextEncoder().encode(s).length;
}

function sha256Fingerprint(v: string): string | null {
  const i = v.indexOf(" ");
  if (i < 0 || v.slice(0, i).toLowerCase() !== "sha-256") return null;
  const value = v.slice(i + 1).trim();
  const bytes = value.split(":");
  if (bytes.length !== 32 || !bytes.every((b) => /^[0-9a-fA-F]{2}$/.test(b))) return null;
  return value.toUpperCase();
}

/** Whether a remote session description is one our clients would produce for a call. */
export function validSdp(sdp: string): boolean {
  return checkSdp(sdp, false);
}

/** The same for a direct file transfer: a single data channel section and no media. */
export function validDataSdp(sdp: string): boolean {
  return checkSdp(sdp, true);
}

/** Whether an ICE candidate line goes through a relay (a file transfer never does). */
export function isRelayCandidate(candidate: string): boolean {
  const t = candidate.split(" ");
  const i = t.indexOf("typ");
  return i < 0 || t[i + 1] === "relay";
}

function checkSdp(sdp: string, data: boolean): boolean {
  if (!sdp || byteLength(sdp) > MAX_SDP_BYTES) return false;
  const session: Section = { fingerprints: [], setup: false };
  const media: Section[] = [];
  let audio = 0;
  let video = 0;
  let candidates = 0;
  let first = true;
  for (const raw of sdp.split("\n")) {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line) continue;
    if (line.length > MAX_SDP_LINE || !/^[a-z]=/.test(line) || line.includes("\r")) return false;
    if (first) {
      if (line !== "v=0") return false;
      first = false;
      continue;
    }
    const type = line[0];
    const value = line.slice(2);
    if (type === "m") {
      const parts = value.split(" ");
      const port = Number(parts[1]);
      if (parts.length < 4 || !/^\d+$/.test(parts[1]) || port > 65535) return false;
      if (data) {
        if (parts[0] !== "application" || parts[2] !== DATA_PROTO || parts[3] !== "webrtc-datachannel" || media.length > 0) return false;
      } else if (parts[2] !== PROTO) return false;
      else if (parts[0] === "audio") audio++;
      else if (parts[0] === "video") video++;
      else return false;
      if (audio > 1 || video > 1) return false;
      media.push({ fingerprints: [], setup: false });
      continue;
    }
    if (type !== "a") continue;
    const colon = value.indexOf(":");
    const attr = colon < 0 ? value : value.slice(0, colon);
    const arg = colon < 0 ? "" : value.slice(colon + 1);
    const section = media[media.length - 1] ?? session;
    switch (attr) {
      case "fingerprint": {
        const fp = sha256Fingerprint(arg);
        if (!fp) return false;
        section.fingerprints.push(fp);
        break;
      }
      case "setup":
        if (!SETUP.has(arg)) return false;
        section.setup = true;
        break;
      case "ice-options":
        if (!arg.split(" ").every((t) => !t || ICE_OPTIONS.has(t))) return false;
        break;
      case "candidate":
        if (++candidates > MAX_SDP_CANDIDATES) return false;
        break;
      case "sctp-port":
        if (!data || !/^\d+$/.test(arg) || Number(arg) > 65535) return false;
        break;
      case "sctpmap":
        return false;
    }
  }
  if (first || media.length === 0 || media.length > MAX_M_LINES || session.fingerprints.length > 1) return false;
  let fingerprint: string | undefined = session.fingerprints[0];
  for (const m of media) {
    if (m.fingerprints.length > 1 || (!m.setup && !session.setup)) return false;
    const fp = m.fingerprints[0];
    if (fp === undefined && fingerprint === undefined) return false;
    if (fp !== undefined) {
      if (fingerprint !== undefined && fp !== fingerprint) return false;
      fingerprint = fp;
    }
  }
  return true;
}

/** One remote ICE candidate reduced to the RTCIceCandidateInit fields, or null if malformed. */
export function cleanCandidate(c: unknown): RTCIceCandidateInit | null {
  if (!c || typeof c !== "object") return null;
  const o = c as Record<string, unknown>;
  const candidate = o.candidate;
  if (
    typeof candidate !== "string" ||
    !candidate.startsWith("candidate:") ||
    byteLength(candidate) >= MAX_CANDIDATE_BYTES ||
    /[\r\n]/.test(candidate)
  ) {
    return null;
  }
  const out: RTCIceCandidateInit = { candidate };
  if (o.sdpMid != null) {
    if (typeof o.sdpMid !== "string" || o.sdpMid.length > MAX_SDP_MID || /[\r\n]/.test(o.sdpMid)) return null;
    out.sdpMid = o.sdpMid;
  }
  if (o.sdpMLineIndex != null) {
    const i = o.sdpMLineIndex;
    if (typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= MAX_M_LINES) return null;
    out.sdpMLineIndex = i;
  }
  if (o.usernameFragment != null) {
    if (typeof o.usernameFragment !== "string" || o.usernameFragment.length > MAX_UFRAG) return null;
    out.usernameFragment = o.usernameFragment;
  }
  return out;
}

// --- reactions in a call -------------------------------------------------------------------

/** Longest reaction accepted (crates/chat-core/src/sanitize.rs MAX_REACTION_BYTES). */
const MAX_REACTION_BYTES = 32;

function isEmojiBase(c: number): boolean {
  return (
    [0xa9, 0xae, 0x203c, 0x2049, 0x2122, 0x2139, 0x3030, 0x303d, 0x3297, 0x3299, 0x2934, 0x2935].includes(c) ||
    (c >= 0x2194 && c <= 0x21aa) ||
    (c >= 0x231a && c <= 0x23ff) ||
    c === 0x24c2 ||
    (c >= 0x25a0 && c <= 0x25ff) ||
    (c >= 0x2600 && c <= 0x27bf) ||
    (c >= 0x2b00 && c <= 0x2bff) ||
    (c >= 0x1f000 && c <= 0x1f1e5) ||
    (c >= 0x1f200 && c <= 0x1faff)
  );
}

const isRegional = (c: number) => c >= 0x1f1e6 && c <= 0x1f1ff;

/** Whether `s` is exactly one emoji, by the core's rule (sanitize.rs `is_single_emoji`): a
 *  ZWJ sequence, a flag, a keycap, with skin tone / variation selector / tag sequence. */
export function isSingleEmoji(s: string): boolean {
  if (s.length === 0 || byteLength(s) > MAX_REACTION_BYTES) return false;
  const cps = [...s].map((c) => c.codePointAt(0)!);
  if (cps.some(isRegional)) return cps.length === 2 && cps.every(isRegional);
  const first = cps[0];
  if ((first >= 0x30 && first <= 0x39) || first === 0x23 || first === 0x2a) {
    return (cps.length === 2 && cps[1] === 0x20e3) || (cps.length === 3 && cps[1] === 0xfe0f && cps[2] === 0x20e3);
  }
  return s.split("‍").every((part) => {
    const p = [...part].map((c) => c.codePointAt(0)!);
    if (p.length === 0 || !isEmojiBase(p[0])) return false;
    let tags = false;
    for (const c of p.slice(1)) {
      if (!tags && (c === 0xfe0e || c === 0xfe0f || c === 0x20e3 || (c >= 0x1f3fb && c <= 0x1f3ff))) continue;
      if (c >= 0xe0020 && c <= 0xe007e) tags = true;
      else if (c === 0xe007f && tags) tags = false;
      else return false;
    }
    return !tags;
  });
}

/** The emoji of a reaction signal (`{emoji}`), or null when it is not exactly one emoji. */
export function cleanReaction(data: Record<string, unknown> | null | undefined): string | null {
  const e = data?.emoji;
  return typeof e === "string" && isSingleEmoji(e) ? e : null;
}
