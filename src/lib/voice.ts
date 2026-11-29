// Spoken output (Hindi text-to-speech) and earcons (beeps).

let hindiVoice: SpeechSynthesisVoice | null = null;
let lastSpoken = "";
let speakToken = 0;

export function ttsSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

/** Pick a Hindi voice, preferring a local (offline) one. */
export function loadVoices(): Promise<SpeechSynthesisVoice | null> {
  if (!ttsSupported()) return Promise.resolve(null);
  return new Promise((resolve) => {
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

// Replies go into a queue that plays in order. Any key press clears it, so the
// student can always interrupt, and the app never talks while it is listening.
interface Item { text: string; rate: number; done: () => void }
const queue: Item[] = [];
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

function speakOne(part: string, rate: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const u = new SpeechSynthesisUtterance(part);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      clearTimeout(timer);
      live.delete(u);
      if (finishCurrent === finish) finishCurrent = null;
      resolve();
    };
    finishCurrent = finish;
    live.add(u);
    u.lang = "hi-IN";
    if (hindiVoice) u.voice = hindiVoice;
    u.rate = rate;
    u.onend = finish;
    u.onerror = finish;
    // Safety net: never hang if the browser drops the 'end' event. If it is still
    // speaking when the timer runs out (slow voice), wait a little longer, up to 3 times.
    let extra = 0;
    const guard = () => {
      if (speechSynthesis.speaking && extra++ < 3) timer = setTimeout(guard, 1500);
      else finish();
    };
    timer = setTimeout(guard, 2000 + part.length * 120);
    // After the tab was hidden Chrome can leave synthesis paused; speak() then queues silently.
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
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
    // Chrome cuts off long utterances, so speak in short parts.
    const parts = splitForSpeech(item.text);
    for (const part of parts) {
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
 * Queue Hindi text to be spoken. Returns immediately-usable promise that
 * resolves when this text has finished (or was interrupted).
 */
export function speak(text: string, opts: { rate?: number; remember?: boolean } = {}): Promise<void> {
  if (opts.remember !== false) lastSpoken = text;
  onSpeak?.(text);
  if (!ttsSupported() || !text.trim()) return Promise.resolve();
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

/** Hook so the screen can show what was just spoken (for low-vision users). */
export let onSpeak: ((text: string) => void) | undefined;
export function setOnSpeak(fn: (text: string) => void) {
  onSpeak = fn;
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
export const beepError = () => tone(220, 250, 0.15);
