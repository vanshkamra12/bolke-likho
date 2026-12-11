// Doubtful-word detection. Flags are only ever SUGGESTIONS for the student
// to confirm; nothing is changed in her answer unless she says "हाँ".
import type { Flag, GlossaryTerm, Question } from "../types";
import { asciiDigits, bareWord, editDistance, hasDigit, hasLatin, normalizeForMatch, parseNumberToken } from "./text";

export const MAX_FLAGS_PER_SEGMENT = 3;

/**
 * Words that already appear in the question paper are trusted (e.g. "1857", "GDP").
 * Punctuation is trimmed from both ends, so "(GDP)" or "1857:" still counts.
 */
export function paperWords(questions: Question[]): Set<string> {
  const set = new Set<string>();
  for (const q of questions) {
    for (const w of q.text.split(/\s+/)) {
      const b = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}\p{M}]+$/gu, "").toLowerCase();
      if (b) set.add(b);
    }
  }
  return set;
}

const ASPIRATED: Record<string, string> = { ख: "क", घ: "ग", छ: "च", झ: "ज", ठ: "ट", ढ: "ड", थ: "त", ध: "द", फ: "प", भ: "ब" };
const VOWEL_SIGN: Record<string, string> = { आ: "ा", इ: "ि", ई: "ि", उ: "ु", ऊ: "ु", ए: "े", ऐ: "ै", ओ: "ो", औ: "ौ", ऑ: "ॉ" };

/**
 * A rough sound key for comparing a heard word with a key term: no halant, short
 * and long vowels merged, aspirated consonants merged with plain ones (फ = प),
 * and vowel letters written as signs (क्लोरओ = क्लोरो). Chrome often garbles the end
 * of a long technical word while getting its start right.
 */
export function soundKey(normalised: string): string {
  return normalised
    .replace(/्/g, "")
    .replace(/ी/g, "ि")
    .replace(/ू/g, "ु")
    .replace(/[खघछझठढथधफभ]/g, (c) => ASPIRATED[c])
    .replace(/[आइईउऊएऐओऔऑ]/g, (c) => VOWEL_SIGN[c]);
}

function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

/**
 * The glossary term a heard word is close to but not equal to:
 * - 1 edit, or 2 for terms of 8+ letters; or the same sound key; or
 * - by sound, the word starts with at least 3/4 of the term (and 5+ letters) and
 *   is not much longer: "क्लोरओपीहेन" for "क्लोरोफिल". Ordinary words that only share
 *   a short start with a term ("ऑक्सीकरण" and "ऑक्सीजन") are not flagged.
 */
export function nearGlossary(word: string, glossary: GlossaryTerm[]): GlossaryTerm | null {
  const w = normalizeForMatch(bareWord(word));
  if (w.length < 3) return null;
  const wKey = soundKey(w);
  let best: { term: GlossaryTerm; d: number } | null = null;
  for (const term of glossary) {
    for (const form of [term.hindi, term.english]) {
      const f = normalizeForMatch(form);
      if (!f) continue;
      if (f === w) return null; // exact glossary word: trusted
      const d = editDistance(w, f);
      // 2 edits only for long terms: with 7 letters, "ऑक्सीकरण" is 2 edits from "ऑक्सीजन".
      const limit = f.length < 8 ? 1 : 2;
      const fKey = soundKey(f);
      const prefix = commonPrefix(wKey, fKey);
      const startsLike = prefix >= Math.max(5, Math.ceil(fKey.length * 0.75)) && wKey.length <= fKey.length + 4;
      const soundsSame = wKey === fKey; // e.g. only a vowel length or an aspirate differs
      if ((d <= limit || startsLike || soundsSame) && (!best || d < best.d)) best = { term, d };
    }
  }
  return best?.term ?? null;
}

/**
 * Flag doubtful words in one dictated segment:
 * - words with digits or Latin letters that are not in the paper or glossary
 * - words 1–2 edits away from a glossary term (offer the glossary spelling)
 */
export function findFlags(words: string[], questions: Question[], glossary: GlossaryTerm[]): Flag[] {
  const trusted = paperWords(questions);
  // Word by word, so a two-word term ("carbon dioxide") trusts both words.
  for (const g of glossary) {
    for (const w of `${g.english} ${g.hindi}`.split(/\s+/)) if (w) trusted.add(w.toLowerCase());
  }
  const flags: Flag[] = [];
  words.forEach((raw, index) => {
    if (flags.length >= MAX_FLAGS_PER_SEGMENT || raw === "\n") return;
    const w = bareWord(raw);
    if (!w || trusted.has(w.toLowerCase())) return;
    const near = nearGlossary(w, glossary);
    if (near) {
      flags.push({ index, word: w, suggestion: near.hindi, status: "open", misses: 0 });
    } else if (hasDigit(w) || hasLatin(w)) {
      flags.push({ index, word: w, status: "open", misses: 0 });
    }
  });
  return flags;
}

/** The paper as Setup's text box shows it: "1. question" per line (parseQuestions reads it back). */
export function questionsToPaper(questions: { n: number; text: string }[]): string {
  return questions.map((q) => `${q.n}. ${q.text}`).join("\n");
}

/** Key terms as Setup's text box shows them: "english=हिंदी" per line. */
export function glossaryToText(terms: GlossaryTerm[]): string {
  return terms.map((t) => `${t.english}=${t.hindi}`).join("\n");
}

/** Parse "chlorophyll=क्लोरोफिल" lines from the setup screen. */
export function parseGlossary(text: string): GlossaryTerm[] {
  return text
    .split(/\n|;/)
    .map((l) => l.split("="))
    .filter((p) => p.length === 2 && p[0].trim() && p[1].trim())
    .map(([english, hindi]) => ({ english: english.trim(), hindi: hindi.trim() }));
}

const QUESTION_WORDS = new Set(["प्रश्न", "सवाल", "question", "क्वेश्चन", "q", "प्र"].map(normalizeForMatch));

/**
 * Question markers in sequence: "प्रश्न एक" / "प्रश्न 1" / "प्रश्न संख्या 1" / "सवाल दो" /
 * "question 3" / "Q4" / "प्रश्न1", or "1." / "2)" (anywhere), or a bare number at the
 * start of a line. A marker counts only if its number is the next one (1, 2, 3…),
 * so "दो कारण" inside a question never splits it. Returns [start, end) token spans.
 */
function questionMarkers(tokens: string[], lineStarts: Set<number>): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  let next = 1;
  for (let i = 0; i < tokens.length; i++) {
    const raw = tokens[i];
    const t = normalizeForMatch(raw);
    let n: number | null = null;
    let end = i + 1;
    const glued = asciiDigits(raw).match(/^(?:q|प्रश्न|प्र)\.?(\d{1,2})[.):।-]?$/i);
    if (glued) n = Number(glued[1]);
    else if (QUESTION_WORDS.has(t) && i + 1 < tokens.length && !lineStarts.has(i + 1)) {
      // "प्रश्न 2" on one line; a number starting the next line is a marker of its own.
      let j = i + 1;
      if (normalizeForMatch(tokens[j]) === normalizeForMatch("संख्या") || /^(no|number|नंबर)\.?$/i.test(tokens[j])) j++;
      if (j < tokens.length && !lineStarts.has(j)) {
        n = parseNumberToken(tokens[j].replace(/[.):।,-]+$/, ""));
        end = j + 1;
      }
    } else {
      const num = asciiDigits(raw).match(/^(\d{1,2})([.):-])?$/);
      if (num && (num[2] || lineStarts.has(i))) n = Number(num[1]);
    }
    if (n === next) {
      found.push({ start: i, end });
      next++;
      i = end - 1;
    }
  }
  return found;
}

/**
 * A question's own label at its start, as Flow often types it after the number:
 * "1. प्रश्न 1: …" -> "…". Strips "प्रश्न 1:", "प्रश्न 1.", "सवाल दो:", "प्रश्न संख्या 3",
 * "Q4." (digits always; a number word only with punctuation after it or when it
 * is this question's own number, so a question that merely starts with "प्रश्न"
 * keeps its words).
 */
function stripQuestionLabel(text: string, n: number): string {
  const tokens = text.split(/\s+/).filter(Boolean);
  const rest = (from: number) => tokens.slice(from).join(" ").replace(/^[\s:.\-।)]+/, "").trim();
  if (!tokens.length) return text;
  if (/^(?:q|प्रश्न|प्र|सवाल)\.?\d{1,2}[.):।-]*$/i.test(asciiDigits(tokens[0]))) return rest(1) || text;
  if (!QUESTION_WORDS.has(normalizeForMatch(tokens[0])) || tokens.length < 2) return text;
  let j = 1;
  if (normalizeForMatch(tokens[j]) === normalizeForMatch("संख्या") || /^(no|number|नंबर)\.?$/i.test(tokens[j])) j++;
  const raw = tokens[j];
  if (!raw) return text;
  const punct = /[.):।,-]+$/.test(raw);
  const num = parseNumberToken(raw.replace(/[.):।,-]+$/, ""));
  const digits = /^\d/.test(asciiDigits(raw));
  if (num === null || !(digits || punct || num === n)) return text;
  return rest(j + 1) || text;
}

/**
 * Parse the question paper. Usually one question per line, optional leading
 * number; a line that is only a number ("4.") is dropped. A paper dictated as one
 * paragraph (Wispr Flow, or "Light" cleanup merging lines) is split at its
 * question markers instead: "प्रश्न एक … प्रश्न दो …", "1. … 2. …".
 */
export function parseQuestions(text: string): Question[] {
  const tokens: string[] = [];
  const lineStarts = new Set<number>();
  for (const line of text.split("\n")) {
    const words = line.trim().split(/\s+/).filter(Boolean);
    if (words.length) lineStarts.add(tokens.length);
    tokens.push(...words);
  }
  const markers = questionMarkers(tokens, lineStarts);
  // Two or more markers; or a one-line paper that starts with its only marker.
  if (markers.length >= 2 || (markers.length === 1 && markers[0].start === 0 && lineStarts.size === 1)) {
    return markers
      .map((m, k) => tokens.slice(m.end, k + 1 < markers.length ? markers[k + 1].start : tokens.length).join(" "))
      .map((q) => q.replace(/^[\s:.\-।)]+/, "").trim())
      .filter(Boolean)
      .map((q, i) => ({ n: i + 1, text: stripQuestionLabel(q, i + 1) }));
  }
  return text
    .split("\n")
    .map((l) => l.trim().replace(/^(\d+|[०-९]+)\s*([.)\-:]\s*|$)/, "").trim())
    .filter(Boolean)
    .map((text, i) => ({ n: i + 1, text: stripQuestionLabel(text, i + 1) }));
}
