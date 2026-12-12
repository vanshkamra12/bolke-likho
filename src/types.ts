// Shared data shapes for BolKe Likho.

export type EngineKind = "webspeech" | "sarvam";
/** Self-voicing: the app speaks. Screen-reader: replies go to an aria-live region for NVDA/JAWS. */
export type VoiceMode = "self" | "screenreader";

export interface Question {
  n: number; // 1-based question number
  text: string; // question text as the teacher typed it
}

export interface GlossaryTerm {
  english: string; // e.g. "chlorophyll"
  hindi: string; // e.g. "क्लोरोफिल"
}

export interface ExamConfig {
  studentName: string;
  rollNo: string;
  testTitle: string;
  minutes: number;
  questions: Question[];
  glossary: GlossaryTerm[];
  engine: EngineKind;
  voiceMode?: VoiceMode; // missing in saves from before 9 Dec: "self"
}

/** A flagged (doubtful) word inside a segment. */
export interface Flag {
  index: number; // word index inside segment.words
  word: string; // the word as recognised
  suggestion?: string; // glossary spelling to offer, if any
  status: "open" | "kept" | "fixed" | "unresolved";
  misses: number; // how many re-tries failed
}

/** One Space hold = one segment: its text, audio and flags. */
export interface Segment {
  id: string;
  q: number; // question number it belongs to
  words: string[]; // verbatim words (punctuation words already converted)
  flags: Flag[];
  createdAt: number;
  hasAudio: boolean;
  audioOnly?: boolean; // recognition failed; only the audio clip exists
  engine?: string; // which recogniser wrote it, and whether the laptop was online
  writtenLater?: boolean; // kept as [ऑडियो n] offline, written from its audio once back online
  recognised?: string; // the text as the recogniser first wrote it (kept once she changes the line)
  edits?: { from: string; to: string; t: number }[]; // changes she made herself, by voice
  deleted?: boolean; // soft delete so "वापस लाओ" can restore it
}

export interface LogEntry {
  t: number;
  kind: "command" | "dictation" | "edit" | "system" | "error";
  detail: string;
}

export type ExamStatus = "setup" | "ready" | "running" | "submitted";

export interface ExamState {
  status: ExamStatus;
  config: ExamConfig;
  current: number; // current question number
  segments: Segment[];
  log: LogEntry[];
  startedAt?: number;
  submittedAt?: number;
  announced: number[]; // minutes-left alerts already spoken
  /** Times the page was closed or reloaded while the exam ran (the timer kept running). */
  closedGaps?: { from: number; to: number }[];
}
