// End-to-end encryption of call frames for large group calls (through the media server).
//
// The format is libwebrtc's frame cryptor's, which the phones use (flutter_webrtc), so that
// phones and computers understand each other (crates/chat-core/src/engine/sfu_keys.rs has the
// whole design):
//
//   [clear header][AES-128-GCM ciphertext + 16-byte tag][12-byte IV][IV length = 12][key index]
//
// The clear header is 1 byte of an Opus frame, 10 bytes of a VP8 keyframe and 3 of other VP8
// frames (the RTP packetizer and the media server read the frame type and size there); it is
// the additional data of the encryption, so it cannot be changed either. Keys: each sender has
// 32 bytes of key material per index; the AES key is PBKDF2-SHA256(material, salt, 100 000,
// 128 bits) and the ratchet (when someone joins) replaces the material with PBKDF2(material,
// salt, 100 000, 256 bits) at the same index.
//
// Pure functions over WebCrypto, used by the worker (frameCrypto.worker.ts) and the tests.

export const RATCHET_SALT = new TextEncoder().encode("dialog-sfu-e2ee-v1");
export const PBKDF2_ROUNDS = 100_000;
export const IV_LENGTH = 12;
export const KEY_RING = 16;
/** Ratchet steps a receiver tries when a frame does not decrypt with the key it has. */
export const RATCHET_WINDOW = 8;
const TRAILER = IV_LENGTH + 2;
const TAG = 16;

export type MediaKind = "audio" | "video";

/** How many leading bytes of a frame stay in the clear. */
export function clearBytes(kind: MediaKind, keyframe: boolean): number {
  if (kind === "audio") return 1;
  return keyframe ? 10 : 3;
}

function pbkdf2(material: BufferSource): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", material, "PBKDF2", false, ["deriveBits", "deriveKey"]);
}

const params = (): Pbkdf2Params => ({ name: "PBKDF2", salt: RATCHET_SALT, iterations: PBKDF2_ROUNDS, hash: "SHA-256" });

/** The AES-GCM key of a key material. */
export async function deriveKey(material: BufferSource): Promise<CryptoKey> {
  return crypto.subtle.deriveKey(params(), await pbkdf2(material), { name: "AES-GCM", length: 128 }, false, ["encrypt", "decrypt"]);
}

/** The next material of a sender (same index). The same as `sfu_keys::ratchet` in the core. */
export async function ratchetMaterial(material: BufferSource): Promise<ArrayBuffer> {
  return crypto.subtle.deriveBits(params(), await pbkdf2(material), 256);
}

/** Encrypts one frame; `iv` must never repeat under one key (12 random bytes per frame). */
export async function encryptFrame(key: CryptoKey, keyIndex: number, frame: Uint8Array<ArrayBuffer>, clear: number, iv: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  const n = Math.min(clear, frame.byteLength);
  const header = frame.subarray(0, n);
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: header, tagLength: 128 }, key, frame.subarray(n)),
  );
  const out = new Uint8Array(n + sealed.byteLength + TRAILER);
  out.set(header, 0);
  out.set(sealed, n);
  out.set(iv, n + sealed.byteLength);
  out[out.byteLength - 2] = IV_LENGTH;
  out[out.byteLength - 1] = keyIndex & 0xff;
  return out;
}

/** The key index an encrypted frame says it was encrypted with (null: not one of ours). */
export function frameKeyIndex(frame: Uint8Array, clear: number): number | null {
  if (frame.byteLength < clear + TAG + TRAILER || frame[frame.byteLength - 2] !== IV_LENGTH) return null;
  const index = frame[frame.byteLength - 1];
  return index < KEY_RING ? index : null;
}

/** Decrypts one frame; null when it does not decrypt with `key` (wrong key, or tampered). */
export async function decryptFrame(key: CryptoKey, frame: Uint8Array<ArrayBuffer>, clear: number): Promise<Uint8Array | null> {
  if (frameKeyIndex(frame, clear) === null) return null;
  const header = frame.subarray(0, clear);
  const iv = frame.subarray(frame.byteLength - TRAILER, frame.byteLength - 2);
  const sealed = frame.subarray(clear, frame.byteLength - TRAILER);
  try {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv, additionalData: header, tagLength: 128 }, key, sealed));
    const out = new Uint8Array(clear + plain.byteLength);
    out.set(header, 0);
    out.set(plain, clear);
    return out;
  } catch {
    return null;
  }
}

export function base64Bytes(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
