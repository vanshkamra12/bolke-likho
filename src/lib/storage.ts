// Autosave: exam state in localStorage, audio clips in IndexedDB.
// Nothing leaves the device unless the teacher picks the optional Sarvam engine.
import type { ExamConfig, ExamState } from "../types";

const STATE_KEY = "bolke-likho:state:v1";
/** How this exam's result left the app ("New test" warns if it never did). Kept apart from the
 * exam state, so the state, and with it the result code, does not change when it is downloaded. */
const EXPORTED_KEY = "bolke-likho:exported:v1";
const DB_NAME = "bolke-likho";
const STORE = "audio";

export function saveState(state: ExamState) {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    /* storage full or blocked: the exam still works in memory */
  }
}

export function loadState(): ExamState | null {
  try {
    return parseSavedState(localStorage.getItem(STATE_KEY));
  } catch {
    return null;
  }
}

/**
 * Saved state, or null if it is missing or not in the shape the screens need.
 * A damaged save (hand-edited, cut short, from an older build) then opens Setup
 * instead of crashing to a white screen.
 */
export function parseSavedState(raw: string | null): ExamState | null {
  if (!raw) return null;
  let v: any;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  const ok =
    ["ready", "running", "submitted"].includes(v?.status) &&
    Number.isInteger(v.current) &&
    validConfig(v.config) &&
    Array.isArray(v.segments) &&
    v.segments.every((s: any) => isStr(s?.id) && Number.isInteger(s.q) && Array.isArray(s.words) && s.words.every(isStr) && Array.isArray(s.flags)) &&
    Array.isArray(v.log);
  if (!ok) return null;
  const state = { ...v, announced: Array.isArray(v.announced) ? v.announced : [] } as ExamState;
  if (Array.isArray(v.closedGaps)) state.closedGaps = v.closedGaps.filter((g: any) => Number.isFinite(g?.from) && Number.isFinite(g?.to));
  else delete state.closedGaps;
  return state;
}

/** When the exam page was last seen open (written every second while the exam runs, and on
 * closing). Kept apart from the exam state so it is not rewritten every second. */
const ALIVE_KEY = "bolke-likho:alive:v1";

export function markAlive(state: ExamState, t = Date.now()) {
  try {
    localStorage.setItem(ALIVE_KEY, JSON.stringify({ id: examId(state), t }));
  } catch {
    /* storage blocked: a gap after a reload is then not recorded */
  }
}

/** When this exam's page was last seen open, or null if unknown. */
export function lastAlive(state: ExamState): number | null {
  try {
    const v = JSON.parse(localStorage.getItem(ALIVE_KEY) ?? "null");
    return v?.id === examId(state) && Number.isFinite(v.t) ? v.t : null;
  } catch {
    return null;
  }
}

export type ExportKind = "file" | "print";
/** One exam, for the export flag and the results archive. */
export const examId = (s: ExamState) => `${s.startedAt ?? ""}-${s.submittedAt ?? ""}`;

/** Remember that this exam's result was downloaded ("file") or sent to print / Save as PDF ("print"). */
export function markExported(state: ExamState, how: ExportKind) {
  try {
    const before = exportedAs(state);
    // A downloaded file is the stronger proof: printing afterwards does not replace it.
    if (before === "file") return;
    localStorage.setItem(EXPORTED_KEY, JSON.stringify({ id: examId(state), how }));
  } catch {
    /* storage blocked: "New test" will warn, which is the safe side */
  }
}

/** How this exam's result was saved, or null if it never was. */
export function exportedAs(state: ExamState): ExportKind | null {
  try {
    const v = JSON.parse(localStorage.getItem(EXPORTED_KEY) ?? "null");
    return v?.id === examId(state) && (v.how === "file" || v.how === "print") ? v.how : null;
  } catch {
    return null;
  }
}

const isStr = (x: unknown) => typeof x === "string";
/** A config in the shape the screens need (saved state, or the last Setup). */
function validConfig(c: any): c is ExamConfig {
  return (
    Boolean(c) && typeof c === "object" &&
    isStr(c.studentName) && isStr(c.testTitle) && typeof c.minutes === "number" &&
    Array.isArray(c.questions) && c.questions.every((q: any) => Number.isInteger(q?.n) && isStr(q.text)) &&
    Array.isArray(c.glossary) && c.glossary.every((g: any) => isStr(g?.english) && isStr(g.hindi))
  );
}

// The last test's paper and settings, so Setup offers them again for the next student,
// even after a reload. "?reset" and "Demo reset" go back to the demo paper.
const SETUP_KEY = "bolke-likho:setup:v1";

export function saveLastSetup(config: ExamConfig) {
  try {
    localStorage.setItem(SETUP_KEY, JSON.stringify(config));
  } catch {
    /* storage full or blocked: Setup shows the demo paper next time */
  }
}

export function loadLastSetup(): ExamConfig | undefined {
  try {
    const c = JSON.parse(localStorage.getItem(SETUP_KEY) ?? "null");
    return validConfig(c) ? c : undefined;
  } catch {
    return undefined;
  }
}

// English captions for observers on the exam screen: a laptop setting, kept like the voice mode.
const CAPTIONS_KEY = "bolke-likho:captions:v1";
export function loadCaptions(): boolean {
  try {
    return localStorage.getItem(CAPTIONS_KEY) === "on";
  } catch {
    return false;
  }
}
export function saveCaptions(on: boolean) {
  try {
    localStorage.setItem(CAPTIONS_KEY, on ? "on" : "off");
  } catch {
    // storage blocked: the choice just isn't remembered
  }
}

export function clearLastSetup() {
  try {
    localStorage.removeItem(SETUP_KEY);
  } catch {
    /* nothing to clear */
  }
}

/** Clears the saved exam at once; the promise settles once its audio is gone too. */
export function clearState(): Promise<unknown> {
  try {
    localStorage.removeItem(STATE_KEY);
    localStorage.removeItem(EXPORTED_KEY);
  } catch {
    /* storage blocked: there is nothing saved to clear */
  }
  return clearAudio();
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Run one request. A write resolves only once its transaction has committed. */
async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onerror = () => reject(req.error);
      if (mode === "readonly") req.onsuccess = () => resolve(req.result);
      else {
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = () => reject(tx.error);
      }
    });
  } catch {
    return undefined;
  }
}

/** Save a line's clip; true once it is really stored. */
export const saveAudio = async (id: string, blob: Blob): Promise<boolean> =>
  (await withStore("readwrite", (s) => s.put(blob, id))) !== undefined;
export const loadAudio = (id: string) => withStore<Blob>("readonly", (s) => s.get(id) as IDBRequest<Blob>);
export const clearAudio = () => withStore("readwrite", (s) => s.clear());
