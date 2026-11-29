// Recording a conference call on this computer (never on the server).
//
// The webview mixes what the call sounds like (everyone's voice, and ours as the others hear it)
// with Web Audio, and for a video recording draws the participants on a canvas; a MediaRecorder
// encodes that. The encoded data leaves the webview every few seconds (`RecordingSink.append`,
// the core writes each piece to disk encrypted), so nothing of the recording is kept in a blob
// the browser engine could spill to its cache unencrypted.
//
// A recording is sent to the conference's chat as an attachment (at most 100 MB), so it is cut
// in parts: before a part reaches PART_BYTES the encoder is stopped and a new part starts on the
// same mix (a fraction of a second is lost between parts).
//
// What a platform can record depends on its webview (MediaRecorder and the formats it encodes):
// WebView2 on Windows and WKWebView on macOS record audio and video; WebKitGTK on Linux only
// when it was built with the GStreamer encoders; `recordingSupport` says what this one does.

/** A part is closed before it gets larger than this (the attachment limit is 100 MB). */
export const PART_BYTES = 80 * 1024 * 1024;
/** Encoded data is handed over this often. */
export const SLICE_MS = 3_000;
export const VIDEO_BITS = 500_000;
export const AUDIO_BITS = 48_000;
export const CANVAS_W = 1280;
export const CANVAS_H = 720;
export const FPS = 12;

export type RecordingMode = "audio" | "video";

const AUDIO_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
const VIDEO_TYPES = ["video/webm;codecs=vp8,opus", "video/webm;codecs=vp9,opus", "video/webm", "video/mp4"];

type Supports = (mime: string) => boolean;

function nativeSupports(): Supports | null {
  if (typeof MediaRecorder === "undefined" || typeof MediaRecorder.isTypeSupported !== "function") return null;
  return (m) => MediaRecorder.isTypeSupported(m);
}

/** The container this webview records `mode` in, or null when it cannot. */
export function recorderMime(mode: RecordingMode, supports: Supports | null = nativeSupports()): string | null {
  if (!supports) return null;
  return (mode === "video" ? VIDEO_TYPES : AUDIO_TYPES).find((m) => supports(m)) ?? null;
}

export function recordingSupport(supports: Supports | null = nativeSupports()): { audio: boolean; video: boolean } {
  const audio = recorderMime("audio", supports) !== null && typeof AudioContext !== "undefined";
  const canvas = typeof HTMLCanvasElement !== "undefined" && typeof HTMLCanvasElement.prototype.captureStream === "function";
  return { audio, video: audio && canvas && recorderMime("video", supports) !== null };
}

/** Megabytes per minute a recording takes, roughly (what the encoder is asked for). */
export function megabytesPerMinute(mode: RecordingMode): number {
  const bits = AUDIO_BITS + (mode === "video" ? VIDEO_BITS : 0);
  return (bits * 60) / 8 / (1024 * 1024);
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A grid of `count` tiles filling a `width` x `height` frame (rows centered when not full). */
export function tileLayout(count: number, width = CANVAS_W, height = CANVAS_H, gap = 8): Rect[] {
  if (count <= 0) return [];
  const cols = Math.ceil(Math.sqrt(count));
  const rows = Math.ceil(count / cols);
  const w = (width - gap * (cols + 1)) / cols;
  const h = (height - gap * (rows + 1)) / rows;
  const out: Rect[] = [];
  for (let i = 0; i < count; i++) {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? count - cols * (rows - 1) : cols;
    const offset = ((cols - inRow) * (w + gap)) / 2;
    const col = i % cols;
    out.push({ x: gap + offset + col * (w + gap), y: gap + row * (h + gap), w, h });
  }
  return out;
}

/** Where to draw a `sw` x `sh` picture in `r`: cropped to fill it, or whole (a shared screen). */
export function fit(sw: number, sh: number, r: Rect, whole: boolean): { sx: number; sy: number; sw: number; sh: number; dx: number; dy: number; dw: number; dh: number } {
  if (sw <= 0 || sh <= 0) return { sx: 0, sy: 0, sw: 0, sh: 0, dx: r.x, dy: r.y, dw: r.w, dh: r.h };
  const scale = whole ? Math.min(r.w / sw, r.h / sh) : Math.max(r.w / sw, r.h / sh);
  if (whole) {
    const dw = sw * scale;
    const dh = sh * scale;
    return { sx: 0, sy: 0, sw, sh, dx: r.x + (r.w - dw) / 2, dy: r.y + (r.h - dh) / 2, dw, dh };
  }
  const cw = r.w / scale;
  const ch = r.h / scale;
  return { sx: (sw - cw) / 2, sy: (sh - ch) / 2, sw: cw, sh: ch, dx: r.x, dy: r.y, dw: r.w, dh: r.h };
}

/** One participant as the recording sees them. */
export interface RecordingSource {
  key: string;
  name: string;
  /** Their voice (ours: the track the others receive, so a voice effect is recorded too). */
  audio: MediaStreamTrack | null;
  /** Their video when it is on (camera or screen). */
  video: MediaStream | null;
  /** The video is a screen: drawn whole, not cropped. */
  screen: boolean;
}

/** Where the encoded data goes (the core, through `api.recording*`). */
export interface RecordingSink {
  begin(mime: string, video: boolean): Promise<string>;
  append(id: string, data: Blob): Promise<void>;
  finish(id: string, durationMs: number): Promise<void>;
}

/** The part of MediaRecorder this module uses (a fake stands in for it in tests). */
export interface Encoder {
  start(sliceMs: number): void;
  stop(): void;
  state: string;
  ondataavailable: ((e: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: ((e: unknown) => void) | null;
}

/**
 * Writes what an encoder produces to the sink, in order, and starts a new part before the
 * current one gets too large. `newEncoder` makes an encoder on the (unchanged) mix.
 */
export class PartWriter {
  private id: string | null = null;
  private encoder: Encoder | null = null;
  private bytes = 0;
  private partStart = 0;
  private queue: Promise<void> = Promise.resolve();
  private stopping = false;
  private failed = false;
  /** Ids of the parts written so far, in order. */
  readonly parts: string[] = [];
  /** Bytes written in all parts. */
  total = 0;

  constructor(
    private readonly sink: RecordingSink,
    private readonly newEncoder: () => Encoder,
    private readonly mime: string,
    private readonly video: boolean,
    private readonly onError: (e: unknown) => void,
    private readonly partBytes = PART_BYTES,
    private readonly now: () => number = () => Date.now(),
  ) {}

  async start(): Promise<void> {
    await this.openPart();
  }

  private async openPart(): Promise<void> {
    this.id = await this.sink.begin(this.mime, this.video);
    this.parts.push(this.id);
    this.bytes = 0;
    this.partStart = this.now();
    const encoder = this.newEncoder();
    this.encoder = encoder;
    const id = this.id;
    encoder.ondataavailable = (e) => {
      if (!e.data || e.data.size === 0) return;
      this.bytes += e.data.size;
      this.total += e.data.size;
      this.queue = this.queue.then(() => this.sink.append(id, e.data)).catch((err: unknown) => this.fail(err));
      // The next part: this encoder's last piece is still written to the current one.
      if (!this.stopping && this.encoder === encoder && this.bytes >= this.partBytes) void this.rotate();
    };
    encoder.onerror = (e) => this.fail(e);
    encoder.start(SLICE_MS);
  }

  private fail(e: unknown) {
    if (this.failed) return;
    this.failed = true;
    this.onError(e);
  }

  /** Stops the encoder and waits until its last piece is in the sink, then closes the part. */
  private async closePart(): Promise<void> {
    const encoder = this.encoder;
    const id = this.id;
    this.encoder = null;
    this.id = null;
    if (!encoder || !id) return;
    const started = this.partStart;
    await new Promise<void>((resolve) => {
      if (encoder.state === "inactive") return resolve();
      encoder.onstop = () => resolve();
      try {
        encoder.stop();
      } catch {
        resolve();
      }
    });
    await this.queue;
    await this.sink.finish(id, Math.max(0, this.now() - started)).catch((e: unknown) => this.fail(e));
  }

  private async rotate(): Promise<void> {
    await this.closePart();
    if (this.stopping || this.failed) return;
    try {
      await this.openPart();
    } catch (e) {
      this.fail(e);
    }
  }

  async stop(): Promise<string[]> {
    this.stopping = true;
    await this.closePart();
    return this.parts;
  }
}

/** The mix of a call: one audio destination, and for video a canvas the participants are drawn on. */
export class CallMix {
  private readonly ctx: AudioContext;
  private readonly dest: MediaStreamAudioDestinationNode;
  private readonly nodes = new Map<string, { track: MediaStreamTrack; node: MediaStreamAudioSourceNode }>();
  private readonly videos = new Map<string, { stream: MediaStream; el: HTMLVideoElement }>();
  private readonly canvas: HTMLCanvasElement | null;
  private readonly g: CanvasRenderingContext2D | null;
  private sources: RecordingSource[] = [];
  private timer = 0;
  readonly stream: MediaStream;

  constructor(
    readonly mode: RecordingMode,
    private readonly label: string,
  ) {
    this.ctx = new AudioContext();
    void this.ctx.resume().catch(() => undefined);
    this.dest = this.ctx.createMediaStreamDestination();
    // Something always flows into the mix, so the recording has no gaps while nobody speaks.
    const silence = this.ctx.createGain();
    silence.gain.value = 0;
    const osc = this.ctx.createOscillator();
    osc.connect(silence).connect(this.dest);
    osc.start();
    const tracks = [...this.dest.stream.getAudioTracks()];
    if (mode === "video") {
      this.canvas = document.createElement("canvas");
      this.canvas.width = CANVAS_W;
      this.canvas.height = CANVAS_H;
      this.g = this.canvas.getContext("2d");
      tracks.push(...this.canvas.captureStream(FPS).getVideoTracks());
      // A timer, not animation frames: those stop while the window is hidden.
      this.timer = window.setInterval(() => this.draw(), 1000 / FPS);
      this.draw();
    } else {
      this.canvas = null;
      this.g = null;
    }
    this.stream = new MediaStream(tracks);
  }

  /** Brings the mix in line with who is in the call now. */
  sync(sources: RecordingSource[]) {
    this.sources = sources;
    const present = new Set<string>();
    for (const s of sources) {
      present.add(s.key);
      const current = this.nodes.get(s.key);
      if (current && current.track !== s.audio) {
        current.node.disconnect();
        this.nodes.delete(s.key);
      }
      if (s.audio && !this.nodes.has(s.key)) {
        try {
          const node = this.ctx.createMediaStreamSource(new MediaStream([s.audio]));
          node.connect(this.dest);
          this.nodes.set(s.key, { track: s.audio, node });
        } catch (e) {
          console.warn("recording: audio source", e);
        }
      }
      if (this.mode !== "video") continue;
      const v = this.videos.get(s.key);
      if (v && v.stream !== s.video) {
        v.el.srcObject = null;
        this.videos.delete(s.key);
      }
      if (s.video && !this.videos.has(s.key)) {
        const el = document.createElement("video");
        el.muted = true;
        el.playsInline = true;
        el.srcObject = s.video;
        void el.play().catch(() => undefined);
        this.videos.set(s.key, { stream: s.video, el });
      }
    }
    for (const [key, n] of this.nodes) {
      if (!present.has(key)) {
        n.node.disconnect();
        this.nodes.delete(key);
      }
    }
    for (const [key, v] of this.videos) {
      if (!present.has(key)) {
        v.el.srcObject = null;
        this.videos.delete(key);
      }
    }
  }

  private draw() {
    const g = this.g;
    if (!g) return;
    g.fillStyle = "#111418";
    g.fillRect(0, 0, CANVAS_W, CANVAS_H);
    // Shared screens first, as on the call screen.
    const list = [...this.sources].sort((a, b) => Number(b.screen && !!b.video) - Number(a.screen && !!a.video));
    const rects = tileLayout(list.length);
    list.forEach((s, i) => {
      const r = rects[i]!;
      g.fillStyle = "#1d2229";
      g.fillRect(r.x, r.y, r.w, r.h);
      const el = this.videos.get(s.key)?.el;
      if (el && el.videoWidth > 0 && el.readyState >= 2) {
        const f = fit(el.videoWidth, el.videoHeight, r, s.screen);
        try {
          g.drawImage(el, f.sx, f.sy, f.sw, f.sh, f.dx, f.dy, f.dw, f.dh);
        } catch {
          // A frame that is not ready is skipped.
        }
      } else {
        g.fillStyle = "#2c333d";
        const radius = Math.min(r.w, r.h) / 5;
        g.beginPath();
        g.arc(r.x + r.w / 2, r.y + r.h / 2 - 10, radius, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = "#e8ebef";
        g.font = `600 ${Math.round(radius)}px system-ui, sans-serif`;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText([...s.name.trim()][0]?.toUpperCase() ?? "?", r.x + r.w / 2, r.y + r.h / 2 - 10);
      }
      g.font = "500 18px system-ui, sans-serif";
      g.textAlign = "left";
      g.textBaseline = "alphabetic";
      const text = s.name.length > 28 ? `${s.name.slice(0, 27)}…` : s.name;
      const tw = g.measureText(text).width;
      g.fillStyle = "rgba(0,0,0,0.55)";
      g.fillRect(r.x + 8, r.y + r.h - 34, tw + 16, 26);
      g.fillStyle = "#ffffff";
      g.fillText(text, r.x + 16, r.y + r.h - 15);
    });
    // The recording says what it is and when it was made.
    g.font = "500 15px system-ui, sans-serif";
    g.textAlign = "right";
    g.textBaseline = "alphabetic";
    g.fillStyle = "rgba(255,255,255,0.7)";
    g.fillText(`${this.label} · ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`, CANVAS_W - 14, CANVAS_H - 12);
  }

  encoder(mime: string): Encoder {
    const opts: MediaRecorderOptions = { mimeType: mime, audioBitsPerSecond: AUDIO_BITS };
    if (this.mode === "video") opts.videoBitsPerSecond = VIDEO_BITS;
    return new MediaRecorder(this.stream, opts) as unknown as Encoder;
  }

  close() {
    window.clearInterval(this.timer);
    for (const n of this.nodes.values()) n.node.disconnect();
    this.nodes.clear();
    for (const v of this.videos.values()) v.el.srcObject = null;
    this.videos.clear();
    this.stream.getTracks().forEach((t) => t.stop());
    void this.ctx.close().catch(() => undefined);
  }
}
