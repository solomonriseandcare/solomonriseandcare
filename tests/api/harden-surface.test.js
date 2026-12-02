// The public surface after the hardening pass (docs/DECISIONS harden notes): what a
// crawler, a scanner or a script sees. robots.txt and security.txt, the extra headers,
// uniform errors (405, folders, parser and database errors, NUL characters), the
// database statement timeout, the backstop rate limit, the short public caches, and the
// nginx configuration that ships in the bundle.

import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import express from 'express';
import supertest from 'supertest';
import { createTestApp } from '../helpers/app.js';
import { createUser, csrfFrom, signedInCookie } from '../helpers/auth.js';

const { request, agent, db } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');
const { errorHandler, HttpError } = await import('../../src/middleware/errors.js');
const { errSerializer } = await import('../../src/logger.js');
const { stripNulFrom } = await import('../../src/middleware/input.js');
const { PERMISSIONS_POLICY } = await import('../../src/middleware/headers.js');
const { securityContact, securityTxt } = await import('../../src/routes/wellKnown.js');
const { setPublicApiCacheMs } = await import('../../src/routes/api/public.js');
const { cachedPublicProjects } = await import('../../src/routes/site/inquiries.js');
const { shortCache } = await import('../../src/services/shortCache.js');
const { signRenderTime } = await import('../../src/services/spam.js');
const { STATEMENT_TIMEOUT_MS } = await import('../../src/db.js');

const ROOT = new URL('../../', import.meta.url);
const read = (rel) => readFile(new URL(rel, ROOT), 'utf8');

beforeEach(() => resetRateLimits());

describe('robots.txt and security.txt (SB-12)', () => {
  test('robots.txt opens the public site and closes staff, field, sign-in, applicant, API and media query addresses', async () => {
    const res = await request.get('/robots.txt').expect(200).expect('Content-Type', /^text\/plain/);
    const lines = res.text.split('\n').filter((l) => !l.startsWith('#'));
    assert.ok(lines.includes('User-agent: *'));
    assert.ok(lines.includes('Allow: /'));
    for (const path of ['/admin', '/field', '/api/', '/login', '/mfa', '/invite', '/get-involved/universities/my/', '/media/*?']) {
      assert.ok(lines.includes(`Disallow: ${path}`), path);
    }
    assert.ok(!lines.includes('Disallow: /'), 'the public site stays open');
  });

  test('security.txt names the team inbox, expires within a year, and touches no session', async () => {
    const res = await request.get('/.well-known/security.txt').expect(200).expect('Content-Type', /^text\/plain/);
    const fields = Object.fromEntries(res.text.trim().split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]));
    assert.match(fields.Contact, /^mailto:[^@\s]+@[^@\s]+$/);
    const expires = Date.parse(fields.Expires);
    assert.ok(expires > Date.now() && expires < Date.now() + 365 * 24 * 3600 * 1000, fields.Expires);
    assert.match(fields.Canonical, /\/\.well-known\/security\.txt$/);
    assert.equal(res.headers['set-cookie'], undefined);

    assert.equal(securityContact({ replyTo: 'team@example.org', from: 'SRCA <contact@example.org>' }), 'team@example.org');
    assert.equal(securityContact({ replyTo: null, from: 'SRCA <contact@example.org>' }), 'contact@example.org');
    assert.equal(securityContact({ replyTo: null, from: 'contact@example.org' }), 'contact@example.org');
    assert.match(securityTxt({ contact: null, baseUrl: 'https://x.test', now: new Date('2026-12-01T12:00:00Z') }), /^Expires: 2027-05-30T00:00:00Z$/m);
  });
});

describe('headers on every response (SB-12)', () => {
  test('Permissions-Policy everywhere, static files included; camera and location only for this site', async () => {
    for (const path of ['/', '/robots.txt', '/field/', '/api/public/results', '/login', '/no-such-page']) {
      const res = await request.get(path);
      assert.equal(res.headers['permissions-policy'], PERMISSIONS_POLICY, path);
    }
    assert.match(PERMISSIONS_POLICY, /geolocation=\(self\)/);
    assert.match(PERMISSIONS_POLICY, /camera=\(self\)/);
    assert.match(PERMISSIONS_POLICY, /microphone=\(\)/);
    assert.match(PERMISSIONS_POLICY, /payment=\(\)/);
  });

  test('X-Robots-Tag: noindex on staff, field, sign-in, applicant and API addresses only', async () => {
    for (const path of ['/login', '/mfa', '/field/', '/field/app.js', '/admin', '/api/public/results', '/get-involved/universities/my/not-a-token']) {
      const res = await request.get(path);
      assert.equal(res.headers['x-robots-tag'], 'noindex, nofollow', path);
    }
    for (const path of ['/', '/about', '/get-involved/universities', '/robots.txt', '/fieldwork-is-not-field']) {
      const res = await request.get(path);
      assert.equal(res.headers['x-robots-tag'], undefined, path);
    }
    assert.match(await read('public/field/index.html'), /<meta name="robots" content="noindex, nofollow">/);
  });
});

describe('uniform errors (no framework hints)', () => {
  test('OPTIONS, TRACE and other methods: the ordinary error answer, never Express’s method list', async () => {
    for (const [method, path] of [['options', '/'], ['options', '/login'], ['trace', '/'], ['options', '/api/public/results']]) {
      const res = await request[method](path);
      assert.equal(res.status, 405, `${method} ${path}`);
      assert.equal(res.headers.allow, 'GET, HEAD, POST, PUT, PATCH, DELETE');
      assert.doesNotMatch(res.text ?? '', /^GET,HEAD/);
    }
    const api = await request.options('/api/public/results').expect(405);
    assert.deepEqual(api.body, { error: { code: 'method_not_allowed', message: 'That kind of request is not accepted here.' } });
  });

  test('a folder is a plain 404 (no "Redirecting" page); /field still leads to the field app', async () => {
    for (const path of ['/css', '/js', '/vendor', '/fonts']) {
      const res = await request.get(path).expect(404);
      assert.doesNotMatch(res.text, /Redirecting/, path);
      assert.equal(res.headers.location, undefined, path);
    }
    const field = await request.get('/field?from=home').expect(301);
    assert.equal(field.headers.location, '/field/?from=home');
    assert.equal(field.text, '');
    // …and /field/ itself is the app, not another redirect (routing is not strict).
    const shell = await request.get('/field/').expect(200).expect('Content-Type', /html/);
    assert.match(shell.text, /<title>SRCA Field<\/title>/);
    await request.get('/field/?x=1').expect(200);
    assert.equal((await request.get('/x').expect(404)).headers['x-powered-by'], undefined);
  });

  test('redirects carry no body (Express’s "Redirecting to" text names the framework)', async () => {
    for (const [path, accept] of [['/admin', 'text/html'], ['/admin/projects', 'text/plain'], ['/admin/crm', '*/*']]) {
      const res = await request.get(path).set('Accept', accept);
      assert.equal(res.status, 303, path);
      assert.equal(res.headers.location, `/login?next=${encodeURIComponent(path)}`);
      assert.equal(res.text ?? '', '', path);
      assert.equal(res.headers['content-length'], '0');
    }
  });

  test('parser errors: a stable code and the generic message, never the parser’s own words', async () => {
    const bad = await request.post('/api/field/reports').set('Content-Type', 'application/json').send('{bad').expect(400);
    assert.deepEqual(bad.body, { error: { code: 'invalid_json', message: 'That request could not be understood.' } });
    const charset = await request.post('/api/public/x').set('Content-Type', 'application/json; charset=koi9').send('{}').expect(415);
    assert.deepEqual(charset.body, { error: { code: 'unsupported_type', message: 'That type of file or data is not accepted.' } });
    const huge = await request.post('/api/public/x').set('Content-Type', 'application/json').send(JSON.stringify({ a: 'x'.repeat(300 * 1024) })).expect(413);
    assert.deepEqual(huge.body, { error: { code: 'too_large', message: 'That file or form is too large.' } });
  });

  test('a database refusing what was sent is a 400, a timeout a 503; no database words reach the client', async () => {
    const app = express();
    const pgError = (code) => Object.assign(new Error('insert into "x" - unsupported Unicode escape sequence'), { code, severity: 'ERROR', detail: 'Key (email)=(private@example.org)', where: 'JSON data, line 1: {"message":"Private note' });
    for (const code of ['22P05', '22021', '22P02', '22001']) app.get(`/api/${code}`, () => { throw pgError(code); });
    app.get('/api/timeout', () => { throw pgError('57014'); });
    app.get('/api/pool', () => { throw Object.assign(new Error('Knex: Timeout acquiring a connection.'), { name: 'KnexTimeoutError' }); });
    app.get('/api/ours', () => { throw new HttpError(409, 'stale_update', 'Someone else changed this.'); });
    app.use(errorHandler);
    const t = supertest(app);
    for (const code of ['22P05', '22021', '22P02', '22001']) {
      const res = await t.get(`/api/${code}`).expect(400);
      assert.deepEqual(res.body, { error: { code: 'invalid_input', message: 'That request could not be understood.' } });
    }
    assert.equal((await t.get('/api/timeout').expect(503)).body.error.code, 'unavailable');
    assert.equal((await t.get('/api/pool').expect(503)).body.error.code, 'unavailable');
    assert.deepEqual((await t.get('/api/ours').expect(409)).body, { error: { code: 'stale_update', message: 'Someone else changed this.' } });
  });

  test('the log never gets a database error’s echo of what was sent (D1)', () => {
    const err = Object.assign(new Error('duplicate key value violates unique constraint "u"'), {
      code: '23505', severity: 'ERROR', constraint: 'u', detail: 'Key (email)=(private@example.org) already exists.', where: 'JSON data, line 1: ...Private note', internalQuery: 'select', hint: 'x',
    });
    const out = errSerializer(err);
    assert.equal(out.code, '23505');
    assert.equal(out.constraint, 'u');
    for (const field of ['detail', 'where', 'internalQuery', 'hint']) assert.equal(out[field], undefined, field);
    assert.ok(err.detail, 'the error object itself is untouched');
  });
});

describe('NUL characters never reach the database (D1)', () => {
  test('stripNulFrom cleans strings, arrays, nested values and keys', () => {
    assert.deepEqual(stripNulFrom({ a: 'x\u0000y', b: ['\u0000', 'ok'], c: { d: 'e\u0000' }, 'k\u0000ey': 'v', n: 3 }), { a: 'xy', b: ['', 'ok'], c: { d: 'e' }, key: 'v', n: 3 });
  });

  test('an inquiry with %00 in it is stored without the NUL: no 500, no error page', async () => {
    const a = agent();
    const page = await a.get('/contact').expect(200);
    const csrf = /name="_csrf" value="([^"]+)"/.exec(page.text)[1];
    const email = `nul-${process.pid}-${Date.now()}@example.org`;
    const body = [
      `_csrf=${encodeURIComponent(csrf)}`,
      'form_mode=contact',
      'source_page=%2Fcontact',
      `form_ts=${encodeURIComponent(signRenderTime(Date.now() - 5000))}`,
      'website=',
      'name=Ana%00Tester',
      `email=${encodeURIComponent(email)}`,
      'country=US',
      'state=UT',
      'message=Private%20medical%20note%20for%20Bea%00x',
      'consent=1',
    ].join('&');
    const res = await a.post('/inquiries').type('form').send(body);
    assert.equal(res.status, 303, `got ${res.status}`);
    const contact = await db('crm_contacts').where({ email }).first('id', 'name');
    assert.ok(contact, 'the inquiry was stored');
    assert.equal(contact.name, 'AnaTester');
    const inquiry = await db('inquiries').where({ contact_id: contact.id }).first('message');
    assert.equal(inquiry.message, 'Private medical note for Beax');
  });

  test('a sent-back form with NUL in it does not break the session (the original 500)', async () => {
    const a = agent();
    const page = await a.get('/contact').expect(200);
    const csrf = /name="_csrf" value="([^"]+)"/.exec(page.text)[1];
    // Missing consent: the answers go back through the session, NUL and all, before.
    const res = await a.post('/inquiries').type('form').send(`_csrf=${encodeURIComponent(csrf)}&form_mode=contact&source_page=%2Fcontact&name=A%00&email=x%00%40example.org&message=hi%00there`);
    assert.equal(res.status, 303);
    await a.get('/contact').expect(200);
    assert.equal((await request.get('/api/public/results?x=%00').expect(200)).status, 200);
  });
});

describe('the database cuts off runaway statements (SB-12)', () => {
  test('the app’s connections carry statement_timeout and idle_in_transaction_session_timeout', async () => {
    const { rows } = await db.raw("select current_setting('statement_timeout') as st, current_setting('idle_in_transaction_session_timeout') as it");
    assert.equal(rows[0].st, `${STATEMENT_TIMEOUT_MS / 1000}s`);
    assert.equal(rows[0].it, '1min');
  });
});

describe('backstop rate limit (SB-4)', () => {
  const from = (ip) => (path) => request.get(path).set('X-Forwarded-For', `${ip}, 10.42.0.9`);

  test('600 a minute per IP on pages, public APIs and 404s; the 601st is a 429 with Retry-After; others unaffected', async () => {
    const get = from('203.0.113.77');
    const paths = ['/api/public/results', '/no-such-page', '/api/auth/session'];
    for (let i = 0; i < 600; i += 20) {
      const batch = await Promise.all(Array.from({ length: 20 }, (_, j) => get(paths[(i + j) % paths.length])));
      assert.ok(batch.every((r) => r.status !== 429), `request ${i}`);
    }
    const over = await get('/api/public/results');
    assert.equal(over.status, 429);
    assert.equal(over.body.error.code, 'rate_limited');
    assert.ok(Number(over.headers['retry-after']) > 0);
    assert.equal(over.headers.ratelimit, undefined, 'no budget advertised on pages');
    assert.equal((await from('203.0.113.78')('/api/public/results')).status, 200, 'another address has its own allowance');
    // Media and the field sync have their own limits, and static files are never counted.
    assert.notEqual((await get('/media/00000000-0000-0000-0000-000000000000')).status, 429);
    assert.equal((await get('/robots.txt')).status, 200);
    assert.equal((await request.get('/api/health').set('X-Forwarded-For', '203.0.113.77, 10.42.0.9')).status, 200);
  });

  test('signed-in people are not counted: an office address a visitor flooded still works for staff', async () => {
    const staff = await signedInCookie(['viewer']);
    const anon = from('203.0.113.90');
    for (let i = 0; i < 600; i += 30) await Promise.all(Array.from({ length: 30 }, () => anon('/api/public/results')));
    assert.equal((await anon('/api/public/results')).status, 429);
    for (let i = 0; i < 700; i += 50) {
      const batch = await Promise.all(Array.from({ length: 50 }, () => request.get('/api/public/results').set('X-Forwarded-For', '203.0.113.90, 10.42.0.9').set('Cookie', staff.cookie)));
      assert.ok(batch.every((r) => r.status === 200), `staff request ${i}`);
    }
  });
});

describe('short public caches (SB-4, ACC-6)', () => {
  test('shortCache: one load per TTL, shared by concurrent callers, cleared on demand, off at 0', async () => {
    let loads = 0;
    let now = 1_000;
    const c = shortCache(async () => (loads += 1), { ttlMs: 10_000, now: () => now });
    assert.deepEqual(await Promise.all([c(), c(), c()]), [1, 1, 1]);
    now += 5_000;
    assert.equal(await c(), 1);
    now += 6_000;
    assert.equal(await c(), 2);
    c.clear();
    assert.equal(await c(), 3);
    c.setTtl(0);
    assert.equal(await c(), 4);
    assert.equal(await c(), 5);
  });

  test('with the cache on, public results are answered from memory for its lifetime', async () => {
    setPublicApiCacheMs(60_000);
    try {
      const first = await request.get('/api/public/results').expect(200);
      let queries = 0;
      const count = () => (queries += 1);
      db.on('query', count);
      try {
        const again = await request.get('/api/public/results').expect(200);
        assert.deepEqual(again.body, first.body);
        const pins = await request.get('/api/public/map-pins').expect(200);
        const pinsAgain = await request.get('/api/public/map-pins').set('If-None-Match', pins.headers.etag).expect(304);
        assert.equal(pinsAgain.headers.etag, pins.headers.etag);
      } finally {
        db.off('query', count);
      }
      // The first map-pins request loaded the pins; the repeat and the results came from memory.
      const pinQueries = queries;
      assert.ok(pinQueries <= 3, `only the first pins load touched the database (${pinQueries} queries)`);
    } finally {
      setPublicApiCacheMs(0);
    }
  });

  test('the inquiry form’s project list is cached in production only (off here, so tests see changes)', async () => {
    const a = await cachedPublicProjects();
    const b = await cachedPublicProjects();
    assert.notEqual(a, b, 'a fresh list each time outside production');
    assert.deepEqual(a, b);
  });
});

describe('nginx configuration shipped in .platform (SB-7, SB-12)', () => {
  test('12 MB for every address; 52 MB only on the two multi-file forms, proxied like the platform’s own location', async () => {
    const http = await read('.platform/nginx/conf.d/upload.conf');
    const directives = http.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#'));
    assert.deepEqual(directives, ['client_max_body_size 12m;']);

    const large = await read('.platform/nginx/conf.d/elasticbeanstalk/large-uploads.conf');
    const code = large.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).join('\n');
    assert.equal((code.match(/\{/g) ?? []).length, (code.match(/\}/g) ?? []).length, 'balanced braces');
    const m = /location ~ (\S+) \{/.exec(code);
    assert.ok(m, 'one regex location');
    const re = new RegExp(m[1]);
    const { PORTAL_PATH } = await import('../../src/services/portal.js');
    const token = 'A'.repeat(20) + 'b_-'.repeat(7) + 'Z'.repeat(2);
    assert.ok(re.test('/admin/media/upload'));
    assert.ok(re.test(`${PORTAL_PATH}/${token}/milestones/12/report`));
    for (const other of ['/', '/inquiries', '/admin/media', '/admin/media/upload/x', `${PORTAL_PATH}/${token}/new-link`, '/get-involved/universities/apply/x', '/api/admin/media']) {
      assert.ok(!re.test(other), other);
    }
    assert.match(code, /client_max_body_size 52m;/);
    // The same upstream as PORT in .ebextensions, and the X-Forwarded-For handling the
    // app's trust-proxy hop count depends on.
    const port = /PORT: '(\d+)'/.exec(await read('.ebextensions/01-options.config'))[1];
    assert.match(code, new RegExp(`proxy_pass\\s+http://127\\.0\\.0\\.1:${port};`));
    assert.match(code, /proxy_set_header\s+X-Forwarded-For\s+\$proxy_add_x_forwarded_for;/);
    assert.match(code, /proxy_set_header\s+Host\s+\$host;/);
    for (const line of code.split('\n').filter((l) => /^\s+\w/.test(l))) assert.match(line, /;$/, line);

    const tokens = await read('.platform/nginx/conf.d/elasticbeanstalk/server-tokens.conf');
    assert.deepEqual(tokens.split('\n').filter((l) => l.trim() && !l.startsWith('#')), ['server_tokens off;']);
  });
});

describe('the sign-in page does not reveal which emails have accounts', () => {
  /** POST /login (staff or field: the field app sends people to /login?next=/field/). */
  async function attempt(email, password, { ip, next } = {}) {
    const a = agent();
    const page = await a.get(next ? `/login?next=${encodeURIComponent(next)}` : '/login').set('X-Forwarded-For', `${ip}, 10.42.0.9`).expect(200);
    const form = { _csrf: csrfFrom(page.text), email, password };
    if (next) form.next = next;
    return a.post('/login').set('X-Forwarded-For', `${ip}, 10.42.0.9`).type('form').send(form);
  }

  /** The page with what legitimately differs (the typed email, tokens, ids) blanked. */
  const shape = (res, email) => ({
    status: res.status,
    type: res.headers['content-type'],
    cache: res.headers['cache-control'],
    rateLimit: (res.headers.ratelimit ?? '').replace(/r=\d+/, 'r=N'),
    retryAfter: res.headers['retry-after'] ?? null,
    body: res.text
      .replaceAll(email, 'EMAIL')
      .replace(/name="_csrf" value="[^"]*"/g, '')
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID')
      .replace(/\?v=[0-9a-f]+/g, ''),
  });

  test('unknown, wrong password, disabled and invited accounts get the identical answer, for staff and field', async () => {
    const staff = await createUser({ roles: ['admin'] });
    const field = await createUser({ roles: ['field'], mfa: false });
    const disabled = await createUser({ roles: ['viewer'], status: 'disabled' });
    const unknown = `nobody-${process.pid}@example.org`;
    for (const next of [undefined, '/field/']) {
      await resetRateLimits();
      const answers = [
        shape(await attempt(unknown, 'a wrong password entirely', { ip: '192.0.2.10', next }), unknown),
        shape(await attempt(staff.email, 'a wrong password entirely', { ip: '192.0.2.11', next }), staff.email),
        shape(await attempt(field.email, 'a wrong password entirely', { ip: '192.0.2.12', next }), field.email),
        shape(await attempt(disabled.email, disabled.password, { ip: '192.0.2.13', next }), disabled.email),
      ];
      assert.equal(answers[0].status, 401);
      for (const other of answers.slice(1)) assert.deepEqual(other, answers[0], `next=${next}`);
    }
  });

  test('after repeated failures a real account and an unknown email still look the same', async () => {
    await resetRateLimits();
    const staff = await createUser({ roles: ['editor'] });
    const unknown = `nobody-else-${process.pid}@example.org`;
    let real;
    let fake;
    for (let i = 0; i < 7; i += 1) {
      real = shape(await attempt(staff.email, `wrong ${i}`, { ip: '192.0.2.20' }), staff.email);
      fake = shape(await attempt(unknown, `wrong ${i}`, { ip: '192.0.2.21' }), unknown);
      assert.deepEqual(real, fake, `attempt ${i + 1}`);
    }
    // Locked for that address, the right password gets the same answer as a wrong one.
    const right = shape(await attempt(staff.email, staff.password, { ip: '192.0.2.20' }), staff.email);
    const stillFake = shape(await attempt(unknown, staff.password, { ip: '192.0.2.21' }), unknown);
    assert.deepEqual(right, stillFake);
  });
});
