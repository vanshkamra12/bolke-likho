// The Hindi speech queue against a fake speechSynthesis: Devanagari is never read
// with a non-Hindi voice.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Voice = { lang: string; name: string; localService: boolean };

function fakeSynth(voices: Voice[]) {
  const spoken: { text: string; voice: Voice | undefined }[] = [];
  const synth = {
    speaking: false,
    paused: false,
    getVoices: () => voices,
    speak(u: { text: string; voice?: Voice; onend?: () => void }) {
      spoken.push({ text: u.text, voice: u.voice });
      setTimeout(() => u.onend?.(), 1);
    },
    cancel() {},
    resume() {},
    addEventListener() {},
    removeEventListener() {},
  };
  return { synth, spoken };
}

async function loadWith(voices: Voice[]) {
  vi.resetModules();
  const { synth, spoken } = fakeSynth(voices);
  const g = globalThis as any;
  g.window = { speechSynthesis: synth };
  g.speechSynthesis = synth;
  g.SpeechSynthesisUtterance = class {
    text: string;
    voice?: Voice;
    lang = "";
    rate = 1;
    onend?: () => void;
    onerror?: () => void;
    constructor(t: string) {
      this.text = t;
    }
  };
  const voice = await import("./voice");
  return { voice, spoken };
}

describe("Hindi voice", () => {
  beforeEach(() => vi.useRealTimers());
  afterEach(() => {
    const g = globalThis as any;
    delete g.window;
    delete g.speechSynthesis;
    delete g.SpeechSynthesisUtterance;
  });

  it("speaks Hindi with the Hindi voice", async () => {
    const { voice, spoken } = await loadWith([
      { lang: "en-US", name: "Samantha", localService: true },
      { lang: "hi-IN", name: "Lekha", localService: true },
    ]);
    await voice.speak("प्रश्न 1 में लिख लिया।");
    expect(spoken.map((s) => [s.text, s.voice?.name])).toEqual([["प्रश्न 1 में लिख लिया।", "Lekha"]]);
    expect(voice.hindiVoiceMissing()).toBe(false);
  });

  it("with no Hindi voice, Devanagari is never spoken (no English voice reading Hindi)", async () => {
    const { voice, spoken } = await loadWith([{ lang: "en-US", name: "Samantha", localService: true }]);
    await voice.speak("प्रश्न 1 में लिख लिया।");
    expect(spoken).toEqual([]);
    expect(voice.hindiVoiceMissing()).toBe(true);
    // The reply is still shown on screen and "दोहराओ" still knows it.
    await voice.speak("OK");
    expect(spoken.map((s) => s.text)).toEqual(["OK"]); // text with no Devanagari may use the default voice
  });
});

// Chrome's voice can stop for the whole browser: speak() is accepted, nothing starts.
describe("stuck voice watchdog", () => {
  function stubSynth() {
    const calls: string[] = [];
    const state = { starts: false };
    const synth = {
      speaking: false,
      paused: false,
      getVoices: () => [{ lang: "hi-IN", name: "Lekha", localService: true }],
      speak(u: { text: string; onstart?: (() => void) | null; onend?: (() => void) | null }) {
        calls.push(`speak ${u.text}`);
        if (!state.starts) return; // accepted, never started, never ended
        setTimeout(() => u.onstart?.(), 10);
        setTimeout(() => u.onend?.(), 20);
      },
      cancel() {
        calls.push("cancel");
      },
      resume() {},
      addEventListener() {},
      removeEventListener() {},
    };
    const g = globalThis as any;
    g.window = { speechSynthesis: synth };
    g.speechSynthesis = synth;
    g.SpeechSynthesisUtterance = class {
      text: string;
      constructor(t: string) {
        this.text = t;
      }
    };
    return { calls, state };
  }

  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    const g = globalThis as any;
    delete g.window;
    delete g.speechSynthesis;
    delete g.SpeechSynthesisUtterance;
  });

  it("cancels and retries once after 3 s, then marks the voice stuck; a later start clears it", async () => {
    const { calls, state } = stubSynth();
    const voice = await import("./voice");
    const changes: boolean[] = [];
    voice.onVoiceStuck((s) => changes.push(s));

    const first = voice.speak("प्रश्न 1।");
    await vi.advanceTimersByTimeAsync(2900);
    expect(calls).toEqual(["speak प्रश्न 1।"]);
    await vi.advanceTimersByTimeAsync(300); // 3 s without onstart: cancel, 100 ms, retry
    expect(calls).toEqual(["speak प्रश्न 1।", "cancel", "speak प्रश्न 1।"]);
    expect(voice.voiceStuck()).toBe(false);
    await vi.advanceTimersByTimeAsync(3000); // the retry did not start either
    await first;
    expect(voice.voiceStuck()).toBe(true);
    expect(changes).toEqual([true]);
    expect(console.warn).toHaveBeenCalledTimes(1);

    // While stuck, a reply gets one try (no retry), and the earcon is not repeated.
    calls.length = 0;
    const second = voice.speak("प्रश्न 2।");
    await vi.advanceTimersByTimeAsync(3100);
    await second;
    expect(calls).toEqual(["speak प्रश्न 2।"]);
    expect(changes).toEqual([true]);

    // Chrome speaks again (e.g. after a restart of the voice): the stuck state clears.
    state.starts = true;
    calls.length = 0;
    const third = voice.speak("प्रश्न 3।");
    await vi.advanceTimersByTimeAsync(100);
    await third;
    expect(calls).toEqual(["speak प्रश्न 3।"]);
    expect(voice.voiceStuck()).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it("a retry that starts is not stuck", async () => {
    const { calls, state } = stubSynth();
    const voice = await import("./voice");
    const done = voice.speak("नमस्ते।");
    await vi.advanceTimersByTimeAsync(3050);
    state.starts = true; // the retry, 100 ms after cancel(), starts
    await vi.advanceTimersByTimeAsync(200);
    await done;
    expect(calls).toEqual(["speak नमस्ते।", "cancel", "speak नमस्ते।"]);
    expect(voice.voiceStuck()).toBe(false);
  });

  it("a short reply that never starts is retried and marked stuck too", async () => {
    const { calls } = stubSynth();
    const voice = await import("./voice");
    const done = voice.speak("हाँ।"); // its end-safety-net alone would fire at 2.5 s
    await vi.advanceTimersByTimeAsync(6300);
    await done;
    expect(calls).toEqual(["speak हाँ।", "cancel", "speak हाँ।"]);
    expect(voice.voiceStuck()).toBe(true);
  });

  it("a key press during the wait stops it without a retry", async () => {
    const { calls } = stubSynth();
    const voice = await import("./voice");
    const done = voice.speak("नमस्ते।");
    await vi.advanceTimersByTimeAsync(500);
    voice.stopSpeaking();
    await done;
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toEqual(["speak नमस्ते।", "cancel"]);
    expect(voice.voiceStuck()).toBe(false);
  });

  it("screen-reader mode clears the stuck state (it does not use Chrome's voice)", async () => {
    stubSynth();
    const voice = await import("./voice");
    const done = voice.speak("नमस्ते।");
    await vi.advanceTimersByTimeAsync(6300);
    await done;
    expect(voice.voiceStuck()).toBe(true);
    voice.setVoiceMode("screenreader");
    expect(voice.voiceStuck()).toBe(false);
  });
});
