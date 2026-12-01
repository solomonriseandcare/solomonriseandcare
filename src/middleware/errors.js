// Central 404 and error handling. One place decides what a failure looks like:
// JSON `{"error":{"code","message"}}` for the APIs (the field app's sync engine
// branches on `code`), a rendered page for everything else. Internal details never
// reach the client; they go to the log with the request id the page shows.

import { ZodError } from 'zod';
import config from '../config.js';
import logger from '../logger.js';
import { helpersFor } from '../services/cms.js';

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

const DEFAULT_MESSAGES = {
  400: 'That request could not be understood.',
  401: 'Please sign in.',
  403: 'You do not have permission to do that.',
  404: 'We could not find that page.',
  409: 'This was changed by someone else. Reload and try again.',
  413: 'That file or form is too large.',
  415: 'That type of file or data is not accepted.',
  422: 'Some of the information is not valid.',
  429: 'Too many attempts. Please wait a few minutes and try again.',
  500: 'Something went wrong on our side. Please try again.',
  503: 'The service is temporarily unavailable. Please try again shortly.',
};

const CODES = {
  400: 'bad_request', 401: 'unauthenticated', 403: 'forbidden', 404: 'not_found', 409: 'conflict',
  413: 'too_large', 415: 'unsupported_type', 422: 'invalid_input', 429: 'rate_limited', 500: 'server_error', 503: 'unavailable',
};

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
  const raw = Number(err?.status ?? err?.statusCode);
  const status = raw >= 400 && raw < 600 ? raw : 500;
  // body-parser and http-errors mark safe messages with `expose`; everything else
  // (database errors, bugs) gets the generic text so internals never leak.
  const safe = err?.expose === true && status < 500;
  return {
    status,
    code: err instanceof HttpError ? err.code : CODES[status] ?? (status < 500 ? 'bad_request' : 'server_error'),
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
      return res.renderPage('public/error', { status, kind, title, requestId: req.id, backHref }, { layout, onError: plain });
    } catch {
      return plain();
    }
  }
  return plain();

  function plain() {
    if (!res.headersSent) res.type('text').send(`${message}\n\nReference: ${req.id ?? '-'}`);
  }
}
