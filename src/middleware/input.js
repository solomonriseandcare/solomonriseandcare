// NUL characters (U+0000) never reach a handler (harden note D1).
//
// Nobody types one, but a script can post %00 or \u0000. Postgres refuses them in text
// and in json (22021 / 22P05), and the session store's expression indexes read the
// session as json, so a NUL in a form that was sent back for fixing (its answers are
// kept in the session) used to turn into a 500 with the submitter's words quoted in
// the database error. They are removed from every string in the parsed body and query
// here, after the body parsers (src/app.js), and from multipart fields after multer
// (stripNulFrom, routes/site/universities.js). The error handler still answers any
// that slips through some other way with a 400, never a 500 (middleware/errors.js).

const NUL = /\u0000/g;

/**
 * Remove NUL characters from every string in a parsed body or query, in place where
 * possible. Objects from body parsers have no prototype tricks to worry about
 * (extended:false urlencoded, JSON.parse), but only own enumerable keys are visited.
 * @template T
 * @param {T} value
 * @param {number} [depth]
 * @returns {T}
 */
export function stripNulFrom(value, depth = 0) {
  if (typeof value === 'string') return value.includes('\u0000') ? value.replace(NUL, '') : value;
  if (depth > 32 || value === null || typeof value !== 'object' || Buffer.isBuffer(value)) return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) value[i] = stripNulFrom(value[i], depth + 1);
    return value;
  }
  for (const key of Object.keys(value)) {
    const clean = stripNulFrom(value[key], depth + 1);
    if (key.includes('\u0000')) {
      delete value[key];
      value[key.replace(NUL, '')] = clean;
    } else if (clean !== value[key]) value[key] = clean;
  }
  return value;
}

/**
 * Express middleware: strip NUL from req.body and req.query. Express 5's req.query is
 * a getter that parses the URL again on each read, so the cleaned copy is pinned on
 * the request.
 * @type {import('express').RequestHandler}
 */
export function stripNul(req, res, next) {
  if (req.body && typeof req.body === 'object') stripNulFrom(req.body);
  if (req.url.includes('%00') || req.url.includes('\u0000')) {
    const query = stripNulFrom({ ...req.query });
    Object.defineProperty(req, 'query', { value: query, configurable: true, enumerable: true, writable: true });
  }
  next();
}

export default stripNul;
