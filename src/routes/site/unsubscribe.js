// The unsubscribe pages (final polish D5, R11): where the link at the bottom of an
// email leads.
//
//   GET  /unsubscribe/:token   a plain page (CMS words, noindex: layouts/bare.ejs) that
//                              says what the link stops and offers two buttons. No side
//                              effect at all, so mail scanners and link previews that
//                              open every link change nothing.
//   POST /unsubscribe/:token   either the page's buttons (scope=this|all, with the
//                              visitor CSRF token and the usual Origin check), or a
//                              mail program's one-click unsubscribe (RFC 8058: the body
//                              exactly List-Unsubscribe=One-Click, no token, no cookie;
//                              the one exemption in middleware/csrf.js), which applies
//                              the token's own scope.
//
// The token (services/email-links.js) is the only authorisation. It is checked for
// length first and decrypted (AES-GCM, constant time), and every kind of bad link (too
// long, garbage, tampered, another key, unknown category, older than 400 days) gets the
// same "This link doesn't work" page (410, as an invite link that no longer works).
//
// Rate limit on failures only, defined here rather than in middleware/rateLimits.js:
// one-click POSTs come from mailbox providers' servers, so after a news send many real
// unsubscribes share a few provider addresses and must never be throttled. So:
//   - bad links count per IP (20 per 15 minutes); past that, a bad link gets 429 while a
//     good one still works;
//   - a good link is never throttled per IP; it may act at most 10 times an hour (it can
//     only ever stop its own emails, so the cap only bounds database writes), counted
//     separately for one-click POSTs and for each of the page's two buttons, so a mail
//     program's repeated one-click POSTs never block the person's own "Stop all";
//   - a one-click POST over that cap simply answers 200 (it already acted); a button
//     press over it gets 429 "Please wait", never the "Done" page for a stop that did
//     not run;
//   - below the limit, a one-click POST answers 200 "OK" whether or not the token was
//     good, so the answer tells a guesser nothing, and it answers 200 even when the
//     stop itself fails (the error is logged): a mail program gets the documented answer.
//
// Mounted with the public site routes (no sign-in). Middleware before it: the visitor
// session and CSRF (middleware/csrf.js sets req.oneClickUnsubscribe for a valid RFC 8058
// body and skips the token check only then). What a stop writes is in
// services/email-suppress.js applyUnsubscribe (public links: email_suppressions,
// crm_contacts.newsletter_opt_in, project_followers, audit_log) and services/preferences.js
// turnOffNotification (staff links: user_preferences, audit_log).
//
// The counters below live in this process's memory, so with two instances each keeps
// its own: the limits are per instance, which is enough to bound guessing (a token is
// 2^128-strong anyway) and database writes.

import { createHash } from 'node:crypto';
import { Router } from 'express';
import { ipKeyGenerator } from 'express-rate-limit';
import config from '../../config.js';
import db from '../../db.js';
import logger from '../../logger.js';
import { HttpError } from '../../middleware/errors.js';
import { audit } from '../../services/audit.js';
import { loggableError } from '../../services/email.js';
import { readToken, MAX_TOKEN_LENGTH } from '../../services/email-links.js';
import { applyUnsubscribe } from '../../services/email-suppress.js';
import { NOTIFY_KINDS, turnOffNotification } from '../../services/preferences.js';

const router = Router();

const VIEW = 'public/unsubscribe';
const WORDS = 'emails.unsubscribe_page';
const MINUTE = 60_000;

/** Bad links per IP before they are refused with 429. */
export const FAILURE_LIMIT = Object.freeze({ max: 20, windowMs: 15 * MINUTE });
/** How often one good link may act in an hour (one-click, and each button, apart). */
export const TOKEN_LIMIT = Object.freeze({ max: 10, windowMs: 60 * MINUTE });
const MAX_TRACKED = 50_000;

const failures = new Map();
const tokenUses = new Map();

/** Forget every count (tests only). */
export function resetUnsubscribeLimits() {
  failures.clear();
  tokenUses.clear();
}

/**
 * Count one use of `key` in a fixed window and say whether it is now over `max`. A new
 * window starts when the old one has ended. The map never holds more than MAX_TRACKED
 * keys: expired entries are dropped first, then the oldest one, so a flood of junk
 * tokens cannot grow memory without bound.
 * @returns {boolean} true when this use went over the limit
 */
function bump(map, key, { max, windowMs }, now = Date.now()) {
  let entry = map.get(key);
  if (!entry || entry.resetAt <= now) {
    if (map.size >= MAX_TRACKED) {
      for (const [k, v] of map) if (v.resetAt <= now) map.delete(k);
      if (map.size >= MAX_TRACKED) map.delete(map.keys().next().value);
    }
    entry = { count: 0, resetAt: now + windowMs };
    map.set(key, entry);
  }
  entry.count += 1;
  return entry.count > max;
}

// Is this IP already over the bad-link limit? (Read only: checkToken counts.) The key is
// express-rate-limit's ipKeyGenerator, which groups an IPv6 address by its /56 network
// so one host cannot dodge the limit by changing addresses.
function overFailureLimit(req, now = Date.now()) {
  const entry = failures.get(ipKeyGenerator(req.ip ?? ''));
  return Boolean(entry && entry.resetAt > now && entry.count >= FAILURE_LIMIT.max);
}

/**
 * The token's meaning, or null after counting a failure for this IP. Throws 429 when
 * the IP is already over the failure limit and the token is bad.
 */
function checkToken(req) {
  const raw = String(req.params.token ?? '');
  const token = raw.length > MAX_TOKEN_LENGTH ? null : readToken(raw);
  if (token) return token;
  if (overFailureLimit(req)) {
    throw new HttpError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.');
  }
  bump(failures, ipKeyGenerator(req.ip ?? ''), FAILURE_LIMIT);
  return null;
}

// The per-token counters are keyed by a hash of the token, so the map never holds a
// working link in memory.
const tokenKey = (raw) => createHash('sha256').update(raw).digest('hex');

/**
 * {project} on the page: the project a project-update link is about. Read by id
 * whatever its state now (draft, Recently deleted): the person already had emails about
 * it, and the name tells them what the button stops. A purged project gives ''.
 */
async function projectName(id) {
  if (!id) return '';
  const row = await db('projects').where({ id }).first('name');
  return row?.name ?? '';
}

/**
 * What the page shows for a good link: the kind (a public category or 'staff'), the
 * staff alert's label, the project's name, and whether "Stop all" is offered (public
 * links only: a staff link can only turn off its own alert).
 */
async function describe(token) {
  if (token.type === 'staff') {
    return { kind: 'staff', alert: NOTIFY_KINDS[token.kind]?.label ?? '', project: '', canStopAll: false };
  }
  const project = token.category === 'project_updates' ? await projectName(token.projectId) : '';
  return { kind: token.category, alert: '', project, canStopAll: true };
}

// The one answer for every bad link: 410 Gone and the "This link doesn't work" page,
// telling the person to reply (when MAIL_REPLY_TO is set) or write to SRCA instead.
function renderInvalid(res) {
  res.status(410);
  return res.renderPage(VIEW, { title: res.locals.cms.value(`${WORDS}.invalid_heading`), state: 'invalid', replyTo: Boolean(config.email.replyTo), words: WORDS }, { layout: 'bare' });
}

/**
 * GET /unsubscribe/:token: the question page ("Stop these emails?" with its buttons).
 * Anyone with the link; reads at most one projects row; writes nothing, so a mail
 * scanner opening the link changes nothing. A bad link gets 410 (or 429 when this IP
 * has sent too many bad links).
 */
router.get('/unsubscribe/:token', async (req, res) => {
  // Never cached, never listed: the page is for one person's link.
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  const token = checkToken(req);
  if (!token) return renderInvalid(res);
  const about = await describe(token);
  return res.renderPage(VIEW, { title: res.locals.cms.value(`${WORDS}.meta_title`), state: 'ask', about, words: WORDS, action: `/unsubscribe/${req.params.token}` }, { layout: 'bare' });
});

/**
 * Stop what the token covers. `scope` 'all' (public links only) stops every news,
 * project-update and automatic email to the address; 'this' stops the token's own
 * category (one project for a project-update link).
 */
async function apply(req, token, scope, source) {
  // A staff link: one user_preferences column set to false, audited against the user
  // (no actor: the request has no signed-in user). A user who no longer exists changes
  // nothing and writes no audit row.
  if (token.type === 'staff') {
    await db.transaction(async (trx) => {
      const done = await turnOffNotification(token.userId, token.kind, { trx });
      if (done) {
        await audit(req, { action: 'email.unsubscribe', entityType: 'user', entityId: token.userId, after: { alert: token.kind, source } }, trx);
      }
    });
    return;
  }
  const all = scope === 'all';
  await db.transaction((trx) =>
    applyUnsubscribe(trx, { emailHash: token.emailHash, category: all ? 'all' : token.category, projectId: all ? null : token.projectId, source }, { req }),
  );
}

/**
 * POST /unsubscribe/:token: the stop itself. Two callers:
 *   - a mail program's one-click unsubscribe (req.oneClickUnsubscribe, set by the CSRF
 *     middleware): always 200 "OK" as plain text, stopping the token's own scope;
 *   - the page's buttons (CSRF token and Origin checked as for every form): scope
 *     'this' or 'all', then the "Done" page.
 * Side effects: see apply(). Errors: 410 for a bad link, 429 over a limit.
 */
router.post('/unsubscribe/:token', async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  const raw = String(req.params.token ?? '');

  if (req.oneClickUnsubscribe === true) {
    const token = checkToken(req);
    if (token && !bump(tokenUses, `${tokenKey(raw)}:one_click`, TOKEN_LIMIT)) {
      try {
        await apply(req, token, 'this', 'one_click');
      } catch (err) {
        logger.error({ error: loggableError(err), category: token.category ?? null, kind: token.kind ?? null }, 'unsubscribe: a one-click stop failed');
      }
    }
    return res.status(200).type('text/plain').send('OK');
  }

  const token = checkToken(req);
  if (!token) return renderInvalid(res);
  // Only a public link may stop everything; anything else in `scope` means 'this'.
  const scope = req.body?.scope === 'all' && token.type === 'public' ? 'all' : 'this';
  // Never the "Done" page for a stop that did not run.
  if (bump(tokenUses, `${tokenKey(raw)}:${scope}`, TOKEN_LIMIT)) {
    throw new HttpError(429, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.');
  }
  await apply(req, token, scope, 'link');
  const about = await describe(token);
  return res.renderPage(VIEW, { title: res.locals.cms.value(`${WORDS}.done_heading`), state: 'done', scope, about, words: WORDS }, { layout: 'bare' });
});

export default router;
