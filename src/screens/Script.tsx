// Teacher's answer script: print-ready (Save as PDF), plus each segment's audio
// and a timestamped log so any doubtful line can be checked against her voice.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ExamState } from "../types";
import { audioList, buildResult, editNote, scriptText } from "../lib/result";
import { exportedAs, loadAudio, markExported, type ExportKind } from "../lib/storage";
import { archiveResult } from "../lib/archive";
import { gapText } from "../lib/clock";

const fmtTime = (t?: number) => (t ? new Date(t).toLocaleString("en-IN") : "—");
/** Minutes taken, with "under 1 min" rather than "0 min" for a very short test. */
const fmtTaken = (ms: number) => (ms < 60_000 ? "under 1 min" : `${Math.round(ms / 60_000)} min`);

export default function Script({ state, onNewTest }: { state: ExamState; onNewTest: () => void }) {
  const { config } = state;
  // "New test" deletes the script and every clip. The result is normally already in the
  // laptop's results archive (saved at submit), so it goes straight to Setup. Only if
  // that save failed does it ask first, and warn if the result never left the app
  // (no download, no print / Save as PDF).
  const [confirmNew, setConfirmNew] = useState(false);
  const [exported, setExported] = useState<ExportKind | null>(() => exportedAs(state));
  const [busy, setBusy] = useState(false);
  const [downloadError, setDownloadError] = useState("");
  const newTestRef = useRef<HTMLButtonElement>(null);
  const firstChoiceRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    // Focus moves into the dialog (to its safest choice), and back to "New test" on Cancel.
    if (confirmNew) firstChoiceRef.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      newTestRef.current?.focus();
    }
  }, [confirmNew]);
  const [checking, setChecking] = useState(false);
  const newTest = async () => {
    setChecking(true);
    const kept = await archiveResult(state, loadAudio); // already there: true at once; else one more try
    setChecking(false);
    if (kept) onNewTest();
    else setConfirmNew(true);
  };
  const cancelNew = () => {
    returnFocus.current = true;
    setConfirmNew(false);
  };
  const onDialogKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      cancelNew();
    }
  };
  const code = useResultCode(state);
  const noteExported = (how: ExportKind) => {
    markExported(state, how);
    setExported(exportedAs(state));
  };
  /** Builds the result file and starts its download. False if it could not be built. */
  const download = async (): Promise<boolean> => {
    setDownloadError("");
    try {
      const r = await buildResult(state, loadAudio);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([r.html], { type: "text/html" }));
      a.download = r.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
      noteExported("file");
      return true;
    } catch {
      setDownloadError("The result file could not be made. Nothing was deleted.");
      return false;
    }
  };
  const downloadThenNew = async () => {
    setBusy(true);
    const ok = await download();
    setBusy(false);
    if (ok) onNewTest();
  };
  const print = () => {
    window.print(); // returns when the print dialog closes
    noteExported("print");
  };
  const live = state.segments.filter((s) => !s.deleted);
  const taken = state.startedAt && state.submittedAt ? fmtTaken(state.submittedAt - state.startedAt) : null;
  const openFlags = live.reduce((n, s) => n + s.flags.filter((f) => f.status === "open" || f.status === "unresolved").length, 0);

  return (
    <main className="script">
      <div className="no-print toolbar">
        <div className="toolbar-title">
          <span className="toolbar-kicker">BolKe Likho · submitted</span>
          <span className="toolbar-name">
            <span lang="hi">{config.studentName}</span> · {config.testTitle}
          </span>
        </div>
        {confirmNew && !exported ? (
          <div
            className="toolbar-actions toolbar-confirm"
            role="alertdialog"
            aria-labelledby="new-test-msg"
            aria-describedby="new-test-err"
            onKeyDown={onDialogKey}
          >
            <span id="new-test-msg">This answer script hasn&apos;t been downloaded yet. It will be deleted from this laptop.</span>
            <button type="button" className="primary" ref={firstChoiceRef} disabled={busy} onClick={() => void downloadThenNew()}>
              Download, then start new test
            </button>
            <button type="button" className="secondary danger" disabled={busy} onClick={onNewTest}>
              Delete without saving
            </button>
            <button type="button" className="secondary" disabled={busy} onClick={cancelNew}>
              Cancel
            </button>
          </div>
        ) : confirmNew ? (
          <div className="toolbar-actions toolbar-confirm" role="alertdialog" aria-labelledby="new-test-msg" onKeyDown={onDialogKey}>
            <span id="new-test-msg">Delete this answer script and all its audio from this computer?</span>
            <button type="button" className="secondary danger" onClick={onNewTest}>
              Yes, delete
            </button>
            <button type="button" className="primary" ref={firstChoiceRef} onClick={cancelNew}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="toolbar-actions">
            <button type="button" className="secondary" ref={newTestRef} disabled={checking} onClick={() => void newTest()}>
              New test
            </button>
            <button type="button" className="secondary" onClick={() => void download()}>
              Download result
            </button>
            <button type="button" className="primary" onClick={print}>
              Save as PDF / Print
            </button>
          </div>
        )}
        {downloadError && (
          <p id="new-test-err" className="toolbar-error" role="alert">
            {downloadError}
          </p>
        )}
      </div>

      <article className="paper" lang="hi">
        <header className="paper-head">
          <p className="paper-kicker" lang="en">
            Written by voice · BolKe Likho
          </p>
          <h1>
            उत्तर पुस्तिका <span lang="en">Answer script</span>
          </h1>
          <p className="paper-test" lang="en">
            {config.testTitle}
          </p>
        </header>

        <p className="result-line" lang="en">
          Result code: <strong className="result-code">{code ?? "…"}</strong>
        </p>
        <table className="meta" lang="en">
          <tbody>
            <tr>
              <th scope="row">Student</th>
              <td lang="hi">{config.studentName}</td>
              <th scope="row">Roll no.</th>
              <td>{config.rollNo || "—"}</td>
            </tr>
            <tr>
              <th scope="row">Test</th>
              <td>{config.testTitle}</td>
              <th scope="row">Date</th>
              <td>{fmtTime(state.startedAt)}</td>
            </tr>
            <tr>
              <th scope="row">Time taken</th>
              <td>{taken ? `${taken} of ${config.minutes} min` : "—"}</td>
              <th scope="row">Written by</th>
              <td>Student by voice (BolKe Likho; speech recognition, not reworded)</td>
            </tr>
            {state.closedGaps?.length ? (
              <tr className="closed-gaps">
                <th scope="row">App closed</th>
                <td colSpan={3}>
                  {state.closedGaps.map((g, i) => (
                    <span key={i}>
                      {i > 0 && "; "}
                      {gapText(g, "en")} · <span lang="hi">{gapText(g, "hi")}</span>
                    </span>
                  ))}
                  . The timer kept running.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>

        <p className="note" lang="en">
          Text is as recognised from the student&apos;s voice, except changes she made herself by voice (marked &ldquo;उसकी आवाज़ से बदला गया&rdquo; in the
          teacher check below, with the text as first recognised in the log); no words were added or rephrased by software. Words marked [?] were not
          confirmed by the student — check them against the audio. Unconfirmed words: {openFlags}.
        </p>

        {config.questions.map((q) => {
          const segs = live.filter((s) => s.q === q.n);
          return (
            <section key={q.n} className="qa">
              <h2>
                <span className="qa-num">प्रश्न {q.n}.</span> <span className="qa-text">{q.text}</span>
              </h2>
              {segs.length ? (
                <div className="ans">
                  {segs.map((s) => (
                    <span key={s.id}>{scriptText(s)} </span>
                  ))}
                </div>
              ) : (
                <div className="ans blank">उत्तर नहीं दिया</div>
              )}
            </section>
          );
        })}

        <footer className="paper-foot" lang="en">
          <div className="sign">
            <span className="sign-line" />
            Invigilator's signature
          </div>
          <div className="sign">
            <span className="sign-line" />
            Date
          </div>
          <p className="paper-end" lang="hi">
            — उत्तर पुस्तिका समाप्त · End of answer script —
          </p>
        </footer>
      </article>

      <section className="no-print teacher" aria-labelledby="teacher-title">
        <div className="teacher-head">
          <h2 id="teacher-title">Teacher check</h2>
          <p className="hint">Not printed. Play any line to compare it with the student's own voice.</p>
        </div>
        <dl className="stats">
          <div>
            <dt>Answer lines</dt>
            <dd>{live.length}</dd>
          </div>
          <div>
            <dt>Questions answered</dt>
            <dd>
              {new Set(live.map((s) => s.q)).size} / {config.questions.length}
            </dd>
          </div>
          <div>
            <dt>Unconfirmed words</dt>
            <dd className={openFlags ? "warn" : ""}>{openFlags}</dd>
          </div>
          <div>
            <dt>Time taken</dt>
            <dd>{taken ?? "—"}</dd>
          </div>
        </dl>

        <h3>Audio of every line</h3>
        {live.length === 0 && <p className="hint">No lines.</p>}
        <ol className="segs">
          {audioList(live).map(({ seg: s, line }) => (
            <li key={s.id}>
              <span className="tag">
                Q{s.q} · line {line}
                {s.engine?.startsWith("Chrome on-device") && <span lang="hi"> · ऑफ़लाइन</span>}
                {s.writtenLater && <span lang="hi"> · बाद में लिखा गया</span>}
                {editNote(s) && <span lang="hi"> · {editNote(s)}</span>}
              </span>
              <span className="seg-text" lang="hi">
                {scriptText(s)}
              </span>
              {s.hasAudio ? <AudioClip id={s.id} /> : <span className="hint no-audio">No audio was recorded for this line</span>}
            </li>
          ))}
        </ol>

        <h3>Log</h3>
        <div className="log-wrap">
          <table className="log">
            <thead>
              <tr>
                <th scope="col">Time</th>
                <th scope="col">Type</th>
                <th scope="col">Detail</th>
              </tr>
            </thead>
            <tbody>
              {state.log.map((l, i) => (
                <tr key={i} className={`k-${l.kind}`}>
                  <td className="t">{new Date(l.t).toLocaleTimeString("en-IN")}</td>
                  <td>
                    <span className="kind">{l.kind}</span>
                  </td>
                  <td lang="hi">{l.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

function AudioClip({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null;
    void loadAudio(id).then((blob) => {
      if (blob) {
        u = URL.createObjectURL(blob);
        setUrl(u);
      }
    });
    return () => {
      if (u) URL.revokeObjectURL(u);
    };
  }, [id]);
  return url ? <audio controls src={url} preload="none" /> : <span className="hint no-audio">Audio not available</span>;
}

/** The result code of this exam (computed from the answers, the log and every clip). */
export function useResultCode(state: ExamState): string | null {
  const [code, setCode] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void buildResult(state, loadAudio).then((r) => live && setCode(r.code));
    return () => {
      live = false;
    };
  }, [state]);
  return code;
}
