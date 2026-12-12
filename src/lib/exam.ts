// ExamController: the student's whole voice flow, independent of React.
// Core rule: write exactly what she says. Never correct, rephrase or translate;
// the only edits are ones she confirms herself ("हाँ", or re-saying a word).
import type { ExamState, Flag, LogEntry, Segment } from "../types";
import {
  answerProgress,
  findPhrase,
  liveSegments,
  openFlagRefs,
  preview,
  replacePhrase,
  replaceWord,
  type FlagRef,
  type PhraseHit,
} from "./answer";
import { type ClosedGap, dueMinuteAlert, gapText, passedAlerts, remainingSeconds } from "./clock";
import {
  bareLineNumber,
  parseReplace,
  HELP_TEXT,
  looksLikeCommand,
  matchCommand,
  onlyYesNo,
  skipsWord,
  yesNo,
  type CommandId,
  type CommandMatch,
} from "./commands";
import { findFlags } from "./flags";
import { SAY } from "./phrases";
import {
  ChromeEngine,
  internetReachable,
  localEngineWorks,
  localHindiStatus,
  speechServiceReady,
  Recorder,
  SarvamEngine,
  type ChromeMode,
  type Engine,
  type Heard,
} from "./speech";
import { lastAlive, loadAudio, markAlive, saveAudio, saveState } from "./storage";
import { archiveResult, countResults } from "./archive";
import { applySpokenPunctuation, bareWord, digitsToHindiWords, extractNumber, hasDigit, isMostlyEnglish, lettersToWord, normalizeForMatch, wordsToText } from "./text";
import {
  beepError,
  beepListen,
  changeRate,
  currentRate,
  isSpeaking,
  loadVoices,
  repeatLast,
  setVoiceMode,
  speak,
  stopSpeaking,
  tickStop,
  unlockAudio,
} from "./voice";

/** Space starts and ends a dictation; Enter starts a command, which ends by itself. */
export type ListenKind = "dictate" | "command";
export type Connection = "online" | "device" | "audio";
/** What to tell her when the engine changes. */
type Announce = "offline" | "online" | "silent";

/** What the app is waiting for her to answer. */
type Pending =
  | { kind: "confirmCommand"; match: CommandMatch }
  | { kind: "confirmSubmit" }
  | ({ kind: "flag" } & FlagRef)
  | ({ kind: "flagRetry" } & FlagRef) // she said "no": the next Space hold re-says that word
  | { kind: "lowConfidence"; segId: string }
  | { kind: "replaceChoose"; x: string; y: string; hits: PhraseHit[] } // X occurs more than once: which?
  | { kind: "replaceConfirm"; x: string; y: string; hit: PhraseHit; prompt: string }
  | { kind: "writeLine"; text: string; audio: Blob | null; confidence: number; engine: string } // dictated only "लाइन 1"
  // 6+ words said with Enter that match no command: probably her answer, said with the wrong key.
  | { kind: "enterAnswer"; text: string; audio: Blob | null; confidence: number; engine: string }
  | { kind: "wasCommand"; match: CommandMatch; text: string; audio: Blob | null; confidence: number; engine: string };

export interface Snapshot {
  state: ExamState;
  listening: ListenKind | null;
  interim: string;
  lastSpoken: string;
  remainingSec: number;
  needsResume: boolean;
  waitingFor: string | null;
  /** What the recogniser heard when the app said "समझ नहीं आया", for the screen. */
  heardUnclear: string;
  /**
   * For the badge: "online"; "device" (no internet, Chrome's on-device engine is
   * writing); "audio" (no internet and no on-device engine: her audio is kept).
   */
  connection: Connection;
  /** Self-voicing with no Hindi voice: the app is silent; warn the teacher. */
  voiceMissing: boolean;
  /** Sarvam: her dictation has ended and its text has not come back yet ("लिख रहा हूँ…"). Display only. */
  transcribing: boolean;
  /** After submit: the result file in the laptop's results archive (count: results now kept). */
  archive: { status: "saving" } | { status: "saved"; count: number } | { status: "failed" } | null;
  /** The page was closed or reloaded mid-exam: shown to the teacher for a minute after reopening. */
  closedGap: ClosedGap | null;
}

/** A closed page shorter than this is not recorded (the open-page time is saved once a second). */
const GAP_MIN_MS = 2000;
/** The teacher's note about the gap stays on the exam screen this long. */
const GAP_NOTICE_MS = 60_000;

/** Commands that make sense before "परीक्षा शुरू करो". */
const BEFORE_START: CommandId[] = ["start", "help", "repeat", "time", "whereAmI", "faster", "slower"];
/** Below this the segment is read back for her to confirm. Chrome often reports 0 (unknown). */
const LOW_CONFIDENCE = 0.6;
/** Read-back speed for "आखिरी लाइन": slower than replies so she can check every word. */
const READ_BACK_RATE = 0.7;
/** A doubtful word is asked about at this speed at most, whatever speed she chose. */
const FLAG_ASK_MAX_RATE = 0.8;
/** A dictation ends by itself after this long, so the mic can never stay open. */
const MAX_DICTATE_MS = 180_000;
/** Sarvam takes at most 30 s of audio per request. */
const MAX_DICTATE_MS_SARVAM = 28_000;
/** A command ends this long after Chrome finalises her words (she paused)… */
const COMMAND_QUIET_MS = 1200;
/** …or after this long in any case (nothing said, or an engine without live results). */
const MAX_COMMAND_MS = 8000;
/**
 * Sarvam gives no live results, so its commands end on silence instead: COMMAND_QUIET_MS
 * after the mic level drops, once she has spoken for at least SPEECH_MIN_MS. The level is
 * read every SILENCE_POLL_MS; the beep's own sound is ignored for SILENCE_GRACE_MS.
 */
const SILENCE_POLL_MS = 100;
const SPEECH_MIN_MS = 300;
const SILENCE_GRACE_MS = 350;
/** The key pressed again this soon with nothing heard: she cancelled, so stay silent. */
const QUICK_TAP_MS = 800;
/** Said with Enter, this many words matching no command are probably her answer: ask whether to write them. */
const ENTER_ANSWER_MIN_WORDS = 6;
/** Said with Enter while a doubtful word is awaited: at most this many words can be the word. */
const ENTER_WORD_MAX_WORDS = 3;
/** A listen with no text is retried with the other engine only up to this length: the clip is replayed in real time. */
const RETRY_MAX_MS = 30_000;
/** Online (cloud) dictation: she has been speaking this long with no result at all: the recogniser is stuck. */
const STUCK_NO_RESULT_MS = 8000;
/** …"speaking" meaning at least this many half-second mic samples above the noise level. */
const STUCK_VOICED_SAMPLES = 4;
/** While reconnecting, check the internet and Chrome's speech service this often. */
const RECONNECT_PROBE_MS = 3000;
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
  /** The Chrome engine (null with Sarvam): the app, not Chrome, picks online or offline. */
  private chrome: ChromeEngine | null = null;
  /** A mode change that waits for the listen in progress to finish. */
  private pendingMode: { mode: ChromeMode; reason: string; announce: Announce } | null = null;
  /** No Hindi voice for self-voicing: the exam screen shows a teacher warning. */
  private voiceMissing = false;
  /** Chrome refused explicit on-device mode on this page (or it is broken): use its default. */
  private explicitRefused = false;
  /** Proof that Chrome's default mode used the on-device model by itself while offline. */
  private defaultUsesDevice = false;
  /** The Chrome mode that produced the text of the listen being handled… */
  private textMode: ChromeMode | undefined;
  /** …and whether the internet was down the whole time it was produced. */
  private textOffline = false;
  private netAtListenStart: "online" | "offline" | "reconnecting" = "online";
  /** Listens started so far; tells whether one interrupted the silent on-device check. */
  private listenStarts = 0;
  private localCheckPending = false;
  /** Offline mode was chosen after a network error, not because the laptop went offline. */
  /**
   * Whether recognition can reach the internet. "reconnecting": the browser says
   * online (or a network error happened), but that is not yet confirmed by a real
   * request and a speech-service check.
   */
  private net: "online" | "offline" | "reconnecting" =
    typeof navigator !== "undefined" && navigator.onLine === false ? "offline" : "online";
  private probeTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectFrom = 0; // when the online event (or network error) came
  private probeSeenOk = false;
  private speechCheckFailedLogged = false;
  private awaitFirstWords = false;
  /** [ऑडियो n] lines kept while offline: written later, once the internet is confirmed. */
  private lateQueue: string[] = [];
  private lateBusy = false;
  /** The engine that wrote the line being saved, for the teacher's log. */
  private lineEngine = "";
  private recorder = new Recorder();
  private listeners = new Set<(s: Snapshot) => void>();
  private disposed = false;
  /** Set at submit: nothing in the record changes after that (see commit()). */
  private frozen = false;

  private listening: ListenKind | null = null;
  private listeningSince = 0;
  private limitTimer: ReturnType<typeof setTimeout> | undefined;
  private stuckTimer: ReturnType<typeof setInterval> | undefined;
  private resultSeen = false;
  private voicedSamples = 0;
  private quietTimer: ReturnType<typeof setTimeout> | undefined;
  private silenceTimer: ReturnType<typeof setInterval> | undefined;
  /** Replies made while the mic is open; spoken once it closes, never into her answer. */
  private deferred: { text: string; rate?: number }[] = [];
  /** True while a finished hold is being recognised and handled. */
  private busy = false;
  /** Sarvam is writing a finished dictation (for the screen only). */
  private transcribing = false;
  /** A key pressed while `busy`; it starts as soon as the previous listen is done. */
  private queuedHold: ListenKind | null = null;
  private interim = "";
  private heardUnclear = "";
  private lastSpoken = "";
  private needsResume = false;
  private resumed = false;
  private closedGap: ClosedGap | null = null;
  private gapTimer: ReturnType<typeof setTimeout> | undefined;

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
    // No key terms sent to Sarvam (see sarvamTranscribe): the glossary is used only to ask her.
    if (state.config.engine === "sarvam") {
      this.engine = new SarvamEngine();
    } else {
      const ws = new ChromeEngine();
      this.chrome = ws;
      ws.onInterim = (t) => {
        this.resultSeen = true;
        this.interim = t;
        this.emit();
        // Still speaking after a pause: the command is not over yet.
        if (this.quietTimer !== undefined) this.armQuietTimer();
      };
      ws.onFinal = () => {
        this.resultSeen = true;
        if (this.listening === "command") this.armQuietTimer();
      };
      this.engine = ws;
    }
    setVoiceMode(state.config.voiceMode ?? "self");
    // After a reload the page has no user gesture, so Chrome blocks speech until
    // her first key press. That applies to a "ready" exam too: the greeting waits
    // for that key press, because before it she would hear nothing.
    this.needsResume = Boolean(opts.resumed && (state.status === "running" || state.status === "ready"));
    this.resumed = Boolean(opts.resumed);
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
      heardUnclear: this.heardUnclear,
      connection: this.connection(),
      voiceMissing: this.voiceMissing,
      transcribing: this.transcribing,
      archive: this.archive,
      closedGap: this.closedGap,
    };
  }

  private emit() {
    const s = this.snapshot();
    this.listeners.forEach((fn) => fn(s));
  }

  /** Autosave and re-render. The new top-level object lets React see the change. */
  private commit() {
    // After submit the record is final: the result code is computed from it.
    if (this.frozen) return this.emit();
    this.state = { ...this.state };
    saveState(this.state);
    this.emit();
  }

  private log(kind: LogEntry["kind"], detail: string) {
    if (this.frozen) return;
    this.state.log = [...this.state.log, { t: Date.now(), kind, detail }];
  }

  /** Queue a spoken reply. Deliberately not awaited, so a key press can always cut it off. */
  private say(text: string, rate?: number) {
    if (this.listening) {
      // Never talk while the mic is open: the reply would end up in her answer.
      this.deferred.push({ text, rate });
      return;
    }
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
    this.recordClosedGap();
    // The timer runs even if the mic fails, so the clock never silently stops.
    this.timer = window.setInterval(() => this.tick(), 1000);
    window.addEventListener("pagehide", this.onPageHide);
    // After a reload Setup never ran, so pick the Hindi voice here. Without one the
    // app stays silent rather than read Hindi with an English voice: tell the teacher.
    void loadVoices().then((v) => {
      if (v || this.disposed || this.state.config.voiceMode === "screenreader") return;
      this.voiceMissing = true;
      this.log("system", "No Hindi voice on this computer: the app does not speak (it would read Hindi in an English voice)");
      this.commit();
    });
    window.addEventListener("online", this.onNetwork);
    window.addEventListener("offline", this.onNetwork);
    void this.prepareOffline();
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

  /** The laptop's network went up or down. */
  private onNetwork = () => this.networkChanged(navigator.onLine);

  /**
   * The network went down: offline mode now. It came back: only the browser's
   * word for it, which comes before the internet and Chrome's speech service
   * really work. So nothing switches until both are confirmed (see probe()).
   */
  networkChanged(online: boolean) {
    if (!online) {
      this.stopProbe();
      this.net = "offline";
      this.log("system", "Laptop went offline");
      this.commit();
      this.requestMode("offline", "laptop went offline", "offline");
      return;
    }
    this.log("system", "Laptop back online (online event; checking the connection)");
    this.commit();
    if (this.net === "online") return;
    this.startReconnect();
    // Without an on-device engine her audio is still being kept: tell her once.
    if (!this.chrome?.localReady) this.say(SAY.reconnecting);
  }

  private startReconnect() {
    this.net = "reconnecting";
    this.reconnectFrom = Date.now();
    this.probeSeenOk = false;
    this.speechCheckFailedLogged = false;
    this.emit();
    this.stopProbe();
    void this.probe();
  }

  private stopProbe() {
    clearTimeout(this.probeTimer);
    this.probeTimer = undefined;
  }

  private secondsSinceReconnect() {
    return ((Date.now() - this.reconnectFrom) / 1000).toFixed(1);
  }

  /** One reconnect check: a real request, then a short silent recognition. */
  private async probe() {
    this.probeTimer = undefined;
    if (this.disposed || this.net !== "reconnecting") return;
    const again = () => {
      if (!this.disposed && this.net === "reconnecting") this.probeTimer = setTimeout(() => void this.probe(), RECONNECT_PROBE_MS);
    };
    if (!(await internetReachable())) return again();
    if (!this.probeSeenOk) {
      this.probeSeenOk = true;
      this.log("system", `Internet reachable (first successful probe), ${this.secondsSinceReconnect()} s after the online event`);
      this.commit();
    }
    // The speech check needs the recogniser: never during her listen or a replay.
    // (Sarvam has no Chrome speech service to check: the request is enough.)
    if (this.chrome && (this.listening || this.busy || this.lateBusy)) return again();
    if (this.chrome && !(await speechServiceReady())) {
      if (!this.speechCheckFailedLogged) {
        this.speechCheckFailedLogged = true;
        this.log("system", "Chrome speech service not reachable yet; still checking every 3 s");
        this.commit();
      }
      return again();
    }
    if (this.net !== "reconnecting") return;
    this.log("system", `${this.chrome ? "Chrome speech service" : "Internet"} confirmed, ${this.secondsSinceReconnect()} s after the online event`);
    this.net = "online";
    this.awaitFirstWords = true;
    // With on-device Hindi it stays on-device (the whole exam); otherwise online again.
    if (this.chrome) this.requestMode(this.preferredMode(), "internet confirmed", "online"); // "इंटरनेट वापस आ गया"
    else this.say(SAY.onlineMode);
    this.emit();
    void this.writeLate();
  }

  /**
   * Re-transcribe the [ऑडियो n] lines kept while offline by replaying their audio
   * into the online recogniser, one at a time, never during her own listen. A
   * placeholder is replaced only if text comes back.
   */
  private async writeLate() {
    const c = this.chrome;
    if (!c || this.frozen || this.lateBusy || this.net !== "online" || !this.lateQueue.length) return;
    this.lateBusy = true;
    let written = 0;
    try {
      while (this.lateQueue.length && this.net === "online" && !this.disposed) {
        if (this.listening || this.busy) break; // continues after her listen
        const id = this.lateQueue[0];
        const seg = this.state.segments.find((x) => x.id === id);
        const blob = seg?.audioOnly && !seg.deleted ? await loadAudio(id) : undefined;
        if (!seg || !blob) {
          this.lateQueue.shift();
          continue;
        }
        const heard = await c.recogniseClip(blob, "online");
        if (this.listening) break; // her listen interrupted the replay: this one is tried again later
        this.lateQueue.shift();
        const text = heard.text.trim();
        const label = this.lineLabel(seg);
        if (!text) {
          this.log("system", `${label}: still no text from its audio (${heard.error ?? "nothing heard"}); kept as audio`);
          this.commit();
          continue;
        }
        seg.words = applySpokenPunctuation(text);
        seg.audioOnly = false;
        seg.writtenLater = true;
        seg.flags = findFlags(seg.words, this.state.config.questions, this.state.config.glossary);
        seg.engine = this.engineLabel("online", false);
        this.log("edit", `${label} written later from its audio (बाद में लिखा गया): ${wordsToText(seg.words)}`);
        this.commit();
        written++;
      }
    } finally {
      this.lateBusy = false;
    }
    if (written) this.say(SAY.lateWritten);
  }

  /**
   * Find out whether Chrome's offline Hindi can be used. Only checks: install()
   * is never called here, because it would download Google's Hindi pack (about
   * 60 MB) on any laptop. Only the teacher's "Install offline Hindi" click does that.
   */
  private async prepareOffline() {
    const c = this.chrome;
    if (!c) return;
    let status = await localHindiStatus();
    if ((status === "downloadable" || status === "downloading") && (await this.silentLocalCheck(status))) status = "available";
    if (this.disposed) return;
    if (c.localStatus !== "available") c.localStatus = status; // (a recheck may already have found it)
    this.log("system", `Chrome offline Hindi: ${c.localStatus}`);
    this.commit();
    const offline = typeof navigator !== "undefined" && navigator.onLine === false;
    if (this.preferredMode() === "offline") this.requestMode("offline", "on-device Hindi: used for the whole exam", offline ? "offline" : "silent");
    else if (offline) this.requestMode("offline", "laptop offline at start", "offline");
  }

  /**
   * "downloadable" may hide an installed model (Chrome masks it until this site
   * calls install()). A silent explicit on-device recognition tells, with no
   * download. If her own listen interrupts it, it runs again after that listen.
   */
  private async silentLocalCheck(status: string): Promise<boolean> {
    if (this.listening || this.busy) {
      this.localCheckPending = true;
      return false;
    }
    const before = this.listenStarts;
    const works = await localEngineWorks();
    if (!works && this.listenStarts !== before) {
      this.localCheckPending = true;
      return false;
    }
    if (works) this.log("system", `Chrome on-device Hindi works on this laptop (silent check, nothing downloaded); Chrome reported "${status}"`);
    return works;
  }

  /** The silent check was interrupted by her listen: run it again now. */
  private async recheckLocal() {
    const c = this.chrome;
    this.localCheckPending = false;
    if (!c || c.localReady || this.explicitRefused) return;
    if (!(await this.silentLocalCheck(c.localStatus))) return;
    c.localStatus = "available";
    this.commit();
    const offline = this.net !== "online";
    this.requestMode("offline", "on-device Hindi: used for the whole exam", offline ? "offline" : "silent");
  }

  /**
   * Never leave the choice to Chrome's default when the on-device model is known
   * to work: it is then requested explicitly (processLocally) for the whole exam.
   */
  private preferredMode(): ChromeMode {
    return this.chrome?.localReady && !this.explicitRefused ? "offline" : "online";
  }

  /** What is really writing her answer, for the badge. */
  private connection(): Connection {
    if (this.chrome?.mode === "offline") return "device";
    if (this.net === "online") return "online";
    // Offline in Chrome's default mode: only if it has proved to use the on-device model.
    return this.defaultUsesDevice ? "device" : "audio";
  }

  /** Change mode now, or after the listen in progress. Offline needs the model. */
  private requestMode(mode: ChromeMode, reason: string, announce: Announce) {
    if (!this.chrome) return;
    if (this.listening || this.busy) {
      this.pendingMode = { mode, reason, announce };
      return;
    }
    this.applyMode(mode, reason, announce);
  }

  private applyMode(wanted: ChromeMode, reason: string, announce: Announce) {
    const c = this.chrome;
    if (!c) return;
    const mode = wanted === "offline" && this.preferredMode() !== "offline" ? "online" : wanted;
    c.setMode(mode); // always a fresh recogniser
    this.log("system", `Recognition: ${c.name} (${reason})`);
    this.commit();
    // Going offline: on-device writing (explicit, or Chrome's proven own choice), or,
    // without it, her audio will be kept, as it always was.
    if (announce === "offline") this.say(this.connection() === "device" ? SAY.offlineMode : SAY.audioKept);
    else if (announce === "online") this.say(SAY.onlineMode);
  }

  /**
   * Text came back in Chrome's default mode while the internet is down: Chrome
   * must have used its on-device model by itself. Label the line truthfully, show
   * it on the badge, and request on-device explicitly from now on (unless Chrome
   * refused that here).
   */
  private noteWhoWrote() {
    const c = this.chrome;
    if (!c || this.textMode !== "online" || !this.textOffline) return;
    const retried = this.lineEngine.includes("(retry)");
    this.lineEngine = this.engineLabel("offline", retried).replace("Chrome on-device", "Chrome on-device (Chrome's own choice)");
    if (this.defaultUsesDevice && this.explicitRefused) return;
    const first = !this.defaultUsesDevice;
    this.defaultUsesDevice = true;
    if (first) this.log("system", "Chrome wrote text while offline in its default mode: its on-device model works here");
    if (!this.explicitRefused) {
      c.localStatus = "available";
      this.requestMode("offline", "on-device proven: now requested explicitly", "silent");
    }
    this.emit();
  }

  /**
   * A listen gave no text: replay her clip once into a fresh recogniser of the
   * other engine. A network error means the internet has gone, so offline mode is
   * used from now on.
   */
  private async retryOtherEngine(first: Heard, audio: Blob, heldMs: number): Promise<Heard> {
    const c = this.chrome;
    if (!c || first.error === "not-allowed") return first;
    const used = c.mode;
    if (first.error === "network" && used === "online" && this.net === "online") {
      // The internet has gone although the laptop looks online: reconnect checks
      // decide when online is back; meanwhile offline mode if there is one. (Without
      // it, the kept-audio message comes with the [ऑडियो n] line.)
      this.startReconnect();
      this.applyMode("offline", "network error", this.preferredMode() === "offline" ? "offline" : "silent");
    }
    // Explicit on-device refused here (masked page) or broken: Chrome's default
    // may still work, even offline, so it gets this clip and the next listens.
    const refused = first.error === "unavailable" && used === "offline";
    if (refused) {
      this.explicitRefused = true;
      this.log("system", "Chrome refused explicit on-device recognition here; using Chrome's default mode");
      this.applyMode("online", "explicit on-device refused", "silent");
    }
    if (heldMs > RETRY_MAX_MS) return first;
    const other: ChromeMode = used === "online" ? "offline" : "online";
    if (other === "offline" && this.preferredMode() !== "offline") return first;
    if (other === "online" && this.net !== "online" && !refused) return first; // the online engine is not confirmed yet
    // The replay takes as long as her clip: tell her, so she is not left in silence.
    // (The mic is closed here; say() would hold it back otherwise.)
    this.say(SAY.retrying);
    const second = await c.recogniseClip(audio, other);
    this.log("system", `Retried with ${other === "offline" ? "Chrome on-device" : "Chrome online"}: ${second.text ? "heard text" : `no text (${second.error ?? "nothing heard"})`}`);
    this.commit();
    if (!second.text.trim()) return { ...first, error: first.error ?? second.error };
    // On-device worked where Chrome's default did not: use it from now on. (Not the
    // other way round: with on-device Hindi it stays on-device for the whole exam.)
    if (other === "offline" && c.mode !== "offline") this.applyMode("offline", "retry worked", "silent");
    this.lineEngine = this.engineLabel(other, true);
    this.textMode = other;
    this.textOffline = this.net !== "online";
    return second;
  }

  dispose() {
    this.disposed = true;
    window.clearInterval(this.timer);
    clearTimeout(this.gapTimer);
    window.removeEventListener("pagehide", this.onPageHide);
    window.removeEventListener("online", this.onNetwork);
    window.removeEventListener("offline", this.onNetwork);
    this.clearListenTimers();
    setVoiceMode("self");
    this.engine.abort();
    this.stopProbe();
    this.recorder.close(); // release the mic (the browser's "in use" dot goes away)
    stopSpeaking();
  }

  /** Closing the page: note when, so the gap is exact when it reopens. */
  private onPageHide = () => {
    if (this.state.status === "running") markAlive(this.state);
  };

  /**
   * Reopened mid-exam: record how long the page was closed, in the log (so in the
   * result file and its code) and in the answer script. The timer is not changed:
   * it counts from the start, so the closed time was exam time.
   */
  private recordClosedGap() {
    if (!this.resumed || this.state.status !== "running") return;
    this.resumed = false;
    const from = lastAlive(this.state);
    const to = Date.now();
    markAlive(this.state, to);
    if (from === null || to - from < GAP_MIN_MS) return;
    const gap = { from, to };
    this.state.closedGaps = [...(this.state.closedGaps ?? []), gap];
    this.log("system", `${gapText(gap, "en")} · ${gapText(gap, "hi")}. The timer kept running.`);
    this.closedGap = gap;
    this.gapTimer = setTimeout(() => {
      this.closedGap = null;
      this.emit();
    }, GAP_NOTICE_MS);
    this.commit();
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

  // ---- listening: Space and Enter are taps, not holds --------------------------

  /** Space or Enter: start listening, or end the listen in progress. */
  toggle(kind: ListenKind) {
    if (this.listening) return this.endListen();
    if (this.queuedHold) {
      this.queuedHold = null; // pressed twice before the mic could open: cancelled
      return;
    }
    return this.startListen(kind);
  }

  /** The limit for one listen; e2e tests shorten it with window.__bolkeMaxListenMs. */
  private listenLimitMs(kind: ListenKind): number {
    const override = (globalThis as { __bolkeMaxListenMs?: number }).__bolkeMaxListenMs;
    if (override) return override;
    if (kind === "command") return MAX_COMMAND_MS;
    return this.state.config.engine === "sarvam" ? MAX_DICTATE_MS_SARVAM : MAX_DICTATE_MS;
  }

  private armQuietTimer() {
    clearTimeout(this.quietTimer);
    this.quietTimer = setTimeout(() => void this.endListen(), COMMAND_QUIET_MS);
  }

  private clearListenTimers() {
    clearTimeout(this.limitTimer);
    clearTimeout(this.quietTimer);
    clearInterval(this.stuckTimer);
    clearInterval(this.silenceTimer);
    this.silenceTimer = undefined;
    this.limitTimer = undefined;
    this.quietTimer = undefined;
    this.stuckTimer = undefined;
  }

  /** In cloud mode: Chrome online is used (no on-device engine for this exam). */
  private cloudMode(): boolean {
    return Boolean(this.chrome) && this.chrome!.mode === "online" && this.preferredMode() === "online";
  }

  /**
   * Cloud mode: she has been speaking for 8 s and Chrome has given no result at
   * all: its session is stuck. End the listen; the empty result is then handled
   * by a fresh recogniser (see freshOnlineRetry). Silence alone never triggers it,
   * so she can stop and think.
   */
  private watchForStuckSession() {
    this.resultSeen = false;
    this.voicedSamples = 0;
    this.stuckTimer = setInterval(() => {
      if (this.listening !== "dictate" || this.resultSeen) return;
      if (this.recorder.level() > Math.max(0.04, this.noiseBaseline * 3)) this.voicedSamples++;
      if (Date.now() - this.listeningSince >= STUCK_NO_RESULT_MS && this.voicedSamples >= STUCK_VOICED_SAMPLES) {
        this.log("system", "Chrome online gave no result in 8 s while she was speaking: session ended");
        void this.endListen();
      }
    }, 500);
  }

  /**
   * Cloud mode, the session ended empty: abort it and recreate the recogniser, and
   * (for a dictation) replay her clip once into the fresh one before keeping the audio.
   */
  private async freshOnlineRetry(first: Heard, audio: Blob | null, heldMs: number, kind: ListenKind): Promise<Heard> {
    const c = this.chrome;
    if (!c || !this.cloudMode() || this.net !== "online" || first.error === "network" || first.error === "not-allowed") return first;
    c.setMode("online"); // abort and recreate
    this.log("system", "Chrome online returned nothing: recogniser recreated");
    this.commit();
    if (kind !== "dictate" || !audio || heldMs < QUICK_TAP_MS || heldMs > RETRY_MAX_MS) return first;
    this.say(SAY.retrying);
    const second = await c.recogniseClip(audio, "online");
    this.log("system", `Replayed into the fresh online recogniser: ${second.text ? "heard text" : `no text (${second.error ?? "nothing heard"})`}`);
    this.commit();
    if (!second.text.trim()) return first;
    this.lineEngine = this.engineLabel("online", true);
    this.textMode = "online";
    this.textOffline = false;
    return second;
  }

  async startListen(kind: ListenKind) {
    if (this.listening || this.disposed) return;
    if (this.busy) {
      // Processing the last listen takes up to ~2 s. A press during that time is
      // queued and starts as soon as we are free, so what she says next is kept.
      this.queuedHold = kind;
      return;
    }
    stopSpeaking();
    this.recorder.resume();
    if (this.state.status === "submitted") return this.say(SAY.alreadySubmitted);
    this.listening = kind;
    this.listeningSince = Date.now();
    this.netAtListenStart = this.net;
    this.listenStarts++;
    this.deferred = [];
    this.interim = "";
    this.heardUnclear = "";
    this.emit();
    // A dictation that reaches the limit is ended and she is told; a command just ends.
    this.limitTimer = setTimeout(() => void this.endListen(kind === "dictate"), this.listenLimitMs(kind));
    if (kind === "dictate" && this.cloudMode()) this.watchForStuckSession();
    await this.recorder.ensureLive().catch(() => {}); // a dead mic track would record nothing
    if (this.listening !== kind) return; // ended while the mic was reopening
    this.recorder.start();
    await this.engine.start();
    if (this.listening !== kind) return;
    beepListen(); // beep only once the mic is live
    if (kind === "command" && !this.chrome) this.endCommandOnSilence();
  }

  /**
   * Sarvam commands: end COMMAND_QUIET_MS after she stops speaking (by the mic level),
   * once speech was heard. Nothing heard: the MAX_COMMAND_MS cap still ends it.
   */
  private endCommandOnSilence() {
    const from = Date.now() + SILENCE_GRACE_MS;
    let voicedMs = 0;
    let lastVoice = 0;
    clearInterval(this.silenceTimer);
    this.silenceTimer = setInterval(() => {
      if (this.listening !== "command") return clearInterval(this.silenceTimer);
      const now = Date.now();
      if (now < from) return;
      if (this.recorder.level() > Math.max(0.04, this.noiseBaseline * 3)) {
        voicedMs += SILENCE_POLL_MS;
        lastVoice = now;
      } else if (voicedMs >= SPEECH_MIN_MS && now - lastVoice >= COMMAND_QUIET_MS) {
        clearInterval(this.silenceTimer);
        void this.endListen();
      }
    }, SILENCE_POLL_MS);
  }

  /**
   * Stop listening and handle what was heard. A quick second tap with nothing heard
   * is a cancel and stays silent. `timedOut`: the dictation limit ended it; her
   * words are kept and she is told to press Space again.
   */
  async endListen(timedOut = false) {
    const kind = this.listening;
    if (!kind) return;
    this.clearListenTimers();
    const heldMs = Date.now() - this.listeningSince;
    this.listening = null;
    this.busy = true;
    this.transcribing = kind === "dictate" && this.state.config.engine === "sarvam";
    this.emit();
    tickStop();
    try {
      const audio = await this.recorder.stop();
      this.lineEngine = this.engineLabel(this.chrome?.mode, false);
      this.textMode = this.chrome?.mode;
      let heard = await this.recognise(audio);
      if (this.transcribing) {
        this.transcribing = false;
        this.emit();
      }
      this.textOffline = this.netAtListenStart !== "online" && this.net !== "online";
      this.interim = "";
      this.flushDeferred(); // the mic is fully closed now
      if (!heard.text.trim() && heldMs >= QUICK_TAP_MS) heard = await this.freshOnlineRetry(heard, audio, heldMs, kind);
      if (!heard.text.trim() && audio && heldMs >= QUICK_TAP_MS) heard = await this.retryOtherEngine(heard, audio, heldMs);
      if (heard.text.trim()) this.noteWhoWrote();
      if (heard.text.trim() && this.awaitFirstWords && this.net === "online") {
        this.awaitFirstWords = false;
        this.log("system", `First words recognised after reconnecting, ${this.secondsSinceReconnect()} s after the online event`);
      }
      if (!heard.text.trim() && heldMs < QUICK_TAP_MS) return;
      if (kind === "command") await this.onCommand(heard, audio);
      else await this.onDictation(heard, audio, heldMs);
      if (timedOut) {
        this.log("system", `Dictation reached ${Math.round(heldMs / 1000)} s: microphone closed automatically`);
        this.commit();
        this.say(SAY.listenTooLong);
      }
    } finally {
      this.busy = false;
      this.transcribing = false;
      this.interim = "";
      this.flushDeferred();
      if (this.pendingMode) {
        const p = this.pendingMode;
        this.pendingMode = null;
        this.applyMode(p.mode, p.reason, p.announce);
      }
      this.emit();
      await this.afterHold();
      if (!this.listening && !this.busy && this.localCheckPending) void this.recheckLocal();
      if (!this.listening && !this.busy) void this.writeLate();
    }
  }

  /** The microphone level right now (0..1), for the on-screen meter. Display only. */
  micLevel(): number {
    return this.recorder.level();
  }

  /** End whatever listen is active, e.g. when the window loses focus. Her words are kept. */
  endActiveListen() {
    this.queuedHold = null;
    return this.endListen();
  }

  private flushDeferred() {
    for (const d of this.deferred.splice(0)) this.say(d.text, d.rate);
  }

  /** F2 or "मैं कहाँ हूँ": question, lines written and time left. */
  whereAmI() {
    const s = this.state;
    if (s.status === "ready") return this.say(SAY.notStartedYet);
    if (s.status === "submitted") return this.say(SAY.alreadySubmitted);
    this.say(SAY.whereAmI(s.current, s.config.questions.length, this.currentSegments().length, SAY.timeLeft(this.remainingSec())));
  }

  private async recognise(audio: Blob | null): Promise<Heard> {
    try {
      return await this.engine.stop(audio);
    } catch {
      return { text: "", confidence: 0, error: "other" };
    }
  }

  /** Time-up waits for the listen in progress; a key pressed meanwhile starts now. */
  private async afterHold() {
    if (this.timeUp && this.state.status === "running") {
      this.queuedHold = null;
      await this.submit(true);
    } else if (this.queuedHold) {
      const next = this.queuedHold;
      this.queuedHold = null;
      void this.startListen(next);
    }
  }

  // ---- commands ---------------------------------------------------------------

  private async onCommand(heard: Heard, audio: Blob | null = null) {
    const text = heard.text.trim();
    if (!text) {
      if (heard.error === "not-allowed") beepError();
      // The internet is coming back but is not confirmed: say that, not "कुछ सुनाई नहीं दिया".
      if (this.net === "reconnecting" && heard.error !== "not-allowed") return this.say(SAY.reconnecting);
      return this.say(SAY.hearingProblem(heard.error, false));
    }
    this.log("command", `Heard “${text}”`);

    // "X को Y से बदलो" is parsed whole (it carries words, not a fixed phrase); it also
    // cancels any open question.
    const rep = parseReplace(text);
    if (rep) {
      this.clearPending();
      if (!rep.exact) {
        // Heard close to "X को Y से बदलो": ask before running it.
        const canonical = `${rep.x} को ${rep.y} से बदलो`;
        this.pending = { kind: "confirmCommand", match: { id: "replace", score: 0.7, decision: "confirm", heard: text, canonical, replace: rep } };
        this.say(SAY.didYouSay(canonical));
        return this.commit();
      }
      this.log("command", `Replace “${rep.x}” with “${rep.y}”`);
      this.startReplace(rep.x, rep.y);
      return this.commit();
    }
    if (this.pending && this.pending.kind !== "flagRetry") return this.answerPending(text);

    const m = matchCommand(text);
    if (this.pending?.kind === "flagRetry") {
      if (isRepeat(m)) {
        void repeatLast(); // re-hear the instruction and keep waiting for the word
        return;
      }
      // "skip" / "छोड़ दो": leave the word as heard, marked [?] for the teacher.
      if (skipsWord(text)) {
        const found = this.findFlag(this.pending);
        if (!found) return this.clearPending();
        this.log("command", `Skipped re-saying the word: “${text}”`);
        return this.markUnresolved(found.seg, found.flag);
      }
      // She re-said the word with Enter instead of Space: take it as the word only if
      // it matches no command at all and is short (a word, not a request). Anything else
      // is handled as any Enter command would be, and the word is left as it was.
      if (m.decision === "unknown" && wordCount(text) <= ENTER_WORD_MAX_WORDS) {
        this.log("command", `Re-said the word with Enter: “${text}”`);
        return this.onFlagRetry(this.pending, text);
      }
      this.clearPending(); // she moved on
    }
    if (m.decision === "run" && m.id) {
      await this.run(m.id, m.n);
    } else if (m.decision === "confirm" && m.id) {
      this.pending = { kind: "confirmCommand", match: m };
      this.say(SAY.didYouSay(m.canonical ?? ""));
    } else if (this.state.status === "running" && wordCount(text) >= ENTER_ANSWER_MIN_WORDS) {
      // A whole sentence and no command: she most likely meant Space. Ask; "हाँ" writes
      // it, with its audio, exactly as a Space dictation would be.
      this.log("command", `Not a command (${wordCount(text)} words): asked whether to write it as her answer`);
      this.pending = { kind: "enterAnswer", text, audio, confidence: heard.confidence, engine: this.lineEngine };
      this.say(SAY.writeLineAsAnswer);
    } else {
      // Show and log exactly what the recogniser returned, so a miss can be debugged.
      this.heardUnclear = text;
      this.log("command", `Not understood: “${text}”`);
      beepError();
      this.say(SAY.notUnderstood(text, isMostlyEnglish(text)));
    }
    this.commit();
  }

  /** A command-key reply while a yes/no question is open. */
  private async answerPending(text: string) {
    if (this.pending?.kind === "replaceChoose") return this.answerChoose(this.pending, text);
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
      case "readLine":
        return this.readLine(n ?? 0);
      case "deleteLine":
        return this.deleteLine(n ?? 0);
      case "whereAmI":
        return this.whereAmI();
      case "replace":
        return; // handled by parseReplace in onCommand
      case "faster":
      case "slower": {
        if (s.config.voiceMode === "screenreader") return this.say(SAY.rateIsScreenReaders);
        const faster = id === "faster";
        const changed = changeRate(faster ? 1 : -1);
        return this.say(changed ? (faster ? SAY.faster : SAY.slower) : faster ? SAY.fastest : SAY.slowest);
      }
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
    this.log("system", `Exam started (${s.config.voiceMode === "screenreader" ? "screen-reader mode" : "self-voicing"})`);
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

  // ---- "X को Y से बदलो" -----------------------------------------------------------

  /** Line number of a segment in the current question, as shown on screen. */
  private lineNumberOf(segId: string): number {
    return this.currentSegments().findIndex((x) => x.id === segId) + 1;
  }

  private startReplace(x: string, y: string) {
    const hits = findPhrase(this.currentSegments(), x);
    if (!hits.length) return this.say(SAY.replaceNotFound(x));
    if (hits.length === 1) return this.askReplace(hits[0], x, y);
    this.unclearReplies = 0;
    this.pending = { kind: "replaceChoose", x, y, hits };
    this.say(SAY.replaceWhich(x, hits.map((h) => this.lineNumberOf(h.segId))));
  }

  /** Read the changed line back and ask before changing anything. */
  private askReplace(hit: PhraseHit, x: string, y: string) {
    const seg = this.state.segments.find((s) => s.id === hit.segId);
    if (!seg) return this.say(SAY.nothingDone);
    const after = replacePhrase(seg, hit.index, hit.len, y.split(/\s+/));
    const prompt = SAY.replaceConfirm(this.lineNumberOf(seg.id), wordsToText(after.words));
    this.unclearReplies = 0;
    this.pending = { kind: "replaceConfirm", x, y, hit, prompt };
    this.say(prompt);
  }

  /** "पहला", "दूसरा", "2", or "लाइन 3" (if X is only once on that line). */
  private chooseHit(hits: PhraseHit[], text: string): PhraseHit | null {
    const { n } = extractNumber(text);
    if (n === null) return null;
    if (/लाइन|पंक्ति|line/i.test(text)) {
      const onLine = hits.filter((h) => this.lineNumberOf(h.segId) === n);
      if (onLine.length === 1) return onLine[0];
    }
    return hits[n - 1] ?? null;
  }

  private answerChoose(p: Extract<Pending, { kind: "replaceChoose" }>, text: string) {
    const hit = this.chooseHit(p.hits, text);
    if (hit) return this.askReplace(hit, p.x, p.y);
    if (yesNo(text) === false) {
      this.clearPending();
      return this.say(SAY.nothingDone);
    }
    if (isRepeat(matchCommand(text))) {
      void repeatLast();
      return;
    }
    // First unclear reply: ask again. Second: leave the answer as it is.
    if (this.unclearReplies === 0) {
      this.unclearReplies++;
      return this.say(SAY.replaceWhichAgain);
    }
    this.clearPending();
    return this.say(SAY.nothingDone);
  }

  private applyReplace(hit: PhraseHit, x: string, y: string) {
    const seg = this.state.segments.find((s) => s.id === hit.segId);
    const want = x.split(/\s+/).map((w) => normalizeForMatch(bareWord(w)));
    const still = seg?.words.slice(hit.index, hit.index + hit.len).map((w) => normalizeForMatch(bareWord(w)));
    if (!seg || seg.deleted || !still || still.join(" ") !== want.join(" ")) return this.say(SAY.replaceNotFound(x));
    const label = this.lineLabel(seg);
    const before = wordsToText(seg.words);
    const asWritten = seg.words.slice(hit.index, hit.index + hit.len).map(bareWord).join(" ");
    const changed = replacePhrase(seg, hit.index, hit.len, y.split(/\s+/));
    this.noteEdit(seg, asWritten, y);
    seg.words = changed.words;
    seg.flags = changed.flags;
    this.log("edit", `Replaced “${asWritten}” with “${y}” in ${label} (student command, confirmed). Before: “${before}”`);
    this.commit();
    this.say(SAY.replaced(y));
  }

  /** "लाइन 3 सुनाओ": line N of the current question, as numbered on screen. */
  private readLine(n: number) {
    const segs = this.currentSegments();
    const seg = segs[n - 1];
    if (!seg) return this.say(SAY.noSuchLine(n, segs.length));
    if (seg.audioOnly) return this.say(SAY.audioOnlyPart);
    this.say(SAY.linePart(n, wordsToText(seg.words)), READ_BACK_RATE);
  }

  /** "लाइन 3 हटाओ": soft delete, so "वापस लाओ" brings it back. */
  private deleteLine(n: number) {
    const segs = this.currentSegments();
    const seg = segs[n - 1];
    if (!seg) return this.say(SAY.noSuchLine(n, segs.length));
    this.softDelete(seg, `Deleted ${this.lineLabel(seg)}: ${wordsToText(seg.words)}`);
    this.say(SAY.deleted(preview(seg.words)));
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
    this.say(SAY.restored(seg.q));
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
    // A yes/no question is open and all she said is "हाँ" or "नहीं": that is her
    // answer (she pressed Space instead of Enter), not a line of her answer.
    // "Which one?" answered with Space ("दूसरा"): her answer, not a line.
    if (this.pending?.kind === "replaceChoose" && this.chooseHit(this.pending.hits, text)) return this.answerChoose(this.pending, text);
    const yn = this.pending ? onlyYesNo(text) : null;
    if (yn !== null) {
      this.log("command", `Heard “${text}” (said with Space, taken as the reply)`);
      this.unclearReplies = 0;
      return this.resolvePending(yn);
    }
    // Pressing Space during any other question skips it and keeps dictating.
    if (this.pending) this.clearPending();

    if (!text) {
      // Never throw away what she said: whatever made recognition fail, keep the clip.
      // Without a confirmed internet connection, any real dictation (1.5 s+) is kept,
      // however small: it is written later, once the connection is back.
      const keep =
        audio &&
        (heard.error === "network" ||
          heard.error === "service" ||
          (heldMs >= KEEP_AUDIO_MIN_MS && (audio.size > KEEP_AUDIO_MIN_BYTES || this.net !== "online")));
      if (heard.error === "not-allowed") beepError();
      if (keep) return this.keepAudioOnly(audio, heard.error);
      return this.say(SAY.hearingProblem(heard.error, false));
    }

    // She may have pressed Space instead of Enter for a command: ask rather than write it.
    // "हाँ" runs it; "नहीं" writes it as her answer after all.
    const rep = parseReplace(text);
    if (rep) {
      const match: CommandMatch = { id: "replace", score: 1, decision: "run", heard: text, replace: rep };
      this.pending = { kind: "wasCommand", match, text, audio, confidence: heard.confidence, engine: this.lineEngine };
      return this.say(SAY.wasItCommand);
    }
    const cmd = looksLikeCommand(text);
    if (cmd) {
      this.pending = { kind: "wasCommand", match: cmd, text, audio, confidence: heard.confidence, engine: this.lineEngine };
      return this.say(SAY.wasItCommand);
    }
    // Only "लाइन 1": probably half of "लाइन 1 हटाओ". Write it only if she says so.
    if (bareLineNumber(text) !== null) {
      this.pending = { kind: "writeLine", text, audio, confidence: heard.confidence, engine: this.lineEngine };
      return this.say(SAY.writeLineAsAnswer);
    }
    await this.acceptDictation(text, audio, heard.confidence);
  }

  /** Recognition gave no text: keep her recording as an audio-only line so nothing is lost. */
  private async keepAudioOnly(audio: Blob, error: Heard["error"]) {
    const n = this.state.segments.filter((x) => x.audioOnly).length + 1;
    const noInternet = error === "network" || (this.net !== "online" && error !== "not-allowed" && error !== "service");
    const why = noInternet
      ? "no internet"
      : error === "service"
        ? "Sarvam service problem"
        : error === "not-allowed"
          ? "microphone or speech service blocked"
          : "not recognised";
    const seg = await this.addSegment([`[ऑडियो ${n}]`], audio, 0, true, `${why}: audio kept`);
    // Kept because the internet was not there: write it later, once it is confirmed.
    if (noInternet) this.lateQueue.push(seg.id);
    this.say(noInternet ? SAY.audioKept : SAY.hearingProblem(error, true));
  }

  private async acceptDictation(text: string, audio: Blob | null, confidence: number) {
    const words = applySpokenPunctuation(text);
    const seg = await this.addSegment(words, audio, confidence, false);
    this.say(SAY.written(seg.q));
    // Only a low reported confidence is read back. Sarvam reports none (0), so its lines
    // are not: on a measured ~3-5% word error rate that would slow every answer; she
    // can still ask for any line ("आखिरी लाइन सुनाओ").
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
    const { current, config } = this.state;
    const seg: Segment = {
      id: newId(),
      q: current,
      words,
      flags: audioOnly ? [] : findFlags(words, config.questions, config.glossary),
      createdAt: Date.now(),
      hasAudio: Boolean(audio),
      audioOnly,
      engine: this.lineEngine || this.engineLabel(this.chrome?.mode, false),
    };
    // Saved means committed; one retry. Then the line says truthfully whether it has audio.
    const saveFailed = Boolean(audio) && !(await saveAudio(seg.id, audio!)) && !(await saveAudio(seg.id, audio!));
    if (saveFailed) seg.hasAudio = false;
    // Read the state again after the await: any commit meanwhile (a network change,
    // a reconnect check) replaces this.state, and a line added to the old object
    // would be lost.
    this.state.segments = [...this.state.segments, seg];
    const note = audioOnly ? ` (${audioOnlyNote})` : confidence ? ` (confidence ${Math.round(confidence * 100)}%)` : "";
    this.log("dictation", `${this.lineLabel(seg)}: ${wordsToText(words)}${note} [${seg.engine}]`);
    if (saveFailed) this.log("error", `${this.lineLabel(seg)}: its audio could not be saved on this laptop`);
    else if (!audio) this.log("error", `${this.lineLabel(seg)}: no audio was recorded for this line (the microphone recorder returned nothing)`);
    this.commit();
    return seg;
  }

  /**
   * Which recogniser wrote a line, and whether the laptop was online then. In
   * online mode Chrome chooses between Google's servers and its on-device model
   * and does not say which it used.
   */
  private engineLabel(mode: ChromeMode | undefined, retried: boolean): string {
    const engine = !mode ? "Sarvam (server)" : mode === "offline" ? "Chrome on-device" : "Chrome online";
    const net = this.net === "reconnecting" ? "reconnecting" : this.net;
    return `${engine}${retried ? " (retry)" : ""}, laptop ${net}`;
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
    const rate = Math.min(currentRate(), FLAG_ASK_MAX_RATE);
    if (flag.suggestion) return this.say(SAY.glossaryMeant(flag.suggestion), rate);
    // "1875" is read digit by digit: a misheard year is easier to catch that way.
    this.say(SAY.wordUnsure(hasDigit(flag.word) ? digitsToHindiWords(flag.word) : flag.word), rate);
  }

  /** A change she made herself by voice: keep the recognised text and the change. */
  private noteEdit(seg: Segment, from: string, to: string) {
    seg.recognised ??= wordsToText(seg.words);
    seg.edits = [...(seg.edits ?? []), { from, to, t: Date.now() }];
  }

  private fixWord(seg: Segment, flag: Flag, replacement: string, reason: string) {
    this.noteEdit(seg, flag.word, replacement);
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
      return this.say(SAY.sayWordAgain);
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
      case "writeLine":
      case "enterAnswer":
        return this.say(SAY.writeLineAsAnswer);
      case "replaceConfirm":
        return this.say(p.prompt);
      case "replaceChoose":
        return this.say(SAY.replaceWhichAgain);
    }
  }

  private async resolvePending(yes: boolean) {
    const p = this.pending;
    this.pending = null;
    if (!p) return;
    switch (p.kind) {
      case "confirmCommand":
        if (yes && p.match.replace) {
          this.log("command", `Replace “${p.match.replace.x}” with “${p.match.replace.y}” (confirmed)`);
          return this.startReplace(p.match.replace.x, p.match.replace.y);
        }
        if (yes && p.match.id) return this.run(p.match.id, p.match.n);
        return this.say(SAY.nothingDone);
      case "confirmSubmit":
        if (yes) return this.submit(false);
        return this.say(SAY.examContinues);
      case "wasCommand":
        if (yes && p.match.replace) return this.startReplace(p.match.replace.x, p.match.replace.y);
        if (yes && p.match.id) return this.run(p.match.id, p.match.n);
        this.lineEngine = p.engine;
        return this.acceptDictation(p.text, p.audio, p.confidence);
      case "replaceConfirm":
        if (yes) return this.applyReplace(p.hit, p.x, p.y);
        return this.say(SAY.nothingDone);
      case "replaceChoose":
        return this.say(SAY.nothingDone); // she said नहीं to "which one?"
      case "writeLine":
        this.lineEngine = p.engine;
        if (yes) return this.acceptDictation(p.text, p.audio, p.confidence);
        this.log("command", `Not written: “${p.text}” (student said it was not her answer)`);
        return this.say(SAY.useEnterForCommands);
      case "enterAnswer":
        if (yes) {
          this.lineEngine = p.engine;
          this.log("command", "Written as her answer (she said हाँ)");
          return this.acceptDictation(p.text, p.audio, p.confidence);
        }
        this.log("command", `Not written: “${p.text}” (student said no)`);
        return this.say(SAY.nothingDone);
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
    this.frozen = true;
    this.stopProbe();
    this.lateQueue = []; // no late write-up after submit: it would change the record
    this.say(timeUp ? SAY.timeUpSubmitted : SAY.submitted);
    void this.saveToArchive();
  }

  /** Keep the finished result file on this laptop, so "New test" can never lose it. */
  private archive: Snapshot["archive"] = null;
  private async saveToArchive() {
    this.archive = { status: "saving" };
    this.emit();
    const ok = await archiveResult(this.state, loadAudio);
    this.archive = ok ? { status: "saved", count: await countResults() } : { status: "failed" };
    if (!this.disposed) this.emit();
  }

  remainingSec(): number {
    const s = this.state;
    return remainingSeconds(s.config.minutes, s.startedAt, s.submittedAt ?? Date.now());
  }

  private tick() {
    const s = this.state;
    if (s.status !== "running") return;
    markAlive(s);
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
    else if (this.listening && Date.now() - this.timeUpAt > TIME_UP_GRACE_MS) void this.endActiveListen();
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
  readLine: "Read line",
  deleteLine: "Delete line",
  whereAmI: "Where am I",
  faster: "Speak faster",
  slower: "Speak slower",
  replace: "Replace words",
  yes: "Yes (nothing was asked)",
  no: "No (nothing was asked)",
};

function commandLabel(id: CommandId, n?: number): string {
  return COMMAND_LABELS[id] + (n ? ` ${n}` : "");
}

const wordCount = (text: string) => text.split(/\s+/).filter(Boolean).length;

function isRepeat(m: CommandMatch): boolean {
  return m.decision === "run" && m.id === "repeat";
}
