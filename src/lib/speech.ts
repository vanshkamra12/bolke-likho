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

type SR = any; // the Web Speech API has no bundled TypeScript types

export function webSpeechSupported(): boolean {
  const w = window as any;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export class WebSpeechEngine implements Engine {
  readonly name = "Chrome built-in (hi-IN)";
  private rec: SR | null = null;
  private holding = false;
  private finals: string[] = [];
  private interim = "";
  private confidences: number[] = [];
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
    rec.onresult = (e: any) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          this.finals.push(r[0].transcript.trim());
          this.confidences.push(r[0].confidence ?? 0);
        } else {
          interim += r[0].transcript;
        }
      }
      this.interim = interim.trim();
      this.onInterim?.(this.currentText());
    };
    rec.onerror = (e: any) => {
      const map: Record<string, Heard["error"]> = {
        network: "network",
        "not-allowed": "not-allowed",
        "service-not-allowed": "not-allowed",
        "no-speech": "no-speech",
        aborted: undefined,
      };
      this.error = e.error in map ? map[e.error] : "other";
    };
    rec.onend = () => {
      // Chrome ends recognition after a pause; restart while the key is still held,
      // keeping everything heard so far.
      if (this.holding && !this.error) {
        if (this.interim) {
          this.finals.push(this.interim);
          this.interim = "";
        }
        try {
          rec.start();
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

  private currentText() {
    return [...this.finals, this.interim].filter(Boolean).join(" ").trim();
  }

  start(): Promise<void> {
    this.finals = [];
    this.interim = "";
    this.confidences = [];
    this.error = undefined;
    this.holding = true;
    this.rec = this.create();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      this.rec.onaudiostart = finish;
      this.rec.onstart = () => setTimeout(finish, 150);
      setTimeout(finish, 1200); // never block the student on a slow start
      try {
        this.rec.start();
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
        const text = this.currentText();
        const known = this.confidences.filter((c) => c > 0);
        const confidence = known.length ? Math.min(...known) : 0;
        resolve({ text, confidence, error: text ? undefined : (this.error ?? "no-speech") });
      };
      this.ended = finish;
      // Wait at most 1.5 s for the final result, then use what we have.
      setTimeout(finish, 1500);
      try {
        rec.stop();
      } catch {
        finish();
      }
    });
  }

  abort() {
    this.holding = false;
    try {
      this.rec?.abort();
    } catch {
      /* ignore */
    }
  }
}

// ---- Sarvam AI (optional, needs SARVAM_API_KEY on the server) -----------------

export class SarvamEngine implements Engine {
  readonly name = "Sarvam saaras (server)";
  constructor(private keyterms: string[]) {}

  async start(): Promise<void> {
    // Recording is handled by the shared Recorder; nothing to start here.
  }

  async stop(audio: Blob | null): Promise<Heard> {
    if (!audio || audio.size < 2000) return { text: "", confidence: 0, error: "no-speech" };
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
      this.mr = new MediaRecorder(this.stream);
      this.mr.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
      this.mr.start();
    } catch {
      this.mr = null;
    }
  }

  stop(): Promise<Blob | null> {
    const mr = this.mr;
    if (!mr || mr.state === "inactive") return Promise.resolve(null);
    return new Promise((resolve) => {
      mr.onstop = () => resolve(this.chunks.length ? new Blob(this.chunks, { type: mr.mimeType || "audio/webm" }) : null);
      try {
        mr.stop();
      } catch {
        resolve(null);
      }
    });
  }
}
