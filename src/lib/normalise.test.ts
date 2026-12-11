import { describe, expect, it } from "vitest";
import { normalisedWords } from "./normalise";
import { charErrors, wordErrors } from "./wer";

const norm = (ref: string, hyp: string) => wordErrors(ref, hyp, normalisedWords);
const errs = (s: { sub: number; del: number; ins: number }) => s.sub + s.del + s.ins;

describe("normalised score: the four rules", () => {
  it("digits equal Hindi number words", () => {
    expect(normalisedWords("उन्नीस सौ सैंतालीस")).toEqual(["1947"]);
    expect(normalisedWords("सौ")).toEqual(["100"]);
    expect(normalisedWords("एक सौ")).toEqual(["100"]);
    expect(normalisedWords("दो हज़ार चौबीस")).toEqual(["2024"]);
    expect(normalisedWords("एक लाख पचास हज़ार")).toEqual(["150000"]);
    expect(normalisedWords("पाँच सौ पाँच")).toEqual(["505"]);
    expect(normalisedWords("दो तीन")).toEqual(["2", "3"]); // two numbers, not 5
    expect(normalisedWords("सन १९४७ में")).toEqual(["सन", "1947", "में"]); // Devanagari digits too
    expect(errs(norm("भारत उन्नीस सौ सैंतालीस में आज़ाद हुआ", "भारत 1947 में आजाद हुआ"))).toBe(0);
    expect(errs(norm("100 रुपये", "सौ रुपये"))).toBe(0);
    expect(errs(norm("1857 का विद्रोह", "अठारह सौ सत्तावन का विद्रोह"))).toBe(0);
    expect(errs(norm("1857 का विद्रोह", "1875 का विद्रोह"))).toBe(1); // a wrong number is still wrong
  });

  it("nukta variants are equal (precomposed and combining)", () => {
    expect(errs(norm("ज़मीन", "जमीन"))).toBe(0);
    expect(errs(norm("ज़मीन", "ज़मीन"))).toBe(0); // U+095B vs ज + nukta
    expect(errs(norm("हज़ार", "हजार"))).toBe(0);
    expect(errs(norm("पढ़ो", "पढो"))).toBe(0);
  });

  it("chandrabindu equals anusvara", () => {
    expect(errs(norm("हाँ", "हां"))).toBe(0);
    expect(errs(norm("पाँच", "पांच"))).toBe(0);
    expect(errs(norm("पाँच", "5"))).toBe(0);
  });

  it("punctuation is ignored", () => {
    expect(errs(norm("पौधे भोजन बनाते हैं।", "पौधे, भोजन बनाते हैं"))).toBe(0);
  });

  it("nothing else: long vs short vowels, श/स, ण/न and spelling still count", () => {
    expect(errs(norm("कि", "की"))).toBe(1);
    expect(errs(norm("दिन", "दीन"))).toBe(1);
    expect(errs(norm("शाम", "साम"))).toBe(1);
    expect(errs(norm("कारण", "कारन"))).toBe(1);
    expect(errs(norm("भोजन", "भजन"))).toBe(1);
  });

  it("the raw score is unchanged and separate", () => {
    expect(errs(wordErrors("ज़मीन 100", "जमीन सौ"))).toBe(2); // raw: both count
    expect(errs(norm("ज़मीन 100", "जमीन सौ"))).toBe(0);
    expect(charErrors("ज़मीन", "जमीन").errors).toBe(1);
    expect(charErrors("ज़मीन", "जमीन", normalisedWords).errors).toBe(0);
  });
});
