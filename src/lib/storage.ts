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
    const raw = localStorage.getItem(STATE_KEY);
    return raw ? (JSON.parse(raw) as ExamState) : null;
  } catch {
    return null;
  }
}

export function clearState() {
  try {
    localStorage.removeItem(STATE_KEY);
  } catch {
    /* storage blocked: there is nothing saved to clear */
  }
  void clearAudio();
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function withStore<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  try {
    const db = await openDb();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return undefined;
  }
}

export const saveAudio = (id: string, blob: Blob) => withStore("readwrite", (s) => s.put(blob, id));
export const loadAudio = (id: string) => withStore<Blob>("readonly", (s) => s.get(id) as IDBRequest<Blob>);
export const clearAudio = () => withStore("readwrite", (s) => s.clear());
