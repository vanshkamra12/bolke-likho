// WebSpeechEngine against a fake that behaves like Chrome's continuous recogniser:
// e.results is the whole session list, sessions end on their own, errors precede onend.
import { beforeEach, describe, expect, it } from "vitest";
import {
  classifyBrowser,
  isFatalRecognitionError,
  micErrorMessage,
  pickRecordingType,
  recognitionErrorMessage,
  WebSpeechEngine,
  type BrowserSignals,
} from "./speech";
import { splitForSpeech } from "./voice";

type Row = [text: string, isFinal: boolean, confidence?: number];

class FakeRec {
  static all: FakeRec[] = [];
  onresult: any;
  onerror: any;
  onend: any;
  onstart: any;
  onaudiostart: any;
  running = false;
  starts = 0;
  constructor() {
    FakeRec.all.push(this);
  }
  start() {
    if (this.running) throw new Error("InvalidStateError");
    this.running = true;
    this.starts++;
    queueMicrotask(() => this.onaudiostart?.());
  }
  stop() {
    if (!this.running) return; // like Chrome: no second onend
    this.running = false;
    setTimeout(() => this.onend?.(), 0);
  }
  abort() {
    if (!this.running) return;
    this.running = false;
    this.onerror?.({ error: "aborted" });
    this.onend?.();
  }
  emit(rows: Row[]) {
    const results = rows.map(([t, f, c]) => Object.assign([{ transcript: t, confidence: c ?? 0.9 }], { isFinal: f }));
    this.onresult?.({ resultIndex: 0, results });
  }
  /** Chrome ends the session by itself (pause, error, ~60 s limit). */
  end(error?: string) {
    this.running = false;
    if (error) this.onerror?.({ error });
    this.onend?.();
  }
}

const last = () => FakeRec.all[FakeRec.all.length - 1];

beforeEach(() => {
  FakeRec.all = [];
  (globalThis as any).window = { webkitSpeechRecognition: FakeRec };
});

describe("WebSpeechEngine (continuous mode, Chrome-like)", () => {
  it("does not duplicate a final result that is delivered twice", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    last().emit([["पहला वाक्य", true]]);
    last().emit([["पहला वाक्य", true], ["दूसरा", false]]);
    last().emit([["पहला वाक्य", true], ["दूसरा वाक्य", true]]);
    last().emit([["पहला वाक्य", true], ["दूसरा वाक्य", true]]);
    const h = await e.stop();
    expect(h.text).toBe("पहला वाक्य दूसरा वाक्य");
  });

  it("keeps listening after 'no-speech' while the key is held", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    last().emit([["सोचकर", true]]);
    last().end("no-speech"); // she paused for ~8 s
    expect(last().starts).toBe(2); // restarted on the same instance
    last().emit([["फिर बोला", false]]); // new session: results start again from 0
    const h = await e.stop();
    expect(h.text).toBe("सोचकर फिर बोला");
    expect(h.error).toBeUndefined();
  });

  it("keeps an interim that Chrome never finalised when the session ends", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    last().emit([["अधूरा", false]]);
    last().end(); // Chrome ended on a pause; engine restarts
    last().emit([["बाकी", true]]);
    const h = await e.stop();
    expect(h.text).toBe("अधूरा बाकी");
  });

  it("stops at once after a network error instead of waiting for onend", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    last().end("network");
    expect(last().starts).toBe(1); // no restart on a fatal error
    const t0 = Date.now();
    const h = await e.stop();
    expect(Date.now() - t0).toBeLessThan(200);
    expect(h.error).toBe("network");
  });

  it("ignores late events from the previous hold's instance", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    const old = last();
    e.abort(); // a too-short hold
    await e.start();
    const cur = last();
    expect(cur).not.toBe(old);
    // The old instance fires late (Chrome does this when a newer session starts).
    old.onresult?.({ resultIndex: 0, results: [Object.assign([{ transcript: "पुराना", confidence: 0.9 }], { isFinal: true })] });
    old.onend?.();
    expect(old.starts).toBe(1); // it must not restart and steal the mic
    cur.emit([["नया", true]]);
    const h = await e.stop();
    expect(h.text).toBe("नया");
  });

  it("reports the lowest known confidence and treats 0 as unknown", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    last().emit([["एक", true, 0.8], ["दो", true, 0], ["तीन", true, 0.55]]);
    const h = await e.stop();
    expect(h.confidence).toBeCloseTo(0.55);
  });
});

describe("WebSpeechEngine failures in browsers without a speech service", () => {
  it("maps service-not-allowed and language-not-supported to their own fatal codes", async () => {
    for (const code of ["service-not-allowed", "language-not-supported", "audio-capture"]) {
      const e = new WebSpeechEngine();
      await e.start();
      last().end(code);
      expect(last().starts).toBe(1);
      const h = await e.stop();
      expect(h.error).toBe(code);
      expect(isFatalRecognitionError(h.error)).toBe(true);
    }
  });

  it("reports 'unavailable' when sessions keep ending at once with nothing heard (Dia, Arc)", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    const rec = last();
    for (let i = 0; i < 5; i++) if (rec.running) rec.end();
    expect(rec.starts).toBe(3); // stopped restarting instead of looping 50 times
    const h = await e.stop();
    expect(h.error).toBe("unavailable");
  });

  it("reports 'unavailable' when there is no SpeechRecognition at all (Firefox)", async () => {
    (globalThis as any).window = {};
    const e = new WebSpeechEngine();
    await e.start(); // must not throw
    const h = await e.stop();
    expect(h).toEqual({ text: "", confidence: 0, error: "unavailable" });
  });

  it("tells 'no-speech' apart from hearing nothing at all", async () => {
    const e = new WebSpeechEngine();
    await e.start();
    expect((await e.stop()).error).toBe("nothing");
    const e2 = new WebSpeechEngine();
    await e2.start();
    last().onerror?.({ error: "no-speech" });
    expect((await e2.stop()).error).toBe("no-speech");
    expect(isFatalRecognitionError("no-speech")).toBe(false);
    expect(isFatalRecognitionError("nothing")).toBe(false);
  });
});

describe("browser detection", () => {
  const sig = (ua: string, brands: string[] = [], extra: Partial<BrowserSignals> = {}): BrowserSignals => ({
    ua,
    brands,
    hasRecognition: true,
    ...extra,
  });
  const CHROME_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

  it("trusts Google Chrome and Microsoft Edge", () => {
    expect(classifyBrowser(sig(CHROME_UA, ["Not.A/Brand", "Chromium", "Google Chrome"]))).toMatchObject({ name: "Google Chrome", support: "yes", supported: true });
    expect(classifyBrowser(sig(`${CHROME_UA} Edg/158.0.0.0`, ["Chromium", "Microsoft Edge"]))).toMatchObject({ name: "Microsoft Edge", support: "yes" });
    expect(classifyBrowser(sig(CHROME_UA.replace("Chrome/", "HeadlessChrome/"), ["Chromium"])).support).toBe("yes");
  });

  it("rejects Chromium browsers without Google's speech service", () => {
    // Dia: "Not.A/Brand 24, Chromium 158", no Chrome brand, Chrome-like UA.
    expect(classifyBrowser(sig(CHROME_UA, ["Not.A/Brand", "Chromium"]))).toMatchObject({ support: "no", supported: false });
    expect(classifyBrowser(sig(CHROME_UA, ["Chromium", "Google Chrome"], { brave: true })).name).toBe("Brave");
    expect(classifyBrowser(sig(CHROME_UA, ["Chromium", "Google Chrome"], { arc: true })).name).toBe("Arc");
    expect(classifyBrowser(sig(`${CHROME_UA} OPR/120.0.0.0`, ["Chromium", "Opera"])).name).toBe("Opera");
    expect(classifyBrowser(sig(`${CHROME_UA} Vivaldi/7.0`, ["Chromium"])).support).toBe("no");
    expect(classifyBrowser(sig(CHROME_UA.replace("Chrome/", "Chromium/158.0 Chrome/"))).support).toBe("no");
  });

  it("says Safari may work, and Firefox does not", () => {
    const safari = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
    expect(classifyBrowser(sig(safari))).toMatchObject({ name: "Safari", support: "maybe" });
    expect(classifyBrowser(sig(safari, [], { hasRecognition: false })).support).toBe("no");
    const ff = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
    expect(classifyBrowser(sig(ff, [], { hasRecognition: false }))).toMatchObject({ name: "Firefox", support: "no" });
    expect(classifyBrowser(sig(CHROME_UA, ["Chromium", "Google Chrome"], { hasRecognition: false })).support).toBe("no");
  });
});

describe("error messages for the teacher", () => {
  const dia = classifyBrowser({ ua: "Chrome/158.0", brands: ["Chromium"], hasRecognition: true });
  const chrome = classifyBrowser({ ua: "Chrome/158.0", brands: ["Google Chrome"], hasRecognition: true });

  it("blames the browser for a network error only where it has no speech service", () => {
    expect(recognitionErrorMessage("network", dia)).toMatch(/not available in this browser.*Google Chrome or Microsoft Edge/);
    expect(recognitionErrorMessage("network", chrome)).toMatch(/internet/);
  });

  it("has a clear message for every outcome", () => {
    expect(recognitionErrorMessage("not-allowed", chrome)).toMatch(/allow the microphone/);
    expect(recognitionErrorMessage("language-not-supported")).toMatch(/Hindi/);
    expect(recognitionErrorMessage("no-speech")).toMatch(/No speech detected/);
    expect(recognitionErrorMessage("aborted")).toMatch(/interrupted/);
    expect(recognitionErrorMessage("nothing")).toMatch(/Nothing heard/);
  });

  it("explains each microphone failure", () => {
    expect(micErrorMessage({ name: "NotAllowedError" })).toMatch(/blocked/);
    expect(micErrorMessage({ name: "NotFoundError" })).toMatch(/No microphone found/);
    expect(micErrorMessage({ name: "NotReadableError" })).toMatch(/in use by another app/);
  });
});

describe("pickRecordingType", () => {
  it("picks webm/opus in Chrome, mp4 in Safari, and nothing if unknown", () => {
    expect(pickRecordingType((t) => t.startsWith("audio/webm"))).toBe("audio/webm;codecs=opus");
    expect(pickRecordingType((t) => t === "audio/mp4")).toBe("audio/mp4");
    expect(pickRecordingType((t) => t.startsWith("audio/ogg"))).toBe("audio/ogg;codecs=opus");
    expect(pickRecordingType(() => false)).toBe("");
  });
});

describe("splitForSpeech", () => {
  it("splits by sentence", () => {
    expect(splitForSpeech("प्रश्न 1। प्रकाश संश्लेषण क्या है?")).toEqual(["प्रश्न 1।", "प्रकाश संश्लेषण क्या है?"]);
  });

  it("breaks a long unpunctuated sentence into short parts without losing words", () => {
    const long = Array.from({ length: 80 }, (_, i) => `शब्द${i}`).join(" ");
    const parts = splitForSpeech(long);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.every((p) => p.length <= 160)).toBe(true);
    expect(parts.join(" ")).toBe(long);
  });
});
