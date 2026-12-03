// Satellite tile configuration and the per-path CSP (DECISIONS: "Satellite map: Esri
// World Imagery, online only"), plus the other settings that arrived with the 2026-12
// redesign in src/config.js (sender, Reply-To, Cost Explorer, staff time zone).
//
// MAP_TILES_URL holds the provider's key, so: a bad value stops the app at boot without
// printing it; only the tile ORIGIN reaches a header, and only on /field and /admin
// responses; nothing public ever carries the template, its host or its key; the field
// service worker keeps no tile cache (the provider's terms forbid offline caching).
//
// How it sets up: createTestApp() starts this file's app with a test tile template and
// credit in MAP_TILES_URL and MAP_TILES_ATTRIBUTION (both are blanked for every other
// test file), so the staff CSP and pages carry a tile host here. Start-up rules are
// checked by loading src/config.js in a child process with chosen variables
// (configWith()), because config is read once per process. PUBLIC_CSP and STAFF_CSP are
// the exact headers expected on public and staff responses.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const TEMPLATE = 'https://tiles.example.test/tile/{z}/{y}/{x}?token=test-key-123';
const { request, db } = await createTestApp({ env: { MAP_TILES_URL: TEMPLATE, MAP_TILES_ATTRIBUTION: 'Test imagery credit' } });
const { default: config, ROOT_DIR, ESRI_ATTRIBUTION, DEFAULT_STAFF_TZ } = await import('../../src/config.js');
const { imgSrcTail, STAFF_MAP_PATH } = await import('../../src/middleware/csp.js');

// The §15 policy every public response carries, and the staff one, which only adds the
// tile host to img-src.
const PUBLIC_CSP =
  "default-src 'self';script-src 'self';style-src 'self';img-src 'self' data: blob:;font-src 'self';" +
  "connect-src 'self';worker-src 'self' blob:;child-src blob:;frame-src 'self';frame-ancestors 'self';" +
  "form-action 'self';base-uri 'self';object-src 'none'";
const STAFF_CSP = PUBLIC_CSP.replace("img-src 'self' data: blob:;", "img-src 'self' data: blob: https://tiles.example.test;");

const run = promisify(execFile);

/**
 * src/config.js in a child process with these environment values (development unless
 * NODE_ENV is given). Resolves to { code, config, stderr }.
 */
async function configWith(env) {
  const script =
    "const { default: c } = await import('./src/config.js');" +
    'process.stdout.write(JSON.stringify({ mapTiles: c.mapTiles, email: c.email, costExplorer: c.costExplorer, staffTz: c.staffTz }));';
  try {
    const { stdout, stderr } = await run(process.execPath, ['--input-type=module', '-e', script], {
      cwd: ROOT_DIR,
      env: { ...process.env, NODE_ENV: 'development', STAFF_TZ: '', ...env },
    });
    return { code: 0, config: JSON.parse(stdout), stderr };
  } catch (err) {
    return { code: err.code, config: null, stderr: err.stderr };
  }
}

// Parsing and validating the tile settings at boot. The template holds the provider's
// key, so an error names the setting and never prints its value.
describe('MAP_TILES_URL and MAP_TILES_ATTRIBUTION (src/config.js)', () => {
  test('unset: no satellite map', async () => {
    const out = await configWith({ MAP_TILES_URL: '', MAP_TILES_ATTRIBUTION: '' });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.config.mapTiles, null);
  });

  test('an Esri template without attribution gets the Esri credit; the origin has no path, query or key', async () => {
    const esri = 'https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=esri-key-9';
    const out = await configWith({ MAP_TILES_URL: esri, MAP_TILES_ATTRIBUTION: '' });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(out.config.mapTiles, { template: esri, origin: 'https://ibasemaps-api.arcgis.com', attribution: ESRI_ATTRIBUTION });
    assert.match(ESRI_ATTRIBUTION, /^Powered by Esri/);
  });

  test('a given attribution wins, and this file runs with the test template', () => {
    assert.deepEqual(config.mapTiles, { template: TEMPLATE, origin: 'https://tiles.example.test', attribution: 'Test imagery credit' });
    assert.ok(Object.isFrozen(config.mapTiles));
  });

  test('bad templates stop the app at boot, naming MAP_TILES_URL but never printing the value', async () => {
    const cases = [
      ['https://tiles.example.test/tile/{z}/{y}?token=secret-a1', 'MAP_TILES_ATTRIBUTION=x', /must contain \{x\}/],
      ['https://{s}.tiles.example.test/{z}/{y}/{x}?token=secret-a2', 'x', /only \{z\}, \{x\} and \{y\} placeholders/],
      ['not a url {z}/{y}/{x} secret-a3', 'x', /is not a URL/],
      ['https://user:secret-a4@tiles.example.test/{z}/{y}/{x}', 'x', /must not carry a user name or password/],
      ['ftp://tiles.example.test/{z}/{y}/{x}?token=secret-a5', 'x', /must use https/],
      ['https://tiles.other.test/{z}/{y}/{x}?token=secret-a6', '', /needs MAP_TILES_ATTRIBUTION/],
    ];
    for (const [url, attribution, problem] of cases) {
      const out = await configWith({ MAP_TILES_URL: url, MAP_TILES_ATTRIBUTION: attribution });
      assert.equal(out.code, 1, url);
      assert.match(out.stderr, /MAP_TILES_URL: /, url);
      assert.match(out.stderr, problem, url);
      assert.doesNotMatch(out.stderr, /secret-a\d/, `${url}: the value is never printed`);
    }
  });

  test('http:// is allowed for local development only (production.test.js checks the refusal)', async () => {
    const out = await configWith({ MAP_TILES_URL: 'http://localhost:9000/{z}/{y}/{x}.png', MAP_TILES_ATTRIBUTION: 'Local tiles' });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.config.mapTiles.origin, 'http://localhost:9000');
  });
});

// The CSP differs by path: only /field and /admin (and what is under them) may load
// images from the tile host.
describe('the per-path CSP (src/middleware/csp.js)', () => {
  test('STAFF_MAP_PATH: /field and /admin and what is under them, nothing that only starts the same', () => {
    for (const p of ['/field', '/field/', '/field/sw.js', '/admin', '/admin/projects/12', '/ADMIN/x']) assert.ok(STAFF_MAP_PATH.test(p), p);
    for (const p of ['/', '/fieldwork', '/administration', '/api/field/bootstrap', '/api/admin/x', '/media/1', '/about/field']) {
      assert.ok(!STAFF_MAP_PATH.test(p), p);
    }
  });

  test('imgSrcTail: blob: alone without a tile host; the origin added on staff paths only', () => {
    assert.equal(imgSrcTail(null), 'blob:');
    const tail = imgSrcTail({ origin: 'https://tiles.example.test' });
    assert.equal(typeof tail, 'function');
    assert.equal(tail({ path: '/field/' }), 'blob: https://tiles.example.test');
    assert.equal(tail({ path: '/admin/projects/3' }), 'blob: https://tiles.example.test');
    assert.equal(tail({ path: '/' }), 'blob:');
    assert.equal(tail({ path: '/fieldwork' }), 'blob:');
  });

  test('public responses keep the §15 policy byte for byte', async () => {
    for (const p of ['/', '/about', '/login', '/api/health', '/api/public/results', '/fieldwork', '/administration', '/fonts/figtree-400.woff2']) {
      const res = await request.get(p);
      assert.equal(res.headers['content-security-policy'], PUBLIC_CSP, p);
    }
  });

  test('the field app and the admin may load images from the tile host, and no header carries the key', async () => {
    const { cookie } = await signedInCookie(['admin']);
    for (const p of ['/field/', '/field/sw.js', '/field/app.js', '/admin', '/admin/projects']) {
      const res = await request.get(p).set('Cookie', cookie);
      assert.equal(res.headers['content-security-policy'], STAFF_CSP, p);
      assert.doesNotMatch(JSON.stringify(res.headers), /test-key-123/, p);
    }
  });

  test('connect-src is unchanged: tiles are images, never fetched by script', async () => {
    const res = await request.get('/field/');
    assert.match(res.headers['content-security-policy'], /connect-src 'self';/);
  });
});

// The tile template, its host and its key never appear on a public page or API, and the
// field service worker never caches tiles (the provider's terms).
describe('nothing public carries the tile template, its host or its key', () => {
  test('public pages and public APIs', async () => {
    const project = await db('projects').where({ is_published: true }).first('slug');
    const pages = ['/', '/about', '/our-impact', '/login', '/api/public/results', '/api/public/map-pins'];
    if (project?.slug) pages.push(`/projects/${project.slug}`);
    for (const p of pages) {
      const res = await request.get(p);
      assert.ok(res.status < 500, `${p}: ${res.status}`);
      assert.doesNotMatch(res.text ?? '', /test-key-123|tiles\.example\.test/, p);
    }
  });

  test('the field service worker keeps no tile cache (the provider forbids offline caching)', () => {
    const sw = readFileSync(path.join(ROOT_DIR, 'public', 'field', 'sw.js'), 'utf8');
    const crossOrigin = sw.indexOf('url.origin !== self.location.origin) return');
    assert.ok(crossOrigin > 0, 'other origins are left to the network');
    assert.ok(crossOrigin < sw.indexOf('respondWith('), 'before the first respondWith');
    for (const m of sw.matchAll(/caches\.open\(([^)]*)\)/g)) assert.match(m[1].trim(), /^(SHELL_CACHE|THUMB_CACHE)$/, m[0]);
  });
});

// The other settings that came with the redesign: sender, Reply-To, Cost Explorer and the
// staff time zone.
describe('the other redesign settings (src/config.js)', () => {
  test('defaults: sender contact@, no name or Reply-To, Cost Explorer off outside production, Honiara time', async () => {
    const out = await configWith({ MAIL_FROM: '', MAIL_FROM_NAME: '', MAIL_REPLY_TO: '', COST_EXPLORER: '' });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(out.config.email, { mode: out.config.email.mode, from: 'SRCA <contact@solomonriseandcare.org>', fromName: null, replyTo: null });
    assert.deepEqual(out.config.costExplorer, { enabled: false, setting: 'auto' });
    assert.equal(out.config.staffTz, 'Pacific/Guadalcanal');
    assert.equal(DEFAULT_STAFF_TZ, 'Pacific/Guadalcanal');
  });

  test('set values are used', async () => {
    const out = await configWith({
      MAIL_FROM: 'contact@solomonriseandcare.org',
      MAIL_FROM_NAME: "Solomon Rise and Care Association",
      MAIL_REPLY_TO: 'contact@solomonriseandcare.org',
      COST_EXPLORER: 'on',
      STAFF_TZ: 'America/Denver',
    });
    assert.equal(out.code, 0, out.stderr);
    assert.equal(out.config.email.from, 'contact@solomonriseandcare.org');
    assert.equal(out.config.email.fromName, 'Solomon Rise and Care Association');
    assert.equal(out.config.email.replyTo, 'contact@solomonriseandcare.org');
    assert.equal(out.config.costExplorer.enabled, true);
    assert.equal(out.config.staffTz, 'America/Denver');
    assert.equal((await configWith({ COST_EXPLORER: 'off' })).config.costExplorer.enabled, false);
  });

  test('bad values stop the app at boot', async () => {
    for (const [key, value] of [
      ['MAIL_FROM_NAME', 'Rise & Care'],
      ['MAIL_FROM_NAME', 'x'.repeat(81)],
      ['MAIL_REPLY_TO', 'not an address'],
      ['COST_EXPLORER', 'sometimes'],
      ['STAFF_TZ', 'Mars/Olympus_Mons'],
    ]) {
      const out = await configWith({ [key]: value });
      assert.equal(out.code, 1, `${key}=${value}`);
      assert.match(out.stderr, new RegExp(`${key}: `), key);
    }
  });
});
