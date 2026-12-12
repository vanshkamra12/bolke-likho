import { describe, expect, it } from "vitest";
import type { ExamState } from "../types";
import { parseGlossary, parseQuestions } from "./flags";
import { buildResult } from "./result";

function exam(): ExamState {
  return {
    status: "submitted",
    config: {
      studentName: "सीमा <b>",
      rollNo: "10-07",
      testTitle: "Class 10 & test",
      minutes: 10,
      questions: [
        { n: 1, text: "प्रकाश संश्लेषण क्या है?" },
        { n: 2, text: "1857 के दो कारण" },
      ],
      glossary: [],
      engine: "webspeech",
    },
    current: 1,
    segments: [
      {
        id: "a",
        q: 1,
        words: "पौधे क्लोरोफिल की मदद से भोजन बनाते हैं।".split(" "),
        flags: [{ index: 1, word: "क्लोरोफ़ील", suggestion: "क्लोरोफिल", status: "fixed", misses: 0 }],
        createdAt: 1,
        hasAudio: true,
        engine: "Chrome on-device, laptop offline",
      },
      { id: "b", q: 1, words: ["यह", "1875", "में"], flags: [{ index: 1, word: "1875", status: "unresolved", misses: 2 }], createdAt: 2, hasAudio: true },
      { id: "c", q: 1, words: ["हटाई", "लाइन"], flags: [], createdAt: 3, hasAudio: true, deleted: true },
      { id: "d", q: 1, words: ["देर", "से"], flags: [], createdAt: 4, hasAudio: true, writtenLater: true, engine: "Chrome online, laptop online" },
    ],
    log: [
      { t: 1_700_000_000_000, kind: "system", detail: "Exam started (self-voicing)" },
      { t: 1_700_000_100_000, kind: "edit", detail: "Word 'क्लोरोफ़ील' changed to 'क्लोरोफिल' in Q1 line 1 (student confirmed)" },
    ],
    announced: [],
    startedAt: 1_700_000_000_000,
    submittedAt: 1_700_000_500_000,
  };
}

const clips: Record<string, Blob> = {
  a: new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm;codecs=opus" }),
  b: new Blob([new Uint8Array([4, 5, 6])], { type: "audio/webm;codecs=opus" }),
  c: new Blob([new Uint8Array([7])], { type: "audio/webm" }),
  d: new Blob([new Uint8Array([8, 9])], { type: "audio/webm" }),
};
const load = async (id: string) => clips[id];

describe("result file", () => {
  it("is one self-contained page: script, an embedded player per line, the log, how it was produced", async () => {
    const r = await buildResult(exam(), load);
    expect(r.code).toMatch(/^[0-9A-F]{8}$/);
    expect(r.html).toContain(`<span class="code" id="result-code">${r.code}</span>`);
    expect(r.html.match(/<audio /g)).toHaveLength(3); // the deleted line is not in the result
    expect(r.html).toContain('src="data:audio/webm;codecs=opus;base64,AQID"');
    expect(r.html).toContain("How this answer was produced");
    expect(r.html).toContain("No AI rewrote, completed or corrected her answer");
    expect(r.html).toContain("Chrome on-device, laptop offline");
    expect(r.html).toContain("yes, from its audio after the internet returned");
    expect(r.html).toContain("changed by her (confirmed)");
    expect(r.html).toContain("1875 [?]"); // unconfirmed word marked
    expect(r.html).toContain("not confirmed [?]");
    expect(r.html).toContain("सीमा &lt;b&gt;"); // escaped
    expect(r.html).toContain("Class 10 &amp; test");
    expect(r.html).not.toContain("हटाई लाइन");
    expect(r.html).not.toMatch(/tamper[- ]?proof/i);
    expect(r.filename).toBe(`BolKe-Likho-सीमा-b-2023-11-14-${r.code}.html`);
  });

  it("marks lines she changed by voice, with the text as first recognised; the code covers the changes", async () => {
    const e = exam();
    e.segments[0].recognised = "पौधे क्लोरोफ़ील की मदद से भजन बनाते हैं।";
    e.segments[0].edits = [
      { from: "क्लोरोफ़ील", to: "क्लोरोफिल", t: 1 },
      { from: "भजन", to: "भोजन", t: 2 },
    ];
    const r = await buildResult(e, load);
    expect(r.html).toContain("उसकी आवाज़ से बदला गया: क्लोरोफ़ील → क्लोरोफिल, भजन → भोजन");
    expect(r.html).toContain("as first recognised: पौधे क्लोरोफ़ील की मदद से भजन बनाते हैं।");
    expect(r.html).toContain("except where she changed it herself by voice");
    expect(r.html).not.toContain("each line is exactly what the speech recogniser returned");
    expect(r.code).not.toBe((await buildResult(exam(), load)).code);
  });

  it("the code is the SHA-256 of the record embedded in the file, so anyone can recompute it", async () => {
    const r = await buildResult(exam(), load);
    const embedded = r.html.match(/<script type="application\/json" id="bolke-record">(.*?)<\/script>/s)![1];
    const record = JSON.stringify(JSON.parse(embedded));
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(record)));
    const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(hex.slice(0, 8).toUpperCase()).toBe(r.code);
  });

  it("the same exam gives the same code; any changed word, log entry or audio clip changes it", async () => {
    const base = (await buildResult(exam(), load)).code;
    expect((await buildResult(exam(), load)).code).toBe(base);

    const word = exam();
    word.segments[0].words[5] = "खाना";
    expect((await buildResult(word, load)).code).not.toBe(base);

    const log = exam();
    log.log.push({ t: 1, kind: "edit", detail: "x" });
    expect((await buildResult(log, load)).code).not.toBe(base);

    const otherClip = async (id: string) => (id === "b" ? new Blob([new Uint8Array([4, 5, 7])]) : clips[id]);
    expect((await buildResult(exam(), otherClip)).code).not.toBe(base);
  });
});

describe("result file: user-entered text can never become markup", () => {
  const SCRIPT = "<script>alert(1)</script>";
  const IMG = "<img src=x onerror=alert(1)>";
  const BOTH = `${SCRIPT} ${IMG}`;

  function hostile(): ExamState {
    // The payloads in every field a person can type or say, the paper parsed as Setup parses it.
    const questions = parseQuestions(`1. ${SCRIPT} प्रकाश संश्लेषण क्या है?\n2. ${IMG} 1857 के दो कारण\n3. "quote' & ampersand`);
    const glossary = parseGlossary(`${SCRIPT}=${IMG}`);
    const e = exam();
    e.config = { ...e.config, studentName: BOTH, rollNo: IMG, testTitle: SCRIPT, questions, glossary };
    e.segments[0].words = BOTH.split(" ");
    e.segments[0].flags = [{ index: 0, word: SCRIPT, suggestion: IMG, status: "open", misses: 0 }];
    e.segments[0].engine = IMG;
    e.segments[0].recognised = SCRIPT;
    e.segments[0].edits = [{ from: SCRIPT, to: IMG, t: 1 }];
    e.log = [...e.log, { t: 1, kind: "dictation", detail: `Q1 line 1: ${BOTH}` }];
    return e;
  }

  /** Every tag in the file, by name, so a test can see exactly which elements exist. */
  const tags = (html: string) => [...html.matchAll(/<([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*>/g)].map((m) => m[0]);
  /** A tag's attribute names: quoted values removed (escaped text inside them is inert). */
  const attrNames = (tag: string) => tag.replace(/"[^"]*"/g, '""');

  it("escapes the payloads everywhere: no injected script, img, or event-handler attribute", async () => {
    const { html } = await buildResult(hostile(), load);
    const all = tags(html);
    // Only the file's own two scripts: the JSON record (not executable) and the "Save clip" helper.
    expect(all.filter((t) => /^<script/i.test(t))).toEqual(['<script type="application/json" id="bolke-record">', "<script>"]);
    expect(all.filter((t) => /^<(img|svg|iframe|object|embed|link|meta http-equiv|base|form)/i.test(t))).toEqual([]);
    expect(all.filter((t) => /\son[a-z]+\s*=/i.test(attrNames(t)))).toEqual([]); // no onerror=, onclick=, … attribute
    expect(all.filter((t) => /'/.test(t))).toEqual([]); // every attribute value is double-quoted; a quote in text is &#39;
    expect(html).not.toMatch(/javascript:/i);
    // The text is still there for the teacher to read, as text.
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("&quot;quote&#39; &amp; ampersand");
  });

  it("the JSON record cannot close its script tag, and still reads back exactly", async () => {
    const e = hostile();
    const { html } = await buildResult(e, load);
    const block = html.match(/<script type="application\/json" id="bolke-record">(.*?)<\/script>/s)![1];
    expect(block).not.toContain("<"); // so "</script>" inside the data cannot end the block
    const record = JSON.parse(block);
    expect(record.student).toBe(BOTH);
    expect(record.questions[0].text).toBe(`${SCRIPT} प्रकाश संश्लेषण क्या है?`);
  });

  it("the inline 'Save clip' script is the fixed one, with no user text in it", async () => {
    const { html } = await buildResult(hostile(), load);
    const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    expect(inline).toHaveLength(1);
    expect(inline[0]).not.toMatch(/alert|सीमा|प्रश्न/);
  });

  it("values read back from a saved state are escaped too (log type, word status, numbers)", async () => {
    const e = exam();
    (e.log[0] as { kind: string }).kind = IMG; // as if the saved state had been edited
    (e.segments[0].flags[0] as { status: string }).status = SCRIPT;
    (e.config as { minutes: unknown }).minutes = IMG;
    const { html } = await buildResult(e, load);
    expect(tags(html).filter((t) => /^<(img|script>)/i.test(t) || /\son[a-z]+\s*=/i.test(attrNames(t)))).toEqual(["<script>"]);
  });
});


describe("result file: times the app was closed", () => {
  it("lists each gap next to the start and submit times; the gap's log entry is in the code", async () => {
    const from = new Date(2026, 11, 12, 10, 14).getTime();
    const to = new Date(2026, 11, 12, 10, 16).getTime();
    const detail = "App closed 10:14–10:16 (2 min) · ऐप बंद रहा: 10:14–10:16 (2 मिनट). The timer kept running.";
    const withGap = { ...exam(), closedGaps: [{ from, to }], log: [...exam().log, { t: to, kind: "system" as const, detail }] };
    const r = await buildResult(withGap, load);
    expect(r.html).toContain(
      '<tr class="closed-gaps"><th>App closed</th><td colspan="3">App closed 10:14–10:16 (2 min) · <span lang="hi">ऐप बंद रहा: 10:14–10:16 (2 मिनट)</span>. The timer kept running.</td></tr>',
    );
    expect(r.html).toContain(detail);
    expect(r.code).not.toBe((await buildResult(exam(), load)).code);
    expect((await buildResult(exam(), load)).html).not.toContain("closed-gaps");
  });
});
