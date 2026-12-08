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
