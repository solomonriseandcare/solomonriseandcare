// The outbox and sync engine (§10.7). The page and the service worker both import this
// module and run the same code: the page on open, `online`, visibility, a timer and
// "Sync now"; the service worker on Background Sync. A Web Lock makes sure only one of
// them sends at a time, so two runs can never post the same photo twice in parallel.
//
// Rules that shape everything below:
// - Save to the phone first (§10.6). Nothing leaves the outbox until the server answers
//   2xx AND echoes the same ID. A captive Wi-Fi portal answers 200 with its own HTML;
//   without the echo check that would count as "sent" and the post would be lost.
// - Order (§10.7 rule 5): consents (one batch), then every report oldest first, then the
//   photos one request each. Reports are tiny and carry the numbers, so on a weak signal
//   all of them get through before the first photo starts, and a dropped connection
//   only restarts the photo in flight.
// - Every ID is made on the phone and every endpoint is idempotent on it, so retrying
//   after a timeout (when the server may already have the data) is always safe.
// - No DOM: this file also runs inside the service worker.

import { S, tx, getAllBy, meta, update } from './idb.js';
import { APP_VERSION } from './version.js';
import { placesExpired, hasPlace, withoutPlace, withoutMapKey } from './places.js';

export const CHANNEL_NAME = 'srca-field';
export const SYNC_TAG = 'srca-outbox';
/** The service worker's cover-thumbnail cache (§10.11); emptied on sign-out with the rest. */
export const THUMB_CACHE = 'srca-field-thumbs';
const LOCK_NAME = 'srca-sync';

// §10.7 rule 4, in seconds; the last value repeats. Each wait gets ±20 % jitter so a
// whole team coming back into signal doesn't retry in lockstep.
const BACKOFF_S = [15, 30, 60, 120, 300, 600, 900];
const PING_MS = 5_000; // §10.7 rule 3
const REPORT_MS = 20_000; // §10.7 rule 8
const PHOTO_MS = 90_000; // §10.7 rule 8
const BOOTSTRAP_MS = 30_000; // not in §10.7: bootstrap is a few KB of JSON, so a report-sized wait plus margin
const THUMB_MS = 20_000;
/** Thumbnails warmed into the service worker's cache after each download (offline project screens). */
const WARM_MAX = 150;
const WARM_DAYS = 30;
const HISTORY_KEEP_MS = 60 * 24 * 60 * 60 * 1000; // §10.6: history pruned after 60 days

const FIELD_HEADERS = { 'X-SRCA-Client': 'field' };
const inWorker = typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope;

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL_NAME) : null;
function emit(type, detail = {}) {
  channel?.postMessage({ type, ...detail });
}

/** Why a sync run stopped early. Anything else thrown is a bug and is treated as "unreachable". */
class SyncStop extends Error {
  /** @param {'unreachable'|'signed_out'|'forbidden'} kind */
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

// ---------------------------------------------------------------------------------
// HTTP

async function request(url, { method = 'GET', json, form, headers = {}, timeoutMs }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const init = { method, headers: { ...headers }, signal: ctrl.signal, credentials: 'same-origin', cache: 'no-store' };
  if (json !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(json);
  } else if (form) {
    init.body = form;
  }
  try {
    return await fetch(url, init);
  } catch {
    // Offline, DNS, connection reset or our own timeout: all mean "try again later".
    throw new SyncStop('unreachable');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What a response means for the item that was sent.
 * 401 and server/transport trouble stop the whole run (§10.7 rule 7: "stop and keep
 * everything"); 409 and the other 4xx answers are about this one item and will not
 * change by retrying, so the item is parked as an error and the run moves on.
 * @returns {'ok'|'conflict'|'rejected'}
 */
function outcome(res) {
  if (res.status === 401) throw new SyncStop('signed_out');
  if (res.ok) return 'ok';
  if (res.status === 409) return 'conflict';
  if (res.status === 408 || res.status === 429 || res.status >= 500) throw new SyncStop('unreachable');
  return 'rejected';
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

async function errorCode(res) {
  const body = await readJson(res);
  return body?.error?.code ?? `http_${res.status}`;
}

/**
 * The server's daily caps per account (services/field-quota.js): 429 with one of these
 * codes is not "can't reach SRCA" but "not today". The item stays queued, that kind
 * waits until Retry-After, and the rest of the run (posts, the download) carries on.
 * Any other 429 (the request limit) still stops the run, as before.
 */
const QUOTA_HOLDS = { upload_quota: 'photoHoldUntil', too_many_messages: 'helpHoldUntil' };
const HOLD_MAX_S = 24 * 60 * 60;

/** For a quota 429: the meta key to set and until when; otherwise null (the body is read only for a 429). */
async function quotaHold(res) {
  if (res.status !== 429) return null;
  const key = QUOTA_HOLDS[await errorCode(res)];
  if (!key) return null;
  const s = Number(res.headers.get('Retry-After'));
  return { key, until: Date.now() + (Number.isFinite(s) && s > 0 ? Math.min(s, HOLD_MAX_S) : 3600) * 1000 };
}

/** True while the server asked this phone to hold back a kind of item (quotaHold). */
async function holding(key) {
  return ((await meta.get(key)) || 0) > Date.now();
}

async function ping() {
  const res = await request('/api/health', { timeoutMs: PING_MS });
  const body = res.ok ? await readJson(res) : null;
  // A portal page or a proxy error is not SRCA: only our own answer counts as a connection.
  if (!body?.ok) throw new SyncStop('unreachable');
}

// ---------------------------------------------------------------------------------
// Who is signed in

/** First word of the display name: "Welcome, {first name}!" (§10.2). */
export const firstNameOf = (displayName) => String(displayName ?? '').trim().split(/\s+/)[0] ?? '';

/** Field app users: the field role, or admin "for testing" (§4). */
export const canUseField = (roles) => Array.isArray(roles) && (roles.includes('field') || roles.includes('admin'));

/**
 * Make `serverUser` the phone's current user. A different person than last time gets
 * none of the previous person's cached projects or history (§10.10). Outboxes are
 * never touched here: every outbox row carries its userId, and only the signed-in
 * person's rows are ever sent.
 * @returns {Promise<{id:number, firstName:string, roles:string[]}>}
 */
export async function adoptUser(serverUser) {
  const current = await meta.get('user');
  const user = {
    id: serverUser.id,
    firstName: firstNameOf(serverUser.displayName),
    displayName: serverUser.displayName ?? current?.displayName ?? '',
    email: serverUser.email ?? (current?.id === serverUser.id ? current?.email : null) ?? null,
    roles: serverUser.roles ?? [],
  };
  if (current && current.id !== user.id) await clearCachedData();
  if (!current || current.id !== user.id || current.firstName !== user.firstName || current.displayName !== user.displayName || current.email !== user.email || String(current.roles) !== String(user.roles)) {
    await meta.set('user', user);
    if (!current || current.id !== user.id) emit('user-changed', { userId: user.id });
  }
  await meta.set('authState', 'ok');
  return user;
}

/**
 * Sign-out, user switch and a session the server ended (§10.10): drop everything the
 * account was shown (projects with their exact points and addresses, entries, history,
 * the bootstrap with the map tile address and its key, the cover-thumbnail cache);
 * keep every outbox and draft, so nothing the person made is lost.
 */
export async function clearCachedData() {
  await tx([S.projects, S.history, S.entries, S.meta], 'readwrite', (s) => {
    s[S.projects].clear();
    s[S.history].clear();
    s[S.entries].clear();
    for (const k of ['user', 'bootstrap', 'bootstrapEtag', 'lastSyncAt', 'lastSyncedAt', 'syncFailures', 'nextRetryAt', 'projectVisits', 'prefsPending', 'lastHelpPhone', 'photoHoldUntil', 'helpHoldUntil', 'placesWiped']) s[S.meta].delete(k);
  });
  await globalThis.caches?.delete(THUMB_CACHE).catch(() => {});
}

/**
 * A phone that has not synced for 30 days (places.js): the projects' exact points and
 * addresses and the satellite map key leave IndexedDB on the next open; the outboxes,
 * drafts and everything else stay, and meta placesWiped makes the Projects home say so
 * in one line until the next download brings them back (applyBootstrap).
 * @param {number} [now] ms
 * @returns {Promise<boolean>} true when something was wiped
 */
export async function wipeStalePlaces(now = Date.now()) {
  const m = await meta.getMany(['lastSyncedAt', 'lastSyncAt', 'bootstrap']);
  if (!placesExpired(m, now)) return false;
  let wiped = false;
  await tx([S.projects, S.meta], 'readwrite', (s) => {
    const all = s[S.projects].getAll();
    all.onsuccess = () => {
      for (const p of all.result) {
        if (!hasPlace(p)) continue;
        s[S.projects].put(withoutPlace(p));
        wiped = true;
      }
    };
    if (m.bootstrap?.settings?.mapTiles) {
      s[S.meta].put(withoutMapKey(m.bootstrap), 'bootstrap');
      wiped = true;
    }
  });
  if (wiped) await meta.set('placesWiped', now);
  return wiped;
}

/**
 * The server ended this phone's session or took its field access away: deactivated,
 * "Sign out all devices", a password reset, the field role removed, the idle or
 * absolute session limit. What the account was shown goes (clearCachedData: exact
 * points, addresses, the tile key); the outboxes stay and send after the next sign-in,
 * which also brings the projects back. Only ever called on an answer from SRCA itself
 * (a 401, `user: null`, a 403 or roles without field access), never because SRCA could
 * not be reached, so work with no signal carries on as before (§10.10).
 * @param {'signed_out'|'forbidden'} authState what the gate says
 */
export async function forgetEndedSession(authState) {
  await clearCachedData();
  await meta.set('authState', authState);
}

async function sessionUser() {
  const res = await request('/api/auth/session', { timeoutMs: PING_MS });
  if (!res.ok) throw new SyncStop(res.status === 401 ? 'signed_out' : 'unreachable');
  const body = await readJson(res);
  if (!body || !('user' in body)) throw new SyncStop('unreachable');
  if (!body.user) throw new SyncStop('signed_out');
  if (!canUseField(body.user.roles)) {
    // A different person without field access signed in on this phone: the previous
    // person's cached projects and history must not stay on their screen (§10.10).
    // authState is written before the page hears "user-changed", so it shows the
    // right gate; the outboxes stay, as on every user switch.
    const current = await meta.get('user');
    if (current && current.id !== body.user.id) {
      await meta.set('authState', 'forbidden');
      await clearCachedData();
      emit('user-changed', { userId: null });
    }
    throw new SyncStop('forbidden');
  }
  return adoptUser(body.user);
}

/**
 * End the server session that a sign-out made while offline could not reach (§10.10).
 * Without this, the still-valid cookie would quietly sign the person back in.
 */
async function finishPendingLogout() {
  const res = await request('/api/auth/session', { timeoutMs: PING_MS });
  const body = res.ok ? await readJson(res) : null;
  if (body?.user && body.csrfToken) {
    const out = await request('/logout', { method: 'POST', json: {}, headers: { ...FIELD_HEADERS, 'X-CSRF-Token': body.csrfToken }, timeoutMs: REPORT_MS });
    if (!out.ok && out.status !== 401) throw new SyncStop('unreachable');
  }
  await meta.del('pendingLogout');
}

// ---------------------------------------------------------------------------------
// Outbox reads shared with the page

const byCreated = (a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0);

/** The signed-in person's outbox, oldest first. */
export async function outboxFor(userId) {
  const [reports, photos, help] = await Promise.all([getAllBy(S.reports, 'userId', userId), getAllBy(S.photos, 'userId', userId), getAllBy(S.help, 'userId', userId)]);
  reports.sort(byCreated);
  help.sort(byCreated);
  return { reports, photos, help };
}

/**
 * Counts for the banner and the badge (§10.8).
 * posts: posts the server hasn't received yet; photos: photos not yet confirmed;
 * items: posts with anything still to send (the badge); held: photos waiting for Wi-Fi.
 */
export async function queueSummary(userId) {
  if (userId == null) return { posts: 0, photos: 0, help: 0, items: 0, held: 0, heldBytes: 0, errors: 0 };
  const { reports, photos, help } = await outboxFor(userId);
  const held = photos.filter((p) => p.state === 'held_wifi');
  return {
    posts: reports.filter((r) => r.state !== 'sent').length,
    photos: photos.filter((p) => p.state !== 'sent').length,
    help: help.length,
    // The Sync badge: posts with anything still to send, and Contact us messages.
    items: reports.length + help.length,
    held: held.length,
    heldBytes: held.reduce((n, p) => n + (p.bytes || 0), 0),
    errors: reports.filter((r) => r.state === 'error').length + photos.filter((p) => p.state === 'error').length + help.filter((h) => h.state === 'error').length,
  };
}

// ---------------------------------------------------------------------------------
// Sending

async function setFields(store, id, fields) {
  return update(store, id, (rec) => (rec ? { ...rec, ...fields } : rec));
}

async function sendConsents(userId) {
  const items = (await getAllBy(S.consents, 'userId', userId)).filter((c) => c.state === 'saved' || c.state === 'sending');
  if (!items.length) return;
  const res = await request('/api/field/consents', { method: 'POST', json: items.map((c) => c.payload), headers: FIELD_HEADERS, timeoutMs: REPORT_MS });
  const result = outcome(res);
  if (result === 'ok') {
    const body = await readJson(res);
    if (!Array.isArray(body?.accepted)) throw new SyncStop('unreachable');
    const accepted = new Set(body.accepted);
    const rejected = new Set(Array.isArray(body.rejected) ? body.rejected : []);
    // Confirmed consents leave the outbox at once: the report and photos only refer to
    // them by ID, and the server now holds the record. A rejected ID belongs to someone
    // else's record; resending can't fix that, so it waits for support like a 409.
    await tx(S.consents, 'readwrite', (s) => {
      for (const c of items) {
        if (accepted.has(c.id)) s[S.consents].delete(c.id);
        else if (rejected.has(c.id)) s[S.consents].put({ ...c, state: 'error', lastError: 'id_conflict' });
      }
    });
    return;
  }
  const code = await errorCode(res);
  await tx(S.consents, 'readwrite', (s) => {
    for (const c of items) s[S.consents].put({ ...c, state: 'error', lastError: code });
  });
}

/** True when any of these consents is still waiting in this person's outbox. */
async function hasUnsentConsents(userId, ids = []) {
  if (!ids.length) return false;
  const wanted = new Set(ids);
  const items = await getAllBy(S.consents, 'userId', userId);
  return items.some((c) => wanted.has(c.id) && (c.state === 'saved' || c.state === 'sending'));
}

/** The JSON the server expects (§11.2). The outbox keeps the phone's own bookkeeping apart. */
function reportBody(r) {
  const p = r.payload;
  const body = {
    id: p.revisionOf ?? r.id,
    projectId: r.projectId,
    entryType: p.entryType,
    visitDate: p.visitDate,
    deviceCreatedAt: r.createdAt,
    note: p.note || null,
    checkinIds: p.checkinIds,
    metrics: p.metrics,
    consentIds: p.consentIds,
    // §11.2 step 2: the photo requirement is checked against the photos the report
    // declares, because the photos themselves arrive after it.
    photoIds: p.photoIds,
    planAsOf: p.planAsOf ?? null,
    appVersion: APP_VERSION,
  };
  // A Fix from the new app has no GPS of the original visit: leaving it out keeps the
  // stored one (the server's revision rule). Old outbox rows always carry one.
  if (p.gps) body.gps = p.gps;
  // Posts from the new forms say which form they came from (Entry, Photos, Story); the
  // server then checks project indicators instead of check-in rules. Old outbox rows
  // have no form and take the old path unchanged.
  if (p.form) body.form = p.form;
  if (p.form === 'story') body.aboutName = p.aboutName || null;
  // The worker took the check-in off with the form's × (or a 1.0 draft ticked its own,
  // todo.js postLinks): the server links it to no other. Older outbox rows leave it out.
  if (p.noAutoLink === true) body.noAutoLink = true;
  if (p.revisionOf) Object.assign(body, { revisionId: p.revisionId, baseVersion: p.baseVersion });
  return body;
}

async function sendReports(userId) {
  const { reports } = await outboxFor(userId);
  for (const r of reports) {
    if (r.state !== 'saved' && r.state !== 'sending') continue;
    await setFields(S.reports, r.id, { state: 'sending' });
    emit('outbox-changed');
    const rev = r.payload.revisionOf;
    const url = rev ? `/api/field/reports/${encodeURIComponent(rev)}/revisions` : '/api/field/reports';
    let res;
    let result;
    let code = null;
    try {
      res = await request(url, { method: 'POST', json: reportBody(r), headers: FIELD_HEADERS, timeoutMs: REPORT_MS });
      result = outcome(res);
      if (result === 'rejected') {
        code = await errorCode(res);
        // A post saved while this run was already past its consent batch can reach
        // the server before its own consents. The server says consent_not_found; that
        // is fixed by sending the batch now and trying once more, not by parking the
        // post as an error for good (§10.7 rule 7 is about answers retrying can't fix).
        if (code === 'consent_not_found' && (await hasUnsentConsents(userId, r.payload.consentIds))) {
          await sendConsents(userId);
          res = await request(url, { method: 'POST', json: reportBody(r), headers: FIELD_HEADERS, timeoutMs: REPORT_MS });
          result = outcome(res);
          code = null;
        }
      }
    } catch (err) {
      await setFields(S.reports, r.id, { state: 'saved', attempts: (r.attempts || 0) + 1, lastError: err.kind ?? 'unreachable' });
      throw err;
    }
    if (result === 'ok') {
      const body = await readJson(res);
      const echoed = rev ? body?.revisionId === r.payload.revisionId || body?.id === rev : body?.id === r.id;
      if (!echoed) {
        await setFields(S.reports, r.id, { state: 'saved', attempts: (r.attempts || 0) + 1, lastError: 'no_echo' });
        throw new SyncStop('unreachable');
      }
      await setFields(S.reports, r.id, {
        state: 'sent',
        sentAt: new Date().toISOString(),
        attempts: (r.attempts || 0) + 1,
        lastError: null,
        serverStatus: body.status ?? 'pending_review',
        serverVersion: Number.isInteger(body.version) ? body.version : null,
        // A revision built on an old version is kept for an editor to choose (§9.7).
        conflict: body.conflict === true || body.isConflict === true,
      });
    } else {
      // 409: same ID, different content (§10.7 rule 7). Never delete; staff sort it out.
      if (result === 'conflict') code = 'conflict';
      else code ??= await errorCode(res);
      await setFields(S.reports, r.id, { state: 'error', attempts: (r.attempts || 0) + 1, lastError: code });
    }
    emit('outbox-changed');
  }
}

/** True when photos may use this connection (§10.7 rule 6: unknown counts as "not Wi-Fi"). */
export function onWifi() {
  return globalThis.navigator?.connection?.type === 'wifi';
}

/**
 * True when this phone can say whether it is on Wi-Fi (Chrome on Android). An iPhone
 * (no navigator.connection) or a desktop browser (no connection.type) can't, and there
 * "Wi-Fi only" would hold every photo for good, so it is hidden in Settings and
 * ignored (final sweep FP-3).
 */
export function canTellWifi() {
  return typeof globalThis.navigator?.connection?.type === 'string';
}

/** "Wi-Fi only" as it applies on this phone. */
async function wifiOnlyHere() {
  return (await meta.get('wifiOnly')) === true && canTellWifi();
}

async function sendPhotos(userId, { allowMobileData }) {
  const { reports, photos } = await outboxFor(userId);
  const order = new Map(reports.map((r, i) => [r.id, i]));
  const sentReports = new Map(reports.filter((r) => r.state === 'sent').map((r) => [r.id, r]));
  const queue = photos
    .filter((p) => ['waiting', 'uploading', 'held_wifi'].includes(p.state) && sentReports.has(p.reportId))
    .sort((a, b) => order.get(a.reportId) - order.get(b.reportId) || (a.takenAt < b.takenAt ? -1 : a.takenAt > b.takenAt ? 1 : 0));
  if (!queue.length) return;
  // Over the account's daily allowance: the photos wait on the phone (quotaHold).
  if (await holding('photoHoldUntil')) return;

  if ((await wifiOnlyHere()) && !allowMobileData && !onWifi()) {
    // Reports already went (they are tiny); photos wait for Wi-Fi or for "Send now".
    await tx(S.photos, 'readwrite', (s) => {
      for (const p of queue) if (p.state !== 'held_wifi') s[S.photos].put({ ...p, state: 'held_wifi' });
    });
    emit('outbox-changed');
    return;
  }

  for (let i = 0; i < queue.length; i += 1) {
    const p = queue[i];
    const report = sentReports.get(p.reportId);
    emit('sync-progress', { photo: i + 1, total: queue.length });
    await setFields(S.photos, p.id, { state: 'uploading' });
    emit('outbox-changed');

    const form = new FormData();
    form.append('photo', p.blob, `${p.id}.jpg`);
    form.append('thumb', p.thumb, `${p.id}-thumb.jpg`);
    form.append(
      'meta',
      JSON.stringify({
        reportId: report.payload.revisionOf ?? report.id,
        sha256: p.sha256,
        width: p.width,
        height: p.height,
        takenAt: p.takenAt,
        peopleInPhoto: p.peopleInPhoto,
        keepInternal: p.keepInternal,
        consentIds: p.consentIds,
      }),
    );

    let res;
    let result;
    try {
      res = await request(`/api/field/photos/${encodeURIComponent(p.id)}`, { method: 'PUT', form, headers: FIELD_HEADERS, timeoutMs: PHOTO_MS });
      const hold = await quotaHold(res);
      if (hold) {
        await setFields(S.photos, p.id, { state: 'waiting', attempts: (p.attempts || 0) + 1, lastError: 'upload_quota' });
        await meta.set(hold.key, hold.until);
        emit('outbox-changed');
        return;
      }
      result = outcome(res);
    } catch (err) {
      // Only this photo starts over next time (§10.7 rule 5.3); the ones before it are done.
      await setFields(S.photos, p.id, { state: 'waiting', attempts: (p.attempts || 0) + 1, lastError: err.kind ?? 'unreachable' });
      throw err;
    }
    if (result === 'ok') {
      const body = await readJson(res);
      if (body?.id !== p.id) {
        await setFields(S.photos, p.id, { state: 'waiting', attempts: (p.attempts || 0) + 1, lastError: 'no_echo' });
        throw new SyncStop('unreachable');
      }
      // The full-size blob is the bulk of the queue's storage, so free it the moment the
      // server has it; the thumbnail stays for the history list (§10.7 rule 5.4).
      await setFields(S.photos, p.id, { state: 'sent', blob: null, attempts: (p.attempts || 0) + 1, lastError: null });
    } else {
      const code = result === 'conflict' ? 'conflict' : await errorCode(res);
      await setFields(S.photos, p.id, { state: 'error', attempts: (p.attempts || 0) + 1, lastError: code });
    }
    emit('outbox-changed');
  }
}

/**
 * Contact us messages (brief §1.7), oldest first, one request each with their picture.
 * Sent even with "Wi-Fi only" on: a help message is urgent and small (design D9).
 */
async function sendHelp(userId) {
  const items = (await getAllBy(S.help, 'userId', userId)).filter((h) => h.state === 'saved' || h.state === 'sending').sort(byCreated);
  if (!items.length || (await holding('helpHoldUntil'))) return;
  for (const h of items) {
    await setFields(S.help, h.id, { state: 'sending' });
    const form = new FormData();
    form.append(
      'meta',
      JSON.stringify({
        id: h.id,
        message: h.payload.message,
        ...(h.payload.phone ? { phone: h.payload.phone } : {}),
        ...(h.picture && h.sha256 ? { sha256: h.sha256 } : {}),
        deviceCreatedAt: h.createdAt,
        appVersion: APP_VERSION,
      }),
    );
    if (h.picture) form.append('picture', h.picture, `${h.id}.jpg`);
    if (h.picture && h.thumb) form.append('thumb', h.thumb, `${h.id}-thumb.jpg`);
    let res;
    let result;
    try {
      res = await request('/api/field/help', { method: 'POST', form, headers: FIELD_HEADERS, timeoutMs: PHOTO_MS });
      const hold = await quotaHold(res);
      if (hold) {
        await setFields(S.help, h.id, { state: 'saved', attempts: (h.attempts || 0) + 1, lastError: 'too_many_messages' });
        await meta.set(hold.key, hold.until);
        emit('outbox-changed');
        return;
      }
      result = outcome(res);
    } catch (err) {
      await setFields(S.help, h.id, { state: 'saved', attempts: (h.attempts || 0) + 1, lastError: err.kind ?? 'unreachable' });
      throw err;
    }
    if (result === 'ok') {
      const body = await readJson(res);
      if (body?.id !== h.id) {
        await setFields(S.help, h.id, { state: 'saved', attempts: (h.attempts || 0) + 1, lastError: 'no_echo' });
        throw new SyncStop('unreachable');
      }
      await tx(S.help, 'readwrite', (s) => s[S.help].delete(h.id));
      // pictureSkipped: the account sent its day's photos; the words arrived without it.
      emit('help-sent', { id: h.id, pictureSkipped: body.pictureSkipped === true });
    } else {
      const code = result === 'conflict' ? 'conflict' : await errorCode(res);
      await setFields(S.help, h.id, { state: 'error', attempts: (h.attempts || 0) + 1, lastError: code });
    }
    emit('outbox-changed');
  }
}

/**
 * The language and text size the person chose on this phone, for their account
 * (brief §1.6). A newer tap made while this was on its way stays pending.
 */
async function sendPrefs(userId) {
  const pending = await meta.get('prefsPending');
  if (!pending || pending.userId !== userId) return;
  const res = await request('/api/field/prefs', {
    method: 'PUT',
    json: { language: pending.language, textSize: pending.textSize, changedAt: pending.changedAt },
    headers: FIELD_HEADERS,
    timeoutMs: REPORT_MS,
  });
  const result = outcome(res);
  // An answer retrying can't change (a server without the route, a refused value) is
  // dropped too: a preference must never block the queue.
  if (result === 'ok' || result === 'rejected' || result === 'conflict') {
    await update(S.meta, 'prefsPending', (cur) => (cur && cur.changedAt === pending.changedAt ? undefined : cur));
  }
}

/** A post whose report and photos are all confirmed moves to history (§10.7 rule 5.4). */
async function finishPosts(userId) {
  const { reports, photos } = await outboxFor(userId);
  for (const r of reports) {
    if (r.state !== 'sent') continue;
    const mine = photos.filter((p) => p.reportId === r.id).sort((a, b) => (a.takenAt < b.takenAt ? -1 : 1));
    if (mine.some((p) => p.state !== 'sent')) continue;
    const historyId = r.payload.revisionOf ?? r.id;
    await tx([S.reports, S.photos, S.history], 'readwrite', (s) => {
      const prev = s[S.history].get(historyId);
      prev.onsuccess = () => {
        const old = prev.result;
        const { revisionOf, revisionId, baseVersion, ...payload } = r.payload;
        s[S.history].put({
          id: historyId,
          userId,
          projectId: r.projectId,
          // A fixed post keeps its place (and its first date) in the list.
          createdAt: old?.createdAt ?? r.createdAt,
          checkins: r.checkins ?? old?.checkins ?? [],
          thumbs: [...(old?.thumbs ?? []), ...mine.map((p) => p.thumb)],
          payload: { ...payload, photoIds: [...new Set([...(old?.payload?.photoIds ?? []), ...(payload.photoIds ?? [])])] },
          serverStatus: r.serverStatus ?? 'pending_review',
          reviewComment: null,
          version: r.serverVersion ?? (old ? (old.version ?? 1) + 1 : 1),
          conflict: r.conflict === true,
          sentAt: r.sentAt,
        });
        for (const p of mine) s[S.photos].delete(p.id);
        s[S.reports].delete(r.id);
      };
    });
    emit('outbox-changed');
  }
}

// ---------------------------------------------------------------------------------
// Pulling (§10.7 rule 5.5)

async function fetchThumb(url) {
  try {
    const res = await request(url, { timeoutMs: THUMB_MS });
    if (!res.ok) return null;
    const type = res.headers.get('Content-Type') ?? '';
    return type.startsWith('image/') ? await res.blob() : null;
  } catch {
    return null; // a missing cover never fails a sync
  }
}

async function applyBootstrap(body) {
  const projects = Array.isArray(body.projects) ? body.projects : [];
  const existing = new Map((await tx(S.projects, 'readonly', (s) => s[S.projects].getAll())).map((p) => [p.id, p]));
  const settings = body.settings ?? {};

  // Covers are fetched before the write so the store is replaced in one transaction;
  // an unchanged cover URL reuses the blob already on the phone.
  const covers = new Map();
  for (const p of projects) {
    const old = existing.get(p.id);
    if (!p.coverThumbUrl) continue;
    if (old?.coverThumbUrl === p.coverThumbUrl && old.coverThumb) covers.set(p.id, old.coverThumb);
    else covers.set(p.id, await fetchThumb(p.coverThumbUrl));
  }

  const m = await meta.getMany(['wifiOnly', 'prefsPending', 'user']);
  const wifiOnly = m.wifiOnly;
  const statuses = new Map((body.myReports ?? []).map((r) => [r.id, r]));
  const entries = Array.isArray(body.entries) ? body.entries : null;
  const u = body.user ?? {};
  // The account's language and text size, unless a change made on this phone is still
  // waiting to be sent (that one wins, design D11).
  const prefs = u.prefs && !(m.prefsPending && m.prefsPending.userId === u.id) ? u.prefs : null;

  await tx([S.projects, S.meta, S.history, S.entries], 'readwrite', (s) => {
    // The bootstrap is the full list of the person's assigned projects (§11.2), so a
    // project that is missing has been unassigned and leaves the phone.
    s[S.projects].clear();
    for (const p of projects) s[S.projects].put({ ...p, coverThumb: covers.get(p.id) ?? null });
    s[S.meta].put(
      {
        settings: {
          photoMaxPx: Number(settings.photoMaxPx) || 1600,
          photoQuality: Number(settings.photoQuality) || 0.7,
          wifiOnlyDefault: settings.wifiOnlyDefault === true,
          upcomingDays: Number(settings.upcomingDays) || 14,
          mapTiles: settings.mapTiles && typeof settings.mapTiles.url === 'string' ? { url: settings.mapTiles.url, attribution: String(settings.mapTiles.attribution ?? '') } : null,
        },
        metricDefinitions: body.metricDefinitions ?? [],
        entryTypeDefaults: body.entryTypeDefaults ?? {},
        serverTime: body.serverTime ?? null,
        today: typeof body.today === 'string' ? body.today : null,
        // Whether this server sends `entries` (an older one does not; the screens then
        // fall back to the phone's own history).
        hasEntries: entries !== null,
        user: { email: u.email ?? null, phone: u.phone ?? null, initials: u.initials ?? null, displayName: u.displayName ?? null },
      },
      'bootstrap',
    );
    // The places a 30-day wipe took (wipeStalePlaces) are back.
    s[S.meta].delete('placesWiped');
    if (entries) {
      s[S.entries].clear();
      for (const e of entries) s[S.entries].put(e);
    }
    if (m.user && m.user.id === u.id && (u.email || u.displayName)) {
      s[S.meta].put({ ...m.user, email: u.email ?? m.user.email ?? null, displayName: u.displayName ?? m.user.displayName }, 'user');
    }
    if (prefs) {
      if (['en', 'pis'].includes(prefs.language)) s[S.meta].put(prefs.language, 'language');
      if (['small', 'normal', 'large'].includes(prefs.textSize)) s[S.meta].put(prefs.textSize, 'textSize');
    }
    // "Wi-Fi only" is set per phone (§10.7 rule 6); the admin's default applies until
    // the person changes it.
    if (wifiOnly === undefined) s[S.meta].put(settings.wifiOnlyDefault === true, 'wifiOnly');

    const hist = s[S.history].getAll();
    hist.onsuccess = () => {
      const cutoff = new Date(Date.now() - HISTORY_KEEP_MS).toISOString();
      for (const h of hist.result) {
        if (h.createdAt < cutoff) {
          s[S.history].delete(h.id);
          continue;
        }
        const st = statuses.get(h.id);
        if (!st) continue;
        s[S.history].put({
          ...h,
          serverStatus: st.status ?? h.serverStatus,
          reviewComment: st.reviewComment ?? null,
          version: Number.isInteger(st.version) ? st.version : h.version,
          // The editor has decided once the status moves on from the conflict.
          conflict: h.conflict && (st.status ?? h.serverStatus) === 'pending_review',
        });
      }
    };
  });
}

async function pullBootstrap() {
  const m = await meta.getMany(['lastSyncAt', 'bootstrapEtag']);
  const url = m.lastSyncAt ? `/api/field/bootstrap?since=${encodeURIComponent(m.lastSyncAt)}` : '/api/field/bootstrap';
  const res = await request(url, { headers: { ...FIELD_HEADERS, ...(m.bootstrapEtag ? { 'If-None-Match': m.bootstrapEtag } : {}) }, timeoutMs: BOOTSTRAP_MS });
  if (res.status === 304) return;
  const result = outcome(res);
  if (result !== 'ok') throw new SyncStop(res.status === 403 ? 'forbidden' : 'unreachable');
  const body = await readJson(res);
  if (!body || typeof body !== 'object') throw new SyncStop('unreachable');
  await applyBootstrap(body);
  await meta.set('bootstrapEtag', res.headers.get('ETag') ?? null);
  // The server's clock, not the phone's: phones in the field are often hours off.
  await meta.set('lastSyncAt', typeof body.serverTime === 'string' ? body.serverTime : new Date().toISOString());
  emit('data-changed');
}

/**
 * Put recent thumbnails in the service worker's cache while there is signal, so the
 * project screens show photos offline (design §3.6). Best effort: a failure here never
 * fails a run.
 */
let warming = false;
async function warmThumbs() {
  if (warming) return;
  warming = true;
  try {
    if (!globalThis.caches || globalThis.navigator?.connection?.saveData) return;
    if ((await wifiOnlyHere()) && !onWifi()) return;
    const [projects, entries] = await Promise.all([tx(S.projects, 'readonly', (s) => s[S.projects].getAll()), tx(S.entries, 'readonly', (s) => s[S.entries].getAll())]);
    const since = new Date(Date.now() - WARM_DAYS * 86_400_000).toISOString().slice(0, 10);
    const ids = [];
    for (const p of projects) ids.push(...(p.photoIds ?? []).slice(0, 6));
    for (const e of entries) if ((e.visitDate ?? '') >= since) ids.push(...(e.photoIds ?? []));
    const cache = await caches.open(THUMB_CACHE);
    let n = 0;
    for (const id of [...new Set(ids)]) {
      if (n >= WARM_MAX) break;
      n += 1;
      const url = `/media/${encodeURIComponent(id)}?size=thumb`;
      if (await cache.match(url)) continue;
      const res = await request(url, { timeoutMs: THUMB_MS }).catch(() => null);
      if (res?.ok && (res.headers.get('Content-Type') ?? '').startsWith('image/')) await cache.put(url, res);
    }
  } catch {
    /* thumbnails are a nicety */
  } finally {
    warming = false;
  }
}

// ---------------------------------------------------------------------------------
// Running

async function recordFailure() {
  const failures = ((await meta.get('syncFailures')) || 0) + 1;
  const base = BACKOFF_S[Math.min(failures - 1, BACKOFF_S.length - 1)] * 1000;
  const nextRetryAt = Date.now() + Math.round(base * (0.8 + Math.random() * 0.4));
  await meta.set('syncFailures', failures);
  await meta.set('nextRetryAt', nextRetryAt);
  return nextRetryAt;
}

/**
 * Ask the browser to run the outbox again when it has a connection, even if the app is
 * closed by then (§10.7 rule 1). Called after every Post and every failed run. Quietly
 * does nothing where Background Sync doesn't exist (only Chromium has it).
 */
export async function registerBackgroundSync() {
  try {
    const reg = inWorker ? self.registration : await navigator.serviceWorker?.getRegistration('/field/');
    await reg?.sync?.register(SYNC_TAG);
  } catch {
    /* not supported, or the user blocked it: the page's own triggers still run */
  }
}

async function syncOnce({ trigger = 'auto', allowMobileData = false, ignoreBackoff = false } = {}) {
  const nextRetryAt = (await meta.get('nextRetryAt')) || 0;
  if (!ignoreBackoff && nextRetryAt > Date.now()) return { status: 'backoff', nextRetryAt };
  emit('sync-start', { trigger });
  try {
    await ping();
    if (await meta.get('pendingLogout')) {
      await finishPendingLogout();
      emit('sync-end', { ok: false, reason: 'signed_out' });
      return { status: 'signed_out' };
    }
    const user = await sessionUser();
    await sendConsents(user.id);
    await sendReports(user.id);
    await sendHelp(user.id);
    await sendPhotos(user.id, { allowMobileData });
    await sendPrefs(user.id);
    await finishPosts(user.id);
    await pullBootstrap();
    await finishPosts(user.id);
    await tx(S.meta, 'readwrite', (s) => {
      s[S.meta].put(0, 'syncFailures');
      s[S.meta].put(0, 'nextRetryAt');
      s[S.meta].put(Date.now(), 'lastSyncedAt');
    });
    const summary = await queueSummary(user.id);
    emit('sync-end', { ok: true, summary });
    return { status: 'ok', summary };
  } catch (err) {
    const kind = err instanceof SyncStop ? err.kind : 'unreachable';
    if (kind === 'signed_out' || kind === 'forbidden') {
      // §10.7 rule 7: stop and keep every outbox. Not a connection problem, so no
      // backoff: the next run after signing in goes straight through. Both kinds are
      // SRCA's own answer (the ping above got through; a 401, `user: null`, a 403 or
      // roles without field access), so the projects, their exact points and addresses
      // and the tile key leave the phone now (forgetEndedSession); the page hears
      // sync-end, finds nobody signed in and shows the gate.
      await forgetEndedSession(kind);
      emit('sync-end', { ok: false, reason: kind });
      return { status: kind };
    }
    if (!(err instanceof SyncStop)) console.error('srca-field sync failed', err);
    const next = await recordFailure();
    emit('sync-end', { ok: false, reason: 'unreachable', nextRetryAt: next });
    // In the service worker the browser's own Background Sync retry takes over (the
    // caller rejects); registering again from inside the sync event would refire it at
    // once and spin while the server is down.
    if (!inWorker) await registerBackgroundSync();
    return { status: 'failed', nextRetryAt: next };
  }
}

let localRun = null;

/**
 * Triggers that bring new work (a post or Contact us message just saved, a language
 * change, "Sync now"). When another run holds the lock, it may already be past the step
 * that sends that work, so one more run is queued for when it ends; otherwise the work
 * would wait for the 2-minute timer.
 */
const FOLLOW_UP_TRIGGERS = new Set(['post', 'prefs', 'sync-now']);
let queued = null;
/** @returns {Promise<{status: string}>} the queued run's result */
function followUp(opts) {
  if (queued) return queued;
  queued = navigator.locks
    .request(LOCK_NAME, () => syncOnce({ ...opts, trigger: `${opts.trigger}-follow-up` }))
    .then((result) => {
      if (result?.status === 'ok') warmThumbs();
      return result;
    })
    .catch(() => ({ status: 'failed' }))
    .finally(() => {
      queued = null;
    });
  return queued;
}

/**
 * Run the outbox once (§10.7). Only one run at a time across the page and the service
 * worker; a second caller gets `{status:'busy'}` and the running one carries on.
 * @param {{trigger?: string, allowMobileData?: boolean, ignoreBackoff?: boolean, wait?: boolean}} [opts]
 *   allowMobileData: the person said yes to "Send N photos using mobile data?".
 *   ignoreBackoff: "Sync now", app open, `online` and Background Sync go now (§10.7 rule 4
 *   lets "Sync now" reset the wait); timers wait for it.
 *   wait: when another run holds the lock, answer with the follow-up run's result
 *   instead of 'busy' (Send uses it to say "Sent" or "Saved").
 * @returns {Promise<{status: 'ok'|'busy'|'backoff'|'failed'|'signed_out'|'forbidden', nextRetryAt?: number}>}
 */
export async function runSync(opts = {}) {
  if (opts.trigger === 'sync-now') await meta.set('syncFailures', 0);
  if (globalThis.navigator?.locks?.request) {
    const result = await navigator.locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => (lock ? syncOnce(opts) : { status: 'busy' }));
    // Thumbnails for offline project screens, outside the lock so they never hold up
    // the outbox, and only from the open app (the worker's runs are for the outbox).
    if (result.status === 'ok' && !inWorker) warmThumbs();
    if (result.status === 'busy' && !inWorker && FOLLOW_UP_TRIGGERS.has(opts.trigger)) {
      const later = followUp(opts);
      if (opts.wait) return later;
    }
    return result;
  }
  // No Web Locks (very old browsers): at least never overlap within this context.
  if (localRun) return { status: 'busy' };
  localRun = syncOnce(opts);
  try {
    return await localRun;
  } finally {
    localRun = null;
  }
}

/** True while some context holds the sync lock (the update prompt waits for it, §10.11). */
export async function syncRunning() {
  if (!globalThis.navigator?.locks?.query) return localRun !== null;
  const { held } = await navigator.locks.query();
  return held.some((l) => l.name === LOCK_NAME);
}
