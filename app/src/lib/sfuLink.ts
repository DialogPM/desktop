// Our connection to the media server in a large group call (server-sfu/src/sfu.rs has the
// protocol): one peer connection that sends our voice and our video (three simulcast layers)
// and receives one track per voice and per video of the others. Every frame is end-to-end
// encrypted (frameCrypto.ts) before it leaves; what arrives is decrypted with the sender's key.
//
// Joining: our offer goes to the core (`group_call_sfu_join`), which gets an admission token
// and POSTs {token, tag, offer} to {media server}/v1/join; the webview itself never talks HTTP
// to the media server (the desktop's content security policy allows no such connection, and
// the token stays in the core). Afterwards the media server
// offers new tracks on the "sfu" data channel; we answer there. We tell it which videos we show
// and how large (`view`), so that it sends only those, each in the layer the tile needs.

import { FrameCrypto } from "./frameCrypto";

/** Simulcast layers of our camera (the media server picks one per receiver). */
export function sendEncodings(lowData: boolean): RTCRtpEncodingParameters[] {
  return [
    { rid: "q", scaleResolutionDownBy: 4, maxBitrate: lowData ? 100_000 : 150_000 },
    { rid: "h", scaleResolutionDownBy: 2, maxBitrate: lowData ? 300_000 : 500_000 },
    { rid: "f", scaleResolutionDownBy: 1, maxBitrate: 1_200_000, active: !lowData },
  ];
}

/** The `view` message: tile heights (CSS pixels times the screen's pixel ratio) by tag. */
export function viewMessage(tiles: Record<string, number>): string {
  const out: Record<string, number> = {};
  for (const [tag, h] of Object.entries(tiles)) {
    if (h > 0) out[tag] = Math.min(2160, Math.round(h));
  }
  return JSON.stringify({ t: "view", tiles: out });
}

export interface SfuCallbacks {
  /** A track of the sender with this tag arrived (its stream is the sender's). */
  onTrack: (tag: string, track: MediaStreamTrack, stream: MediaStream) => void;
  /** Recent speakers, the dominant one first. */
  onSpeakers: (tags: string[]) => void;
  onState: (state: "connected" | "disconnected" | "failed") => void;
}

export interface SfuOptions {
  /** Hands our SDP offer to the media server (through the core) and returns its answer. */
  join: (offer: string) => Promise<string>;
  servers: RTCIceServer[];
  relay: boolean;
  stream: MediaStream;
  /** Our voice as it goes out (with a voice effect, the processed track). */
  audio: MediaStreamTrack | null;
  video: MediaStreamTrack | null;
  lowData: boolean;
  crypto: FrameCrypto;
  cb: SfuCallbacks;
}

export class SfuLink {
  readonly pc: RTCPeerConnection;
  private readonly dc: RTCDataChannel;
  readonly audio: RTCRtpSender;
  readonly video: RTCRtpSender;
  private lastView = "";
  private closed = false;
  /** Offers of the media server are handled one at a time. */
  private chain: Promise<void> = Promise.resolve();

  private constructor(private readonly o: SfuOptions) {
    this.pc = new RTCPeerConnection({
      iceServers: o.servers,
      iceTransportPolicy: o.relay ? "relay" : "all",
      bundlePolicy: "max-bundle",
      ...o.crypto.pcConfig(),
    });
    this.dc = this.pc.createDataChannel("sfu");
    const audio = this.pc.addTransceiver(o.audio ?? "audio", { direction: "sendonly", streams: [o.stream] });
    const video = this.pc.addTransceiver(o.video ?? "video", { direction: "sendonly", streams: [o.stream], sendEncodings: sendEncodings(o.lowData) });
    // Encryption is in place before anything is negotiated: nothing goes out in the clear.
    o.crypto.encrypt(audio.sender, "audio");
    o.crypto.encrypt(video.sender, "video");
    this.audio = audio.sender;
    this.video = video.sender;
    this.pc.ontrack = (e) => {
      const stream = e.streams[0];
      const tag = stream?.id ?? "";
      const kind = e.track.kind === "video" ? "video" : "audio";
      try {
        o.crypto.decrypt(e.receiver, kind, tag);
      } catch (err) {
        console.warn("sfu: decrypt transform", err);
        return;
      }
      if (stream) o.cb.onTrack(tag, e.track, stream);
    };
    this.pc.onconnectionstatechange = () => {
      const s = this.pc.connectionState;
      if (s === "connected") o.cb.onState("connected");
      else if (s === "disconnected") o.cb.onState("disconnected");
      else if (s === "failed") o.cb.onState("failed");
    };
    this.dc.onmessage = (e) => this.onMessage(e.data);
    this.dc.onopen = () => {
      if (this.lastView) this.dc.send(this.lastView);
    };
  }

  static async connect(o: SfuOptions): Promise<SfuLink> {
    const link = new SfuLink(o);
    try {
      const offer = await link.pc.createOffer();
      await link.pc.setLocalDescription(offer);
      const answer = await o.join(link.pc.localDescription?.sdp ?? offer.sdp ?? "");
      await link.pc.setRemoteDescription({ type: "answer", sdp: answer });
      return link;
    } catch (e) {
      link.close(false);
      throw e;
    }
  }

  private onMessage(raw: unknown) {
    if (typeof raw !== "string" || raw.length > 512 * 1024) return;
    let m: { type?: string; sdp?: string; t?: string; tags?: unknown };
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (m.type === "offer" && typeof m.sdp === "string") {
      const sdp = m.sdp;
      this.chain = this.chain.then(async () => {
        if (this.closed) return;
        try {
          await this.pc.setRemoteDescription({ type: "offer", sdp });
          const answer = await this.pc.createAnswer();
          await this.pc.setLocalDescription(answer);
          this.send(JSON.stringify({ type: "answer", sdp: this.pc.localDescription?.sdp ?? answer.sdp }));
        } catch (e) {
          console.warn("sfu: renegotiation", e);
        }
      });
    } else if (m.t === "speakers" && Array.isArray(m.tags)) {
      this.o.cb.onSpeakers(m.tags.filter((t): t is string => typeof t === "string").slice(0, 8));
    }
  }

  private send(text: string) {
    if (this.dc.readyState === "open") this.dc.send(text);
  }

  /** The videos we show now and how tall (by tag); the others are not sent to us. */
  setView(tiles: Record<string, number>) {
    const msg = viewMessage(tiles);
    if (msg === this.lastView) return;
    this.lastView = msg;
    this.send(msg);
  }

  /** "Use less data": no full layer, lower bitrates. */
  async setLowData(lowData: boolean) {
    const p = this.video.getParameters();
    if (!p.encodings?.length) return;
    const want = sendEncodings(lowData);
    p.encodings = p.encodings.map((e) => ({ ...e, ...(want.find((w) => w.rid === e.rid) ?? {}) }));
    await this.video.setParameters(p).catch((e: unknown) => console.warn("sfu: layers", e));
  }

  close(tell = true) {
    if (this.closed) return;
    this.closed = true;
    if (tell) this.send(JSON.stringify({ t: "leave" }));
    this.pc.ontrack = null;
    this.pc.onconnectionstatechange = null;
    this.dc.onmessage = null;
    // A moment for the goodbye to leave.
    window.setTimeout(() => this.pc.close(), tell ? 200 : 0);
  }
}
