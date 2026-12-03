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
// 2. A token rendered into every form as the hidden input `_csrf` (admin fetch calls
//    send it as `X-CSRF-Token`). A cross-site page cannot read it, so it cannot forge a
//    request that carries it. Two kinds:
//    - Signed-in people (and a sign-in part-way through MFA): a synchronizer token,
//      one random value kept in their session.
//    - Visitors: a signed double-submit token, so that opening a page with a form no
//      longer stores anything (hardening sweep AUTH-4 / SB-2: every cookieless GET of
//      /login or /contact used to insert a 24-hour row into the session table, with no
//      limit). The browser gets a random value in an HttpOnly cookie (srca.csrf,
//      __Host-srca.csrf in production) and the form gets HMAC(SESSION_SECRET, that
//      value). A POST must bring both; another site can neither read the cookie nor
//      compute the HMAC. A session row is only written when a POST has something to
//      keep (a sign-in, a sent-back form's answers, a flash message), and POSTs are
//      rate-limited. Visitor tokens are never accepted from a signed-in session.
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
//
// The one-click unsubscribe (final polish D5, RFC 8058) is the single other exemption,
// and it is narrow: only POST /unsubscribe/<token> whose body is exactly
// `List-Unsubscribe=One-Click` (form-encoded, or one multipart field) skips the Origin
// and token checks. Mail programs send it from their own servers, with no cookie and no
// form, when someone presses their built-in "Unsubscribe" button; the opaque link token
// (services/email-links.js) is the authorisation, and it can only stop the emails it
// was made for. The unsubscribe page's own buttons post with the visitor token and the
// usual Origin check like every other form.

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import config from '../config.js';
import { HttpError } from './errors.js';
import { VISITOR_SESSION_MS } from './auth.js';

/** The visitor token's cookie. __Host- in production for the same reason as the session's. */
export const VISITOR_CSRF_COOKIE = config.isProd ? '__Host-srca.csrf' : 'srca.csrf';
// Prefixed to the nonce before the HMAC, so this MAC can never be confused with another
// use of SESSION_SECRET (express-session signs its cookie with it too); v1 allows a change.
const VISITOR_CONTEXT = 'srca:csrf:v1:';
// 32 random bytes in base64url are exactly 43 characters; any other cookie value is ignored.
const NONCE = /^[A-Za-z0-9_-]{43}$/;

// Methods that must never change anything, so they are never checked.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Constant-time string comparison, so response timing cannot leak a token byte by byte. */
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

/** One cookie value from the Cookie header (no cookie-parser in this app). */
function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

// The form token for a visitor cookie value: HMAC-SHA256 under SESSION_SECRET.
const visitorTokenFor = (nonce) => createHmac('sha256', config.sessionSecret).update(VISITOR_CONTEXT + nonce).digest('base64url');

/**
 * A visitor's form token. The cookie's value is reused while it is valid and its 24
 * hours restart each time a form is shown, so a form left open overnight still sends
 * (the inquiry form's signed render time allows 24 hours, §15).
 */
function visitorToken(req, res) {
  let nonce = req.csrfNonce ?? readCookie(req, VISITOR_CSRF_COOKIE);
  if (!nonce || !NONCE.test(nonce)) nonce = randomBytes(32).toString('base64url');
  if (req.csrfNonce !== nonce) {
    req.csrfNonce = nonce;
    // Like express-session, never send a Secure cookie on a plain-http request.
    if (!res.headersSent && (!config.isProd || req.secure)) {
      res.cookie(VISITOR_CSRF_COOKIE, nonce, { httpOnly: true, sameSite: 'lax', secure: config.isProd, path: '/', maxAge: VISITOR_SESSION_MS });
    }
  }
  return visitorTokenFor(nonce);
}

/** Does the request carry a visitor cookie whose HMAC is `given`? */
function visitorTokenValid(req, given) {
  const nonce = readCookie(req, VISITOR_CSRF_COOKIE);
  return Boolean(nonce && NONCE.test(nonce) && safeEqual(visitorTokenFor(nonce), given));
}

/** Session-bound for anyone signed in or signing in, or already holding one; else a visitor token. */
function formToken(req, res) {
  const s = req.session;
  if (req.user || s?.csrfToken || s?.pending || s?.mfaEnrol) return sessionToken(req);
  return visitorToken(req, res);
}

/**
 * res.locals.csrfToken is a lazy value: a token is only made when a template actually
 * prints it, so pages without a form set no cookie at all. A visitor's page with a form
 * gets the visitor cookie and no session row; a signed-in person's token lives in the
 * session they already have. Printing one also marks the response as private and
 * never stored (renderPage), since it carries a per-visitor secret. It behaves as a
 * string in `<%= csrfToken %>`, template literals, String() and JSON.
 */
class LazyToken {
  #req;
  #res;
  constructor(req, res) {
    this.#req = req;
    this.#res = res;
  }
  toString() {
    this.#res.locals.csrfPrinted = true;
    return formToken(this.#req, this.#res);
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

/**
 * Check 1 (see the top of this file). Returns why the request looks cross-site, or null.
 * Origin decides when present; else Referer's origin; with neither, null (the token
 * check alone decides).
 */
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

/**
 * The refusal. Every cause gets the same answer, with no details (final sweep BB-12): a
 * client learns only that the form was refused, not which check failed. The reason is
 * logged for us.
 */
function fail(req, reason) {
  req.log?.info({ reason }, 'csrf refused');
  return new HttpError(403, 'csrf_failed', 'This form has expired or came from another site. Reload the page and try again.');
}

// ---------------------------------------------------------------------------------
// The one-click unsubscribe exemption (D5)

const ONE_CLICK_PATH = /^\/unsubscribe\/[^/]+$/;
const ONE_CLICK_KEY = 'List-Unsubscribe';
const ONE_CLICK_VALUE = 'One-Click';
// The real body is under 200 bytes; reading stops (and the exemption is refused) past this.
const MULTIPART_MAX_BYTES = 2048;

/** A parsed form body that is exactly List-Unsubscribe=One-Click. */
export function isOneClickBody(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false;
  const keys = Object.keys(body);
  return keys.length === 1 && keys[0] === ONE_CLICK_KEY && body[ONE_CLICK_KEY] === ONE_CLICK_VALUE;
}

/**
 * Read a small multipart body (RFC 8058's own example is multipart/form-data) and say
 * whether it is exactly one field List-Unsubscribe = One-Click. Nothing else in the app
 * reads this request's body, so consuming the stream here is safe.
 */
function readOneClickMultipart(req) {
  const boundary = /boundary=(?:"([^"]{1,70})"|([^;\s]{1,70}))/i.exec(req.get('Content-Type') ?? '');
  if (!boundary) return Promise.resolve(false);
  const b = boundary[1] ?? boundary[2];
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      resolve(ok);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MULTIPART_MAX_BYTES) {
        req.pause();
        finish(false);
      } else chunks.push(chunk);
    });
    req.on('error', () => finish(false));
    req.on('end', () => {
      const text = Buffer.concat(chunks).toString('latin1');
      const parts = text.split(`--${b}`).slice(1);
      // One field, then the closing "--".
      if (parts.length !== 2 || !parts[1].startsWith('--')) return finish(false);
      const [head, ...rest] = parts[0].replace(/^\r?\n/, '').split(/\r?\n\r?\n/);
      const value = rest.join('\n\n').replace(/\r?\n$/, '');
      // Exactly one header line in the part, and it names the field (decision 7): a
      // second Content-Disposition, or any other header, is not the one-click body.
      const lines = head.split(/\r?\n/).filter(Boolean);
      const named = lines.length === 1 && /^content-disposition:\s*form-data;\s*name="List-Unsubscribe"\s*$/i.test(lines[0]);
      finish(named && value === ONE_CLICK_VALUE);
    });
  });
}

/**
 * Is this request a mail program's one-click unsubscribe? Sets req.oneClickUnsubscribe
 * (read by src/routes/site/unsubscribe.js) when it is.
 */
async function oneClickUnsubscribe(req) {
  if (req.method !== 'POST' || !ONE_CLICK_PATH.test(req.path)) return false;
  let ok = false;
  if (req.is('application/x-www-form-urlencoded')) ok = isOneClickBody(req.body);
  else if (req.is('multipart/form-data')) {
    ok = await readOneClickMultipart(req);
    if (ok) req.body = { [ONE_CLICK_KEY]: ONE_CLICK_VALUE };
  }
  if (ok) req.oneClickUnsubscribe = true;
  return ok;
}

/**
 * Sets res.locals.csrfToken for forms and validates every non-GET request.
 * Failure → 403 `csrf_failed` (JSON for /api, the shared 403 page otherwise).
 * @type {import('express').RequestHandler}
 */
export function csrf(req, res, next) {
  res.locals.csrfToken = new LazyToken(req, res);
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.method === 'POST' && ONE_CLICK_PATH.test(req.path)) {
    return oneClickUnsubscribe(req).then(
      (ok) => (ok ? next() : checkForm(req, res, next)),
      (err) => next(err),
    );
  }
  return checkForm(req, res, next);
}

/**
 * The Origin and token checks of every other non-GET request, in order:
 *   1. Origin/Referer must be this site (for every request, the field API included);
 *   2. the field sync exemption: /api/field/* with X-SRCA-Client: field passes once its
 *      body is JSON or multipart (anything else is 415, since a plain HTML form could
 *      send it);
 *   3. the token: the session's token, or (only when nobody is signed in) a valid
 *      visitor token. Anything else is the same 403 csrf_failed.
 */
function checkForm(req, res, next) {

  const problem = originProblem(req);
  if (problem) return next(fail(req, problem));

  if (req.path.startsWith('/api/field/') && req.get('X-SRCA-Client') === 'field') {
    if (!req.is(['application/json', 'multipart/form-data'])) {
      return next(new HttpError(415, 'unsupported_type', 'Field requests must send JSON or a multipart upload.'));
    }
    return next();
  }

  const expected = req.session?.csrfToken;
  const given = presentedToken(req);
  if (given) {
    if (expected && safeEqual(expected, given)) return next();
    if (!req.user && visitorTokenValid(req, given)) return next();
  }
  next(fail(req, expected ? 'token mismatch' : 'no token in session'));
}

export default csrf;
