// Operations on the student's answer segments that need no browser: finding
// live lines, replacing a word, and summing up progress before submit.
import type { Question, Segment } from "../types";
import { bareWord, normalizeForMatch } from "./text";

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

/** Where a phrase occurs in her answer: segment id, word index and length. */
export interface PhraseHit {
  segId: string;
  index: number;
  len: number;
}

/**
 * Every place the words of `phrase` occur, in order, in these segments. Compared
 * the way commands are (accents, nukta, punctuation ignored), never changed.
 */
export function findPhrase(segments: Segment[], phrase: string): PhraseHit[] {
  const want = phrase.split(/\s+/).map((w) => normalizeForMatch(bareWord(w))).filter(Boolean);
  const hits: PhraseHit[] = [];
  if (!want.length) return hits;
  for (const seg of segments) {
    if (seg.audioOnly) continue;
    const have = seg.words.map((w) => normalizeForMatch(bareWord(w)));
    for (let i = 0; i + want.length <= have.length; i++) {
      if (want.every((w, k) => have[i + k] === w)) hits.push({ segId: seg.id, index: i, len: want.length });
    }
  }
  return hits;
}

/**
 * Replace `len` words at `index` with `replacement`. Punctuation after the last
 * replaced word stays. Flags inside the replaced words go; flags after them move.
 */
export function replacePhrase(seg: Segment, index: number, len: number, replacement: string[]): Segment {
  const tail = seg.words[index + len - 1].slice(bareWord(seg.words[index + len - 1]).length);
  const newWords = [...replacement];
  newWords[newWords.length - 1] += tail;
  const delta = newWords.length - len;
  return {
    ...seg,
    words: [...seg.words.slice(0, index), ...newWords, ...seg.words.slice(index + len)],
    flags: seg.flags
      .filter((f) => f.index < index || f.index >= index + len)
      .map((f) => (f.index >= index + len ? { ...f, index: f.index + delta } : f)),
  };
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
