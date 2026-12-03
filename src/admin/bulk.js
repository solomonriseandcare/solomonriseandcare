// "Select more" on the admin lists (FINAL_POLISH_PROMPT D1): Messages, Contacts, All
// projects, Recently deleted and Open problems. One place says, for every list, which
// actions exist, which capability each needs and whether it needs a sign-in code from
// the last 15 minutes; the lists' own routers run each chosen item through the
// existing per-item service, so every rule and audit row stays as it is.
//
// Not a router (src/routes/admin only holds routers). The owning lane mounts
//
//   router.get('/bulk/confirm', requireCan(<area view>), requireRecentMfa(15), …)   the GET page
//   router.post('/bulk', bulkRequest('messages'), async (req, res) => { … })
//
// and, inside the POST handler:
//
//   const { policy, ids, params } = req.bulk;
//   if (!freshCodeOk(req, res, { needed: needsFreshCode(policy, { count: ids.length }) })) return;
//   const results = await runBulk(ids, (id) => service.archive(id, req.user), { log: req.log });
//   finishBulk(req, res, results);   // flash "3 moved to Spam. 1 skipped: already spam.", 303 back
//
// An action that needs a fresh code (D1): the bar's button posts to /bulk; without
// `confirmed=1` that POST changes nothing and answers 303 to the GET confirmation page
// (which carries requireRecentMfa(15), so an old code goes through /mfa and comes back
// with the choice still in the address). That page posts again with `confirmed=1`, and
// the POST checks the code once more (old: 303 to /mfa, nothing changed). The CSRF
// token is never put in an address; the address carries ids only.
//
// The view side: partials/admin/select-bar.ejs (locals from bulkBarLocals below),
// partials/admin/bulk-confirm.ejs, public/js/admin/select-more.js and the styles in
// public/css/admin-components.css.

import { z } from 'zod';
import { HttpError } from '../middleware/errors.js';
import { can } from '../middleware/roles.js';
import { requireRecentMfa } from '../middleware/auth.js';

/** At most this many items in one go (D1). */
export const BULK_MAX = 100;

/** How recent the sign-in code must be for the actions that need one (DECISIONS §97). */
export const FRESH_CODE_MINUTES = 15;

/** When an action needs a fresh sign-in code. */
export const FRESH_CODE = Object.freeze({
  NEVER: 'never',
  ALWAYS: 'always',
  /** All projects → Delete (R17): more than one project, or any published one. */
  MANY_OR_PUBLISHED: 'many_or_published',
});

/** Messages → Move to (R6): the value posted as `to`, and its words. */
export const MOVE_TO = Object.freeze({ new: 'New', replied: 'Replied', spam: 'Spam' });

/**
 * @typedef {object} BulkAction
 * @property {string} label         the button's words
 * @property {string} capability    roles.js capability, checked before any item runs
 * @property {'never'|'always'|'many_or_published'} freshCode
 * @property {'secondary'|'danger'} kind
 * @property {string|null} icon     sprite id (partials/admin/icons.ejs)
 * @property {string|((params: object) => string)} done  "3 <done>.": archived, moved to Spam
 * @property {string|null} confirm  the confirm dialog's question; {count} = "3 messages"
 * @property {Record<string, readonly string[]>} [params]  extra fields and their allowed values
 * @property {{title: string, button: string, message: string}} [page]  the confirmation
 *   page's words ({count} = "3 messages"), for the actions that have one
 */

/**
 * @typedef {object} BulkList
 * @property {string} home          the list's address; `back` must be this page (any query)
 * @property {readonly [string, string]} noun  one, many
 * @property {'number'|'uuid'} ids
 * @property {Readonly<Record<string, BulkAction>>} actions
 */

const action = (a) => Object.freeze({ freshCode: FRESH_CODE.NEVER, kind: 'secondary', icon: null, confirm: null, ...a });
const list = (l) => Object.freeze({ ...l, noun: Object.freeze([...l.noun]), actions: Object.freeze(l.actions) });

/** Every list's actions (D1 "Per-list actions"). An action not listed is a 422. @type {Readonly<Record<string, BulkList>>} */
export const BULK_LISTS = Object.freeze({
  // Inquiries → Messages (R6). Delete is permanent and admin-only; each service call
  // refuses a message marked spam ("archive it instead").
  messages: list({
    home: '/admin/inquiries',
    noun: ['message', 'messages'],
    ids: 'number',
    actions: {
      move: action({ label: 'Move', capability: 'crm.edit', params: { to: Object.keys(MOVE_TO) }, done: ({ to } = {}) => `moved to ${MOVE_TO[to] ?? to}` }),
      archive: action({ label: 'Archive', capability: 'crm.edit', done: 'archived', confirm: 'Archive {count}? They move to Archived, where you can unarchive them.' }),
      unarchive: action({ label: 'Unarchive', capability: 'crm.edit', icon: 'i-restore', done: 'unarchived' }),
      delete: action({
        label: 'Delete',
        capability: 'data.manage',
        freshCode: FRESH_CODE.ALWAYS,
        kind: 'danger',
        icon: 'i-trash',
        done: 'deleted',
        page: { title: 'Delete {count} for good?', button: 'Delete {count}', message: 'Deleted messages cannot be brought back. A message marked as spam is kept: archive it instead.' },
      }),
    },
  }),
  // Inquiries → Contacts (R7). Delete is the existing privacy delete, admin-only.
  contacts: list({
    home: '/admin/inquiries/contacts',
    noun: ['contact', 'contacts'],
    ids: 'number',
    actions: {
      archive: action({ label: 'Archive', capability: 'crm.edit', done: 'archived', confirm: 'Archive {count}? They leave the list until you choose Show archived.' }),
      unarchive: action({ label: 'Unarchive', capability: 'crm.edit', icon: 'i-restore', done: 'unarchived' }),
      delete: action({
        label: 'Delete',
        capability: 'data.manage',
        freshCode: FRESH_CODE.ALWAYS,
        kind: 'danger',
        icon: 'i-trash',
        done: 'deleted',
        page: { title: 'Delete {count} for good?', button: 'Delete {count}', message: 'Their details and messages are deleted for good. This cannot be undone.' },
      }),
    },
  }),
  // Projects → All projects (R17): to Recently deleted for 30 days.
  projects: list({
    home: '/admin/projects',
    noun: ['project', 'projects'],
    ids: 'number',
    actions: {
      delete: action({
        label: 'Delete',
        capability: 'projects.delete',
        freshCode: FRESH_CODE.MANY_OR_PUBLISHED,
        kind: 'danger',
        icon: 'i-trash',
        done: 'deleted',
        confirm: 'Delete {count}? They move to Recently deleted, where an admin can restore them for 30 days.',
        page: { title: 'Delete {count}?', button: 'Delete {count}', message: 'They leave the website, the map and the field app, and move to Recently deleted, where an admin can restore them for 30 days.' },
      }),
    },
  }),
  // Projects → Recently deleted (R18).
  'deleted-projects': list({
    home: '/admin/projects/deleted',
    noun: ['project', 'projects'],
    ids: 'number',
    actions: {
      restore: action({ label: 'Restore', capability: 'projects.delete', icon: 'i-restore', done: 'restored' }),
      purge: action({
        label: 'Delete for good',
        capability: 'projects.delete',
        freshCode: FRESH_CODE.ALWAYS,
        kind: 'danger',
        icon: 'i-trash',
        done: 'deleted for good',
        page: { title: 'Delete {count} for good?', button: 'Delete {count} for good', message: 'This cannot be undone. Consent records and the Activity history are kept.' },
      }),
    },
  }),
  // University board → Open problems (R29). Archive stays (Recently deleted is Projects only).
  problems: list({
    home: '/admin/board/problems',
    noun: ['problem', 'problems'],
    ids: 'number',
    actions: {
      // Board review (board-requests 7): both change what the public sees, so they ask first (D1).
      close: action({ label: 'Close', capability: 'board.manage', done: 'closed', confirm: 'Close {count}? Teams can no longer apply to them.' }),
      archive: action({ label: 'Archive', capability: 'board.manage', done: 'archived', confirm: 'Archive {count}? They move to Archived, where you can unarchive them.' }),
      unarchive: action({ label: 'Unarchive', capability: 'board.manage', icon: 'i-restore', done: 'unarchived', confirm: 'Unarchive {count}? Each comes back as it was when archived: closed, with its page on the website, or a draft, off the website.' }),
    },
  }),
});

/** A list's settings (throws for a typo, so a wrong key fails in tests). */
export function bulkList(key) {
  const found = Object.hasOwn(BULK_LISTS, key) ? BULK_LISTS[key] : null;
  if (!found) throw new Error(`Unknown bulk list "${key}" (see src/admin/bulk.js)`);
  return found;
}

/** "1 message", "3 messages". */
export function countWords(n, [one, many]) {
  return `${n} ${n === 1 ? one : many}`;
}

// ---------------------------------------------------------------------------------
// Reading a request

const DIGITS = /^[1-9]\d{0,14}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asList = (v) => (v == null || v === '' ? [] : Array.isArray(v) ? v : [v]);
const last = (v) => (Array.isArray(v) ? v.at(-1) : v);
const BASE = 'http://admin.invalid';

/**
 * Where to go back to: `value` when it is this list's own page (with any query), else
 * the list. Never another site or another screen; `select` is dropped so the list
 * comes back with selection off (D1).
 * @param {unknown} value
 * @param {BulkList} bulk
 */
export function safeBulkBack(value, bulk) {
  const fallback = bulk.home;
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  let url;
  try {
    url = new URL(value, BASE);
  } catch {
    return fallback;
  }
  if (url.origin !== BASE || url.pathname.replace(/\/+$/, '') !== bulk.home) return fallback;
  url.searchParams.delete('select');
  const q = url.searchParams.toString();
  return `${bulk.home}${q ? `?${q}` : ''}`;
}

/**
 * Validate a bulk form (the POST body, or the confirmation page's query). Throws a 422
 * HttpError for anything a real form never sends: an unknown action, an id that is not
 * one, more than 100 ids, a missing or unknown parameter. An empty choice passes here
 * (bulkRequest answers it with a message on the list, not an error page).
 * @param {BulkList} bulk
 * @param {Record<string, unknown>} input
 * @returns {{action: string, policy: BulkAction, ids: string[], params: Record<string, string>}}
 */
export function parseBulk(bulk, input = {}) {
  const key = last(input.action);
  if (typeof key !== 'string' || !Object.hasOwn(bulk.actions, key)) {
    throw new HttpError(422, 'invalid_input', 'That action is not available on this list.', { field: 'action' });
  }
  const policy = bulk.actions[key];
  const schema = z
    .array(z.string().regex(bulk.ids === 'uuid' ? UUID : DIGITS, 'Those are not items of this list.'))
    .max(BULK_MAX, `Choose at most ${BULK_MAX} at a time.`);
  const parsed = schema.safeParse(asList(input.ids));
  if (!parsed.success) {
    // Too many is the person's choice, so say so; anything else is not a real form.
    const tooMany = parsed.error.issues.some((i) => i.code === 'too_big');
    throw new HttpError(422, 'invalid_input', tooMany ? `Choose at most ${BULK_MAX} at a time.` : 'Those are not items of this list.', { field: 'ids' });
  }
  const ids = [...new Set(parsed.data.map((id) => (bulk.ids === 'uuid' ? id.toLowerCase() : id)))];
  const params = {};
  for (const [name, allowed] of Object.entries(policy.params ?? {})) {
    const value = last(input[name]);
    if (typeof value !== 'string' || !allowed.includes(value)) throw new HttpError(422, 'invalid_input', 'Choose where to move them.', { field: name });
    params[name] = value;
  }
  return { action: key, policy, ids, params };
}

/** Does this action, for this choice, need a sign-in code from the last 15 minutes? */
export function needsFreshCode(policy, { count = 0, anyPublished = false } = {}) {
  if (policy.freshCode === FRESH_CODE.ALWAYS) return true;
  if (policy.freshCode === FRESH_CODE.MANY_OR_PUBLISHED) return count > 1 || Boolean(anyPublished);
  return false;
}

/** Has this session entered its sign-in code within the window? (requireRecentMfa's rule) */
export function hasFreshCode(req, minutes = FRESH_CODE_MINUTES) {
  const at = Number(req.session?.mfaAt);
  return Boolean(at) && Date.now() - at <= minutes * 60 * 1000;
}

/** The confirmation page's address for this choice: ids and the action only. */
export function confirmHref(confirmPath, { action: key, ids, params = {}, back }) {
  const q = new URLSearchParams();
  q.set('action', key);
  for (const [k, v] of Object.entries(params)) q.set(k, v);
  for (const id of ids) q.append('ids', id);
  if (back) q.set('back', back);
  return `${confirmPath}?${q}`;
}

/**
 * Middleware for a list's POST /bulk. Reads the form into req.bulk {list, listKey,
 * action, policy, ids, params, back}; refuses an unknown action or bad ids (422) and
 * an action the person's role does not cover (403) before any item runs; answers an
 * empty choice with a message on the list (303). The fresh-code check is the
 * handler's (freshCodeOk), because All projects' Delete needs to know whether any
 * chosen project is published.
 * @param {string} listKey  a BULK_LISTS key
 */
export function bulkRequest(listKey) {
  const bulk = bulkList(listKey);
  return (req, res, next) => {
    try {
      const parsed = parseBulk(bulk, req.body ?? {});
      if (!can(req.user, parsed.policy.capability)) throw new HttpError(403, 'forbidden', 'You do not have permission to do that.');
      const back = safeBulkBack(last(req.body?.back), bulk);
      if (!parsed.ids.length) {
        if (req.session) req.session.flash = { type: 'error', message: `Choose at least one ${bulk.noun[0]} first.` };
        return res.redirect(303, back);
      }
      req.bulk = { list: bulk, listKey, ...parsed, back };
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * For the POST, after bulkRequest: may the action run now? When it needs a fresh code,
 * the form must come from the confirmation page (`confirmed=1`; otherwise 303 there)
 * and the code must be recent (otherwise requireRecentMfa's 303 to /mfa, which comes
 * back to the confirmation page). Returns true when the handler may go on; false when
 * the response has been sent and nothing may change.
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {{needed: boolean, confirmPath?: string}} opts  confirmPath: the GET page
 *   (default `<list home>/bulk/confirm`)
 */
export function freshCodeOk(req, res, { needed, confirmPath } = {}) {
  if (!needed) return true;
  const { list: bulk, action: key, ids, params, back } = req.bulk;
  if (last(req.body?.confirmed) !== '1') {
    res.redirect(303, confirmHref(confirmPath ?? `${bulk.home}/bulk/confirm`, { action: key, ids, params, back }));
    return false;
  }
  let passed = false;
  requireRecentMfa(FRESH_CODE_MINUTES)(req, res, () => {
    passed = true;
  });
  return passed;
}

/**
 * The confirmation page's words for a choice: {title, button, message}, with the count
 * filled in ("Delete 3 messages for good?").
 * @param {{list: BulkList, policy: BulkAction, ids: string[]}} choice
 */
export function confirmWords({ list: bulk, policy, ids }) {
  const count = countWords(ids.length, bulk.noun);
  const page = policy.page ?? { title: `${policy.label} {count}?`, button: `${policy.label} {count}`, message: '' };
  const fill = (t) => t.replaceAll('{count}', count);
  return { title: fill(page.title), button: fill(page.button), message: fill(page.message) };
}

/**
 * For the GET confirmation page (mounted after requireRecentMfa(15)): the choice from
 * the address, checked as the POST checks it (422, 403), with its words (confirmWords).
 * An empty choice is a 422 here: the page is only reached with one.
 * @param {import('express').Request} req
 * @param {string} listKey
 */
export function bulkConfirmChoice(req, listKey) {
  const bulk = bulkList(listKey);
  const parsed = parseBulk(bulk, req.query ?? {});
  if (!can(req.user, parsed.policy.capability)) throw new HttpError(403, 'forbidden', 'You do not have permission to do that.');
  if (!parsed.ids.length) throw new HttpError(422, 'invalid_input', `Choose at least one ${bulk.noun[0]} first.`, { field: 'ids' });
  const choice = { list: bulk, listKey, ...parsed, back: safeBulkBack(last(req.query?.back), bulk) };
  return { ...choice, words: confirmWords(choice) };
}

// ---------------------------------------------------------------------------------
// Running the items and saying what happened

/** A refusal's words as the short reason in "1 skipped: already spam". */
function reasonOf(err) {
  const raw = String(err?.details?.reason ?? err?.message ?? '').trim().replace(/[.!]+$/, '');
  return raw ? raw.charAt(0).toLowerCase() + raw.slice(1) : 'not allowed';
}

/**
 * Run `perItem(id)` for each id, one after another, in the order given. Each call is
 * one item through the existing per-item service (its own transaction), so a refusal
 * of one item leaves the others done. A result `{ skipped: 'already spam' }`, or a
 * thrown 4xx HttpError (its `details.reason`, else its message), skips that item. Any
 * other error is logged and stops the run: the rest are not tried.
 * @param {string[]} ids
 * @param {(id: string) => Promise<void|{skipped?: string}>} perItem
 * @param {{log?: {error?: Function}}} [opts]
 * @returns {Promise<Array<{id: string, ok: boolean, reason?: string, failed?: boolean, notTried?: boolean}>>}
 */
export async function runBulk(ids, perItem, { log } = {}) {
  const results = [];
  for (let i = 0; i < ids.length; i += 1) {
    const id = ids[i];
    try {
      const out = await perItem(id);
      if (out && typeof out.skipped === 'string') results.push({ id, ok: false, reason: out.skipped });
      else results.push({ id, ok: true });
    } catch (err) {
      if (err instanceof HttpError && err.status < 500) {
        results.push({ id, ok: false, reason: reasonOf(err) });
        continue;
      }
      log?.error?.({ err, id }, 'bulk action: an item failed; the rest were not tried');
      results.push({ id, ok: false, failed: true, reason: 'something went wrong' });
      for (const rest of ids.slice(i + 1)) results.push({ id: rest, ok: false, notTried: true });
      break;
    }
  }
  return results;
}

/**
 * The status line after a run: "3 moved to Spam. 1 skipped: already spam." or
 * "2 deleted. 3 skipped: 2 already deleted, 1 has university applications."
 * @returns {{type: 'success'|'info'|'error', message: string}}
 */
export function bulkSummary(results, policy, params = {}) {
  const done = results.filter((r) => r.ok).length;
  const doneWords = typeof policy.done === 'function' ? policy.done(params) : policy.done;
  const parts = [done ? `${done} ${doneWords}.` : `Nothing ${doneWords}.`];
  const skipped = results.filter((r) => !r.ok && !r.notTried);
  if (skipped.length) {
    const byReason = new Map();
    for (const r of skipped) byReason.set(r.reason, (byReason.get(r.reason) ?? 0) + 1);
    const reasons = [...byReason].map(([reason, n]) => (byReason.size === 1 ? reason : `${n} ${reason}`));
    parts.push(`${skipped.length} skipped: ${reasons.join(', ')}.`);
  }
  const notTried = results.filter((r) => r.notTried).length;
  if (notTried) parts.push(`${notTried} not tried. Please try again.`);
  const failed = results.some((r) => r.failed);
  return { type: failed || !done ? 'error' : skipped.length ? 'info' : 'success', message: parts.join(' ') };
}

/** Flash the summary and go back to the list with selection off (303). */
export function finishBulk(req, res, results) {
  if (req.session) req.session.flash = bulkSummary(results, req.bulk.policy, req.bulk.params);
  return res.redirect(303, req.bulk.back);
}

// ---------------------------------------------------------------------------------
// The view

/**
 * Locals for partials/admin/select-bar.ejs (pass them as `bulk`): the toggle's two
 * addresses (the list's filters kept), whether selection is on (`?select=1`), the
 * actions this person may use in the order given, and the Move control.
 * @param {import('express').Request} req
 * @param {string} listKey
 * @param {{post: string, actions?: string[], current?: string}} opts
 *   post     the list's POST /bulk address
 *   actions  the action keys this view offers (Messages: ['move', 'archive', 'delete'];
 *            its Archived view: ['unarchive', 'delete']); default: all of the list's
 *   current  the list page's own address with its query (default req.originalUrl)
 */
export function bulkBarLocals(req, listKey, { post, actions, current } = {}) {
  const bulk = bulkList(listKey);
  const here = new URL(current ?? req.originalUrl ?? bulk.home, BASE);
  const selecting = here.searchParams.get('select') === '1';
  here.searchParams.delete('select');
  const offQ = here.searchParams.toString();
  const offHref = `${here.pathname}${offQ ? `?${offQ}` : ''}`;
  here.searchParams.set('select', '1');
  const onHref = `${here.pathname}?${here.searchParams}`;
  const allowed = (actions ?? Object.keys(bulk.actions)).filter((key) => {
    if (!Object.hasOwn(bulk.actions, key)) throw new Error(`Unknown bulk action "${key}" for "${listKey}" (see src/admin/bulk.js)`);
    return can(req.user, bulk.actions[key].capability);
  });
  const moveKey = allowed.find((k) => bulk.actions[k].params?.to);
  return {
    list: listKey,
    post,
    selecting,
    onHref,
    offHref,
    back: safeBulkBack(offHref, bulk),
    noun: { one: bulk.noun[0], many: bulk.noun[1] },
    actions: allowed
      .filter((k) => k !== moveKey)
      .map((k) => {
        const a = bulk.actions[k];
        // An action with a confirmation page needs no dialog in front of it.
        return { value: k, label: a.label, kind: a.kind, icon: a.icon, confirm: a.freshCode === FRESH_CODE.ALWAYS ? null : a.confirm };
      }),
    move: moveKey ? { value: moveKey, label: bulk.actions[moveKey].label, options: Object.entries(MOVE_TO).map(([value, label]) => ({ value, label })) } : null,
    usable: allowed.length > 0,
  };
}
