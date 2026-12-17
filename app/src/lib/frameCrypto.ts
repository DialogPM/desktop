// End-to-end encryption of the frames of a large group call (the media server only ever sees
// ciphertext). The work happens in frameCrypto.worker.ts; this side attaches it to senders and
// receivers and hands it the keys from the core (`group_call_key` events).
//
// Two browser APIs can do it: RTCRtpScriptTransform (Safari and the macOS webview, recent
// Chromium) and createEncodedStreams (Chromium, the Windows webview; the peer connection must be
// created with `encodedInsertableStreams`). A webview with neither (WebKitGTK on Linux today)
// cannot take part in large calls: `frameEncryptionSupported()` is false and the app does not
// join them rather than send media the media server could read.

import { base64Bytes, type MediaKind } from "./frameCryptoFormat";
import type { WorkerMessage } from "./frameCrypto.worker";

type Mode = "script" | "streams";

interface EncodedStreams {
  readable: ReadableStream;
  writable: WritableStream;
}

type WithStreams = { createEncodedStreams?: () => EncodedStreams };

declare const RTCRtpScriptTransform: { new (worker: Worker, options?: unknown): unknown } | undefined;

function mode(): Mode | null {
  if (typeof Worker === "undefined" || typeof crypto === "undefined" || !crypto.subtle) return null;
  if (typeof RTCRtpScriptTransform !== "undefined") return "script";
  if (typeof RTCRtpSender !== "undefined" && "createEncodedStreams" in RTCRtpSender.prototype) return "streams";
  return null;
}

/** This webview can encrypt call frames (and so join large calls). */
export function frameEncryptionSupported(): boolean {
  return mode() !== null;
}

export class FrameCrypto {
  private readonly worker: Worker;
  private readonly mode: Mode;

  constructor() {
    const m = mode();
    if (!m) throw new Error("frame encryption is not supported here");
    this.mode = m;
    this.worker = new Worker(new URL("./frameCrypto.worker.ts", import.meta.url), { type: "module", name: "dialog-frame-crypto" });
  }

  /** Extra options of the peer connection (Chromium's encoded streams must be asked for). */
  pcConfig(): RTCConfiguration {
    return this.mode === "streams" ? ({ encodedInsertableStreams: true } as RTCConfiguration) : {};
  }

  private post(m: WorkerMessage, transfer: Transferable[] = []) {
    this.worker.postMessage(m, transfer);
  }

  /** A sender's key (`id`: its stream tag; "self" for ours). */
  setKey(id: string, index: number, materialBase64: string) {
    const material = base64Bytes(materialBase64).buffer;
    this.post({ op: "setKey", id, index, material }, [material]);
  }

  /** From now on our frames go out under this key index. */
  setSendIndex(index: number) {
    this.post({ op: "setSendIndex", index });
  }

  forget(id: string) {
    this.post({ op: "forget", id });
  }

  private attach(target: RTCRtpSender | RTCRtpReceiver, op: "encrypt" | "decrypt", kind: MediaKind, id: string) {
    if (this.mode === "script" && typeof RTCRtpScriptTransform !== "undefined") {
      (target as unknown as { transform: unknown }).transform = new RTCRtpScriptTransform(this.worker, { op, kind, id });
      return;
    }
    const streams = (target as unknown as WithStreams).createEncodedStreams?.();
    if (!streams) throw new Error("no encoded streams");
    this.post({ op, kind, id, readable: streams.readable, writable: streams.writable }, [streams.readable, streams.writable]);
  }

  /** Our frames on this sender are encrypted (attach before any media flows). */
  encrypt(sender: RTCRtpSender, kind: MediaKind) {
    this.attach(sender, "encrypt", kind, "self");
  }

  /** Frames on this receiver are decrypted with the keys of the sender with this tag. */
  decrypt(receiver: RTCRtpReceiver, kind: MediaKind, tag: string) {
    this.attach(receiver, "decrypt", kind, tag);
  }

  close() {
    this.worker.terminate();
  }
}
