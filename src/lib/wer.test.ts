import { describe, expect, it } from "vitest";
import { charErrors, flagsCaught, scoringWords, wordErrors } from "./wer";

describe("word and character error rates", () => {
  it("identical text: no errors, punctuation and digit style ignored", () => {
    expect(wordErrors("यह 1857 में हुआ।", "यह १८५७ में हुआ")).toMatchObject({ n: 4, sub: 0, del: 0, ins: 0 });
    expect(scoringWords("पौधे भोजन बनाते हैं पूर्ण विराम")).toEqual(["पौधे", "भोजन", "बनाते", "हैं"]);
  });

  it("one wrong word in four is 0.25", () => {
    const s = wordErrors("पौधे भोजन बनाते हैं", "पौधे भजन बनाते हैं");
    expect(s).toMatchObject({ n: 4, sub: 1, del: 0, ins: 0, wrongAt: [1] });
    expect((s.sub + s.del + s.ins) / s.n).toBe(0.25);
  });

  it("counts insertions and deletions", () => {
    expect(wordErrors("पौधे भोजन बनाते हैं", "पौधे भोजन भी बनाते हैं")).toMatchObject({ ins: 1, wrongAt: [2] });
    expect(wordErrors("पौधे भोजन बनाते हैं", "पौधे बनाते हैं")).toMatchObject({ del: 1, wrongAt: [] });
    expect(wordErrors("", "कुछ")).toMatchObject({ n: 0, ins: 1 });
  });

  it("nukta and spelling differences are errors (exam answers are compared exactly)", () => {
    expect(wordErrors("क्लोरोफ़िल", "क्लोरोफिल").sub).toBe(1);
  });

  it("character errors", () => {
    expect(charErrors("पौधे", "पौधे")).toEqual({ n: 4, errors: 0 });
    expect(charErrors("भोजन", "भजन").errors).toBe(1);
  });

  it("how many wrong words the doubtful-word check would ask her about", () => {
    const glossary = [{ english: "chlorophyll", hindi: "क्लोरोफिल" }];
    // "क्लोरओपीहेन" (wrong, flagged), "1875" (wrong, flagged), "भजन" (wrong, not flagged).
    const r = flagsCaught("पौधे क्लोरोफिल से भोजन 1857 में बनाते", "पौधे क्लोरओपीहेन से भजन 1875 में बनाते", [], glossary);
    expect(r).toEqual({ wrong: 3, caught: 2, falseAlarms: 0 });
    // A correct English word not in the paper is flagged needlessly.
    expect(flagsCaught("GDP बढ़ा", "GDP बढ़ा", [], [])).toEqual({ wrong: 0, caught: 0, falseAlarms: 1 });
  });
});
