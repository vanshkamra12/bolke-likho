// Voice command recognition: fuzzy matching of what she said against the
// command phrases. Tolerant of accents and short filler words; a half-clear match is confirmed before it runs.
import { extractNumber, normalizeForMatch, parseNumberToken, similarity } from "./text";

export type CommandId =
  | "start"
  | "readQuestion" // needs a number
  | "repeatQuestion"
  | "next"
  | "prev"
  | "lastLine"
  | "fullAnswer"
  | "delete"
  | "undo"
  | "checkWords"
  | "time"
  | "repeat"
  | "help"
  | "submit"
  | "readLine" // needs a number
  | "deleteLine" // needs a number
  | "whereAmI"
  | "faster"
  | "slower"
  | "replace" // "X को Y से बदलो": parsed by parseReplace, not by fuzzy matching
  | "yes"
  | "no";

/** Hindi first, then English and English-in-Devanagari variants. "#" = a number. */
export const COMMANDS: Record<CommandId, string[]> = {
  start: ["परीक्षा शुरू करो", "परीक्षा शुरू", "शुरू करो", "start exam", "start", "स्टार्ट"],
  readQuestion: ["प्रश्न # पढ़ो", "सवाल # पढ़ो", "प्रश्न #", "सवाल #", "question #", "read question #", "क्वेश्चन #", "क्वेश्चन # पढ़ो",
    // common regional pronunciations of प्रश्न
    "परसन # पढ़ो", "प्रसन # पढ़ो", "परस्न # पढ़ो"],
  repeatQuestion: ["प्रश्न दोबारा पढ़ो", "प्रश्न फिर से पढ़ो", "सवाल दोबारा पढ़ो", "repeat question", "प्रश्न पढ़ो"],
  next: ["अगला प्रश्न", "अगला सवाल", "अगला प्रश्न पढ़ो", "अगला सवाल पढ़ो", "next question", "नेक्स्ट क्वेश्चन", "next", "आगे वाला प्रश्न", "आगे वाला सवाल",
    "अगले प्रश्न पर जाओ", "अगले सवाल पर जाओ", "अगला", "आगे", "नेक्स्ट"],
  prev: ["पिछला प्रश्न", "पिछला सवाल", "पिछला प्रश्न पढ़ो", "पिछला सवाल पढ़ो", "previous question", "प्रीवियस क्वेश्चन", "पीछे वाला प्रश्न", "पीछे वाला सवाल",
    "पिछले प्रश्न पर जाओ", "पिछले सवाल पर जाओ", "पिछला", "पीछे", "previous", "प्रीवियस", "go back"],
  lastLine: ["आखिरी लाइन सुनाओ", "आखिरी लाइन", "last line", "लास्ट लाइन", "लास्ट लाइन सुनाओ"],
  fullAnswer: ["पूरा उत्तर सुनाओ", "पूरा जवाब सुनाओ", "उत्तर सुनाओ", "उत्तर पढ़ो", "read answer", "full answer"],
  delete: ["इसे हटाओ", "हटाओ", "delete", "डिलीट", "डिलीट करो", "ise hatao", "hatao", "मिटाओ", "मिटा दो", "इसको हटा दो", "इसे हटा दो", "इसको हटाओ",
    // "delete" deletes the last line, so "the last line" is the same command.
    "आखिरी लाइन हटाओ", "आखिरी लाइन हटा दो", "आखिरी लाइन मिटाओ", "लास्ट लाइन हटाओ", "लास्ट लाइन डिलीट करो",
    "delete last line", "delete the last line", "last line delete"],
  undo: ["वापस लाओ", "undo", "अनडू", "wapas lao", "vapas lao"],
  checkWords: ["शब्द जाँचो", "शब्द चेक करो", "check words", "चेक वर्ड्स"],
  time: ["कितना समय बचा है", "समय कितना बचा है", "कितना टाइम बचा है", "time left", "टाइम", "समय बताओ", "टाइम बताओ", "how much time is left"],
  repeat: ["दोहराओ", "फिर से बोलो", "repeat", "रिपीट", "दोबारा सुनाओ", "फिर से", "दोबारा", "दोबारा बोलो", "दोबारा बोलिए", "फिर से बोलिए"],
  help: ["मदद", "मदद करो", "help", "हेल्प"],
  submit: ["उत्तर जमा करो", "जमा करो", "submit", "सबमिट", "सबमिट करो"],
  // Chrome's hi-IN recogniser often writes "लाइन 1 सुनाओ / हटाओ" in English letters,
  // and has been heard to turn हटाओ into "attack" ("Line one attack").
  // "#" before लाइन is an ordinal: "पहली / दूसरी / तीसरी लाइन सुनाओ" (text.ts reads them as 1, 2, 3).
  readLine: ["लाइन # सुनाओ", "लाइन # पढ़ो", "पंक्ति # सुनाओ", "पंक्ति # पढ़ो", "line # सुनाओ", "read line #",
    "line # sunao", "line # suno", "line # padho", "line # read",
    "# लाइन सुनाओ", "# लाइन पढ़ो", "# पंक्ति सुनाओ"],
  deleteLine: ["लाइन # हटाओ", "पंक्ति # हटाओ", "line # हटाओ", "लाइन # डिलीट करो", "delete line #",
    "line # hatao", "line # delete", "line # attack", "लाइन # अटैक", "लाइन # मिटाओ", "लाइन # मिटा दो", "पंक्ति # मिटाओ",
    "# लाइन हटाओ", "# लाइन हटा दो", "# पंक्ति हटाओ", "# लाइन मिटाओ"],
  whereAmI: ["मैं कहाँ हूँ", "कहाँ हूँ", "मैं कहाँ पर हूँ", "where am i", "मैं किस प्रश्न पर हूँ", "मैं कौन से प्रश्न पर हूँ"],
  faster: ["तेज़ बोलो", "थोड़ा तेज़ बोलो", "जल्दी बोलो", "speak faster", "faster", "स्पीड बढ़ाओ"],
  slower: ["धीरे बोलो", "थोड़ा धीरे बोलो", "धीरे धीरे बोलो", "speak slower", "slower", "स्पीड कम करो"],
  replace: [],
  yes: ["हाँ", "हा", "हाँ जी", "जी हाँ", "हाँ जमा करो", "yes", "यस", "haan", "han", "सही", "सही है", "ठीक है"],
  no: ["नहीं", "नही", "ना", "नहीं जी", "no", "नो", "nahi", "nahin", "गलत"],
};

/**
 * A match at or above RUN_AT runs at once; between ASK_AT and RUN_AT the app
 * reads the command back and asks "हाँ या नहीं" first, so a half-heard phrase
 * cannot run the wrong command.
 */
const RUN_AT = 0.85;
const ASK_AT = 0.6;

export interface CommandMatch {
  id: CommandId | null;
  n?: number; // question number, if any
  replace?: { x: string; y: string; exact?: boolean }; // for "replace"
  score: number;
  decision: "run" | "confirm" | "unknown";
  heard: string;
  canonical?: string; // Hindi phrase to read back when confirming
  ask?: string; // the whole question to ask instead of "क्या आपने कहा: …?"
}

/**
 * One-word phrasings that are also ordinary words in an answer: they run only when said
 * on their own, never with the "short filler" allowance ("आगे लिखो" is not "next").
 */
const ALONE_ONLY = new Set(["आगे", "पीछे", "अगला", "पिछला", "फिर से", "दोबारा"].map(normalizeForMatch));

const NORMALISED: { id: CommandId; variant: string; hasNum: boolean; alone: boolean }[] = [];
for (const [id, variants] of Object.entries(COMMANDS) as [CommandId, string[]][]) {
  for (const v of variants) {
    const variant = normalizeForMatch(v);
    NORMALISED.push({ id, variant, hasNum: v.includes("#"), alone: ALONE_ONLY.has(variant) });
  }
}

/**
 * Words that turn a command into its opposite: "मत हटाओ" (don't delete) must never
 * run "हटाओ", nor even be offered as "did you say हटाओ?".
 */
const NEGATIONS = new Set(["मत", "नहीं", "ना", "न", "mat", "not", "dont", "don", "never"].map(normalizeForMatch));
/**
 * "लाइन थ्री हटाओ" with the number not understood must not match plain "हटाओ" as a
 * filler phrase, which would delete the last line instead of line 3.
 */
const LINE_WORDS = new Set(["लाइन", "पंक्ति", "line"].map(normalizeForMatch));
/**
 * "आखिरी लाइन हटाओ" holds every word of "आखिरी लाइन" (read it): with a delete word in
 * what she said, only a command that deletes may match.
 */
const DELETE_WORDS = new Set(["हटाओ", "हटा", "मिटाओ", "मिटा", "delete", "डिलीट", "hatao", "attack", "अटैक"].map(normalizeForMatch));

/**
 * "प्रश्न 2 हटाओ": there is no command that deletes a question. It never runs; the app
 * asks whether she wants to delete a line ("हाँ" deletes line 2, or the last line).
 */
const QUESTION_WORDS = new Set(["प्रश्न", "सवाल", "question", "क्वेश्चन", "परसन", "प्रसन"].map(normalizeForMatch));

/** "प्रश्न N हटाओ" (or "प्रश्न हटाओ"): ask, never run. Null if the words are not that. */
function deleteQuestion(heard: string, heardNorm: string, n: number | null): CommandMatch | null {
  const tokens = heardNorm.split(" ");
  // A short request only: a sentence of her answer may hold both words.
  if (tokens.length > 5) return null;
  if (!tokens.some((t) => QUESTION_WORDS.has(t)) || !tokens.some((t) => DELETE_WORDS.has(t))) return null;
  if (tokens.some((t) => NEGATIONS.has(t) || LINE_WORDS.has(t))) return null;
  const line = n === null ? "" : ` ${n}`;
  return {
    id: n === null ? "delete" : "deleteLine",
    n: n ?? undefined,
    score: ASK_AT,
    decision: "confirm",
    heard,
    canonical: n === null ? COMMANDS.delete[0] : `लाइन ${n} हटाओ`,
    ask: `क्या आप लाइन${line} हटाना चाहती हैं? हाँ या नहीं।`,
  };
}

/** Similarity of heard text to one normalised variant, 0..1. */
function score(heardNorm: string, heardWithHash: string, variant: string, hasNum: boolean, alone = false): number {
  const target = hasNum ? heardWithHash : heardNorm;
  const tTokens = target.split(" ");
  const vTokens = variant.split(" ");
  // A negation the command itself does not contain ("नहीं" is the "no" command).
  if (tTokens.some((t) => NEGATIONS.has(t) && !vTokens.includes(t))) return 0;
  // She said to delete: never read, move or anything else instead.
  if (tTokens.some((t) => DELETE_WORDS.has(t)) && !vTokens.some((t) => DELETE_WORDS.has(t))) return 0;
  let s = similarity(target, variant);
  // Allow a short filler around the command ("अब प्रश्न दो पढ़ो", "please submit").
  const namesALine = tTokens.some((t) => LINE_WORDS.has(t) && !vTokens.includes(t));
  if (!alone && !namesALine && vTokens.every((t) => tTokens.includes(t)) && tTokens.length <= vTokens.length + 2) {
    s = Math.max(s, 0.9);
  }
  return s;
}

/**
 * Match heard text to a command.
 * `only` restricts the candidates (e.g. only yes/no while a question is pending).
 */
export function matchCommand(heard: string, only?: CommandId[]): CommandMatch {
  const heardNorm = normalizeForMatch(heard);
  if (!heardNorm) return { id: null, score: 0, decision: "unknown", heard };
  const { n, rest } = extractNumber(heard);
  if (!only) {
    const askFirst = deleteQuestion(heard, heardNorm, n);
    if (askFirst) return askFirst;
  }

  let best: { id: CommandId; s: number; variant: string; hasNum: boolean } | null = null;
  for (const c of NORMALISED) {
    if (only && !only.includes(c.id)) continue;
    if (c.hasNum && n === null) continue;
    const s = score(heardNorm, rest, c.variant, c.hasNum, c.alone);
    if (!best || s > best.s) best = { id: c.id, s, variant: c.variant, hasNum: c.hasNum };
  }
  if (!best) return { id: null, score: 0, decision: "unknown", heard };

  const decision = best.s >= RUN_AT ? "run" : best.s >= ASK_AT ? "confirm" : "unknown";
  const canonical = COMMANDS[best.id][0].replace("#", String(n ?? ""));
  return {
    id: decision === "unknown" ? null : best.id,
    n: best.hasNum ? (n ?? undefined) : undefined,
    score: Number(best.s.toFixed(3)),
    decision,
    heard,
    canonical,
  };
}

/** Classify a yes/no reply. Unclear replies return null. */
export function yesNo(heard: string): boolean | null {
  const m = matchCommand(heard, ["yes", "no"]);
  if (m.decision !== "run") return null;
  return m.id === "yes";
}

/**
 * A dictation that is really a command (she pressed Space instead of Enter): the
 * whole result matches a command as surely as a command would run. The app then
 * asks "क्या यह आदेश था?" instead of writing it.
 */
export function looksLikeCommand(text: string): CommandMatch | null {
  const m = matchCommand(text);
  if (!m.id || m.id === "yes" || m.id === "no") return null;
  return m.decision === "run" || m.ask ? m : null;
}

const NUMBER_FILLERS = new Set(["नंबर", "number", "no"].map(normalizeForMatch));
/** Little words Chrome adds after the number ("लाइन वन है"). */
const TRAILING_FILLERS = new Set(["है", "हैं", "हो", "ना", "जी"].map(normalizeForMatch));

/**
 * A dictation that is only "लाइन 1" / "line one", perhaps with a trailing filler
 * ("लाइन वन है"): Chrome often keeps just that much of "लाइन 1 हटाओ".
 * Returns the number, or null.
 */
export function bareLineNumber(text: string): number | null {
  const tokens = normalizeForMatch(text)
    .split(" ")
    .filter((t) => t && !NUMBER_FILLERS.has(t));
  while (tokens.length > 2 && TRAILING_FILLERS.has(tokens[tokens.length - 1])) tokens.pop();
  if (tokens.length !== 2 || !LINE_WORDS.has(tokens[0])) return null;
  return parseNumberToken(tokens[1]);
}

const YES_NO_VARIANTS = [
  ...COMMANDS.yes.map((v) => ({ v: normalizeForMatch(v), yes: true })),
  ...COMMANDS.no.map((v) => ({ v: normalizeForMatch(v), yes: false })),
];

/**
 * A dictation that is nothing but a yes or a no ("हां", "नहीं", "yes"), with accent
 * and spelling variants. Unlike yesNo(), no extra words are allowed, so an answer
 * such as "नहीं होता" is still written as an answer.
 */
export function onlyYesNo(heard: string): boolean | null {
  const h = normalizeForMatch(heard);
  if (!h) return null;
  let best = { s: 0, yes: false };
  for (const { v, yes } of YES_NO_VARIANTS) {
    const s = similarity(h, v);
    if (s > best.s) best = { s, yes };
  }
  return best.s >= RUN_AT ? best.yes : null;
}

/** "Leave this word": said while the app waits for a doubtful word to be re-said. */
const SKIP_WORD = ["skip", "स्किप", "छोड़ दो", "छोड़ो", "छोड़ दीजिए", "रहने दो", "जाने दो", "इसे छोड़ दो", "skip it", "leave it"].map(normalizeForMatch);

/** "skip" / "छोड़ दो": she wants to leave the doubtful word, not write these words as it. */
export function skipsWord(heard: string): boolean {
  const h = normalizeForMatch(heard);
  return Boolean(h) && SKIP_WORD.some((v) => similarity(h, v) >= RUN_AT);
}

/** Words Chrome has written for बदलो (and close forms of it). */
const NEAR_BADLO = new Set(["बाद", "बदल", "बदला", "बदले", "बदली", "बदलों", "बदलू", "बदलूं", "बादलो", "badlo", "badal", "badla"].map(normalizeForMatch));

/**
 * "X को Y से बदलो" (also "X की जगह Y लिखो", "replace X with Y"): replace X with Y
 * in her answer. X is at most 6 words.
 */
export function parseReplace(heard: string): { x: string; y: string; exact: boolean } | null {
  const text = heard.trim().replace(/[।.!?]+$/, "").trim();
  if (!text) return null;
  // "X को Y से <a word close to बदलो>": Chrome has written बदलो as "बाद" (on-device)
  // and similar. Not exact, so the app asks "क्या आपने कहा: X को Y से बदलो?" first.
  const near = text.match(/^(.+?)\s+को\s+(.+)\s+से\s+(\S+)$/);
  if (near && NEAR_BADLO.has(normalizeForMatch(near[3])) && near[1].split(/\s+/).length <= 6) {
    return { x: near[1].trim(), y: near[2].trim(), exact: false };
  }
  const patterns = [
    /^(.+?)\s+को\s+(.+)\s+से\s+(?:बदलो|बदलें|बदल दो|बदल दीजिए|बदलिए|बदल दें)$/,
    /^(.+?)\s+की\s+जगह\s+(.+?)\s+(?:लिखो|लिखें|लिख दो|लिखिए|कर दो)$/,
    /^replace\s+(.+?)\s+with\s+(.+)$/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (!m) continue;
    const x = m[1].trim();
    const y = m[2].trim();
    // ("… से मत बदलो" never matches: the verb must follow "से" directly.)
    if (!x || !y || x.split(/\s+/).length > 6) return null;
    return { x, y, exact: true };
  }
  return null;
}

export const HELP_TEXT =
  "उत्तर लिखवाने के लिए स्पेस दबाइए, बीप के बाद बोलिए, रोकने के लिए फिर स्पेस दबाइए। आदेश के लिए एंटर दबाकर बोलिए। बोलना रुकते ही आदेश अपने आप पूरा हो जाता है। " +
  "एफ़ टू दबाने पर: आप कहाँ हैं। कोई और बटन दबाने पर आवाज़ रुक जाती है। " +
  "आदेश हैं: प्रश्न दो पढ़ो। अगला प्रश्न। पूरा उत्तर सुनाओ। लाइन दो सुनाओ। लाइन दो हटाओ। इसे हटाओ। वापस लाओ। कितना समय बचा है। उत्तर जमा करो। " +
  "बाकी आदेश शिक्षक Setup पेज पर देख सकते हैं।";

/** Every command, grouped for the teacher's "All voice commands" list on Setup. */
export const COMMAND_GROUPS: { title: string; ids: CommandId[] }[] = [
  { title: "प्रश्न", ids: ["start", "readQuestion", "repeatQuestion", "next", "prev", "whereAmI"] },
  { title: "सुनना", ids: ["lastLine", "fullAnswer", "readLine"] },
  { title: "बदलना", ids: ["delete", "deleteLine", "undo", "replace", "checkWords"] },
  { title: "समय और मदद", ids: ["time", "help", "repeat", "faster", "slower"] },
  { title: "जमा करना", ids: ["submit", "yes", "no"] },
];

/**
 * The Hindi (Devanagari) phrases for a command, straight from COMMANDS, with "#"
 * shown as "दो". The first is the one the app reads back.
 */
export function commandPhrases(id: CommandId): string[] {
  if (id === "replace") return ["पौधे को पेड़ से बदलो", "पौधे की जगह पेड़ लिखो"]; // parsed by parseReplace
  // "# लाइन …" is an ordinal phrasing: shown as "दूसरी लाइन …", not "दो लाइन …" (two lines).
  return COMMANDS[id].filter((v) => /[\u0900-\u097F]/.test(v)).map((v) => (v.startsWith("#") ? v.replace("#", "दूसरी") : v.replace("#", "दो")));
}
