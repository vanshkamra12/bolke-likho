// One BolKe Likho tab at a time. A second tab on the same address would load the
// same saved exam, and both tabs would then write to it (Start in the second tab
// would even delete it). The tab opened first keeps working; any later tab waits.
//
// Tabs talk over a BroadcastChannel. Every tab asks "who is here?" each second and
// every tab answers at once. Answering is event-driven, so a background tab that
// Chrome slows down still answers in time.

export type TabStatus = "checking" | "ok" | "blocked";

const CHANNEL = "bolke-likho:tabs:v1";
const PING_MS = 1000;
/** How long a new tab waits for an answer before it decides it is alone. */
const FIRST_CHECK_MS = 300;

interface Tab {
  id: string;
  since: number;
}
type Message = ({ type: "ping" | "pong" } & Tab) | { type: "bye"; id: string };

/** Earlier-opened tab first; the id breaks a tie. */
const openedBefore = (a: Tab, b: Tab) => a.since < b.since || (a.since === b.since && a.id < b.id);

/**
 * Watch for other BolKe Likho tabs. Calls onStatus with "checking" at once, then
 * "ok" or "blocked" whenever that changes. Returns a function that stops watching.
 */
export function watchTabs(onStatus: (s: TabStatus) => void): () => void {
  if (typeof BroadcastChannel === "undefined") {
    onStatus("ok");
    return () => {};
  }
  const me: Tab = { id: Math.random().toString(36).slice(2) + Date.now().toString(36), since: Date.now() };
  const others = new Map<string, Tab & { seen: number }>();
  const channel = new BroadcastChannel(CHANNEL);
  let decided = false;
  let lastPing = 0;
  let last: TabStatus | null = null;

  const update = () => {
    const blocked = [...others.values()].some((o) => openedBefore(o, me));
    const status: TabStatus = blocked ? "blocked" : decided ? "ok" : "checking";
    if (status !== last) {
      last = status;
      onStatus(status);
    }
  };
  const send = (m: Message) => channel.postMessage(m);
  const ping = () => {
    // A tab that did not answer the last ping (sent at least a second ago) has gone.
    for (const [id, o] of others) if (o.seen < lastPing) others.delete(id);
    lastPing = Date.now();
    send({ type: "ping", ...me });
    update();
  };

  channel.onmessage = (e: MessageEvent<Message>) => {
    const m = e.data;
    if (!m || m.id === me.id) return;
    if (m.type === "bye") others.delete(m.id);
    else {
      others.set(m.id, { id: m.id, since: m.since, seen: Date.now() });
      if (m.type === "ping") send({ type: "pong", ...me });
    }
    update();
  };
  const bye = () => send({ type: "bye", id: me.id });
  window.addEventListener("pagehide", bye);
  // Back/forward can restore this page from Chrome's cache with an old exam in memory,
  // after another tab took over: load it afresh, as a new tab.
  const restored = (e: PageTransitionEvent) => {
    if (e.persisted) location.reload();
  };
  window.addEventListener("pageshow", restored);

  update();
  ping();
  const first = setTimeout(() => {
    decided = true;
    update();
  }, FIRST_CHECK_MS);
  const timer = setInterval(ping, PING_MS);

  return () => {
    clearTimeout(first);
    clearInterval(timer);
    window.removeEventListener("pagehide", bye);
    window.removeEventListener("pageshow", restored);
    bye();
    channel.close();
  };
}
