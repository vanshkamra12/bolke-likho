// Push-to-talk state for the two exam keys, kept apart from React so it can be
// tested. Holds under MIN_HOLD_MS are dropped, pressing the other key cancels the
// hold, and a hold can never stay open: a safety timeout ends it, and a fresh
// press of the held key (its release was lost, e.g. to an OS shortcut or a screen
// reader) ends the old hold first.
import type { HoldKind } from "./exam";

export const MIN_HOLD_MS = 400;

/** The part of ExamController the hold machine drives. */
export interface HoldTarget {
  snapshot(): { needsResume: boolean };
  resume(): unknown;
  startHold(kind: HoldKind): unknown;
  endHold(kind: HoldKind, tooShort: boolean, timedOut?: boolean): unknown;
  secondKeyPressed(): void;
}

export function createHolds(get: () => HoldTarget | null, maxHoldMs: () => number) {
  let held: HoldKind | null = null;
  let heldId = "";
  let since = 0;
  let cancelled = false;
  let swallowUntilUp = false;
  let safety: ReturnType<typeof setTimeout> | undefined;

  const finish = (timedOut = false) => {
    clearTimeout(safety);
    safety = undefined;
    if (!held) return;
    const kind = held;
    const tooShort = cancelled || performance.now() - since < MIN_HOLD_MS;
    held = null;
    void get()?.endHold(kind, tooShort, timedOut && !tooShort);
  };

  return {
    /** First key press after a reload only continues the exam. */
    resumeIfNeeded(): boolean {
      const c = get();
      if (!c?.snapshot().needsResume) return false;
      swallowUntilUp = true;
      void c.resume();
      return true;
    },
    /** `id` tells the left and right Ctrl keys apart. */
    press(kind: HoldKind, id = "") {
      const c = get();
      if (!c) return;
      if (held === kind) {
        if (heldId && id && id !== heldId) return; // the other Ctrl key while one is held
        finish(); // its release was lost: end that hold (keeping her words), start a new one
      } else if (held) {
        // Both keys together: drop this hold, and say why so it is not a silent loss.
        if (!cancelled) {
          cancelled = true;
          c.secondKeyPressed();
        }
        return;
      }
      held = kind;
      heldId = id;
      since = performance.now();
      cancelled = false;
      safety = setTimeout(() => finish(true), maxHoldMs());
      void c.startHold(kind);
    },
    /** Any other key during a hold (a shortcut such as Ctrl+R) cancels it. */
    otherKey() {
      if (held) cancelled = true;
    },
    release(kind: HoldKind | null) {
      if (swallowUntilUp) {
        swallowUntilUp = false;
        return;
      }
      if (kind && held === kind) finish();
    },
    /** Window blur or tab hidden: the keyup will never arrive, so end the hold now. */
    releaseAll() {
      swallowUntilUp = false;
      finish();
    },
    get held() {
      return held;
    },
    dispose() {
      clearTimeout(safety);
    },
  };
}
