// Operations on the student's answer segments that need no browser: finding
// live lines, replacing a word, and summing up progress before submit.
import type { Question, Segment } from "../types";
import { bareWord } from "./text";

/** Points at one flag: segment id plus the flag's position in segment.flags. */
export interface FlagRef {
  segId: string;
  flagIdx: number;
}

/** Segments of question `q` that have not been deleted, in dictation order. */
export function liveSegments(segments: Segment[], q: number): Segment[] {
  return segments.filter((s) => s.q === q && !s.deleted);
}

/**
 * Replace one word but keep the punctuation she dictated after it, so fixing
 * "क्लोरोफ़ील," gives "क्लोरोफिल," and the comma is not lost.
 */
export function replaceWord(words: string[], index: number, replacement: string): string[] {
  return words.map((w, i) => (i === index ? replacement + w.slice(bareWord(w).length) : w));
}

/** The first few words, read back after a delete so she knows which part went. */
export function preview(words: string[], count = 3): string {
  return words.filter((w) => w !== "\n").slice(0, count).join(" ");
}

/** Every still-open flag in these segments, in reading order. */
export function openFlagRefs(segments: Segment[]): FlagRef[] {
  return segments.flatMap((seg) =>
    seg.flags.flatMap((f, flagIdx) => (f.status === "open" ? [{ segId: seg.id, flagIdx }] : [])),
  );
}

/** Which questions have at least one live segment, and which are still blank. */
export function answerProgress(questions: Question[], segments: Segment[]): { answered: number[]; blank: number[] } {
  const answered: number[] = [];
  const blank: number[] = [];
  for (const q of questions) (liveSegments(segments, q.n).length ? answered : blank).push(q.n);
  return { answered, blank };
}
