import { describe, expect, it } from "vitest";
import { HELP_TEXT } from "./commands";
import { SAY } from "./phrases";

describe("spoken phrases", () => {
  it("uses singular and plural in the submit summary", () => {
    expect(SAY.submitSummary(0, [1, 2])).toMatch(/^कोई उत्तर नहीं, प्रश्न 1, 2 खाली।/);
    expect(SAY.submitSummary(1, [2])).toMatch(/^1 प्रश्न का उत्तर, प्रश्न 2 खाली।/);
    expect(SAY.submitSummary(3, [])).toMatch(/^3 प्रश्नों के उत्तर। जमा करूँ\? हाँ या नहीं।$/);
  });

  it("gives each hearing problem its own reply", () => {
    expect(SAY.hearingProblem("network", true)).toBe(SAY.audioKept);
    expect(SAY.hearingProblem("network", false)).toBe(SAY.networkLost);
    expect(SAY.hearingProblem("not-allowed", false)).toBe(SAY.micBlocked);
    expect(SAY.hearingProblem("not-allowed", true)).toBe(SAY.audioKeptMicBlocked);
    expect(SAY.hearingProblem("other", true)).toBe(SAY.audioKeptNotWritten);
    expect(SAY.hearingProblem("other", false)).toBe(SAY.recognitionFailed);
    expect(SAY.hearingProblem("no-speech", false)).toBe(SAY.nothingHeard);
    expect(SAY.hearingProblem(undefined, false)).toBe(SAY.nothingHeard);
    // "इंटरनेट" only when the internet really went.
    for (const e of ["not-allowed", "no-speech", "other", undefined] as const) {
      expect(SAY.hearingProblem(e, true) + SAY.hearingProblem(e, false)).not.toMatch(/इंटरनेट/);
    }
  });

  it("says where she is, and which lines exist", () => {
    expect(SAY.whereAmI(2, 5, 3, SAY.timeLeft(720))).toBe("प्रश्न 2, कुल 5। 3 लाइनें। 12 मिनट बचे हैं।");
    expect(SAY.whereAmI(1, 3, 0, SAY.timeLeft(45))).toBe("प्रश्न 1, कुल 3। अभी कुछ नहीं लिखा। 45 सेकंड बचे हैं।");
    expect(SAY.noSuchLine(9, 1)).toBe("लाइन 9 नहीं है। इस प्रश्न में 1 लाइन है।");
    expect(SAY.noSuchLine(9, 3)).toBe("लाइन 9 नहीं है। इस प्रश्न में 3 लाइनें हैं।");
    expect(SAY.noSuchLine(1, 0)).toBe("लाइन 1 नहीं है। इस प्रश्न में अभी कुछ नहीं लिखा।");
  });

  it("never mentions the old keys", () => {
    const all = Object.values(SAY).map((v) => (typeof v === "function" ? "" : v)).join(" ") + SAY.greet("सीमा") + HELP_TEXT;
    expect(all).not.toMatch(/कंट्रोल|दबाए रखें|Ctrl|Esc/);
    expect(SAY.greet("सीमा")).toMatch(/स्पेस.*एंटर/);
  });

  it("greets with the keys; how a command ends is in HELP, not the greeting", () => {
    expect(SAY.greet("सीमा")).toBe(
      "नमस्ते सीमा। उत्तर बोलने के लिए स्पेस दबाइए, बीप के बाद बोलिए, और रुकने के लिए दोबारा स्पेस दबाइए। आदेश के लिए एंटर दबाकर बोलिए। शुरू करने के लिए एंटर दबाकर बोलिए: परीक्षा शुरू करो।",
    );
    expect(HELP_TEXT).toContain("आदेश के लिए एंटर दबाकर बोलिए। बोलना रुकते ही आदेश अपने आप पूरा हो जाता है।");
  });

  it("uses है for one question and हैं for more", () => {
    expect(SAY.noSuchQuestion(4, 1)).toBe("प्रश्न 4 नहीं है। कुल 1 प्रश्न है।");
    expect(SAY.noSuchQuestion(4, 3)).toBe("प्रश्न 4 नहीं है। कुल 3 प्रश्न हैं।");
  });
});
