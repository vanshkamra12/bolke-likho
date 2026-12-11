// Results archive: every submitted exam's finished result file, kept on this laptop
// in its own IndexedDB database. "New test", "?reset" and "Demo reset" clear the
// exam in progress, never this; only "Clear all" on Setup does.
import type { ExamState } from "../types";
import { buildResult } from "./result";
import { examId } from "./storage";

const DB_NAME = "bolke-likho-results";
const INDEX = "index"; // one small entry per result, for the list
const FILES = "files"; // the result HTML (with its audio), read only to download

export interface ArchivedResult {
  id: string;
  studentName: string;
  rollNo: string;
  testTitle: string;
  submittedAt: number;
  code: string;
  filename: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open(DB_NAME, 1);
    } catch (e) {
      return reject(e);
    }
    req.onupgradeneeded = () => {
      req.result.createObjectStore(INDEX, { keyPath: "id" });
      req.result.createObjectStore(FILES);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("results database blocked"));
  });
}

/** Run one transaction; resolves with `get()` once it has committed (strict: on disk). */
async function run<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => () => T): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction([INDEX, FILES], mode, { durability: "strict" });
      const get = work(tx);
      tx.oncomplete = () => resolve(get());
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    });
  } finally {
    db.close();
  }
}

/** Ask the browser not to evict this site's storage when the disk fills up. */
export function requestPersistence() {
  try {
    void navigator.storage?.persist?.().catch(() => {});
  } catch {
    /* not supported: storage is still kept, just not guaranteed */
  }
}

/** Is this exam's result in the archive? */
export async function isArchived(state: ExamState): Promise<boolean> {
  try {
    const id = examId(state);
    return await run("readonly", (tx) => {
      const req = tx.objectStore(INDEX).getKey(id);
      return () => req.result !== undefined;
    });
  } catch {
    return false;
  }
}

/**
 * Build the submitted exam's result file and save it, waiting until the save has
 * committed. True once it is safely stored (or already was).
 */
export async function archiveResult(state: ExamState, loadAudio: (id: string) => Promise<Blob | undefined>): Promise<boolean> {
  if (state.status !== "submitted") return false;
  try {
    if (await isArchived(state)) return true;
    requestPersistence();
    const r = await buildResult(state, loadAudio);
    const entry: ArchivedResult = {
      id: examId(state),
      studentName: state.config.studentName,
      rollNo: state.config.rollNo,
      testTitle: state.config.testTitle,
      submittedAt: state.submittedAt ?? Date.now(),
      code: r.code,
      filename: r.filename,
    };
    await run("readwrite", (tx) => {
      tx.objectStore(INDEX).put(entry);
      tx.objectStore(FILES).put(r.html, entry.id);
      return () => undefined;
    });
    return true;
  } catch {
    return false;
  }
}

/** Every archived result, newest first. Empty if the archive cannot be read. */
export async function listResults(): Promise<ArchivedResult[]> {
  try {
    const all = await run("readonly", (tx) => {
      const req = tx.objectStore(INDEX).getAll();
      return () => req.result as ArchivedResult[];
    });
    return all.sort((a, b) => b.submittedAt - a.submittedAt);
  } catch {
    return [];
  }
}

export async function countResults(): Promise<number> {
  try {
    return await run("readonly", (tx) => {
      const req = tx.objectStore(INDEX).count();
      return () => req.result;
    });
  } catch {
    return 0;
  }
}

/** The saved result file of one entry. */
export async function resultHtml(id: string): Promise<string | undefined> {
  return run("readonly", (tx) => {
    const req = tx.objectStore(FILES).get(id);
    return () => req.result as string | undefined;
  });
}

export async function clearResults(): Promise<void> {
  await run("readwrite", (tx) => {
    tx.objectStore(INDEX).clear();
    tx.objectStore(FILES).clear();
    return () => undefined;
  });
}
