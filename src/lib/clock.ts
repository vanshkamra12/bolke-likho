// Exam clock arithmetic: time left, and when to announce the minutes left.

/**
 * Whole seconds left. Rounds up so the clock shows 00:00, and the exam is
 * auto-submitted, only once the time is really over.
 */
export function remainingSeconds(minutes: number, startedAt: number | undefined, now: number): number {
  if (!startedAt) return minutes * 60;
  return Math.max(0, Math.ceil(minutes * 60 - (now - startedAt) / 1000));
}

export const ALERT_MINUTES = [5, 1];

/**
 * The "N minutes left" alert that is due now, if any: the latest mark already
 * passed and not yet announced. An alert that fell due while she was dictating
 * is therefore still given when she stops, never silently skipped; if both marks
 * passed meanwhile, only the later one is due. Only in exams longer than N
 * minutes (a 5-minute test gets no 5-minute alert).
 */
export function dueMinuteAlert(sec: number, examMinutes: number, announced: number[]): number | null {
  const due = ALERT_MINUTES.filter((m) => sec <= m * 60 && examMinutes > m && !announced.includes(m));
  return due.length ? Math.min(...due) : null;
}

/** `announced` plus every mark already passed, so an earlier alert is never given late after a later one. */
export function passedAlerts(sec: number, announced: number[]): number[] {
  return [...new Set([...announced, ...ALERT_MINUTES.filter((m) => sec <= m * 60)])];
}

/** A time the exam page was closed (or reloaded) while the exam was running. */
export interface ClosedGap {
  from: number;
  to: number;
}

const hhmm = (t: number) => {
  const d = new Date(t);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** "ऐप बंद रहा: 10:14–10:16 (2 मिनट)" / "App closed 10:14–10:16 (2 min)". Under a minute: in seconds. */
export function gapText(g: ClosedGap, lang: "hi" | "en"): string {
  const ms = Math.max(0, g.to - g.from);
  const n = ms < 60_000 ? Math.max(1, Math.round(ms / 1000)) : Math.round(ms / 60_000);
  const unit = ms < 60_000 ? (lang === "hi" ? "सेकंड" : "s") : lang === "hi" ? "मिनट" : "min";
  const span = `${hhmm(g.from)}–${hhmm(g.to)} (${n} ${unit})`;
  return lang === "hi" ? `ऐप बंद रहा: ${span}` : `App closed ${span}`;
}
