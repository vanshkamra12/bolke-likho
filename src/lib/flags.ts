// Doubtful-word detection. Flags are only ever SUGGESTIONS for the student
// to confirm; nothing is changed in her answer unless she says "हाँ".
import type { Flag, GlossaryTerm, Question } from "../types";
import { bareWord, editDistance, hasDigit, hasLatin, normalizeForMatch } from "./text";

export const MAX_FLAGS_PER_SEGMENT = 3;

/** Words that already appear in the question paper are trusted (e.g. "1857", "GDP"). */
export function paperWords(questions: Question[]): Set<string> {
  const set = new Set<string>();
  for (const q of questions) {
    for (const w of q.text.split(/\s+/)) {
      const b = bareWord(w).toLowerCase();
      if (b) set.add(b);
    }
  }
  return set;
}

/** Find the glossary term a word is close to (1–2 edits), but not equal to. */
export function nearGlossary(word: string, glossary: GlossaryTerm[]): GlossaryTerm | null {
  const w = normalizeForMatch(bareWord(word));
  if (w.length < 3) return null;
  let best: { term: GlossaryTerm; d: number } | null = null;
  for (const term of glossary) {
    for (const form of [term.hindi, term.english]) {
      const f = normalizeForMatch(form);
      if (!f) continue;
      if (f === w) return null; // exact glossary word: trusted
      const d = editDistance(w, f);
      const limit = f.length <= 5 ? 1 : 2;
      if (d <= limit && (!best || d < best.d)) best = { term, d };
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
  for (const g of glossary) {
    trusted.add(g.english.toLowerCase());
    trusted.add(g.hindi.toLowerCase());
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

/** Parse "chlorophyll=क्लोरोफिल" lines from the setup screen. */
export function parseGlossary(text: string): GlossaryTerm[] {
  return text
    .split(/\n|;/)
    .map((l) => l.split("="))
    .filter((p) => p.length === 2 && p[0].trim() && p[1].trim())
    .map(([english, hindi]) => ({ english: english.trim(), hindi: hindi.trim() }));
}

/** Parse the question paper: one question per line, optional leading number. */
export function parseQuestions(text: string): Question[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l, i) => ({ n: i + 1, text: l.replace(/^(\d+|[०-९]+)\s*[.)\-:]\s*/, "").trim() }));
}
