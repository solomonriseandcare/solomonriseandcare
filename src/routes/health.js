// Health checks (§11.1).
// GET /api/health is what the load balancer and the field app's connectivity probe
// call every few seconds. It must not touch the database: a slow or briefly
// unavailable database would otherwise make the ALB mark every instance unhealthy and
// take the whole site down, and phones would think they are offline. That is why
// app.js mounts `healthRouter` before the session middleware (which can read the
// session table when a cookie is sent).
// GET /api/health/deep is the admin's "is everything working" check, including the DB.

import { Router } from 'express';
import db from '../db.js';
import { requireRole } from '../middleware/auth.js';
import { ROLES } from '../middleware/roles.js';

// A health answer must never come from a cache: it is only true at the moment it is made.
const noStore = (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
};

/** GET / → 200 {"ok":true,"time":ISO}. Mounted at /api/health before sessions. */
export const healthRouter = Router();
healthRouter.get('/', noStore, (req, res) => {
  res.json({ ok: true, time: new Date().toISOString() });
});

/**
 * GET /deep (admin) → 200 {ok, time, db:{ok, ms}, client:{ip, protocol}}, or 503 when
 * the database fails.
 * `client` is how the app sees the caller after the proxy headers. It is the runbook's
 * post-deploy check of app.js's trust-proxy setting: `ip` must be the admin's own public
 * address (not a 10.42.x.x load-balancer address, which would mean every visitor shares
 * one rate limit) and `protocol` must be https. It is shown only to the caller, never
 * logged or stored (§15 keeps IPs only as salted hashes).
 */
export const deepHealthRouter = Router();
deepHealthRouter.get('/deep', noStore, requireRole(ROLES.ADMIN), async (req, res) => {
  const started = performance.now();
  const client = { ip: req.ip ?? null, protocol: req.protocol };
  try {
    await db.raw('select 1');
    res.json({ ok: true, time: new Date().toISOString(), db: { ok: true, ms: Math.round(performance.now() - started) }, client });
  } catch (err) {
    req.log?.error({ err }, 'deep health check: database unreachable');
    res.status(503).json({ ok: false, time: new Date().toISOString(), db: { ok: false }, client });
  }
});
