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
//
// Set-up: one app and database for the file. Four callers are prepared once: a
// visitor (an agent that opened /login, so it holds a CSRF token but no account), and
// field-only, viewer and admin sessions from signedInCookie. Each test sends one
// request per route, six at a time, collects every route that answered wrongly, and
// asserts the list is empty, so a failure names every broken route at once rather
// than stopping at the first. The admin is used for the CSRF checks on purpose: if a
// request got past CSRF it would be allowed to act, so a 403 can only come from CSRF.
// This file checks the guard layer only (sign-in, role, CSRF, the field header);
// which admin role may open which screen is checked in each area's own tests.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createTestApp } from '../helpers/app.js';
import { csrfFrom, signedInCookie } from '../helpers/auth.js';
import { inventory, sample } from '../helpers/routes.js';

const { app, request, agent } = await createTestApp();
const { resetRateLimits } = await import('../../src/middleware/rateLimits.js');

/**
 * Routes under /admin or /api/admin that a visitor or a field-only account may reach.
 * Each entry needs a reason, and must match a real route (a stale entry fails).
 *   { method: 'GET', path: '/admin/example', reason: 'why this one is open' }
 * There are none: everything under /admin is for admin-site roles (§4).
 */
const ADMIN_ALLOWLIST = [];

/**
 * Writes outside /api/field that may skip the CSRF token, and only for the exact body
 * given. Each entry needs a reason and must match a real route (a stale entry fails).
 */
const CSRF_BODY_ALLOWLIST = [
  {
    method: 'POST',
    path: '/unsubscribe/:token',
    body: 'List-Unsubscribe=One-Click',
    reason:
      'RFC 8058 one-click unsubscribe (final polish D5): mail programs post this exact body from their own servers with no cookie or form; the opaque link token is the authorisation and can only stop its own emails',
  },
];

const CROSS_SITE = 'https://evil.example';

// ---------------------------------------------------------------------------------
// The inventory (tests/helpers/routes.js)

const routes = inventory(app);
const label = (r) => `${r.method} ${r.path}`;
const under = (prefix) => (r) => r.path === prefix || r.path.startsWith(`${prefix}/`);
const allowlisted = (r) => ADMIN_ALLOWLIST.some((a) => a.method === r.method && a.path === r.path);

const adminPages = routes.filter(under('/admin')).filter((r) => !allowlisted(r));
const adminApis = routes.filter(under('/api/admin')).filter((r) => !allowlisted(r));
const fieldApis = routes.filter(under('/api/field'));
const writesOutsideField = routes.filter((r) => r.method !== 'GET' && !under('/api/field')(r));

// Runs the checks in small parallel batches: fast, but gentle on the 3-connection
// test pool.
/** Run `fn` over `items`, a few at a time; returns the failures it reports. */
async function each(items, fn, width = 6) {
  const failures = [];
  for (let i = 0; i < items.length; i += width) {
    const batch = await Promise.all(items.slice(i, i + width).map(async (item) => fn(item)));
    failures.push(...batch.filter(Boolean));
  }
  return failures;
}

// One request to a route with every path parameter filled by sample() (':id' -> '1').
// Pages get a form body and APIs a JSON body, as each would really receive.
/** Send `route` with the given headers and, for writes, a body of the given kind. */
function send(client, route, { headers = {}, body = 'json', token } = {}) {
  let req = client[route.method.toLowerCase()](sample(route.path));
  for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
  if (route.method === 'GET') return req;
  if (body === 'form') return req.type('form').send(token ? { _csrf: token } : {});
  if (token) req = req.set('X-CSRF-Token', token);
  return req.set('Content-Type', 'application/json').send('{}');
}

// How a refusal is recognised: APIs answer JSON with error.code; pages render the
// error page, whose heading carries data-cms-key="errors.<kind>.title".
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

// Guards against a silent pass: if the router walk found nothing, every "for each
// route" test below would pass on an empty list.
describe('the inventory', () => {
  test('finds the routers app.js mounts (an empty walk can never pass)', () => {
    // Floors only prove the walk found the routers. Lowered for the 2026-12 redesign,
    // which folds several admin screens together and removes the check-in and map-pin
    // admin APIs (the routes that remain are each still checked below).
    assert.ok(adminPages.length >= 60, `admin pages: ${adminPages.length}`);
    assert.ok(adminApis.length >= 15, `admin APIs: ${adminApis.length}`);
    assert.ok(fieldApis.length >= 5, `field APIs: ${fieldApis.length}`);
    assert.ok(writesOutsideField.length >= 80, `writes outside /api/field: ${writesOutsideField.length}`);
    for (const known of ['GET /admin', 'POST /admin/inquiries/contacts/bulk', 'GET /api/field/bootstrap', 'PUT /api/field/photos/:id', 'POST /login', 'POST /inquiries']) {
      assert.ok(routes.some((r) => label(r) === known), known);
    }
  });

  test('every allowlist entry is a real route with a reason', () => {
    for (const a of [...ADMIN_ALLOWLIST, ...CSRF_BODY_ALLOWLIST]) {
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

// The field API is called by the PWA with the X-SRCA-Client: field header. A
// browser cannot send a custom header cross-site without a CORS preflight (which
// the app never grants), so the header is a second CSRF guard on top of the token
// and the Origin check.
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

  // The single CSRF exception: the exact one-click body is accepted on the
  // unsubscribe route and nowhere else, so it cannot be used to skip CSRF on any other
  // write.
  test('the one-click unsubscribe body gets past CSRF only on its allowlisted route', async () => {
    const [entry] = CSRF_BODY_ALLOWLIST;
    const failures = await each(writesOutsideField, async (r) => {
      const res = await request[r.method.toLowerCase()](sample(r.path)).type('form').send(entry.body);
      const exempt = CSRF_BODY_ALLOWLIST.some((a) => a.method === r.method && a.path === r.path);
      if (exempt) return res.status === 200 ? null : `${label(r)} (exempt) → ${res.status}`;
      return res.status === 403 ? null : `${label(r)} → ${res.status}`;
    });
    assert.deepEqual(failures, []);
  });

  test('a cross-site Referer without Origin is refused the same way', async () => {
    const failures = await each(writesOutsideField, async (r) =>
      refused(r, await send(admin.client, r, { body: isApi(r) ? 'json' : 'form', token: admin.token, headers: { Referer: `${CROSS_SITE}/page` } })),
    );
    assert.deepEqual(failures, []);
  });
});
