// Text helpers for Hindi + English mixed speech.
// Everything here is pure (no browser APIs) so it can be unit tested.

const DEVANAGARI_DIGITS = "०१२३४५६७८९";

/** Convert Devanagari digits to ASCII digits. */
export function asciiDigits(s: string): string {
  return s.replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
}

/**
 * Normalise text for COMMAND MATCHING ONLY (never applied to answers).
 * Removes punctuation, nukta, merges sounds that regional accents swap.
 */
export function normalizeForMatch(input: string): string {
  // NFD splits precomposed nukta letters (U+0958–095F, which some keyboards
  // type) into letter + nukta, so the nukta rule below catches both forms.
  let s = asciiDigits(input.normalize("NFD").toLowerCase());
  s = s.replace(/[।॥,.!?;:"'`()\-–—]/g, " ");
  s = s.replace(/़/g, ""); // nukta: ज़ -> ज, ड़ -> ड
  s = s.replace(/ँ/g, "ं"); // chandrabindu -> anusvara (हाँ == हां)
  s = s.replace(/ण/g, "न").replace(/[शष]/g, "स").replace(/व/g, "ब");
  s = s.replace(/ऋ/g, "रि");
  return s.replace(/\s+/g, " ").trim();
}

/** Levenshtein distance between two strings (by code unit). */
export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Similarity in 0..1: 1 − edits ÷ longer length. */
export function similarity(a: string, b: string): number {
  const max = Math.max(a.length, b.length);
  if (max === 0) return 1;
  return 1 - editDistance(a, b) / max;
}

const NUMBER_WORDS: Record<string, number> = {
  // Hindi (normalised forms are also checked below)
  एक: 1, दो: 2, तीन: 3, चार: 4, पांच: 5, पाँच: 5, छह: 6, छः: 6, छे: 6, सात: 7,
  आठ: 8, नौ: 9, दस: 10, ग्यारह: 11, बारह: 12, तेरह: 13, चौदह: 14, पंद्रह: 15,
  सोलह: 16, सत्रह: 17, अठारह: 18, उन्नीस: 19, बीस: 20,
  // English, and English as Devanagari (Chrome's hi-IN recogniser writes either)
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
  sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  वन: 1, टू: 2, थ्री: 3, थ्रि: 3, फोर: 4, फॉर: 4, फाइव: 5, सिक्स: 6, सेवन: 7, सेविन: 7,
  एट: 8, एइट: 8, ऐट: 8, नाइन: 9, टेन: 10, इलेवन: 11, ट्वेल्व: 12, थर्टीन: 13,
  फोर्टीन: 14, फिफ्टीन: 15, सिक्सटीन: 16, सेवनटीन: 17, एटीन: 18, नाइनटीन: 19, ट्वेंटी: 20,
  first: 1, second: 2, third: 3, पहला: 1, दूसरा: 2, तीसरा: 3, चौथा: 4,
  पहली: 1, दूसरी: 2, तीसरी: 3, चौथी: 4, पहले: 1, दूसरे: 2, तीसरे: 3, पाँचवाँ: 5, पांचवां: 5,
};

const NORMALISED_NUMBER_WORDS: Record<string, number> = Object.fromEntries(
  Object.entries(NUMBER_WORDS).map(([k, v]) => [normalizeForMatch(k), v]),
);

/** Parse one token as a number 1..99, or null. */
export function parseNumberToken(token: string): number | null {
  const t = asciiDigits(token.trim());
  if (/^\d{1,2}$/.test(t)) return Number(t);
  const n = normalizeForMatch(t);
  return NORMALISED_NUMBER_WORDS[n] ?? null;
}

/**
 * Pull the first number out of a phrase.
 * Returns the number and the phrase with that token replaced by "#".
 */
export function extractNumber(phrase: string): { n: number | null; rest: string } {
  const tokens = normalizeForMatch(phrase).split(" ");
  for (let i = 0; i < tokens.length; i++) {
    const n = parseNumberToken(tokens[i]);
    if (n !== null) {
      const rest = [...tokens.slice(0, i), "#", ...tokens.slice(i + 1)].join(" ");
      return { n, rest };
    }
  }
  return { n: null, rest: tokens.join(" ") };
}

const DIGIT_NAMES = ["शून्य", "एक", "दो", "तीन", "चार", "पाँच", "छह", "सात", "आठ", "नौ"];

/** "1857" -> "एक आठ पाँच सात" so numbers are read back digit by digit. */
export function digitsToHindiWords(word: string): string {
  return asciiDigits(word).replace(/\d/g, (d) => ` ${DIGIT_NAMES[Number(d)]} `).replace(/\s+/g, " ").trim();
}

const N = (s: string) => normalizeForMatch(s);
const FULL_STOP = new Set([N("पूर्ण"), N("पूर्न"), N("पुर्ण")]);
const VIRAM = N("विराम");
const COMMA = new Set([N("कॉमा"), N("कोमा"), "comma", N("अल्पविराम")]);
const NEW_WORDS = new Set([N("नया"), "new"]);
const PARA_WORDS = new Set([N("पैरा"), "para", "paragraph", N("पैराग्राफ")]);
const QUESTION = N("प्रश्नवाचक");
const MARK_WORDS = new Set([N("चिह्न"), N("चिन्ह")]); // both spellings are common

/**
 * Convert spoken punctuation words in dictation into marks.
 * This is the ONLY change ever made to answer text, so every mark needs a
 * two-word phrase where a single word could be part of an answer
 * ("प्रश्नवाचक सर्वनाम" is a grammar term, "प्रश्नवाचक चिह्न" is "?").
 */
export function applySpokenPunctuation(text: string): string[] {
  const words = text.trim().split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = N(words[i]);
    const next = words[i + 1] ? N(words[i + 1]) : "";
    if ((FULL_STOP.has(w) && next === VIRAM) || (w === "full" && next === "stop")) {
      attachMark(out, "।");
      i++;
    } else if (COMMA.has(w)) {
      attachMark(out, ",");
    } else if (NEW_WORDS.has(w) && PARA_WORDS.has(next)) {
      out.push("\n");
      i++;
    } else if ((w === QUESTION && MARK_WORDS.has(next)) || (w === "question" && next === "mark")) {
      attachMark(out, "?");
      i++;
    } else {
      out.push(words[i]);
    }
  }
  return out;
}

/** Glue a mark to the previous word ("हैं" + "।" -> "हैं।"), never onto a paragraph break. */
function attachMark(out: string[], mark: string) {
  if (out.length && out[out.length - 1] !== "\n") out[out.length - 1] += mark;
  else out.push(mark);
}

/** Join segment words into display text, keeping paragraph breaks. */
export function wordsToText(words: string[]): string {
  return words.join(" ").replace(/ ?\n ?/g, "\n").trim();
}

/** Strip trailing punctuation from a word for comparisons. */
export function bareWord(w: string): string {
  return w.replace(/[।,?.!]+$/g, "");
}

export const hasLatin = (w: string) => /[a-zA-Z]/.test(w);
export const hasDigit = (w: string) => /[0-9०-९]/.test(w);

const LETTER_NAMES: Record<string, string> = {
  ए: "a", बी: "b", सी: "c", डी: "d", ई: "e", एफ: "f", जी: "g", एच: "h", आई: "i",
  जे: "j", के: "k", एल: "l", एम: "m", एन: "n", ओ: "o", पी: "p", क्यू: "q",
  आर: "r", एस: "s", टी: "t", यू: "u", वी: "v", डब्लू: "w", डब्ल्यू: "w",
  एक्स: "x", वाई: "y", जेड: "z", ज़ेड: "z", ज़ी: "z",
};
const NORMALISED_LETTERS: Record<string, string> = Object.fromEntries(
  Object.entries(LETTER_NAMES)
    .filter(([k]) => k !== "वी") // वी would normalise to बी (b); matched raw instead
    .map(([k, v]) => [normalizeForMatch(k), v]),
);

/**
 * Turn spelled letters into a word, for re-saying a doubtful word letter by letter.
 * "c h l o r o" -> "chloro"; "सी एच एल" -> "chl". Returns null if not a spelling.
 */
export function lettersToWord(text: string): string | null {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length < 2) return null;
  let out = "";
  for (const t of tokens) {
    const letter = /^[a-zA-Z]$/.test(t)
      ? t.toLowerCase()
      : (LETTER_NAMES[t] ?? NORMALISED_LETTERS[normalizeForMatch(t)]);
    if (!letter) return null;
    out += letter;
  }
  return out;
}

/** Mostly Latin letters (the recogniser wrote English words): she may have spoken English. */
export function isMostlyEnglish(text: string): boolean {
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  const deva = (text.match(/[\u0900-\u097F]/g) ?? []).length;
  return latin > 0 && latin >= deva;
}
