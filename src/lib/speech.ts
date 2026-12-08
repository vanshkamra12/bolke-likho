// Speech recognition engines behind one small interface, so the engine can be
// swapped (Chrome built-in today; Sarvam or an offline model later).

export interface Heard {
  text: string;
  confidence: number; // 0 means "unknown" (Chrome often reports 0)
  error?: "network" | "not-allowed" | "no-speech" | "other";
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

export class WebSpeechEngine implements Engine {
  readonly name = "Chrome built-in (hi-IN)";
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
        "service-not-allowed": "not-allowed",
        "no-speech": undefined,
        aborted: undefined,
      };
      if (e.error === "no-speech" && !this.holding) this.error = "no-speech";
      else this.error = e.error in map ? map[e.error] : "other";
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
          rec.start();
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

  start(): Promise<void> {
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
        rec.start();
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

// ---- Sarvam AI (optional, needs SARVAM_API_KEY on the server) -----------------

/** A clip smaller than this (about a quarter second of opus) holds no speech; skip the request. */
const MIN_CLIP_BYTES = 2000;

export class SarvamEngine implements Engine {
  readonly name = "Sarvam saaras (server)";
  constructor(private keyterms: string[]) {}

  /** The shared Recorder captures the audio; this engine only sends it on stop. */
  async start(): Promise<void> {}

  async stop(audio: Blob | null): Promise<Heard> {
    if (!audio || audio.size < MIN_CLIP_BYTES) return { text: "", confidence: 0, error: "no-speech" };
    try {
      const res = await fetch("/api/stt", {
        method: "POST",
        headers: {
          "Content-Type": audio.type || "audio/webm",
          "X-Keyterms": encodeURIComponent(JSON.stringify(this.keyterms.slice(0, 50))),
        },
        body: audio,
      });
      if (!res.ok) return { text: "", confidence: 0, error: res.status === 503 ? "other" : "network" };
      const data = await res.json();
      return { text: String(data.transcript ?? "").trim(), confidence: 0 };
    } catch {
      return { text: "", confidence: 0, error: "network" };
    }
  }

  abort() {}
}

// ---- Microphone recorder (keeps every hold's audio for the teacher) -----------

/** If the mic track dies (device unplugged), MediaRecorder may never fire 'stop'. */
const RECORDER_STOP_TIMEOUT_MS = 1500;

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
      this.mr.ondataavailable = (e) => {
        if (e.data.size) this.chunks.push(e.data);
      };
      this.mr.start();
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
