// ExamController: the whole voice flow of the student's exam, independent of React.
// Core rule: write exactly what she says. Never correct, rephrase or translate.
import type { ExamState, Flag, Segment } from "../types";
import { COMMANDS, HELP_TEXT, looksLikeCommand, matchCommand, yesNo, type CommandId, type CommandMatch } from "./commands";
import { findFlags } from "./flags";
import { Recorder, SarvamEngine, WebSpeechEngine, type Engine, type Heard } from "./speech";
import { saveAudio, saveState } from "./storage";
import { applySpokenPunctuation, bareWord, digitsToHindiWords, hasDigit, lettersToWord, wordsToText } from "./text";
import { beepError, beepListen, isSpeaking, loadVoices, repeatLast, speak, stopSpeaking, tickStop, unlockAudio } from "./voice";

export type HoldKind = "dictate" | "command";

type Pending =
  | { kind: "confirmCommand"; match: CommandMatch }
  | { kind: "confirmSubmit" }
  | { kind: "flag"; segId: string; flagIdx: number }
  | { kind: "flagRetry"; segId: string; flagIdx: number }
  | { kind: "lowConfidence"; segId: string }
  | { kind: "wasCommand"; match: CommandMatch; text: string; audio: Blob | null; confidence: number };

export interface Snapshot {
  state: ExamState;
  listening: HoldKind | null;
  interim: string;
  lastSpoken: string;
  remainingSec: number;
  needsResume: boolean;
  waitingFor: string | null;
}

const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export class ExamController {
  private state: ExamState;
  private engine: Engine;
  private recorder = new Recorder();
  private listening: HoldKind | null = null;
  private interim = "";
  private lastSpoken = "";
  private pending: Pending | null = null;
  private unclearReplies = 0;
  private flagQueue: { segId: string; flagIdx: number }[] = [];
  private undoStack: string[] = [];
  private timer: number | undefined;
  private timeUp = false;
  private needsResume = false;
  private noiseBaseline = 0.01;
  private loudChecks = 0;
  private lastNoiseAlert = 0;
  private busy = false; // true while a finished hold is being processed
  /** A key pressed while the previous hold was still being processed; starts when free. */
  private queuedHold: HoldKind | null = null;
  private timeUpAt = 0;
  private disposed = false;
  private listeners = new Set<(s: Snapshot) => void>();

  constructor(state: ExamState, opts: { resumed?: boolean; noiseBaseline?: number } = {}) {
    this.state = state;
    if (opts.noiseBaseline) this.noiseBaseline = opts.noiseBaseline;
    const keyterms = state.config.glossary.flatMap((g) => [g.english, g.hindi]);
    if (state.config.engine === "sarvam") {
      this.engine = new SarvamEngine(keyterms);
    } else {
      const ws = new WebSpeechEngine();
      ws.onInterim = (t) => {
        this.interim = t;
        this.emit();
      };
      this.engine = ws;
    }
    // After a reload the page has no user gesture, so Chrome blocks speech until
    // her first key press. That applies to a "ready" exam too: otherwise the
    // greeting was spoken into the void and she heard nothing.
    this.needsResume = Boolean(opts.resumed && (state.status === "running" || state.status === "ready"));
  }

  // ---- subscription ------------------------------------------------------------

  subscribe(fn: (s: Snapshot) => void) {
    this.listeners.add(fn);
    fn(this.snapshot());
    return () => this.listeners.delete(fn);
  }

  snapshot(): Snapshot {
    return {
      state: this.state,
      listening: this.listening,
      interim: this.interim,
      lastSpoken: this.lastSpoken,
      remainingSec: this.remainingSec(),
      needsResume: this.needsResume,
      waitingFor: this.pending ? this.pending.kind : null,
    };
  }

  private emit() {
    const s = this.snapshot();
    this.listeners.forEach((fn) => fn(s));
  }

  private commit() {
    this.state = { ...this.state };
    saveState(this.state);
    this.emit();
  }

  private log(kind: ExamState["log"][number]["kind"], detail: string) {
    this.state.log = [...this.state.log, { t: Date.now(), kind, detail }];
  }

  /** Queue a spoken reply. Never awaited, so a key press can always interrupt. */
  private async say(text: string, rate?: number) {
    this.lastSpoken = text;
    this.emit();
    void speak(text, { rate });
  }

  // ---- lifecycle -----------------------------------------------------------------

  /** Called once the exam screen is open (after the teacher's click unlocked audio). */
  async open() {
    // The timer runs even if the mic fails, so the clock never silently stops.
    this.timer = window.setInterval(() => this.tick(), 1000);
    void loadVoices(); // after a reload Setup never ran, so pick the Hindi voice here
    try {
      await this.recorder.init();
    } catch (e) {
      if (this.disposed) return;
      this.log("error", `microphone blocked (${(e as Error)?.name ?? "error"})`);
      this.commit();
      await this.say("माइक बंद है, शिक्षक को बुलाइए।");
      return;
    }
    if (this.disposed) return this.recorder.close();
    if (this.needsResume) return; // wait for her first key press
    if (this.state.status === "ready") await this.greet();
  }

  private greet() {
    return this.say(`नमस्ते ${this.state.config.studentName}। उत्तर के लिए स्पेस, आदेश के लिए कंट्रोल दबाए रखें। बोलिए: परीक्षा शुरू करो।`);
  }

  dispose() {
    this.disposed = true;
    window.clearInterval(this.timer);
    this.engine.abort();
    this.recorder.close(); // release the mic (the browser's "in use" dot goes away)
    stopSpeaking();
  }

  /** First key press after a reload: unlock audio and tell her where she is. */
  async resume() {
    this.needsResume = false;
    unlockAudio();
    this.recorder.resume();
    this.emit();
    if (this.state.status === "ready") return this.greet();
    await this.say(`परीक्षा जारी: प्रश्न ${this.state.current}। ${this.timeLeftText()}`);
  }

  // ---- holding keys ----------------------------------------------------------------

  async startHold(kind: HoldKind) {
    if (this.listening || this.disposed) return;
    if (this.busy) {
      // She pressed again while the last hold was still being processed (up to ~2 s).
      // Ignoring it silently lost what she said next; start as soon as we are free.
      this.queuedHold = kind;
      return;
    }
    stopSpeaking();
    this.recorder.resume();
    if (this.state.status === "submitted") {
      await this.say("परीक्षा जमा हो चुकी है।");
      return;
    }
    this.listening = kind;
    this.interim = "";
    this.emit();
    this.recorder.start();
    await this.engine.start();
    if (this.listening === kind) beepListen(); // beep only once the mic is live
  }

  /** `tooShort` holds (< 0.4 s) are thrown away silently. */
  async endHold(kind: HoldKind, tooShort: boolean) {
    if (this.queuedHold === kind && this.listening !== kind) {
      // Released before the mic could open: tell her, rather than lose it silently.
      this.queuedHold = null;
      if (!tooShort) {
        beepError();
        void this.say("कुछ सुनाई नहीं दिया, दोबारा बोलिए।");
      }
      return;
    }
    if (this.listening !== kind) return;
    this.listening = null;
    this.busy = true;
    this.emit();
    tickStop();
    const audio = await this.recorder.stop();
    if (tooShort) {
      this.engine.abort();
      this.busy = false;
      this.interim = "";
      this.emit();
      return;
    }
    let heard: Heard;
    try {
      heard = await this.engine.stop(audio);
    } catch {
      heard = { text: "", confidence: 0, error: "other" };
    }
    this.interim = "";
    try {
      if (heard.error === "not-allowed") {
        beepError();
        await this.say("माइक बंद है, शिक्षक को बुलाइए।");
      } else if (kind === "command") {
        await this.onCommand(heard);
      } else {
        await this.onDictation(heard, audio);
      }
    } finally {
      this.busy = false;
      this.emit();
      if (this.timeUp && this.state.status === "running") {
        this.queuedHold = null;
        await this.submit(true);
      } else if (this.queuedHold) {
        const next = this.queuedHold;
        this.queuedHold = null;
        void this.startHold(next);
      }
    }
  }

  /** End whatever hold is active, e.g. when the window loses focus mid-hold. */
  endActiveHold(tooShort: boolean) {
    this.queuedHold = null;
    if (this.listening) return this.endHold(this.listening, tooShort);
  }

  // ---- commands --------------------------------------------------------------------

  private async onCommand(heard: Heard) {
    const text = heard.text.trim();
    if (!text) {
      if (heard.error === "network") await this.say("इंटरनेट गया। दोबारा कोशिश कीजिए।");
      else await this.say("कुछ सुनाई नहीं दिया, दोबारा बोलिए।");
      return;
    }
    this.log("command", `heard: ${text}`);

    if (this.pending && this.pending.kind !== "flagRetry") {
      const yn = yesNo(text);
      if (yn !== null) {
        this.unclearReplies = 0;
        await this.resolvePending(yn);
        return;
      }
      // A different clear command cancels the question and runs.
      const m = matchCommand(text);
      if (m.decision === "run" && m.id && m.id !== "yes" && m.id !== "no") {
        this.clearPending();
        await this.run(m.id, m.n);
        return;
      }
      if (this.unclearReplies === 0) {
        this.unclearReplies++;
        await this.askPendingAgain();
      } else {
        this.unclearReplies = 0;
        await this.resolvePending(false);
      }
      return;
    }

    if (this.pending?.kind === "flagRetry") this.clearPending(); // she moved on

    const m = matchCommand(text);
    if (m.decision === "run" && m.id) {
      await this.run(m.id, m.n);
    } else if (m.decision === "confirm" && m.id) {
      this.pending = { kind: "confirmCommand", match: m };
      await this.say(`क्या आपने कहा: ${m.canonical}? हाँ या नहीं।`);
    } else {
      beepError();
      await this.say("समझ नहीं आया। मदद के लिए बोलिए: मदद।");
    }
    this.commit();
  }

  private async run(id: CommandId, n?: number) {
    const s = this.state;
    const always: CommandId[] = ["start", "help", "repeat", "time"];
    if (s.status === "ready" && !always.includes(id)) {
      await this.say("पहले बोलिए: परीक्षा शुरू करो।");
      return;
    }
    this.log("command", id + (n ? ` ${n}` : ""));
    switch (id) {
      case "start":
        if (s.status === "running") return this.say("परीक्षा पहले से चल रही है।");
        s.status = "running";
        s.startedAt = Date.now();
        s.current = 1;
        this.commit();
        await this.say(`${s.config.questions.length} प्रश्न, ${s.config.minutes} मिनट। शुरू।`);
        return this.readQuestion(1);
      case "readQuestion":
        return this.readQuestion(n ?? s.current);
      case "repeatQuestion":
        return this.readQuestion(s.current);
      case "next":
        if (s.current >= s.config.questions.length) return this.say("यह आखिरी प्रश्न है।");
        return this.readQuestion(s.current + 1);
      case "prev":
        if (s.current <= 1) return this.say("यह पहला प्रश्न है।");
        return this.readQuestion(s.current - 1);
      case "lastLine": {
        const seg = this.liveSegments(s.current).at(-1);
        if (!seg) return this.say(`प्रश्न ${s.current} में अभी कुछ नहीं लिखा।`);
        if (seg.audioOnly) return this.say("यह हिस्सा केवल आवाज़ में सुरक्षित है।");
        return this.say(wordsToText(seg.words), 0.7);
      }
      case "fullAnswer": {
        const segs = this.liveSegments(s.current);
        if (!segs.length) return this.say(`प्रश्न ${s.current} में अभी कुछ नहीं लिखा।`);
        const text = segs
          .map((seg, i) => `हिस्सा ${i + 1}। ${seg.audioOnly ? "केवल आवाज़।" : wordsToText(seg.words)}`)
          .join(" ");
        return this.say(text);
      }
      case "delete": {
        const seg = this.liveSegments(s.current).at(-1);
        if (!seg) return this.say("हटाने को कुछ नहीं है।");
        seg.deleted = true;
        this.undoStack.push(seg.id);
        this.flagQueue = this.flagQueue.filter((f) => f.segId !== seg.id);
        this.log("edit", `deleted segment ${seg.id}: ${wordsToText(seg.words)}`);
        this.commit();
        return this.say(`हटा दिया: ${seg.words.filter((w) => w !== "\n").slice(0, 3).join(" ")}।`);
      }
      case "undo": {
        const id2 = this.undoStack.pop();
        const seg = s.segments.find((x) => x.id === id2);
        if (!seg) return this.say("वापस लाने को कुछ नहीं है।");
        seg.deleted = false;
        s.current = seg.q;
        this.log("edit", `restored segment ${seg.id}`);
        this.commit();
        return this.say("वापस आ गया।");
      }
      case "checkWords": {
        this.flagQueue = [];
        for (const seg of this.liveSegments(s.current)) {
          seg.flags.forEach((f, i) => {
            if (f.status === "open") this.flagQueue.push({ segId: seg.id, flagIdx: i });
          });
        }
        if (!this.flagQueue.length) return this.say("जाँचने को कोई शब्द नहीं है।");
        return this.nextFlag();
      }
      case "time":
        if (s.status !== "running") return this.say(`कुल समय ${s.config.minutes} मिनट है।`);
        return this.say(this.timeLeftText());
      case "repeat":
        return repeatLast();
      case "help":
        return this.say(HELP_TEXT);
      case "submit": {
        const answered = s.config.questions.filter((q) => this.liveSegments(q.n).length > 0).map((q) => q.n);
        const blank = s.config.questions.filter((q) => !answered.includes(q.n)).map((q) => q.n);
        const blankText = blank.length ? `, प्रश्न ${blank.join(", ")} खाली` : "";
        this.pending = { kind: "confirmSubmit" };
        return this.say(`${answered.length} प्रश्नों के उत्तर${blankText}। जमा करने के लिए बोलिए: हाँ जमा करो।`);
      }
      case "yes":
      case "no":
        return this.say("अभी कोई सवाल नहीं पूछा गया।");
    }
  }

  private async readQuestion(n: number) {
    const q = this.state.config.questions.find((x) => x.n === n);
    if (!q) return this.say(`प्रश्न ${n} नहीं है। कुल ${this.state.config.questions.length} प्रश्न हैं।`);
    this.state.current = n;
    this.commit();
    await this.say(`प्रश्न ${n}। ${q.text}`);
  }

  // ---- dictation ---------------------------------------------------------------------

  private async onDictation(heard: Heard, audio: Blob | null) {
    const s = this.state;
    if (s.status !== "running") {
      await this.say("पहले कंट्रोल दबाकर बोलिए: परीक्षा शुरू करो।");
      return;
    }
    const text = heard.text.trim();

    // Re-saying a doubtful word: replace only that word.
    if (this.pending?.kind === "flagRetry") return this.onFlagRetry(text);
    // Pressing Space during any question skips it and keeps dictating.
    if (this.pending) this.clearPending();

    if (!text) {
      if (heard.error === "network" && audio) {
        const n = s.segments.filter((x) => x.audioOnly).length + 1;
        await this.addSegment([`[ऑडियो ${n}]`], audio, 0, true);
        return this.say("इंटरनेट गया, आपकी आवाज़ सुरक्षित है।");
      }
      return this.say("कुछ सुनाई नहीं दिया, दोबारा बोलिए।");
    }

    const cmd = looksLikeCommand(text);
    if (cmd) {
      this.pending = { kind: "wasCommand", match: cmd, text, audio, confidence: heard.confidence };
      return this.say("क्या यह आदेश था? हाँ या नहीं।");
    }
    await this.acceptDictation(text, audio, heard.confidence);
  }

  private async acceptDictation(text: string, audio: Blob | null, confidence: number) {
    const words = applySpokenPunctuation(text);
    const seg = await this.addSegment(words, audio, confidence, false);
    await this.say(`प्रश्न ${seg.q} में लिख लिया।`);
    if (confidence > 0 && confidence < 0.6) {
      this.pending = { kind: "lowConfidence", segId: seg.id };
      return this.say(`पक्का नहीं सुना। आपने कहा: ${wordsToText(words)}। सही है?`);
    }
    this.flagQueue = seg.flags.map((_, i) => ({ segId: seg.id, flagIdx: i }));
    if (this.flagQueue.length) await this.nextFlag();
  }

  private async addSegment(words: string[], audio: Blob | null, confidence: number, audioOnly: boolean): Promise<Segment> {
    const s = this.state;
    const seg: Segment = {
      id: uid(),
      q: s.current,
      words,
      flags: audioOnly ? [] : findFlags(words, s.config.questions, s.config.glossary),
      createdAt: Date.now(),
      hasAudio: Boolean(audio),
      audioOnly,
    };
    if (audio) await saveAudio(seg.id, audio);
    s.segments = [...s.segments, seg];
    this.log("dictation", `Q${seg.q}: ${wordsToText(words)}${confidence ? ` (confidence ${confidence.toFixed(2)})` : ""}`);
    this.commit();
    return seg;
  }

  // ---- doubtful words -----------------------------------------------------------------

  private findFlag(segId: string, flagIdx: number): { seg: Segment; flag: Flag } | null {
    const seg = this.state.segments.find((x) => x.id === segId);
    const flag = seg?.flags[flagIdx];
    return seg && flag ? { seg, flag } : null;
  }

  private async nextFlag(): Promise<void> {
    const item = this.flagQueue.shift();
    if (!item) return;
    const found = this.findFlag(item.segId, item.flagIdx);
    if (!found || found.flag.status !== "open") return this.nextFlag();
    this.pending = { kind: "flag", ...item };
    await this.askFlag(found.flag);
  }

  private async askFlag(flag: Flag) {
    if (flag.suggestion) return this.say(`क्या आपका मतलब ${flag.suggestion} है?`);
    const spoken = hasDigit(flag.word) ? digitsToHindiWords(flag.word) : flag.word;
    return this.say(`यह शब्द पक्का नहीं: ${spoken}। सही है?`);
  }

  private async onFlagRetry(text: string) {
    const p = this.pending as Extract<Pending, { kind: "flagRetry" }>;
    const found = this.findFlag(p.segId, p.flagIdx);
    if (!found) return this.clearPending();
    const { seg, flag } = found;
    if (!text) {
      flag.misses++;
      if (flag.misses >= 2) return this.markUnresolved(flag);
      return this.say("दोबारा बोलिए, या स्पेलिंग बोलिए।");
    }
    const replacement = lettersToWord(text) ?? text.trim().split(/\s+/).join(" ");
    const old = seg.words[flag.index];
    const tail = old.slice(bareWord(old).length); // keep its punctuation
    seg.words = seg.words.map((w, i) => (i === flag.index ? replacement + tail : w));
    flag.status = "fixed";
    flag.word = replacement;
    this.log("edit", `word "${bareWord(old)}" -> "${replacement}" (student re-said it)`);
    this.pending = null;
    this.commit();
    await this.say(`बदल दिया: ${replacement}।`);
    await this.nextFlag();
  }

  private async markUnresolved(flag: Flag) {
    flag.status = "unresolved";
    this.pending = null;
    this.log("edit", `word "${flag.word}" left marked [?]`);
    this.commit();
    await this.say("निशान लगा दिया।");
    await this.nextFlag();
  }

  // ---- pending questions -----------------------------------------------------------------

  private clearPending() {
    this.pending = null;
    this.flagQueue = [];
    this.unclearReplies = 0;
  }

  private async askPendingAgain() {
    const p = this.pending;
    if (!p) return;
    if (p.kind === "flag") {
      const f = this.findFlag(p.segId, p.flagIdx);
      if (f) return this.askFlag(f.flag);
    }
    if (p.kind === "confirmSubmit") return this.say("जमा करने के लिए बोलिए: हाँ जमा करो। नहीं तो बोलिए: नहीं।");
    if (p.kind === "confirmCommand") return this.say(`क्या आपने कहा: ${p.match.canonical}? हाँ या नहीं।`);
    if (p.kind === "wasCommand") return this.say("क्या यह आदेश था? हाँ या नहीं।");
    if (p.kind === "lowConfidence") return this.say("सही है? हाँ या नहीं।");
  }

  private async resolvePending(yes: boolean) {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    switch (p.kind) {
      case "confirmCommand":
        if (yes && p.match.id) return this.run(p.match.id, p.match.n);
        return this.say("ठीक है, कुछ नहीं किया।");
      case "confirmSubmit":
        if (yes) return this.submit(false);
        return this.say("परीक्षा जारी है।");
      case "wasCommand":
        if (yes && p.match.id) return this.run(p.match.id, p.match.n);
        return this.acceptDictation(p.text, p.audio, p.confidence);
      case "lowConfidence": {
        const seg = this.state.segments.find((x) => x.id === p.segId);
        if (!seg) return;
        if (yes) {
          this.flagQueue = seg.flags.map((_, i) => ({ segId: seg.id, flagIdx: i }));
          return this.nextFlag();
        }
        seg.deleted = true;
        this.undoStack.push(seg.id);
        this.log("edit", `student rejected low-confidence segment ${seg.id}`);
        this.commit();
        return this.say("हटा दिया, दोबारा बोलिए।");
      }
      case "flag": {
        const found = this.findFlag(p.segId, p.flagIdx);
        if (!found) return this.nextFlag();
        const { seg, flag } = found;
        if (yes) {
          if (flag.suggestion) {
            const old = seg.words[flag.index];
            const tail = old.slice(bareWord(old).length);
            seg.words = seg.words.map((w, i) => (i === flag.index ? flag.suggestion + tail : w));
            flag.status = "fixed";
            this.log("edit", `word "${flag.word}" -> "${flag.suggestion}" (student confirmed glossary spelling)`);
            flag.word = flag.suggestion;
          } else {
            flag.status = "kept";
            this.log("edit", `word "${flag.word}" confirmed by student`);
          }
          this.commit();
          return this.nextFlag();
        }
        this.pending = { kind: "flagRetry", segId: p.segId, flagIdx: p.flagIdx };
        return this.say("स्पेस दबाकर शब्द दोबारा बोलिए, या स्पेलिंग बोलिए।");
      }
      case "flagRetry":
        return;
    }
  }

  // ---- submit and timer ---------------------------------------------------------------------

  async submit(timeUp: boolean) {
    const s = this.state;
    if (s.status !== "running") return;
    s.status = "submitted";
    s.submittedAt = Date.now();
    this.clearPending();
    this.log("system", timeUp ? "time up: auto-submitted" : "submitted by student");
    this.commit();
    await this.say(timeUp ? "समय समाप्त। आपके उत्तर जमा हो गए।" : "जमा हो गया। आपके उत्तर शिक्षक के पास हैं।");
  }

  remainingSec(): number {
    const s = this.state;
    if (!s.startedAt) return s.config.minutes * 60;
    const end = s.submittedAt ?? Date.now();
    return Math.max(0, Math.round(s.config.minutes * 60 - (end - s.startedAt) / 1000));
  }

  private timeLeftText(): string {
    const sec = this.remainingSec();
    if (sec < 60) return `${sec} सेकंड बचे हैं।`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return s ? `${m} मिनट ${s} सेकंड बचे हैं।` : `${m} मिनट बचे हैं।`;
  }

  private tick() {
    const s = this.state;
    if (s.status !== "running") return;
    const sec = this.remainingSec();
    this.emit();
    if (sec <= 0) {
      if (!this.timeUp) this.timeUpAt = Date.now();
      this.timeUp = true;
      if (!this.listening && !this.busy) void this.submit(true);
      // Her last sentence is kept, but a key held (or stuck) long after time-up
      // must not block the auto-submit forever.
      else if (this.listening && Date.now() - this.timeUpAt > 15_000) void this.endActiveHold(false);
      return;
    }
    if (this.listening || this.busy || this.needsResume) return;
    for (const m of [5, 1]) {
      if (sec <= m * 60 && sec > m * 60 - 30 && s.config.minutes > m && !s.announced.includes(m)) {
        s.announced = [...s.announced, m];
        this.commit();
        void this.say(`${m} मिनट बचे हैं।`);
        return;
      }
    }
    this.checkNoise();
  }

  private checkNoise() {
    if (isSpeaking() || !this.recorder.ready) return;
    const level = this.recorder.level();
    const loud = level > Math.max(0.04, this.noiseBaseline * 3);
    this.loudChecks = loud ? this.loudChecks + 1 : 0;
    if (this.loudChecks >= 4 && Date.now() - this.lastNoiseAlert > 180_000) {
      this.lastNoiseAlert = Date.now();
      this.loudChecks = 0;
      this.log("system", `background noise high (rms ${level.toFixed(3)})`);
      void this.say("शोर ज़्यादा है, माइक पास रखें।");
    }
  }

  private liveSegments(q: number): Segment[] {
    return this.state.segments.filter((x) => x.q === q && !x.deleted);
  }
}

export { COMMANDS };
