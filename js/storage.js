// Paint — the shelf.
//
// One document is kept between visits: IndexedDB when it is there, localStorage
// as the fallback. Nothing leaves the device.

const DB_NAME = "paint";
const STORE_NAME = "documents";
const KEY = "current";
const FALLBACK = "paint.document";

function openDatabase() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB is not available."));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB refused to open."));
  });
}

function transaction(db, mode, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, mode);
    const store = tx.objectStore(STORE_NAME);
    let request;
    try {
      request = work(store);
    } catch (error) {
      reject(error);
      return;
    }
    tx.oncomplete = () => resolve(request ? request.result : undefined);
    tx.onerror = () => reject(tx.error || new Error("The document store failed."));
    tx.onabort = () => reject(tx.error || new Error("The document store stopped."));
  });
}

export async function saveDocument(doc) {
  return saveAt(KEY, doc, FALLBACK);
}

export async function loadDocument() {
  return loadAt(KEY, FALLBACK);
}

/** Screens keeps its document beside the painting, under its own key. */
export async function saveUiDocument(doc) {
  return saveAt("ui", doc, "paint.ui");
}

export async function loadUiDocument() {
  return loadAt("ui", "paint.ui");
}

/** The one page both modes edit.
 *
 * A page is stored in a small versioned record so two stores can be compared:
 * { version: 2, savedAt, doc }. Older raw page documents are still accepted.
 */
export async function savePageDocument(doc) {
  const record = { version: 2, savedAt: new Date().toISOString(), doc };
  return saveAt("page", record, "paint.page");
}

function pageCandidate(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const doc = value.version === 2 ? value.doc : value;
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return null;
  if (doc.format !== "page" && doc.format !== "paint" && doc.format !== "ui") return null;
  if (value.version === 2) {
    const time = Date.parse(value.savedAt);
    return { doc, time: Number.isFinite(time) ? time : 0 };
  }
  return { doc: value, time: 0 };
}

export async function loadPageDocument() {
  const [fromDb, fromFallback] = await Promise.all([
    readAt("page").catch(() => null),
    readFallback("paint.page").catch(() => null),
  ]);
  const candidates = [pageCandidate(fromDb), pageCandidate(fromFallback)].filter(Boolean);
  if (!candidates.length) return null;
  candidates.sort((left, right) => right.time - left.time);
  return candidates[0].doc;
}

/** Named page snapshots kept beside the page on the device shelf. */
export async function saveSnapshots(list) {
  return saveAt("snapshots", list, "paint.snapshots");
}

export async function loadSnapshots() {
  return loadAt("snapshots", "paint.snapshots");
}

/** Recent pages shown on the start screen, kept beside the current page. */
export async function saveRecentPages(list) {
  return saveAt("recent", list, "paint.recent");
}

export async function loadRecentPages() {
  return loadAt("recent", "paint.recent");
}

async function readAt(key) {
  const db = await openDatabase();
  const value = await transaction(db, "readonly", (store) => store.get(key));
  db.close();
  return value || null;
}

async function readFallback(fallbackKey) {
  const raw = localStorage.getItem(fallbackKey);
  return raw ? JSON.parse(raw) : null;
}

async function saveAt(key, doc, fallbackKey) {
  try {
    const db = await openDatabase();
    await transaction(db, "readwrite", (store) => store.put(doc, key));
    db.close();
    return true;
  } catch (error) {
    try {
      localStorage.setItem(fallbackKey, JSON.stringify(doc));
      return true;
    } catch (fallbackError) {
      return false;
    }
  }
}

async function loadAt(key, fallbackKey) {
  try {
    const db = await openDatabase();
    const value = await transaction(db, "readonly", (store) => store.get(key));
    db.close();
    if (value) return value;
  } catch (error) {
    // Falls through to localStorage.
  }
  try {
    const raw = localStorage.getItem(fallbackKey);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    return null;
  }
}

export async function clearDocument() {
  try {
    const db = await openDatabase();
    await transaction(db, "readwrite", (store) => store.delete(KEY));
    db.close();
  } catch (error) {
    // Nothing to clean.
  }
  try {
    localStorage.removeItem(FALLBACK);
  } catch (error) {
    // Nothing to clean.
  }
}
