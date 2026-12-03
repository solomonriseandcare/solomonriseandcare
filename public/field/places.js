// Exact places on a phone that stopped syncing (field app 2.2.0, R46, LE C.1 #7). A
// project's exact point and address are staff-only (brief §1.3, house rule 9): they
// reach the phone for its field team, and leave it on sign-out (sync.js
// clearCachedData). A phone left in a drawer, lost or handed on without signing out
// would keep them for ever, so one that has not synced for 30 days wipes them (and the
// satellite map key) on the next open, and the exact position of every post in its
// history (the worker's own spot at a project, house rule 9: field_reports.gps_* are
// staff-only; 2.2.0 no longer keeps it there, sync.js finishPosts, but 2.1.x did).
// Outboxes and drafts stay: nothing the worker made is lost, and the next sync brings
// the places back. Pure: no DOM, no IndexedDB, so `node --test` imports it with an
// injected clock.
//
// Who calls it: state.js wipeStalePlaces at app start (app.js), which writes the
// results to IndexedDB; tested in tests/api/field-client.test.js.

/** How long a phone keeps exact places without a sync. */
export const PLACES_KEEP_DAYS = 30;
const PLACES_KEEP_MS = PLACES_KEEP_DAYS * 24 * 60 * 60 * 1000;

/**
 * When the phone last synced, in ms: the end of its last good run (meta lastSyncedAt,
 * the phone's clock), else the server time of its last download (meta lastSyncAt).
 * @param {{lastSyncedAt?: number|null, lastSyncAt?: string|null}} m
 * @returns {number|null}
 */
export function lastSyncMs({ lastSyncedAt = null, lastSyncAt = null } = {}) {
  if (Number(lastSyncedAt) > 0) return Number(lastSyncedAt);
  const t = Date.parse(lastSyncAt ?? '');
  return Number.isFinite(t) ? t : null;
}

/**
 * True when the phone has synced before and not for more than 30 days.
 * @param {{lastSyncedAt?: number|null, lastSyncAt?: string|null}} m
 * @param {number} [now] ms (injected in tests)
 */
export function placesExpired(m, now = Date.now()) {
  const last = lastSyncMs(m);
  return last !== null && now - last > PLACES_KEEP_MS;
}

/** True when a cached project still holds an exact point or an address. */
export const hasPlace = (p) => p?.exactLat != null || p?.exactLon != null || Boolean(p?.address);

/** A cached project without its exact point and address. */
export const withoutPlace = (p) => ({ ...p, exactLat: null, exactLon: null, address: null });

/** The cached bootstrap without the satellite map's address and key. */
export function withoutMapKey(boot) {
  if (!boot || typeof boot !== 'object') return boot;
  return { ...boot, settings: { ...(boot.settings ?? {}), mapTiles: null } };
}

/** True when a history record still holds the exact position its post was sent from. */
export const hasGps = (h) => {
  const g = h?.payload?.gps;
  return Boolean(g) && (g.lat != null || g.lon != null || g.accuracy != null);
};

/** A history record without its post's exact position (the status is kept: captured, denied…). */
export function withoutGps(h) {
  if (!hasGps(h)) return h;
  return { ...h, payload: { ...h.payload, gps: { status: h.payload.gps.status ?? 'unavailable' } } };
}
