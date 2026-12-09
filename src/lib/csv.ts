// CSV cells that a spreadsheet (Excel, Google Sheets, LibreOffice) can never run
// as a formula. A cell starting with =, +, - or @ (or a tab or carriage return,
// which some spreadsheets skip before reading a formula) gets a leading ' and is
// quoted; quotes inside are doubled. Text from people (speaker names, reference
// sentences, what the recogniser heard) goes through this.

const FORMULA_START = /^[=+\-@\t\r]/;

export function csvCell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}
