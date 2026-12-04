// Central 404 and error handling. One place decides what a failure looks like:
// JSON `{"error":{"code","message"}}` for the APIs (the field app's sync engine
// branches on `code`), a rendered page for everything else. Internal details never
// reach the client; they go to the log with the request id the page shows.
//
// app.js mounts notFound and errorHandler last, and refuseOtherMethods early. Routes
// throw HttpError (or let a ZodError, a multer error or a database error escape);
// Express 5 passes rejected promises from async handlers here, so no route needs its
// own try/catch just to answer 500. How each kind becomes a status: classify() below.
// Page text comes from the CMS (errors.* keys, src/content/pages/errors.js) so an admin
// can reword it; the view is src/views/public/error.ejs (or admin/forbidden.ejs).

import { ZodError } from 'zod';
import config from '../config.js';
import logger from '../logger.js';
import { helpersFor } from '../services/cms.js';
import { ADMIN_SITE_ROLES, ROLE_LABELS, can } from './roles.js';
import { ADMIN_NAV, adminHomeFor, whoCanOpen } from '../admin/nav.js';

/** "the Dashboard", "Website": how the "Go to …" link names a person's admin start. */
function homeLabel(href) {
  const item = ADMIN_NAV.find((i) => i.href === href);
  return item?.key === 'dashboard' ? 'the Dashboard' : (item?.label ?? 'the admin');
}

/** requireRole's roles in words for the 403 page ("Admins, Website editor accounts …"). */
function whoHasRole(roles) {
  const list = ADMIN_SITE_ROLES.filter((r) => roles.includes(r)).map((r) => (r === 'admin' ? 'admins' : `${ROLE_LABELS[r]} accounts`));
  if (!list.length) return null;
  const words = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list.at(-1)}`;
  return `${words[0].toUpperCase()}${words.slice(1)}`;
}

/**
 * An error with an HTTP status and a stable machine-readable code. Throw it (or pass
 * it to next) from any route; Express 5 forwards rejected promises here.
 *   throw new HttpError(409, 'stale_update', 'Someone else changed this. Reload to see it.');
 * `message` must be safe and plain-language: it is shown to users as is.
 */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code     snake_case, stable (clients branch on it)
   * @param {string} [message]
   * @param {object} [details] extra JSON for API clients (e.g. field errors)
   */
  constructor(status, code, message, details) {
    super(message ?? code);
    this.status = status;
    this.code = code;
    this.details = details;
    this.expose = status < 500;
  }
}

/** Shorthand: next(httpError(404, 'not_found')). */
export const httpError = (status, code, message, details) => new HttpError(status, code, message, details);

// Plain words per status, for JSON answers and the plain-text fallback (pages use CMS text).
const DEFAULT_MESSAGES = {
  400: 'That request could not be understood.',
  401: 'Please sign in.',
  403: 'You do not have permission to do that.',
  404: 'We could not find that page.',
  405: 'That kind of request is not accepted here.',
  409: 'This was changed by someone else. Reload and try again.',
  413: 'That file or form is too large.',
  415: 'That type of file or data is not accepted.',
  422: 'Some of the information is not valid.',
  429: 'Too many attempts. Please wait a few minutes and try again.',
  500: 'Something went wrong on our side. Please try again.',
  503: 'The service is temporarily unavailable. Please try again shortly.',
};

// The stable `code` for a status when the error did not bring its own.
const CODES = {
  400: 'bad_request', 401: 'unauthenticated', 403: 'forbidden', 404: 'not_found', 405: 'method_not_allowed', 409: 'conflict',
  413: 'too_large', 415: 'unsupported_type', 422: 'invalid_input', 429: 'rate_limited', 500: 'server_error', 503: 'unavailable',
};

// body-parser's error types → the codes API clients branch on (the field app's sync
// engine reads `code`, never `message`).
const LIBRARY_CODES = {
  'entity.parse.failed': 'invalid_json',
  'entity.verify.failed': 'invalid_json',
  'entity.too.large': 'too_large',
  'parameters.too.many': 'too_large',
  'charset.unsupported': 'unsupported_type',
  'encoding.unsupported': 'unsupported_type',
  'request.size.invalid': 'bad_request',
  'stream.encoding.set': 'server_error',
};

// SQLSTATEs that mean "the value sent can't be stored or compared": 22P05 / 22021 a
// NUL or invalid byte, 22P02 invalid text for the type (a malformed id), 22001 too
// long for the column, 22003 number out of range, 22007 / 22008 bad date or time.
const PG_CLIENT_ERRORS = new Set(['22P05', '22021', '22P02', '22001', '22003', '22007', '22008']);

// The CHECK rules (23514) a request may meet in ordinary use, answered 422 (DECISIONS §160,
// §161, §165): the sign rules on numbers (the trigger field_metric_values_sign_rules: a
// minus number only on an adjustment or an indicator that allows removals, an adjustment
// one non-zero number on a Sum indicator) and "removals only on an indicator that adds
// up" (two admins saving one indicator at once can still meet it). The app checks each
// first; these are the database's backstop. Every other CHECK is a 500.
export const EXPECTED_CHECKS = Object.freeze(new Set(['field_metric_values_sign_rules', 'metric_definitions_removals_only_when_added_up']));

/** JSON for the APIs, /.well-known and XHR callers; a rendered page for everyone else. */
function wantsJson(req) {
  return req.originalUrl.startsWith('/api/') || req.originalUrl.startsWith('/.well-known/') || (req.xhr ?? false);
}

/** Normalise anything thrown into { status, code, message, details }. */
function classify(err) {
  if (err instanceof ZodError) {
    return {
      status: 400,
      code: 'invalid_input',
      message: DEFAULT_MESSAGES[422],
      details: { fields: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    };
  }
  // multer
  if (err?.name === 'MulterError') {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return { status, code: status === 413 ? 'too_large' : 'bad_upload', message: DEFAULT_MESSAGES[status] };
  }
  // Postgres refusing a value the client sent (harden note D1): a NUL character, a
  // malformed id or number, text longer than its column. The request was bad, not the
  // server, so it is a 400, and nothing from the database's message is passed on.
  if (typeof err?.code === 'string' && PG_CLIENT_ERRORS.has(err.code) && err.severity) {
    return { status: 400, code: 'invalid_input', message: DEFAULT_MESSAGES[400] };
  }
  // A CHECK the database holds (23514 check_violation) on one of the rules a person can
  // run into (EXPECTED_CHECKS): the request was not allowed, not a fault here, so a 422.
  // Only the trigger field_metric_values_sign_rules writes its message for people
  // ("Numbers cannot be below 0 for this indicator."); another CHECK's text names
  // tables, so it is not passed on (DECISIONS §161). Any other 23514 means our own code
  // let a value through that the database refuses: it falls through to a 500, logged at
  // error level, so it shows in the 5xx alarms instead of hiding in warn lines (§165).
  if (err?.code === '23514' && err.severity && EXPECTED_CHECKS.has(err.constraint)) {
    const ours = err.constraint === 'field_metric_values_sign_rules' && typeof err.message === 'string';
    return { status: 422, code: 'invalid_input', message: ours ? err.message.replace(/^[\s\S]* - /, '') : DEFAULT_MESSAGES[422] };
  }
  // Too busy to answer in time (a full connection pool, a query past the database's
  // statement_timeout): "try again shortly", not "something is broken".
  if (err?.name === 'KnexTimeoutError' || (err?.code === '57014' && err.severity)) {
    return { status: 503, code: 'unavailable', message: DEFAULT_MESSAGES[503] };
  }
  const raw = Number(err?.status ?? err?.statusCode);
  const status = raw >= 400 && raw < 600 ? raw : 500;
  // Only our own HttpError messages are written for people. body-parser and other
  // libraries also mark errors `expose`, but their text quotes parser internals
  // ("Unexpected token } in JSON at position 1", 'unsupported charset "KOI9"'), so they
  // get the generic text and a stable code from their type (harden note SB-9).
  const safe = err instanceof HttpError && err.expose === true && status < 500;
  return {
    status,
    code: err instanceof HttpError ? err.code : LIBRARY_CODES[err?.type] ?? CODES[status] ?? (status < 500 ? 'bad_request' : 'server_error'),
    message: safe && err.message ? err.message : DEFAULT_MESSAGES[status] ?? DEFAULT_MESSAGES[status < 500 ? 400 : 500],
    details: err instanceof HttpError ? err.details : undefined,
  };
}

/**
 * The page the refused form was on, as a path on this site, or null. Only a Referer
 * from our own origin is used (a cross-site one is the very request CSRF refused), and
 * only its path and query, so the link can never lead anywhere else.
 */
function sameSiteReferer(req) {
  const referer = req.get('Referer');
  if (!referer) return null;
  try {
    const url = new URL(referer);
    const own = url.origin === config.publicOrigin || url.origin === `${req.protocol}://${req.get('host')}`;
    return own && url.pathname.startsWith('/') && !url.pathname.startsWith('//') ? url.pathname + url.search : null;
  } catch {
    return null;
  }
}

/** Final router: nothing matched. */
export function notFound(req, res, next) {
  next(new HttpError(404, 'not_found', DEFAULT_MESSAGES[404]));
}

/** The methods the site answers; anything else is refused before routing. */
export const ALLOWED_METHODS = Object.freeze(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * OPTIONS, TRACE and other methods get the same error answer as everything else (405),
 * instead of Express's automatic OPTIONS reply, whose plain "GET,HEAD" body names the
 * framework and lists what each address accepts. Nothing here is cross-origin, so no
 * browser sends a CORS preflight to this site.
 * @type {import('express').RequestHandler}
 */
export function refuseOtherMethods(req, res, next) {
  if (ALLOWED_METHODS.includes(req.method)) return next();
  const err = new HttpError(405, 'method_not_allowed', DEFAULT_MESSAGES[405]);
  err.headers = { Allow: ALLOWED_METHODS.join(', ') };
  return next(err);
}

/**
 * Express error handler (4 arguments). Must be registered last.
 * Pages render src/views/public/error.ejs inside the public (or admin) layout with
 * CMS text chosen by status (the HttpError message is for API clients and logs, since
 * page text must be editable); if that fails too, a plain-text fallback is sent so an
 * error page can never loop.
 */
// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  const log = req.log ?? logger;
  // A phone that loses signal mid-upload is routine on field networks (§10.7). The body
  // parsers then fail with plain errors ("Request aborted", "Unexpected end of form")
  // that carry no status, so they would be logged as 500s with a stack and bury real
  // faults. Nobody is left to answer, and the phone retries the same id later.
  if (req.destroyed && !req.complete) {
    log.warn({ reqId: req.id, reason: err?.message }, 'client disconnected before the request was received');
    return undefined;
  }
  const { status, code, message, details } = classify(err);
  if (status >= 500) log.error({ err, reqId: req.id }, 'request failed');
  // A database refusal answered as a 400 (PG_CLIENT_ERRORS) keeps its class, SQLSTATE
  // and stack in the log (the serializer drops the echo of the input): a malformed value
  // can come from a bug in our own code as well as from the client.
  else if (typeof err?.code === 'string' && err.severity) log.warn({ err, code, status, reqId: req.id }, 'request rejected by the database');
  else if (status !== 404) log.info({ code, status, reqId: req.id }, 'request rejected');

  if (res.headersSent) return req.socket?.destroy();

  res.status(status);
  if (err?.headers && typeof err.headers === 'object') res.set(err.headers);

  if (wantsJson(req)) {
    return res.json({ error: { code, message, ...(details ? { details } : {}) } });
  }

  if (typeof res.renderPage === 'function') {
    try {
      // Errors raised before cmsLocals ran (bad body, session store down) still need
      // the helpers, because error pages are public pages with editable text (§8.1).
      res.locals.cms ??= helpersFor(req);
      // A refused CSRF token is nearly always an honest visitor whose session ended
      // while the form sat open (idle limit, cleared cookies, a sign-in in another tab),
      // not someone without access, so it gets its own words and a way back (§6.3).
      const kind = code === 'csrf_failed' ? 'form_expired' : ({ 404: 'not_found', 403: 'forbidden', 401: 'forbidden', 429: 'too_many' }[status] ?? 'generic');
      const title = res.locals.cms.value(`errors.${kind}.title`);
      const layout = req.originalUrl.startsWith('/admin') && req.user ? 'admin' : 'public';
      const backHref = kind === 'form_expired' ? sameSiteReferer(req) : null;
      // Staff inside the admin who may use it get the admin's own 403: who can open the
      // page and a way back to their own start, the Dashboard or (a Website editor) the
      // Website (final polish R23). A field-only account keeps the shared page.
      if (kind === 'forbidden' && layout === 'admin' && can(req.user, 'admin.home')) {
        const needs = err?.needs ?? null;
        const who = needs?.capabilities?.length ? whoCanOpen(needs.capabilities) : needs?.roles?.length ? whoHasRole(needs.roles) : null;
        const home = adminHomeFor(req.user);
        return res.renderPage('admin/forbidden', { status, kind, title, requestId: req.id, who, home: { href: home, label: homeLabel(home) } }, { layout, onError: plain });
      }
      // Staff inside the admin get a way back to the Dashboard, not the public Home (F-12).
      // adminHome: the person's own start (a Website editor's is the Website, R23), for
      // the view's "Go to …" link (web lane: public/error.ejs reads it when it is there).
      // A signed-in field-only account under /admin (no admin.home) is sent to the field
      // app instead: /admin would only answer 403 again (sweep 2026-12-02).
      const adminHome = layout === 'admin' && can(req.user, 'admin.home') ? adminHomeFor(req.user) : null;
      const home = adminHome
        ? { href: adminHome, label: homeLabel(adminHome) }
        : layout === 'admin' && can(req.user, 'field.use')
          ? { href: '/field/', label: 'Rise OnTheGo' }
          : null;
      return res.renderPage(
        'public/error',
        { status, kind, title, requestId: req.id, backHref, isAdmin: layout === 'admin', adminHome: home },
        { layout, onError: plain },
      );
    } catch {
      return plain();
    }
  }
  return plain();

  // The last resort: plain text with the reference, when no page can be rendered.
  function plain() {
    if (!res.headersSent) res.type('text').send(`${message}\n\nReference: ${req.id ?? '-'}`);
  }
}
