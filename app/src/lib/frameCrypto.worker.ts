// Worker that encrypts our call frames and decrypts the others' (large group calls; format and
// keys in frameCryptoFormat.ts). It receives the frames either through RTCRtpScriptTransform
// (WebKit, recent Chromium) or as streams from createEncodedStreams (older Chromium, WebView2).
//
// Nothing leaves unencrypted: a frame of ours without a key is dropped, never passed on.

import { clearBytes, decryptFrame, deriveKey, encryptFrame, frameKeyIndex, KEY_RING, RATCHET_WINDOW, ratchetMaterial, type MediaKind } from "./frameCryptoFormat";

interface Slot {
  material: ArrayBuffer;
  key: CryptoKey;
}

interface Ring {
  slots: (Slot | undefined)[];
  /** A ratchet is being tried (frames that fail meanwhile are dropped). */
  ratcheting: boolean;
  lastRatchet: number;
}

/** Our own keys are kept under this id; the others' under their stream tag. */
const SELF = "self";
const rings = new Map<string, Ring>();
let sendIndex: number | null = null;

function ring(id: string): Ring {
  let r = rings.get(id);
  if (!r) {
    r = { slots: new Array(KEY_RING).fill(undefined), ratcheting: false, lastRatchet: 0 };
    rings.set(id, r);
  }
  return r;
}

async function setKey(id: string, index: number, material: ArrayBuffer) {
  if (index < 0 || index >= KEY_RING || material.byteLength !== 32) return;
  ring(id).slots[index] = { material, key: await deriveKey(material) };
}

type Frame = RTCEncodedAudioFrame | RTCEncodedVideoFrame;

function isKeyframe(frame: Frame): boolean {
  return (frame as RTCEncodedVideoFrame).type === "key";
}

async function encrypt(frame: Frame, kind: MediaKind, out: TransformStreamDefaultController<Frame>) {
  const data = new Uint8Array(frame.data);
  if (data.byteLength === 0) {
    out.enqueue(frame);
    return;
  }
  const slot = sendIndex === null ? undefined : rings.get(SELF)?.slots[sendIndex];
  if (!slot || sendIndex === null) return;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await encryptFrame(slot.key, sendIndex, data, clearBytes(kind, isKeyframe(frame)), iv);
  frame.data = sealed.buffer as ArrayBuffer;
  out.enqueue(frame);
}

async function decrypt(frame: Frame, kind: MediaKind, id: string, out: TransformStreamDefaultController<Frame>) {
  const data = new Uint8Array(frame.data);
  if (data.byteLength === 0) {
    out.enqueue(frame);
    return;
  }
  const clear = clearBytes(kind, isKeyframe(frame));
  const index = frameKeyIndex(data, clear);
  if (index === null) return;
  const r = rings.get(id);
  const slot = r?.slots[index];
  if (!r || !slot) return;
  const plain = await decryptFrame(slot.key, data, clear);
  if (plain) {
    frame.data = plain.buffer as ArrayBuffer;
    out.enqueue(frame);
    return;
  }
  // Someone joined and the sender moved its key forward: follow it a few steps (at most one
  // attempt per second per sender; frames meanwhile are dropped).
  if (r.ratcheting || Date.now() - r.lastRatchet < 1000) return;
  r.ratcheting = true;
  r.lastRatchet = Date.now();
  try {
    let material = slot.material;
    for (let step = 0; step < RATCHET_WINDOW; step++) {
      material = await ratchetMaterial(material);
      const key = await deriveKey(material);
      const ok = await decryptFrame(key, data, clear);
      if (ok) {
        // Only if no newer key arrived for that index meanwhile.
        if (r.slots[index] === slot) r.slots[index] = { material, key };
        frame.data = ok.buffer as ArrayBuffer;
        out.enqueue(frame);
        return;
      }
    }
  } finally {
    r.ratcheting = false;
  }
}

function pipe(readable: ReadableStream<Frame>, writable: WritableStream<Frame>, op: "encrypt" | "decrypt", kind: MediaKind, id: string) {
  const transform = new TransformStream<Frame, Frame>({
    transform: (frame, out) => (op === "encrypt" ? encrypt(frame, kind, out) : decrypt(frame, kind, id, out)),
  });
  void readable
    .pipeThrough(transform)
    .pipeTo(writable)
    .catch(() => undefined);
}

export type WorkerMessage =
  | { op: "setKey"; id: string; index: number; material: ArrayBuffer }
  | { op: "setSendIndex"; index: number }
  | { op: "forget"; id: string }
  | { op: "encrypt" | "decrypt"; kind: MediaKind; id: string; readable: ReadableStream<Frame>; writable: WritableStream<Frame> };

interface ScopeWithTransform {
  onmessage: ((e: MessageEvent<WorkerMessage>) => void) | null;
  onrtctransform?: ((e: { transformer: { readable: ReadableStream<Frame>; writable: WritableStream<Frame>; options: { op: "encrypt" | "decrypt"; kind: MediaKind; id: string } } }) => void) | null;
}

const scope = self as unknown as ScopeWithTransform;

scope.onmessage = (e) => {
  const m = e.data;
  switch (m.op) {
    case "setKey":
      void setKey(m.id === "self" ? SELF : m.id, m.index, m.material);
      return;
    case "setSendIndex":
      if (m.index >= 0 && m.index < KEY_RING) sendIndex = m.index;
      return;
    case "forget":
      rings.delete(m.id);
      return;
    case "encrypt":
    case "decrypt":
      pipe(m.readable, m.writable, m.op, m.kind, m.id);
  }
};

// RTCRtpScriptTransform delivers its streams here.
scope.onrtctransform = (e) => {
  const { readable, writable, options } = e.transformer;
  pipe(readable, writable, options.op, options.kind, options.id);
};
