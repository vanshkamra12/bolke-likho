// "Results on this laptop" on Setup: every submitted exam's result file, from the
// results archive (lib/archive). Download one, all of them as a zip, or clear them.
import { useEffect, useRef, useState } from "react";
import { strToU8, zipSync } from "fflate";
import { clearResults, listResults, resultHtml, type ArchivedResult } from "../lib/archive";

const fmt = (t: number) => new Date(t).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });

function save(blob: Blob, filename: string) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
}

export default function Results() {
  const [rows, setRows] = useState<ArchivedResult[] | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [msg, setMsg] = useState("");
  const cancelRef = useRef<HTMLButtonElement>(null);
  const clearRef = useRef<HTMLButtonElement>(null);
  const reopened = useRef(false);
  useEffect(() => {
    // Focus moves into the confirm, and back to "Clear all" if it is cancelled.
    if (confirmClear) cancelRef.current?.focus();
    else if (reopened.current) clearRef.current?.focus();
    reopened.current = confirmClear;
  }, [confirmClear]);
  const refresh = () => void listResults().then(setRows);
  useEffect(refresh, []);

  const downloadOne = async (r: ArchivedResult) => {
    setMsg("");
    const html = await resultHtml(r.id).catch(() => undefined);
    if (html === undefined) return setMsg("That result file could not be read.");
    save(new Blob([html], { type: "text/html" }), r.filename);
  };

  const downloadAll = async () => {
    setMsg("");
    const files: Record<string, Uint8Array> = {};
    for (const r of rows ?? []) {
      const html = await resultHtml(r.id).catch(() => undefined);
      if (html === undefined) continue;
      let name = r.filename;
      for (let i = 2; name in files; i++) name = r.filename.replace(/\.html$/, `-${i}.html`);
      files[name] = strToU8(html);
    }
    const n = Object.keys(files).length;
    if (!n) return setMsg("No result file could be read.");
    const day = new Date().toISOString().slice(0, 10);
    // Stored, not compressed: the files are mostly base64 audio, so deflate gains little.
    save(new Blob([zipSync(files, { level: 0 })], { type: "application/zip" }), `BolKe-Likho-results-${day}.zip`);
    if (n < (rows?.length ?? 0)) setMsg(`${(rows?.length ?? 0) - n} result file(s) could not be read and are not in the zip.`);
  };

  const clearAll = async () => {
    setMsg("");
    try {
      await clearResults();
    } catch {
      setMsg("The results could not be cleared.");
    }
    setConfirmClear(false);
    refresh();
  };

  const count = rows?.length ?? 0;
  return (
    <section className="card results" aria-labelledby="results-title">
      <div className="results-head">
        <h2 id="results-title">Results on this laptop</h2>
        {count > 0 && !confirmClear && (
          <div className="results-actions">
            <button type="button" className="secondary" onClick={() => void downloadAll()}>
              Download all (.zip)
            </button>
            <button type="button" className="secondary danger" ref={clearRef} onClick={() => setConfirmClear(true)}>
              Clear all
            </button>
          </div>
        )}
      </div>
      <p className="hint">
        Every submitted answer script is kept here, with its audio, until you clear it. Download them before the laptop is reset or handed on.
      </p>
      {confirmClear && (
        <div
          className="results-confirm"
          role="alertdialog"
          aria-labelledby="results-clear-msg"
          onKeyDown={(e) => {
            if (e.key === "Escape") setConfirmClear(false);
          }}
        >
          <span id="results-clear-msg">
            Delete all {count} {count === 1 ? "result" : "results"} from this laptop? Download them first if you need them.
          </span>
          <button type="button" className="secondary danger" onClick={() => void clearAll()}>
            Yes, delete all results
          </button>
          <button type="button" className="primary" ref={cancelRef} onClick={() => setConfirmClear(false)}>
            Cancel
          </button>
        </div>
      )}
      {msg && (
        <p className="field-note bad" role="alert">
          {msg}
        </p>
      )}
      {rows === null ? null : count === 0 ? (
        <p className="hint results-empty">No results saved yet.</p>
      ) : (
        <table className="results-list">
          <thead>
            <tr>
              <th scope="col">Student</th>
              <th scope="col">Submitted</th>
              <th scope="col">Result code</th>
              <th scope="col">
                <span className="sr-only">Download</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <span lang="hi">{r.studentName}</span>
                  {r.rollNo && <span className="results-roll"> · {r.rollNo}</span>}
                  <span className="results-test">{r.testTitle}</span>
                </td>
                <td>{fmt(r.submittedAt)}</td>
                <td>
                  <code className="results-code">{r.code}</code>
                </td>
                <td>
                  <button type="button" className="secondary" onClick={() => void downloadOne(r)} aria-label={`Download result of ${r.studentName}, ${r.code}`}>
                    Download
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
