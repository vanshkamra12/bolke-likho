import { describe, expect, it } from "vitest";
import { SAY } from "./phrases";

describe("spoken phrases", () => {
  it("uses singular and plural in the submit summary", () => {
    expect(SAY.submitSummary(0, [1, 2])).toMatch(/^कोई उत्तर नहीं, प्रश्न 1, 2 खाली।/);
    expect(SAY.submitSummary(1, [2])).toMatch(/^1 प्रश्न का उत्तर, प्रश्न 2 खाली।/);
    expect(SAY.submitSummary(3, [])).toMatch(/^3 प्रश्नों के उत्तर। जमा करने/);
  });

  it("uses है for one question and हैं for more", () => {
    expect(SAY.noSuchQuestion(4, 1)).toBe("प्रश्न 4 नहीं है। कुल 1 प्रश्न है।");
    expect(SAY.noSuchQuestion(4, 3)).toBe("प्रश्न 4 नहीं है। कुल 3 प्रश्न हैं।");
  });
});
