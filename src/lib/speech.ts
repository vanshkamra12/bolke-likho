// Speech recognition engines behind one small interface, so the engine can be
// swapped (Chrome built-in today; Sarvam or an offline model later).

export interface Heard {
  text: string;
  confidence: number; // 0 means "unknown" (Chrome often reports 0)
  // "unavailable": the on-device model is not installed or cannot run.
  // "service": Sarvam itself failed (key, rate limit, its server), not the internet.
  error?: "network" | "not-allowed" | "no-speech" | "unavailable" | "service" | "other";
}

export interface Engine {
  readonly name: string;
  /** Start listening. Resolves once the microphone is actually live. */
  start(): Promise<void>;
  /** Stop listening and return what was heard. `audio` is this hold's recording. */
  stop(audio: Blob | null): Promise<Heard>;
  abort(): void;
}

// ---- Chrome / Edge Web Speech API --------------------------------------------

/** Some engines never fire audiostart; after onstart, wait this long before beeping "mic live". */
const AUDIOSTART_FALLBACK_MS = 400;
/** Beep anyway if the recogniser has not started by then, so she is never left waiting. */
const START_TIMEOUT_MS = 2000;
/** After the key is released, wait this long for the final result, then use what was heard. */
const FINAL_RESULT_TIMEOUT_MS = 2000;
/** Restarts allowed in one hold. Enough for minutes of thinking pauses; stops a tight loop if Chrome keeps ending at once. */
const MAX_RESTARTS = 50;

type SR = any; // the Web Speech API has no bundled TypeScript types

export function webSpeechSupported(): boolean {
  const w = window as any;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/**
 * Which browser is this, and does its Web Speech recognition really work for hi-IN?
 * Brave, Opera, Vivaldi and plain Chromium expose webkitSpeechRecognition but it
 * fails (usually with a 'network' error) because they lack Google's speech service.
 */
export function detectBrowser(): { name: string; supported: boolean } {
  const nav = navigator as any;
  const ua = navigator.userAgent;
  const brands: string[] = (nav.userAgentData?.brands ?? []).map((b: any) => String(b.brand));
  if (nav.brave) return { name: "Brave", supported: false };
  if (brands.includes("Microsoft Edge") || /Edg\//.test(ua)) return { name: "Microsoft Edge", supported: true };
  if (brands.includes("Opera") || /OPR\//.test(ua)) return { name: "Opera", supported: false };
  if (/Vivaldi|YaBrowser|SamsungBrowser/.test(ua)) return { name: "this Chromium-based browser", supported: false };
  if (/Firefox\//.test(ua)) return { name: "Firefox", supported: false };
  // Headless Google Chrome (automated tests) reports only a "Chromium" brand.
  if (brands.includes("Google Chrome") || /HeadlessChrome\//.test(ua)) return { name: "Google Chrome", supported: true };
  if (/Chrome\//.test(ua)) {
    const chromiumOnly = brands.length > 0 || /Chromium\//.test(ua);
    return chromiumOnly ? { name: "Chromium", supported: false } : { name: "Google Chrome", supported: true };
  }
  if (/Safari\//.test(ua)) return { name: "Safari", supported: false };
  return { name: "this browser", supported: false };
}

/** What Chrome says about its on-device Hindi model for this site. */
export type LocalStatus = "available" | "downloadable" | "downloading" | "unavailable" | "unsupported";

function recognitionClass(): any {
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition;
}

/**
 * Chrome's on-device Hindi model status. Chrome reports "downloadable" to a site
 * until that site has called install(), even when the model is already there.
 */
export async function localHindiStatus(): Promise<LocalStatus> {
  const R = recognitionClass();
  if (typeof R?.available !== "function") return "unsupported";
  try {
    return (await R.available({ langs: ["hi-IN"], processLocally: true })) as LocalStatus;
  } catch {
    return "unsupported";
  }
}

/**
 * Install (or, if it is already there, just unlock for this site) Chrome's
 * on-device Hindi model. Needs a user gesture (a click or key press) when a
 * download has to start. Resolves true when it is ready.
 */
export async function installLocalHindi(): Promise<boolean> {
  const R = recognitionClass();
  if (typeof R?.install !== "function") return false;
  try {
    return Boolean(await R.install({ langs: ["hi-IN"], processLocally: true }));
  } catch {
    return false;
  }
}

export class WebSpeechEngine implements Engine {
  readonly name: string;
  /** true: Chrome's on-device model only (processLocally); false: Chrome's default. */
  readonly local: boolean;
  constructor(opts: { local?: boolean } = {}) {
    this.local = Boolean(opts.local);
    this.name = this.local ? "Chrome on-device" : "Chrome online";
  }
  /** Replaying a recorded clip instead of the microphone (see recogniseClip). */
  private track: MediaStreamTrack | undefined;
  private rec: SR | null = null;
  private holding = false;
  /** True between start() and onend of the current instance. */
  private active = false;
  /** Text from earlier recognition sessions within this hold (Chrome ends and we restart). */
  private committed: string[] = [];
  private committedConf: number[] = [];
  /** The current session, rebuilt from the full results list on every event. */
  private sessionFinal = "";
  private sessionInterim = "";
  private sessionConf: number[] = [];
  private sessionFinalCount = 0;
  private restarts = 0;
  private error: Heard["error"];
  private ended: (() => void) | null = null;

  private create(): SR {
    const w = window as any;
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    const rec: SR = new Ctor();
    if (this.local) rec.processLocally = true;
    rec.lang = "hi-IN";
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    // Every handler first checks that `rec` is still the current instance. Chrome
    // aborts an older session when a newer one starts, and that older instance then
    // fires late onresult/onend events. Without this guard its words would leak into
    // the next hold, and its onend could call start() again and abort the new one.
    rec.onresult = (e: any) => {
      if (this.rec !== rec) return;
      // e.results is the complete list for this session. Rebuilding from it on each
      // event (instead of appending from e.resultIndex) is idempotent, so a final
      // result that Chrome delivers twice can never be written twice.
      const finals: string[] = [];
      const interim: string[] = [];
      const conf: number[] = [];
      for (let i = 0; i < e.results.length; i++) {
        const r = e.results[i];
        const t = String(r[0]?.transcript ?? "").trim();
        if (!t) continue;
        if (r.isFinal) {
          finals.push(t);
          conf.push(r[0].confidence ?? 0);
        } else {
          interim.push(t);
        }
      }
      const newFinal = finals.length > this.sessionFinalCount;
      this.sessionFinalCount = finals.length;
      this.sessionFinal = finals.join(" ");
      this.sessionInterim = interim.join(" ");
      this.sessionConf = conf;
      this.onInterim?.(this.currentText());
      if (newFinal) this.onFinal?.();
    };
    rec.onerror = (e: any) => {
      if (this.rec !== rec) return;
      // 'no-speech' (about 8 s of silence while she thinks with Space held) and
      // 'aborted' are not fatal: onend restarts while the key is held. Only errors
      // that a restart cannot fix stop listening.
      const map: Record<string, Heard["error"]> = {
        network: "network",
        "not-allowed": "not-allowed",
        "service-not-allowed": this.local ? "unavailable" : "not-allowed",
        "language-not-supported": "unavailable",
        "no-speech": undefined,
        aborted: undefined,
      };
      if (e.error === "no-speech" && !this.holding) this.error = "no-speech";
      // Replaying a clip and another recogniser started (her own listen): stop, do
      // not restart, or the two would keep aborting each other.
      else if (e.error === "aborted" && this.track) this.error = "other";
      else this.error = e.error in map ? map[e.error] : "other";
      // A fatal error: do not wait for onend. Chrome's on-device mode can fail with
      // language-not-supported and then never send it, which would leave this
      // listen hanging.
      if (this.error && this.error !== "no-speech") {
        this.active = false;
        this.commitSession();
        this.ended?.();
      }
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.active = false;
      // Keep what this session heard. An interim that Chrome never finalised still
      // counts: she said it.
      this.commitSession();
      // Chrome ends continuous recognition after a pause or ~60 s; restart while the
      // key is still held.
      if (this.holding && !this.error && this.restarts < MAX_RESTARTS) {
        this.restarts++;
        try {
          if (this.track) rec.start(this.track);
          else rec.start();
          this.active = true;
          return;
        } catch {
          /* fall through and finish */
        }
      }
      this.ended?.();
    };
    return rec;
  }

  /** Optional live-transcript callback for the screen. */
  onInterim?: (text: string) => void;
  /** Called when Chrome finalises a new phrase (she paused); a command ends soon after. */
  onFinal?: () => void;

  private commitSession() {
    const t = [this.sessionFinal, this.sessionInterim].filter(Boolean).join(" ").trim();
    if (t) this.committed.push(t);
    this.committedConf.push(...this.sessionConf);
    this.sessionFinal = "";
    this.sessionInterim = "";
    this.sessionConf = [];
    this.sessionFinalCount = 0;
  }

  private currentText() {
    return [...this.committed, this.sessionFinal, this.sessionInterim].filter(Boolean).join(" ").trim();
  }

  private detach() {
    const old = this.rec;
    const wasActive = this.active;
    this.rec = null; // its late events are now ignored (see the guard in create())
    this.active = false;
    if (old && wasActive) {
      try {
        old.abort();
      } catch {
        /* already ended */
      }
    }
  }

  start(track?: MediaStreamTrack): Promise<void> {
    this.track = track;
    this.detach(); // a previous hold's instance may still be ending
    this.committed = [];
    this.committedConf = [];
    this.sessionFinal = "";
    this.sessionInterim = "";
    this.sessionConf = [];
    this.sessionFinalCount = 0;
    this.restarts = 0;
    this.error = undefined;
    this.holding = true;
    const rec = this.create();
    this.rec = rec;
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      // Resolve (and so beep "mic live") on audiostart: that is when Chrome is really
      // capturing. Words spoken before the beep can be lost, so the beep must not
      // come early. onstart is only a fallback for engines that skip audiostart, and
      // errors resolve at once so the controller is never left waiting.
      rec.onaudiostart = finish;
      rec.onstart = () => setTimeout(finish, AUDIOSTART_FALLBACK_MS);
      const prevError = rec.onerror;
      rec.onerror = (e: any) => {
        prevError(e);
        finish();
      };
      setTimeout(finish, START_TIMEOUT_MS);
      try {
        if (track) rec.start(track);
        else rec.start();
        this.active = true;
      } catch {
        finish();
      }
    });
  }

  stop(): Promise<Heard> {
    this.holding = false;
    const rec = this.rec;
    if (!rec) return Promise.resolve({ text: "", confidence: 0 });
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        this.ended = null;
        if (this.active) this.commitSession(); // timed out: use what we have
        const text = this.currentText();
        const known = [...this.committedConf, ...this.sessionConf].filter((c) => c > 0);
        const confidence = known.length ? Math.min(...known) : 0;
        resolve({ text, confidence, error: text ? undefined : (this.error ?? "no-speech") });
        this.detach();
      };
      // Already ended (e.g. after a network error): stop() would not fire onend
      // again, so do not wait for it.
      if (!this.active) return finish();
      this.ended = finish;
      setTimeout(finish, FINAL_RESULT_TIMEOUT_MS);
      try {
        rec.stop();
      } catch {
        finish();
      }
    });
  }

  abort() {
    this.holding = false;
    this.ended = null;
    this.detach();
  }
}

/**
 * Recognise a recorded clip with a fresh recogniser: the clip is played (silently,
 * in real time) into Chrome as an audio track (Chrome 135+). Used to retry a
 * listen that gave no text with the other engine.
 */
export async function recogniseClip(blob: Blob, local: boolean): Promise<Heard> {
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    return await replayBuffer(ctx, buf, local);
  } catch {
    return { text: "", confidence: 0, error: "other" };
  } finally {
    void ctx?.close().catch(() => {});
  }
}

/** Play a buffer (silently, in real time) into a fresh recogniser and return what it heard. */
async function replayBuffer(ctx: AudioContext, buf: AudioBuffer, local: boolean): Promise<Heard> {
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const dest = ctx.createMediaStreamDestination();
  src.connect(dest);
  const engine = new WebSpeechEngine({ local });
  await engine.start(dest.stream.getAudioTracks()[0]);
  const played = new Promise<void>((r) => {
    src.onended = () => r();
    setTimeout(r, buf.duration * 1000 + 1000);
  });
  src.start();
  await played;
  await new Promise((r) => setTimeout(r, 400)); // let the last words finalise
  return await engine.stop();
}

/**
 * Can this laptop really reach the internet? The browser's online event only
 * means a network interface is up. A no-cors request resolves (with an opaque
 * response) only if a server answered. Tests replace it with window.__bolkeProbe.
 */
export async function internetReachable(): Promise<boolean> {
  const hook = (globalThis as { __bolkeProbe?: () => Promise<unknown> }).__bolkeProbe;
  try {
    if (hook) await hook();
    else
      await fetch("https://www.google.com/generate_204", { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(2500) });
    return true;
  } catch {
    return false;
  }
}

/**
 * Does explicit on-device recognition (processLocally) work on this page? A short
 * silent recognition: without the model Chrome fails at once with
 * language-not-supported. Nothing is downloaded. Used when available() says
 * "downloadable", which Chrome also reports for an installed model until this
 * site calls install().
 */
export async function localEngineWorks(): Promise<boolean> {
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
    const buf = ctx.createBuffer(1, Math.round(ctx.sampleRate * 1.0), ctx.sampleRate);
    const heard = await replayBuffer(ctx, buf, true);
    return !heard.error || heard.error === "no-speech";
  } catch {
    return false;
  } finally {
    void ctx?.close().catch(() => {});
  }
}

/**
 * A short silent recognition with Chrome's online engine: a network error means
 * its speech service is not reachable yet, even if the internet is.
 */
export async function speechServiceReady(): Promise<boolean> {
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
    const buf = ctx.createBuffer(1, Math.round(ctx.sampleRate * 1.2), ctx.sampleRate); // 1.2 s of silence
    const heard = await replayBuffer(ctx, buf, false);
    return !heard.error || heard.error === "no-speech";
  } catch {
    return false;
  } finally {
    void ctx?.close().catch(() => {});
  }
}

export type ChromeMode = "online" | "offline";

/**
 * Chrome recognition with the mode chosen by the app, not by Chrome: "offline"
 * forces the on-device model (processLocally); "online" is Chrome's default.
 * Each switch builds a fresh recogniser.
 */
export class ChromeEngine implements Engine {
  mode: ChromeMode = "online";
  /** On-device Hindi status for this site; offline mode needs "available". */
  localStatus: LocalStatus = "unsupported";
  onInterim?: (text: string) => void;
  onFinal?: () => void;
  private inner: WebSpeechEngine;

  constructor() {
    this.inner = this.fresh("online");
  }

  get name() {
    return this.inner.name;
  }

  get localReady() {
    return this.localStatus === "available";
  }

  private fresh(mode: ChromeMode): WebSpeechEngine {
    const e = new WebSpeechEngine({ local: mode === "offline" });
    e.onInterim = (t) => this.onInterim?.(t);
    e.onFinal = () => this.onFinal?.();
    return e;
  }

  /** Use `mode` from the next listen on, with a fresh recogniser. */
  setMode(mode: ChromeMode) {
    this.inner.abort();
    this.mode = mode;
    this.inner = this.fresh(mode);
  }

  start() {
    return this.inner.start();
  }

  stop() {
    return this.inner.stop();
  }

  abort() {
    this.inner.abort();
  }

  /** Retry a recorded clip with a fresh recogniser in `mode`. */
  recogniseClip(blob: Blob, mode: ChromeMode): Promise<Heard> {
    return recogniseClip(blob, mode === "offline");
  }
}

// ---- Sarvam AI (optional, needs SARVAM_API_KEY on the server) -----------------

/** A clip smaller than this (about a quarter second of opus) holds no speech; skip the request. */
export const MIN_CLIP_BYTES = 2000;

/**
 * Why a Sarvam request gave no transcript. "no-internet": the server could not reach
 * Sarvam (or the laptop is offline); "server": this page's server did not answer;
 * "key-rejected": Sarvam refused the key; "no-key": the server has none;
 * "sarvam-error": Sarvam answered with another error (`status`).
 */
export type SarvamFailure = "no-internet" | "server" | "key-rejected" | "no-key" | "sarvam-error";

export type SarvamResult = { ok: true; text: string } | { ok: false; why: SarvamFailure; status?: number };

/**
 * One clip through the server's /api/stt (saaras:v4 verbatim): the exam and the setup
 * test share it. Never with key terms: biasing made Sarvam write a listed word
 * ("फोटोसिंथेसिस") for unclear speech she never said. Key terms only drive the
 * "did you mean…?" question, which always asks her. (The bench sends its own.)
 */
export async function sarvamTranscribe(audio: Blob): Promise<SarvamResult> {
  let res: Response;
  try {
    res = await fetch("/api/stt", {
      method: "POST",
      headers: {
        "Content-Type": audio.type || "audio/webm",
        // Word for word: never Sarvam's normalised or translated text in an exam script.
        "X-Sarvam-Mode": "verbatim",
      },
      body: audio,
    });
  } catch {
    return { ok: false, why: typeof navigator !== "undefined" && navigator.onLine === false ? "no-internet" : "server" };
  }
  if (res.ok) {
    try {
      const data = await res.json();
      return { ok: true, text: String(data.transcript ?? "").trim() };
    } catch {
      return { ok: false, why: "server", status: res.status }; // it answered, but not with a transcript
    }
  }
  const data = await res.json().catch(() => ({}) as Record<string, unknown>);
  if (res.status === 503) return { ok: false, why: "no-key" };
  if (res.status === 502 && data?.error === "sarvam unreachable") return { ok: false, why: "no-internet" };
  if (res.status === 502 && data?.error === "sarvam error") {
    const status = Number(data.status) || undefined;
    return { ok: false, why: status === 401 || status === 403 ? "key-rejected" : "sarvam-error", status };
  }
  // This server's own limit (too many requests a minute): a service problem, like Sarvam's 429.
  if (res.status === 429) return { ok: false, why: "sarvam-error", status: 429 };
  return { ok: false, why: "server", status: res.status };
}

export class SarvamEngine implements Engine {
  readonly name = "Sarvam saaras (server)";

  /** The shared Recorder captures the audio; this engine only sends it on stop. */
  async start(): Promise<void> {}

  async stop(audio: Blob | null): Promise<Heard> {
    if (!audio || audio.size < MIN_CLIP_BYTES) return { text: "", confidence: 0, error: "no-speech" };
    const r = await sarvamTranscribe(audio);
    if (r.ok) return { text: r.text, confidence: 0 };
    // "इंटरनेट गया" only when the internet is really gone. Key, rate-limit and Sarvam
    // errors, and this server's own refusals (400, 403), are a service problem; so is
    // this server not answering while the internet works. Her audio is kept either way.
    if (r.why === "no-internet") return { text: "", confidence: 0, error: "network" };
    if (r.why === "server" && r.status === undefined && !(await internetReachable())) return { text: "", confidence: 0, error: "network" };
    return { text: "", confidence: 0, error: "service" };
  }

  abort() {}
}

// ---- Microphone recorder (keeps every hold's audio for the teacher) -----------

/**
 * If the mic track dies (device unplugged), MediaRecorder may never fire 'stop'.
 * Audio is collected in slices while she speaks, so even then almost all of it is kept.
 */
const RECORDER_STOP_TIMEOUT_MS = 3000;
const RECORDER_SLICE_MS = 500;

export class Recorder {
  private stream: MediaStream | null = null;
  private mr: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private analyser: AnalyserNode | null = null;
  private ctx: AudioContext | null = null;

  async init(): Promise<void> {
    if (this.stream) return;
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    try {
      this.ctx = new AudioContext();
      const src = this.ctx.createMediaStreamSource(this.stream);
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      src.connect(this.analyser);
    } catch {
      this.analyser = null;
    }
  }

  get ready() {
    return Boolean(this.stream);
  }

  /** The microphone track ended (device change, OS): open it again before recording. */
  async ensureLive(): Promise<void> {
    const track = this.stream?.getAudioTracks()[0];
    if (this.stream && track && track.readyState !== "ended") return;
    this.close();
    await this.init();
  }

  /**
   * An AudioContext made without a user gesture (e.g. after a reload) starts
   * "suspended" and the level meter reads silence. Call this from a key press.
   */
  resume() {
    if (this.ctx?.state === "suspended") void this.ctx.resume().catch(() => {});
  }

  /** Release the microphone so the browser's "mic in use" indicator goes away. */
  close() {
    try {
      if (this.mr?.state === "recording") this.mr.stop();
    } catch {
      /* already stopped */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.analyser = null;
    void this.ctx?.close().catch(() => {});
    this.ctx = null;
  }

  /** Root-mean-square level of the microphone right now (0..1). */
  level(): number {
    if (!this.analyser) return 0;
    const buf = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    return Math.sqrt(sum / buf.length);
  }

  /** Average level over `ms` milliseconds. */
  async measure(ms: number): Promise<number> {
    const samples: number[] = [];
    const end = performance.now() + ms;
    while (performance.now() < end) {
      samples.push(this.level());
      await new Promise((r) => setTimeout(r, 50));
    }
    return samples.length ? samples.reduce((a, b) => a + b, 0) / samples.length : 0;
  }

  start() {
    if (!this.stream || typeof MediaRecorder === "undefined") return;
    this.chunks = [];
    try {
      // Pick a container the browser can really record (Chrome/Edge: webm/opus,
      // Safari: mp4). Passing an unsupported mimeType throws, so test first.
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find(
        (t) => typeof MediaRecorder.isTypeSupported === "function" && MediaRecorder.isTypeSupported(t),
      );
      this.mr = type ? new MediaRecorder(this.stream, { mimeType: type }) : new MediaRecorder(this.stream);
      const chunks = this.chunks;
      this.mr.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      // In slices, not one blob at the end: a stop that comes late or never still
      // leaves her recording.
      this.mr.start(RECORDER_SLICE_MS);
    } catch {
      this.mr = null;
    }
  }

  stop(): Promise<Blob | null> {
    const mr = this.mr;
    if (!mr || mr.state === "inactive") return Promise.resolve(null);
    return new Promise((resolve) => {
      const chunks = this.chunks;
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve(chunks.length ? new Blob(chunks, { type: mr.mimeType || "audio/webm" }) : null);
      };
      mr.onstop = finish;
      setTimeout(finish, RECORDER_STOP_TIMEOUT_MS);
      try {
        mr.stop();
      } catch {
        finish();
      }
    });
  }
}
