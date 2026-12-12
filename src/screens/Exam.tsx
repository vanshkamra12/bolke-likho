// Student's exam screen. Works with two keys and her voice alone;
// the large high-contrast display is a mirror for low-vision students.
import { useEffect, useRef, useState } from "react";
import type { ExamState, Segment } from "../types";
import { ExamController, type Connection, type ListenKind, type Snapshot } from "../lib/exam";
import { onVoiceStuck, stopSpeaking, voiceStuck } from "../lib/voice";
import { useResultCode } from "./Script";
import { captionFor } from "../lib/captions";
import { loadCaptions } from "../lib/storage";
import { gapText } from "../lib/clock";

/**
 * The exam keys. Space (by `code` or `key`: some layouts report only one) starts
 * and stops dictation; Enter (main or keypad) is one command. Ctrl is left to the
 * screen reader (it stops NVDA/JAWS speech), so the app never takes it.
 */
function kindOf(e: KeyboardEvent): ListenKind | null {
  if (e.code === "Space" || e.key === " ") return "dictate";
  if (e.key === "Enter") return "command";
  return null;
}
const hasModifier = (e: KeyboardEvent) => e.ctrlKey || e.metaKey || e.altKey;
/** Modifier keys pressed on their own (Ctrl stops the screen reader): the app ignores them. */
const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta", "AltGraph", "CapsLock", "Fn", "OS"]);

/** The connection badge: what is writing her answer right now. */
const BADGE: Record<Connection, string> = { online: "ऑनलाइन", device: "ऑफ़लाइन", audio: "इंटरनेट नहीं · आवाज़ सुरक्षित" };
const BADGE_TITLE: Record<Connection, string> = {
  online: "Online: Chrome speech recognition",
  device: "No internet: Chrome's on-device Hindi is writing",
  audio: "No internet and no offline Hindi: her audio is kept for later",
};

/** Always on the page, so screen readers watch it before anything is written to it. */
const SrLive = () => <div id="sr-live" className="sr-only" aria-live="polite" aria-atomic="true" lang="hi" />;

/** On-screen legend for the teacher / an observer. The student hears the same list via "मदद". */
const LEGEND: [string, string][] = [
  ["परीक्षा शुरू करो", "start exam"],
  ["प्रश्न दो पढ़ो", "read question 2"],
  ["प्रश्न दोबारा पढ़ो", "read this question again"],
  ["अगला / पिछला प्रश्न", "next / previous"],
  ["आखिरी लाइन सुनाओ", "read last line"],
  ["पूरा उत्तर सुनाओ", "read whole answer"],
  ["इसे हटाओ · वापस लाओ", "delete · undo"],
  ["शब्द जाँचो", "check doubtful words"],
  ["लाइन 2 सुनाओ · लाइन 2 हटाओ", "read · delete line 2"],
  ["भोजन को खाना से बदलो", "replace a word (asks first)"],
  ["मैं कहाँ हूँ · कितना समय बचा है", "where am I · time left"],
  ["तेज़ बोलो · धीरे बोलो", "speak faster · slower"],
  ["दोहराओ · मदद", "repeat · help"],
  ["उत्तर जमा करो → हाँ जमा करो", "submit → confirm"],
];

interface Props {
  initial: ExamState;
  resumed: boolean;
  baseline?: number;
  onSubmitted: (s: ExamState) => void;
  onOpenScript: (s: ExamState) => void;
  onAbandon: () => void;
}

export default function Exam({ initial, resumed, baseline, onSubmitted, onOpenScript, onAbandon }: Props) {
  const ctrlRef = useRef<ExamController | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const spokenRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLDivElement>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The teacher's Setup choice; read once per exam screen.
  const [captions] = useState(loadCaptions);
  // Chrome's voice stopped speaking (see voice.ts): tell the teacher how to fix it.
  const [stuck, setStuck] = useState(voiceStuck);
  useEffect(() => onVoiceStuck(setStuck), []);

  useEffect(() => {
    const c = new ExamController(initial, { resumed, noiseBaseline: baseline });
    ctrlRef.current = c;
    const unsub = c.subscribe(setSnap);
    void c.open();
    return () => {
      unsub();
      c.dispose();
    };
    // The controller is created once per mounted exam.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (snap?.state.status === "submitted") onSubmitted(snap.state);
  }, [snap?.state.status]); // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the newest answer line and the app's last reply on screen as the answer
  // grows; once submitted, bring the Submitted panel into view. The reply bar sits
  // just below the answer, so scrolling it into view shows the newest line too.
  const lastSeg = snap?.state.segments.filter((s) => s.q === snap.state.current && !s.deleted).at(-1);
  const scrollKey = snap
    ? [snap.state.status, snap.state.current, lastSeg?.id, lastSeg?.words.join(" "), snap.lastSpoken, snap.interim].join("|")
    : "";
  useEffect(() => {
    const target = doneRef.current ?? spokenRef.current;
    if (!target) return;
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    target.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" });
  }, [scrollKey]);

  // The exam area must really have focus, so a screen reader passes Space and Enter
  // to us. It can only take focus once it has rendered (snap is null at first).
  const hasSnap = snap !== null;
  useEffect(() => {
    if (hasSnap) rootRef.current?.focus({ preventScroll: true });
  }, [hasSnap]);

  // Keyboard: tap Space = start/stop dictation, tap Enter = one command, F2 = where
  // am I, any other key = silence the app.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const c = ctrlRef.current;
      if (!c) return;
      // An input method is composing (Hindi IMEs use Space to pick a word): not ours.
      if (e.isComposing || e.keyCode === 229) return;
      // Shortcuts (Cmd+Space, Alt+Tab, Ctrl+R) and lone modifiers belong to the system
      // and the screen reader.
      if (hasModifier(e) || MODIFIER_KEYS.has(e.key)) return;
      const kind = kindOf(e);
      if (kind || e.key === "F2") e.preventDefault(); // keep them from scrolling, buttons and browse mode
      if (e.repeat) return;
      if (c.snapshot().needsResume) {
        void c.resume(); // any key continues after a reload
        return;
      }
      if (kind) {
        void c.toggle(kind);
      } else if (e.key === "F2") {
        if (!c.snapshot().listening) c.whereAmI();
      } else if (!c.snapshot().listening) {
        stopSpeaking();
      }
    };

    // If the window loses focus while listening (Alt+Tab, a system dialog, a
    // screen-reader popup), stop listening and keep what she said.
    const release = () => void ctrlRef.current?.endActiveListen();
    const onVisibility = () => {
      if (document.hidden) release();
    };

    window.addEventListener("keydown", down, true);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  if (!snap)
    return (
      <div className="exam">
        <SrLive />
      </div>
    );
  const { state, listening, interim, lastSpoken, remainingSec, needsResume, waitingFor, heardUnclear, connection, voiceMissing, transcribing, archive, closedGap } =
    snap;
  const q = state.config.questions.find((x) => x.n === state.current);
  const segs = state.segments.filter((s) => s.q === state.current && !s.deleted);
  const mm = String(Math.floor(remainingSec / 60)).padStart(2, "0");
  const ss = String(remainingSec % 60).padStart(2, "0");
  const answered = new Set(state.segments.filter((s) => !s.deleted).map((s) => s.q));
  const awaiting =
    !listening && state.status === "running" && waitingFor
      ? waitingFor === "flagRetry"
        ? "Space दबाकर शब्द दोबारा बोलिए"
        : "जवाब दीजिए: Enter दबाकर “हाँ” या “नहीं”"
      : null;

  return (
    <div className={`exam ${listening ? `is-${listening}` : ""}`}>
      {/* role="application" only around the exam itself, so a screen reader passes
          its keys through; the teacher's footer below stays ordinary content. */}
      <div
        className="exam-app"
        ref={rootRef}
        tabIndex={0}
        role="application"
        aria-label="BolKe Likho exam. Space starts and stops your answer. Enter, then speak a command. F2: where you are."
      >
        <SrLive />
        <header className="exam-top">
          <div className="exam-id">
            <span lang="hi">{state.config.studentName}</span>
            <span className="exam-title">{state.config.testTitle}</span>
          </div>
          <span className={`net-badge ${connection}`} lang="hi" title={BADGE_TITLE[connection]}>
            {BADGE[connection]}
          </span>
          <div className="timer-box" aria-hidden>
            <span className="timer-label" lang="hi">
              समय बचा
            </span>
            <span className={`timer ${remainingSec < 60 && state.status === "running" ? "low" : ""}`}>
              {state.status === "running" || state.status === "submitted" ? `${mm}:${ss}` : `${state.config.minutes}:00`}
            </span>
          </div>
        </header>

        {voiceMissing && (
          <div className="banner voice-missing" role="alert">
            Teacher: this computer has no Hindi voice, so the app will not speak. Install one (steps in Setup) and restart Chrome, or use
            Screen-reader mode. <span lang="hi">· हिंदी आवाज़ नहीं है</span>
          </div>
        )}
        {stuck && (
          <div className="banner voice-stuck" role="alert">
            Chrome's voice has stopped. Answers are still saved. Quit Chrome (Cmd+Q on Mac, Alt+F4 on Windows) and reopen this page.
          </div>
        )}
        {closedGap && (
          <div className="banner gap-notice">
            Teacher: {gapText(closedGap, "en")}. The timer kept running; this is in the log and the answer script.{" "}
            <span lang="hi">· {gapText(closedGap, "hi")}</span>
          </div>
        )}
        {needsResume && <div className="banner">Press Space (or any key) to continue the exam · जारी रखने के लिए स्पेस दबाएँ</div>}

        {state.status === "ready" && !needsResume && (
          <div className="banner ready">
            <span className="banner-hi" lang="hi">
              Enter दबाकर बोलिए: “परीक्षा शुरू करो”
            </span>
            <span className="banner-en">Press Enter and say “परीक्षा शुरू करो” to begin</span>
          </div>
        )}

        <div className="status-row" aria-hidden>
          <div className={`mic ${listening ?? ""}`}>
            {listening ? (
              <>
                <span className="mic-dot" />
                <span className="mic-text" lang="hi">
                  {listening === "dictate" ? "उत्तर सुन रहा है" : "आदेश सुन रहा है"}
                </span>
                <span className="mic-en">{listening === "dictate" ? "Dictating · Space to stop" : "Command"}</span>
                {/* Low-vision mirror only (the whole row is aria-hidden): screen-reader users hear the beeps and replies. */}
                {listening === "dictate" && <DictationMeter level={() => ctrlRef.current?.micLevel() ?? 0} />}
              </>
            ) : (
              <span className="mic-idle">
                <kbd>Space</kbd> <span lang="hi">उत्तर</span>
                <span className="mic-sep" />
                <kbd>Enter</kbd> <span lang="hi">आदेश</span>
                <span className="mic-sep" />
                <kbd>F2</kbd> <span lang="hi">कहाँ हूँ</span>
              </span>
            )}
          </div>
          {awaiting && (
            <div className="awaiting" lang="hi">
              {awaiting}
            </div>
          )}
        </div>
        {transcribing && !listening && (
          <div className="dictation-meter writing" aria-hidden>
            <span className="dm-text" lang="hi">
              लिख रहा हूँ…
            </span>
          </div>
        )}

        {q && state.status !== "ready" && (
          <section className="question" lang="hi">
            <div className="qnum">
              <span>
                प्रश्न {q.n} / {state.config.questions.length}
              </span>
              <span className="qdots" aria-hidden>
                {state.config.questions.map((x) => (
                  <span key={x.n} className={`qdot ${x.n === q.n ? "current" : ""} ${answered.has(x.n) ? "answered" : ""}`}>
                    {x.n}
                  </span>
                ))}
              </span>
            </div>
            <div className="qtext">{q.text}</div>
          </section>
        )}

        {state.status !== "ready" && (
          <section className="answer" lang="hi" aria-label="Answer so far">
            {segs.length ? segs.map((s, i) => <SegmentView key={s.id} seg={s} index={i} />) : <p className="empty">अभी कुछ नहीं लिखा</p>}
          </section>
        )}

        {listening === "dictate" && interim && (
          <div className="interim" lang="hi">
            {interim}
          </div>
        )}

        <div className="spoken" lang="hi" ref={spokenRef}>
          <svg className="spoken-icon" viewBox="0 0 24 24" width="26" height="26" aria-hidden="true">
            <path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor" />
            <path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span>{lastSpoken || "…"}</span>
        </div>
        {/* For observers who don't read Hindi. Outside the reply line and #sr-live: never announced. */}
        {captions && captionFor(lastSpoken) && (
          <p className="caption" lang="en" aria-hidden>
            {captionFor(lastSpoken)}
          </p>
        )}
        {heardUnclear && (
          <div className="heard" aria-hidden>
            Not understood. Chrome heard: <span lang="hi">“{heardUnclear}”</span>
          </div>
        )}

        {state.status === "submitted" && (
          <div className="done" ref={doneRef}>
            <p lang="hi">
              जमा हो गया <span lang="en">· Submitted</span>
            </p>
            <ResultCode state={state} />
            {archive && (
              // For the teacher's eyes: hidden from the screen reader, so an English line
              // never interrupts the Hindi "जमा हो गया".
              <p className={`done-saved ${archive.status}`} lang="en" role="status" aria-hidden="true">
                {archive.status === "saved"
                  ? `Saved on this laptop (${archive.count} ${archive.count === 1 ? "result" : "results"})`
                  : archive.status === "saving"
                    ? "Saving on this laptop…"
                    : "Not saved on this laptop. Open the answer script and download the result."}
              </p>
            )}
            <button type="button" className="primary" onClick={() => onOpenScript(state)}>
              Open answer script (teacher) →
            </button>
          </div>
        )}

        <aside className="legend" aria-hidden>
          <div className="legend-keys">
            <kbd>Space</kbd> = start / stop answer · <kbd>Enter</kbd> = command · <kbd>F2</kbd> = where am I · any other key = silence
          </div>
          <ul lang="hi">
            {LEGEND.map(([hi, en]) => (
              <li key={hi}>
                <span>{hi}</span> <em lang="en">{en}</em>
              </li>
            ))}
          </ul>
        </aside>
      </div>

      <footer className="exam-foot">
        {confirmDiscard ? (
          <span className="discard-confirm">
            <span>Discard this test? Answers will be deleted.</span>
            <button type="button" className="link danger" onClick={onAbandon}>
              Yes, discard
            </button>
            <button
              type="button"
              className="link"
              onClick={() => {
                setConfirmDiscard(false);
                rootRef.current?.focus();
              }}
            >
              Cancel
            </button>
          </span>
        ) : (
          <button type="button" className="link" onClick={() => setConfirmDiscard(true)}>
            Teacher: discard test
          </button>
        )}
      </footer>
    </div>
  );
}

/** Inside the mic bar while she dictates: the time so far at the right, and the sound level as a thin line along its bottom edge. */
function DictationMeter({ level }: { level: () => number }) {
  const barRef = useRef<HTMLSpanElement>(null);
  const [secs, setSecs] = useState(0);
  useEffect(() => {
    const t0 = Date.now();
    let shown = 0;
    let raf = 0;
    const draw = () => {
      // Speech is roughly 0.01-0.3 RMS: a square root spreads that over the bar. It
      // jumps up at once and falls back gently, so it is easy to follow.
      const v = Math.min(1, Math.sqrt(Math.max(0, level())) * 2);
      shown = v > shown ? v : shown * 0.88 + v * 0.12;
      if (barRef.current) barRef.current.style.width = `${(shown * 100).toFixed(1)}%`;
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    const timer = setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 250);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      <span className="mic-time">{`${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`}</span>
      <span className="mic-level" aria-hidden>
        <span className="mic-level-fill" ref={barRef} />
      </span>
    </>
  );
}

function SegmentView({ seg, index }: { seg: Segment; index: number }) {
  const flagged = new Map(seg.flags.map((f) => [f.index, f]));
  return (
    <p className={`seg ${seg.audioOnly ? "audio-only" : ""}`}>
      <span className="segno">{index + 1}</span>
      {seg.words.map((w, i) => {
        if (w === "\n") return <br key={i} />;
        const f = flagged.get(i);
        const cls = f ? (f.status === "open" || f.status === "unresolved" ? "flag" : "flag-ok") : undefined;
        return (
          <span key={i}>
            <span className={cls}>
              {w}
              {f?.status === "unresolved" ? " [?]" : ""}
            </span>{" "}
          </span>
        );
      })}
    </p>
  );
}

/** Shown at submit: the short code the teacher writes on the attendance sheet. */
function ResultCode({ state }: { state: ExamState }) {
  const code = useResultCode(state);
  return (
    <p className="done-code" lang="en">
      Result code: <strong className="result-code">{code ?? "…"}</strong> · write it on the attendance sheet next to her name.
    </p>
  );
}

