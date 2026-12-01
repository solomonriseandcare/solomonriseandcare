// One pino logger for the whole app. JSON lines go to stdout, which Elastic Beanstalk
// ships to CloudWatch Logs; there is no pretty-printer dependency because the same
// output must be readable by log tooling in production.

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

export const logger = pino({
  level,
  base: { app: 'srca-web' },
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
