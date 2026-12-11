// Word and character error rates for the accuracy bench (?bench), and how many of
// the wrong words the doubtful-word check would have flagged for her to confirm.
import type { GlossaryTerm, Question } from "../types";
import { findFlags } from "./flags";
import { applySpokenPunctuation, asciiDigits } from "./text";

/**
 * Words compared for scoring: Unicode NFC, spoken punctuation turned into marks
 * (as the app does), then punctuation and zero-width joiners removed, digits made
 * ASCII, Latin lower-cased. Nukta and spelling differences still count as errors.
 */
export function scoringWords(text: string): string[] {
  return applySpokenPunctuation(text.normalize("NFC"))
    .map((w) =>
      asciiDigits(w)
        .replace(/[​-‍﻿]/g, "")
        .replace(/[।॥,.!?;:"'`()\-–—\n]/g, "")
        .toLowerCase(),
    )
    .filter(Boolean);
}

export interface WordScore {
  n: number; // reference words
  sub: number;
  del: number;
  ins: number;
  /** Positions (in the recognised words) that are wrong: substituted or inserted. */
  wrongAt: number[];
}

/** Word-level Levenshtein alignment of reference and recognised text. */
export function wordErrors(reference: string, recognised: string, words: (t: string) => string[] = scoringWords): WordScore {
  const r = words(reference);
  const h = words(recognised);
  const d: number[][] = Array.from({ length: r.length + 1 }, (_, i) => [i, ...Array(h.length).fill(0)]);
  for (let j = 1; j <= h.length; j++) d[0][j] = j;
  for (let i = 1; i <= r.length; i++)
    for (let j = 1; j <= h.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
  let i = r.length;
  let j = h.length;
  let sub = 0;
  let del = 0;
  let ins = 0;
  const wrongAt: number[] = [];
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && d[i][j] === d[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1)) {
      if (r[i - 1] !== h[j - 1]) {
        sub++;
        wrongAt.push(j - 1);
      }
      i--;
      j--;
    } else if (j > 0 && d[i][j] === d[i][j - 1] + 1) {
      ins++;
      wrongAt.push(j - 1);
      j--;
    } else {
      del++;
      i--;
    }
  }
  return { n: r.length, sub, del, ins, wrongAt: wrongAt.reverse() };
}

/** Character errors over the scoring words (spaces not counted) and the reference length. */
export function charErrors(
  reference: string,
  recognised: string,
  words: (t: string) => string[] = scoringWords,
): { n: number; errors: number } {
  const r = [...words(reference).join("")];
  const h = [...words(recognised).join("")];
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    prev = cur;
  }
  return { n: r.length, errors: prev[h.length] };
}

/**
 * Of the wrong recognised words, how many the doubtful-word check flags (she would
 * be asked about them), and how many correct words it flags needlessly.
 */
export function flagsCaught(
  reference: string,
  recognised: string,
  questions: Question[],
  glossary: GlossaryTerm[],
): { wrong: number; caught: number; falseAlarms: number } {
  const words = applySpokenPunctuation(recognised.normalize("NFC"));
  const score = wordErrors(reference, recognised);
  // Map scoring positions back to the app's words (scoring drops punctuation-only words).
  const kept: number[] = [];
  words.forEach((w, i) => {
    if (scoringWords(w).length) kept.push(i);
  });
  const wrongWords = new Set(score.wrongAt.map((p) => kept[p]));
  // Exactly what the exam does (at most 3 words asked about per line).
  const flagged = new Set(findFlags(words, questions, glossary).map((f) => f.index));
  let caught = 0;
  let falseAlarms = 0;
  for (const i of flagged) {
    if (wrongWords.has(i)) caught++;
    else falseAlarms++;
  }
  return { wrong: wrongWords.size, caught, falseAlarms };
}

export const pct = (num: number, den: number) => (den ? `${((100 * num) / den).toFixed(1)}%` : "—");
