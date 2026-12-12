// Accuracy bench (?bench): record each sentence once, then send every saved clip
// through each engine separately and score it: Chrome on-device, Chrome's default
// mode, and (when the local server has a key) Sarvam saaras:v4 verbatim with key
// terms off and on. Numbers come only from the clips recorded here.
import { useEffect, useRef, useState } from "react";
import { csvCell } from "../lib/csv";
import { parseGlossary, parseQuestions } from "../lib/flags";
import { Recorder, recogniseClip } from "../lib/speech";
import { NORMALISATION_RULES, normalisedWords } from "../lib/normalise";
import { charErrors, flagsCaught, pct, wordErrors } from "../lib/wer";

type EngineId = "chrome-device" | "chrome-default" | "sarvam" | "sarvam-kt";
const ENGINES: { id: EngineId; label: string }[] = [
  { id: "chrome-device", label: "Chrome on-device (processLocally)" },
  { id: "chrome-default", label: "Chrome default mode (cloud not confirmed)" },
  { id: "sarvam", label: "Sarvam saaras:v4 verbatim, key terms off" },
  { id: "sarvam-kt", label: "Sarvam saaras:v4 verbatim, key terms on" },
];
const label = (id: EngineId) => ENGINES.find((e) => e.id === id)!.label;
const CHROME_NOTE =
  "Chrome default mode does not say whether it used Google's servers or the on-device model; once the on-device Hindi pack is installed it may use the pack, so this row cannot be called a cloud result.";

/** Is Sarvam usable here? Only through the local server with a key (never on Vercel). */
async function sarvamStatus(): Promise<{ ok: boolean; why: string }> {
  try {
    const r = await fetch("/api/config");
    if (!r.ok) return { ok: false, why: "no local server" };
    const c = await r.json();
    if (!c.sarvam) return { ok: false, why: "no SARVAM_API_KEY on the server" };
    if (c.model !== "saaras:v4") return { ok: false, why: `the server's model is ${String(c.model)}, not saaras:v4` };
    return { ok: true, why: "" };
  } catch {
    return { ok: false, why: "no local server" };
  }
}

/** One saved clip through the server's /api/stt, always in verbatim mode. */
async function recogniseSarvam(blob: Blob, keyterms: string[] | null): Promise<{ text: string; error?: string; mode?: string }> {
  try {
    const headers: Record<string, string> = { "Content-Type": blob.type || "audio/webm", "X-Sarvam-Mode": "verbatim" };
    if (keyterms?.length) headers["X-Keyterms"] = encodeURIComponent(JSON.stringify(keyterms.slice(0, 50)));
    let r = await fetch("/api/stt", { method: "POST", headers, body: blob });
    // The server allows 30 Sarvam requests a minute: wait when it says so, then go on.
    for (let tries = 0; r.status === 429 && tries < 10; tries++) {
      await new Promise((ok) => setTimeout(ok, (Number(r.headers.get("Retry-After")) || 5) * 1000));
      r = await fetch("/api/stt", { method: "POST", headers, body: blob });
    }
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { text: "", error: `${r.status} ${String(data.error ?? "")}`.trim() };
    if (data.mode !== "verbatim" || data.model !== "saaras:v4") return { text: "", error: `server used ${data.model}/${data.mode}` };
    return { text: String(data.transcript ?? "").trim(), mode: `${data.model} ${data.mode}` };
  } catch {
    return { text: "", error: "network" };
  }
}

interface Clip {
  id: string; // speaker|sentence index
  speaker: string;
  index: number;
  reference: string;
  blob: Blob;
  seconds: number;
}

interface Row {
  clip: Clip;
  engine: EngineId;
  recognised: string;
  error?: string;
  n: number;
  sub: number;
  del: number;
  ins: number;
  chars: number;
  charErrs: number;
  wrong: number;
  caught: number;
  falseAlarms: number;
  seconds: number;
  /** The normalised score (see NORMALISATION_RULES), next to the raw one above. */
  normN: number;
  normErrs: number;
  normChars: number;
  normCharErrs: number;
}

// A separate database: "New test" in the exam never deletes bench clips.
const DB = "bolke-likho-bench";
function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("clips", { keyPath: "id" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function store<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const req = fn(d.transaction("clips", mode).objectStore("clips"));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const DEFAULT_PAPER = "प्रकाश संश्लेषण क्या है?\n1857 के विद्रोह के दो कारण लिखिए।\nGDP से आप क्या समझते हैं?";
const DEFAULT_TERMS = "chlorophyll=क्लोरोफिल\nGDP=जीडीपी\nphotosynthesis=फोटोसिंथेसिस";

export default function Bench() {
  const [speaker, setSpeaker] = useState("");
  const [sentences, setSentences] = useState("");
  const [paper, setPaper] = useState(DEFAULT_PAPER);
  const [terms, setTerms] = useState(DEFAULT_TERMS);
  const [clips, setClips] = useState<Clip[]>([]);
  const [recording, setRecording] = useState<number | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  const [status, setStatus] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [sarvam, setSarvam] = useState<{ ok: boolean; why: string } | null>(null);
  const rec = useRef<Recorder | null>(null);
  const since = useRef(0);

  const refs = sentences.split("\n").map((s) => s.trim()).filter(Boolean);
  const reload = async () => setClips(((await store("readonly", (s) => s.getAll())) as Clip[]).sort((a, b) => a.id.localeCompare(b.id)));
  useEffect(() => {
    void reload();
    void sarvamStatus().then(setSarvam);
  }, []);

  const toggleRecord = async (index: number) => {
    if (recording === null) {
      if (!speaker.trim()) return setStatus("Type the speaker's name first.");
      rec.current ??= new Recorder();
      try {
        await rec.current.init();
      } catch {
        return setStatus("The microphone is blocked.");
      }
      rec.current.start();
      since.current = performance.now();
      setRecording(index);
      return setStatus(`Recording sentence ${index + 1}… click Stop when done.`);
    }
    const blob = await rec.current!.stop();
    const at = recording;
    setRecording(null);
    if (!blob) return setStatus("Nothing was recorded.");
    const clip: Clip = {
      id: `${speaker.trim()}|${String(at + 1).padStart(3, "0")}`,
      speaker: speaker.trim(),
      index: at,
      reference: refs[at],
      blob,
      seconds: (performance.now() - since.current) / 1000,
    };
    await store("readwrite", (s) => s.put(clip));
    await reload();
    setStatus(`Saved sentence ${at + 1} (${clip.seconds.toFixed(1)} s).`);
  };

  const run = async () => {
    const questions = parseQuestions(paper);
    const glossary = parseGlossary(terms);
    const keyterms = glossary.flatMap((g) => [g.english, g.hindi]).filter(Boolean);
    // Clear the last run's result first: the Sarvam check below takes a moment.
    setRows([]);
    setStatus("Starting…");
    const sv = await sarvamStatus();
    setSarvam(sv);
    const engines = ENGINES.filter((e) => sv.ok || !e.id.startsWith("sarvam")).map((e) => e.id);
    const out: Row[] = [];
    setRows([]);
    let k = 0;
    for (const clip of clips) {
      for (const engine of engines) {
        setStatus(`Running ${++k} of ${clips.length * engines.length}: ${clip.speaker}, sentence ${clip.index + 1}, ${label(engine)}…`);
        const t0 = performance.now();
        // Every engine gets exactly the same saved clip.
        const heard = engine.startsWith("chrome")
          ? await recogniseClip(clip.blob, engine === "chrome-device")
          : await recogniseSarvam(clip.blob, engine === "sarvam-kt" ? keyterms : null);
        const seconds = (performance.now() - t0) / 1000;
        const w = wordErrors(clip.reference, heard.text);
        const c = charErrors(clip.reference, heard.text);
        const nw = wordErrors(clip.reference, heard.text, normalisedWords);
        const nc = charErrors(clip.reference, heard.text, normalisedWords);
        const f = flagsCaught(clip.reference, heard.text, questions, glossary);
        out.push({
          clip,
          engine,
          recognised: heard.text,
          error: heard.text ? undefined : heard.error,
          normN: nw.n,
          normErrs: nw.sub + nw.del + nw.ins,
          normChars: nc.n,
          normCharErrs: nc.errors,
          n: w.n,
          sub: w.sub,
          del: w.del,
          ins: w.ins,
          chars: c.n,
          charErrs: c.errors,
          wrong: f.wrong,
          caught: f.caught,
          falseAlarms: f.falseAlarms,
          seconds,
        });
        setRows([...out]);
      }
    }
    setStatus(
      `Done: ${clips.length} clips, ${new Set(clips.map((c) => c.speaker)).size} speakers.` + (sv.ok ? "" : ` Sarvam not available (${sv.why}); Chrome only.`),
    );
  };

  const totals = (engine: Row["engine"]) => {
    const r = rows.filter((x) => x.engine === engine);
    const sum = (f: (x: Row) => number) => r.reduce((a, x) => a + f(x), 0);
    return {
      clips: r.length,
      unavailable: r.filter((x) => x.error === "unavailable").length,
      wer: pct(sum((x) => x.sub + x.del + x.ins), sum((x) => x.n)),
      werNorm: pct(sum((x) => x.normErrs), sum((x) => x.normN)),
      cer: pct(sum((x) => x.charErrs), sum((x) => x.chars)),
      cerNorm: pct(sum((x) => x.normCharErrs), sum((x) => x.normChars)),
      caught: `${sum((x) => x.caught)} of ${sum((x) => x.wrong)}`,
      falseAlarms: sum((x) => x.falseAlarms),
    };
  };

  const exportCsv = () => {
    const speakers = [...new Set(clips.map((c) => c.speaker))];
    // Every text cell through csvCell (no formula can run); header lines are one quoted
    // cell each, so a comma in a speaker's name cannot start a new cell.
    const q = csvCell;
    const lines = [
      q(`# BolKe Likho accuracy bench, ${new Date().toISOString()}`),
      q(`# clips: ${clips.length}, speakers: ${speakers.length} (${speakers.join("; ")})`),
      q(`# browser: ${navigator.userAgent}`),
      q("# Measured only on the clips above. Error rates over reference words/characters; flagged = asked about by the doubtful-word check."),
      q(`# Normalised score (shown next to the raw score, never instead of it): ${NORMALISATION_RULES.join("; ")}.`),
      q(`# ${CHROME_NOTE}`),
      q(`# Sarvam: ${sarvam?.ok ? "saaras:v4 verbatim through the local server; key terms off and on are separate rows" : `not available (${sarvam?.why ?? "not checked"})`}`),
      "speaker,sentence,engine,reference,recognised,error,ref_words,sub,del,ins,wer,ref_chars,char_errors,cer,wrong_words,flagged_wrong,flagged_correct,seconds,ref_words_norm,word_errors_norm,wer_norm,ref_chars_norm,char_errors_norm,cer_norm",
      ...rows.map((r) =>
        [
          q(r.clip.speaker),
          r.clip.index + 1,
          q(label(r.engine)),
          q(r.clip.reference),
          q(r.recognised),
          q(r.error ?? ""),
          r.n,
          r.sub,
          r.del,
          r.ins,
          r.n ? ((r.sub + r.del + r.ins) / r.n).toFixed(4) : "",
          r.chars,
          r.charErrs,
          r.chars ? (r.charErrs / r.chars).toFixed(4) : "",
          r.wrong,
          r.caught,
          r.falseAlarms,
          r.seconds.toFixed(1),
          r.normN,
          r.normErrs,
          r.normN ? (r.normErrs / r.normN).toFixed(4) : "",
          r.normChars,
          r.normCharErrs,
          r.normChars ? (r.normCharErrs / r.normChars).toFixed(4) : "",
        ].join(","),
      ),
    ];
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + lines.join("\n")], { type: "text/csv" }));
    a.download = `bolke-likho-bench-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
  };

  const recordedFor = (i: number) => clips.find((c) => c.speaker === speaker.trim() && c.index === i);

  return (
    <main className="bench">
      <h1>Accuracy bench</h1>
      <p className="hint">
        Record each sentence once, then run: every saved clip goes through each engine separately (Chrome on-device, Chrome default mode, and
        Sarvam saaras:v4 verbatim with key terms off and on). The numbers come only from the clips recorded here, on this laptop. Clips are
        kept in this browser only (not in the exam&apos;s storage).
      </p>
      <p className="bench-sarvam" role="status">
        {sarvam === null
          ? "Checking Sarvam…"
          : sarvam.ok
            ? "Sarvam available: saaras:v4 verbatim through the local server."
            : `Sarvam not available (${sarvam.why}). The bench still runs Chrome.`}
      </p>
      <details className="bench-rules" open>
        <summary>Normalised score: fixed rules (shown next to the raw score, never instead of it)</summary>
        <ul>
          {NORMALISATION_RULES.map((r) => (
            <li key={r} lang="hi">
              {r}
            </li>
          ))}
        </ul>
      </details>

      <section className="card">
        <label>
          Speaker <input value={speaker} onChange={(e) => setSpeaker(e.target.value)} placeholder="name or code" />
        </label>
        <label>
          Reference sentences (one per line, exactly as she should say them)
          <textarea rows={6} lang="hi" value={sentences} onChange={(e) => setSentences(e.target.value)} />
        </label>
        <ol className="bench-list">
          {refs.map((r, i) => {
            const c = recordedFor(i);
            return (
              <li key={i}>
                <span lang="hi">{r}</span>
                <button type="button" className="secondary" onClick={() => void toggleRecord(i)} disabled={recording !== null && recording !== i}>
                  {recording === i ? "Stop" : c ? "Record again" : "Record"}
                </button>
                <span className="hint">{c ? `recorded (${c.seconds.toFixed(1)} s)` : "not recorded"}</span>
              </li>
            );
          })}
        </ol>
        <details>
          <summary>Question paper and key terms used by the doubtful-word check</summary>
          <textarea rows={3} lang="hi" value={paper} onChange={(e) => setPaper(e.target.value)} aria-label="Question paper" />
          <textarea rows={3} lang="hi" value={terms} onChange={(e) => setTerms(e.target.value)} aria-label="Key terms" />
        </details>
      </section>

      <section className="card">
        <p>
          {clips.length} clips from {new Set(clips.map((c) => c.speaker)).size} speakers.{" "}
          <button type="button" className="primary" onClick={() => void run()} disabled={!clips.length || recording !== null}>
            Run
          </button>{" "}
          <button type="button" className="secondary" onClick={exportCsv} disabled={!rows.length}>
            Export CSV
          </button>{" "}
          {confirmClear ? (
            <>
              <button
                type="button"
                className="secondary danger"
                onClick={() => void store("readwrite", (s) => s.clear()).then(reload).then(() => setConfirmClear(false))}
              >
                Yes, delete all clips
              </button>{" "}
              <button type="button" className="secondary" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
            </>
          ) : (
            <button type="button" className="secondary" onClick={() => setConfirmClear(true)} disabled={!clips.length}>
              Delete all clips
            </button>
          )}
        </p>
        <p className="bench-status" role="status">
          {status}
        </p>
        {rows.length > 0 && (
          <>
            <table className="bench-totals">
              <thead>
                <tr>
                  <th>Engine</th>
                  <th>Clips</th>
                  <th>Word error rate</th>
                  <th>WER normalised</th>
                  <th>Character error rate</th>
                  <th>CER normalised</th>
                  <th>Wrong words the check asks about</th>
                  <th>Correct words asked about</th>
                </tr>
              </thead>
              <tbody>
                {ENGINES.filter((e) => rows.some((r) => r.engine === e.id)).map(({ id: e, label: name }) => {
                  const t = totals(e);
                  return (
                    <tr key={e} data-engine={e}>
                      <td>{name}</td>
                      <td>
                        {t.clips}
                        {t.unavailable ? ` (${t.unavailable} not available)` : ""}
                      </td>
                      <td className="wer">{t.wer}</td>
                      <td className="wer-norm">{t.werNorm}</td>
                      <td className="cer">{t.cer}</td>
                      <td className="cer-norm">{t.cerNorm}</td>
                      <td className="caught">{t.caught}</td>
                      <td>{t.falseAlarms}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <p className="hint bench-chrome-note">{CHROME_NOTE}</p>
            <table className="bench-rows">
              <thead>
                <tr>
                  <th>Clip</th>
                  <th>Engine</th>
                  <th>Recognised</th>
                  <th>WER</th>
                  <th>WER norm.</th>
                  <th>CER</th>
                  <th>CER norm.</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i}>
                    <td>
                      {r.clip.speaker} · {r.clip.index + 1}
                    </td>
                    <td>{label(r.engine)}</td>
                    <td lang="hi">{r.recognised || <span className="hint">no text ({r.error ?? "nothing heard"})</span>}</td>
                    <td>{pct(r.sub + r.del + r.ins, r.n)}</td>
                    <td>{pct(r.normErrs, r.normN)}</td>
                    <td>{pct(r.charErrs, r.chars)}</td>
                    <td>{pct(r.normCharErrs, r.normChars)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </section>
    </main>
  );
}
