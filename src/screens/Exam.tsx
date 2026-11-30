// Student's exam screen. Works with two keys and her voice alone;
// the large high-contrast display is a mirror for low-vision students.
import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { ExamState, Segment } from "../types";
import { ExamController, type HoldKind, type Snapshot } from "../lib/exam";
import { hindiSpeechAvailable, onVoiceProblem } from "../lib/voice";

const MIN_HOLD_MS = 400;
/** A hold ends by itself after this long, so a lost key release can never leave the mic open. */
const MAX_HOLD_MS = 60_000;
const maxHoldMs = () => (window as unknown as { __bolkeMaxHoldMs?: number }).__bolkeMaxHoldMs || MAX_HOLD_MS;

/**
 * Which exam key this is, the same on every OS, layout and browser:
 * Ctrl is `key === "Control"` (left or right, and Caps Lock remapped to Ctrl);
 * Space is `code === "Space"` or `key === " "` (some layouts, IMEs and Safari
 * report only one of them). `code` may be missing on old Firefox builds.
 */
function kindOf(e: KeyboardEvent, isUp = false): HoldKind | null {
  if (e.key === "Control" || (!e.key && e.keyCode === 17)) return "command";
  const space = e.code === "Space" || e.key === " " || e.key === "Spacebar" || (!e.key && e.keyCode === 32);
  if (!space) return null;
  // Cmd+Space (Spotlight) and Alt+Space (window menu) are system shortcuts, not dictation.
  if (!isUp && (e.metaKey || e.altKey)) return null;
  return "dictate";
}

/**
 * Push-to-talk state shared by the keyboard and the touch buttons: holds under
 * MIN_HOLD_MS are dropped, pressing the other key/button cancels the hold, and
 * a hold can never stay open (safety timeout; a fresh press of the held key
 * whose release we never saw ends the old hold first).
 */
function createHolds(get: () => ExamController | null) {
  let held: HoldKind | null = null;
  let heldId = "";
  let since = 0;
  let cancelled = false;
  let swallowUntilUp = false;
  let safety = 0;

  const finish = () => {
    window.clearTimeout(safety);
    if (!held) return;
    const kind = held;
    const tooShort = cancelled || performance.now() - since < MIN_HOLD_MS;
    held = null;
    void get()?.endHold(kind, tooShort);
  };

  return {
    /** First press after a reload only continues the exam. */
    resumeIfNeeded(): boolean {
      const c = get();
      if (!c?.snapshot().needsResume) return false;
      swallowUntilUp = true;
      void c.resume();
      return true;
    },
    press(kind: HoldKind, id: string) {
      const c = get();
      if (!c) return;
      if (held === kind) {
        if (heldId && id && id !== heldId) return; // the other Ctrl key, or a second finger on the same button
        finish(); // its release was lost (OS shortcut, Cmd held on macOS): end that hold, start a new one
      } else if (held) {
        // Both keys together: drop this hold, and say why so it is not a silent loss.
        if (!cancelled) {
          cancelled = true;
          c.secondKeyPressed();
        }
        return;
      }
      held = kind;
      heldId = id;
      since = performance.now();
      cancelled = false;
      safety = window.setTimeout(finish, maxHoldMs());
      void c.startHold(kind);
    },
    /** Any other key during a hold (a shortcut such as Ctrl+R) cancels it. */
    otherKey() {
      if (held) cancelled = true;
    },
    /** `id` only for touch: a second finger lifting must not end the first finger's hold. */
    release(kind: HoldKind | null, id = "") {
      if (swallowUntilUp) {
        swallowUntilUp = false;
        return;
      }
      if (id && heldId && id !== heldId) return;
      if (kind && held === kind) finish();
    },
    releaseAll() {
      swallowUntilUp = false;
      finish();
    },
    dispose() {
      window.clearTimeout(safety);
    },
  };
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
  const [voiceIssue, setVoiceIssue] = useState(false);
  useEffect(() => onVoiceProblem(setVoiceIssue), []);
  const [noHindiVoice, setNoHindiVoice] = useState(false);
  useEffect(() => {
    // Only when neither this computer nor the built-in voice can speak Hindi.
    void hindiSpeechAvailable().then((ok) => setNoHindiVoice(!ok));
  }, []);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  useEffect(() => {
    const c = new ExamController(initial, { resumed, noiseBaseline: baseline });
    ctrlRef.current = c;
    const unsub = c.subscribe(setSnap);
    void c.open();
    rootRef.current?.focus();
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

  // One hold machine for the keyboard and the on-screen touch buttons.
  const [holds] = useState(() => createHolds(() => ctrlRef.current));

  // Keep focus on the exam area, so Space never presses a button or scrolls a
  // control. (Keys still work if focus is lost: the listeners are on window.)
  const refocus = () => requestAnimationFrame(() => rootRef.current?.focus({ preventScroll: true }));
  const hasSnap = snap !== null;
  useEffect(() => {
    if (hasSnap) rootRef.current?.focus({ preventScroll: true });
  }, [hasSnap]);

  // Keyboard: hold Space = dictate, hold Ctrl = command. The same on Windows,
  // macOS, Linux and ChromeOS, in Chrome, Edge, Safari and Firefox.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      // An IME is composing (Hindi/Devanagari input methods use Space to pick a
      // word): the key belongs to the IME, not to us.
      if (e.isComposing || e.keyCode === 229) return;
      const kind = kindOf(e);
      if (kind) e.preventDefault(); // keep Space/Ctrl from screen readers, buttons and scrolling
      if (e.repeat) return;
      if (holds.resumeIfNeeded()) return; // any key continues after a reload
      if (kind) holds.press(kind, e.code || e.key);
      else holds.otherKey(); // e.g. Ctrl+R or Cmd+Space: a shortcut, not a command
    };

    const up = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      const kind = kindOf(e, true);
      if (kind) e.preventDefault(); // Space keyup would click a focused button
      holds.release(kind);
    };

    // If the window loses focus while a key is held (Alt+Tab, Ctrl+Tab, macOS
    // Ctrl+Space input-source switcher, a system dialog, a screen-reader popup),
    // the keyup never reaches us and the mic would stay open. End the hold as if
    // the key had been released.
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
  }, [holds]);

  /** Pointer handlers for one on-screen hold button (phones and tablets). */
  const touchHold = (kind: HoldKind) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLButtonElement>) => {
      e.preventDefault(); // no focus change, no text selection, no emulated mouse events
      try {
        e.currentTarget.setPointerCapture(e.pointerId); // keep the hold if the finger slides a little
      } catch {
        /* not supported, or the pointer is already gone: pointerleave still ends the hold */
      }
      if (!holds.resumeIfNeeded()) holds.press(kind, `pointer${e.pointerId}`);
    },
    onPointerUp: (e: ReactPointerEvent) => holds.release(kind, `pointer${e.pointerId}`),
    onPointerCancel: (e: ReactPointerEvent) => holds.release(kind, `pointer${e.pointerId}`),
    onPointerLeave: (e: ReactPointerEvent) => holds.release(kind, `pointer${e.pointerId}`),
    onContextMenu: (e: ReactMouseEvent) => e.preventDefault(), // long-press menu would cancel the hold
    onClick: refocus,
  });

  if (!snap) return null;
  const { state, listening, interim, lastSpoken, remainingSec, needsResume, waitingFor, recognitionIssue, micIssue } = snap;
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
      aria-label="BolKe Likho exam. Hold Space to dictate the answer, hold Control to speak a command. Press Space or Control to interrupt the voice."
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

      {micIssue && (
        <div className="banner speech-issue mic-issue" role="alert">
          Teacher: {micIssue} Then reload this page; the answers so far are saved. · माइक की समस्या
        </div>
      )}

      {recognitionIssue && !micIssue && (
        <div className="banner speech-issue recognition-issue" role="alert">
          Teacher: speech recognition is not working. {recognitionIssue.message} Her dictation is still recorded as audio for the answer script.
          · आवाज़ पहचानना काम नहीं कर रहा
        </div>
      )}

      {noHindiVoice && (
        <div className="banner voice-issue" role="alert">
          Teacher: this computer has no Hindi voice, so Hindi can't be read aloud. Add a Hindi voice in the computer's speech settings and reopen Chrome. · हिंदी आवाज़ नहीं है
        </div>
      )}

      {voiceIssue && !noHindiVoice && (
        <div className="banner voice-issue" role="alert">
          Teacher: the app's voice is not playing on this laptop. Check the volume and sound output, and that this tab is not muted. · आवाज़ नहीं आ रही
        </div>
      )}

      {needsResume && (
        <div className="banner">
          Press Space (or any key<span className="touch-only">, or a hold button</span>) to continue the exam · जारी रखने के लिए स्पेस दबाएँ
        </div>
      )}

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

      {/* Phones and tablets have no Space or Ctrl: two large hold buttons (shown only for touch screens). */}
      <div className="touch-holds">
        <button type="button" tabIndex={-1} className={`touch-hold dictate ${listening === "dictate" ? "on" : ""}`} {...touchHold("dictate")}>
          Hold to answer · <span lang="hi">उत्तर</span>
        </button>
        <button type="button" tabIndex={-1} className={`touch-hold command ${listening === "command" ? "on" : ""}`} {...touchHold("command")}>
          Hold for command · <span lang="hi">आदेश</span>
        </button>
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
          <kbd>Space</kbd> hold = dictate answer · <kbd>Ctrl</kbd> hold = command · press either to interrupt the voice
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
                refocus();
              }}
            >
              Cancel
            </button>
          </span>
        ) : (
          <button
            type="button"
            className="link"
            onClick={() => {
              setConfirmDiscard(true);
              refocus();
            }}
          >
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
