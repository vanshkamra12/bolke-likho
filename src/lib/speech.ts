// Speech recognition engines behind one small interface, so the engine can be
// swapped (Chrome built-in today; Sarvam or an offline model later).

/**
 * Why nothing was recognised. The Web Speech codes, plus:
 * - "unavailable": recognition could not start, or kept ending at once without
 *   hearing anything (typical of Chromium browsers without Google's speech service)
 * - "nothing": it ran, but heard no words
 */
export type RecognitionError =
  | "network"
  | "not-allowed"
  | "service-not-allowed"
  | "language-not-supported"
  | "audio-capture"
  | "unavailable"
  | "aborted"
  | "no-speech"
  | "nothing"
  | "other";

export interface Heard {
  text: string;
  confidence: number; // 0 means "unknown" (Chrome often reports 0)
  error?: RecognitionError;
}

/** Errors a retry will not fix: recognition itself is broken here, not just a quiet moment. */
export function isFatalRecognitionError(e: RecognitionError | undefined): boolean {
  return (
    e === "network" ||
    e === "not-allowed" ||
    e === "service-not-allowed" ||
    e === "language-not-supported" ||
    e === "audio-capture" ||
    e === "unavailable"
  );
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
/** A session that ends this soon with no words and no error is not a real pause. */
const QUICK_END_MS = 600;
/** This many quick empty sessions in a row: the browser has no working speech service. */
const MAX_QUICK_ENDS = 3;

type SR = any; // the Web Speech API has no bundled TypeScript types

export function webSpeechSupported(): boolean {
  const w = window as any;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

/** "yes": Chrome/Edge, Hindi works. "maybe": Safari, run the Speech test. "no": recognition will not work. */
export type BrowserSupport = "yes" | "maybe" | "no";

export interface BrowserInfo {
  name: string;
  support: BrowserSupport;
  /** Kept for older callers: support === "yes". */
  supported: boolean;
}

export interface BrowserSignals {
  ua: string;
  brands: string[];
  brave?: boolean;
  arc?: boolean;
  hasRecognition: boolean;
}

const info = (name: string, support: BrowserSupport): BrowserInfo => ({ name, support, supported: support === "yes" });

/**
 * Which browser is this, and does its Web Speech recognition really work for hi-IN?
 * Only Google Chrome and Microsoft Edge have a speech service behind the API.
 * Brave, Arc, Dia, Opera, Vivaldi and plain Chromium expose SpeechRecognition but
 * it fails (usually a 'network' error) because they lack Google's service. They
 * report a "Chromium" brand without a "Google Chrome" one (Dia: "Not.A/Brand",
 * "Chromium"). Firefox has no SpeechRecognition at all.
 */
export function classifyBrowser(s: BrowserSignals): BrowserInfo {
  const { ua, brands } = s;
  if (s.brave || brands.includes("Brave")) return info("Brave", "no");
  if (/EdgiOS\//.test(ua)) return info("Microsoft Edge (iPhone/iPad)", s.hasRecognition ? "maybe" : "no");
  if (/CriOS\//.test(ua)) return info("Google Chrome (iPhone/iPad)", s.hasRecognition ? "maybe" : "no");
  if (/FxiOS\//.test(ua) || /Firefox\//.test(ua)) return info("Firefox", "no");
  if (brands.includes("Microsoft Edge") || /Edg\//.test(ua)) return info("Microsoft Edge", s.hasRecognition ? "yes" : "no");
  if (brands.includes("Opera") || brands.includes("Opera GX") || /OPR\//.test(ua)) return info("Opera", "no");
  if (s.arc) return info("Arc", "no");
  if (/Vivaldi/.test(ua)) return info("Vivaldi", "no");
  if (/YaBrowser|SamsungBrowser|DuckDuckGo/.test(ua)) return info("Chromium-based browser, not Chrome", "no");
  // Headless Google Chrome (automated tests) reports only a "Chromium" brand.
  if (brands.includes("Google Chrome") || /HeadlessChrome\//.test(ua)) return info("Google Chrome", s.hasRecognition ? "yes" : "no");
  if (/Chrome\//.test(ua)) {
    // Real Chrome always sends a "Google Chrome" brand. A Chrome-like browser that
    // sends brands without it (Dia, Arc, Chromium) or says Chromium is not Chrome.
    const chromiumOnly = brands.length > 0 || /Chromium\//.test(ua);
    if (chromiumOnly) return info("Chromium-based browser, not Chrome (e.g. Dia, Arc, Chromium)", "no");
    return info("Google Chrome", s.hasRecognition ? "yes" : "no");
  }
  if (/Safari\//.test(ua) && /Version\//.test(ua)) return info("Safari", s.hasRecognition ? "maybe" : "no");
  return info("unknown browser", s.hasRecognition ? "maybe" : "no");
}

export function detectBrowser(): BrowserInfo {
  const nav = navigator as any;
  const brands: string[] = (nav.userAgentData?.brands ?? []).map((b: any) => String(b.brand));
  let arc = false;
  try {
    // Arc injects its theme colours as CSS variables on the page.
    arc = Boolean(getComputedStyle(document.documentElement).getPropertyValue("--arc-palette-title").trim());
  } catch {
    /* no DOM */
  }
  return classifyBrowser({ ua: navigator.userAgent, brands, brave: Boolean(nav.brave), arc, hasRecognition: webSpeechSupported() });
}

/** What to tell the teacher when recognition fails, in plain English with the fix. */
export function recognitionErrorMessage(e: RecognitionError | undefined, browser?: BrowserInfo): string {
  const elsewhere = "Open this page in Google Chrome or Microsoft Edge.";
  const notHere = browser && browser.support !== "yes";
  switch (e) {
    case "network":
      return notHere
        ? `Speech recognition is not available in this browser (${browser!.name}): it has no speech service, so it reports a network error. ${elsewhere}`
        : "Speech service unreachable (network error). Check the internet connection: Chrome and Edge recognise Hindi on Google's/Microsoft's servers.";
    case "not-allowed":
      return notHere
        ? `The microphone is blocked, or this browser (${browser!.name}) blocks speech recognition. Allow the microphone via the icon in the address bar; if it still fails, open this page in Google Chrome or Microsoft Edge.`
        : "The microphone is blocked for this page. Click the lock/mic icon in the address bar, allow the microphone, then try again.";
    case "service-not-allowed":
      return `This browser blocks its speech recognition service. ${elsewhere}`;
    case "language-not-supported":
      return `This browser cannot recognise Hindi (hi-IN). ${elsewhere}`;
    case "audio-capture":
      return "No microphone could be used. Plug in a microphone or headset, check it is selected in the system sound settings, then try again.";
    case "unavailable":
      return `Speech recognition is not available in this browser${browser ? ` (${browser.name})` : ""}: it stopped at once without listening. ${elsewhere}`;
    case "aborted":
      return "Recognition was interrupted (another tab or app may be using speech recognition). Close it and try again.";
    case "no-speech":
      return "No speech detected. Speak closer to the microphone, and check the right microphone is selected (mic icon in the address bar).";
    case "nothing":
      return "Nothing heard. Speak closer to the microphone and try again.";
    default:
      return `Speech recognition failed${e ? ` (${e})` : ""}. Try again; if it keeps failing, open this page in Google Chrome or Microsoft Edge.`;
  }
}

/** getUserMedia failures, by DOMException name, in plain English with the fix. */
export function micErrorMessage(err: unknown): string {
  const name = (err as { name?: string } | null)?.name ?? "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "Microphone is blocked. Click the lock/mic icon in the address bar and allow the microphone (on a Mac also check System Settings > Privacy & Security > Microphone).";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "No microphone found. Plug in a microphone or headset (or enable the built-in one), then try again.";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "The microphone is in use by another app or tab (Zoom, Teams, another browser) or the system blocked it. Close that app, then try again.";
    case "InsecureContext":
      return "The microphone needs a secure address. Open the app as http://localhost:3000 or over https.";
    default:
      return `The microphone could not be opened${name ? ` (${name})` : ""}. Check it is connected and allowed, then try again.`;
  }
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
  private restarts = 0;
  private quickEnds = 0;
  private sessionStart = 0;
  private sawNoSpeech = false;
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
      this.sessionFinal = finals.join(" ");
      this.sessionInterim = interim.join(" ");
      this.sessionConf = conf;
      if (finals.length || interim.length) this.quickEnds = 0;
      this.onInterim?.(this.currentText());
    };
    rec.onerror = (e: any) => {
      if (this.rec !== rec) return;
      // 'no-speech' (about 8 s of silence while she thinks with Space held) and
      // 'aborted' are not fatal: onend restarts while the key is held. Only errors
      // that a restart cannot fix stop listening.
      const map: Record<string, Heard["error"]> = {
        network: "network",
        "not-allowed": "not-allowed",
        "service-not-allowed": "service-not-allowed",
        "language-not-supported": "language-not-supported",
        "audio-capture": "audio-capture",
        "no-speech": undefined,
        aborted: undefined,
      };
      const code = String(e?.error ?? "");
      if (code === "no-speech") this.sawNoSpeech = true;
      if (code === "no-speech" && !this.holding) this.error = "no-speech";
      else if (code === "aborted" && !this.holding) this.error = "aborted";
      else this.error = code in map ? map[code] : "other";
    };
    rec.onend = () => {
      if (this.rec !== rec) return;
      this.active = false;
      // A session that ended at once, silently and with no words, is not a pause.
      // Dia, Arc and other Chromium builds without a speech service do this; after a
      // few in a row, stop instead of restarting in a tight loop and report it.
      const empty = !this.sessionFinal && !this.sessionInterim;
      if (this.holding && !this.error && empty && performance.now() - this.sessionStart < QUICK_END_MS) {
        if (++this.quickEnds >= MAX_QUICK_ENDS) this.error = "unavailable";
      } else if (!empty) {
        this.quickEnds = 0;
      }
      // Keep what this session heard. An interim that Chrome never finalised still
      // counts: she said it.
      this.commitSession();
      // Chrome ends continuous recognition after a pause or ~60 s; restart while the
      // key is still held.
      if (this.holding && !this.error && this.restarts < MAX_RESTARTS) {
        this.restarts++;
        try {
          this.sessionStart = performance.now();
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

  private commitSession() {
    const t = [this.sessionFinal, this.sessionInterim].filter(Boolean).join(" ").trim();
    if (t) this.committed.push(t);
    this.committedConf.push(...this.sessionConf);
    this.sessionFinal = "";
    this.sessionInterim = "";
    this.sessionConf = [];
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
    this.restarts = 0;
    this.quickEnds = 0;
    this.sawNoSpeech = false;
    this.error = undefined;
    this.holding = true;
    let rec: SR;
    try {
      rec = this.create();
    } catch {
      // No SpeechRecognition (Firefox), or the constructor refused: report it on stop().
      this.error = "unavailable";
      return Promise.resolve();
    }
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
        this.sessionStart = performance.now();
        rec.start();
        this.active = true;
      } catch {
        this.error = "unavailable";
        finish();
      }
    });
  }

  stop(): Promise<Heard> {
    this.holding = false;
    const rec = this.rec;
    if (!rec) return Promise.resolve({ text: "", confidence: 0, error: this.error });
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
        resolve({ text, confidence, error: text ? undefined : (this.error ?? (this.sawNoSpeech ? "no-speech" : "nothing")) });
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

/** Containers in order of preference: Chrome/Edge/Firefox record webm/opus, Safari mp4, old Firefox ogg. */
export const RECORDING_TYPES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];

/** The first container this browser can record, or "" to let MediaRecorder choose. */
export function pickRecordingType(isSupported?: (t: string) => boolean): string {
  const test =
    isSupported ??
    (typeof MediaRecorder !== "undefined" && typeof MediaRecorder.isTypeSupported === "function"
      ? (t: string) => MediaRecorder.isTypeSupported(t)
      : null);
  if (!test) return "";
  return RECORDING_TYPES.find((t) => {
    try {
      return test(t);
    } catch {
      return false;
    }
  }) ?? "";
}

export class Recorder {
  private stream: MediaStream | null = null;
  private mr: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private analyser: AnalyserNode | null = null;
  private ctx: AudioContext | null = null;

  async init(): Promise<void> {
    if (this.stream) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      // Only on an insecure address (http://<ip>) or a very old browser.
      throw Object.assign(new Error("Microphone API unavailable (needs localhost or https)"), { name: "InsecureContext" });
    }
    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true },
    });
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext; // older Safari
      this.ctx = new Ctx() as AudioContext;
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
      const type = pickRecordingType();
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
        // The Blob keeps the real type (Safari: audio/mp4) so the answer script can play it.
        resolve(chunks.length ? new Blob(chunks, { type: mr.mimeType || chunks[0].type || "audio/webm" }) : null);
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
