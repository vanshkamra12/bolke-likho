// ExamController: the student's whole voice flow, independent of React.
// Core rule: write exactly what she says. Never correct, rephrase or translate;
// the only edits are ones she confirms herself ("हाँ", or re-saying a word).
import type { ExamState, Flag, LogEntry, Segment } from "../types";
import { answerProgress, liveSegments, openFlagRefs, preview, replaceWord, type FlagRef } from "./answer";
import { dueMinuteAlert, passedAlerts, remainingSeconds } from "./clock";
import { HELP_TEXT, looksLikeCommand, matchCommand, yesNo, type CommandId, type CommandMatch } from "./commands";
import { findFlags } from "./flags";
import { SAY } from "./phrases";
import { Recorder, SarvamEngine, WebSpeechEngine, type Engine, type Heard } from "./speech";
import { saveAudio, saveState } from "./storage";
import { applySpokenPunctuation, digitsToHindiWords, hasDigit, lettersToWord, wordsToText } from "./text";
import { beepError, beepListen, isSpeaking, loadVoices, repeatLast, speak, stopSpeaking, tickStop, unlockAudio } from "./voice";

export type HoldKind = "dictate" | "command";

/** What the app is waiting for her to answer. */
type Pending =
  | { kind: "confirmCommand"; match: CommandMatch }
  | { kind: "confirmSubmit" }
  | ({ kind: "flag" } & FlagRef)
  | ({ kind: "flagRetry" } & FlagRef) // she said "no": the next Space hold re-says that word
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

/** Commands that make sense before "परीक्षा शुरू करो". */
const BEFORE_START: CommandId[] = ["start", "help", "repeat", "time"];
/** Below this the segment is read back for her to confirm. Chrome often reports 0 (unknown). */
const LOW_CONFIDENCE = 0.6;
/** Read-back speed for "आखिरी लाइन": slower than replies so she can check every word. */
const READ_BACK_RATE = 0.7;
/** A key held (or stuck) this long after time-up is released so the exam still submits. */
const TIME_UP_GRACE_MS = 15_000;
/** Noise must stay high for this many one-second ticks, so a cough does not trigger it. */
const NOISE_TICKS = 4;
const NOISE_ALERT_GAP_MS = 180_000;
/**
 * When recognition gives no text, a clip at least this long and this big is kept
 * as an audio-only line (she spoke; the engine failed). Shorter ones are taps.
 * Without internet the clip is kept at any length, as before.
 */
const KEEP_AUDIO_MIN_MS = 1500;
const KEEP_AUDIO_MIN_BYTES = 4000;
/** An alert this many seconds after its mark still says "N मिनट"; later it says the real time left. */
const ALERT_ON_TIME_SEC = 10;

const newId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

export class ExamController {
  private state: ExamState;
  private engine: Engine;
  private recorder = new Recorder();
  private listeners = new Set<(s: Snapshot) => void>();
  private disposed = false;

  private listening: HoldKind | null = null;
  private listeningSince = 0;
  /** True while a finished hold is being recognised and handled. */
  private busy = false;
  /** A key pressed while `busy`; it starts as soon as the previous hold is done. */
  private queuedHold: HoldKind | null = null;
  private interim = "";
  private lastSpoken = "";
  private needsResume = false;

  private pending: Pending | null = null;
  private unclearReplies = 0;
  private flagQueue: FlagRef[] = [];
  private undoStack: string[] = [];

  private timer: number | undefined;
  private timeUp = false;
  private timeUpAt = 0;

  private noiseBaseline = 0.01;
  private loudTicks = 0;
  private lastNoiseAlert = 0;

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
    // her first key press. That applies to a "ready" exam too: the greeting waits
    // for that key press, because before it she would hear nothing.
    this.needsResume = Boolean(opts.resumed && (state.status === "running" || state.status === "ready"));
  }

  // ---- subscription and state -------------------------------------------------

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

  /** Autosave and re-render. The new top-level object lets React see the change. */
  private commit() {
    this.state = { ...this.state };
    saveState(this.state);
    this.emit();
  }

  private log(kind: LogEntry["kind"], detail: string) {
    this.state.log = [...this.state.log, { t: Date.now(), kind, detail }];
  }

  /** Queue a spoken reply. Deliberately not awaited, so a key press can always cut it off. */
  private say(text: string, rate?: number) {
    this.lastSpoken = text;
    this.emit();
    void speak(text, { rate });
  }

  /** "Q2 line 3": where a segment sits in its question, counting lines not deleted. */
  private lineLabel(seg: Segment): string {
    const live = this.state.segments.filter((x) => x.q === seg.q && (!x.deleted || x === seg));
    return `Q${seg.q} line ${live.indexOf(seg) + 1}`;
  }

  private currentSegments(): Segment[] {
    return liveSegments(this.state.segments, this.state.current);
  }

  // ---- lifecycle --------------------------------------------------------------

  /** Called once the exam screen is open (after the teacher's click unlocked audio). */
  async open() {
    // The timer runs even if the mic fails, so the clock never silently stops.
    this.timer = window.setInterval(() => this.tick(), 1000);
    void loadVoices(); // after a reload Setup never ran, so pick the Hindi voice here
    try {
      await this.recorder.init();
    } catch (e) {
      if (this.disposed) return;
      this.log("error", `Microphone blocked (${(e as Error)?.name ?? "error"})`);
      this.commit();
      this.say(SAY.micBlocked);
      return;
    }
    if (this.disposed) return this.recorder.close();
    if (this.needsResume) return; // wait for her first key press
    if (this.state.status === "ready") this.greet();
  }

  private greet() {
    this.say(SAY.greet(this.state.config.studentName));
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
    // The resume message says the time left, so alerts already passed are not repeated.
    const sec = this.remainingSec();
    this.state.announced = passedAlerts(sec, this.state.announced);
    this.commit();
    this.say(SAY.resumed(this.state.current, SAY.timeLeft(sec)));
  }

  // ---- holding keys -----------------------------------------------------------

  async startHold(kind: HoldKind) {
    if (this.listening || this.disposed) return;
    if (this.busy) {
      // Processing the last hold takes up to ~2 s. A press during that time is
      // queued and starts as soon as we are free, so what she says next is kept.
      this.queuedHold = kind;
      return;
    }
    stopSpeaking();
    this.recorder.resume();
    if (this.state.status === "submitted") return this.say(SAY.alreadySubmitted);
    this.listening = kind;
    this.listeningSince = Date.now();
    this.interim = "";
    this.emit();
    this.recorder.start();
    await this.engine.start();
    if (this.listening === kind) beepListen(); // beep only once the mic is live
  }

  /**
   * `tooShort` holds (< 0.4 s, or cancelled by another key) are thrown away silently.
   * `timedOut`: the screen's safety limit ended a hold whose key is still down (or
   * whose release was lost); her words are kept and she is told to press again.
   */
  async endHold(kind: HoldKind, tooShort: boolean, timedOut = false) {
    if (this.queuedHold === kind && this.listening !== kind) {
      // Released before the mic could open: tell her, rather than lose it silently.
      this.queuedHold = null;
      if (!tooShort) {
        beepError();
        this.say(SAY.nothingHeard);
      }
      return;
    }
    if (this.listening !== kind) return;
    const heldMs = Date.now() - this.listeningSince;
    this.listening = null;
    this.busy = true;
    this.emit();
    tickStop();
    try {
      const audio = await this.recorder.stop();
      if (tooShort) return this.engine.abort();
      const heard = await this.recognise(audio);
      this.interim = "";
      if (kind === "command") await this.onCommand(heard);
      else await this.onDictation(heard, audio, heldMs);
      if (timedOut) {
        // Said after recognition, so this message can never end up in her answer.
        this.log("system", `Key held over ${Math.round(heldMs / 1000)} s: hold ended automatically`);
        this.commit();
        this.say(SAY.holdTooLong);
      }
    } finally {
      this.busy = false;
      this.interim = "";
      this.emit();
      await this.afterHold();
    }
  }

  /**
   * The other key was pressed during a hold. The screen cancels the hold (its
   * words are dropped), so tell her why instead of losing them silently.
   */
  secondKeyPressed() {
    beepError();
    this.say(SAY.oneKeyOnly);
  }

  /** End whatever hold is active, e.g. when the window loses focus mid-hold. */
  endActiveHold(tooShort: boolean) {
    this.queuedHold = null;
    if (this.listening) return this.endHold(this.listening, tooShort);
  }

  private async recognise(audio: Blob | null): Promise<Heard> {
    try {
      return await this.engine.stop(audio);
    } catch {
      return { text: "", confidence: 0, error: "other" };
    }
  }

  /** Time-up waits for the hold in progress; a key pressed meanwhile starts now. */
  private async afterHold() {
    if (this.timeUp && this.state.status === "running") {
      this.queuedHold = null;
      await this.submit(true);
    } else if (this.queuedHold) {
      const next = this.queuedHold;
      this.queuedHold = null;
      void this.startHold(next);
    }
  }

  // ---- commands ---------------------------------------------------------------

  private async onCommand(heard: Heard) {
    const text = heard.text.trim();
    if (!text) {
      if (heard.error === "not-allowed") beepError();
      return this.say(SAY.hearingProblem(heard.error, false));
    }
    this.log("command", `Heard “${text}”`);

    if (this.pending && this.pending.kind !== "flagRetry") return this.answerPending(text);

    const m = matchCommand(text);
    if (this.pending?.kind === "flagRetry") {
      if (isRepeat(m)) {
        void repeatLast(); // re-hear the instruction and keep waiting for the word
        return;
      }
      this.clearPending(); // she moved on
    }
    if (m.decision === "run" && m.id) {
      await this.run(m.id, m.n);
    } else if (m.decision === "confirm" && m.id) {
      this.pending = { kind: "confirmCommand", match: m };
      this.say(SAY.didYouSay(m.canonical ?? ""));
    } else {
      beepError();
      this.say(SAY.notUnderstood);
    }
    this.commit();
  }

  /** A command-key reply while a yes/no question is open. */
  private async answerPending(text: string) {
    const yn = yesNo(text);
    if (yn !== null) {
      this.unclearReplies = 0;
      return this.resolvePending(yn);
    }
    const m = matchCommand(text);
    if (isRepeat(m)) {
      void repeatLast(); // "दोहराओ" re-says the question; it must not cancel it
      return;
    }
    // Any other clear command cancels the question and runs.
    if (m.decision === "run" && m.id && m.id !== "yes" && m.id !== "no") {
      this.clearPending();
      return this.run(m.id, m.n);
    }
    // First unclear reply: ask again. Second: take it as "no", the safe answer.
    if (this.unclearReplies === 0) {
      this.unclearReplies++;
      return this.askPendingAgain();
    }
    this.unclearReplies = 0;
    return this.resolvePending(false);
  }

  private async run(id: CommandId, n?: number) {
    const s = this.state;
    if (s.status === "ready" && !BEFORE_START.includes(id)) return this.say(SAY.startFirst);
    if (id !== "start") this.log("command", commandLabel(id, n)); // startExam logs "Exam started"
    switch (id) {
      case "start":
        return this.startExam();
      case "readQuestion":
        return this.readQuestion(n ?? s.current);
      case "repeatQuestion":
        return this.readQuestion(s.current);
      case "next":
        if (s.current >= s.config.questions.length) return this.say(SAY.lastQuestion);
        return this.readQuestion(s.current + 1);
      case "prev":
        if (s.current <= 1) return this.say(SAY.firstQuestion);
        return this.readQuestion(s.current - 1);
      case "lastLine":
        return this.readLastLine();
      case "fullAnswer":
        return this.readFullAnswer();
      case "delete":
        return this.deleteLast();
      case "undo":
        return this.undoDelete();
      case "checkWords":
        this.flagQueue = openFlagRefs(this.currentSegments());
        if (!this.flagQueue.length) return this.say(SAY.noWordsToCheck);
        return this.nextFlag();
      case "time":
        return this.say(s.status === "running" ? SAY.timeLeft(this.remainingSec()) : SAY.totalTime(s.config.minutes));
      case "repeat":
        // Not awaited, so a key press can interrupt the replay.
        void repeatLast();
        return;
      case "help":
        return this.say(HELP_TEXT);
      case "submit":
        return this.askSubmit();
      case "yes":
      case "no":
        return this.say(SAY.nothingAsked);
    }
  }

  private startExam() {
    const s = this.state;
    if (s.status === "running") return this.say(SAY.alreadyRunning);
    s.status = "running";
    s.startedAt = Date.now();
    s.current = 1;
    this.log("system", "Exam started");
    this.commit();
    this.say(SAY.started(s.config.questions.length, s.config.minutes));
    this.readQuestion(1);
  }

  private readQuestion(n: number) {
    const { questions } = this.state.config;
    const q = questions.find((x) => x.n === n);
    if (!q) return this.say(SAY.noSuchQuestion(n, questions.length));
    this.state.current = n;
    this.commit();
    this.say(SAY.question(n, q.text));
  }

  private readLastLine() {
    const seg = this.currentSegments().at(-1);
    if (!seg) return this.say(SAY.nothingWritten(this.state.current));
    if (seg.audioOnly) return this.say(SAY.audioOnlyPart);
    this.say(wordsToText(seg.words), READ_BACK_RATE);
  }

  private readFullAnswer() {
    const segs = this.currentSegments();
    if (!segs.length) return this.say(SAY.nothingWritten(this.state.current));
    this.say(segs.map((seg, i) => SAY.answerPart(i + 1, seg.audioOnly ? null : wordsToText(seg.words))).join(" "));
  }

  private deleteLast() {
    const seg = this.currentSegments().at(-1);
    if (!seg) return this.say(SAY.nothingToDelete);
    this.softDelete(seg, `Deleted ${this.lineLabel(seg)}: ${wordsToText(seg.words)}`);
    this.say(SAY.deleted(preview(seg.words)));
  }

  /** Deleted segments stay in state (and on the teacher's log) so "वापस लाओ" can restore them. */
  private softDelete(seg: Segment, logDetail: string) {
    seg.deleted = true;
    this.undoStack.push(seg.id);
    this.flagQueue = this.flagQueue.filter((f) => f.segId !== seg.id);
    this.log("edit", logDetail);
    this.commit();
  }

  private undoDelete() {
    const id = this.undoStack.pop();
    const seg = this.state.segments.find((x) => x.id === id);
    if (!seg) return this.say(SAY.nothingToRestore);
    seg.deleted = false;
    this.state.current = seg.q;
    this.log("edit", `Restored ${this.lineLabel(seg)}`);
    this.commit();
    this.say(SAY.restored);
  }

  private askSubmit() {
    const { answered, blank } = answerProgress(this.state.config.questions, this.state.segments);
    this.pending = { kind: "confirmSubmit" };
    this.say(SAY.submitSummary(answered.length, blank));
  }

  // ---- dictation --------------------------------------------------------------

  private async onDictation(heard: Heard, audio: Blob | null, heldMs: number) {
    if (this.state.status !== "running") return this.say(SAY.dictateBeforeStart);
    const text = heard.text.trim();

    // Re-saying a doubtful word: replace only that word.
    if (this.pending?.kind === "flagRetry") return this.onFlagRetry(this.pending, text);
    // Pressing Space during any other question skips it and keeps dictating.
    if (this.pending) this.clearPending();

    if (!text) {
      // Never throw away what she said: whatever made recognition fail, keep the clip.
      const keep =
        audio && (heard.error === "network" || (heldMs >= KEEP_AUDIO_MIN_MS && audio.size > KEEP_AUDIO_MIN_BYTES));
      if (heard.error === "not-allowed") beepError();
      if (keep) return this.keepAudioOnly(audio, heard.error);
      return this.say(SAY.hearingProblem(heard.error, false));
    }

    // She may have held Space instead of Ctrl for a command: ask rather than write it.
    const cmd = looksLikeCommand(text);
    if (cmd) {
      this.pending = { kind: "wasCommand", match: cmd, text, audio, confidence: heard.confidence };
      return this.say(SAY.wasItCommand);
    }
    await this.acceptDictation(text, audio, heard.confidence);
  }

  /** Recognition gave no text: keep her recording as an audio-only line so nothing is lost. */
  private async keepAudioOnly(audio: Blob, error: Heard["error"]) {
    const n = this.state.segments.filter((x) => x.audioOnly).length + 1;
    const why =
      error === "network" ? "no internet" : error === "not-allowed" ? "microphone or speech service blocked" : "not recognised";
    await this.addSegment([`[ऑडियो ${n}]`], audio, 0, true, `${why}: audio kept`);
    this.say(SAY.hearingProblem(error, true));
  }

  private async acceptDictation(text: string, audio: Blob | null, confidence: number) {
    const words = applySpokenPunctuation(text);
    const seg = await this.addSegment(words, audio, confidence, false);
    this.say(SAY.written(seg.q));
    if (confidence > 0 && confidence < LOW_CONFIDENCE) {
      this.pending = { kind: "lowConfidence", segId: seg.id };
      return this.say(SAY.unsureHeard(wordsToText(words)));
    }
    return this.checkFlags(seg);
  }

  private async addSegment(
    words: string[],
    audio: Blob | null,
    confidence: number,
    audioOnly: boolean,
    audioOnlyNote = "audio kept",
  ): Promise<Segment> {
    const s = this.state;
    const seg: Segment = {
      id: newId(),
      q: s.current,
      words,
      flags: audioOnly ? [] : findFlags(words, s.config.questions, s.config.glossary),
      createdAt: Date.now(),
      hasAudio: Boolean(audio),
      audioOnly,
    };
    if (audio) await saveAudio(seg.id, audio);
    s.segments = [...s.segments, seg];
    const note = audioOnly ? ` (${audioOnlyNote})` : confidence ? ` (confidence ${Math.round(confidence * 100)}%)` : "";
    this.log("dictation", `${this.lineLabel(seg)}: ${wordsToText(words)}${note}`);
    this.commit();
    return seg;
  }

  // ---- doubtful words ---------------------------------------------------------

  private checkFlags(seg: Segment) {
    this.flagQueue = openFlagRefs([seg]);
    return this.nextFlag();
  }

  private findFlag(ref: FlagRef): { seg: Segment; flag: Flag } | null {
    const seg = this.state.segments.find((x) => x.id === ref.segId);
    const flag = seg?.flags[ref.flagIdx];
    return seg && flag ? { seg, flag } : null;
  }

  private nextFlag(): void {
    const ref = this.flagQueue.shift();
    if (!ref) return;
    const found = this.findFlag(ref);
    if (!found || found.flag.status !== "open") return this.nextFlag();
    this.pending = { kind: "flag", ...ref };
    this.askFlag(found.flag);
  }

  private askFlag(flag: Flag) {
    if (flag.suggestion) return this.say(SAY.glossaryMeant(flag.suggestion));
    // "1875" is read digit by digit: a misheard year is easier to catch that way.
    this.say(SAY.wordUnsure(hasDigit(flag.word) ? digitsToHindiWords(flag.word) : flag.word));
  }

  private fixWord(seg: Segment, flag: Flag, replacement: string, reason: string) {
    seg.words = replaceWord(seg.words, flag.index, replacement);
    this.log("edit", `Word '${flag.word}' changed to '${replacement}' in ${this.lineLabel(seg)} (${reason})`);
    flag.status = "fixed";
    flag.word = replacement;
    this.commit();
  }

  private onFlagRetry(ref: FlagRef, text: string) {
    const found = this.findFlag(ref);
    if (!found) return this.clearPending();
    const { seg, flag } = found;
    if (!text) {
      flag.misses++;
      if (flag.misses >= 2) return this.markUnresolved(seg, flag);
      return this.say(SAY.sayAgainOrSpell);
    }
    // A spelled word ("सी एच एल") becomes letters; anything else is used as said.
    const spelled = lettersToWord(text);
    const replacement = spelled ?? text.split(/\s+/).join(" ");
    this.pending = null;
    this.fixWord(seg, flag, replacement, spelled ? "student spelled it" : "student re-said it");
    this.say(SAY.replaced(replacement));
    this.nextFlag();
  }

  /** After two failed re-tries the word stays as heard, marked [?] for the teacher. */
  private markUnresolved(seg: Segment, flag: Flag) {
    flag.status = "unresolved";
    this.pending = null;
    this.log("edit", `Word '${flag.word}' in ${this.lineLabel(seg)} left marked [?] (not confirmed)`);
    this.commit();
    this.say(SAY.markedUnresolved);
    this.nextFlag();
  }

  // ---- yes/no questions -------------------------------------------------------

  private clearPending() {
    this.pending = null;
    this.flagQueue = [];
    this.unclearReplies = 0;
  }

  private askPendingAgain() {
    const p = this.pending;
    switch (p?.kind) {
      case "flag": {
        const found = this.findFlag(p);
        if (found) this.askFlag(found.flag);
        return;
      }
      case "confirmSubmit":
        return this.say(SAY.confirmSubmitAgain);
      case "confirmCommand":
        return this.say(SAY.didYouSay(p.match.canonical ?? ""));
      case "wasCommand":
        return this.say(SAY.wasItCommand);
      case "lowConfidence":
        return this.say(SAY.isItRight);
    }
  }

  private async resolvePending(yes: boolean) {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    switch (p.kind) {
      case "confirmCommand":
        if (yes && p.match.id) return this.run(p.match.id, p.match.n);
        return this.say(SAY.nothingDone);
      case "confirmSubmit":
        if (yes) return this.submit(false);
        return this.say(SAY.examContinues);
      case "wasCommand":
        if (yes && p.match.id) return this.run(p.match.id, p.match.n);
        return this.acceptDictation(p.text, p.audio, p.confidence);
      case "lowConfidence": {
        const seg = this.state.segments.find((x) => x.id === p.segId);
        if (!seg) return this.say(SAY.nothingDone);
        if (yes) {
          this.say(SAY.kept); // then any doubtful word in the line is asked about
          return this.checkFlags(seg);
        }
        this.softDelete(seg, `Deleted ${this.lineLabel(seg)}, student said the read-back was wrong: ${wordsToText(seg.words)}`);
        return this.say(SAY.rejectedSegment);
      }
      case "flag": {
        const found = this.findFlag(p);
        if (!found) return this.nextFlag();
        const { seg, flag } = found;
        if (!yes) {
          this.pending = { kind: "flagRetry", segId: p.segId, flagIdx: p.flagIdx };
          return this.say(SAY.resayWord);
        }
        // Every answer gets a spoken reply, even when no other word is waiting.
        if (flag.suggestion) {
          this.fixWord(seg, flag, flag.suggestion, "student confirmed");
          this.say(SAY.replaced(flag.suggestion));
        } else {
          flag.status = "kept";
          this.log("edit", `Word '${flag.word}' in ${this.lineLabel(seg)} kept as heard (student confirmed)`);
          this.commit();
          this.say(SAY.kept);
        }
        return this.nextFlag();
      }
      case "flagRetry":
        return;
    }
  }

  // ---- submit, timer and noise ------------------------------------------------

  async submit(timeUp: boolean) {
    const s = this.state;
    if (s.status !== "running") return;
    s.status = "submitted";
    s.submittedAt = Date.now();
    this.clearPending();
    this.log("system", timeUp ? "Time up: submitted automatically" : "Submitted by the student");
    this.commit();
    this.say(timeUp ? SAY.timeUpSubmitted : SAY.submitted);
  }

  remainingSec(): number {
    const s = this.state;
    return remainingSeconds(s.config.minutes, s.startedAt, s.submittedAt ?? Date.now());
  }

  private tick() {
    const s = this.state;
    if (s.status !== "running") return;
    const sec = this.remainingSec();
    this.emit();
    if (sec <= 0) return this.onTimeUp();
    // Never talk over her, and stay quiet until her first key press after a reload.
    // An alert that falls due meanwhile waits and is spoken once she stops.
    if (this.listening || this.busy || this.needsResume) return;
    const alert = dueMinuteAlert(sec, s.config.minutes, s.announced);
    if (alert !== null) {
      s.announced = passedAlerts(sec, s.announced);
      this.commit();
      return this.say(alert * 60 - sec <= ALERT_ON_TIME_SEC ? SAY.minutesLeft(alert) : SAY.timeLeft(sec));
    }
    this.checkNoise();
  }

  private onTimeUp() {
    if (!this.timeUp) {
      this.timeUp = true;
      this.timeUpAt = Date.now();
    }
    // Her last sentence is kept (afterHold submits), but a key held or stuck long
    // after time-up must not block the auto-submit forever.
    if (!this.listening && !this.busy) void this.submit(true);
    else if (this.listening && Date.now() - this.timeUpAt > TIME_UP_GRACE_MS) void this.endActiveHold(false);
  }

  private checkNoise() {
    // Our own voice through the speakers would read as noise.
    if (isSpeaking() || !this.recorder.ready) return;
    const level = this.recorder.level();
    const loud = level > Math.max(0.04, this.noiseBaseline * 3);
    this.loudTicks = loud ? this.loudTicks + 1 : 0;
    if (this.loudTicks >= NOISE_TICKS && Date.now() - this.lastNoiseAlert > NOISE_ALERT_GAP_MS) {
      this.lastNoiseAlert = Date.now();
      this.loudTicks = 0;
      this.log("system", `Background noise high (level ${level.toFixed(3)})`);
      this.say(SAY.noisy);
    }
  }
}

/** How a command appears in the teacher's log. */
const COMMAND_LABELS: Record<CommandId, string> = {
  start: "Start exam",
  readQuestion: "Read question",
  repeatQuestion: "Read the question again",
  next: "Next question",
  prev: "Previous question",
  lastLine: "Read last line",
  fullAnswer: "Read whole answer",
  delete: "Delete last line",
  undo: "Undo delete",
  checkWords: "Check doubtful words",
  time: "Time left",
  repeat: "Repeat last reply",
  help: "Help",
  submit: "Asked to submit",
  yes: "Yes (nothing was asked)",
  no: "No (nothing was asked)",
};

function commandLabel(id: CommandId, n?: number): string {
  return COMMAND_LABELS[id] + (n ? ` ${n}` : "");
}

function isRepeat(m: CommandMatch): boolean {
  return m.decision === "run" && m.id === "repeat";
}
