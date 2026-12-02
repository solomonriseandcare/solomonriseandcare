// Rate limits (§15), one named middleware per row of the table:
//
//   signIn      10 per 15 min per IP and email, and 30 per 15 min per IP (failed
//               attempts; /login, the MFA steps and invite acceptance)
//   forms       5 per hour per IP, and 3 per hour per email (inquiry, application);
//               its halves are also exported for multipart routes (see below)
//   portalLink  3 per hour per IP, and 3 per hour per email address asked for
//   fieldApi    600 per 15 min per signed-in user
//   media       1200 per minute per IP
//
// Store: express-rate-limit's default in-memory store, one per app instance. With the
// one or two instances SRCA runs (§17), a client spread across both could get at most
// double each limit, which still stops scripted guessing and form spam; a shared store
// (Redis/ElastiCache) would add a paid service and a failure point for no real gain at
// this scale (§15 says to document this). The account lockout in services/users.js is
// in the database, so it holds across instances regardless.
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

/** Forget every count (tests only: each test file shares one process and one store). */
export async function resetRateLimits() {
  await Promise.all(stores.map((s) => s.resetAll()));
}
