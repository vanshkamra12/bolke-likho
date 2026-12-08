import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHolds, type HoldTarget } from "./holds";

function fakeController(needsResume = false) {
  const calls: string[] = [];
  const c: HoldTarget = {
    snapshot: () => ({ needsResume }),
    resume: () => {
      needsResume = false;
      calls.push("resume");
    },
    startHold: (k) => calls.push(`start ${k}`),
    endHold: (k, tooShort, timedOut) => calls.push(`end ${k}${tooShort ? " short" : ""}${timedOut ? " timedOut" : ""}`),
    secondKeyPressed: () => calls.push("second"),
  };
  return { c, calls };
}

describe("hold keys", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }));
  afterEach(() => vi.useRealTimers());

  it("a normal hold starts and ends once", () => {
    const { c, calls } = fakeController();
    const h = createHolds(() => c, () => 60_000);
    h.press("dictate", "Space");
    vi.advanceTimersByTime(1000);
    h.release("dictate");
    h.release("dictate");
    expect(calls).toEqual(["start dictate", "end dictate"]);
  });

  it("drops a hold under 0.4 s", () => {
    const { c, calls } = fakeController();
    const h = createHolds(() => c, () => 60_000);
    h.press("command", "ControlLeft");
    vi.advanceTimersByTime(200);
    h.release("command");
    expect(calls).toEqual(["start command", "end command short"]);
  });

  it("a lost key release is recovered by pressing the key again, keeping her words", () => {
    const { c, calls } = fakeController();
    const h = createHolds(() => c, () => 60_000);
    h.press("dictate", "Space");
    vi.advanceTimersByTime(3000);
    h.press("dictate", "Space"); // keyup never arrived
    expect(calls).toEqual(["start dictate", "end dictate", "start dictate"]);
    expect(h.held).toBe("dictate");
  });

  it("a stuck key ends by itself after the safety limit, and she is told", () => {
    const { c, calls } = fakeController();
    const h = createHolds(() => c, () => 5000);
    h.press("dictate", "Space");
    vi.advanceTimersByTime(5000);
    expect(calls).toEqual(["start dictate", "end dictate timedOut"]);
    expect(h.held).toBe(null);
    h.release("dictate"); // the late keyup does nothing
    h.press("dictate", "Space"); // and the next press works
    expect(calls.at(-1)).toBe("start dictate");
  });

  it("the other key cancels the hold and says why, once", () => {
    const { c, calls } = fakeController();
    const h = createHolds(() => c, () => 60_000);
    h.press("dictate", "Space");
    vi.advanceTimersByTime(800);
    h.press("command", "ControlLeft");
    h.press("command", "ControlLeft");
    h.release("dictate");
    expect(calls).toEqual(["start dictate", "second", "end dictate short"]);
  });

  it("the second Ctrl key does not restart a Ctrl hold", () => {
    const { c, calls } = fakeController();
    const h = createHolds(() => c, () => 60_000);
    h.press("command", "ControlLeft");
    h.press("command", "ControlRight");
    expect(calls).toEqual(["start command"]);
  });

  it("window blur ends the hold; the first key after a reload only resumes", () => {
    const { c, calls } = fakeController(true);
    const h = createHolds(() => c, () => 60_000);
    expect(h.resumeIfNeeded()).toBe(true);
    h.release("dictate"); // that key's keyup is swallowed
    expect(h.resumeIfNeeded()).toBe(false);
    h.press("dictate", "Space");
    vi.advanceTimersByTime(1000);
    h.releaseAll();
    expect(calls).toEqual(["resume", "start dictate", "end dictate"]);
  });
});
