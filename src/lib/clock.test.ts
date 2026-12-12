import { describe, expect, it } from "vitest";
import { gapText } from "./clock";

const at = (h: number, m: number, s = 0) => new Date(2026, 11, 12, h, m, s).getTime();

describe("closed-app gap text", () => {
  it("Hindi and English, in minutes", () => {
    const g = { from: at(10, 14), to: at(10, 16) };
    expect(gapText(g, "hi")).toBe("ऐप बंद रहा: 10:14–10:16 (2 मिनट)");
    expect(gapText(g, "en")).toBe("App closed 10:14–10:16 (2 min)");
  });

  it("under a minute in seconds; minutes rounded; 24-hour times", () => {
    expect(gapText({ from: at(14, 5, 10), to: at(14, 5, 22) }, "en")).toBe("App closed 14:05–14:05 (12 s)");
    expect(gapText({ from: at(14, 5, 10), to: at(14, 5, 22) }, "hi")).toBe("ऐप बंद रहा: 14:05–14:05 (12 सेकंड)");
    expect(gapText({ from: at(9, 0), to: at(9, 3, 40) }, "en")).toBe("App closed 09:00–09:03 (4 min)");
  });
});
