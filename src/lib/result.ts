// The teacher's result file: one self-contained HTML page with the answer script,
// every line's audio, the log, and how the answer was produced; plus a short result
// code (first 8 characters of a SHA-256) to write on the attendance sheet.
//
// The code is computed from a canonical record of the answers, the log and the
// SHA-256 of each audio clip, which the file also embeds, so anyone can recompute
// it. It shows whether a file matches what was submitted; it is not a seal and
// does not show who changed what.
import type { ExamState, Segment } from "../types";
import { gapText } from "./clock";

/** Segments in paper order (by question, then as dictated), numbered within each question. */
export function audioList(live: Segment[]): { seg: Segment; line: number }[] {
  const sorted = [...live].sort((a, b) => a.q - b.q || a.createdAt - b.createdAt);
  return sorted.map((seg, i) => {
    let line = 1;
    for (let j = i - 1; j >= 0 && sorted[j].q === seg.q; j--) line++;
    return { seg, line };
  });
}

/** "उसकी आवाज़ से बदला गया: भोजन → खाने" for a line she changed herself by voice. */
export function editNote(seg: Segment): string | null {
  if (!seg.edits?.length) return null;
  return `उसकी आवाज़ से बदला गया: ${seg.edits.map((e) => `${e.from} → ${e.to}`).join(", ")}`;
}

/** Her words as printed: unconfirmed doubtful words marked [?]. */
export function scriptText(seg: Segment): string {
  const open = new Set(seg.flags.filter((f) => f.status === "open" || f.status === "unresolved").map((f) => f.index));
  return seg.words
    .map((w, i) => (w === "\n" ? "\n" : open.has(i) ? `${w} [?]` : w))
    .join(" ")
    .replace(/ ?\n ?/g, "\n");
}

const FLAG_STATUS: Record<string, string> = {
  open: "not confirmed [?]",
  unresolved: "not confirmed [?]",
  kept: "confirmed by her as heard",
  fixed: "changed by her (confirmed)",
};

async function sha256Hex(data: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function base64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * HTML-escape any value put into the file: text and attribute values alike. Every
 * interpolation goes through this, including numbers and app-made values, because
 * they are read back from saved state that could have been edited.
 */
const esc = (v: unknown) =>
  String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
const time = (t?: number) => (t ? new Date(t).toLocaleString("en-IN") : "—");

export interface ResultFile {
  html: string;
  /** First 8 hex characters (upper case) of the SHA-256 of the canonical record. */
  code: string;
  filename: string;
}

/** Build the result file. `loadAudio` reads a line's clip (IndexedDB in the app). */
export async function buildResult(state: ExamState, loadAudio: (id: string) => Promise<Blob | undefined>): Promise<ResultFile> {
  const { config } = state;
  const live = audioList(state.segments.filter((s) => !s.deleted));
  const clips = new Map<string, { bytes: Uint8Array; type: string; sha256: string }>();
  for (const { seg } of live) {
    if (!seg.hasAudio) continue;
    const blob = await loadAudio(seg.id);
    if (!blob) continue;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    clips.set(seg.id, { bytes, type: blob.type || "audio/webm", sha256: await sha256Hex(bytes) });
  }

  // The canonical record: built in a fixed order, so the same exam gives the same code.
  const record = {
    app: "BolKe Likho",
    student: config.studentName,
    rollNo: config.rollNo,
    test: config.testTitle,
    minutes: config.minutes,
    startedAt: state.startedAt ?? null,
    submittedAt: state.submittedAt ?? null,
    questions: config.questions.map((q) => ({ n: q.n, text: q.text })),
    lines: live.map(({ seg, line }) => ({
      q: seg.q,
      line,
      text: scriptText(seg),
      audioOnly: Boolean(seg.audioOnly),
      writtenLater: Boolean(seg.writtenLater),
      engine: seg.engine ?? "",
      recognised: seg.recognised ?? null,
      edits: (seg.edits ?? []).map((e) => ({ from: e.from, to: e.to, t: e.t })),
      doubtful: seg.flags.map((f) => ({ word: f.word, suggestion: f.suggestion ?? null, status: f.status })),
      audioSha256: clips.get(seg.id)?.sha256 ?? null,
    })),
    log: state.log.map((l) => ({ t: l.t, kind: l.kind, detail: l.detail })),
  };
  const recordJson = JSON.stringify(record);
  const code = (await sha256Hex(new TextEncoder().encode(recordJson))).slice(0, 8).toUpperCase();

  const answered = config.questions
    .map((q) => {
      const lines = live.filter(({ seg }) => seg.q === q.n);
      const body = lines.length
        ? lines
            .map(({ seg, line }) => {
              const clip = clips.get(seg.id);
              const id = `q${esc(seg.q)}l${esc(line)}`;
              const audio = clip
                ? `<audio id="${esc(id)}" controls preload="none" src="data:${esc(clip.type)};base64,${base64(clip.bytes)}"></audio>` +
                  `<a class="dl" href="#" data-audio="${esc(id)}" download="${esc(config.studentName)}-Q${esc(seg.q)}-line${esc(line)}.webm">Save clip</a>`
                : `<span class="muted no-audio">${seg.hasAudio ? "audio missing from this laptop's storage" : "no audio was recorded for this line"}</span>`;
              const note = editNote(seg);
              const edited = note
                ? `<span class="edited" lang="hi">${esc(note)}</span><span class="muted recognised" lang="hi">पहचाना गया था · as first recognised: ${esc(seg.recognised ?? "")}</span>`
                : "";
              return `<li><span class="tag">Q${esc(seg.q)} · line ${esc(line)}</span><span class="text" lang="hi">${esc(scriptText(seg))}</span>${audio}${edited}</li>`;
            })
            .join("")
        : `<li class="muted" lang="hi">उत्तर नहीं दिया · not answered</li>`;
      return `<section><h2 lang="hi">प्रश्न ${esc(q.n)}. ${esc(q.text)}</h2><ol class="lines">${body}</ol></section>`;
    })
    .join("");

  const engines = live
    .map(
      ({ seg, line }) =>
        `<tr><td>Q${esc(seg.q)} · line ${esc(line)}</td><td>${esc(seg.engine ?? "not recorded")}</td><td>${seg.writtenLater ? "yes, from its audio after the internet returned" : "no"}</td><td lang="hi">${esc(editNote(seg) ?? "no")}</td><td>${seg.audioOnly ? "audio only (no text)" : "text"}</td></tr>`,
    )
    .join("");
  const doubtful = live.flatMap(({ seg, line }) =>
    seg.flags.map(
      (f) =>
        `<tr><td>Q${esc(seg.q)} · line ${esc(line)}</td><td lang="hi">${esc(f.word)}</td><td lang="hi">${esc(f.suggestion ?? "—")}</td><td>${esc(FLAG_STATUS[f.status] ?? f.status)}</td></tr>`,
    ),
  );
  const log = state.log
    .map((l) => `<tr><td>${esc(new Date(l.t).toLocaleTimeString("en-IN"))}</td><td>${esc(l.kind)}</td><td lang="hi">${esc(l.detail)}</td></tr>`)
    .join("");

  // Shown for the reader; the same gaps are log entries, so they are in the result code.
  const gaps = state.closedGaps?.length
    ? `<tr class="closed-gaps"><th>App closed</th><td colspan="3">${state.closedGaps
        .map((g) => `${esc(gapText(g, "en"))} · <span lang="hi">${esc(gapText(g, "hi"))}</span>`)
        .join("; ")}. The timer kept running.</td></tr>`
    : "";

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Answer script: ${esc(config.studentName)} · ${esc(config.testTitle)} · ${esc(code)}</title>
<style>
body{font:16px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:900px;margin:0 auto;padding:24px;color:#1c1b19}
[lang=hi]{font-family:"Noto Sans Devanagari","Mangal","Kohinoor Devanagari",system-ui,sans-serif}
h1{margin:0 0 4px}h2{font-size:19px;margin:28px 0 8px}h3{margin:28px 0 8px}
.code{font:700 28px/1.2 ui-monospace,Menlo,Consolas,monospace;letter-spacing:.12em;border:2px solid #1c1b19;display:inline-block;padding:6px 14px;margin:8px 0}
.meta td,.meta th{padding:2px 12px 2px 0;text-align:left}
.lines{list-style:none;padding:0}.lines li{border-top:1px solid #ddd;padding:10px 0;display:grid;gap:6px}
.tag{font-size:13px;color:#555}.edited{font-size:14px;color:#8a4b00}.recognised{font-size:13px}.text{font-size:19px;white-space:pre-wrap}.muted{color:#777}
audio{width:100%;max-width:520px}.dl{font-size:13px}
table.t{border-collapse:collapse;width:100%;font-size:14px}table.t td,table.t th{border:1px solid #ddd;padding:4px 8px;text-align:left;vertical-align:top}
.how{background:#f5f3ee;padding:12px 18px;border-radius:6px}
@media print{audio,.dl{display:none}}
</style></head><body>
<p class="muted">BolKe Likho · result file · written by the student by voice</p>
<h1 lang="hi">उत्तर पुस्तिका · Answer script</h1>
<table class="meta"><tr><th>Student</th><td lang="hi">${esc(config.studentName)}</td><th>Roll no.</th><td>${esc(config.rollNo || "—")}</td></tr>
<tr><th>Test</th><td>${esc(config.testTitle)}</td><th>Time limit</th><td>${esc(config.minutes)} min</td></tr>
<tr><th>Started</th><td>${esc(time(state.startedAt))}</td><th>Submitted</th><td>${esc(time(state.submittedAt))}</td></tr>${gaps}</table>
<p>Result code (write it on the attendance sheet):<br><span class="code" id="result-code">${esc(code)}</span></p>
${answered}
<section class="how"><h2>How this answer was produced</h2>
<ul>
<li>She dictated by voice. Each line is what the speech recogniser returned, except where she changed it herself by voice: those lines are marked "उसकी आवाज़ से बदला गया" with each change, the text as first recognised is shown with them, and every change is in the log. No AI rewrote, completed or corrected her answer; the only automatic change is spoken punctuation ("पूर्ण विराम" → "।").</li>
<li>A word changed only when she confirmed it: a doubtful word she corrected, or her own "X को Y से बदलो" command.</li>
<li>Words marked [?] were never confirmed by her: check them against the audio.</li>
<li>The result code is the first 8 characters of a SHA-256 of the answers, the log and each audio clip (recorded below in this file). If any of them changes, the code changes. It shows whether this file matches the one submitted; it does not show who made a change.</li>
</ul>
<h3>Engine per line</h3>
<table class="t"><thead><tr><th>Line</th><th>Written by</th><th>Written later</th><th>Changed by her voice</th><th>Kind</th></tr></thead><tbody>${engines || `<tr><td colspan="5" class="muted">No lines.</td></tr>`}</tbody></table>
<h3>Doubtful words</h3>
<table class="t"><thead><tr><th>Line</th><th>Word as heard</th><th>Suggested</th><th>Outcome</th></tr></thead><tbody>${doubtful.join("") || `<tr><td colspan="4" class="muted">None.</td></tr>`}</tbody></table>
</section>
<h3>Log</h3>
<table class="t"><thead><tr><th>Time</th><th>Type</th><th>Detail</th></tr></thead><tbody>${log}</tbody></table>
<script type="application/json" id="bolke-record">${recordJson.replace(/</g, "\\u003c")}</script>
<script>
document.querySelectorAll("a.dl").forEach(function (a) {
  a.addEventListener("click", function () { a.href = document.getElementById(a.dataset.audio).src; });
});
</script>
</body></html>`;

  const day = new Date(state.submittedAt ?? Date.now()).toISOString().slice(0, 10);
  const safeName = config.studentName.replace(/[\\/:*?"<>|\s]+/g, "-").replace(/^-+|-+$/g, "") || "student";
  return { html, code, filename: `BolKe-Likho-${safeName}-${day}-${code}.html` };
}
