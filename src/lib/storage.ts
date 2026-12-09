// Autosave: exam state in localStorage, audio clips in IndexedDB.
// Nothing leaves the device unless the teacher picks the optional Sarvam engine.
import type { ExamState } from "../types";

const STATE_KEY = "bolke-likho:state:v1";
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
  const isStr = (x: unknown) => typeof x === "string";
  const c = v?.config;
  const ok =
    ["ready", "running", "submitted"].includes(v?.status) &&
    Number.isInteger(v.current) &&
    c && typeof c === "object" &&
    isStr(c.studentName) && isStr(c.testTitle) && typeof c.minutes === "number" &&
    Array.isArray(c.questions) && c.questions.every((q: any) => Number.isInteger(q?.n) && isStr(q.text)) &&
    Array.isArray(c.glossary) && c.glossary.every((g: any) => isStr(g?.english) && isStr(g.hindi)) &&
    Array.isArray(v.segments) &&
    v.segments.every((s: any) => isStr(s?.id) && Number.isInteger(s.q) && Array.isArray(s.words) && s.words.every(isStr) && Array.isArray(s.flags)) &&
    Array.isArray(v.log);
  if (!ok) return null;
  return { ...v, announced: Array.isArray(v.announced) ? v.announced : [] } as ExamState;
}

/** Clears the saved exam at once; the promise settles once its audio is gone too. */
export function clearState(): Promise<unknown> {
  try {
    localStorage.removeItem(STATE_KEY);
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
