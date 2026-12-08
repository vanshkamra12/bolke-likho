import { describe, expect, it } from "vitest";
import { looksLikeCommand, matchCommand, onlyYesNo, yesNo } from "./commands";
import { findFlags, parseGlossary, parseQuestions } from "./flags";
import { applySpokenPunctuation, digitsToHindiWords, extractNumber, lettersToWord, normalizeForMatch, wordsToText } from "./text";

describe("command matching", () => {
  const cases: [string, string, number?][] = [
    ["परीक्षा शुरू करो", "start"],
    ["प्रश्न दो पढ़ो", "readQuestion", 2],
    ["प्रश्न 3 पढ़ो", "readQuestion", 3],
    ["सवाल तीन पढ़ो", "readQuestion", 3],
    ["परसन दो पढ़ो", "readQuestion", 2], // accent: प्रश्न said as परसन
    ["question 2", "readQuestion", 2],
    ["अगला प्रश्न", "next"],
    ["नेक्स्ट क्वेश्चन", "next"],
    ["पिछला सवाल", "prev"],
    ["आखिरी लाइन सुनाओ", "lastLine"],
    ["पूरा उत्तर सुनाओ", "fullAnswer"],
    ["इसे हटाओ", "delete"],
    ["वापस लाओ", "undo"],
    ["शब्द जाँचो", "checkWords"],
    ["कितना समय बचा है", "time"],
    ["दोहराओ", "repeat"],
    ["मदद", "help"],
    ["उत्तर जमा करो", "submit"],
    ["submit", "submit"],
    ["लाइन तीन सुनाओ", "readLine", 3],
    ["line 3 हटाओ", "deleteLine", 3],
    ["लाइन 2 हटाओ", "deleteLine", 2],
    ["मैं कहाँ हूँ", "whereAmI"],
    ["तेज़ बोलो", "faster"],
    ["धीरे बोलो", "slower"],
  ];
  for (const [heard, id, n] of cases) {
    it(`"${heard}" -> ${id}${n ? ` ${n}` : ""}`, () => {
      const m = matchCommand(heard);
      expect(m.decision).toBe("run");
      expect(m.id).toBe(id);
      if (n) expect(m.n).toBe(n);
    });
  }

  it("asks to confirm a half-understood command", () => {
    const m = matchCommand("आखरी लाइन सुना");
    expect(["run", "confirm"]).toContain(m.decision);
    expect(m.id).toBe("lastLine");
  });

  it("never runs or offers a negated command", () => {
    for (const heard of ["मत हटाओ", "इसे मत हटाओ", "अभी जमा मत करो", "उत्तर जमा नहीं करो", "don't delete", "do not submit", "मत रिपीट करो"]) {
      const m = matchCommand(heard);
      expect(m.decision, heard).toBe("unknown");
      expect(looksLikeCommand(heard), heard).toBeNull();
    }
    // Words that merely start like a negation still match.
    expect(matchCommand("मतलब प्रश्न दो पढ़ो").id).toBe("readQuestion");
  });

  it("a line number it cannot read never deletes the last line instead", () => {
    for (const heard of ["लाइन इक्कीस हटाओ", "लाइन सेवन हटाओ"]) {
      const m = matchCommand(heard);
      expect(m.decision === "run" && m.id === "delete", heard).toBe(false);
    }
    expect(matchCommand("लाइन 3 मत हटाओ").decision).toBe("unknown");
    expect(matchCommand("आखिरी लाइन सुनाओ").id).toBe("lastLine"); // no number: still the last line
  });

  it("rejects unrelated speech", () => {
    expect(matchCommand("आज मौसम बहुत अच्छा है और धूप निकली है").decision).toBe("unknown");
  });

  it("yes / no, including spelling variants", () => {
    expect(yesNo("हाँ")).toBe(true);
    expect(yesNo("हां")).toBe(true);
    expect(yesNo("हाँ जमा करो")).toBe(true);
    expect(yesNo("नहीं")).toBe(false);
    expect(yesNo("no")).toBe(false);
    expect(yesNo("आज मौसम अच्छा है")).toBe(null);
    expect(yesNo("पता नहीं")).toBe(false); // unsure counts as no, which is the safe answer
  });

  it("notices a command dictated by mistake, but not an answer", () => {
    expect(looksLikeCommand("अगला प्रश्न")?.id).toBe("next");
    expect(looksLikeCommand("प्रकाश संश्लेषण एक प्रक्रिया है")).toBeNull();
    expect(looksLikeCommand("1857 में मंगल पांडे ने विद्रोह शुरू किया")).toBeNull();
    expect(looksLikeCommand("लंबे उत्तर की पंक्ति संख्या एक जो स्क्रीन को भरती है")).toBeNull();
  });

  it("notices line commands in English letters and Chrome's mishearings", () => {
    for (const [heard, id] of [
      ["Line one attack", "deleteLine"], // heard on a real run for "लाइन 1 हटाओ"
      ["line 1 hatao", "deleteLine"],
      ["लाइन 1 हटाओ", "deleteLine"],
      ["Line two sunao", "readLine"],
      ["लाइन दो सुनाओ", "readLine"],
    ] as const) {
      const m = looksLikeCommand(heard);
      expect(m?.id, heard).toBe(id);
      expect(m?.n, heard).toBe(heard.match(/two|दो/i) ? 2 : 1);
    }
    expect(looksLikeCommand("हां")).toBeNull(); // yes/no is handled separately
  });

  it("recognises a dictation that is only a yes or a no", () => {
    for (const y of ["हां", "हाँ", "हाँ।", "Yes", "yes", "हाँ जी", "haan"]) expect(onlyYesNo(y), y).toBe(true);
    for (const n of ["नहीं", "नहीं।", "नही", "No", "nahi"]) expect(onlyYesNo(n), n).toBe(false);
    // Anything more is an answer, not a reply.
    for (const a of ["नहीं होता", "हाँ यह सही है", "नाम", "हालत", "पत्ते हरे होते हैं", ""]) expect(onlyYesNo(a), a).toBeNull();
  });
});

describe("text helpers", () => {
  it("normalises accent swaps for matching only", () => {
    expect(normalizeForMatch("हाँ")).toBe(normalizeForMatch("हां"));
    expect(normalizeForMatch("ज़रूर")).toBe(normalizeForMatch("जरूर"));
    expect(normalizeForMatch("शाम")).toBe(normalizeForMatch("साम"));
  });

  it("extracts numbers as digits or words", () => {
    expect(extractNumber("प्रश्न बारह पढ़ो").n).toBe(12);
    expect(extractNumber("प्रश्न ३ पढ़ो").n).toBe(3);
    expect(extractNumber("question five").n).toBe(5);
  });

  it("converts only spoken punctuation, nothing else", () => {
    const words = applySpokenPunctuation("पौधे भोजन बनाते हैं पूर्ण विराम इसमें क्लोरोफिल कॉमा पानी लगता है नया पैरा दूसरा कारण");
    expect(wordsToText(words)).toBe("पौधे भोजन बनाते हैं। इसमें क्लोरोफिल, पानी लगता है\nदूसरा कारण");
  });

  it("needs two words for a question mark, so grammar terms stay as said", () => {
    expect(wordsToText(applySpokenPunctuation("यह क्या है प्रश्नवाचक चिह्न"))).toBe("यह क्या है?");
    expect(wordsToText(applySpokenPunctuation("क्या है प्रश्नवाचक चिन्ह"))).toBe("क्या है?");
    expect(applySpokenPunctuation("कौन प्रश्नवाचक सर्वनाम है")).toEqual(["कौन", "प्रश्नवाचक", "सर्वनाम", "है"]);
  });

  it("matches precomposed and decomposed nukta letters alike", () => {
    expect(normalizeForMatch("\u095B")).toBe(normalizeForMatch("ज")); // ज़ as one code point
    expect(normalizeForMatch("\u095Eोटो")).toBe(normalizeForMatch("फ\u093Cोटो"));
  });

  it("reads numbers digit by digit", () => {
    expect(digitsToHindiWords("1857")).toBe("एक आठ पाँच सात");
  });

  it("turns spelled letters into a word", () => {
    expect(lettersToWord("सी एच एल")).toBe("chl");
    expect(lettersToWord("g d p")).toBe("gdp");
    expect(lettersToWord("वी आई")).toBe("vi");
    expect(lettersToWord("क्लोरोफिल")).toBeNull();
  });
});

describe("doubtful words", () => {
  const questions = parseQuestions("1. प्रकाश संश्लेषण क्या है?\n2. 1857 के विद्रोह के दो कारण लिखिए।\n3. GDP से आप क्या समझते हैं?");
  const glossary = parseGlossary("chlorophyll=क्लोरोफिल\nGDP=जीडीपी");

  it("parses the paper", () => {
    expect(questions).toHaveLength(3);
    expect(questions[1].text).toBe("1857 के विद्रोह के दो कारण लिखिए।");
  });

  it("drops paper lines that are empty once the number is removed", () => {
    const paper = parseQuestions("1. पहला प्रश्न\n2.\n  ३)  \n4\n5: 1947 में क्या हुआ?");
    expect(paper).toEqual([
      { n: 1, text: "पहला प्रश्न" },
      { n: 2, text: "1947 में क्या हुआ?" },
    ]);
  });

  it("trusts words from the paper and glossary", () => {
    expect(findFlags("1857 में विद्रोह हुआ GDP बढ़ा क्लोरोफिल हरा है".split(" "), questions, glossary)).toHaveLength(0);
  });

  it("flags unknown numbers and English words", () => {
    const flags = findFlags("यह 1875 में हुआ और photosinthesis होता है".split(" "), questions, glossary);
    expect(flags.map((f) => f.word)).toEqual(["1875", "photosinthesis"]);
  });

  it("offers the glossary spelling for a near miss, never auto-corrects", () => {
    const words = "पत्तियों में क्लोरोफ़ील होता है".split(" ");
    const flags = findFlags(words, questions, glossary);
    expect(flags[0]?.suggestion).toBe("क्लोरोफिल");
    expect(words[2]).toBe("क्लोरोफ़ील"); // unchanged until the student says हाँ
  });

  it("trusts paper words written inside brackets or before a colon", () => {
    const paper = parseQuestions("1. (WTO) क्या है?\n2. वर्ष 1947: स्वतंत्रता");
    expect(findFlags("WTO 1947 में".split(" "), paper, [])).toHaveLength(0);
  });

  it("trusts each word of a multi-word glossary term", () => {
    const terms = parseGlossary("carbon dioxide=कार्बन डाइऑक्साइड");
    expect(findFlags("carbon dioxide गैस".split(" "), questions, terms)).toHaveLength(0);
  });

  it("caps flags at 3 per segment", () => {
    expect(findFlags("1 2 3 4 5 6".split(" "), questions, glossary)).toHaveLength(3);
  });
});
