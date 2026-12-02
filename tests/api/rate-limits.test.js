// The §15 rate-limit rows not covered elsewhere: the field API (600 per 15 minutes per
// user) and media (1200 per minute per IP), with the IETF RateLimit headers every
// limited route sends (express-rate-limit's draft-8 format). Sign-in is tested in
// auth.test.js, the inquiry form in forms.test.js, the application form and portal
// links in portal.test.js.
//
// Each limiter keeps its counts in this process's memory (one store per app instance,
// documented in src/middleware/rateLimits.js and docs/THREAT_MODEL.md), so the tests
// start from zero with resetRateLimits().

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const { request } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

beforeEach(() => resetRateLimits());

/** Send `count` requests made by `make`, a few at a time; returns every status. */
async function burst(count, make, width = 10) {
  const statuses = [];
  for (let i = 0; i < count; i += width) {
    const batch = await Promise.all(Array.from({ length: Math.min(width, count - i) }, () => make()));
    statuses.push(...batch.map((r) => r.status));
  }
  return statuses;
}

/** The draft-8 headers: RateLimit: "<name>"; r=<remaining>; t=<seconds>, and the policy. */
function rateLimitHeaders(res) {
  const m = /^"([^"]+)"; r=(\d+); t=(\d+)$/.exec(res.headers.ratelimit ?? '');
  const p = /^"([^"]+)"; q=(\d+); w=(\d+); pk=:[A-Za-z0-9+/=]+:$/.exec(res.headers['ratelimit-policy'] ?? '');
  assert.ok(m, `RateLimit header: ${res.headers.ratelimit}`);
  assert.ok(p, `RateLimit-Policy header: ${res.headers['ratelimit-policy']}`);
  return { name: m[1], remaining: Number(m[2]), reset: Number(m[3]), policyName: p[1], limit: Number(p[2]), window: Number(p[3]) };
}

describe('field API: 600 per 15 minutes per user (§15)', () => {
  // An empty post is refused by validation (400) after the limiter has counted it, so
  // the test spends no time storing posts; every request still counts.
  const post = (cookie) => request.post('/api/field/reports').set('Cookie', cookie).set('X-SRCA-Client', 'field').send({});

  test('the 601st request in the window gets 429; another field worker is unaffected', async () => {
    const one = await signedInCookie(['field']);
    const two = await signedInCookie(['field']);

    const first = await post(one.cookie);
    assert.equal(first.status, 400, 'the probe request is a validation error, not a limit');
    assert.deepEqual(rateLimitHeaders(first), { name: '600-in-15min', remaining: 599, reset: 900, policyName: '600-in-15min', limit: 600, window: 900 });

    const statuses = await burst(599, () => post(one.cookie));
    assert.equal(statuses.filter((s) => s === 429).length, 0, 'the first 600 requests are served');

    const over = await post(one.cookie);
    assert.equal(over.status, 429);
    assert.equal(over.body.error.code, 'rate_limited');
    assert.equal(rateLimitHeaders(over).remaining, 0);
    assert.ok(Number(over.headers['retry-after']) > 0, 'Retry-After says when to come back');

    const other = await post(two.cookie);
    assert.equal(other.status, 400, 'a second user on the same connection has their own 600');
    assert.equal(rateLimitHeaders(other).remaining, 599);
  });

  test('the count is per user, not per address: a whole office can sync through one IP', async () => {
    const people = await Promise.all([1, 2, 3].map(() => signedInCookie(['field'])));
    for (const p of people) {
      const res = await post(p.cookie).set('X-Forwarded-For', '203.0.113.50, 10.42.0.9');
      assert.equal(rateLimitHeaders(res).remaining, 599);
    }
  });

  test('a request refused before the limiter (not signed in) does not use anyone’s allowance', async () => {
    const { cookie } = await signedInCookie(['field']);
    await request.post('/api/field/reports').set('X-SRCA-Client', 'field').send({}).expect(401);
    assert.equal(rateLimitHeaders(await post(cookie)).remaining, 599);
  });
});

describe('media: 1200 per minute per IP (§15)', () => {
  // A malformed id is answered 404 after the limiter, without a database query.
  const get = (ip) => request.get('/media/not-an-id').set('X-Forwarded-For', `${ip}, 10.42.0.17`);

  test('the 1201st request in a minute from one address gets 429; another address is unaffected', async () => {
    const first = await get('203.0.113.10');
    assert.equal(first.status, 404);
    assert.deepEqual(rateLimitHeaders(first), { name: '1200-in-1min', remaining: 1199, reset: 60, policyName: '1200-in-1min', limit: 1200, window: 60 });

    const statuses = await burst(1199, () => get('203.0.113.10'), 20);
    assert.equal(statuses.filter((s) => s === 429).length, 0, 'the first 1200 requests are served');

    const over = await get('203.0.113.10');
    assert.equal(over.status, 429);
    assert.equal(rateLimitHeaders(over).remaining, 0);
    assert.ok(Number(over.headers['retry-after']) > 0);

    const other = await get('203.0.113.11');
    assert.equal(other.status, 404, 'a different visitor is served');
    assert.equal(rateLimitHeaders(other).remaining, 1199);
  });

  test('signed-in staff share their address’s allowance (the limit is per IP, not per account)', async () => {
    const { cookie } = await signedInCookie(['editor']);
    await get('203.0.113.12');
    const res = await get('203.0.113.12').set('Cookie', cookie);
    assert.equal(rateLimitHeaders(res).remaining, 1198);
  });
});
