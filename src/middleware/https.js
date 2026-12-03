// HTTPS redirect fallback (§15, §17.6). nginx on each Beanstalk instance already
// redirects when the load balancer reports `X-Forwarded-Proto: http`; this repeats the
// same rule in the app so a missing or broken nginx include cannot silently serve
// pages (and session cookies) over plain HTTP.
//
// It deliberately mirrors nginx: redirect only when the header is present and says
// "http". ALB health checks reach the instance directly without that header and must
// get a 200, not a redirect, or every instance would be marked unhealthy.
//
// Mounted by app.js (step 4) before helmet, static files and sessions, so a plain-HTTP
// request is redirected before anything, a session cookie included, could be sent.

import config from '../config.js';

/**
 * @param {{enabled?: boolean, target?: string}} [opts]
 *   enabled: defaults to production only (local development is plain http)
 *   target:  origin to redirect to; defaults to PUBLIC_BASE_URL, so a request that
 *            reached us under the temporary *.elasticbeanstalk.com name lands on the
 *            real domain, and a forged Host header cannot choose the destination
 * @returns {import('express').RequestHandler}
 */
export function httpsRedirect({ enabled = config.isProd, target = config.publicOrigin } = {}) {
  const base = new URL(target);
  base.protocol = 'https:';
  const origin = base.origin;
  return (req, res, next) => {
    if (!enabled) return next();
    const proto = String(req.get('X-Forwarded-Proto') ?? '').split(',')[0].trim().toLowerCase();
    if (proto !== 'http') return next();
    // 308 keeps the method and body for non-GET requests; GET/HEAD use the familiar 301.
    const status = req.method === 'GET' || req.method === 'HEAD' ? 301 : 308;
    res.redirect(status, origin + req.originalUrl);
  };
}

export default httpsRedirect;
