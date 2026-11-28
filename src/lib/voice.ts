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
    speechSynthesis.onvoiceschanged = () => {
      pick();
      resolve(hindiVoice);
    };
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

/** Stop any speech now and drop everything queued. */
export function stopSpeaking() {
  speakToken++;
  while (queue.length) queue.shift()!.done();
  if (ttsSupported()) speechSynthesis.cancel();
}

function speakOne(part: string, rate: number): Promise<void> {
  return new Promise<void>((resolve) => {
    const u = new SpeechSynthesisUtterance(part);
    u.lang = "hi-IN";
    if (hindiVoice) u.voice = hindiVoice;
    u.rate = rate;
    u.onend = () => resolve();
    u.onerror = () => resolve();
    // Safety net: never hang if the browser drops the 'end' event.
    setTimeout(resolve, 2000 + part.length * 120);
    speechSynthesis.speak(u);
  });
}

async function pump() {
  if (playing) return;
  playing = true;
  while (queue.length) {
    const item = queue.shift()!;
    const token = speakToken;
    // Chrome cuts off long utterances, so speak sentence by sentence.
    const parts = item.text.split(/(?<=[।?!.])\s+/).filter((p) => p.trim());
    for (const part of parts) {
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
