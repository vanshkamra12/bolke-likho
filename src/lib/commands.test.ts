import { describe, expect, it } from "vitest";
import { bareLineNumber, COMMAND_GROUPS, COMMANDS, commandPhrases, HELP_TEXT, looksLikeCommand, matchCommand, onlyYesNo, parseReplace, yesNo } from "./commands";
import { findFlags, glossaryToText, nearGlossary, parseGlossary, parseQuestions, questionsToPaper } from "./flags";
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

describe("added phrasings: मिटाओ, मिटा दो, उत्तर पढ़ो, मदद करो", () => {
  it("run as commands when said with Enter", () => {
    for (const [heard, id] of [
      ["मिटाओ", "delete"],
      ["मिटा दो", "delete"],
      ["इसे मिटा दो", "delete"],
      ["उत्तर पढ़ो", "fullAnswer"],
      ["मदद करो", "help"],
    ] as const) {
      const m = matchCommand(heard);
      expect([m.id, m.decision], heard).toEqual([id, "run"]);
    }
    // "मिटा दो" holds the number word दो: still delete, not a question or line number.
    expect(matchCommand("मिटा दो").n).toBeUndefined();
    expect(matchCommand("मत मिटाओ").id).toBeNull();
  });

  it("do not turn a normal dictated sentence into a command", () => {
    for (const heard of [
      "गलत उत्तर को रबड़ से मिटाओ और फिर से लिखो",
      "शिक्षक ने कहा कि बोर्ड पर लिखी तारीख मिटा दो",
      "पुराने भेदभाव को समाज से मिटा देना चाहिए",
      "हर छात्र को पहले पूरा उत्तर पढ़ो फिर लिखो सिखाया जाता है",
      "प्रश्न को ध्यान से पढ़कर उत्तर लिखना चाहिए",
      "गरीबों की मदद करो यह गांधी जी का संदेश था",
      "मुसीबत में दूसरों की मदद करनी चाहिए",
    ]) {
      expect(looksLikeCommand(heard), heard).toBeNull();
    }
  });
});

describe("लाइन N मिटाओ / मिटा दो", () => {
  it("deletes that line", () => {
    for (const [heard, n] of [["लाइन 2 मिटाओ", 2], ["लाइन दो मिटा दो", 2], ["लाइन तीन मिटाओ", 3], ["पंक्ति 1 मिटाओ", 1], ["लाइन 4 मिटा दो", 4]] as const) {
      const m = matchCommand(heard);
      expect([m.id, m.n, m.decision], heard).toEqual(["deleteLine", n, "run"]);
    }
  });

  it("does nothing when negated, and stays an answer in a dictated sentence", () => {
    for (const heard of ["मत मिटाओ", "लाइन 2 मत मिटाओ", "लाइन दो मत मिटा दो", "इसे मत मिटाओ"]) {
      expect(matchCommand(heard).id, heard).toBeNull();
    }
    expect(looksLikeCommand("उसने कॉपी की दूसरी लाइन 2 बार मिटाकर फिर से साफ़ लिखी")).toBeNull();
  });
});

describe("the teacher's command list", () => {
  it("lists every command once, from COMMANDS", () => {
    const listed = COMMAND_GROUPS.flatMap((g) => g.ids);
    expect([...listed].sort()).toEqual(Object.keys(COMMANDS).sort());
    for (const id of listed) expect(commandPhrases(id).length, id).toBeGreaterThan(0);
    expect(commandPhrases("deleteLine")).toContain("लाइन दो मिटाओ");
    expect(commandPhrases("readQuestion")[0]).toBe("प्रश्न दो पढ़ो");
  });

  it("every command in HELP is a real command", () => {
    const short = HELP_TEXT.split("आदेश हैं: ")[1].split("बाकी आदेश")[0].split("।").map((s) => s.trim()).filter(Boolean);
    expect(short).toHaveLength(9);
    for (const phrase of short) expect(matchCommand(phrase).decision, phrase).toBe("run");
    expect(HELP_TEXT).toMatch(/बाकी आदेश शिक्षक Setup पेज पर देख सकते हैं।$/);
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

  it("splits a paper dictated as one paragraph at its question markers (Wispr Flow)", () => {
    const flow = parseQuestions(
      "प्रश्न एक प्रकाश संश्लेषण क्या है? प्रश्न दो 1857 के विद्रोह के दो कारण लिखिए। प्रश्न तीन GDP से आप क्या समझते हैं?",
    );
    expect(flow).toEqual([
      { n: 1, text: "प्रकाश संश्लेषण क्या है?" },
      { n: 2, text: "1857 के विद्रोह के दो कारण लिखिए।" },
      { n: 3, text: "GDP से आप क्या समझते हैं?" },
    ]);
    expect(parseQuestions("1. प्रकाश संश्लेषण क्या है? 2. 1857 के दो कारण लिखिए। 3) GDP क्या है?").map((q) => q.text)).toEqual([
      "प्रकाश संश्लेषण क्या है?",
      "1857 के दो कारण लिखिए।",
      "GDP क्या है?",
    ]);
    expect(parseQuestions("प्रश्न संख्या 1: पहला सवाल। प्रश्न संख्या 2: दूसरा सवाल।").map((q) => q.text)).toEqual(["पहला सवाल।", "दूसरा सवाल।"]);
    expect(parseQuestions("Question one: what is GDP? Question two: name two rivers.").map((q) => q.text)).toEqual([
      "what is GDP?",
      "name two rivers.",
    ]);
    expect(parseQuestions("प्रश्न 1 पानी के दो उपयोग लिखिए प्रश्न 2 हवा क्या है").length).toBe(2);
  });

  it("accepts a pasted paper: Windows line endings, tabs, blank lines, extra spaces", () => {
    const lines = ["प्रकाश संश्लेषण क्या है?", "1857 के विद्रोह के दो कारण लिखिए।", "GDP से आप क्या समझते हैं?"];
    expect(parseQuestions(lines.join("\r\n")).map((q) => q.text)).toEqual(lines); // pasted from Windows
    expect(parseQuestions(`\r\n  1.\t${lines[0]}  \r\n\r\n2)  ${lines[1]}\r\n\t3. ${lines[2]}\r\n`).map((q) => q.text)).toEqual(lines);
    expect(parseQuestions(`प्रश्न 1. ${lines[0]}  प्रश्न 2. ${lines[1]}\r\nप्रश्न 3. ${lines[2]}`).map((q) => q.text)).toEqual(lines); // one paragraph
  });

  it("strips a question's own label after its number (no 'प्रश्न 1। प्रश्न 1: …')", () => {
    expect(parseQuestions("1. प्रश्न 1: आपका नाम क्या है?")).toEqual([{ n: 1, text: "आपका नाम क्या है?" }]); // the hand-check case
    expect(parseQuestions("1. प्रश्न 1: आपका नाम क्या है? 2. प्रश्न 2: आप कहाँ रहते हैं?").map((q) => q.text)).toEqual([
      "आपका नाम क्या है?",
      "आप कहाँ रहते हैं?",
    ]);
    expect(parseQuestions("प्रश्न 1. पहला\nसवाल दो: दूसरा\nप्रश्न संख्या 3 तीसरा\nQ4. चौथा").map((q) => q.text)).toEqual([
      "पहला",
      "दूसरा",
      "तीसरा",
      "चौथा",
    ]);
    // Not a label: a question that just starts with the word प्रश्न keeps its words.
    expect(parseQuestions("प्रश्न पूछने का सही तरीका क्या है?").map((q) => q.text)).toEqual(["प्रश्न पूछने का सही तरीका क्या है?"]);
    expect(parseQuestions("पहला सवाल\nप्रश्न दो कारणों पर है").map((q) => q.text)).toEqual(["पहला सवाल", "कारणों पर है"]); // "दो" = its own number 2
  });

  it("a number inside a question never splits it; one marker alone changes nothing", () => {
    // "दो" (two) and "2." are not markers unless they come in order after a question word.
    expect(parseQuestions("प्रश्न एक विद्रोह के दो कारण लिखिए और 2 उदाहरण दीजिए। प्रश्न दो भारत की राजधानी क्या है?")).toEqual([
      { n: 1, text: "विद्रोह के दो कारण लिखिए और 2 उदाहरण दीजिए।" },
      { n: 2, text: "भारत की राजधानी क्या है?" },
    ]);
    expect(parseQuestions("प्रश्न एक: पूरा प्रश्न एक ही लाइन में").map((q) => q.text)).toEqual(["पूरा प्रश्न एक ही लाइन में"]);
    expect(parseQuestions("यह प्रश्न एक ही है").map((q) => q.text)).toEqual(["यह प्रश्न एक ही है"]); // marker not at the start
    // An ordinary typed paper, one question per line, is unchanged.
    expect(parseQuestions("प्रकाश संश्लेषण क्या है?\n1857 के दो कारण लिखिए।").length).toBe(2);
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

describe("half commands and number words", () => {
  it("reads line numbers said as digits, Hindi, English, or English in Devanagari", () => {
    for (const [heard, n] of [
      ["लाइन 9 सुनाओ", 9],
      ["लाइन ९ सुनाओ", 9],
      ["लाइन नौ सुनाओ", 9],
      ["line nine सुनाओ", 9],
      ["लाइन नाइन सुनाओ", 9],
      ["लाइन सेवन सुनाओ", 7],
      ["लाइन एट सुनाओ", 8],
      ["लाइन टेन सुनाओ", 10],
      ["लाइन twelve सुनाओ", 12],
      ["लाइन ट्वेंटी सुनाओ", 20],
      ["लाइन बीस सुनाओ", 20],
    ] as const) {
      const m = matchCommand(heard);
      expect([m.id, m.n, m.decision], heard).toEqual(["readLine", n, "run"]);
    }
    expect(matchCommand("प्रश्न थ्री पढ़ो").n).toBe(3);
    expect(matchCommand("question eleven").n).toBe(11);
  });

  it("spots a dictation that is only 'line + number'", () => {
    expect(bareLineNumber("Line one")).toBe(1);
    expect(bareLineNumber("लाइन 1")).toBe(1);
    expect(bareLineNumber("लाइन नंबर तीन")).toBe(3);
    expect(bareLineNumber("line 2.")).toBe(2);
    expect(bareLineNumber("लाइन वन है")).toBe(1); // heard on a real run for "लाइन 1"
    expect(bareLineNumber("लाइन दो हैं")).toBe(2);
    expect(bareLineNumber("line 3 जी")).toBe(3);
    expect(bareLineNumber("लाइन 1 हो ना")).toBe(1);
    expect(bareLineNumber("लाइन है")).toBeNull();
    expect(bareLineNumber("लाइन वन बहुत लंबी है")).toBeNull();
    expect(bareLineNumber("Line one attack")).toBeNull();
    expect(bareLineNumber("पहली लाइन")).toBeNull();
    expect(bareLineNumber("लाइन लंबी है")).toBeNull();
  });
});

describe("key-term near misses", () => {
  const glossary = parseGlossary("chlorophyll=क्लोरोफिल\nGDP=जीडीपी\nphotosynthesis=फोटोसिंथेसिस\noxygen=ऑक्सीजन\nlight=प्रकाश");

  it("catches Chrome's garbled key term from a real run", () => {
    const flags = findFlags("पौधे क्लोरओपीहेन से भोजन बनाते हैं".split(" "), [], glossary);
    expect(flags).toEqual([{ index: 1, word: "क्लोरओपीहेन", suggestion: "क्लोरोफिल", status: "open", misses: 0 }]);
    expect(nearGlossary("क्लोरोफ़ील", glossary)?.hindi).toBe("क्लोरोफिल");
    expect(nearGlossary("फोटोसिंथेटिक", glossary)?.hindi).toBe("फोटोसिंथेसिस");
  });

  it("does not flag ordinary Hindi words", () => {
    const ordinary = "पौधे पत्तियाँ सूरज रोशनी भोजन बनाते हैं क्लास फोटो ऑक्सीकरण प्रक्रिया प्रकृति जीवन कारण क्लोज़ किया क्लोरीन";
    expect(findFlags(ordinary.split(" "), [], glossary)).toEqual([]);
  });
});

describe("X को Y से बदलो", () => {
  it("parses the replace command in its forms", () => {
    expect(parseReplace("भोजन को खाना से बदलो")).toEqual({ x: "भोजन", y: "खाना", exact: true });
    expect(parseReplace("कार्बन डाइऑक्साइड को ऑक्सीजन से बदलो।")).toEqual({ x: "कार्बन डाइऑक्साइड", y: "ऑक्सीजन", exact: true });
    expect(parseReplace("होता को नहीं होता से बदल दो")).toEqual({ x: "होता", y: "नहीं होता", exact: true });
    expect(parseReplace("1875 की जगह 1857 लिखो")).toEqual({ x: "1875", y: "1857", exact: true });
    expect(parseReplace("replace photosinthesis with photosynthesis")).toEqual({ x: "photosinthesis", y: "photosynthesis", exact: true });
  });

  it("a misheard बदलो still makes it a replace command, to be confirmed", () => {
    expect(parseReplace("हाथी को घोड़े से बाद")).toEqual({ x: "हाथी", y: "घोड़े", exact: false }); // heard on-device on 9 Dec
    for (const v of ["बदल", "बदला", "बदले", "बदली", "badlo"]) expect(parseReplace(`भोजन को खाने से ${v}`)?.exact, v).toBe(false);
    expect(parseReplace("पौधे को सूरज से बाद में")).toBeNull(); // more words after: not the command
    expect(parseReplace("पौधे को सूरज से रोशनी")).toBeNull();
  });

  it("is not a replace command otherwise", () => {
    for (const t of ["भोजन को खाना से मत बदलो", "पत्ते सूरज से भोजन बनाते हैं", "इसे हटाओ", "को से बदलो", "a b c d e f g को y से बदलो"]) {
      expect(parseReplace(t), t).toBeNull();
    }
  });
});


describe("Setup refilled after a test", () => {
  it("the paper reads back as the same questions", () => {
    for (const paper of [
      "1. प्रकाश संश्लेषण क्या है?\n2. 1857 के विद्रोह के दो कारण लिखिए।\n3. GDP से आप क्या समझते हैं?",
      "प्रश्न संख्या 1: पहला सवाल। प्रश्न संख्या 2: दूसरा सवाल।",
      "1. 2 + 2 कितना होता है?\n2. प्रश्न 1 का उत्तर दोबारा लिखिए।\n3) 1947 में क्या हुआ?",
    ]) {
      const qs = parseQuestions(paper);
      expect(parseQuestions(questionsToPaper(qs))).toEqual(qs);
    }
  });

  it("the key terms read back as the same terms", () => {
    const terms = parseGlossary("GDP=जीडीपी\nphotosynthesis=फोटोसिंथेसिस; chlorophyll = क्लोरोफिल");
    expect(parseGlossary(glossaryToText(terms))).toEqual(terms);
  });
});

describe("more natural phrasings", () => {
  it("run the right command, with the line number from पहली / दूसरी / तीसरी", () => {
    const cases: [string, string, number?][] = [
      ["पहली लाइन सुनाओ", "readLine", 1],
      ["दूसरी लाइन सुनाओ", "readLine", 2],
      ["तीसरी लाइन पढ़ो", "readLine", 3],
      ["पहली लाइन हटाओ", "deleteLine", 1],
      ["दूसरी लाइन हटा दो", "deleteLine", 2],
      ["तीसरी लाइन हटाओ", "deleteLine", 3],
      ["इसको हटा दो", "delete"],
      ["इसे हटा दो", "delete"],
      ["दोबारा सुनाओ", "repeat"],
      ["आगे वाला प्रश्न", "next"],
      ["पीछे वाला प्रश्न", "prev"],
      ["आगे वाला सवाल", "next"],
    ];
    for (const [heard, id, n] of cases) {
      const m = matchCommand(heard);
      expect([m.id, m.decision, m.n], heard).toEqual([id, "run", n]);
    }
  });

  it("the old phrasings still mean the same", () => {
    expect([matchCommand("लाइन 2 हटाओ").id, matchCommand("लाइन 2 हटाओ").n]).toEqual(["deleteLine", 2]);
    expect(matchCommand("इसे हटाओ").id).toBe("delete");
    expect(matchCommand("दोहराओ").id).toBe("repeat");
    expect(matchCommand("प्रश्न दोबारा पढ़ो").id).toBe("repeatQuestion");
    expect(matchCommand("अगला प्रश्न").id).toBe("next");
  });

  it("negated, they never delete", () => {
    for (const heard of ["दूसरी लाइन मत हटाओ", "इसको मत हटा दो"]) expect(matchCommand(heard).id, heard).toBeNull();
    // "नहीं" alone is the "no" answer, so this one reads as a no: still nothing is deleted.
    expect(matchCommand("इसको नहीं हटाना").id).toBe("no");
  });

  it("ordinary answer sentences with these words are written, not taken as commands", () => {
    for (const heard of [
      "पहली लाइन में कवि प्रकृति की सुंदरता का वर्णन करता है",
      "दूसरी लाइन से पता चलता है कि किसान बहुत गरीब था",
      "कविता की तीसरी लाइन में बारिश का ज़िक्र है",
      "मैंने पहली लाइन में परिभाषा लिखी है और दूसरी में उदाहरण",
      "सरकार ने बाज़ार से रुकावटें हटा दीं ताकि व्यापार बढ़े",
      "पेड़ों को हटा देने से मिट्टी का कटाव बढ़ता है",
      "शिक्षक ने कहानी दोबारा सुनाई तो सबको समझ आ गई",
      "आगे वाले डिब्बे में बैठे लोग स्टेशन पर उतर गए",
      "पीछे वाले घर में एक बूढ़ी औरत रहती थी जो कहानियाँ सुनाती थी",
      "दूसरा कारण चर्बी वाले कारतूस थे",
      "पहला विश्व युद्ध 1914 में शुरू हुआ",
    ]) {
      expect(looksLikeCommand(heard), heard).toBeNull();
    }
  });

  it("the teacher's list shows the ordinal phrasing as दूसरी, not दो (two)", () => {
    expect(commandPhrases("readLine")).toContain("दूसरी लाइन सुनाओ");
    expect(commandPhrases("deleteLine")).toContain("दूसरी लाइन हटाओ");
    expect(commandPhrases("readLine").some((p) => p.startsWith("दो लाइन"))).toBe(false);
  });
});
