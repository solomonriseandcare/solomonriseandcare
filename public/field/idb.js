// IndexedDB "srca-field" (§10.6) behind a small promise wrapper. No library: the
// field app's first load must stay under 250 KB (§10.12), and the handful of calls
// below is all the app and the service worker need.
//
// Shared by the page and the service worker (sync.js imports it), so it touches no DOM.

// Bump DB_VERSION only together with a new branch in upgrade(): every phone runs each
// missing step once, in order, the next time the app or the worker opens the database.
const DB_NAME = 'srca-field';
const DB_VERSION = 2;

/** Store names, so a typo fails loudly at the call site instead of opening nothing. */
export const S = Object.freeze({
  meta: 'meta',
  projects: 'projects',
  reports: 'outbox_reports',
  photos: 'outbox_photos',
  consents: 'outbox_consents',
  history: 'history',
  // Not in the §10.6 table: the post being written, photos and consents included.
  // Android often kills the browser while the camera app is open on low-memory phones,
  // and a photo held only in page memory would be lost with it. Keeping the draft here
  // means reopening the app brings it back. One record per person and project.
  drafts: 'drafts',
  // Version 2 (the 2026-12 redesign): Contact us messages waiting to send, and the
  // entries the project screens show (bootstrap `entries`, replaced on every pull).
  help: 'outbox_help',
  entries: 'entries',
});

let opening = null;

/**
 * Build or upgrade the database. Every version-1 store and record shape is kept as it
 * was, so posts, photos and consents queued by the old app send unchanged after the
 * update; version 2 only adds stores.
 */
function upgrade(db, oldVersion) {
  if (oldVersion < 1) createV1(db);
  if (oldVersion < 2) {
    db.createObjectStore(S.help, { keyPath: 'id' }).createIndex('userId', 'userId');
    db.createObjectStore(S.entries, { keyPath: 'id' }).createIndex('projectId', 'projectId');
  }
}

function createV1(db) {
  db.createObjectStore(S.meta);
  db.createObjectStore(S.projects, { keyPath: 'id' });
  const reports = db.createObjectStore(S.reports, { keyPath: 'id' });
  reports.createIndex('userId', 'userId');
  const photos = db.createObjectStore(S.photos, { keyPath: 'id' });
  photos.createIndex('userId', 'userId');
  photos.createIndex('reportId', 'reportId');
  const consents = db.createObjectStore(S.consents, { keyPath: 'id' });
  consents.createIndex('userId', 'userId');
  const history = db.createObjectStore(S.history, { keyPath: 'id' });
  history.createIndex('projectId', 'projectId');
  history.createIndex('createdAt', 'createdAt');
  db.createObjectStore(S.drafts, { keyPath: 'key' });
}

/** The open database (one connection per page or worker). */
export function openDb() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => upgrade(req.result, e.oldVersion);
    req.onsuccess = () => {
      const db = req.result;
      // A newer app version in another tab or the service worker wants to upgrade:
      // let it, and reopen on next use instead of blocking it forever.
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
    req.onblocked = () => {};
  });
  return opening;
}

// A single IDBRequest as a promise (resolves on its own success, not on the commit).
const done = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

/**
 * Run `fn(stores)` in one transaction and resolve when it COMMITS (not when the last
 * request succeeds), so callers only act on data that is really on the phone (§10.6
 * "save to the phone first"). `fn` must only queue IndexedDB requests: awaiting
 * anything else inside it would let the transaction auto-commit early.
 * If `fn` returns an IDBRequest (or an array of them), their results are returned.
 * @template T
 * @param {string|string[]} names
 * @param {'readonly'|'readwrite'} mode
 * @param {(stores: Record<string, IDBObjectStore>) => T} fn
 * @returns {Promise<any>}
 */
export async function tx(names, mode, fn) {
  const db = await openDb();
  const list = Array.isArray(names) ? names : [names];
  return new Promise((resolve, reject) => {
    const t = db.transaction(list, mode);
    const stores = Object.fromEntries(list.map((n) => [n, t.objectStore(n)]));
    let out;
    try {
      out = fn(stores);
    } catch (err) {
      try {
        t.abort();
      } catch {
        /* already finished */
      }
      reject(err);
      return;
    }
    t.oncomplete = () => {
      const val = (r) => (r instanceof IDBRequest ? r.result : r);
      resolve(Array.isArray(out) ? out.map(val) : val(out));
    };
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error ?? new DOMException('Transaction aborted', 'AbortError'));
  });
}

// One-call helpers, each in its own transaction. put() takes an explicit key only for
// the out-of-line `meta` store; the other stores use their keyPath (id or key).
export const get = (store, key) => tx(store, 'readonly', (s) => s[store].get(key));
export const put = (store, value, key) => tx(store, 'readwrite', (s) => s[store].put(value, key));
export const del = (store, key) => tx(store, 'readwrite', (s) => s[store].delete(key));
export const clear = (store) => tx(store, 'readwrite', (s) => s[store].clear());
export const getAll = (store) => tx(store, 'readonly', (s) => s[store].getAll());

/** Every record in `store` whose `index` equals `key`. */
// Used for the outboxes (index userId) so only the signed-in person's rows are read.
export async function getAllBy(store, index, key) {
  const db = await openDb();
  return done(db.transaction(store, 'readonly').objectStore(store).index(index).getAll(key));
}

/** Read-modify-write one record atomically; `change` returns the new value (or undefined to delete). */
export async function update(store, key, change) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, 'readwrite');
    const os = t.objectStore(store);
    let next;
    const r = os.get(key);
    r.onsuccess = () => {
      next = change(r.result);
      // Stores with a keyPath take the key from the record; meta has none and needs it given.
      if (next === undefined) os.delete(key);
      else os.put(next, os.keyPath ? undefined : key);
    };
    t.oncomplete = () => resolve(next);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** Small key/value settings (§10.6 "meta"). */
export const meta = {
  get: (key) => get(S.meta, key),
  set: (key, value) => put(S.meta, value, key),
  del: (key) => del(S.meta, key),
  async getMany(keys) {
    const vals = await tx(S.meta, 'readonly', (s) => keys.map((k) => s[S.meta].get(k)));
    return Object.fromEntries(keys.map((k, i) => [k, vals[i]]));
  },
};
