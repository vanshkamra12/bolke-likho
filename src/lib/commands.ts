// Voice command recognition: fuzzy matching of what she said against the
// command phrases. Tolerant of accents and short filler words; a half-clear match is confirmed before it runs.
import { extractNumber, normalizeForMatch, similarity } from "./text";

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
  | "yes"
  | "no";

/** Hindi first, then English and English-in-Devanagari variants. "#" = a number. */
export const COMMANDS: Record<CommandId, string[]> = {
  start: ["परीक्षा शुरू करो", "परीक्षा शुरू", "शुरू करो", "start exam", "start", "स्टार्ट"],
  readQuestion: ["प्रश्न # पढ़ो", "सवाल # पढ़ो", "प्रश्न #", "सवाल #", "question #", "read question #", "क्वेश्चन #", "क्वेश्चन # पढ़ो",
    // common regional pronunciations of प्रश्न
    "परसन # पढ़ो", "प्रसन # पढ़ो", "परस्न # पढ़ो"],
  repeatQuestion: ["प्रश्न दोबारा पढ़ो", "प्रश्न फिर से पढ़ो", "सवाल दोबारा पढ़ो", "repeat question", "प्रश्न पढ़ो"],
  next: ["अगला प्रश्न", "अगला सवाल", "next question", "नेक्स्ट क्वेश्चन", "next"],
  prev: ["पिछला प्रश्न", "पिछला सवाल", "previous question", "प्रीवियस क्वेश्चन"],
  lastLine: ["आखिरी लाइन सुनाओ", "आखिरी लाइन", "last line", "लास्ट लाइन", "लास्ट लाइन सुनाओ"],
  fullAnswer: ["पूरा उत्तर सुनाओ", "पूरा जवाब सुनाओ", "उत्तर सुनाओ", "read answer", "full answer"],
  delete: ["इसे हटाओ", "हटाओ", "delete", "डिलीट", "डिलीट करो"],
  undo: ["वापस लाओ", "undo", "अनडू"],
  checkWords: ["शब्द जाँचो", "शब्द चेक करो", "check words", "चेक वर्ड्स"],
  time: ["कितना समय बचा है", "समय कितना बचा है", "कितना टाइम बचा है", "time left", "टाइम"],
  repeat: ["दोहराओ", "फिर से बोलो", "repeat", "रिपीट"],
  help: ["मदद", "help", "हेल्प"],
  submit: ["उत्तर जमा करो", "जमा करो", "submit", "सबमिट", "सबमिट करो"],
  yes: ["हाँ", "हाँ जी", "जी हाँ", "हाँ जमा करो", "yes", "यस", "सही", "सही है", "ठीक है"],
  no: ["नहीं", "ना", "नहीं जी", "no", "नो", "गलत"],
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
  score: number;
  decision: "run" | "confirm" | "unknown";
  heard: string;
  canonical?: string; // Hindi phrase to read back when confirming
}

const NORMALISED: { id: CommandId; variant: string; hasNum: boolean }[] = [];
for (const [id, variants] of Object.entries(COMMANDS) as [CommandId, string[]][]) {
  for (const v of variants) {
    NORMALISED.push({ id, variant: normalizeForMatch(v), hasNum: v.includes("#") });
  }
}

/**
 * Words that turn a command into its opposite: "मत हटाओ" (don't delete) must never
 * run "हटाओ", nor even be offered as "did you say हटाओ?".
 */
const NEGATIONS = new Set(["मत", "नहीं", "ना", "न", "mat", "not", "dont", "don", "never"].map(normalizeForMatch));

/** Similarity of heard text to one normalised variant, 0..1. */
function score(heardNorm: string, heardWithHash: string, variant: string, hasNum: boolean): number {
  const target = hasNum ? heardWithHash : heardNorm;
  const tTokens = target.split(" ");
  const vTokens = variant.split(" ");
  // A negation the command itself does not contain ("नहीं" is the "no" command).
  if (tTokens.some((t) => NEGATIONS.has(t) && !vTokens.includes(t))) return 0;
  let s = similarity(target, variant);
  // Allow a short filler around the command ("अब प्रश्न दो पढ़ो", "please submit").
  if (vTokens.every((t) => tTokens.includes(t)) && tTokens.length <= vTokens.length + 2) {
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

  let best: { id: CommandId; s: number; variant: string } | null = null;
  for (const c of NORMALISED) {
    if (only && !only.includes(c.id)) continue;
    if (c.hasNum && n === null) continue;
    const s = score(heardNorm, rest, c.variant, c.hasNum);
    if (!best || s > best.s) best = { id: c.id, s, variant: c.variant };
  }
  if (!best) return { id: null, score: 0, decision: "unknown", heard };

  const decision = best.s >= RUN_AT ? "run" : best.s >= ASK_AT ? "confirm" : "unknown";
  const canonical = COMMANDS[best.id][0].replace("#", String(n ?? ""));
  return {
    id: decision === "unknown" ? null : best.id,
    n: best.id === "readQuestion" ? (n ?? undefined) : undefined,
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

/** True if dictated answer text is really just a command (e.g. she held the wrong key). */
export function looksLikeCommand(text: string): CommandMatch | null {
  const m = matchCommand(text);
  if (!m.id || m.id === "yes" || m.id === "no") return null;
  return m.score >= 0.95 ? m : null;
}

export const HELP_TEXT =
  "उत्तर बोलने के लिए स्पेस दबाए रखें। आदेश के लिए कंट्रोल दबाए रखें। " +
  "आदेश हैं: प्रश्न दो पढ़ो। प्रश्न दोबारा पढ़ो। अगला प्रश्न। पिछला प्रश्न। आखिरी लाइन सुनाओ। पूरा उत्तर सुनाओ। " +
  "इसे हटाओ। वापस लाओ। शब्द जाँचो। कितना समय बचा है। दोहराओ। उत्तर जमा करो।";
