// Spoken output (Hindi text-to-speech) and earcons (beeps).
import type { VoiceMode } from "../types";

let hindiVoice: SpeechSynthesisVoice | null = null;
let lastSpoken = ""; // replayed by "दोहराओ"
/** Bumped by stopSpeaking(); a reply still being spoken checks it to drop its remaining parts. */
let speakToken = 0;

export function ttsSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** The voice list has been read (or waited for), so a missing Hindi voice is really missing. */
let voicesChecked = false;
const DEVANAGARI = /[\u0900-\u097F]/;

/** Pick a Hindi voice, preferring a local (offline) one. */
export function loadVoices(): Promise<SpeechSynthesisVoice | null> {
  if (!ttsSupported()) return Promise.resolve(null);
  return new Promise((done) => {
    const resolve = (v: SpeechSynthesisVoice | null) => {
      voicesChecked = true;
      done(v);
    };
    const pick = () => {
      const voices = speechSynthesis.getVoices();
      const hindi = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith("hi"));
      hindiVoice = hindi.find((v) => v.localService) ?? hindi[0] ?? null;
      return voices.length > 0;
    };
    if (pick()) return resolve(hindiVoice);
    // Chrome loads voices asynchronously: getVoices() is [] until 'voiceschanged'.
    // addEventListener (not onvoiceschanged =) so several callers can wait at once.
    const onChange = () => {
      pick();
      speechSynthesis.removeEventListener?.("voiceschanged", onChange);
      resolve(hindiVoice);
    };
    if (typeof speechSynthesis.addEventListener === "function") speechSynthesis.addEventListener("voiceschanged", onChange);
    else speechSynthesis.onvoiceschanged = onChange;
    setTimeout(() => resolve(hindiVoice), 1500);
  });
}

export function hasHindiVoice() {
  return Boolean(hindiVoice);
}

/** The voice list is known and has no Hindi voice: Hindi replies are not spoken. */
export function hindiVoiceMissing() {
  return voicesChecked && !hindiVoice;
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

// ---- Screen-reader mode ---------------------------------------------------------
// Replies are written to the #sr-live region (aria-live) for NVDA/JAWS to read in
// its own voice; the app does not use speechSynthesis at all.

let mode: VoiceMode = "self";
export function setVoiceMode(m: VoiceMode) {
  mode = m;
  if (m === "screenreader") setStuck(false); // replies go to the screen reader, not Chrome's voice
}

let announceParts: string[] = [];
let announceTimer: ReturnType<typeof setTimeout> | undefined;
let announceFlip = false;

/**
 * Clear the region, then set the text a moment later, so a screen reader always
 * notices the change. Replies made in the same moment are joined, so none is
 * overwritten unheard. A zero-width space alternates so a repeat is announced too.
 */
function announce(text: string) {
  announceParts.push(text);
  if (announceTimer !== undefined) return;
  const el = document.getElementById("sr-live");
  if (el) el.textContent = "";
  announceTimer = setTimeout(() => {
    announceTimer = undefined;
    announceFlip = !announceFlip;
    const region = document.getElementById("sr-live");
    if (region) region.textContent = announceParts.join(" ") + (announceFlip ? "\u200b" : "");
    announceParts = [];
  }, 60);
}

// ---- Speaking speed ("तेज़ बोलो" / "धीरे बोलो") -------------------------------------

/** Expert listeners follow speech far faster than the default; some voices cap the rate. */
const RATES = [0.7, 0.9, 1.1, 1.4, 1.8, 2.2];
let rateStep = 1;
export const currentRate = () => RATES[rateStep];
/** One step faster (+1) or slower (-1). False if already at the end. */
export function changeRate(dir: 1 | -1): boolean {
  const next = Math.min(RATES.length - 1, Math.max(0, rateStep + dir));
  const changed = next !== rateStep;
  rateStep = next;
  return changed;
}

/** Stop any speech now and drop everything queued. */
export function stopSpeaking() {
  if (mode === "screenreader") {
    // The app cannot silence the screen reader; it only drops replies not yet written.
    clearTimeout(announceTimer);
    announceTimer = undefined;
    announceParts = [];
    const el = document.getElementById("sr-live");
    if (el) el.textContent = "";
  }
  speakToken++;
  while (queue.length) queue.shift()!.done();
  if (ttsSupported()) speechSynthesis.cancel(); // fires onerror 'interrupted'/'canceled' (ignored)
  lastCancel = performance.now();
  finishCurrent?.();
}

// ---- Stuck voice ------------------------------------------------------------------
// Chrome's speech can stop for the whole browser: speak() is accepted but nothing is
// ever said, and only quitting Chrome fixes it. Each part must start within START_MS;
// if not, it is cancelled and tried once more, and if that fails too the voice is
// marked stuck: three low beeps for the student and a banner for the teacher.
// Dictation does not use the voice, so answers are still written and saved.

const START_MS = 3000;
let stuck = false;
const stuckListeners = new Set<(stuck: boolean) => void>();

/** Chrome accepted speech but did not start it, even after a retry. */
export function voiceStuck() {
  return stuck;
}

/** Called when the stuck state changes. Returns the unsubscribe function. */
export function onVoiceStuck(fn: (stuck: boolean) => void): () => void {
  stuckListeners.add(fn);
  return () => stuckListeners.delete(fn);
}

function setStuck(value: boolean) {
  if (stuck === value) return;
  stuck = value;
  if (value) {
    console.warn("BolKe Likho: Chrome's voice did not start, even after a retry. Quit and reopen Chrome.");
    beepStuck();
  } else {
    console.info("BolKe Likho: Chrome's voice is speaking again.");
  }
  for (const fn of stuckListeners) fn(value);
}

function speakOne(part: string, rate: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let watchdog: ReturnType<typeof setTimeout> | undefined;
    let current: SpeechSynthesisUtterance | null = null;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      clearTimeout(watchdog);
      if (current) live.delete(current);
      if (finishCurrent === finish) finishCurrent = null;
      resolve();
    };
    finishCurrent = finish;

    /** One try at speaking the part. `last`: no retry after this one. */
    const attempt = (last: boolean) => {
      const u = new SpeechSynthesisUtterance(part);
      current = u;
      live.add(u);
      u.lang = "hi-IN";
      if (hindiVoice) u.voice = hindiVoice;
      u.rate = rate;
      u.onstart = () => {
        clearTimeout(watchdog);
        setStuck(false);
      };
      u.onend = finish;
      u.onerror = finish;
      // Safety net: never hang if the browser drops the 'end' event. If it is still
      // speaking when the timer runs out (slow voice), wait a little longer, up to 3 times.
      let extra = 0;
      const guard = () => {
        if (speechSynthesis.speaking && extra++ < 3) timer = setTimeout(guard, 1500);
        else finish();
      };
      clearTimeout(timer);
      // Never before the start watchdog below: a short part ended by this net would skip the retry.
      timer = setTimeout(guard, Math.max(2000 + part.length * 120, START_MS + 500));
      // Not started in time: cancel and try once more, or give up and mark the voice stuck.
      watchdog = setTimeout(() => {
        if (finished) return;
        if (last) {
          setStuck(true);
          finish();
          return;
        }
        u.onstart = u.onend = u.onerror = null; // cancel() would fire onerror and end the part
        clearTimeout(timer);
        live.delete(u);
        speechSynthesis.cancel();
        lastCancel = performance.now();
        setTimeout(() => {
          if (!finished) attempt(true);
        }, 100);
      }, START_MS);
      // After the tab was hidden Chrome can leave synthesis paused; speak() then queues silently.
      if (speechSynthesis.paused) speechSynthesis.resume();
      speechSynthesis.speak(u);
    };
    // Already stuck: one try per part, so the queue is not held up twice as long.
    attempt(stuck);
  });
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

async function pump() {
  if (playing) return;
  playing = true;
  while (queue.length) {
    const item = queue.shift()!;
    const token = speakToken;
    if (!voicesChecked) await loadVoices();
    for (const part of splitForSpeech(item.text)) {
      // Never read Hindi with an English voice: without a Hindi voice, stay silent.
      if (!hindiVoice && DEVANAGARI.test(part)) continue;
      // Chrome sometimes silently drops a speak() issued right after cancel()
      // (e.g. "परीक्षा जमा हो चुकी है" straight after a key press). A short gap avoids it.
      const sinceCancel = performance.now() - lastCancel;
      if (sinceCancel < 80) await new Promise((r) => setTimeout(r, 80 - sinceCancel));
      if (token !== speakToken) break;
      await speakOne(part, item.rate);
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
  if (mode === "screenreader") {
    announce(text);
    return Promise.resolve();
  }
  if (!ttsSupported()) return Promise.resolve();
  return new Promise<void>((done) => {
    queue.push({ text, rate: opts.rate ?? currentRate(), done });
    void pump();
  });
}

export function repeatLast(): Promise<void> {
  return speak(lastSpoken || "अभी कुछ नहीं बोला गया।");
}

export function isSpeaking(): boolean {
  if (mode === "screenreader") return false; // the screen reader's speech is not ours to track
  return playing || queue.length > 0 || (ttsSupported() && speechSynthesis.speaking);
}

// ---- Earcons -------------------------------------------------------------------

let ctx: AudioContext | null = null;

/** Must be called from a user gesture (click / key press) to allow audio. */
export function unlockAudio() {
  try {
    ctx = ctx ?? new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
    if (ttsSupported()) {
      // A silent utterance inside the gesture unlocks speech in Chrome.
      const u = new SpeechSynthesisUtterance(" ");
      u.volume = 0;
      speechSynthesis.speak(u);
    }
  } catch {
    /* ignore */
  }
}

function tone(freq: number, ms: number, volume = 0.15, delayMs = 0) {
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.frequency.value = freq;
  gain.gain.value = volume;
  osc.connect(gain).connect(ctx.destination);
  const t = ctx.currentTime + delayMs / 1000;
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + ms / 1000);
  osc.start(t);
  osc.stop(t + ms / 1000);
}

export const beepListen = () => tone(880, 120); // high: microphone is live
export const tickStop = () => tone(440, 80, 0.1); // low: stopped listening
export const beepError = () => tone(220, 250, 0.15); // long and low: not understood
/** Three short, very low beeps: Chrome's voice has stopped (see setStuck). */
export function beepStuck() {
  for (let i = 0; i < 3; i++) tone(150, 150, 0.2, i * 250);
}
