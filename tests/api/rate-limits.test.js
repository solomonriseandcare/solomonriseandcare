// The §15 rate-limit rows not covered elsewhere: the field API (600 per 15 minutes per
// user) and media (1200 per minute per IP), with the IETF RateLimit headers every
// limited route sends (express-rate-limit's draft-8 format); the backstop's exact skips
// (final sweep BB-6); and the forms' send-back rule and their own counts (BB-3, FP-1).
// Sign-in is tested in auth.test.js, the inquiry form's accepted-post limits in
// forms.test.js, the application form and portal links in portal.test.js.
//
// Each limiter keeps its counts in this process's memory (one store per app instance,
// documented in src/middleware/rateLimits.js and docs/THREAT_MODEL.md), so the tests
// start from zero with resetRateLimits().
//
// Set-up: one app and database. Requests that reach a limiter but are cheap to answer
// are used as probes (an empty field post fails validation with 400, a malformed media
// id answers 404), so hundreds of requests run quickly while every one is counted.
// X-Forwarded-For sets the client address: the app trusts two proxy hops (the load
// balancer and nginx, src/app.js), so "<client>, <load balancer>" reads as that client
// and different "visitors" can be simulated from one test process. burst() sends
// requests in small parallel batches.

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie, csrfFrom } from '../helpers/auth.js';

const { request, agent } = await createTestApp();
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

// The backstop is a general per-IP limit for routes without a limiter of their
// own, so no address can hammer an unlimited route; the health probe stays free so
// the load balancer never sees a 429.
describe('the backstop counts every request without a limit of its own (BB-6)', () => {
  const from = (ip) => (path) => request.get(path).set('X-Forwarded-For', `${ip}, 10.42.0.9`);

  test('/media/<a>/<b> and an anonymous /api/field/* call are counted; a media file is not', async () => {
    const get = from('203.0.113.140');
    const paths = ['/media/a/b', '/api/field/x', '/api/field/bootstrap', '/api/healthz', '/api/health/deep'];
    for (let i = 0; i < 600; i += 20) {
      const batch = await Promise.all(Array.from({ length: 20 }, (_, j) => get(paths[(i + j) % paths.length])));
      assert.ok(batch.every((r) => r.status !== 429), `request ${i}`);
    }
    for (const path of paths) {
      const over = await get(path);
      assert.equal(over.status, 429, path);
      assert.ok(Number(over.headers['retry-after']) > 0, `${path}: Retry-After`);
    }
    // A single-segment media address is the media limiter's, and the probe is free.
    assert.notEqual((await get('/media/not-an-id')).status, 429);
    assert.equal((await get('/api/health')).status, 200);
  });
});

// The public forms: a post that is only sent back to fix a field does not use up
// the 20 accepted posts an hour, but every post counts toward a hard 30 an hour.
describe('form limits: send-backs are handed back, each form has its own counts (BB-3, FP-1)', () => {
  async function visitor(ip) {
    const a = agent();
    const page = await a.get('/login').set('X-Forwarded-For', `${ip}, 10.42.0.9`).expect(200);
    return { a, csrf: csrfFrom(page.text), ip };
  }
  /** A post the inquiry form sends back for fixing (no message, no consent). */
  const sentBack = (v, email = `bounce-${process.pid}@example.org`) =>
    v.a
      .post('/inquiries')
      .set('X-Forwarded-For', `${v.ip}, 10.42.0.9`)
      .type('form')
      .send({ _csrf: v.csrf, form_mode: 'contact', source_page: '/contact', name: 'Ana', email });

  test('six send-backs leave the 20-an-hour allowance untouched (call 26)', async () => {
    const v = await visitor('203.0.113.150');
    for (let i = 0; i < 6; i += 1) {
      const res = await sentBack(v);
      assert.equal(res.status, 303);
      assert.match(res.headers.location, /#inquiry-errors$/);
    }
    const next = await sentBack(v);
    assert.equal(rateLimitHeaders(next).remaining, 19, 'only the request in flight is counted');
  });

  test('every post counts toward 30 an hour per IP; the 31st is a 429 with Retry-After', async () => {
    const v = await visitor('203.0.113.151');
    for (let i = 0; i < 30; i += 1) assert.equal((await sentBack(v)).status, 303, `post ${i}`);
    const over = await sentBack(v);
    assert.equal(over.status, 429);
    assert.ok(Number(over.headers['retry-after']) > 0);
    const other = await visitor('203.0.113.152');
    assert.equal((await sentBack(other)).status, 303, 'another address is unaffected');
  });
});
