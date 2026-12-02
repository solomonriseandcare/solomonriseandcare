// Route inventory (§4 deny by default, §15 authorization and CSRF, §21.1 #4 and #10).
// Instead of listing routes, this walks the routers app.js actually mounts and checks
// every one of them, so a route added later is covered the day it is added, without
// anyone editing this file:
//
//   * every route under /admin and /api/admin answers a visitor with a sign-in redirect
//     (pages) or 401 (APIs), and a field-only account with 403, unless it is on
//     ADMIN_ALLOWLIST below with a reason;
//   * every /api/field route needs a session (401) and the field.use capability (403);
//   * every non-GET route outside /api/field refuses a request without the CSRF token,
//     and one from another site even with the token (403);
//   * every /api/field write refuses a request without `X-SRCA-Client: field` (it then
//     needs a token like anything else, and with the token gets 400) and a request with
//     a foreign Origin (403), and every /api/field read needs the header.
//
// Path parameters are filled with a placeholder: every guard checked here runs before a
// route reads its parameters.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';

const { app, request, agent } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

/**
 * Routes under /admin or /api/admin that a visitor or a field-only account may reach.
 * Each entry needs a reason, and must match a real route (a stale entry fails).
 *   { method: 'GET', path: '/admin/example', reason: 'why this one is open' }
 * There are none: everything under /admin is for admin-site roles (§4).
 */
const ADMIN_ALLOWLIST = [];

const CROSS_SITE = 'https://evil.example';

// ---------------------------------------------------------------------------------
// The inventory

const join = (...parts) => `/${parts.join('/')}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

/**
 * Every route the app serves, read from Express 5's router (router@2 keeps each
 * layer's mount path as `rawPath`; `slash` marks a mount at '/').
 * @returns {{method: string, path: string}[]}
 */
function inventory(application) {
  const routes = [];
  const visit = (stack, prefix) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const p of [].concat(layer.route.path)) {
          if (typeof p !== 'string') throw new Error(`route-guards cannot read the route ${p} under ${prefix}; give it a string path`);
          for (const m of Object.keys(layer.route.methods)) {
            const methods = m === '_all' ? ['get', 'post'] : [m];
            for (const method of methods) routes.push({ method: method.toUpperCase(), path: join(prefix, p) });
          }
        }
      } else if (Array.isArray(layer.handle?.stack)) {
        if (!layer.slash && typeof layer.rawPath !== 'string') {
          throw new Error(`route-guards cannot read the mount path ${layer.rawPath} under ${prefix}; mount it at a string path`);
        }
        visit(layer.handle.stack, layer.slash ? prefix : join(prefix, layer.rawPath));
      }
    }
  };
  visit(application.router.stack, '');
  const seen = new Set();
  return routes.filter((r) => {
    const key = `${r.method} ${r.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** A concrete URL for a route pattern: ':id' → '1', '{*rest}' → 'x', optional braces dropped. */
const sample = (pattern) =>
  pattern
    .replace(/\{\/?\*\w+\}/g, '/x')
    .replace(/\*\w+/g, 'x')
    .replace(/:\w+/g, '1')
    .replace(/[{}]/g, '');

const routes = inventory(app);
const label = (r) => `${r.method} ${r.path}`;
const under = (prefix) => (r) => r.path === prefix || r.path.startsWith(`${prefix}/`);
const allowlisted = (r) => ADMIN_ALLOWLIST.some((a) => a.method === r.method && a.path === r.path);

const adminPages = routes.filter(under('/admin')).filter((r) => !allowlisted(r));
const adminApis = routes.filter(under('/api/admin')).filter((r) => !allowlisted(r));
const fieldApis = routes.filter(under('/api/field'));
const writesOutsideField = routes.filter((r) => r.method !== 'GET' && !under('/api/field')(r));

/** Run `fn` over `items`, a few at a time; returns the failures it reports. */
async function each(items, fn, width = 6) {
  const failures = [];
  for (let i = 0; i < items.length; i += width) {
    const batch = await Promise.all(items.slice(i, i + width).map(async (item) => fn(item)));
    failures.push(...batch.filter(Boolean));
  }
  return failures;
}

/** Send `route` with the given headers and, for writes, a body of the given kind. */
function send(client, route, { headers = {}, body = 'json', token } = {}) {
  let req = client[route.method.toLowerCase()](sample(route.path));
  for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
  if (route.method === 'GET') return req;
  if (body === 'form') return req.type('form').send(token ? { _csrf: token } : {});
  if (token) req = req.set('X-CSRF-Token', token);
  return req.set('Content-Type', 'application/json').send('{}');
}

const isApi = (r) => r.path.startsWith('/api/');
const errorCode = (res) => res.body?.error?.code;
const pageKind = (res) => /data-cms-key="errors\.(\w+)\.title"/.exec(res.text ?? '')?.[1];

// ---------------------------------------------------------------------------------
// Sessions

/** A visitor's session: the sign-in page gives it a CSRF token. */
async function visitorSession() {
  const a = agent();
  const page = await a.get('/login').expect(200);
  return { client: a, token: csrfFrom(page.text) };
}

/** A signed-in session with these roles, and its CSRF token. */
async function roleSession(roles) {
  const { cookie } = await signedInCookie(roles);
  const res = await request.get('/api/auth/session').set('Cookie', cookie).expect(200);
  assert.ok(res.body.csrfToken, `${roles} session has a token`);
  const client = {};
  for (const m of ['get', 'post', 'put', 'patch', 'delete']) client[m] = (url) => request[m](url).set('Cookie', cookie);
  return { client, token: res.body.csrfToken };
}

const visitor = await visitorSession();
const fieldOnly = await roleSession(['field']);
const viewer = await roleSession(['viewer']);
const admin = await roleSession(['admin']);

// ---------------------------------------------------------------------------------

describe('the inventory', () => {
  test('finds the routers app.js mounts (an empty walk can never pass)', () => {
    // Floors only prove the walk found the routers. Lowered for the 2026-12 redesign,
    // which folds several admin screens together and removes the check-in and map-pin
    // admin APIs (the routes that remain are each still checked below).
    assert.ok(adminPages.length >= 60, `admin pages: ${adminPages.length}`);
    assert.ok(adminApis.length >= 15, `admin APIs: ${adminApis.length}`);
    assert.ok(fieldApis.length >= 5, `field APIs: ${fieldApis.length}`);
    assert.ok(writesOutsideField.length >= 80, `writes outside /api/field: ${writesOutsideField.length}`);
    for (const known of ['GET /admin', 'POST /admin/inquiries/contacts/merge', 'GET /api/field/bootstrap', 'PUT /api/field/photos/:id', 'POST /login', 'POST /inquiries']) {
      assert.ok(routes.some((r) => label(r) === known), known);
    }
  });

  test('every allowlist entry is a real route with a reason', () => {
    for (const a of ADMIN_ALLOWLIST) {
      assert.ok(a.reason && a.reason.length > 10, `${a.method} ${a.path} needs a reason`);
      assert.ok(routes.some((r) => r.method === a.method && r.path === a.path), `${a.method} ${a.path} is not a route any more`);
    }
  });
});

describe('/admin and /api/admin: deny by default (§4, §21.1 #4)', () => {
  test('a visitor is sent to sign in from every admin page', async () => {
    const failures = await each(adminPages, async (r) => {
      const res = await send(visitor.client, r, { body: 'form', token: visitor.token });
      const ok = (res.status === 302 || res.status === 303) && /^\/login(\?|$)/.test(res.headers.location ?? '');
      return ok ? null : `${label(r)} → ${res.status} ${res.headers.location ?? ''}`;
    });
    assert.deepEqual(failures, []);
  });

  test('a visitor gets 401 from every admin API', async () => {
    const failures = await each(adminApis, async (r) => {
      const res = await send(visitor.client, r, { token: visitor.token });
      return res.status === 401 && errorCode(res) === 'unauthenticated' ? null : `${label(r)} → ${res.status} ${errorCode(res)}`;
    });
    assert.deepEqual(failures, []);
  });

  test('a field-only account gets 403 from every admin page and API', async () => {
    const failures = await each([...adminPages, ...adminApis], async (r) => {
      const res = await send(fieldOnly.client, r, { body: isApi(r) ? 'json' : 'form', token: fieldOnly.token });
      if (res.status !== 403) return `${label(r)} → ${res.status}`;
      const kind = isApi(r) ? errorCode(res) : pageKind(res);
      return kind === 'forbidden' ? null : `${label(r)} → 403 ${kind}`;
    });
    assert.deepEqual(failures, []);
  });
});

describe('/api/field: a field session and the field client (§11.2, §15)', () => {
  const fieldHeaders = { 'X-SRCA-Client': 'field' };

  test('a visitor gets 401 from every field API', async () => {
    const failures = await each(fieldApis, async (r) => {
      const res = await send(request, r, { headers: fieldHeaders });
      return res.status === 401 && errorCode(res) === 'unauthenticated' ? null : `${label(r)} → ${res.status} ${errorCode(res)}`;
    });
    assert.deepEqual(failures, []);
  });

  test('an account without the field role gets 403 from every field API', async () => {
    const failures = await each(fieldApis, async (r) => {
      const res = await send(viewer.client, r, { headers: fieldHeaders });
      return res.status === 403 && errorCode(res) === 'forbidden' ? null : `${label(r)} → ${res.status} ${errorCode(res)}`;
    });
    assert.deepEqual(failures, []);
  });

  test('every field write without X-SRCA-Client: field is refused: 403 without a token, 400 with one', async () => {
    const writes = fieldApis.filter((r) => r.method !== 'GET');
    assert.ok(writes.length >= 4);
    const failures = await each(writes, async (r) => {
      const bare = await send(fieldOnly.client, r);
      if (bare.status !== 403 || errorCode(bare) !== 'csrf_failed') return `${label(r)} no header, no token → ${bare.status} ${errorCode(bare)}`;
      const withToken = await send(fieldOnly.client, r, { token: fieldOnly.token });
      if (withToken.status !== 400 || errorCode(withToken) !== 'field_client_required') return `${label(r)} no header, token → ${withToken.status} ${errorCode(withToken)}`;
      return null;
    });
    assert.deepEqual(failures, []);
  });

  test('every field write from another site is refused, even with the header', async () => {
    const failures = await each(fieldApis.filter((r) => r.method !== 'GET'), async (r) => {
      const res = await send(fieldOnly.client, r, { headers: { ...fieldHeaders, Origin: CROSS_SITE } });
      return res.status === 403 && errorCode(res) === 'csrf_failed' ? null : `${label(r)} → ${res.status} ${errorCode(res)}`;
    });
    assert.deepEqual(failures, []);
  });

  test('every field read needs the header too; with it, the field account gets in', async () => {
    const reads = fieldApis.filter((r) => r.method === 'GET');
    assert.ok(reads.length >= 1);
    const failures = await each(reads, async (r) => {
      const res = await send(fieldOnly.client, r);
      return res.status === 400 && errorCode(res) === 'field_client_required' ? null : `${label(r)} → ${res.status} ${errorCode(res)}`;
    });
    assert.deepEqual(failures, []);
    await resetRateLimits();
    await fieldOnly.client.get('/api/field/bootstrap').set('X-SRCA-Client', 'field').expect(200);
  });
});

describe('CSRF on every write outside /api/field (§15, §21.1 #10)', () => {
  // As a signed-in admin, so a request that got past the check would be allowed to act.
  const refused = (r, res) => {
    if (res.status !== 403) return `${label(r)} → ${res.status}`;
    const kind = isApi(r) ? errorCode(res) : pageKind(res);
    return kind === (isApi(r) ? 'csrf_failed' : 'form_expired') ? null : `${label(r)} → 403 ${kind}`;
  };

  test('without the token: 403', async () => {
    const failures = await each(writesOutsideField, async (r) => refused(r, await send(admin.client, r, { body: isApi(r) ? 'json' : 'form' })));
    assert.deepEqual(failures, []);
  });

  test('from another site, even with the right token: 403', async () => {
    const failures = await each(writesOutsideField, async (r) =>
      refused(r, await send(admin.client, r, { body: isApi(r) ? 'json' : 'form', token: admin.token, headers: { Origin: CROSS_SITE } })),
    );
    assert.deepEqual(failures, []);
  });

  test('a cross-site Referer without Origin is refused the same way', async () => {
    const failures = await each(writesOutsideField, async (r) =>
      refused(r, await send(admin.client, r, { body: isApi(r) ? 'json' : 'form', token: admin.token, headers: { Referer: `${CROSS_SITE}/page` } })),
    );
    assert.deepEqual(failures, []);
  });
});
