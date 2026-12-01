// Cross-site request forgery protection (§15), two independent checks on every
// request that can change something (anything but GET, HEAD, OPTIONS):
//
// 1. Origin/Referer must be this site. Browsers attach Origin to every cross-site POST
//    and scripts cannot remove it, so a forged request from another site is refused
//    here before any token is looked at. app.js sends Referrer-Policy: same-origin
//    (not no-referrer) precisely so our own forms keep sending a real Origin.
//    A request with neither header (curl, server-to-server, very old browsers) passes
//    this check and must still present the token.
//
// 2. Synchronizer token: one random value per session, rendered into every form as
//    the hidden input `_csrf` (admin fetch calls send it as `X-CSRF-Token`). A
//    cross-site page cannot read it, so it cannot forge a request that carries it.
//
// Field sync APIs (/api/field) skip the token. Their requests are queued on the phone
// and replayed by the service worker, sometimes days later and after the session was
// renewed, so they cannot carry a token that was current when they were created.
// They are protected instead by:
//   - the session cookie, which is SameSite=Lax, so other sites' POSTs arrive without it;
//   - the `X-SRCA-Client: field` header: a custom header makes any cross-origin request
//     "non-simple", so the browser sends a CORS preflight first, and we never answer
//     preflights, so the real request is never sent;
//   - a JSON or multipart body (an HTML form can't send JSON at all); and
//   - the Origin check above whenever the browser sends Origin (it does for these).
// Without the header, an /api/field request is treated like any other and needs the token.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import config from '../config.js';
import { HttpError } from './errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The session's token, created on first use. */
function sessionToken(req) {
  if (!req.session) return '';
  req.session.csrfToken ??= randomBytes(32).toString('base64url');
  return req.session.csrfToken;
}

/**
 * res.locals.csrfToken is a lazy value: the token (and so the session row that stores
 * it) is only created when a template actually prints it. Anonymous visitors reading
 * pages without a form therefore get no cookie and leave no row in `session`; a page
 * with a form (contact, sign-in) creates one, which it needs anyway. It behaves as a
 * string in `<%= csrfToken %>`, template literals, String() and JSON.
 */
class LazyToken {
  #req;
  constructor(req) {
    this.#req = req;
  }
  toString() {
    return sessionToken(this.#req);
  }
  toJSON() {
    return this.toString();
  }
  [Symbol.toPrimitive]() {
    return this.toString();
  }
}

/** Origins this deployment answers on: the configured public one and the one the browser used. */
function isOwnOrigin(req, origin) {
  if (origin === config.publicOrigin) return true;
  // The browser's own view of where the page came from. Also covers a second host name
  // (e.g. the *.elasticbeanstalk.com address before DNS moves) and local ports. Safe:
  // a cross-site request has the attacker's Origin, which never matches our Host.
  return origin === `${req.protocol}://${req.get('host')}`;
}

function originProblem(req) {
  const origin = req.get('Origin');
  if (origin !== undefined) {
    // "null" comes from sandboxed frames, file: pages and some cross-site redirects.
    return origin !== 'null' && isOwnOrigin(req, origin) ? null : 'cross-origin request';
  }
  const referer = req.get('Referer');
  if (referer !== undefined) {
    try {
      return isOwnOrigin(req, new URL(referer).origin) ? null : 'cross-origin referer';
    } catch {
      return 'unreadable referer';
    }
  }
  return null;
}

/** The token the request presents: header, form field, or (multipart only) query string. */
function presentedToken(req) {
  const header = req.get('X-CSRF-Token');
  if (header) return header;
  if (typeof req.body?._csrf === 'string') return req.body._csrf;
  // Multipart bodies are parsed by multer inside the upload route, after this check
  // runs, so a plain HTML upload form puts the token in its action URL instead
  // (action="/path?_csrf=…"). Query strings are stripped from our logs (logger.scrubUrl)
  // and Referrer-Policy keeps them on this site.
  if (req.is('multipart/form-data') && typeof req.query?._csrf === 'string') return req.query._csrf;
  return null;
}

function fail(reason) {
  return new HttpError(403, 'csrf_failed', 'This form has expired or came from another site. Reload the page and try again.', { reason });
}

/**
 * Sets res.locals.csrfToken for forms and validates every non-GET request.
 * Failure → 403 `csrf_failed` (JSON for /api, the shared 403 page otherwise).
 * @type {import('express').RequestHandler}
 */
export function csrf(req, res, next) {
  res.locals.csrfToken = new LazyToken(req);
  if (SAFE_METHODS.has(req.method)) return next();

  const problem = originProblem(req);
  if (problem) return next(fail(problem));

  if (req.path.startsWith('/api/field/') && req.get('X-SRCA-Client') === 'field') {
    if (!req.is(['application/json', 'multipart/form-data'])) {
      return next(new HttpError(415, 'unsupported_type', 'Field requests must send JSON or a multipart upload.'));
    }
    return next();
  }

  const expected = req.session?.csrfToken;
  const given = presentedToken(req);
  if (!expected || !given || !safeEqual(expected, given)) return next(fail(expected ? 'token mismatch' : 'no token in session'));
  next();
}

export default csrf;
