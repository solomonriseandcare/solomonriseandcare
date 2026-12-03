// NUL characters (U+0000) never reach a handler (harden note D1), and neither do the
// invisible characters that can spoof text (final sweep BB-13).
//
// Nobody types a NUL, but a script can post %00 or \u0000. Postgres refuses them in text
// and in json (22021 / 22P05), and the session store's expression indexes read the
// session as json, so a NUL in a form that was sent back for fixing (its answers are
// kept in the session) used to turn into a 500 with the submitter's words quoted in
// the database error. The error handler still answers any that slips through some other
// way with a 400, never a 500 (middleware/errors.js).
//
// The bidirectional overrides and isolates (U+202A–U+202E, U+2066–U+2069) and the
// zero-width space, word joiner and byte-order mark (U+200B, U+2060, U+FEFF) are just
// as invisible. Stored in a contact's name they are shown HTML-escaped in staff lists,
// but an override (U+202E) still reverses the rest of that line, so a staff screen can
// read something the visitor never typed. Nobody needs them in a form. The
// zero-width joiner and non-joiner (U+200C, U+200D) are kept: emoji and some scripts
// need them.
//
// All of them are removed from every string (and key) in the parsed body and query
// here, after the body parsers (src/app.js), and from multipart fields after multer
// (stripNulFrom, routes/site/universities.js).
//
// Characters are removed silently rather than refused: nothing a person meant to type is
// lost, and the form needs no extra error message.

const INVISIBLE = /[\u0000\u200B\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/g;
const HAS_INVISIBLE = /[\u0000\u200B\u202A-\u202E\u2060\u2066-\u2069\uFEFF]/;

/** The same characters percent-encoded in a URL (UTF-8), any case. */
const ENCODED_INVISIBLE = /%(?:00|E2%80%(?:8B|A[A-E])|E2%81%(?:A0|A[6-9])|EF%BB%BF)/i;

/**
 * Remove NUL and the invisible characters above from every string in a parsed body or
 * query, in place where possible. Only own enumerable keys are visited. A cleaned key is
 * written back with defineProperty, never plain assignment: a key such as
 * "__proto__​" becomes "__proto__" once cleaned, and assigning that would call the
 * __proto__ setter and swap the object's prototype for one the sender chose (values that
 * Object.keys and hasOwn checks never see). defineProperty keeps it an ordinary own data
 * property, as JSON.parse makes it.
 * @template T
 * @param {T} value
 * @param {number} [depth]
 * @returns {T}
 */
export function stripNulFrom(value, depth = 0) {
  if (typeof value === 'string') return HAS_INVISIBLE.test(value) ? value.replace(INVISIBLE, '') : value;
  if (depth > 32 || value === null || typeof value !== 'object' || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = stripNulFrom(value[i], depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    const clean = stripNulFrom(value[key], depth + 1);
    if (HAS_INVISIBLE.test(key)) {
      delete value[key];
      Object.defineProperty(value, key.replace(INVISIBLE, ''), { value: clean, enumerable: true, writable: true, configurable: true });
    } else if (clean !== value[key]) value[key] = clean;
  }
  return value;
}

/**
 * Express middleware: strip NUL and the invisible characters from req.body and
 * req.query. Express 5's req.query is a getter that parses the URL again on each read,
 * so the cleaned copy is pinned on the request.
 * @type {import('express').RequestHandler}
 */
export function stripNul(req, res, next) {
  if (req.body && typeof req.body === 'object') stripNulFrom(req.body);
  if (ENCODED_INVISIBLE.test(req.url) || HAS_INVISIBLE.test(req.url)) {
    const query = stripNulFrom({ ...req.query });
    Object.defineProperty(req, 'query', { value: query, configurable: true, enumerable: true, writable: true });
  }
  next();
}

export default stripNul;
