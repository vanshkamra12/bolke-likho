import { describe, expect, it } from "vitest";
import { csvCell } from "./csv";

describe("CSV cells", () => {
  it("cells starting with =, +, - or @ get a leading ' so no spreadsheet runs them", () => {
    expect(csvCell("=HYPERLINK(\"http://x\",\"click\")")).toBe(`"'=HYPERLINK(""http://x"",""click"")"`);
    expect(csvCell("+1+1")).toBe(`"'+1+1"`);
    expect(csvCell("-2+3")).toBe(`"'-2+3"`);
    expect(csvCell("@SUM(A1:A2)")).toBe(`"'@SUM(A1:A2)"`);
    expect(csvCell("\t=1+1")).toBe(`"'\t=1+1"`);
    expect(csvCell("\r=1+1")).toBe(`"'\r=1+1"`);
  });

  it("ordinary text is only quoted (quotes doubled), never changed", () => {
    expect(csvCell("पौधे भोजन बनाते हैं")).toBe(`"पौधे भोजन बनाते हैं"`);
    expect(csvCell("a, b")).toBe(`"a, b"`);
    expect(csvCell('she said "हाँ"')).toBe(`"she said ""हाँ"""`);
    expect(csvCell("1857 = year")).toBe(`"1857 = year"`); // = later in the text is fine
    expect(csvCell("")).toBe(`""`);
  });

  it("every cell is one quoted field: a comma or newline in a name cannot start a new cell", () => {
    const cell = csvCell("सीमा,=cmd|' /C calc'!A0\n@x");
    expect(cell.startsWith('"') && cell.endsWith('"')).toBe(true);
    expect(cell.slice(1, -1).replace(/""/g, "")).not.toContain('"'); // no unescaped quote to break out
  });
});
