// Spoken output (Hindi text-to-speech) and earcons (beeps).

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
  if (!ttsSupported()) return Promise.resolve(null);
  return new Promise((resolve) => {
    // A previous page or tab can leave Chrome's speech queue stuck; nothing we
    // queue would ever play. Clearing it once at start-up costs nothing.
    if (!engineReset) {
      engineReset = true;
      speechSynthesis.cancel();
    }
    const pick = () => {
      const voices = speechSynthesis.getVoices();
      const hindi = voices.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith("hi"));
      const ordered = [...hindi.filter((v) => v.localService), ...hindi.filter((v) => !v.localService)];
      hindiVoice = ordered[0] ?? null;
      candidates = ordered.length ? ordered : [null];
      candidateIndex = 0;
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

/** Name of the voice replies are spoken in right now, for the setup screen. */
export function currentVoiceName(): string {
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

function speakOne(part: string, rate: number): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let current: SpeechSynthesisUtterance | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (current) live.delete(current);
      if (finishCurrent === finish) finishCurrent = null;
      resolve();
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
          setVoiceProblem(true);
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
  if (!ttsSupported()) return { ok: false, voice: "none", detail: "This browser has no speech synthesis." };
  await loadVoices();
  stopSpeaking();
  lastVoiceError = "";
  candidateIndex = 0; // a fresh test tries every voice again
  await speak("नमस्ते। आवाज़ ठीक है।");
  const all = speechSynthesis.getVoices();
  const hindi = all.filter((v) => v.lang.toLowerCase().replace("_", "-").startsWith("hi"));
  const names = hindi.map((v) => `${v.name}${v.localService ? "" : " (online)"}`).join(", ") || "none";
  const detail = `Voices on this computer: ${all.length}; Hindi: ${names}.${lastVoiceError ? ` Last error: ${lastVoiceError}.` : ""}`;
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

async function pump() {
  if (playing) return;
  playing = true;
  while (queue.length) {
    const item = queue.shift()!;
    const token = speakToken;
    for (const part of splitForSpeech(item.text)) {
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

// ---- Earcons -------------------------------------------------------------------

let ctx: AudioContext | null = null;

/** Must be called from a user gesture (click / key press) to allow audio. */
export function unlockAudio() {
  try {
    ctx = ctx ?? new AudioContext();
    if (ctx.state === "suspended") void ctx.resume();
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
