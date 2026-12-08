// Student's exam screen. Works with two keys and her voice alone;
// the large high-contrast display is a mirror for low-vision students.
import { useEffect, useRef, useState } from "react";
import type { ExamState, Segment } from "../types";
import { ExamController, type HoldKind, type Snapshot } from "../lib/exam";
import { createHolds } from "../lib/holds";
import { stopSpeaking } from "../lib/voice";

/** A hold ends by itself after this long, so a lost key release can never leave the mic open. */
const MAX_HOLD_MS = 120_000;
/** Sarvam takes at most 30 s of audio per request. */
const MAX_HOLD_MS_SARVAM = 28_000;

/**
 * Which exam key this is. Space by `code` or `key` (some layouts report only one).
 * Cmd+Space (Spotlight) and Alt+Space (window menu) are system shortcuts, not dictation.
 */
function kindOf(e: KeyboardEvent, isUp = false): HoldKind | null {
  if (e.key === "Control") return "command";
  if (e.code !== "Space" && e.key !== " ") return null;
  if (!isUp && (e.metaKey || e.altKey)) return null;
  return "dictate";
}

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
  ["कितना समय बचा है", "time left"],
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

  // The exam area must really have focus, so a screen reader passes Space and Ctrl
  // to us. It can only take focus once it has rendered (snap is null at first).
  const hasSnap = snap !== null;
  useEffect(() => {
    if (hasSnap) rootRef.current?.focus({ preventScroll: true });
  }, [hasSnap]);

  // Keyboard: hold Space = dictate, hold Ctrl = command.
  useEffect(() => {
    const holds = createHolds(
      () => ctrlRef.current,
      () =>
        (window as unknown as { __bolkeMaxHoldMs?: number }).__bolkeMaxHoldMs ||
        (initial.config.engine === "sarvam" ? MAX_HOLD_MS_SARVAM : MAX_HOLD_MS),
    );

    const down = (e: KeyboardEvent) => {
      // An input method is composing (Hindi IMEs use Space to pick a word): not ours.
      if (e.isComposing || e.keyCode === 229) return;
      const kind = kindOf(e);
      if (kind) e.preventDefault(); // keep Space/Ctrl from screen readers and scrolling
      if (e.repeat) return;
      if (holds.resumeIfNeeded()) return; // any key continues after a reload
      if (e.key === "Escape") {
        stopSpeaking();
        return;
      }
      if (kind) holds.press(kind, e.code);
      else holds.otherKey(); // e.g. Ctrl+R: a shortcut, not a command
    };

    const up = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const kind = kindOf(e, true);
      if (kind) e.preventDefault();
      holds.release(kind);
    };

    // If the window loses focus while a key is held (Alt+Tab, Ctrl+Tab, a system
    // dialog, a screen-reader popup), the keyup never reaches us and the mic would
    // stay open. End the hold as if the key had been released.
    const release = () => holds.releaseAll();
    const onVisibility = () => {
      if (document.hidden) release();
    };

    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", release);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", release);
      document.removeEventListener("visibilitychange", onVisibility);
      holds.dispose();
    };
    // The engine choice is fixed for the mounted exam.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!snap) return null;
  const { state, listening, interim, lastSpoken, remainingSec, needsResume, waitingFor } = snap;
  const q = state.config.questions.find((x) => x.n === state.current);
  const segs = state.segments.filter((s) => s.q === state.current && !s.deleted);
  const mm = String(Math.floor(remainingSec / 60)).padStart(2, "0");
  const ss = String(remainingSec % 60).padStart(2, "0");
  const answered = new Set(state.segments.filter((s) => !s.deleted).map((s) => s.q));
  const awaiting =
    !listening && state.status === "running" && waitingFor
      ? waitingFor === "flagRetry"
        ? "Space दबाकर शब्द दोबारा बोलिए"
        : "जवाब दीजिए: Ctrl दबाकर “हाँ” या “नहीं”"
      : null;

  return (
    <div
      className={`exam ${listening ? `is-${listening}` : ""}`}
      ref={rootRef}
      tabIndex={0}
      role="application"
      aria-label="BolKe Likho exam. Hold Space to dictate, hold Control for commands."
    >
      <header className="exam-top">
        <div className="exam-id">
          <span lang="hi">{state.config.studentName}</span>
          <span className="exam-title">{state.config.testTitle}</span>
        </div>
        <div className="timer-box" aria-hidden>
          <span className="timer-label" lang="hi">
            समय बचा
          </span>
          <span className={`timer ${remainingSec < 60 && state.status === "running" ? "low" : ""}`}>
            {state.status === "running" || state.status === "submitted" ? `${mm}:${ss}` : `${state.config.minutes}:00`}
          </span>
        </div>
      </header>

      {needsResume && <div className="banner">Press Space (or any key) to continue the exam · जारी रखने के लिए स्पेस दबाएँ</div>}

      {state.status === "ready" && !needsResume && (
        <div className="banner ready">
          <span className="banner-hi" lang="hi">
            Ctrl दबाकर बोलिए: “परीक्षा शुरू करो”
          </span>
          <span className="banner-en">Hold Ctrl and say “परीक्षा शुरू करो” to begin</span>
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
              <span className="mic-en">{listening === "dictate" ? "Dictating" : "Command"}</span>
            </>
          ) : (
            <span className="mic-idle">
              <kbd>Space</kbd> <span lang="hi">उत्तर</span>
              <span className="mic-sep" />
              <kbd>Ctrl</kbd> <span lang="hi">आदेश</span>
            </span>
          )}
        </div>
        {awaiting && (
          <div className="awaiting" lang="hi">
            {awaiting}
          </div>
        )}
      </div>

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

      {state.status === "submitted" && (
        <div className="done" ref={doneRef}>
          <p lang="hi">
            जमा हो गया <span lang="en">· Submitted</span>
          </p>
          <button type="button" className="primary" onClick={() => onOpenScript(state)}>
            Open answer script (teacher) →
          </button>
        </div>
      )}

      <aside className="legend" aria-hidden>
        <div className="legend-keys">
          <kbd>Space</kbd> hold = dictate answer · <kbd>Ctrl</kbd> hold = command · <kbd>Esc</kbd> = silence
        </div>
        <ul lang="hi">
          {LEGEND.map(([hi, en]) => (
            <li key={hi}>
              <span>{hi}</span> <em lang="en">{en}</em>
            </li>
          ))}
        </ul>
      </aside>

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
