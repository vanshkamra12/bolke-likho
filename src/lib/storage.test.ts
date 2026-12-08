import { describe, expect, it } from "vitest";
import { parseSavedState } from "./storage";

const good = {
  status: "running",
  config: {
    studentName: "सीमा",
    rollNo: "1",
    testTitle: "Test",
    minutes: 10,
    questions: [{ n: 1, text: "प्रश्न" }],
    glossary: [{ english: "GDP", hindi: "जीडीपी" }],
    engine: "webspeech",
  },
  current: 1,
  segments: [{ id: "a", q: 1, words: ["हाँ"], flags: [], createdAt: 1, hasAudio: true }],
  log: [],
  announced: [5],
  startedAt: 1,
};

describe("saved state", () => {
  it("loads a good save as it was", () => {
    expect(parseSavedState(JSON.stringify(good))).toEqual(good);
  });

  it("fills in a missing alert list", () => {
    const { announced: _, ...old } = good;
    expect(parseSavedState(JSON.stringify(old))?.announced).toEqual([]);
  });

  it("rejects a damaged save instead of crashing the screens", () => {
    const bad = [
      null,
      "",
      "{not json",
      "null",
      "[]",
      '{"status":"running"}',
      JSON.stringify({ ...good, status: "exploded" }),
      JSON.stringify({ ...good, segments: undefined }),
      JSON.stringify({ ...good, segments: [{ id: "a", q: 1, words: "हाँ", flags: [] }] }),
      JSON.stringify({ ...good, config: { ...good.config, questions: [{ n: "1" }] } }),
      JSON.stringify({ ...good, config: { ...good.config, glossary: [null] } }),
      JSON.stringify({ ...good, log: {} }),
      JSON.stringify({ ...good, current: null }),
    ];
    for (const raw of bad) expect(parseSavedState(raw), String(raw)).toBe(null);
  });
});
