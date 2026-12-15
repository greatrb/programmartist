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
  try {
    const db = await openDatabase();
    await transaction(db, "readwrite", (store) => store.put(doc, KEY));
    db.close();
    return true;
  } catch (error) {
    try {
      localStorage.setItem(FALLBACK, JSON.stringify(doc));
      return true;
    } catch (fallbackError) {
      return false;
    }
  }
}

export async function loadDocument() {
  try {
    const db = await openDatabase();
    const value = await transaction(db, "readonly", (store) => store.get(KEY));
    db.close();
    if (value) return value;
  } catch (error) {
    // Falls through to localStorage.
  }
  try {
    const raw = localStorage.getItem(FALLBACK);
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
