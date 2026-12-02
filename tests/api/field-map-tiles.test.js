// With a satellite provider configured (MAP_TILES_URL), staff clients get the tile
// template and credit: the field bootstrap's settings.mapTiles and the admin Location
// partial's data attributes. The field app's own responses allow the tile origin in
// img-src. (Config parsing and the public CSP are tests/api/map-tiles.test.js.)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import ejs from 'ejs';
import { fileURLToPath } from 'node:url';
import { createTestApp } from '../helpers/app.js';
import { signedInCookie } from '../helpers/auth.js';

const TEMPLATE = 'https://tiles.example.test/tile/{z}/{y}/{x}?token=field-key-9';
const { request } = await createTestApp({ env: { MAP_TILES_URL: TEMPLATE, MAP_TILES_ATTRIBUTION: 'Test imagery credit' } });
const { mapTilesForClient } = await import('../../src/services/location.js');

test('the field bootstrap carries the tile template and credit', async () => {
  const worker = await signedInCookie(['field']);
  const { body } = await request.get('/api/field/bootstrap').set('Cookie', worker.cookie).set('X-SRCA-Client', 'field').expect(200);
  assert.deepEqual(body.settings.mapTiles, { url: TEMPLATE, attribution: 'Test imagery credit' });
  assert.deepEqual(mapTilesForClient(), { url: TEMPLATE, attribution: 'Test imagery credit' });
});

test('the field app may load tiles from the provider (img-src on /field only, origin only)', async () => {
  const res = await request.get('/field/satmap.js').expect(200);
  const csp = res.headers['content-security-policy'];
  assert.match(csp, /img-src 'self' data: blob: https:\/\/tiles\.example\.test;/);
  assert.ok(!csp.includes('field-key-9'));
});

test('the admin Location partial hands the template to the picker, escaped, and marks a viewer read-only', async () => {
  const file = fileURLToPath(new URL('../../src/views/partials/admin/location-picker.ejs', import.meta.url));
  const location = { exactLat: -9.431234, exactLon: 159.955678, address: 'Behind the "market"', publicLat: -9.43, publicLon: 159.96 };
  const html = await ejs.renderFile(file, { location, mapTiles: mapTilesForClient(), canEdit: true, errors: {} });
  assert.ok(html.includes('data-satmap-tiles="https://tiles.example.test/tile/{z}/{y}/{x}?token=field-key-9"'));
  assert.ok(html.includes('data-readonly="false"'));
  assert.ok(html.includes('value="-9.431234"') && html.includes('value="159.955678"'));
  assert.ok(html.includes('value="Behind the &#34;market&#34;"'));
  assert.ok(html.includes('The website shows only a rough point: -9.43, 159.96.'));
  const viewer = await ejs.renderFile(file, { location, mapTiles: null, canEdit: false });
  assert.ok(viewer.includes('data-readonly="true"'));
  assert.equal((viewer.match(/ readonly>/g) ?? []).length, 3);
  assert.ok(viewer.includes('data-satmap-tiles=""'));
  const withError = await ejs.renderFile(file, {
    location: { exactLat: '-9,4', exactLon: '', address: '' },
    mapTiles: null,
    canEdit: true,
    errors: { exactLat: 'Use a point for decimals, like -9.431234.' },
  });
  assert.ok(withError.includes('aria-describedby="exactLat-hint exactLat-error" aria-invalid="true"'));
  assert.ok(withError.includes('id="exactLat-error">Use a point for decimals, like -9.431234.</p>'));
  assert.ok(withError.includes('Not on the website map until a spot is set.'));
  // House rules: no inline style or script in the partial.
  for (const out of [html, viewer, withError]) {
    assert.ok(!/\sstyle=/.test(out));
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(out));
    assert.ok(!/\son[a-z]+=/.test(out));
  }
});
