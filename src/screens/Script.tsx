// Teacher's answer script: print-ready (Save as PDF), plus each segment's audio
// and a timestamped log so any doubtful line can be checked against her voice.
import { useEffect, useState } from "react";
import type { ExamState, Segment } from "../types";
import { loadAudio } from "../lib/storage";

const fmtTime = (t?: number) => (t ? new Date(t).toLocaleString("en-IN") : "—");

export default function Script({ state, onNewTest }: { state: ExamState; onNewTest: () => void }) {
  const { config } = state;
  const live = state.segments.filter((s) => !s.deleted);
  const taken = state.startedAt && state.submittedAt ? Math.round((state.submittedAt - state.startedAt) / 60000) : null;
  const openFlags = live.reduce((n, s) => n + s.flags.filter((f) => f.status === "open" || f.status === "unresolved").length, 0);

  return (
    <main className="script">
      <div className="no-print toolbar">
        <button type="button" className="primary" onClick={() => window.print()}>
          Save as PDF / Print
        </button>
        <button type="button" className="secondary" onClick={onNewTest}>
          New test
        </button>
      </div>

      <article className="paper" lang="hi">
        <header>
          <h1>उत्तर पुस्तिका · Answer script</h1>
          <table className="meta">
            <tbody>
              <tr>
                <th>Student</th>
                <td>{config.studentName}</td>
                <th>Roll no.</th>
                <td>{config.rollNo || "—"}</td>
              </tr>
              <tr>
                <th>Test</th>
                <td>{config.testTitle}</td>
                <th>Date</th>
                <td>{fmtTime(state.startedAt)}</td>
              </tr>
              <tr>
                <th>Time taken</th>
                <td>{taken !== null ? `${taken} min of ${config.minutes}` : "—"}</td>
                <th>Written by</th>
                <td>Student by voice (BolKe Likho, verbatim)</td>
              </tr>
            </tbody>
          </table>
          <p className="note">
            Text is exactly as recognised from the student's voice; no words were added or rephrased by software. Words marked [?] were not confirmed by the
            student — check them against the audio. Unconfirmed words: {openFlags}.
          </p>
        </header>

        {config.questions.map((q) => {
          const segs = live.filter((s) => s.q === q.n);
          return (
            <section key={q.n} className="qa">
              <h2>
                प्रश्न {q.n}. {q.text}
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
      </article>

      <section className="no-print teacher">
        <h2>Teacher check: audio of every segment</h2>
        {live.length === 0 && <p>No segments.</p>}
        <ol>
          {live.map((s) => (
            <li key={s.id}>
              <span className="tag">Q{s.q}</span> <span lang="hi">{scriptText(s)}</span>
              {s.hasAudio && <AudioClip id={s.id} />}
            </li>
          ))}
        </ol>

        <h2>Log</h2>
        <table className="log">
          <tbody>
            {state.log.map((l, i) => (
              <tr key={i}>
                <td>{new Date(l.t).toLocaleTimeString("en-IN")}</td>
                <td>{l.kind}</td>
                <td lang="hi">{l.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </main>
  );
}

function scriptText(seg: Segment): string {
  const open = new Set(seg.flags.filter((f) => f.status === "open" || f.status === "unresolved").map((f) => f.index));
  return seg.words
    .map((w, i) => (w === "\n" ? "\n" : open.has(i) ? `${w} [?]` : w))
    .join(" ")
    .replace(/ ?\n ?/g, "\n");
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
  return url ? <audio controls src={url} preload="none" /> : <span className="hint"> (audio not available)</span>;
}
