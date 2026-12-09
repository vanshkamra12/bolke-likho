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
