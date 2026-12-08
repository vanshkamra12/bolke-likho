// WebSpeechEngine against a fake that behaves like Chrome's continuous recogniser:
// e.results is the whole session list, sessions end on their own, errors precede onend.
import { beforeEach, describe, expect, it } from "vitest";
import { WebSpeechEngine } from "./speech";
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

  it("on-device mode sets processLocally, and a failure that never sends 'end' cannot hang", async () => {
    const e = new WebSpeechEngine({ local: true });
    expect(e.name).toBe("Chrome on-device");
    await e.start();
    expect((last() as any).processLocally).toBe(true);
    // Chrome 158: language-not-supported, then no onend at all.
    last().running = false;
    last().onerror?.({ error: "language-not-supported" });
    const t0 = Date.now();
    const h = await e.stop();
    expect(Date.now() - t0).toBeLessThan(100); // not the 2 s final-result wait
    expect(h).toEqual({ text: "", confidence: 0, error: "unavailable" });
    // The default engine never asks for on-device recognition.
    const online = new WebSpeechEngine();
    await online.start();
    expect((last() as any).processLocally).toBeUndefined();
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
