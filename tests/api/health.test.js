// Foundation checks: health endpoints (§11.1), the security headers every response
// carries (§15), caching of static assets (§16), the error shapes every client relies
// on, and the HTTPS fallback (§15, §17.6).
//
// How it sets up: createTestApp() builds this file's own database (schema and seed, no
// demo data) and the real app; most checks are plain anonymous requests. The
// client-address tests sign in an admin and read back what /api/health/deep saw, so they
// check the trust-proxy setting the app really uses. The HTTPS fallback is tested on a
// tiny Express app that mounts only the redirect middleware with redirects switched on
// (they are off under NODE_ENV=test; production.test.js checks the real thing).
// Why it matters: the load balancer decides whether an instance is healthy from
// /api/health, so it must answer without touching the database; and every response
// must carry the same security headers and error shapes the clients rely on.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request, db } = await createTestApp();

// The §15 list plus frame-src 'self' for the §8.3 visual editor's iframe (see app.js).
const EXPECTED_CSP =
  "default-src 'self';script-src 'self';style-src 'self';img-src 'self' data: blob:;font-src 'self';" +
  "connect-src 'self';worker-src 'self' blob:;child-src blob:;frame-src 'self';frame-ancestors 'self';" +
  "form-action 'self';base-uri 'self';object-src 'none'";

// The shallow health check the load balancer polls: always 200, never cached, and no
// database call, so a slow database never takes every instance out of service.
describe('GET /api/health', () => {
  test('answers 200 {"ok":true,"time":ISO} and is never cached', async () => {
    const res = await request.get('/api/health').expect(200).expect('Content-Type', /json/);
    assert.equal(res.body.ok, true);
    assert.ok(!Number.isNaN(Date.parse(res.body.time)), 'time is an ISO date');
    assert.equal(res.headers['cache-control'], 'no-store');
  });

  test('does not touch the database, even when a session cookie is sent', async () => {
    const original = db.client.acquireConnection;
    let calls = 0;
    db.client.acquireConnection = async function (...args) {
      calls += 1;
      return original.apply(this, args);
    };
    try {
      await request.get('/api/health').set('Cookie', 'srca.sid=s%3Aabc.def').expect(200);
    } finally {
      db.client.acquireConnection = original;
    }
    assert.equal(calls, 0);
  });
});

// The deep check (database reachable) is for signed-in admins only.
describe('GET /api/health/deep', () => {
  test('requires a signed-in admin (JSON 401 for the API)', async () => {
    const res = await request.get('/api/health/deep').expect(401);
    assert.equal(res.body.error.code, 'unauthenticated');
  });

  test('reports the database as reachable for an admin', async () => {
    const { deepHealthRouter } = await import('../../src/routes/health.js');
    const mini = express();
    mini.use((req, res, next) => {
      req.user = { id: 1, email: 'admin@example.org', displayName: 'Admin', roles: ['admin'] };
      next();
    });
    mini.use('/api/health', deepHealthRouter);
    const res = await supertest(mini).get('/api/health/deep').expect(200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.db.ok, true);
  });
});

// §17.6: visitor → ALB (appends the visitor) → Beanstalk nginx (appends the ALB) → node.
// These go through the real app, so they check the trust-proxy setting it actually uses.
describe('client address behind the load balancer and nginx', async () => {
  const { cookie } = await signedInCookie(['admin']);
  const seen = async (xff, proto = 'https') => {
    const res = await request
      .get('/api/health/deep')
      .set('Cookie', cookie)
      .set('X-Forwarded-For', xff)
      .set('X-Forwarded-Proto', proto)
      .expect(200);
    return res.body.client;
  };

  test('req.ip is the visitor the ALB saw, not the ALB itself', async () => {
    assert.deepEqual(await seen('203.0.113.9, 10.42.0.17'), { ip: '203.0.113.9', protocol: 'https' });
  });

  test('a forged X-Forwarded-For from the visitor cannot change it', async () => {
    assert.equal((await seen('1.2.3.4, 203.0.113.9, 10.42.0.17')).ip, '203.0.113.9');
    assert.equal((await seen('10.0.0.1, 127.0.0.1, 203.0.113.9, 10.42.0.17')).ip, '203.0.113.9');
  });

  test('IPv6 visitors are read the same way', async () => {
    assert.equal((await seen('2001:db8::1, 10.42.1.5')).ip, '2001:db8::1');
  });
});

// Headers on every response: the CSP, a request id for tracing a problem in the logs,
// and no HSTS outside production.
describe('security headers', () => {
  test('every response carries exactly the §15 content security policy (plus frame-src)', async () => {
    // With no satellite tile host configured (MAP_TILES_URL unset), the field app and
    // the admin get exactly the same policy (tests/api/map-tiles.test.js covers a host).
    for (const path of ['/api/health', '/no-such-page', '/fonts/figtree-400.woff2', '/field/', '/field/sw.js', '/admin']) {
      const res = await request.get(path);
      assert.equal(res.headers['content-security-policy'], EXPECTED_CSP, path);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', path);
      assert.equal(res.headers['referrer-policy'], 'same-origin', path);
      assert.equal(res.headers['x-powered-by'], undefined, path);
    }
  });

  test('no HSTS outside production on the custom domain', async () => {
    const res = await request.get('/api/health');
    assert.equal(res.headers['strict-transport-security'], undefined);
  });

  test('every response has a request id', async () => {
    const res = await request.get('/api/health');
    assert.match(res.headers['x-request-id'], /^[0-9a-f-]{36}$/);
  });
});

// Static files are cached for a year because each address carries a content hash
// (asset()), so a new version always has a new address.
describe('static files', () => {
  test('fonts and vendor files are cached for a year', async () => {
    const font = await request.get('/fonts/figtree-400.woff2').expect(200);
    assert.equal(font.headers['cache-control'], 'public, max-age=31536000, immutable');
    assert.equal(font.headers['content-type'], 'font/woff2');
    const ml = await request.get('/vendor/maplibre-gl/maplibre-gl.js').expect(200);
    assert.equal(ml.headers['cache-control'], 'public, max-age=31536000, immutable');
    const lenis = await request.get('/vendor/lenis/lenis.min.js').expect(200);
    assert.match(lenis.text, /globalThis\.Lenis=/);
  });

  test('asset() adds a content hash so long caching is safe', async () => {
    const { asset } = await import('../../src/app.js');
    assert.match(asset('/fonts/fonts.css'), /^\/fonts\/fonts\.css\?v=[0-9a-f]{10}$/);
  });
});

// The error shapes clients rely on: JSON for the API, the editable 404 page for pages,
// and a redirect to sign-in for admin pages.
describe('errors', () => {
  test('unknown API paths answer the JSON error shape', async () => {
    const res = await request.get('/api/does-not-exist').expect(404);
    assert.deepEqual(res.body, { error: { code: 'not_found', message: 'We could not find that page.' } });
  });

  test('unknown pages render the editable 404 page', async () => {
    const res = await request.get('/does-not-exist').expect(404).expect('Content-Type', /html/);
    assert.match(res.text, /data-cms-key="errors\.not_found\.title"/);
    assert.equal(res.headers['cache-control'], 'no-cache');
  });

  test('malformed JSON is a 400 with the JSON error shape', async () => {
    const res = await request
      .post('/api/public/anything')
      .set('Content-Type', 'application/json')
      .send('{"broken":')
      .expect(400);
    // A stable code of its own and the generic words: the parser's message ("Unexpected
    // end of JSON input") is not passed on (harden note SB-9).
    assert.deepEqual(res.body, { error: { code: 'invalid_json', message: 'That request could not be understood.' } });
  });

  test('admin pages deny anonymous visitors by redirecting to sign-in', async () => {
    const res = await request.get('/admin').expect(303);
    assert.equal(res.headers.location, '/login?next=%2Fadmin');
  });

  test('admin APIs deny anonymous callers with JSON 401', async () => {
    const res = await request.get('/api/admin/anything').expect(401);
    assert.equal(res.body.error.code, 'unauthenticated');
  });
});

describe('HTTPS fallback', async () => {
  const { httpsRedirect } = await import('../../src/middleware/https.js');
  const { TRUST_PROXY_HOPS } = await import('../../src/app.js');
  const mini = express();
  mini.set('trust proxy', TRUST_PROXY_HOPS);
  mini.use(httpsRedirect({ enabled: true, target: 'https://solomonriseandcare.org' }));
  mini.all('/{*rest}', (req, res) => res.send('ok'));
  const r = supertest(mini);

  test('redirects when the load balancer says the request was http', async () => {
    const res = await r.get('/about?x=1').set('X-Forwarded-Proto', 'http').expect(301);
    assert.equal(res.headers.location, 'https://solomonriseandcare.org/about?x=1');
  });

  test('keeps the method for form posts (308)', async () => {
    await r.post('/contact').set('X-Forwarded-Proto', 'http').expect(308);
  });

  test('does not redirect health checks, which arrive without the header', async () => {
    await r.get('/api/health').expect(200);
  });

  test('does not redirect https requests', async () => {
    await r.get('/about').set('X-Forwarded-Proto', 'https').expect(200);
  });
});
