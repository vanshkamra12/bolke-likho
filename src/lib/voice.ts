// Spoken output (Hindi text-to-speech) and earcons (beeps).
//
// Two engines: the computer's own Hindi voice (speechSynthesis) and a built-in
// Hindi voice (eSpeak NG in WebAssembly, tts-builtin.ts) that sounds the same on
// every computer and works offline. In "auto" mode the computer's Hindi voice is
// used when it exists and actually starts; otherwise the built-in one.
import { builtinVoiceFailed, loadBuiltinVoice, synthesizeHindi } from "./tts-builtin";

export type VoiceMode = "auto" | "builtin" | "system";
const MODE_KEY = "bolke-likho:voice-mode";
export const BUILTIN_VOICE_NAME = "Built-in Hindi voice";

function readMode(): VoiceMode {
  try {
    const m = localStorage.getItem(MODE_KEY);
    if (m === "builtin" || m === "system") return m;
  } catch {
    /* no storage */
  }
  return "auto";
}
let mode: VoiceMode = typeof window === "undefined" ? "auto" : readMode();
// Auto mode: the computer's Hindi voice never started, so the built-in voice is used from now on.
let systemFailed = false;
// Which engine spoke the last part, for the Voice test.
let lastEngine: "builtin" | "system" | null = null;
let voicesSettled = false;

export function getVoiceMode(): VoiceMode {
  return mode;
}

/** Choose the reading voice: automatic, always built-in, or always the computer's. Remembered on this computer. */
export function setVoiceMode(m: VoiceMode) {
  mode = m;
  systemFailed = false;
  candidateIndex = 0;
  try {
    localStorage.setItem(MODE_KEY, m);
  } catch {
    /* no storage */
  }
  if (m === "builtin" || (m === "auto" && voicesSettled && !hindiVoice)) void loadBuiltinVoice();
}

type Engine = "builtin" | "system" | "none";
function pickEngine(): Engine {
  if (mode === "builtin") return "builtin";
  if (mode === "system") return ttsSupported() ? "system" : "none";
  const sys = ttsSupported() && Boolean(hindiVoice);
  if (sys && !systemFailed) return "system";
  if (!builtinVoiceFailed()) return "builtin";
  if (sys) return "system"; // the built-in voice failed too: try the computer's again
  // The browser lists no voices at all, so it may still have a Hindi one: let it try.
  if (ttsSupported() && speechSynthesis.getVoices().length === 0) return "system";
  return "none"; // never read Hindi with an English voice
}

let hindiVoice: SpeechSynthesisVoice | null = null;
// Voices to try in order: the preferred Hindi voice, then other Hindi voices.
// Never a non-Hindi voice: an English voice given Hindi text skips every Hindi
// letter and reads only punctuation and digits ("colon", "one two three").
// null (browser's choice) is used only when the computer has no Hindi voice at all.
let candidates: (SpeechSynthesisVoice | null)[] = [null];
let candidateIndex = 0;
let engineReset = false;
let lastSpoken = ""; // replayed by "दोहराओ"
/** Bumped by stopSpeaking(); a reply still being spoken checks it to drop its remaining parts. */
let speakToken = 0;

export function ttsSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** Pick a Hindi voice, preferring a local (offline) one. */
export function loadVoices(): Promise<SpeechSynthesisVoice | null> {
  if (!ttsSupported()) {
    voicesSettled = true;
    if (mode !== "system") void loadBuiltinVoice();
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    // A previous page or tab can leave Chrome's speech queue stuck; nothing we
    // queue would ever play. Clearing it once at start-up costs nothing.
    if (!engineReset) {
      engineReset = true;
      speechSynthesis.cancel();
    }
    const pick = () => {
      const voices = speechSynthesis.getVoices();
      if (voices.length) voicesSettled = true;
      const hindi = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith("hi"));
      const ordered = [...hindi.filter((v) => v.localService), ...hindi.filter((v) => !v.localService)];
      hindiVoice = ordered[0] ?? null;
      candidates = ordered.length ? ordered : [null];
      candidateIndex = 0;
      return voices.length > 0;
    };
    const done = () => {
      voicesSettled = true;
      // No Hindi voice here: get the built-in one ready before it is needed.
      if (mode === "builtin" || (mode === "auto" && !hindiVoice)) void loadBuiltinVoice();
      resolve(hindiVoice);
    };
    if (pick()) return done();
    // Chrome loads voices asynchronously: getVoices() is [] until 'voiceschanged'.
    // addEventListener (not onvoiceschanged =) so several callers can wait at once.
    const onChange = () => {
      pick();
      speechSynthesis.removeEventListener?.("voiceschanged", onChange);
      done();
    };
    if (typeof speechSynthesis.addEventListener === "function") speechSynthesis.addEventListener("voiceschanged", onChange);
    else speechSynthesis.onvoiceschanged = onChange;
    setTimeout(done, 1500);
  });
}

/** True if the computer itself has a Hindi voice (the built-in voice not counted). */
export function hasHindiVoice() {
  return Boolean(hindiVoice);
}

/** Can Hindi be read aloud here, by the computer's Hindi voice or the built-in one (per the voice mode)? */
export async function hindiSpeechAvailable(): Promise<boolean> {
  await loadVoices();
  if (mode === "system") return Boolean(hindiVoice);
  if (mode === "auto" && hindiVoice) return true;
  return loadBuiltinVoice();
}

/** Name of the voice replies are spoken in right now, for the setup screen. */
export function currentVoiceName(): string {
  if (lastEngine === "builtin" || (lastEngine === null && pickEngine() === "builtin")) return BUILTIN_VOICE_NAME;
  const v = candidates[candidateIndex];
  return v ? `${v.name} (${v.lang})` : "browser default for Hindi";
}

// What the last voice attempt did, shown by the setup screen's Voice test so a
// teacher can tell "no Hindi voice" from "voice blocked" from "muted".
let lastVoiceError = "";

// Set when speech was asked for but never started on any voice (muted output,
// a broken network voice). The exam screen shows a warning for the teacher.
let voiceProblem = false;
const problemListeners = new Set<(problem: boolean) => void>();
function setVoiceProblem(problem: boolean) {
  if (problem === voiceProblem) return;
  voiceProblem = problem;
  problemListeners.forEach((fn) => fn(problem));
}
export function onVoiceProblem(fn: (problem: boolean) => void): () => void {
  problemListeners.add(fn);
  fn(voiceProblem);
  return () => problemListeners.delete(fn);
}

// Replies go into a queue that plays in order. Any key press clears it, so the
// student can always interrupt, and the app never talks while it is listening.
interface QueuedReply {
  text: string;
  rate: number;
  done: () => void;
}
const queue: QueuedReply[] = [];
let playing = false;

// Chrome can garbage-collect an utterance that nothing references while it is
// still speaking, and then its onend never fires. Holding it here prevents that.
const live = new Set<SpeechSynthesisUtterance>();
// Resolves the part being spoken right now; called on interrupt so the queue
// never waits for an 'end'/'error' event that Chrome may not send after cancel().
let finishCurrent: (() => void) | null = null;
let lastCancel = 0;

/** Stop any speech now and drop everything queued. */
export function stopSpeaking() {
  speakToken++;
  while (queue.length) queue.shift()!.done();
  if (ttsSupported()) speechSynthesis.cancel(); // fires onerror 'interrupted'/'canceled' (ignored)
  lastCancel = performance.now();
  finishCurrent?.();
}

// Chrome fires 'start' within a few hundred ms when a voice really plays. If a
// voice is silent for this long, it is stuck or broken: try the next one.
const START_TIMEOUT_MS = 2500;
// Online voices (e.g. "Google हिन्दी") fetch audio first; the first sentence can take seconds.
const ONLINE_START_TIMEOUT_MS = 7000;

/** Speak with the computer's voice. Resolves false if no Hindi voice would start. */
function speakOne(part: string, rate: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let result = true;
    let current: SpeechSynthesisUtterance | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (current) live.delete(current);
      if (finishCurrent === finish) finishCurrent = null;
      resolve(result);
    };
    finishCurrent = finish;

    const play = (triesLeft: number) => {
      const u = new SpeechSynthesisUtterance(part);
      if (current) live.delete(current);
      current = u;
      live.add(u);
      let started = false;
      const voice = candidates[candidateIndex] ?? null;
      u.lang = "hi-IN";
      if (voice) u.voice = voice;
      u.rate = rate;

      const giveUpOnThisVoice = () => {
        if (settled || current !== u) return;
        if (triesLeft > 0 && candidateIndex < candidates.length - 1) {
          candidateIndex++;
          // Detach first: cancel() fires 'interrupted' on this utterance, which
          // must not count as "finished" and end the retry before it starts.
          live.delete(u);
          current = null;
          speechSynthesis.cancel(); // clears a stuck queue before the retry
          // Chrome drops a speak() issued right after cancel(); give it a moment.
          setTimeout(() => {
            if (!settled) play(triesLeft - 1);
          }, 300);
        } else {
          result = false;
          // Auto mode switches to the built-in voice instead (see pump).
          if (mode !== "auto" || builtinVoiceFailed()) setVoiceProblem(true);
          finish();
        }
      };
      const markStarted = () => {
        if (current !== u || started) return;
        started = true;
        setVoiceProblem(false);
        // Safety net once it is playing: never hang if Chrome drops the 'end' event.
        // If it is still speaking when the timer runs out (slow voice), wait up to 3 more times.
        clearTimeout(timer);
        let extra = 0;
        const guard = () => {
          if (speechSynthesis.speaking && extra++ < 3) timer = setTimeout(guard, 1500);
          else finish();
        };
        timer = setTimeout(guard, 2000 + part.length * 120);
      };
      u.onstart = markStarted;
      u.onend = () => {
        // Some Chrome builds never send 'start' but do send 'end' after speaking.
        if (current === u) {
          setVoiceProblem(false);
          finish();
        }
      };
      u.onerror = (e: SpeechSynthesisErrorEvent) => {
        if (current !== u) return;
        // 'interrupted'/'canceled' come from our own cancel(): not the voice's fault.
        if (e.error !== "interrupted" && e.error !== "canceled") lastVoiceError = e.error;
        if (!started && e.error !== "interrupted" && e.error !== "canceled") giveUpOnThisVoice();
        else finish();
      };
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (started) return;
        // No 'start' event, but Chrome says it is speaking: it is playing. Some
        // Chrome builds skip the event; cutting the voice off here would be wrong.
        if (speechSynthesis.speaking) markStarted();
        else {
          lastVoiceError = lastVoiceError || "no-start";
          giveUpOnThisVoice();
        }
      }, voice && !voice.localService ? ONLINE_START_TIMEOUT_MS : START_TIMEOUT_MS);
      // After the tab was hidden Chrome can leave synthesis paused; speak() then queues silently.
      if (speechSynthesis.paused) speechSynthesis.resume();
      speechSynthesis.speak(u);
    };
    play(2);
  });
}

/**
 * Speak a short Hindi sentence and report whether a voice actually started.
 * Used by the setup screen's voice test.
 */
export async function testVoice(): Promise<{ ok: boolean; voice: string; detail: string }> {
  await loadVoices();
  stopSpeaking();
  lastVoiceError = "";
  candidateIndex = 0; // a fresh test tries every voice again
  systemFailed = false;
  lastEngine = null;
  setVoiceProblem(false);
  if (mode !== "system") await loadBuiltinVoice(); // ready as the fallback before the test starts
  const before = builtinStats.seconds;
  await speak("नमस्ते। आवाज़ ठीक है।");
  const all = ttsSupported() ? speechSynthesis.getVoices() : [];
  const hindi = all.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith("hi"));
  const names = hindi.map((v) => `${v.name}${v.localService ? "" : " (online)"}`).join(", ") || "none";
  let detail = `Voices on this computer: ${all.length}; Hindi: ${names}.${lastVoiceError ? ` Last error: ${lastVoiceError}.` : ""}`;
  if (lastEngine === "builtin") {
    const played = builtinStats.seconds - before;
    detail = `Played ${played.toFixed(1)} s of audio with the built-in Hindi voice (works offline, same on every computer). ${detail}`;
    return { ok: played > 0 && !voiceProblem, voice: BUILTIN_VOICE_NAME, detail };
  }
  if (mode !== "system" && builtinVoiceFailed()) detail += " The built-in Hindi voice could not be loaded.";
  // Without a Hindi voice Chrome reads Hindi text with an English voice: only
  // punctuation and digits come out. That is a failure even if "something" played.
  if (!hindi.length) return { ok: false, voice: "none", detail };
  return { ok: !voiceProblem, voice: currentVoiceName(), detail };
}

/**
 * Split text into parts Chrome speaks reliably: by sentence, and long sentences
 * (dictation often has no punctuation) at commas or spaces. Chrome's network voices
 * stop after about 15 s of continuous speech and never fire 'end'.
 */
export function splitForSpeech(text: string, max = 160): string[] {
  const out: string[] = [];
  for (const sentence of text.split(/(?<=[।?!.])\s+/)) {
    let rest = sentence.trim();
    while (rest.length > max) {
      const head = rest.slice(0, max);
      let cut = head.lastIndexOf(",") + 1; // keep the comma with the first part
      if (cut < max / 3) cut = head.lastIndexOf(" ");
      if (cut < max / 3) cut = max;
      out.push(rest.slice(0, cut).trim());
      rest = rest.slice(cut).trim();
    }
    if (rest) out.push(rest);
  }
  return out;
}

// Counters for the end-to-end test: proof that the built-in voice produced audio.
const builtinStats = { buffers: 0, samples: 0, seconds: 0, peak: 0, stops: 0 };
if (typeof window !== "undefined") (window as unknown as { __builtinTts: typeof builtinStats }).__builtinTts = builtinStats;

/** Speak one part with the built-in voice through Web Audio; stopSpeaking() cuts it off at once. */
async function speakBuiltin(part: string, rate: number, token: number): Promise<void> {
  let audio: { samples: Float32Array; sampleRate: number };
  try {
    audio = await synthesizeHindi(part, rate);
  } catch {
    lastVoiceError = "built-in voice did not load";
    setVoiceProblem(true);
    return;
  }
  if (token !== speakToken || !audio.samples.length) return;
  const c = audioContext();
  if (!c) {
    lastVoiceError = "no Web Audio";
    setVoiceProblem(true);
    return;
  }
  if (c.state === "suspended") void c.resume().catch(() => {});
  lastEngine = "builtin";
  await new Promise<void>((resolve) => {
    const buf = c.createBuffer(1, audio.samples.length, audio.sampleRate);
    buf.getChannelData(0).set(audio.samples);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(c.destination);
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (src.onended) builtinStats.stops += c.currentTime < endsAt - 0.05 ? 1 : 0; // cut off early (interrupted)
      src.onended = null;
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
      src.disconnect();
      if (finishCurrent === finish) finishCurrent = null;
      resolve();
    };
    finishCurrent = finish;
    src.onended = finish;
    src.start();
    const endsAt = c.currentTime + buf.duration;
    builtinStats.buffers++;
    builtinStats.samples += buf.length;
    builtinStats.seconds += buf.duration;
    for (let i = 0; i < audio.samples.length; i += 7) builtinStats.peak = Math.max(builtinStats.peak, Math.abs(audio.samples[i]));
    setVoiceProblem(false);
    // Never hang if the audio clock is held (e.g. audio not yet allowed by a click).
    timer = setTimeout(finish, buf.duration * 1000 + 1500);
  });
}

async function speakPart(part: string, rate: number, token: number) {
  const engine = pickEngine();
  if (engine === "builtin") return speakBuiltin(part, rate, token);
  if (engine === "none") {
    lastVoiceError = lastVoiceError || "no Hindi voice";
    setVoiceProblem(true);
    return;
  }
  lastEngine = "system";
  const started = await speakOne(part, rate);
  if (!started && mode === "auto" && !builtinVoiceFailed() && token === speakToken) {
    systemFailed = true; // this computer's Hindi voice does not play: use the built-in one from now on
    await speakBuiltin(part, rate, token);
  }
}

async function pump() {
  if (playing) return;
  playing = true;
  while (queue.length) {
    const item = queue.shift()!;
    const token = speakToken;
    // Auto mode needs to know whether the computer has a Hindi voice before choosing.
    if (mode === "auto" && !voicesSettled) await loadVoices();
    for (const part of splitForSpeech(item.text)) {
      // Chrome sometimes silently drops a speak() issued right after cancel()
      // (e.g. "परीक्षा जमा हो चुकी है" straight after a key press). A short gap avoids it.
      const sinceCancel = performance.now() - lastCancel;
      if (sinceCancel < 80) await new Promise((r) => setTimeout(r, 80 - sinceCancel));
      if (token !== speakToken) break;
      await speakPart(part, item.rate, token);
    }
    item.done();
  }
  playing = false;
}

/**
 * Queue Hindi text to be spoken. The promise resolves when this text has been
 * spoken or interrupted; callers that must stay interruptible do not await it.
 */
export function speak(text: string, opts: { rate?: number } = {}): Promise<void> {
  lastSpoken = text;
  if (!text.trim()) return Promise.resolve();
  return new Promise<void>((done) => {
    queue.push({ text, rate: opts.rate ?? 0.9, done });
    void pump();
  });
}

export function repeatLast(): Promise<void> {
  return speak(lastSpoken || "अभी कुछ नहीं बोला गया।");
}

export function isSpeaking(): boolean {
  return playing || queue.length > 0 || (ttsSupported() && speechSynthesis.speaking);
}

// ---- Earcons -------------------------------------------------------------------

let ctx: AudioContext | null = null;

function audioContext(): AudioContext | null {
  try {
    ctx = ctx ?? new AudioContext();
  } catch {
    return null;
  }
  return ctx;
}

/** Must be called from a user gesture (click / key press) to allow audio. */
export function unlockAudio() {
  try {
    const c = audioContext();
    if (c && c.state === "suspended") void c.resume();
    if (ttsSupported()) {
      // A silent utterance inside the click/key press unlocks speech in Chrome.
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      speechSynthesis.speak(u);
    }
  } catch {
    /* ignore */
  }
}

function tone(freq: number, ms: number, volume = 0.15) {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = freq;
  gain.gain.value = volume;
  osc.connect(gain).connect(ctx.destination);
  const t = ctx.currentTime;
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  osc.start(t);
  osc.stop(t + ms / 1000);
}

export const beepListen = () => tone(880, 120); // high: microphone is live
export const tickStop = () => tone(440, 80, 0.1); // low: stopped listening
export const beepError = () => tone(220, 250, 0.15); // long and low: not understood
