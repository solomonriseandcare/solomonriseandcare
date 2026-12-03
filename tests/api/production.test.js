// The app as it runs in production (NODE_ENV=production behind the load balancer and
// nginx, §15, §17.6). Every other API test runs with NODE_ENV=test, where the session
// cookie is not Secure and HSTS is off, so this file starts the real app in a child
// process with production settings, on this file's test database, and talks to it over
// HTTP the way the load balancer does (X-Forwarded-Proto set by the proxy).
//
// Checked here: the session cookie is __Host-srca.sid (hardening sweep AUTH-H2: no other
// host under the domain can set or shadow it), HttpOnly, Secure and SameSite=Lax, never
// sent over plain HTTP, and its ID changes at each sign-in step; a cookie under the old
// name srca.sid is carried over once; a visitor's form token is the __Host-srca.csrf
// cookie, not a session (AUTH-4); the idle limits (12 hours
// staff, 30 days field-only); HSTS only when config.hsts is set (production, https, not
// the temporary *.elasticbeanstalk.com name); the §15 CSP plus frame-src 'self'; no
// X-Powered-By; the HTTP → HTTPS redirect, which leaves health checks alone; /media
// with nosniff, the stored Content-Type and a sandboxing CSP.
//
// How it sets up: createTestApp() builds this file's own database (and the helpers
// write users into it); its own in-process app is not used for HTTP here.
// startProduction() spawns a second Node process that runs the SERVER snippet below
// (what server.js does, without the background jobs) with productionEnv(), waits for
// it to print "READY <port>", and registers a teardown that stops it with SIGTERM before
// the database is dropped. Requests are plain fetch() calls with the headers the load
// balancer adds (viaAlb). The child inherits this process's environment, so the
// outbound block from scripts/offline.mjs still applies to it.
// Why it matters: the security settings that only switch on in production (Secure
// cookies, HSTS, the HTTPS redirect, __Host- cookie names) can't be seen in the other
// tests, and a mistake in them would be found only after launch.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createInterface } from 'node:readline';
import pg from 'pg';
import { createTestApp } from '../helpers/app.js';
import { registerTeardown } from '../helpers/testDb.js';
import { createUser, freshTotp, csrfFrom, signedInCookie } from '../helpers/auth.js';

const { db, dbName } = await createTestApp();
const { default: config, ROOT_DIR } = await import('../../src/config.js');

const PUBLIC_URL = 'https://srca.test';
const EXPECTED_CSP =
  "default-src 'self';script-src 'self';style-src 'self';img-src 'self' data: blob:;font-src 'self';" +
  "connect-src 'self';worker-src 'self' blob:;child-src blob:;frame-src 'self';frame-ancestors 'self';" +
  "form-action 'self';base-uri 'self';object-src 'none'";

/**
 * The environment a production instance gets: this file's database, the same secrets
 * as this process (so MFA secrets written by the test helpers decrypt), and the given
 * PUBLIC_BASE_URL. DB_ADMIN_URL is never set on Beanstalk, so it is left out.
 */
function productionEnv(extra = {}) {
  const env = {
    ...process.env,
    NODE_ENV: 'production',
    DB_NAME: dbName,
    DB_POOL_MAX: '2',
    SESSION_SECRET: config.sessionSecret,
    MFA_ENC_KEY: config.mfaEncKey.toString('base64'),
    IP_HASH_SALT: config.ipHashSalt,
    EMAIL_MODE: 'log',
    ...extra,
  };
  delete env.DB_ADMIN_URL;
  return env;
}

// What server.js does, minus the background jobs: build the app and listen.
const SERVER = `
const { createApp } = await import('./src/app.js');
const { closeDb } = await import('./src/db.js');
const app = await createApp();
const server = app.listen(0, '127.0.0.1', () => process.stdout.write('READY ' + server.address().port + '\\n'));
process.on('SIGTERM', () => {
  server.closeAllConnections();
  server.close(() => closeDb().finally(() => process.exit(0)));
  setTimeout(() => process.exit(1), 3000).unref();
});
`;

/** Start a production instance; resolves to its origin. Stopped before the database is dropped. */
async function startProduction(extra) {
  const child = spawn(process.execPath, ['--input-type=module', '-e', SERVER], {
    cwd: ROOT_DIR,
    env: productionEnv(extra),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  registerTeardown(async () => {
    if (child.exitCode !== null) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    child.kill('SIGTERM');
    await exited;
  });
  const port = await new Promise((resolve, reject) => {
    const lines = createInterface({ input: child.stdout });
    lines.on('line', (line) => {
      const m = /^READY (\d+)$/.exec(line);
      if (m) resolve(Number(m[1]));
    });
    child.once('exit', (code) => reject(new Error(`production app exited with ${code}:\n${stderr}`)));
  });
  return `http://127.0.0.1:${port}`;
}

/** What the load balancer forwards for a visitor on https (or http). */
const viaAlb = (proto = 'https') => ({ 'X-Forwarded-Proto': proto, 'X-Forwarded-For': '203.0.113.20, 10.42.0.17' });

// The production cookie names: the session and the visitor's form token.
const SID = '__Host-srca.sid';
const CSRF = '__Host-srca.csrf';

/** The Set-Cookie for one cookie name (the session's by default), parsed: { value, attrs: { httponly: true, … } }. */
function sessionCookie(res, name = SID) {
  const raw = res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
  if (!raw) return null;
  const [pair, ...rest] = raw.split(';').map((s) => s.trim());
  const attrs = Object.fromEntries(rest.map((a) => {
    const [k, ...v] = a.split('=');
    return [k.toLowerCase(), v.length ? v.join('=') : true];
  }));
  return { value: pair.slice(name.length + 1), attrs, raw };
}

// Hours until a parsed cookie expires, for the idle-limit checks.
const hoursLeft = (cookie) => (Date.parse(cookie.attrs.expires) - Date.now()) / 3_600_000;

const origin = await startProduction({ PUBLIC_BASE_URL: PUBLIC_URL });

/** fetch against the production instance, never following redirects. */
const hit = (path, init = {}) => fetch(origin + path, { redirect: 'manual', ...init, headers: { ...viaAlb(), ...init.headers } });

/** Sign in through the real pages; returns the cookies seen at each step. */
async function signInSteps(user) {
  const page = await hit('/login');
  assert.equal(sessionCookie(page), null, 'the sign-in form starts no session');
  const formCookie = sessionCookie(page, CSRF);
  assert.ok(formCookie, 'its token rides on the visitor cookie');
  const login = await hit('/login', {
    method: 'POST',
    headers: { Cookie: `${CSRF}=${formCookie.value}`, 'Content-Type': 'application/x-www-form-urlencoded', Origin: PUBLIC_URL },
    body: new URLSearchParams({ _csrf: csrfFrom(await page.text()), email: user.email, password: user.password }),
  });
  assert.equal(login.status, 303, 'password accepted');
  const afterPassword = sessionCookie(login);
  const steps = { formCookie, afterPassword, location: login.headers.get('location') };
  if (steps.location !== '/mfa') return steps;
  const mfaPage = await hit('/mfa', { headers: { Cookie: `${SID}=${afterPassword.value}` } });
  const mfa = await hit('/mfa', {
    method: 'POST',
    headers: { Cookie: `${SID}=${afterPassword.value}`, 'Content-Type': 'application/x-www-form-urlencoded', Origin: PUBLIC_URL },
    body: new URLSearchParams({ _csrf: csrfFrom(await mfaPage.text()), code: await freshTotp(user.mfaSecret) }),
  });
  assert.equal(mfa.status, 303, 'code accepted');
  return { ...steps, afterMfa: sessionCookie(mfa), location: mfa.headers.get('location') };
}

// Headers every production response carries: the §15 CSP, nosniff, HSTS, and no
// X-Powered-By (which would name the framework).
describe('production: headers on every response', () => {
  test('the §15 CSP plus frame-src, nosniff, no X-Powered-By, HSTS for a year', async () => {
    for (const path of ['/', '/login', '/api/health', '/no-such-page', '/fonts/figtree-400.woff2']) {
      const res = await hit(path);
      assert.equal(res.headers.get('content-security-policy'), EXPECTED_CSP, path);
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff', path);
      assert.equal(res.headers.get('x-powered-by'), null, path);
      assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000', path);
      await res.arrayBuffer();
    }
  });
});

// §17.6: the load balancer forwards http requests too, so the app redirects them to
// https on the configured host (never one taken from the request's Host header), while
// the health check, which comes without X-Forwarded-Proto, is answered directly.
describe('production: HTTPS fallback (§15, §17.6)', () => {
  test('a request the load balancer received over http is sent to https on the configured host', async () => {
    const get = await hit('/about?x=1', { headers: viaAlb('http') });
    assert.equal(get.status, 301);
    assert.equal(get.headers.get('location'), `${PUBLIC_URL}/about?x=1`);
    const post = await hit('/inquiries', { method: 'POST', headers: viaAlb('http') });
    assert.equal(post.status, 308, 'a form post keeps its method');
  });

  test('a forged Host cannot choose where the redirect goes', async () => {
    const res = await fetch(`${origin}/about`, { redirect: 'manual', headers: { ...viaAlb('http'), 'X-Forwarded-Host': 'evil.example' } });
    assert.equal(res.headers.get('location'), `${PUBLIC_URL}/about`);
  });

  test('the load balancer health check (no X-Forwarded-Proto) is answered, not redirected', async () => {
    const res = await fetch(`${origin}/api/health`, { redirect: 'manual' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
  });
});

// The session cookie in production: a __Host- name (only this exact host can set it),
// HttpOnly, Secure and SameSite=Lax; a new session id after each sign-in step (so a
// fixed session can't be taken over), and different idle limits for staff and field
// accounts.
describe('production: the session cookie (§15)', () => {
  // __Host-: the browser accepts the cookie only Secure, for Path=/ and with no Domain.
  const assertHostCookie = (cookie) => {
    assert.ok(cookie);
    assert.equal(cookie.attrs.httponly, true, cookie.raw);
    assert.equal(cookie.attrs.secure, true, cookie.raw);
    assert.equal(String(cookie.attrs.samesite).toLowerCase(), 'lax', cookie.raw);
    assert.equal(cookie.attrs.path, '/', cookie.raw);
    assert.equal(cookie.attrs.domain, undefined, cookie.raw);
  };

  test('__Host-srca.sid and the visitor’s __Host-srca.csrf are HttpOnly, Secure, SameSite=Lax, Path=/ and host-only', async () => {
    const page = await hit('/login');
    assert.equal(page.headers.get('cache-control'), 'private, no-store');
    assertHostCookie(sessionCookie(page, CSRF));
    const field = await createUser({ roles: ['field'], mfa: false });
    const steps = await signInSteps(field);
    assertHostCookie(steps.afterPassword);
  });

  test('they are never sent over plain http', async () => {
    const res = await fetch(`${origin}/login`, { redirect: 'manual' });
    assert.equal(res.status, 200);
    assert.equal(sessionCookie(res), null);
    assert.equal(sessionCookie(res, CSRF), null);
  });

  test('a session under the old cookie name is carried over once to the new one', async () => {
    const { id, cookie } = await signedInCookie(['editor']); // "srca.sid=…", as before the prefix
    const res = await hit('/api/auth/session', { headers: { Cookie: cookie } });
    assert.equal((await res.json()).user?.id, id, 'still signed in');
    const moved = sessionCookie(res);
    assertHostCookie(moved);
    assert.equal(moved.value, cookie.slice('srca.sid='.length), 'same session, new name');
    assert.match(sessionCookie(res, 'srca.sid')?.raw ?? '', /Expires=Thu, 01 Jan 1970/, 'the old cookie is cleared');
    const next = await hit('/api/auth/session', { headers: { Cookie: `${SID}=${moved.value}` } });
    assert.equal((await next.json()).user?.id, id);
  });

  test('staff: a new session ID after the password and again after the code; 12-hour idle limit', async () => {
    const editor = await createUser({ roles: ['editor'] });
    const steps = await signInSteps(editor);
    assert.equal(steps.location, '/admin/website', 'a Website editor starts on the Website (R23)');
    assert.ok(steps.afterPassword, 'the password starts a session');
    assert.notEqual(steps.afterMfa.value, steps.afterPassword.value, 'regenerated after the code');
    for (const c of [steps.afterPassword, steps.afterMfa]) {
      assert.equal(c.attrs.secure, true);
      assert.equal(c.attrs.httponly, true);
      assert.equal(String(c.attrs.samesite).toLowerCase(), 'lax');
    }
    const hours = hoursLeft(steps.afterMfa);
    assert.ok(hours > 11.9 && hours <= 12.01, `12 hours (got ${hours.toFixed(2)})`);
    const sid = decodeURIComponent(steps.afterPassword.value).replace(/^s:/, '').split('.')[0];
    assert.equal((await db('session').where({ sid })).length, 0, 'the pending session is gone from the store');

    // The Website editor's start (R23; /admin sends them there); signed in, it opens,
    // and the session is renewed.
    const admin = await hit('/admin/website', { headers: { Cookie: `${SID}=${steps.afterMfa.value}` } });
    assert.equal(admin.status, 200);
    const renewed = sessionCookie(admin);
    assert.ok(renewed && hoursLeft(renewed) > 11.9, 'rolling: each request renews the 12 hours');
  });

  test('field-only: a new session ID at sign-in and a 30-day idle limit', async () => {
    const field = await createUser({ roles: ['field'], mfa: false });
    const steps = await signInSteps(field);
    assert.equal(steps.location, '/field/');
    assert.ok(steps.afterPassword, 'signing in starts the session');
    assert.equal(steps.afterPassword.attrs.secure, true);
    const days = hoursLeft(steps.afterPassword) / 24;
    assert.ok(days > 29.9 && days <= 30.001, `30 days (got ${days.toFixed(2)})`);
  });
});

// /media in production: the stored Content-Type with nosniff and a sandboxing CSP, so
// an uploaded file can never run as a page on SRCA's own address.
describe('production: media (§11.4, §15)', () => {
  test('a public file: nosniff, its stored Content-Type, a sandboxing CSP', async () => {
    const row = await db('media as m').join('v_media_public_usable as u', 'u.media_id', 'm.id').first('m.id', 'm.mime_type');
    assert.ok(row, 'the seed has a public media item');
    const res = await hit(`/media/${row.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), row.mime_type);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    await res.arrayBuffer();
  });
});

describe('production: the satellite tile host in the CSP (field app and admin only)', () => {
  const TILES = 'https://tiles.example.test/tile/{z}/{y}/{x}?token=prod-test-key';
  const STAFF_CSP = EXPECTED_CSP.replace("img-src 'self' data: blob:;", "img-src 'self' data: blob: https://tiles.example.test;");

  test('public pages keep the §15 policy; /field and /admin may load tiles; the key is never sent', async () => {
    const tiled = await startProduction({ PUBLIC_BASE_URL: PUBLIC_URL, MAP_TILES_URL: TILES, MAP_TILES_ATTRIBUTION: 'Test imagery' });
    const get = (path) => fetch(tiled + path, { redirect: 'manual', headers: viaAlb() });
    for (const path of ['/', '/about', '/login', '/api/health', '/fieldwork', '/fonts/figtree-400.woff2', '/administration']) {
      const res = await get(path);
      assert.equal(res.headers.get('content-security-policy'), EXPECTED_CSP, path);
      await res.arrayBuffer();
    }
    // (/field without the slash is express.static's own redirect, with its own policy.)
    for (const path of ['/field/', '/field/sw.js', '/field/app.js', '/admin', '/admin/projects']) {
      const res = await get(path);
      assert.equal(res.headers.get('content-security-policy'), STAFF_CSP, path);
      for (const [name, value] of res.headers) assert.doesNotMatch(value, /prod-test-key/, `${path}: ${name}`);
      await res.arrayBuffer();
    }
  });

  test('a production instance refuses an http:// tile template, without printing it', async () => {
    const run = promisify(execFile);
    await assert.rejects(
      run(process.execPath, ['--input-type=module', '-e', "await import('./src/config.js');"], {
        cwd: ROOT_DIR,
        env: productionEnv({ PUBLIC_BASE_URL: PUBLIC_URL, MAP_TILES_URL: 'http://tiles.example.test/{z}/{y}/{x}?token=prod-test-key', MAP_TILES_ATTRIBUTION: 'x' }),
      }),
      (err) => {
        assert.equal(err.code, 1);
        assert.match(err.stderr, /MAP_TILES_URL: must use https/);
        assert.doesNotMatch(err.stderr, /prod-test-key/);
        return true;
      },
    );
  });
});

// HSTS tells browsers to use https for a year. It is sent only on the real custom
// domain, so a mistake on the temporary Beanstalk name can't lock browsers out of it.
describe('HSTS only when config.hsts is set (§15 "once the custom domain works")', () => {
  const run = promisify(execFile);
  const hstsFor = async (env) => {
    const { stdout } = await run(
      process.execPath,
      ['--input-type=module', '-e', "const { default: c } = await import('./src/config.js'); process.stdout.write(JSON.stringify({ hsts: c.hsts }));"],
      { cwd: ROOT_DIR, env: productionEnv(env) },
    );
    return JSON.parse(stdout).hsts;
  };

  test('config.hsts: production on the https custom domain only', async () => {
    assert.equal(await hstsFor({ PUBLIC_BASE_URL: 'https://solomonriseandcare.org' }), true);
    assert.equal(await hstsFor({ PUBLIC_BASE_URL: 'https://srca-prod.ap-southeast-2.elasticbeanstalk.com' }), false);
    assert.equal(await hstsFor({ PUBLIC_BASE_URL: 'http://localhost:8080' }), false);
    assert.equal(await hstsFor({ NODE_ENV: 'development', PUBLIC_BASE_URL: 'https://solomonriseandcare.org' }), false);
  });

  test('a production instance on the temporary Beanstalk name sends no HSTS', async () => {
    const eb = await startProduction({ PUBLIC_BASE_URL: 'https://srca-prod.ap-southeast-2.elasticbeanstalk.com' });
    const res = await fetch(`${eb}/api/health`, { headers: viaAlb() });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('strict-transport-security'), null);
    assert.equal(res.headers.get('content-security-policy'), EXPECTED_CSP);
  });
});

// server.js checks the database before it serves anything: a migration this version
// needs that changed a trigger and added no column (2026-12-03-users-last-seen-updated-at.sql)
// is checked like the columns, so the app refuses to start without it.
describe('production: server.js refuses a database a migration has not reached', () => {
  test('the old users_set_updated_at (no 2026-12-03 file): exits 1 and names the file', async () => {
    const target = new URL(process.env.DB_ADMIN_URL);
    target.pathname = `/${dbName}`;
    const su = new pg.Client({ connectionString: target.toString() });
    await su.connect();
    const triggerDef = async () =>
      (await su.query(`select pg_get_triggerdef(oid) as def from pg_trigger where tgrelid = 'public.users'::regclass and tgname = 'users_set_updated_at'`)).rows[0].def;
    const current = await triggerDef();
    assert.match(current, /last_seen_at/, 'db/schema.sql has the 2026-12-03 trigger');
    try {
      await su.query(`
        drop trigger users_set_updated_at on users;
        create trigger users_set_updated_at before update on users for each row
          when (old.* is distinct from new.*) execute function set_updated_at();`);
      const run = promisify(execFile);
      await assert.rejects(
        run(process.execPath, ['server.js'], {
          cwd: ROOT_DIR,
          env: productionEnv({ PUBLIC_BASE_URL: PUBLIC_URL, PORT: String(40000 + Math.floor(Math.random() * 20000)), COST_EXPLORER: 'off' }),
          timeout: 30_000,
        }),
        (err) => {
          assert.equal(err.code, 1, `exited by itself: ${err.stdout}${err.stderr}`);
          const fatal = err.stdout
            .split('\n')
            .filter((l) => l.startsWith('{'))
            .map((l) => JSON.parse(l))
            .find((l) => l.level === 60);
          assert.ok(fatal, `stdout: ${err.stdout}\nstderr: ${err.stderr}`);
          assert.deepEqual(fatal.missing, ['the trigger users.users_set_updated_at of 2026-12-03-users-last-seen-updated-at.sql'], 'only the trigger: every column is there');
          assert.match(fatal.msg, /a migration in db\/migrations\/ has not been applied/);
          assert.doesNotMatch(err.stdout, /SRCA web listening/);
          return true;
        },
      );
    } finally {
      await su.query(`drop trigger users_set_updated_at on users; ${current}`);
      assert.equal(await triggerDef(), current, 'put back');
      await su.end();
    }
  });
});
