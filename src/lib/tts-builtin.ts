// Built-in Hindi voice: eSpeak NG compiled to WebAssembly, served from our own
// origin (public/tts/, copied there by scripts/vendor-tts.mjs). It works offline
// and sounds the same on every computer, so the app can always speak Hindi even
// where the system has no (working) Hindi voice. Loaded only when needed.

interface ESpeakWorker {
  set_voice(name: string): number;
  set_rate(wpm: number): number;
  get_samplerate(): number;
  synthesize(text: string, cb: (samples: Int16Array | null, events: unknown) => number): number;
}
interface ESpeakModule {
  eSpeakNGWorker: new () => ESpeakWorker;
}
interface DataIndex {
  packageSize: number;
  files: { name: string; start: number; end: number }[];
}

let loading: Promise<ESpeakWorker> | null = null;
let worker: ESpeakWorker | null = null;
let failed = false;

function ttsUrl(file: string): string {
  return new URL(`tts/${file}`, document.baseURI).href;
}

async function load(): Promise<ESpeakWorker> {
  const [index, data] = await Promise.all([
    fetch(ttsUrl("hi-data.json")).then((r) => {
      if (!r.ok) throw new Error(`hi-data.json: ${r.status}`);
      return r.json() as Promise<DataIndex>;
    }),
    fetch(ttsUrl("hi-data.bin")).then((r) => {
      if (!r.ok) throw new Error(`hi-data.bin: ${r.status}`);
      return r.arrayBuffer();
    }),
  ]);
  // The engine expects its full data package (all languages). Rebuild it with the
  // Hindi and English files at their original offsets; the rest stays empty.
  const pkg = new Uint8Array(index.packageSize);
  let at = 0;
  for (const f of index.files) {
    const len = f.end - f.start;
    pkg.set(new Uint8Array(data, at, len), f.start);
    at += len;
  }
  const mod = (await import(/* @vite-ignore */ ttsUrl("espeak-ng.js"))) as {
    default: (arg: object) => Promise<ESpeakModule>;
  };
  const M = await mod.default({
    getPreloadedPackage: () => pkg.buffer,
    print: () => {},
    printErr: () => {},
  });
  const w = new M.eSpeakNGWorker();
  if (w.set_voice("hi") !== 0) throw new Error("eSpeak: no Hindi voice");
  return w;
}

/** Start loading the built-in voice (once). Resolves true when it is ready. */
export function loadBuiltinVoice(): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  loading ??= load().then(
    (w) => {
      worker = w;
      return w;
    },
    (e) => {
      failed = true;
      console.warn("Built-in Hindi voice failed to load", e);
      throw e;
    },
  );
  return loading.then(
    () => true,
    () => false,
  );
}

export function builtinVoiceReady(): boolean {
  return worker !== null;
}

export function builtinVoiceFailed(): boolean {
  return failed;
}

/** Text as eSpeak should read it. eSpeak's Hindi reads digits as Hindi numbers itself ("1857" = एक हज़ार आठ सौ सत्तावन). */
export function prepareForBuiltin(text: string): string {
  return text
    .replace(/[“”"«»]/g, " ")
    .replace(/[*_#|~^<>{}[\]\\]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Synthesize Hindi text to mono PCM. rate 1 ≈ normal speech; the app uses
 * 0.9 (normal) and 0.7 (slow read-back).
 */
export async function synthesizeHindi(text: string, rate: number): Promise<{ samples: Float32Array; sampleRate: number }> {
  if (!(await loadBuiltinVoice()) || !worker) throw new Error("built-in voice unavailable");
  const w = worker;
  w.set_rate(Math.round(Math.min(400, Math.max(80, 165 * rate))));
  const chunks: Int16Array[] = [];
  w.synthesize(prepareForBuiltin(text), (samples) => {
    if (samples && samples.length) chunks.push(samples);
    return 0; // 0 = keep going
  });
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    for (let i = 0; i < c.length; i++) out[at + i] = c[i] / 32768;
    at += c.length;
  }
  return { samples: out, sampleRate: w.get_samplerate() };
}
