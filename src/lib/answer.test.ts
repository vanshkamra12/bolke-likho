import { describe, expect, it } from "vitest";
import type { Flag, Segment } from "../types";
import { answerProgress, findPhrase, liveSegments, openFlagRefs, preview, replacePhrase, replaceWord } from "./answer";
import { dueMinuteAlert, passedAlerts, remainingSeconds } from "./clock";
import { SAY } from "./phrases";

const flag = (index: number, status: Flag["status"]): Flag => ({ index, word: "x", status, misses: 0 });
const seg = (id: string, q: number, extra: Partial<Segment> = {}): Segment => ({
  id,
  q,
  words: ["एक", "दो"],
  flags: [],
  createdAt: 0,
  hasAudio: false,
  ...extra,
});

describe("answer segments", () => {
  const segments = [
    seg("a", 1),
    seg("b", 1, { deleted: true }),
    seg("c", 2, { flags: [flag(0, "open"), flag(1, "kept"), flag(2, "open")] }),
  ];

  it("lists live segments of one question", () => {
    expect(liveSegments(segments, 1).map((s) => s.id)).toEqual(["a"]);
  });

  it("collects only open flags, keeping their positions", () => {
    expect(openFlagRefs(segments)).toEqual([
      { segId: "c", flagIdx: 0 },
      { segId: "c", flagIdx: 2 },
    ]);
  });

  it("reports answered and blank questions", () => {
    const questions = [1, 2, 3].map((n) => ({ n, text: "" }));
    expect(answerProgress(questions, segments)).toEqual({ answered: [1, 2], blank: [3] });
  });

  it("replaces a word but keeps the punctuation dictated after it", () => {
    expect(replaceWord(["पत्तियों", "क्लोरोफ़ील,", "हरा।"], 1, "क्लोरोफिल")).toEqual(["पत्तियों", "क्लोरोफिल,", "हरा।"]);
    expect(replaceWord(["यह", "1875।"], 1, "1857")).toEqual(["यह", "1857।"]);
  });

  it("previews the first words, skipping paragraph breaks", () => {
    expect(preview(["\n", "दूसरा", "कारण", "चर्बी", "वाले"])).toBe("दूसरा कारण चर्बी");
  });
});

describe("exam clock", () => {
  it("counts down in whole seconds and reaches 0 only when time is really up", () => {
    const t0 = 1_700_000_000_000;
    expect(remainingSeconds(10, undefined, t0)).toBe(600);
    expect(remainingSeconds(10, t0, t0)).toBe(600);
    expect(remainingSeconds(10, t0, t0 + 599_600)).toBe(1); // 0.4 s left is not "time up"
    expect(remainingSeconds(10, t0, t0 + 600_000)).toBe(0);
    expect(remainingSeconds(10, t0, t0 + 700_000)).toBe(0);
  });

  it("gives each minutes-left alert once, from its mark", () => {
    expect(dueMinuteAlert(301, 10, [])).toBeNull();
    expect(dueMinuteAlert(300, 10, [])).toBe(5);
    expect(dueMinuteAlert(285, 10, [])).toBe(5);
    expect(dueMinuteAlert(300, 10, [5])).toBeNull();
    expect(dueMinuteAlert(60, 10, [5])).toBe(1);
  });

  it("does not lose an alert that fell due while she was speaking", () => {
    expect(dueMinuteAlert(260, 10, [])).toBe(5); // she held Space from 5:10 to 4:20 left
    // Both marks passed meanwhile: only the later one is given, and both are then done.
    expect(dueMinuteAlert(50, 10, [])).toBe(1);
    expect(passedAlerts(50, [])).toEqual([5, 1]);
    expect(dueMinuteAlert(50, 10, passedAlerts(50, []))).toBeNull();
  });

  it("skips alerts that are not shorter than the exam", () => {
    expect(dueMinuteAlert(300, 5, [])).toBeNull();
    expect(dueMinuteAlert(60, 5, [])).toBe(1);
    expect(dueMinuteAlert(60, 1, [])).toBeNull();
  });

  it("says the time left in Hindi", () => {
    expect(SAY.timeLeft(45)).toBe("45 सेकंड बचे हैं।");
    expect(SAY.timeLeft(120)).toBe("2 मिनट बचे हैं।");
    expect(SAY.timeLeft(125)).toBe("2 मिनट 5 सेकंड बचे हैं।");
  });
});

describe("replacing a phrase in her answer", () => {
  const a = seg("a", 1, { words: "पौधे क्लोरोफ़िल की मदद से भोजन बनाते हैं।".split(" "), flags: [flag(1, "kept"), flag(7, "open")] });
  const b = seg("b", 1, { words: "पेड़ और पौधे हरे होते हैं".split(" ") });
  const audio = seg("c", 1, { words: ["[ऑडियो 1]"], audioOnly: true });

  it("finds every occurrence, accent- and punctuation-tolerant, never in audio-only lines", () => {
    expect(findPhrase([a, b, audio], "पौधे")).toEqual([
      { segId: "a", index: 0, len: 1 },
      { segId: "b", index: 2, len: 1 },
    ]);
    expect(findPhrase([a], "क्लोरोफिल की")).toEqual([{ segId: "a", index: 1, len: 2 }]); // nukta ignored
    expect(findPhrase([a], "बनाते हैं")).toEqual([{ segId: "a", index: 6, len: 2 }]); // "हैं।" matches
    expect(findPhrase([a, audio], "ऑडियो")).toEqual([]);
  });

  it("replaces words, keeps the punctuation after them, moves later flags", () => {
    const r = replacePhrase(a, 6, 2, ["बनाते", "है"]);
    expect(r.words.join(" ")).toBe("पौधे क्लोरोफ़िल की मदद से भोजन बनाते है।");
    const r2 = replacePhrase(a, 5, 1, ["खाना", "पानी"]);
    expect(r2.words.join(" ")).toBe("पौधे क्लोरोफ़िल की मदद से खाना पानी बनाते हैं।");
    expect(r2.flags).toEqual([flag(1, "kept"), flag(8, "open")]); // shifted by one
    expect(replacePhrase(a, 1, 1, ["क्लोरोफिल"]).flags).toEqual([flag(7, "open")]); // the replaced word's flag goes
  });
});

