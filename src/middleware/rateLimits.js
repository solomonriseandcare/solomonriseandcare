// Rate limits (§15), one named middleware per row of the table:
//
//   signIn      10 per 15 min per IP and email, and 30 per 15 min per IP (failed
//               attempts; /login, the MFA steps and invite acceptance)
//   forms       5 per hour per IP, and 3 per hour per email (inquiry, application);
//               its halves are also exported for multipart routes (see below)
//   portalLink  3 per hour per IP, and 3 per hour per email address asked for
//   fieldApi    600 per 15 min per signed-in user
//   media       1200 per minute per IP, and 512 MB of file bytes per minute per IP
//               (chargeMediaBytes, counted by routes/media.js once it knows the size)
//   portalPost  progress reports: 20 per hour per IP, 10 per hour per portal link
//   backstop    600 per minute per IP for visitors who are not signed in, for
//               everything without a limit of its own (pages, /api/public, 404s)
//
// Store: express-rate-limit's default in-memory store, one per app instance. With the
// one or two instances SRCA runs (§17), a client spread across both could get at most
// double each limit, which still stops scripted guessing and form spam; a shared store
// (Redis/ElastiCache) would add a paid service and a failure point for no real gain at
// this scale (§15 says to document this). The per-address password lock in
// services/signInThrottle.js is kept the same way; the account-wide lock on wrong
// sign-in codes (services/users.js) is in the database, so it holds across instances.
//
// Limiters keyed by an email address send no RateLimit headers: their count is shared
// by everyone who types that address, so "remaining" would tell anyone whether someone
// else had recently sent an inquiry or application, or asked for a portal link, with it
// (hardening sweep F6). The per-IP halves of the same chains still send theirs.
//
// Use on the route, after any body parser the key depends on:
//   router.post('/login', signIn, handler)
//   router.post('/apply', formsPerIp, upload.single('file'), formsPerEmail, handler)
// On a multipart route the per-IP half goes before multer, so a client already over its
// limit is refused before the server reads (and holds in memory) up to 10 MB of upload;
// only the per-email half needs the parsed body.

import { createHash } from 'node:crypto';
import { rateLimit, ipKeyGenerator, MemoryStore } from 'express-rate-limit';
import { HttpError } from './errors.js';
import { normalizeEmail } from '../services/users.js';

const MINUTE = 60 * 1000;
const stores = [];

// The error handler turns this into the editable "Too many attempts" page, or the JSON
// error shape for /api, so limited requests look like every other error.
function handler(req, res, next, options) {
  next(new HttpError(options.statusCode, 'rate_limited', 'Too many attempts. Please wait a few minutes and try again.'));
}

function limiter(opts) {
  const store = new MemoryStore();
  stores.push(store);
  return rateLimit({
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    store,
    handler,
    ...opts,
  });
}

/** IP part of a key; IPv6 clients are grouped by /56 so one home network is one client. */
const ipKey = (req) => ipKeyGenerator(req.ip ?? '');

/** The email the request is about: the form field, else the person part-way through sign-in. */
function emailOf(req) {
  const fromBody = typeof req.body?.email === 'string' ? req.body.email : '';
  return normalizeEmail(fromBody || req.session?.pending?.email || req.user?.email || '').slice(0, 254);
}

/** Run several limiters as one middleware, stopping at the first that answers. */
function chain(...middlewares) {
  return (req, res, next) => {
    let i = 0;
    const step = (err) => {
      if (err || i === middlewares.length) return next(err);
      middlewares[i++](req, res, step);
    };
    step();
  };
}

/**
 * Sign-in attempts: 10 per 15 minutes per IP + email (the §15 row). Only failures
 * count (a 4xx answer: wrong password, wrong code), so someone who signs in and out
 * all day is never blocked, while guessing is.
 */
const signInPerIpEmail = limiter({
  windowMs: 15 * MINUTE,
  limit: 10,
  skipSuccessfulRequests: true,
  keyGenerator: (req) => `${ipKey(req)}|${emailOf(req)}`,
});

/**
 * The per-IP limit the account lockout sits on top of (§15). Without it one address
 * could spray guesses across every account: ~115 staff × 5 tries before each lockout,
 * every 15 minutes. The cap is 30 wrong credentials, three times the per-email limit,
 * not 10: field staff in one office share a public IP, and Solomon Islands mobile data
 * often puts many phones behind one carrier address, so a training morning where a
 * group sets up accounts together must not shut the whole office out. Only 401 answers
 * count (a wrong password, code or recovery code); a form sent back for a too-short new
 * password (400) or a used invite link (410) is not a guess.
 */
const signInPerIp = limiter({
  windowMs: 15 * MINUTE,
  limit: 30,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => res.statusCode !== 401,
  keyGenerator: ipKey,
});

/** /login, the MFA steps and invite acceptance: both sign-in limits. */
export const signIn = chain(signInPerIp, signInPerIpEmail);

/** The per-IP half of `forms`: 5 per hour. Needs no body, so it can run before multer. */
export const formsPerIp = limiter({ windowMs: 60 * MINUTE, limit: 5, keyGenerator: ipKey });

/** The per-email half of `forms`: 3 per hour. Runs after the body (or multer) is parsed. */
export const formsPerEmail = limiter({
  windowMs: 60 * MINUTE,
  limit: 3,
  standardHeaders: false,
  keyGenerator: (req) => emailOf(req),
  // No email yet (e.g. a malformed post): the per-IP limit still applies.
  skip: (req) => !emailOf(req),
});

/** Public inquiry and application forms: 5 per hour per IP and 3 per hour per email. */
export const forms = chain(formsPerIp, formsPerEmail);

/**
 * Requests for a new portal link (§9.10 "rate-limited"; §15 "3 per hour"). §15 names no
 * key, so both apply. Per address: nobody can flood an applicant's inbox or keep
 * replacing their link from many machines. Per IP: one client can't get around that by
 * changing the address each time, sending a link email (and, for a real applicant, a
 * new link) to address after address. A legitimate applicant needs one request; a
 * shared campus connection would need several applicants locked out of their pages in
 * the same hour to notice it.
 */
const portalLinkPerIp = limiter({ windowMs: 60 * MINUTE, limit: 3, keyGenerator: ipKey });
const portalLinkPerEmail = limiter({
  windowMs: 60 * MINUTE,
  limit: 3,
  standardHeaders: false,
  keyGenerator: (req) => emailOf(req),
  skip: (req) => !emailOf(req),
});

/** "Email me a new link": 3 per hour per IP and 3 per hour per email address. */
export const portalLink = chain(portalLinkPerIp, portalLinkPerEmail);

/**
 * Field sync API calls: 600 per 15 minutes per user (generous: one sync of a full
 * outbox is a report plus a few photos per post). Per user, not per IP, because a whole
 * team may sync through one office connection at once.
 */
export const fieldApi = limiter({
  windowMs: 15 * MINUTE,
  limit: 600,
  keyGenerator: (req) => (req.user ? `user:${req.user.id}` : `ip:${ipKey(req)}`),
});

/** Media downloads: 1200 per minute per IP (a gallery page loads dozens of thumbnails). */
export const media = limiter({ windowMs: MINUTE, limit: 1200, keyGenerator: ipKey });

// ---------------------------------------------------------------------------------
// Hardening pass (harden notes SB-3/F10, F2, SB-4)

// Limiters that send no RateLimit headers get no Retry-After from express-rate-limit
// either; a 429 should still say when to come back.
function quietHandler(req, res, next, options) {
  res.set('Retry-After', String(Math.ceil(options.windowMs / 1000)));
  handler(req, res, next, options);
}

/**
 * File bytes per IP per minute for GET /media/:id (harden note SB-3/F10). The request
 * count above treats a 10 MB PDF like a 20 kB thumbnail, so one client could pull
 * gigabytes a minute through the shared database link and the instance's network.
 * 512 MB a minute is far more than a person needs (Home's tour loads every pin photo at
 * full size, a few MB in all, and repeat visits are 304s, which are not counted) and
 * leaves room for a classroom or a phone carrier's shared address loading the site at
 * once, while a script fetching the largest file in a loop is stopped within seconds.
 * The answer that crosses the line is still sent; the next one waits.
 */
export const MEDIA_BYTES_PER_MINUTE = 512 * 1024 * 1024;
const mediaBytes = new Map(); // ipKey → { resetAt, used }

/**
 * Count a /media answer's bytes against the client's minute.
 * @param {import('express').Request} req
 * @param {number} bytes
 * @param {number} [now]
 * @returns {number|null} null when it may be sent, else seconds until the minute restarts
 */
export function chargeMediaBytes(req, bytes, now = Date.now()) {
  const key = ipKey(req);
  let entry = mediaBytes.get(key);
  if (!entry || entry.resetAt <= now) {
    if (mediaBytes.size > 10_000) for (const [k, e] of mediaBytes) if (e.resetAt <= now) mediaBytes.delete(k);
    entry = { resetAt: now + MINUTE, used: 0 };
    mediaBytes.set(key, entry);
  }
  if (entry.used >= MEDIA_BYTES_PER_MINUTE) return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  entry.used += Math.max(0, bytes);
  return null;
}

/**
 * A progress report from the applicant's private page (harden note F2): 20 per hour per
 * IP and 10 per hour per portal link, checked before the upload is read, so a client
 * over either is refused before the server holds up to 30 MB of files for it. A team
 * sends one report per milestone, again after "Request changes", and the odd retry
 * after a send-back; nobody honest gets near these.
 */
const portalPostPerIp = limiter({ windowMs: 60 * MINUTE, limit: 20, keyGenerator: ipKey });
const portalPostPerLink = limiter({
  windowMs: 60 * MINUTE,
  limit: 10,
  standardHeaders: false,
  handler: quietHandler,
  // The link's hash, never the link itself: it is a secret.
  keyGenerator: (req) => `link:${createHash('sha256').update(String(req.params?.token ?? '')).digest('hex')}`,
});
export const portalPost = chain(portalPostPerIp, portalPostPerLink);

/**
 * The backstop (harden note SB-4): 600 requests a minute per IP from visitors who are
 * not signed in, for everything without a limit of its own: public pages,
 * /api/public/*, the session API, 404s. Ten a second is far beyond a person browsing
 * (static files are served before this and never counted) and far below what a scraper
 * or a flood needs. Signed-in people are not counted: reaching a session takes a
 * password (and a code, for staff), and staff screens such as the Data screen or the
 * visual editor's source lookups can fire bursts no visitor would. The field sync and
 * media have their own limits, and the cheap health probe is answered before this
 * runs. No RateLimit headers on every page; a 429 still has Retry-After.
 */
export const backstop = limiter({
  windowMs: MINUTE,
  limit: 600,
  standardHeaders: false,
  handler: quietHandler,
  keyGenerator: (req) => `ip:${ipKey(req)}`,
  skip: (req) => Boolean(req.user) || req.path.startsWith('/api/field/') || req.path.startsWith('/media/') || req.path.startsWith('/api/health'),
});

/** Forget every count (tests only: each test file shares one process and one store). */
export async function resetRateLimits() {
  mediaBytes.clear();
  await Promise.all(stores.map((s) => s.resetAll()));
}
