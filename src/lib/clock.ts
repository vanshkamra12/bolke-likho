// Exam clock arithmetic: time left, and when to announce the minutes left.

/**
 * Whole seconds left. Rounds up so the clock shows 00:00, and the exam is
 * auto-submitted, only once the time is really over.
 */
export function remainingSeconds(minutes: number, startedAt: number | undefined, now: number): number {
  if (!startedAt) return minutes * 60;
  return Math.max(0, Math.ceil(minutes * 60 - (now - startedAt) / 1000));
}

const ALERT_MINUTES = [5, 1];
/** An alert may wait this long while she is speaking; after that it is skipped as stale. */
const ALERT_WINDOW_SEC = 30;

/**
 * The "N minutes left" alert that is due now, if any. Each is spoken once, and
 * only in exams longer than N minutes (a 5-minute test gets no 5-minute alert).
 */
export function dueMinuteAlert(sec: number, examMinutes: number, announced: number[]): number | null {
  for (const m of ALERT_MINUTES) {
    const mark = m * 60;
    if (sec <= mark && sec > mark - ALERT_WINDOW_SEC && examMinutes > m && !announced.includes(m)) return m;
  }
  return null;
}
