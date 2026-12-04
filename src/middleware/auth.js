// Who is signed in, and the guards every route uses (§4, §15). The exported names and
// responses are the contract in docs/CONVENTIONS.md.
//
// app.js runs loadUser on every request after express-session (so after static files and
// the cheap health probe). Route files then put a guard in front of each handler:
//   requireAuth        anyone signed in
//   requireRole(...)   one of these roles (app.js uses it to keep field-only accounts
//                      and visitors out of all of /admin, deny by default)
//   requireCan(cap)    a capability from roles.js (the usual guard inside /admin)
//   requireAnyCan(...) any one of several capabilities (overview screens)
//   requireRecentMfa   a sign-in code within the last 15 minutes (exports, role changes,
//                      MFA resets: §15)
//   requireFieldClient the X-SRCA-Client: field header on the field sync API
// Answers: pages redirect to /login (401) or show the editable 403 page; /api/* gets
// JSON {error:{code,message}} so the field app and admin scripts can branch on `code`.
//
// Tables read on every signed-in request: users, user_roles and roles (getSessionUser),
// settings (require_mfa_for_field, cached), and users.last_seen_at is written at most
// every 5 minutes (touchLastSeen).
//
// For identity the session holds only ids and timestamps: userId (kept at the top level
// of `sess` so "sign out everywhere" can delete a user's rows by an indexed lookup,
// §5.2), signedInAt and mfaAt (when MFA was last passed). The rest of a session is
// housekeeping: the CSRF token, a flash message, a sign-in in progress (`pending`), a
// code app being set up or moved, a refused form's answers, and when "Last active" was
// last written (`seen`). Roles and status are read from the database on
// every request rather than cached in the session, so disabling someone or removing a
// role takes effect on their very next click, not when their session happens to end.

import config from '../config.js';
import { can, hasRole } from './roles.js';
import { HttpError } from './errors.js';
import { getSessionUser, isFieldOnly, isMfaExempt, mfaRequired, touchLastSeen } from '../services/users.js';
import { SPAM_RULES } from '../services/spam.js';

// Session idle limits (§4, §10.10, §15) live here, beside applySessionLifetime, and
// app.js imports them for the cookie default. They used to be imported from app.js,
// which made a cycle: api/admin.js loads every admin API file with a top-level
// `await import()` while app.js is still evaluating, so an area file importing this
// module waited on app.js, which was waiting on it, and the server never started.
/** Staff session idle limit: 12 hours. */
export const STAFF_SESSION_MS = 12 * 60 * 60 * 1000;
/** Field-only session idle limit: 30 days, so MFA comes about once a month (§4). */
export const FIELD_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * A visitor's session (nobody signed in): as long as the inquiry form's signed render
 * time stays valid (§15 spam rules), so a form left open overnight can still be sent
 * instead of failing its CSRF check at the staff limit. §15 sets idle limits only for
 * accounts, and these sessions hold no more than a CSRF token, a flash message and a
 * refused form's answers.
 */
export const VISITOR_SESSION_MS = SPAM_RULES.maxAgeMs;
/**
 * Absolute session lifetimes, counted from sign-in (session.signedInAt). The idle
 * limits above renew with every request, so without these a session used every day
 * would never end. Staff sign in again at least weekly; field-only accounts, whose
 * idle limit is 30 days, at least every 90 days.
 */
export const STAFF_SESSION_ABSOLUTE_MS = 7 * 24 * 60 * 60 * 1000;
export const FIELD_SESSION_ABSOLUTE_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The session cookie's name. In production it carries the __Host- prefix: the browser
 * then only accepts it Secure, for Path=/ and without a Domain, so no other host under
 * the domain (www, a preview name) can set or shadow it to plant a session. Local http
 * development and the tests cannot set a Secure cookie, so they keep the plain name.
 */
export const SESSION_COOKIE = config.isProd ? '__Host-srca.sid' : 'srca.sid';
/** The name used before the __Host- prefix; app.js carries a session over from it once. */
export const LEGACY_SESSION_COOKIE = 'srca.sid';
/**
 * The first day the __Host- name can reach production: the admin and field redesign's
 * deploy (main never had the prefix). Move it to the real day if that deploy slips past
 * the end of January 2027 (see LEGACY_COOKIE_UNTIL).
 */
export const HOST_PREFIX_DEPLOYED_ON = '2026-12-02';
/**
 * Until when app.js carries an old-name cookie over: that day plus the longest a session
 * can last (90 days, the field-only absolute lifetime). A cookie still under the old
 * name was last renewed before the deploy, so it lapses within the 30-day field idle
 * limit of it; 90 days covers that with room for a deploy up to two months late. After
 * this the old name is only cleared, so a cookie planted under it (no __Host-
 * protection) can never become someone's session.
 */
export const LEGACY_COOKIE_UNTIL = Date.parse(`${HOST_PREFIX_DEPLOYED_ON}T00:00:00Z`) + FIELD_SESSION_ABSOLUTE_MS;

/** Clear the session cookie (and the pre-prefix one) in the browser, e.g. at sign-out. */
export function clearSessionCookies(res) {
  const opts = { path: '/', httpOnly: true, sameSite: 'lax', secure: config.isProd };
  res.clearCookie(SESSION_COOKIE, opts);
  if (LEGACY_SESSION_COOKIE !== SESSION_COOKIE) res.clearCookie(LEGACY_SESSION_COOKIE, opts);
}

/** True for requests to the JSON APIs, which get JSON errors instead of redirects. */
function isApi(req) {
  return req.originalUrl.startsWith('/api/');
}

/**
 * The one way every guard below refuses. 401 (not signed in): JSON for /api, else a 303
 * to /login carrying ?next= for GET pages. 403 (signed in, not allowed): JSON for /api,
 * else an HttpError for the error handler's editable 403 page.
 * @param {{capabilities?: string[], roles?: string[]}} [needs] what would have opened
 *   it, so the admin's 403 page can say who may (final polish R23); never sent to APIs
 */
function deny(req, res, next, status, needs) {
  if (isApi(req)) {
    const code = status === 401 ? 'unauthenticated' : 'forbidden';
    const message = status === 401 ? 'Please sign in.' : 'You do not have permission to do that.';
    return res.status(status).json({ error: { code, message } });
  }
  if (status === 401) {
    // Only GET pages are worth coming back to; after sign-in a POST URL would 404.
    const back = req.method === 'GET' ? `?next=${encodeURIComponent(req.originalUrl)}` : '';
    return res.redirect(303, `/login${back}`);
  }
  // Pages get the shared, editable 403 page from the error handler.
  const err = new HttpError(403, 'forbidden');
  if (needs) err.needs = needs;
  return next(err);
}

/** Replace the session with an empty one under a new id (ends a session loadUser refuses). */
function regenerate(req) {
  return new Promise((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
}

/**
 * Idle limit for this person's session as their roles stand now (§15): 30 days for
 * field-only accounts, so a field worker meets MFA about once a month (§4), 12 hours
 * for everyone else. The cookie is rolling, so the limit counts from the last request.
 * Applied at sign-in and again on every request, so a field worker who is given an
 * admin-site role does not keep a 30-day session into the admin.
 * @param {import('express').Request} req
 * @param {{roles: string[]}} user
 */
export function applySessionLifetime(req, user) {
  const ms = isFieldOnly(user) ? FIELD_SESSION_MS : STAFF_SESSION_MS;
  if (req.session.cookie.originalMaxAge !== ms) req.session.cookie.maxAge = ms;
}

/** True once a signed-in session has outlived its absolute lifetime (see above). */
function pastAbsoluteLifetime(req, user) {
  const started = Number(req.session.signedInAt);
  if (!started) {
    // Sessions from before this rule existed: their clock starts now, rather than
    // signing everyone out at once on the day it is deployed.
    req.session.signedInAt = Date.now();
    return false;
  }
  const limit = isFieldOnly(user) ? FIELD_SESSION_ABSOLUTE_MS : STAFF_SESSION_ABSOLUTE_MS;
  return Date.now() - started > limit;
}

/**
 * Loads the signed-in user from the session onto `req.user` and `res.locals.user`:
 * `null` or `{ id, email, displayName, roles: string[], mfaEnabled }`.
 *
 * A session is replaced with an empty one, so nothing from it (pending flash, CSRF
 * token) outlives it, when:
 * - the account was disabled or deleted;
 * - it is older than its absolute lifetime (7 days staff, 90 days field-only);
 * - the session never passed MFA but the account now needs it. A field-only account
 *   may sign in with its password alone while require_mfa_for_field is off (§4); if an
 *   admin turns the setting back on (say, after a lost phone), gives the person an
 *   admin-site role, or the person sets up a code app, that session no longer meets
 *   the rule it was granted under. Ending it, rather than sending it to /mfa, matters:
 *   the code app would then be set up by whoever holds the phone, without the password.
 * @type {import('express').RequestHandler}
 */
export async function loadUser(req, res, next) {
  req.user = null;
  res.locals.user = null;
  const userId = req.session?.userId;
  if (!userId) {
    // A sign-in in progress keeps the staff limit; its own PENDING_MS ends it sooner
    // anyway, and nothing about a half-signed-in session should outlast a staff one.
    const signingIn = req.session?.pending || req.session?.mfaEnrol;
    if (req.session && !signingIn && req.session.cookie.originalMaxAge !== VISITOR_SESSION_MS) req.session.cookie.maxAge = VISITOR_SESSION_MS;
    return next();
  }
  const user = await getSessionUser(userId);
  // mfaAt is a timestamp; only its absence means "never passed MFA" (an old check is
  // requireRecentMfa's business, not this one's).
  const passedMfa = req.session.mfaAt != null;
  if (!user || (!passedMfa && (await mfaRequired(user)))) {
    if (user) req.log?.info({ userId }, 'session ended: the account now needs MFA');
    await regenerate(req);
    return next();
  }
  if (pastAbsoluteLifetime(req, user)) {
    req.log?.info({ userId }, 'session ended: absolute lifetime reached');
    await regenerate(req);
    return next();
  }
  applySessionLifetime(req, user);
  req.user = user;
  res.locals.user = user;
  // Team → People "Last active": at most one write per 5 minutes per session (never throws).
  await touchLastSeen(req, user);
  next();
}

/**
 * Requires a signed-in user. Pages redirect to /login?next=…; /api returns JSON 401.
 * @type {import('express').RequestHandler}
 */
export function requireAuth(req, res, next) {
  if (!req.user) return deny(req, res, next, 401);
  next();
}

/**
 * What a guard below asks for, readable from the handler itself (`handler[GUARD_INFO]`:
 * `{roles}` or `{capabilities, any}`). Only tests read it: editor-guards.test.js walks
 * every route a Website editor may open and expects 403 wherever a route's own guard
 * asks for more than the role has, so an admin-only route added inside the Website's
 * addresses is checked the day it is added.
 */
export const GUARD_INFO = Symbol.for('srca.guardInfo');
// Attach that description to a guard (non-enumerable, frozen) and return the guard.
const tagged = (handler, info) => Object.defineProperty(handler, GUARD_INFO, { value: Object.freeze(info) });

/**
 * Requires at least one of the roles. Not signed in → as requireAuth; signed in
 * without the role → 403 (page or JSON).
 * @param {...string} roles role keys from ROLES in roles.js
 * @returns {import('express').RequestHandler}
 */
export function requireRole(...roles) {
  return tagged((req, res, next) => {
    if (!req.user) return deny(req, res, next, 401);
    if (!hasRole(req.user, ...roles)) return deny(req, res, next, 403, { roles });
    next();
  }, { roles });
}

/**
 * Requires a capability from the §4 map (roles.js `can`). Same responses as requireRole.
 * @param {string} capability e.g. 'crm.export'
 * @returns {import('express').RequestHandler}
 */
export function requireCan(capability) {
  // Resolve the name once at startup: an unknown capability throws here, when the
  // route file loads, instead of on the first request.
  can(null, capability);
  return tagged((req, res, next) => {
    if (!req.user) return deny(req, res, next, 401);
    if (!can(req.user, capability)) return deny(req, res, next, 403, { capabilities: [capability] });
    next();
  }, { capabilities: [capability], any: false });
}

/**
 * Like requireCan, but any one of the capabilities is enough. For overview screens
 * that only link to other screens (Administration), each of which keeps its own guard.
 * @param {...string} capabilities
 */
export function requireAnyCan(...capabilities) {
  if (!capabilities.length) throw new Error('requireAnyCan needs at least one capability');
  for (const c of capabilities) can(null, c);
  return tagged((req, res, next) => {
    if (!req.user) return deny(req, res, next, 401);
    if (!capabilities.some((c) => can(req.user, c))) return deny(req, res, next, 403, { capabilities });
    next();
  }, { capabilities, any: true });
}

/**
 * Field sync APIs (§11.2, §15): requires the header `X-SRCA-Client: field`. Queued
 * requests replayed by the service worker cannot carry a fresh CSRF token, so this
 * header (which a cross-site form cannot set without a CORS preflight we never
 * approve), the SameSite=Lax cookie and an Origin check stand in for it (see csrf.js).
 * Missing header → JSON 400 `{error:{code:'field_client_required'}}`.
 * @type {import('express').RequestHandler}
 */
export function requireFieldClient(req, res, next) {
  if (req.get('X-SRCA-Client') !== 'field') {
    return res.status(400).json({ error: { code: 'field_client_required', message: 'Missing X-SRCA-Client header.' } });
  }
  next();
}

/**
 * Same-origin path to come back to after the MFA prompt. For a GET it is the page
 * itself; a POST (e.g. a CSV export button) cannot be replayed by a redirect, so the
 * person returns to the page the form was on and presses the button again.
 */
function returnPath(req) {
  if (req.method === 'GET') return req.originalUrl;
  const referer = req.get('Referer');
  if (referer) {
    try {
      const url = new URL(referer);
      if (url.host === req.get('host')) return url.pathname + url.search;
    } catch {
      /* fall through */
    }
  }
  return '/admin';
}

/**
 * Requires an MFA check within the last `minutes` (§15: CSV export, role change, MFA
 * reset re-check after 15 minutes). Pages redirect to /mfa?next=…; /api returns JSON
 * 403 `{error:{code:'mfa_required'}}`, and the admin page then sends the person to
 * /mfa?next=<that page> itself.
 * @param {number} [minutes=15]
 * @returns {import('express').RequestHandler}
 */
export function requireRecentMfa(minutes = 15) {
  const windowMs = minutes * 60 * 1000;
  return (req, res, next) => {
    if (!req.user) return deny(req, res, next, 401);
    const at = Number(req.session?.mfaAt);
    if (at && Date.now() - at <= windowMs) return next();
    // DECISIONS §166: an account on MFA_EXEMPT_EMAILS has no code to confirm.
    if (isMfaExempt(req.user)) return next();
    if (isApi(req)) {
      return res.status(403).json({ error: { code: 'mfa_required', message: 'Please confirm your sign-in code again.' } });
    }
    return res.redirect(303, `/mfa?next=${encodeURIComponent(returnPath(req))}`);
  };
}
