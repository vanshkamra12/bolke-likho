import { describe, expect, it } from "vitest";
import type { ExamState } from "../types";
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
