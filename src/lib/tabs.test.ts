// The one-tab guard, with two "tabs" in one process talking over a real BroadcastChannel.
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { watchTabs, type TabStatus } from "./tabs";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  const g = globalThis as any;
  g.window ??= { addEventListener() {}, removeEventListener() {} };
});

const stops: (() => void)[] = [];
afterEach(() => {
  while (stops.length) stops.pop()!();
});

function tab() {
  const seen: TabStatus[] = [];
  stops.push(watchTabs((s) => seen.push(s)));
  return { seen, now: () => seen.at(-1) };
}

describe("one BolKe Likho tab at a time", () => {
  it("a tab on its own is ok after a short check", async () => {
    const a = tab();
    expect(a.now()).toBe("checking");
    await wait(400);
    expect(a.seen).toEqual(["checking", "ok"]);
  });

  it("a second tab is blocked, the first keeps working; closing the first frees the second", async () => {
    const a = tab();
    await wait(400);
    await wait(5); // a later opening time
    const b = tab();
    await wait(400);
    expect(a.now()).toBe("ok");
    expect(b.seen).toEqual(["checking", "blocked"]); // never "ok" in between
    stops.shift()!(); // the first tab closes (sends "bye")
    await wait(50);
    expect(b.now()).toBe("ok");
  });

  it("a tab that vanishes without saying bye is dropped once it misses a ping", async () => {
    // An older tab that answers the first ping, then crashes: it never answers again.
    const ghost = new BroadcastChannel("bolke-likho:tabs:v1");
    ghost.onmessage = () => {
      ghost.postMessage({ type: "pong", id: "ghost", since: Date.now() - 60_000 });
      ghost.onmessage = null;
    };
    const b = tab();
    await wait(400);
    expect(b.now()).toBe("blocked");
    ghost.close();
    await wait(2200); // two pings later it has missed one
    expect(b.now()).toBe("ok");
  });
});
