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

  it("keeps closed-app gaps, dropping damaged ones", () => {
    const gaps = [{ from: 10, to: 20 }, { from: "x", to: 3 }, null];
    expect(parseSavedState(JSON.stringify({ ...good, closedGaps: gaps }))?.closedGaps).toEqual([{ from: 10, to: 20 }]);
    expect(parseSavedState(JSON.stringify({ ...good, closedGaps: "bad" }))).toEqual(good);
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

describe("whether the result left the app", () => {
  const mem = new Map<string, string>();
  const g = globalThis as any;
  const stub = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
  };
  const exam = (startedAt: number) => ({ ...good, status: "submitted", startedAt, submittedAt: startedAt + 5 }) as any;

  it("is null until downloaded or printed, and belongs to one exam only", async () => {
    g.localStorage = stub;
    const { exportedAs, markExported } = await import("./storage");
    const a = exam(100);
    expect(exportedAs(a)).toBeNull();
    markExported(a, "print");
    expect(exportedAs(a)).toBe("print");
    markExported(a, "file");
    expect(exportedAs(a)).toBe("file");
    markExported(a, "print"); // printing after a download keeps "file"
    expect(exportedAs(a)).toBe("file");
    expect(exportedAs(exam(200))).toBeNull(); // the next student's exam starts unsaved
    delete g.localStorage;
  });

  it("the last time the exam page was open belongs to one exam only", async () => {
    g.localStorage = stub;
    const { lastAlive, markAlive } = await import("./storage");
    const a = { ...good, startedAt: 300 } as any;
    expect(lastAlive(a)).toBeNull();
    markAlive(a, 1234);
    expect(lastAlive(a)).toBe(1234);
    expect(lastAlive({ ...good, startedAt: 400 } as any)).toBeNull();
    delete g.localStorage;
  });
});
