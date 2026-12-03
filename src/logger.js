// One pino logger for the whole app. JSON lines go to stdout, which Elastic Beanstalk
// ships to CloudWatch Logs; there is no pretty-printer dependency because the same
// output must be readable by log tooling in production.
//
// Imported by app.js (pino-http request logs, one child logger per request as req.log),
// jobs, services and scripts. Privacy rules for logs (§15): no query strings, no token
// path segments (scrubUrl), no cookies or CSRF headers, no passwords, and no database
// error fields that echo what a visitor typed (errSerializer). Levels: debug locally,
// info in production, silent in tests.

import pino from 'pino';
import config from './config.js';

// Tests run four files in parallel and deliberately trigger errors; their logs would
// bury node:test's report, so tests log nothing and failures speak through assertions.
const level = config.isTest ? 'silent' : config.isProd ? 'info' : 'debug';

/**
 * Remove anything from a URL that could identify a person or unlock an account
 * before it reaches the logs: query strings (search terms, emails, tokens) and path
 * segments that look like secret tokens (portal and invite links, §9.10). UUIDs are
 * kept because they are record ids and essential for tracing field sync (§10).
 * @param {string} url
 * @returns {string}
 */
export function scrubUrl(url = '') {
  const [pathname] = String(url).split('?');
  // Random tokens are long and either mixed-case base64url or hex; page slugs are
  // lower-case words, so they stay readable in the logs.
  const looksLikeToken = (seg) =>
    (seg.length >= 32 && /^[A-Za-z0-9_-]+$/.test(seg) && /[A-Z]/.test(seg) && /[a-z]/.test(seg)) ||
    /^[0-9a-f]{32,}$/i.test(seg);
  return pathname
    .split('/')
    .map((seg) => (looksLikeToken(seg) ? ':token' : seg))
    .join('/');
}

// Fields a Postgres error carries that can quote what was sent: `detail` ("Key
// (email)=(…) already exists"), `where` (the JSON or row being read, up to ~50 bytes of
// a visitor's words), `hint`, `internalQuery` and the source position fields. The log
// keeps the class, code, message, constraint and stack, which is what a fault needs
// (harden note D1). Registered on the logger and on pino-http's request loggers
// (src/app.js), whose own default would otherwise apply.
const PG_ERROR_FIELDS = ['detail', 'where', 'hint', 'internalQuery', 'internalPosition', 'position', 'file', 'line', 'routine', 'parameters', 'bindings'];

/**
 * pino's error serializer without the database's echo of the request's values.
 * @param {unknown} err
 */
export function errSerializer(err) {
  const out = pino.stdSerializers.err(err);
  if (out && typeof out === 'object') {
    for (const field of PG_ERROR_FIELDS) delete out[field];
    // The cause chain gets the same treatment (knex wraps, AggregateError nests).
    if (out.cause && typeof out.cause === 'object') {
      out.cause = { ...out.cause };
      for (const field of PG_ERROR_FIELDS) delete out.cause[field];
    }
  }
  return out;
}

export const logger = pino({
  level,
  base: { app: 'srca-web' },
  serializers: { err: errSerializer },
  // Defence in depth: these paths are never logged even if someone logs a raw object.
  redact: {
    paths: [
      'password',
      '*.password',
      'req.headers.cookie',
      'req.headers.authorization',
      'req.headers["x-csrf-token"]',
      'res.headers["set-cookie"]',
      'sessionSecret',
      'mfaEncKey',
    ],
    censor: '[redacted]',
  },
});

export default logger;
