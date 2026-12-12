// ExamController with the browser parts (speech engine, recorder, voice, storage)
// replaced by fakes, so the listening rules can be checked step by step.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExamState } from "../types";

vi.mock("./voice", () => ({
  speak: vi.fn(() => Promise.resolve()),
  stopSpeaking: vi.fn(),
  beepError: vi.fn(),
  beepListen: vi.fn(),
  tickStop: vi.fn(),
  isSpeaking: () => false,
  loadVoices: vi.fn(() => Promise.resolve(null)),
  repeatLast: vi.fn(() => Promise.resolve()),
  unlockAudio: vi.fn(),
  setVoiceMode: vi.fn(),
  changeRate: vi.fn(() => true),
  currentRate: () => 0.9,
}));
vi.mock("./storage", () => ({
  saveAudio: vi.fn(() => Promise.resolve(true)),
  saveState: vi.fn(),
  loadAudio: vi.fn(async () => new Blob(["kept clip"])),
  markAlive: vi.fn(),
  lastAlive: vi.fn(() => null),
}));
vi.mock("./speech", () => {
  class FakeEngine {
    static last: FakeEngine;
    onInterim?: (t: string) => void;
    onFinal?: () => void;
    next: { text: string; confidence: number; error?: string } = { text: "", confidence: 0 };
    mode = "online";
    localStatus = "available";
    get localReady() {
      return this.localStatus === "available";
    }
    get name() {
      return this.mode === "offline" ? "Chrome on-device" : "Chrome online";
    }
    setMode = vi.fn((m: string) => {
      this.mode = m;
    });
    recogniseClip = vi.fn(async (_blob: Blob, _mode: string) => ({ text: "", confidence: 0 }) as { text: string; confidence: number; error?: string });
    constructor() {
      FakeEngine.last = this;
    }
    start = vi.fn(async () => {});
    stop = vi.fn(async () => {
      const h = this.next;
      this.next = { text: "", confidence: 0 };
      return h;
    });
    abort = vi.fn();
  }
  class FakeRecorder {
    static clip: Blob | null = null; // what stop() returns
    static lvl = 0; // microphone level
    ready = true;
    init = vi.fn(async () => {});
    ensureLive = vi.fn(async () => {});
    resume = vi.fn();
    close = vi.fn();
    start = vi.fn();
    stop = vi.fn(async () => FakeRecorder.clip);
    level = () => FakeRecorder.lvl;
  }
  return {
    ChromeEngine: FakeEngine,
    SarvamEngine: FakeEngine,
    Recorder: FakeRecorder,
    installLocalHindi: vi.fn(async () => true),
    internetReachable: vi.fn(async () => true),
    localEngineWorks: vi.fn(async () => false),
    speechServiceReady: vi.fn(async () => true),
    localHindiStatus: vi.fn(async () => "available"),
  };
});

import { ExamController } from "./exam";
import * as speech from "./speech";
import * as voice from "./voice";
import * as storage from "./storage";

type Fake = {
  next: { text: string; confidence: number; error?: string };
  onInterim?: (t: string) => void;
  onFinal?: () => void;
  start: any;
  stop: any;
  mode: string;
  localStatus: string;
  setMode: any;
  recogniseClip: any;
};
const engine = () => (speech.ChromeEngine as unknown as { last: Fake }).last;
const setClip = (b: Blob | null) => ((speech.Recorder as unknown as { clip: Blob | null }).clip = b);
const setLevel = (l: number) => ((speech.Recorder as unknown as { lvl: number }).lvl = l);
const CLIP = new Blob(["x".repeat(6000)]);
const spoken = () => vi.mocked(voice.speak).mock.calls.map((c) => c[0]);

function makeState(over: Partial<ExamState["config"]> = {}): ExamState {
  return {
    status: "running",
    config: {
      studentName: "सीमा",
      rollNo: "",
      testTitle: "Test",
      minutes: 10,
      questions: [
        { n: 1, text: "पहला प्रश्न" },
        { n: 2, text: "दूसरा प्रश्न" },
      ],
      glossary: [],
      engine: "webspeech",
      ...over,
    },
    current: 1,
    segments: [],
    log: [],
    announced: [],
    startedAt: Date.now(),
  };
}

/** Press the key, speak for `ms`, press again. */
async function listen(c: ExamController, kind: "dictate" | "command", text: string, ms = 1500) {
  await c.toggle(kind);
  await vi.advanceTimersByTimeAsync(ms);
  engine().next = { text, confidence: 0.9 };
  await c.toggle(kind);
}

const lines = (c: ExamController) => c.snapshot().state.segments.filter((s) => !s.deleted).map((s) => s.words.join(" "));

describe("listening by tapping keys", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  it("never speaks while the mic is open; held replies follow once it closes", async () => {
    const c = new ExamController(makeState());
    await c.toggle("dictate");
    c.whereAmI();
    await vi.advanceTimersByTimeAsync(1000);
    expect(voice.speak).not.toHaveBeenCalled();
    engine().next = { text: "पौधे हरे होते हैं", confidence: 0.9 };
    await c.toggle("dictate");
    expect(spoken()).toEqual(["प्रश्न 1, कुल 2। अभी कुछ नहीं लिखा। 10 मिनट बचे हैं।", "प्रश्न 1 में लिख लिया।"]);
    expect(lines(c)).toEqual(["पौधे हरे होते हैं"]);
  });

  it("a command ends by itself 1.2 s after her last words", async () => {
    const c = new ExamController(makeState());
    await c.toggle("command");
    engine().next = { text: "अगला प्रश्न", confidence: 0.9 };
    engine().onFinal?.();
    await vi.advanceTimersByTimeAsync(1000);
    engine().onInterim?.("अगला प्रश्न और"); // still speaking: wait again
    await vi.advanceTimersByTimeAsync(1100);
    expect(engine().stop).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(engine().stop).toHaveBeenCalledTimes(1);
    expect(spoken()).toContain("प्रश्न 2। दूसरा प्रश्न");
    expect(c.snapshot().listening).toBe(null);
  });

  it("a command with nothing said ends after 8 s", async () => {
    const c = new ExamController(makeState());
    await c.toggle("command");
    await vi.advanceTimersByTimeAsync(7900);
    expect(c.snapshot().listening).toBe("command");
    await vi.advanceTimersByTimeAsync(100);
    expect(c.snapshot().listening).toBe(null);
    expect(spoken()).toEqual(["कुछ सुनाई नहीं दिया, दोबारा बोलिए।"]);
  });

  it("a dictation ends at 180 s (28 s with Sarvam), keeps her words and tells her", async () => {
    for (const [engineKind, limit] of [
      ["webspeech", 180_000],
      ["sarvam", 28_000],
    ] as const) {
      vi.clearAllMocks();
      const c = new ExamController(makeState({ engine: engineKind }));
      await c.toggle("dictate");
      engine().next = { text: "बहुत लंबा उत्तर", confidence: 0.9 };
      await vi.advanceTimersByTimeAsync(limit - 100);
      expect(c.snapshot().listening, engineKind).toBe("dictate");
      await vi.advanceTimersByTimeAsync(100);
      expect(c.snapshot().listening, engineKind).toBe(null);
      expect(lines(c)).toEqual(["बहुत लंबा उत्तर"]);
      expect(spoken().at(-1)).toBe("माइक बंद हो गया। आगे बोलने के लिए फिर स्पेस दबाइए।");
    }
  });

  it("a quick double tap with nothing heard is silent", async () => {
    const c = new ExamController(makeState());
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(300);
    await c.toggle("dictate");
    expect(voice.speak).not.toHaveBeenCalled();
    expect(lines(c)).toEqual([]);
  });

  it("Enter during a dictation ends the dictation and starts nothing else", async () => {
    const c = new ExamController(makeState());
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(1000);
    engine().next = { text: "सूरज से ऊर्जा मिलती है", confidence: 0.9 };
    await c.toggle("command");
    expect(lines(c)).toEqual(["सूरज से ऊर्जा मिलती है"]);
    expect(c.snapshot().listening).toBe(null);
    expect(engine().start).toHaveBeenCalledTimes(1);
  });

  it("undo says where she is: 'वापस आ गया, प्रश्न 2 में।'", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "पौधे भोजन बनाते हैं");
    await listen(c, "command", "अगला प्रश्न");
    await listen(c, "dictate", "विद्रोह 1857 में हुआ");
    await listen(c, "command", "इसे हटाओ");
    await listen(c, "command", "वापस लाओ");
    expect(spoken().at(-1)).toBe("वापस आ गया, प्रश्न 2 में।");
    expect(lines(c)).toEqual(["पौधे भोजन बनाते हैं", "विद्रोह 1857 में हुआ"]);
  });

  it("reads and deletes any line by number, and undo brings it back", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "पहली बात");
    await listen(c, "dictate", "दूसरी बात");
    await listen(c, "dictate", "तीसरी बात");
    await listen(c, "command", "लाइन 2 सुनाओ");
    expect(spoken().at(-1)).toBe("लाइन 2। दूसरी बात");
    await listen(c, "command", "लाइन दो हटाओ");
    expect(lines(c)).toEqual(["पहली बात", "तीसरी बात"]);
    await listen(c, "command", "वापस लाओ");
    expect(lines(c)).toEqual(["पहली बात", "दूसरी बात", "तीसरी बात"]);
    expect(spoken().at(-1)).toBe("वापस आ गया, प्रश्न 1 में।");
    await listen(c, "command", "लाइन 9 सुनाओ");
    expect(spoken().at(-1)).toBe("लाइन 9 नहीं है। इस प्रश्न में 3 लाइनें हैं।");
    expect(c.snapshot().state.log.map((l) => l.detail)).toContain("Deleted Q1 line 2: दूसरी बात");
  });

  it("'प्रश्न 2 हटाओ' never deletes: it asks 'क्या आप लाइन 2 हटाना चाहती हैं?' first, with Enter or Space", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "पहली बात");
    await listen(c, "dictate", "दूसरी बात");
    await listen(c, "command", "प्रश्न 2 हटाओ");
    expect(spoken().at(-1)).toBe("क्या आप लाइन 2 हटाना चाहती हैं? हाँ या नहीं।");
    expect(lines(c)).toEqual(["पहली बात", "दूसरी बात"]);
    await listen(c, "command", "नहीं");
    expect(lines(c)).toEqual(["पहली बात", "दूसरी बात"]);
    await listen(c, "command", "प्रश्न दो हटाओ");
    await listen(c, "command", "हाँ");
    expect(lines(c)).toEqual(["पहली बात"]);
    // Said with Space: "was that a command?", then the same question; nothing is written.
    await listen(c, "dictate", "प्रश्न 1 हटाओ");
    expect(spoken().at(-1)).toBe("क्या यह आदेश था? हाँ या नहीं।");
    await listen(c, "command", "हाँ");
    expect(spoken().at(-1)).toBe("क्या आप लाइन 1 हटाना चाहती हैं? हाँ या नहीं।");
    await listen(c, "command", "नहीं");
    expect(lines(c)).toEqual(["पहली बात"]);
  });

  it("'अगला प्रश्न पढ़ो' goes to the next question, 'पिछला प्रश्न पढ़ो' to the previous", async () => {
    const c = new ExamController(makeState());
    await listen(c, "command", "अगला प्रश्न पढ़ो");
    expect(c.snapshot().state.current).toBe(2);
    await listen(c, "command", "पिछला प्रश्न पढ़ो");
    expect(c.snapshot().state.current).toBe(1);
  });

  it("a dictated हाँ/नहीं answers the open question instead of becoming a line", async () => {
    const c = new ExamController(makeState());
    // A low-confidence line is read back and she is asked "सही है?".
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(1500);
    engine().next = { text: "सूरज की रोशनी", confidence: 0.4 };
    await c.toggle("dictate");
    expect(c.snapshot().waitingFor).toBe("lowConfidence");
    await listen(c, "dictate", "हां"); // Space instead of Enter
    expect(lines(c)).toEqual(["सूरज की रोशनी"]);
    expect(spoken().at(-1)).toBe("ठीक है।");
    expect(c.snapshot().waitingFor).toBe(null);

    // The same with नहीं: the read-back line is removed, nothing new is written.
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(1500);
    engine().next = { text: "गलत सुनी बात", confidence: 0.4 };
    await c.toggle("dictate");
    await listen(c, "dictate", "नहीं");
    expect(lines(c)).toEqual(["सूरज की रोशनी"]);
    expect(spoken().at(-1)).toBe("हटा दिया, दोबारा बोलिए।");

    // With no question open, an answer that merely contains नहीं is written.
    await listen(c, "dictate", "नहीं होता");
    expect(lines(c)).toEqual(["सूरज की रोशनी", "नहीं होता"]);
  });

  it("a command said with Space is asked about, not written", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "पहली बात");
    await listen(c, "dictate", "दूसरी बात");
    await listen(c, "dictate", "Line one attack");
    expect(spoken().at(-1)).toBe("क्या यह आदेश था? हाँ या नहीं।");
    expect(lines(c)).toEqual(["पहली बात", "दूसरी बात"]);
    await listen(c, "command", "हाँ");
    expect(lines(c)).toEqual(["दूसरी बात"]); // ran "लाइन 1 हटाओ"

    // नहीं: it was her answer after all, so it is written as said.
    await listen(c, "dictate", "लाइन 1 हटाओ");
    expect(c.snapshot().waitingFor).toBe("wasCommand");
    await listen(c, "dictate", "नहीं"); // the reply itself may come with Space too
    expect(lines(c)).toEqual(["दूसरी बात", "लाइन 1 हटाओ"]);
  });

  it("'समझ नहीं आया' shows and logs what the recogniser heard", async () => {
    const c = new ExamController(makeState());
    await listen(c, "command", "आज मौसम अच्छा है");
    expect(spoken().at(-1)).toBe("समझ नहीं आया। सुना: 'आज मौसम अच्छा है'।");
    expect(c.snapshot().heardUnclear).toBe("आज मौसम अच्छा है");
    expect(c.snapshot().state.log.at(-1)?.detail).toBe("Not understood: “आज मौसम अच्छा है”");
    await c.toggle("dictate"); // cleared when she next speaks
    expect(c.snapshot().heardUnclear).toBe("");
  });

  it("Enter with 6+ words and no command: asks to write it; हाँ writes it with its audio, like a Space dictation", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    await listen(c, "command", "पौधे सूर्य के प्रकाश से भोजन बनाते हैं");
    setClip(null);
    expect(spoken().at(-1)).toBe("क्या इसे उत्तर में लिखूँ? हाँ या नहीं।");
    expect(spoken().join(" ")).not.toContain("समझ नहीं आया");
    expect(c.snapshot().waitingFor).toBe("enterAnswer");
    expect(lines(c)).toEqual([]);
    await listen(c, "command", "हाँ");
    expect(lines(c)).toEqual(["पौधे सूर्य के प्रकाश से भोजन बनाते हैं"]);
    expect(spoken().at(-1)).toBe("प्रश्न 1 में लिख लिया।");
    const seg = c.snapshot().state.segments[0];
    expect(seg.hasAudio).toBe(true);
    const storage = await import("./storage");
    expect(storage.saveAudio).toHaveBeenCalledWith(seg.id, CLIP);
    // Labelled like a Space dictation's line from the same engine.
    await listen(c, "dictate", "स्पेस से बोला वाक्य");
    expect(seg.engine).toBeTruthy();
    expect(seg.engine).toBe(c.snapshot().state.segments[1].engine);
  });

  it("Enter with 6+ words, then नहीं: nothing written", async () => {
    const c = new ExamController(makeState());
    await listen(c, "command", "आज मौसम बहुत अच्छा है और धूप निकली है");
    expect(c.snapshot().waitingFor).toBe("enterAnswer");
    await listen(c, "command", "नहीं");
    expect(lines(c)).toEqual([]);
    expect(spoken().at(-1)).toBe("ठीक है, कुछ नहीं किया।");
    expect(c.snapshot().waitingFor).toBeNull();
  });

  it("Enter with 5 words, or 6+ before the exam starts: still 'समझ नहीं आया'", async () => {
    const c = new ExamController(makeState());
    await listen(c, "command", "आज मौसम बहुत अच्छा है");
    expect(spoken().at(-1)).toBe("समझ नहीं आया। सुना: 'आज मौसम बहुत अच्छा है'।");
    const r = new ExamController({ ...makeState(), status: "ready" });
    await listen(r, "command", "आज मौसम बहुत अच्छा है और धूप निकली है");
    expect(spoken().at(-1)).toBe("समझ नहीं आया। सुना: 'आज मौसम बहुत अच्छा है और धूप निकली है'।");
    expect(r.snapshot().waitingFor).toBeNull();
  });

  it("a command not understood and said in English ends with 'मदद के लिए बोलिए: help.'", async () => {
    const c = new ExamController(makeState());
    await listen(c, "command", "I am not sure");
    expect(spoken().at(-1)).toBe("समझ नहीं आया। सुना: 'I am not sure'। मदद के लिए बोलिए: help.");
    await listen(c, "command", "help");
    expect(spoken().at(-1)).toContain("आदेश के लिए एंटर दबाकर बोलिए।"); // "help" really is the help command
    await listen(c, "command", "आज मौसम अच्छा है");
    expect(spoken().at(-1)).not.toContain("help");
  });

  it("a dictation that is only 'line + number' is written only if she says so", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "Line one"); // Chrome kept only this much of "लाइन 1 हटाओ"
    expect(spoken().at(-1)).toBe("क्या इसे उत्तर में लिखूँ? हाँ या नहीं।");
    expect(lines(c)).toEqual([]);
    await listen(c, "command", "नहीं");
    expect(spoken().at(-1)).toBe("आदेश के लिए एंटर दबाकर बोलिए।");
    expect(lines(c)).toEqual([]);

    await listen(c, "dictate", "लाइन 2");
    await listen(c, "dictate", "हाँ"); // the reply may come with Space as well
    expect(lines(c)).toEqual(["लाइन 2"]);
  });

  it("logs which recogniser wrote each line", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "पौधे हरे होते हैं");
    expect(c.snapshot().state.segments[0].engine).toMatch(/^Chrome online, laptop (online|offline)$/);
    expect(c.snapshot().state.log.find((l) => l.kind === "dictation")?.detail).toMatch(/\[Chrome online, laptop (online|offline)\]$/);
  });

  it("speed commands change the app's voice, but not a screen reader's", async () => {
    const self = new ExamController(makeState());
    await listen(self, "command", "तेज़ बोलो");
    expect(voice.changeRate).toHaveBeenCalledWith(1);
    expect(spoken().at(-1)).toBe("तेज़ कर दिया।");

    vi.clearAllMocks();
    const sr = new ExamController(makeState({ voiceMode: "screenreader" }));
    expect(voice.setVoiceMode).toHaveBeenCalledWith("screenreader");
    await listen(sr, "command", "धीरे बोलो");
    expect(voice.changeRate).not.toHaveBeenCalled();
    expect(spoken().at(-1)).toBe("बोलने की गति स्क्रीन रीडर की सेटिंग में बदलिए।");
  });
});

describe("online and offline recognition", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setClip(null);
  });
  afterEach(() => vi.useRealTimers());

  it("goes offline with a fresh on-device recogniser, and back online; dictation and commands work in both", async () => {
    const c = new ExamController(makeState());
    c.networkChanged(false);
    expect(engine().setMode).toHaveBeenLastCalledWith("offline");
    expect(c.snapshot().connection).toBe("device");
    expect(spoken().at(-1)).toBe("इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं।");
    await listen(c, "dictate", "बिना इंटरनेट का उत्तर");
    await listen(c, "command", "अगला प्रश्न");
    expect(spoken().at(-1)).toBe("प्रश्न 2। दूसरा प्रश्न");
    expect(c.snapshot().state.segments[0].engine).toMatch(/^Chrome on-device, /);

    c.networkChanged(true);
    await vi.advanceTimersByTimeAsync(0); // the reconnect checks pass at once here
    // On-device Hindi is known to work: it stays on-device for the whole exam.
    expect(engine().setMode).toHaveBeenLastCalledWith("offline");
    expect(c.snapshot().connection).toBe("device");
    expect(spoken().at(-1)).toBe("इंटरनेट वापस आ गया।");
    await listen(c, "dictate", "इंटरनेट वाला उत्तर");
    await listen(c, "command", "उत्तर जमा करो");
    await listen(c, "command", "हाँ जमा करो");
    expect(c.snapshot().state.status).toBe("submitted");
    expect(lines(c)).toEqual(["बिना इंटरनेट का उत्तर", "इंटरनेट वाला उत्तर"]);
    expect(c.snapshot().state.segments[1].engine).toMatch(/^Chrome on-device, laptop online/);
  });

  it("without the offline model it stays online, keeps her audio and says so", async () => {
    const c = new ExamController(makeState());
    engine().localStatus = "downloadable"; // the teacher never clicked Install offline Hindi
    c.networkChanged(false);
    expect(engine().setMode).toHaveBeenLastCalledWith("online"); // still a fresh recogniser
    expect(spoken().at(-1)).toBe("इंटरनेट गया, आपकी आवाज़ सुरक्षित है।");
    expect(c.snapshot().connection).toBe("audio"); // badge: इंटरनेट नहीं · आवाज़ सुरक्षित
    setClip(CLIP);
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(2000);
    engine().next = { text: "", confidence: 0, error: "network" };
    await c.toggle("dictate");
    expect(engine().recogniseClip).not.toHaveBeenCalled(); // nothing to retry with
    expect(lines(c)).toEqual(["[ऑडियो 1]"]);
    expect(spoken().at(-1)).toBe("इंटरनेट गया, आपकी आवाज़ सुरक्षित है।");
  });

  it("never downloads offline Hindi by itself: Start and the first key press only check", async () => {
    const w = globalThis as any;
    const hadWindow = "window" in w;
    if (!hadWindow) w.window = { setInterval, clearInterval, addEventListener() {}, removeEventListener() {} };
    try {
      const c = new ExamController(makeState(), { resumed: true });
      await c.open();
      await c.resume();
      expect(speech.installLocalHindi).not.toHaveBeenCalled();
      expect(speech.localHindiStatus).toHaveBeenCalled();
      expect(c.snapshot().state.log.map((l) => l.detail)).toContain("Chrome offline Hindi: available");
      c.dispose();
    } finally {
      if (!hadWindow) delete w.window;
    }
  });

  it("never switches engine in the middle of a listen", async () => {
    const c = new ExamController(makeState());
    await c.toggle("dictate");
    c.networkChanged(false);
    expect(engine().setMode).not.toHaveBeenCalled();
    engine().next = { text: "बीच में इंटरनेट गया", confidence: 0.9 };
    await c.toggle("dictate");
    expect(engine().setMode).toHaveBeenLastCalledWith("offline");
    expect(lines(c)).toEqual(["बीच में इंटरनेट गया"]);
    expect(spoken()).toEqual(["प्रश्न 1 में लिख लिया।", "इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं।"]);
  });

  it("a network error: switches to on-device and retries her clip there", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    let spokenBeforeReplay: string[] = [];
    let listeningDuringReplay: unknown = "unset";
    engine().recogniseClip.mockImplementationOnce(async () => {
      spokenBeforeReplay = spoken();
      listeningDuringReplay = c.snapshot().listening;
      return { text: "दोबारा पढ़ा गया उत्तर", confidence: 0.9 };
    });
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(2000);
    engine().next = { text: "", confidence: 0, error: "network" };
    await c.toggle("dictate");
    expect(engine().setMode).toHaveBeenLastCalledWith("offline");
    // Told before the replay, never while the mic was open.
    expect(spokenBeforeReplay).toEqual(["इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं।", "एक पल, दोबारा पढ़ रहे हैं।"]);
    expect(listeningDuringReplay).toBe(null);
    expect(engine().recogniseClip).toHaveBeenCalledTimes(1);
    expect(engine().recogniseClip.mock.calls[0][1]).toBe("offline");
    expect(lines(c)).toEqual(["दोबारा पढ़ा गया उत्तर"]);
    expect(c.snapshot().state.segments[0].engine).toMatch(/^Chrome on-device \(retry\), /);
  });

  it("network error and the retry fails too: the audio is kept, retried only once", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(2000);
    engine().next = { text: "", confidence: 0, error: "network" };
    await c.toggle("dictate");
    expect(engine().recogniseClip).toHaveBeenCalledTimes(1);
    expect(engine().setMode).toHaveBeenLastCalledWith("offline");
    expect(lines(c)).toEqual(["[ऑडियो 1]"]);
    expect(spoken()).toContain("इंटरनेट गया, ऑफ़लाइन मोड में लिख रहे हैं।");
    expect(spoken().at(-1)).toBe("इंटरनेट गया, आपकी आवाज़ सुरक्षित है।");
  });

  it("no text online with no error: retried on-device without switching first", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    engine().recogniseClip.mockResolvedValueOnce({ text: "ऑन-डिवाइस ने सुना", confidence: 0 });
    await listen(c, "dictate", "", 2000);
    expect(spoken()).toContain("एक पल, दोबारा पढ़ रहे हैं।");
    expect(lines(c)).toEqual(["ऑन-डिवाइस ने सुना"]);
    expect(engine().setMode).toHaveBeenLastCalledWith("offline"); // it works where online did not
  });

  it("clips over 30 s are kept as audio without a retry", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    await listen(c, "dictate", "", 31_000);
    expect(engine().recogniseClip).not.toHaveBeenCalled();
    expect(lines(c)).toEqual(["[ऑडियो 1]"]);
  });

  it("after a network error, 'वापस आ गया' only once the reconnect checks pass; on-device stays", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    vi.mocked(speech.speechServiceReady).mockResolvedValueOnce(false); // first check: not yet
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(2000);
    engine().next = { text: "", confidence: 0, error: "network" };
    await c.toggle("dictate");
    expect(engine().mode).toBe("offline");
    expect(c.snapshot().connection).toBe("device");
    // The first check is skipped while her listen is still being handled; the next
    // (3 s) says "not yet"; the one after (6 s) passes.
    await vi.advanceTimersByTimeAsync(3000);
    expect(spoken()).not.toContain("इंटरनेट वापस आ गया।");
    await vi.advanceTimersByTimeAsync(3000);
    expect(spoken()).toContain("इंटरनेट वापस आ गया।");
    expect(engine().setMode).toHaveBeenLastCalledWith("offline"); // on-device for the whole exam
    expect(c.snapshot().connection).toBe("device");
    setClip(null);
    await listen(c, "dictate", "फिर से इंटरनेट");
    expect(lines(c).at(-1)).toBe("फिर से इंटरनेट");
  });

  it("the online event comes before the internet works: no switch, no 'वापस आ गया', her audio is kept", async () => {
    const reachable = vi.mocked(speech.internetReachable);
    const ready = vi.mocked(speech.speechServiceReady);
    reachable.mockResolvedValue(false);
    ready.mockResolvedValue(false);
    try {
      const c = new ExamController(makeState());
      engine().localStatus = "downloadable"; // no offline Hindi on this laptop
      c.networkChanged(false);
      expect(c.snapshot().connection).toBe("audio");
      engine().setMode.mockClear();

      c.networkChanged(true); // the browser's online event
      await vi.advanceTimersByTimeAsync(0);
      expect(spoken().at(-1)).toBe("इंटरनेट लौट रहा है, एक पल।");
      expect(engine().setMode).not.toHaveBeenCalled();
      expect(c.snapshot().connection).toBe("audio");

      // Chrome returns nothing (no error) while its speech service reconnects.
      setClip(CLIP);
      await listen(c, "dictate", "", 1700);
      expect(lines(c)).toEqual(["[ऑडियो 1]"]);
      expect(spoken().at(-1)).toBe("इंटरनेट गया, आपकी आवाज़ सुरक्षित है।");
      expect(spoken()).not.toContain("कुछ सुनाई नहीं दिया, दोबारा बोलिए।");
      setClip(null);
      await listen(c, "command", "", 1500);
      expect(spoken().at(-1)).toBe("इंटरनेट लौट रहा है, एक पल।");

      await vi.advanceTimersByTimeAsync(9000); // three more checks: still down
      expect(spoken()).not.toContain("इंटरनेट वापस आ गया।");
      expect(engine().setMode).not.toHaveBeenCalled();

      reachable.mockResolvedValue(true); // the internet answers, the speech service not yet
      await vi.advanceTimersByTimeAsync(3000);
      expect(spoken()).not.toContain("इंटरनेट वापस आ गया।");

      ready.mockResolvedValue(true); // now both work
      engine().recogniseClip.mockResolvedValueOnce({ text: "बाद में लिखा गया उत्तर", confidence: 0.9 });
      await vi.advanceTimersByTimeAsync(3000);
      expect(engine().setMode).toHaveBeenLastCalledWith("online");
      expect(c.snapshot().connection).toBe("online");
      expect(spoken()).toContain("इंटरनेट वापस आ गया।");
      // The kept line was written from its audio by the online engine.
      expect(engine().recogniseClip).toHaveBeenLastCalledWith(expect.any(Blob), "online");
      expect(lines(c)).toEqual(["बाद में लिखा गया उत्तर"]);
      expect(c.snapshot().state.segments[0].writtenLater).toBe(true);
      expect(spoken().at(-1)).toBe("पिछले ऑडियो लिख दिए गए।");

      await listen(c, "dictate", "पहले शब्द");
      const log = c.snapshot().state.log.map((l) => l.detail);
      expect(log).toContain("Laptop back online (online event; checking the connection)");
      expect(log.find((l) => l.startsWith("Internet reachable (first successful probe), "))).toBeTruthy();
      expect(log.find((l) => l.startsWith("Chrome speech service confirmed, "))).toBeTruthy();
      expect(log.find((l) => l.startsWith("First words recognised after reconnecting, "))).toBeTruthy();
      expect(log.find((l) => l.includes("written later from its audio (बाद में लिखा गया): बाद में लिखा गया उत्तर"))).toBeTruthy();
    } finally {
      reachable.mockResolvedValue(true);
      ready.mockResolvedValue(true);
    }
  });

  it("with offline Hindi the on-device engine keeps writing, before and after the internet returns", async () => {
    const ready = vi.mocked(speech.speechServiceReady);
    ready.mockResolvedValue(false);
    try {
      const c = new ExamController(makeState());
      c.networkChanged(false);
      c.networkChanged(true);
      await vi.advanceTimersByTimeAsync(6000);
      expect(spoken()).not.toContain("इंटरनेट लौट रहा है, एक पल।"); // she is not losing anything
      expect(engine().mode).toBe("offline");
      expect(c.snapshot().connection).toBe("device");
      await listen(c, "dictate", "अभी भी ऑफ़लाइन से लिखा");
      expect(c.snapshot().state.segments[0].engine).toMatch(/^Chrome on-device, /);
      ready.mockResolvedValue(true);
      await vi.advanceTimersByTimeAsync(3000);
      expect(spoken()).toContain("इंटरनेट वापस आ गया।");
      expect(engine().mode).toBe("offline"); // stays on-device for the whole exam
    } finally {
      ready.mockResolvedValue(true);
    }
  });

  it("a network error without offline Hindi: badge shows audio kept, the line is written later", async () => {
    const ready = vi.mocked(speech.speechServiceReady);
    ready.mockResolvedValue(false);
    try {
      const c = new ExamController(makeState());
      engine().localStatus = "downloadable";
      setClip(CLIP);
      await c.toggle("dictate");
      await vi.advanceTimersByTimeAsync(2000);
      engine().next = { text: "", confidence: 0, error: "network" };
      await c.toggle("dictate");
      expect(lines(c)).toEqual(["[ऑडियो 1]"]);
      expect(spoken()).toEqual(["इंटरनेट गया, आपकी आवाज़ सुरक्षित है।"]); // said once
      expect(c.snapshot().connection).toBe("audio");
      ready.mockResolvedValue(true);
      engine().recogniseClip.mockResolvedValueOnce({ text: "नेटवर्क के बाद लिखा", confidence: 0.9 });
      await vi.advanceTimersByTimeAsync(3000);
      expect(c.snapshot().connection).toBe("online");
      expect(lines(c)).toEqual(["नेटवर्क के बाद लिखा"]);
    } finally {
      ready.mockResolvedValue(true);
    }
  });

  it("a kept line she deleted meanwhile is not written later", async () => {
    const ready = vi.mocked(speech.speechServiceReady);
    ready.mockResolvedValue(false);
    try {
      const c = new ExamController(makeState());
      engine().localStatus = "downloadable";
      c.networkChanged(false);
      setClip(CLIP);
      await listen(c, "dictate", "", 1700);
      setClip(null);
      await listen(c, "command", "इसे हटाओ"); // (text while offline: Chrome's default used on-device)
      c.networkChanged(true);
      ready.mockResolvedValue(true);
      await vi.advanceTimersByTimeAsync(3000);
      expect(spoken()).toContain("इंटरनेट वापस आ गया।");
      expect(engine().recogniseClip).not.toHaveBeenCalled();
    } finally {
      ready.mockResolvedValue(true);
    }
  });

  it("a line is never lost when something saves while its audio is being stored", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    const storage = await import("./storage");
    vi.mocked(storage.saveAudio).mockImplementationOnce(async () => {
      c.networkChanged(false); // logs and saves (replaces the state object) mid-way
      return true;
    });
    await listen(c, "dictate", "बीच में सेव हुआ उत्तर");
    expect(lines(c)).toEqual(["बीच में सेव हुआ उत्तर"]);
    expect(c.snapshot().state.log.some((l) => l.detail.startsWith("Q1 line 1: बीच में सेव हुआ उत्तर"))).toBe(true);
  });

  it("a masked pack ('downloadable') found by the silent check: on-device for the whole exam, nothing downloaded", async () => {
    const w = globalThis as any;
    const hadWindow = "window" in w;
    if (!hadWindow) w.window = { setInterval, clearInterval, addEventListener() {}, removeEventListener() {} };
    vi.mocked(speech.localHindiStatus).mockResolvedValueOnce("downloadable");
    vi.mocked(speech.localEngineWorks).mockResolvedValueOnce(true);
    try {
      const c = new ExamController(makeState());
      engine().localStatus = "downloadable";
      await c.open();
      await vi.advanceTimersByTimeAsync(0); // open() starts the check without waiting for it
      expect(speech.installLocalHindi).not.toHaveBeenCalled();
      expect(engine().setMode).toHaveBeenLastCalledWith("offline");
      expect(c.snapshot().connection).toBe("device"); // the badge says ऑफ़लाइन: on-device writes
      await listen(c, "dictate", "शुरू से ऑन-डिवाइस");
      expect(c.snapshot().state.segments[0].engine).toMatch(/^Chrome on-device, laptop online/);
      c.dispose();
    } finally {
      if (!hadWindow) delete w.window;
    }
  });

  it("text while offline in Chrome's default mode proves on-device: labelled, badge, then explicit", async () => {
    const c = new ExamController(makeState());
    engine().localStatus = "downloadable"; // masked; the silent check did not run or failed
    c.networkChanged(false);
    expect(c.snapshot().connection).toBe("audio");
    engine().setMode.mockClear();
    await listen(c, "dictate", "पौधे खाना बनाते हैं"); // the real case: Chrome wrote it anyway
    expect(lines(c)).toEqual(["पौधे खाना बनाते हैं"]);
    expect(c.snapshot().state.segments[0].engine).toBe("Chrome on-device (Chrome's own choice), laptop offline");
    expect(c.snapshot().connection).toBe("device");
    expect(engine().setMode).toHaveBeenLastCalledWith("offline"); // requested explicitly from now on
    await listen(c, "dictate", "अब साफ़ तौर पर ऑन-डिवाइस");
    expect(c.snapshot().state.segments[1].engine).toMatch(/^Chrome on-device, /);
  });

  it("explicit on-device refused on this page: Chrome's default is used, labelled truthfully, no flip-flop", async () => {
    const c = new ExamController(makeState());
    engine().localStatus = "downloadable";
    c.networkChanged(false);
    await listen(c, "dictate", "पहला"); // proof: default mode wrote while offline -> explicit requested
    expect(engine().mode).toBe("offline");
    setClip(CLIP);
    engine().recogniseClip.mockResolvedValueOnce({ text: "डिफ़ॉल्ट ने लिखा", confidence: 0.9 });
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(2000);
    engine().next = { text: "", confidence: 0, error: "unavailable" }; // language-not-supported
    await c.toggle("dictate");
    expect(engine().recogniseClip).toHaveBeenLastCalledWith(expect.any(Blob), "online"); // retried in default mode, offline
    expect(lines(c)).toEqual(["पहला", "डिफ़ॉल्ट ने लिखा"]);
    expect(c.snapshot().state.segments[1].engine).toBe("Chrome on-device (Chrome's own choice) (retry), laptop offline");
    expect(engine().mode).toBe("online");
    expect(c.snapshot().connection).toBe("device");
    engine().setMode.mockClear();
    setClip(null);
    await listen(c, "dictate", "तीसरा");
    expect(engine().setMode).not.toHaveBeenCalled(); // stays in default mode
    expect(c.snapshot().state.segments[2].engine).toMatch(/^Chrome on-device \(Chrome's own choice\), /);
    expect(c.snapshot().state.log.map((l) => l.detail)).toContain(
      "Chrome refused explicit on-device recognition here; using Chrome's default mode",
    );
  });

  it("the silent check interrupted by her first command runs again after it", async () => {
    const w = globalThis as any;
    const hadWindow = "window" in w;
    if (!hadWindow) w.window = { setInterval, clearInterval, addEventListener() {}, removeEventListener() {} };
    vi.mocked(speech.localHindiStatus).mockResolvedValueOnce("downloadable");
    let release: (v: boolean) => void = () => {};
    vi.mocked(speech.localEngineWorks)
      .mockImplementationOnce(() => new Promise<boolean>((r) => (release = r))) // still running...
      .mockResolvedValueOnce(true); // the recheck
    try {
      const c = new ExamController(makeState());
      engine().localStatus = "downloadable";
      await c.open();
      await c.toggle("command"); // she starts "परीक्षा शुरू करो" during the check
      release(false); // her recogniser aborted the check
      await vi.advanceTimersByTimeAsync(0);
      expect(engine().setMode).not.toHaveBeenCalledWith("offline");
      engine().next = { text: "मदद", confidence: 0.9 };
      await c.toggle("command");
      await vi.advanceTimersByTimeAsync(0);
      expect(speech.localEngineWorks).toHaveBeenCalledTimes(2);
      expect(engine().setMode).toHaveBeenLastCalledWith("offline");
      expect(c.snapshot().connection).toBe("device");
      c.dispose();
    } finally {
      if (!hadWindow) delete w.window;
    }
  });

  it("a kept line that still gets no text stays as audio, with no message", async () => {
    const c = new ExamController(makeState());
    engine().localStatus = "downloadable";
    c.networkChanged(false);
    setClip(CLIP);
    await listen(c, "dictate", "", 1700);
    c.networkChanged(true);
    await vi.advanceTimersByTimeAsync(0); // confirmed at once; the replay returns nothing
    expect(lines(c)).toEqual(["[ऑडियो 1]"]);
    expect(spoken()).not.toContain("पिछले ऑडियो लिख दिए गए।");
    expect(c.snapshot().state.log.at(-1)?.detail).toMatch(/still no text from its audio/);
  });

  it("a Sarvam line is not read back (no confidence is not low confidence); she can still ask for it", async () => {
    const c = new ExamController(makeState({ engine: "sarvam" }));
    await listen(c, "dictate", "सर्वम का उत्तर");
    expect(spoken().at(-1)).toBe("प्रश्न 1 में लिख लिया।");
    expect(spoken().join(" ")).not.toContain("पक्का नहीं सुना");
    expect(c.snapshot().waitingFor).toBeNull();
    await listen(c, "command", "आखिरी लाइन सुनाओ");
    expect(spoken().at(-1)).toContain("सर्वम का उत्तर");
  });
});

describe("Sarvam service problems are not 'इंटरनेट गया'", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setClip(null);
  });
  afterEach(() => vi.useRealTimers());

  it("a dictation: audio kept, 'सर्वम सेवा में दिक्कत है, आपकी आवाज़ सुरक्षित है।'", async () => {
    const c = new ExamController(makeState({ engine: "sarvam" }));
    setClip(CLIP);
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(2000);
    engine().next = { text: "", confidence: 0, error: "service" };
    await c.toggle("dictate");
    setClip(null);
    expect(spoken().at(-1)).toBe("सर्वम सेवा में दिक्कत है, आपकी आवाज़ सुरक्षित है।");
    expect(spoken().join(" ")).not.toContain("इंटरनेट");
    expect(lines(c)).toEqual(["[ऑडियो 1]"]);
    expect(c.snapshot().state.log.some((l) => l.detail.includes("Sarvam service problem: audio kept"))).toBe(true);
  });

  it("even a short dictation is kept; a command says to try again", async () => {
    const c = new ExamController(makeState({ engine: "sarvam" }));
    setClip(new Blob(["x".repeat(3000)]));
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(900);
    engine().next = { text: "", confidence: 0, error: "service" };
    await c.toggle("dictate");
    expect(lines(c)).toEqual(["[ऑडियो 1]"]);
    await c.toggle("command");
    await vi.advanceTimersByTimeAsync(900);
    engine().next = { text: "", confidence: 0, error: "service" };
    await c.toggle("command");
    expect(spoken().at(-1)).toBe("सर्वम सेवा में दिक्कत है। दोबारा कोशिश कीजिए।");
  });
});

describe("Sarvam commands end on silence (no live results to wait for)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setLevel(0);
  });
  afterEach(() => {
    setLevel(0);
    vi.useRealTimers();
  });

  it("ends 1.2 s after she stops speaking, not before", async () => {
    const c = new ExamController(makeState({ engine: "sarvam" }));
    await c.toggle("command");
    await vi.advanceTimersByTimeAsync(1000); // silence before she starts: keeps listening
    expect(c.snapshot().listening).toBe("command");
    setLevel(0.2);
    await vi.advanceTimersByTimeAsync(800); // speaking
    setLevel(0);
    engine().next = { text: "अगला प्रश्न", confidence: 0 };
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.snapshot().listening).toBe("command"); // a 1 s pause: still hers
    await vi.advanceTimersByTimeAsync(400);
    expect(c.snapshot().listening).toBeNull();
    expect(engine().stop).toHaveBeenCalledTimes(1);
  });

  it("a short pause mid-command does not end it; the 8 s cap still applies with no speech", async () => {
    const c = new ExamController(makeState({ engine: "sarvam" }));
    await c.toggle("command");
    setLevel(0.2);
    await vi.advanceTimersByTimeAsync(900);
    setLevel(0);
    await vi.advanceTimersByTimeAsync(700);
    setLevel(0.2);
    await vi.advanceTimersByTimeAsync(500);
    expect(c.snapshot().listening).toBe("command");
    setLevel(0);
    await vi.advanceTimersByTimeAsync(1300);
    expect(c.snapshot().listening).toBeNull();

    const quiet = new ExamController(makeState({ engine: "sarvam" }));
    await quiet.toggle("command");
    await vi.advanceTimersByTimeAsync(7900);
    expect(quiet.snapshot().listening).toBe("command");
    await vi.advanceTimersByTimeAsync(200);
    expect(quiet.snapshot().listening).toBeNull();
  });

  it("a click (under 0.3 s of sound) does not count as speech", async () => {
    const c = new ExamController(makeState({ engine: "sarvam" }));
    await c.toggle("command");
    await vi.advanceTimersByTimeAsync(500);
    setLevel(0.2);
    await vi.advanceTimersByTimeAsync(100);
    setLevel(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(c.snapshot().listening).toBe("command");
    await c.toggle("command");
  });

  it("dictation with Sarvam, and Chrome commands, are unchanged", async () => {
    const d = new ExamController(makeState({ engine: "sarvam" }));
    await d.toggle("dictate");
    setLevel(0.2);
    await vi.advanceTimersByTimeAsync(800);
    setLevel(0);
    await vi.advanceTimersByTimeAsync(5000);
    expect(d.snapshot().listening).toBe("dictate");
    await d.toggle("dictate");
    const w = new ExamController(makeState());
    await w.toggle("command");
    setLevel(0.2);
    await vi.advanceTimersByTimeAsync(800);
    setLevel(0);
    await vi.advanceTimersByTimeAsync(3000);
    expect(w.snapshot().listening).toBe("command"); // Chrome's commands end on its final result instead
    await w.toggle("command");
  });
});

describe("screen: 'लिख रहा हूँ…' while Sarvam writes (display only)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
  });
  afterEach(() => vi.useRealTimers());

  const holdStop = () => {
    let release!: (h: { text: string; confidence: number; error?: string }) => void;
    engine().stop.mockImplementationOnce(() => new Promise((r) => (release = r)));
    return { release: (h: { text: string; confidence: number; error?: string }) => release(h) };
  };

  it("Sarvam: on from the end of her dictation until the text arrives, or until it fails", async () => {
    const c = new ExamController(makeState({ engine: "sarvam" }));
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(1500);
    expect(c.snapshot().transcribing).toBe(false); // still listening
    let gate = holdStop();
    const ended = c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(0);
    expect(c.snapshot().transcribing).toBe(true);
    gate.release({ text: "सर्वम ने लिखा", confidence: 0 });
    await ended;
    expect(c.snapshot().transcribing).toBe(false);
    expect(lines(c)).toEqual(["सर्वम ने लिखा"]);

    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(1500);
    gate = holdStop();
    const failed = c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(0);
    expect(c.snapshot().transcribing).toBe(true);
    gate.release({ text: "", confidence: 0, error: "other" });
    await failed;
    expect(c.snapshot().transcribing).toBe(false);
  });

  it("never for a command, and never with Chrome", async () => {
    const s = new ExamController(makeState({ engine: "sarvam" }));
    await s.toggle("command");
    await vi.advanceTimersByTimeAsync(500);
    let gate = holdStop();
    const cmd = s.toggle("command");
    await vi.advanceTimersByTimeAsync(0);
    expect(s.snapshot().transcribing).toBe(false);
    gate.release({ text: "", confidence: 0 });
    await cmd;
    const w = new ExamController(makeState());
    await w.toggle("dictate");
    await vi.advanceTimersByTimeAsync(1500);
    gate = holdStop();
    const dict = w.toggle("dictate");
    await vi.advanceTimersByTimeAsync(0);
    expect(w.snapshot().transcribing).toBe(false);
    gate.release({ text: "क्रोम", confidence: 0.9 });
    await dict;
  });

  it.each(["sarvam", "webspeech"] as const)(
    "%s: Enter or Space pressed again while the last listen is being written is ignored: no new listen, the reply is not cut off",
    async (eng) => {
      const c = new ExamController(makeState({ engine: eng }));
      for (const kind of ["command", "dictate"] as const) {
        vi.mocked(voice.stopSpeaking).mockClear();
        engine().start.mockClear();
        await c.toggle(kind);
        await vi.advanceTimersByTimeAsync(1500);
        const gate = holdStop();
        const ended = c.toggle(kind);
        await vi.advanceTimersByTimeAsync(0);
        await c.toggle(kind); // pressed again while it is being written
        expect(c.snapshot().listening).toBeNull();
        gate.release({ text: kind === "command" ? "कितना समय बचा है" : "पौधे भोजन बनाते हैं", confidence: 0.9 });
        await ended;
        await vi.advanceTimersByTimeAsync(3000);
        expect(c.snapshot().listening).toBeNull(); // nothing was queued
        expect(engine().start).toHaveBeenCalledTimes(1);
        expect(voice.stopSpeaking).toHaveBeenCalledTimes(1); // only by her first press
        expect(spoken().at(-1)).toMatch(kind === "command" ? /बचे हैं।$/ : /प्रश्न 1 में लिख लिया/);
      }
    },
  );
});

describe("cloud mode (no on-device Hindi): a session that returns nothing", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setClip(null);
    setLevel(0);
  });
  afterEach(() => vi.useRealTimers());

  const cloud = () => {
    const c = new ExamController(makeState());
    engine().localStatus = "downloadable"; // no on-device engine: Chrome online
    return c;
  };

  it("an empty dictation: recogniser recreated and her clip replayed into it before keeping the audio", async () => {
    const c = cloud();
    setClip(CLIP);
    engine().recogniseClip.mockResolvedValueOnce({ text: "नए रिकग्नाइज़र ने सुना", confidence: 0.9 });
    await listen(c, "dictate", "", 2000);
    expect(engine().setMode).toHaveBeenCalledWith("online"); // abort + fresh recogniser
    expect(engine().recogniseClip).toHaveBeenCalledWith(expect.any(Blob), "online");
    expect(spoken()).toContain("एक पल, दोबारा पढ़ रहे हैं।");
    expect(lines(c)).toEqual(["नए रिकग्नाइज़र ने सुना"]);
    expect(c.snapshot().state.segments[0].engine).toBe("Chrome online (retry), laptop online");
  });

  it("still empty after the fresh recogniser: the audio is kept, replayed only once", async () => {
    const c = cloud();
    setClip(CLIP);
    await listen(c, "dictate", "", 2000);
    expect(engine().recogniseClip).toHaveBeenCalledTimes(1);
    expect(lines(c)).toEqual(["[ऑडियो 1]"]);
    expect(spoken().at(-1)).toBe("आवाज़ सुरक्षित है, पर लिखी नहीं गई। चाहें तो दोबारा बोलिए।");
  });

  it("an empty command: recogniser recreated, nothing replayed", async () => {
    const c = cloud();
    setClip(CLIP);
    await listen(c, "command", "", 1500);
    expect(engine().setMode).toHaveBeenCalledWith("online");
    expect(engine().recogniseClip).not.toHaveBeenCalled();
    expect(spoken().at(-1)).toBe("कुछ सुनाई नहीं दिया, दोबारा बोलिए।");
  });

  it("8 s of her speech with no result: the stuck session is ended and her clip replayed", async () => {
    const c = cloud();
    setClip(CLIP);
    setLevel(0.2); // she is speaking
    engine().recogniseClip.mockResolvedValueOnce({ text: "अटके सत्र के बाद", confidence: 0.9 });
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(7500);
    expect(c.snapshot().listening).toBe("dictate");
    await vi.advanceTimersByTimeAsync(1000);
    expect(c.snapshot().listening).toBe(null);
    expect(lines(c)).toEqual(["अटके सत्र के बाद"]);
    expect(c.snapshot().state.log.map((l) => l.detail)).toContain(
      "Chrome online gave no result in 8 s while she was speaking: session ended",
    );
  });

  it("8 s of silence (she is thinking) does not end the dictation", async () => {
    const c = cloud();
    setLevel(0.001);
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(c.snapshot().listening).toBe("dictate");
  });

  it("with on-device Hindi there is no cloud recovery", async () => {
    const c = new ExamController(makeState()); // fake: on-device available
    c.networkChanged(false);
    c.networkChanged(true);
    await vi.advanceTimersByTimeAsync(0); // on-device for the whole exam
    vi.clearAllMocks();
    setClip(CLIP);
    setLevel(0.2);
    await c.toggle("dictate");
    await vi.advanceTimersByTimeAsync(20_000);
    expect(c.snapshot().listening).toBe("dictate"); // no stuck-session watch on-device
    await c.toggle("dictate");
    expect(engine().setMode).not.toHaveBeenCalledWith("online");
  });
});

describe("X को Y से बदलो", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setClip(null);
    setLevel(0);
  });
  afterEach(() => vi.useRealTimers());

  const withLines = async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "पौधे सूरज की रोशनी से भोजन बनाते हैं");
    await listen(c, "dictate", "यह 1875 में हुआ");
    await listen(c, "command", "हाँ"); // the doubtful 1875: kept as heard for now
    await listen(c, "dictate", "पेड़ और पौधे हरे होते हैं");
    return c;
  };

  it("once in the answer: reads the new line back, changes it only on हाँ, and logs it", async () => {
    const c = await withLines();
    await listen(c, "command", "भोजन को खाना से बदलो");
    expect(spoken().at(-1)).toBe("लाइन 1 ऐसी होगी: पौधे सूरज की रोशनी से खाना बनाते हैं। बदलूँ? हाँ या नहीं।");
    expect(lines(c)[0]).toBe("पौधे सूरज की रोशनी से भोजन बनाते हैं"); // not yet
    await listen(c, "command", "हाँ");
    expect(lines(c)[0]).toBe("पौधे सूरज की रोशनी से खाना बनाते हैं");
    expect(spoken().at(-1)).toBe("बदल दिया: खाना।");
    expect(c.snapshot().state.log.at(-1)?.detail).toBe(
      "Replaced “भोजन” with “खाना” in Q1 line 1 (student command, confirmed). Before: “पौधे सूरज की रोशनी से भोजन बनाते हैं”",
    );
    const seg = c.snapshot().state.segments[0];
    expect(seg.recognised).toBe("पौधे सूरज की रोशनी से भोजन बनाते हैं");
    expect(seg.edits?.map((e) => [e.from, e.to])).toEqual([["भोजन", "खाना"]]);
  });

  it("नहीं leaves the answer as it was", async () => {
    const c = await withLines();
    await listen(c, "command", "1875 की जगह 1857 लिखो");
    await listen(c, "command", "नहीं");
    expect(lines(c)[1]).toBe("यह 1875 में हुआ");
    expect(spoken().at(-1)).toBe("ठीक है, कुछ नहीं किया।");
  });

  it("more than once: asks which one, then confirms", async () => {
    const c = await withLines();
    await listen(c, "command", "पौधे को पादप से बदलो");
    expect(spoken().at(-1)).toBe("“पौधे” 2 बार है: पहला लाइन 1 में, दूसरा लाइन 3 में। कौन सा? बोलिए: पहला, दूसरा…");
    await listen(c, "command", "दूसरा");
    expect(spoken().at(-1)).toBe("लाइन 3 ऐसी होगी: पेड़ और पादप हरे होते हैं। बदलूँ? हाँ या नहीं।");
    await listen(c, "command", "हाँ");
    expect(lines(c)).toEqual(["पौधे सूरज की रोशनी से भोजन बनाते हैं", "यह 1875 में हुआ", "पेड़ और पादप हरे होते हैं"]);
  });

  it("which one: 'लाइन 1' picks by line, a dictated 'पहला' counts too, an unclear reply is asked again once", async () => {
    const c = await withLines();
    await listen(c, "command", "पौधे को पादप से बदलो");
    await listen(c, "command", "पता नहीं कौन");
    expect(spoken().at(-1)).toBe("ठीक है, कुछ नहीं किया।"); // contains नहीं: taken as no
    await listen(c, "command", "पौधे को पादप से बदलो");
    await listen(c, "command", "शायद");
    expect(spoken().at(-1)).toBe("कौन सा? बोलिए: पहला, दूसरा, या नहीं।");
    await listen(c, "command", "लाइन 1");
    expect(spoken().at(-1)).toMatch(/^लाइन 1 ऐसी होगी: पादप सूरज/);
    await listen(c, "command", "नहीं");
    await listen(c, "command", "पौधे को पादप से बदलो");
    await listen(c, "dictate", "पहला"); // with Space: still her reply, not a line
    expect(lines(c)).toHaveLength(3);
    expect(spoken().at(-1)).toMatch(/^लाइन 1 ऐसी होगी: पादप सूरज/);
  });

  it("heard as 'हाथी को घोड़े से बाद': asks 'क्या आपने कहा … बदलो?', हाँ runs it", async () => {
    const c = await withLines();
    await listen(c, "command", "भोजन को खाना से बाद");
    expect(spoken().at(-1)).toBe("क्या आपने कहा: भोजन को खाना से बदलो? हाँ या नहीं।");
    await listen(c, "command", "हाँ");
    expect(spoken().at(-1)).toMatch(/^लाइन 1 ऐसी होगी: पौधे सूरज की रोशनी से खाना बनाते हैं/);
    await listen(c, "command", "हाँ");
    expect(lines(c)[0]).toBe("पौधे सूरज की रोशनी से खाना बनाते हैं");
    await listen(c, "command", "हाथी को घोड़े से बाद");
    await listen(c, "command", "हाँ");
    expect(spoken().at(-1)).toBe("“हाथी” इस उत्तर में नहीं मिला।"); // not "समझ नहीं आया"
  });

  it("a doubtful word she re-says is a voice edit too: recorded with the text as first recognised", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "यह 1875 में हुआ"); // 1875 is doubtful
    await listen(c, "command", "नहीं");
    await listen(c, "dictate", "1857");
    const seg = c.snapshot().state.segments[0];
    expect(seg.words.join(" ")).toBe("यह 1857 में हुआ");
    expect(seg.recognised).toBe("यह 1875 में हुआ");
    expect(seg.edits?.map((e) => [e.from, e.to])).toEqual([["1875", "1857"]]);
  });

  it("the word re-said with Enter instead of Space is taken as the word too", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "यह 1875 में हुआ");
    await listen(c, "command", "नहीं");
    expect(c.snapshot().waitingFor).toBe("flagRetry");
    await listen(c, "command", "1857");
    expect(lines(c)).toEqual(["यह 1857 में हुआ"]);
    expect(spoken().at(-1)).toBe("बदल दिया: 1857।");
    expect(c.snapshot().waitingFor).toBeNull();
    expect(c.snapshot().state.log.some((l) => l.detail === "Re-said the word with Enter: “1857”")).toBe(true);
  });

  // Integrity: an Enter reply is the word only if it matches no command and is 3 words or fewer.
  it.each(["दोबारा बोलो", "फिर से बोलिए", "skip", "छोड़ दो", "अगले प्रश्न पर चलो", "कितना समय है", "पौधे हरे रंग के होते"])(
    "while a doubtful word is awaited, Enter + '%s' is never written into the answer",
    async (said) => {
      const c = new ExamController(makeState());
      await listen(c, "dictate", "यह 1875 में हुआ");
      await listen(c, "command", "नहीं");
      expect(c.snapshot().waitingFor).toBe("flagRetry");
      await listen(c, "command", said);
      expect(lines(c)).toEqual(["यह 1875 में हुआ"]);
      expect(c.snapshot().state.segments[0].edits).toBeUndefined();
      expect(c.snapshot().state.log.some((l) => l.detail.startsWith("Re-said the word with Enter"))).toBe(false);
    },
  );

  it("'दोबारा बोलो' re-hears the instruction and keeps waiting; 'skip' leaves the word marked [?]", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "यह 1875 में हुआ");
    await listen(c, "command", "नहीं");
    await listen(c, "command", "दोबारा बोलो");
    expect(vi.mocked(voice.repeatLast)).toHaveBeenCalled();
    expect(c.snapshot().waitingFor).toBe("flagRetry");
    await listen(c, "command", "skip");
    expect(c.snapshot().waitingFor).toBeNull();
    expect(c.snapshot().state.segments[0].flags[0].status).toBe("unresolved");
    expect(lines(c)).toEqual(["यह 1875 में हुआ"]);
  });

  it("while re-saying with Enter, a clear command still runs (she moved on) and the word is left as it was", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "यह 1875 में हुआ");
    await listen(c, "command", "नहीं");
    await listen(c, "command", "समय बताओ");
    expect(spoken().at(-1)).toMatch(/बचे हैं।$/);
    expect(lines(c)).toEqual(["यह 1875 में हुआ"]);
    expect(c.snapshot().waitingFor).toBeNull();
  });

  it("not in the answer: says so and changes nothing", async () => {
    const c = await withLines();
    await listen(c, "command", "हाथी को घोड़ा से बदलो");
    expect(spoken().at(-1)).toBe("“हाथी” इस उत्तर में नहीं मिला।");
  });

  it("said with Space: asked about first; हाँ then runs it", async () => {
    const c = await withLines();
    await listen(c, "dictate", "भोजन को खाना से बदलो");
    expect(spoken().at(-1)).toBe("क्या यह आदेश था? हाँ या नहीं।");
    expect(lines(c)).toHaveLength(3);
    await listen(c, "command", "हाँ");
    expect(spoken().at(-1)).toMatch(/^लाइन 1 ऐसी होगी:/);
  });

  it("a doubtful word after the change keeps its question", async () => {
    const c = await withLines();
    const before = c.snapshot().state.segments[1].flags.map((f) => f.index);
    await listen(c, "command", "यह को ये बात से बदलो"); // one word becomes two
    await listen(c, "command", "हाँ");
    expect(lines(c)[1]).toBe("ये बात 1875 में हुआ");
    expect(c.snapshot().state.segments[1].flags.map((f) => f.index)).toEqual(before.map((i) => i + 1));
  });
});

describe("after submit", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setClip(null);
  });
  afterEach(() => vi.useRealTimers());

  it("the record is final: network changes and late write-ups do not change it", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "उत्तर");
    await listen(c, "command", "उत्तर जमा करो");
    await listen(c, "command", "हाँ जमा करो");
    const before = JSON.stringify(c.snapshot().state);
    c.networkChanged(false);
    c.networkChanged(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(JSON.stringify(c.snapshot().state)).toBe(before);
  });
});

describe("every dictated line keeps its recording", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    setClip(null);
  });
  afterEach(() => vi.useRealTimers());

  it("a line with audio keeps it after a voice edit", async () => {
    const c = new ExamController(makeState());
    setClip(CLIP);
    await listen(c, "dictate", "पौधे सूरत से भोजन बनाते हैं");
    setClip(null);
    await listen(c, "command", "भोजन को खाने से बदलो");
    await listen(c, "command", "हाँ");
    const seg = c.snapshot().state.segments[0];
    expect(seg.words.join(" ")).toBe("पौधे सूरत से खाने बनाते हैं");
    expect(seg.hasAudio).toBe(true);
    const storage = await import("./storage");
    expect(storage.saveAudio).toHaveBeenCalledWith(seg.id, CLIP);
  });

  it("a save that fails is retried once; if it still fails the teacher is told", async () => {
    const storage = await import("./storage");
    const c = new ExamController(makeState());
    setClip(CLIP);
    vi.mocked(storage.saveAudio).mockResolvedValueOnce(false); // first try fails, retry works
    await listen(c, "dictate", "पहली");
    expect(c.snapshot().state.segments[0].hasAudio).toBe(true);
    vi.mocked(storage.saveAudio).mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    await listen(c, "dictate", "दूसरी");
    expect(c.snapshot().state.segments[1].hasAudio).toBe(false);
    expect(c.snapshot().state.log.at(-1)?.detail).toMatch(/Q1 line 2: its audio could not be saved/);
  });

  it("a line saved with no recording says so in the log", async () => {
    const c = new ExamController(makeState());
    await listen(c, "dictate", "बिना रिकॉर्डिंग"); // the recorder returned nothing
    expect(c.snapshot().state.segments[0].hasAudio).toBe(false);
    expect(c.snapshot().state.log.at(-1)?.detail).toBe("Q1 line 1: no audio was recorded for this line (the microphone recorder returned nothing)");
  });
});


describe("closed or reloaded mid-exam: the gap is recorded, the timer is not changed", () => {
  const w = globalThis as any;
  let hadWindow = false;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 11, 12, 10, 16, 0));
    vi.clearAllMocks();
    hadWindow = "window" in w;
    if (!hadWindow) w.window = { setInterval, clearInterval, addEventListener() {}, removeEventListener() {} };
  });
  afterEach(() => {
    if (!hadWindow) delete w.window;
    vi.useRealTimers();
  });
  const startedAt = () => new Date(2026, 11, 12, 10, 10, 0).getTime();
  const closedAt = () => new Date(2026, 11, 12, 10, 14, 0).getTime();

  it("logs 'App closed 10:14–10:16 (2 min)', keeps it for the script, shows it to the teacher for a minute", async () => {
    vi.mocked(storage.lastAlive).mockReturnValue(closedAt());
    const state = { ...makeState(), startedAt: startedAt() };
    const c = new ExamController(state, { resumed: true });
    const before = c.snapshot().remainingSec;
    await c.open();
    const s = c.snapshot();
    expect(s.state.log.map((l) => l.detail)).toContain(
      "App closed 10:14–10:16 (2 min) · ऐप बंद रहा: 10:14–10:16 (2 मिनट). The timer kept running.",
    );
    expect(s.state.closedGaps).toEqual([{ from: closedAt(), to: Date.now() }]);
    expect(s.closedGap).toEqual({ from: closedAt(), to: Date.now() });
    // The timer counts from the start as before: the closed time was exam time.
    expect(s.remainingSec).toBe(before);
    expect(s.state.startedAt).toBe(startedAt());
    expect(storage.markAlive).toHaveBeenCalledWith(expect.objectContaining({ startedAt: startedAt() }), Date.now());
    await vi.advanceTimersByTimeAsync(59_000);
    expect(c.snapshot().closedGap).not.toBeNull();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(c.snapshot().closedGap).toBeNull(); // shown once, for a minute
    expect(c.snapshot().state.closedGaps).toHaveLength(1); // still in the script
    c.dispose();
  });

  it("a second close adds a second gap; while open, the time is saved every second", async () => {
    vi.mocked(storage.lastAlive).mockReturnValue(closedAt());
    const state = { ...makeState(), startedAt: startedAt(), closedGaps: [{ from: 1, to: 2 }] };
    const c = new ExamController(state, { resumed: true });
    await c.open();
    expect(c.snapshot().state.closedGaps).toHaveLength(2);
    vi.mocked(storage.markAlive).mockClear();
    await vi.advanceTimersByTimeAsync(3000);
    expect(vi.mocked(storage.markAlive).mock.calls.length).toBeGreaterThanOrEqual(3);
    c.dispose();
  });

  it("not recorded: a fresh start, an exam not yet started, under 2 s, or no saved time", async () => {
    vi.mocked(storage.lastAlive).mockReturnValue(closedAt());
    const fresh = new ExamController({ ...makeState(), startedAt: startedAt() });
    await fresh.open();
    expect(fresh.snapshot().state.closedGaps).toBeUndefined();
    fresh.dispose();

    const ready = new ExamController({ ...makeState(), status: "ready", startedAt: undefined }, { resumed: true });
    await ready.open();
    expect(ready.snapshot().state.closedGaps).toBeUndefined();
    ready.dispose();

    vi.mocked(storage.lastAlive).mockReturnValue(Date.now() - 1500);
    const quick = new ExamController({ ...makeState(), startedAt: startedAt() }, { resumed: true });
    await quick.open();
    expect(quick.snapshot().state.closedGaps).toBeUndefined();
    expect(quick.snapshot().closedGap).toBeNull();
    quick.dispose();

    vi.mocked(storage.lastAlive).mockReturnValue(null);
    const unknown = new ExamController({ ...makeState(), startedAt: startedAt() }, { resumed: true });
    await unknown.open();
    expect(unknown.snapshot().state.log.some((l) => l.detail.startsWith("App closed"))).toBe(false);
    unknown.dispose();
  });
});
