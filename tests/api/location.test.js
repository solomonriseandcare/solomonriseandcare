// A project's exact spot and address (brief §1.9, §2.3.2): the location service's
// schema and helpers, the database trigger that derives the public point (2 decimals,
// rounded exactly as public/field/tilemath.js rounds, checked on 500 values and the half
// cases), the CHECKs, and that the exact spot and address never reach a public page,
// API or view.
//
// How it sets up: createTestApp({ files: ['seed-demo.sql'] }) builds this file's own
// database with the example build on top, so the public-pages checks have real
// published projects to look at. The service and helpers are called directly; the
// trigger is checked by writing rows and reading back what the database derived; the
// admin Location partial is rendered straight from its EJS file with hostile data.
// Why it matters: §2.7 keeps where people live off the public site. Staff may record a
// project's exact spot and address, but the public only ever sees a point rounded to 2
// decimals (about 1 km), derived by the database itself so no code path can forget it.
// The phone rounds the same way (tilemath.js), so both must agree on every value.

import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createTestApp } from '../helpers/app.js';

const { request, db } = await createTestApp({ files: ['seed-demo.sql'] });
const { locationSchema, locationColumns, locationView, publicPointOf, mapTilesForClient, LOCATION_COLUMNS, SOLOMONS_BOUNDS, ADDRESS_MAX } =
  await import('../../src/services/location.js');
const { roundPublic, formatCoord } = await import('../../public/field/tilemath.js');

const today = (await db.raw('select srca_today()::text as d')).rows[0].d;
let seq = 0;

// A project inserted directly, with any extra columns (an exact spot, an address).
async function makeProject(extra = {}) {
  seq += 1;
  const type = await db('project_types').where({ name: 'School / education' }).first();
  const [p] = await db('projects')
    .insert({
      slug: `location-test-${seq}`,
      name: `Location test ${seq}`,
      project_type_id: type.id,
      focus_area_id: type.default_focus_area_id,
      province_id: (await db('provinces').first('id')).id,
      area_label: 'Example area',
      start_date: today,
      status: 'active',
      is_example: true,
      ...extra,
    })
    .returning('*');
  return p;
}

// The public point the database stored for a project.
const point = async (id) => {
  const r = await db('projects').where({ id }).first('exact_lat', 'exact_lon', 'public_lat', 'public_lon');
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v == null ? null : Number(v)]));
};

// The location service's validation and helpers, without the database.
describe('locationSchema and helpers', () => {
  test('a valid pair → numbers at 6 decimals; empty → nulls; the address is tidied', () => {
    assert.deepEqual(locationSchema.parse({ exactLat: ' -9.4312345 ', exactLon: '159.9556781', address: '  Behind\nthe market\t ' }), {
      exactLat: -9.431235,
      exactLon: 159.955678,
      address: 'Behind the market',
    });
    assert.deepEqual(locationSchema.parse({ exactLat: '', exactLon: '', address: '' }), { exactLat: null, exactLon: null, address: null });
    assert.deepEqual(locationSchema.parse({}), { exactLat: null, exactLon: null, address: null });
    assert.equal(locationSchema.parse({ exactLat: '−9.5', exactLon: 160 }).exactLat, -9.5);
  });

  test('refusals, in words, on the right box', () => {
    const issues = (input) => locationSchema.safeParse(input).error?.issues.map((i) => [i.path.join('.'), i.message]);
    assert.deepEqual(issues({ exactLat: '-9.43', exactLon: '' }), [['exactLon', 'Enter both latitude and longitude, or leave both empty.']]);
    assert.deepEqual(issues({ exactLat: '', exactLon: '160' }), [['exactLat', 'Enter both latitude and longitude, or leave both empty.']]);
    assert.deepEqual(issues({ exactLat: '-9,43', exactLon: '160' }), [['exactLat', 'Use a point for decimals, like -9.431234.']]);
    assert.deepEqual(issues({ exactLat: '-9.43', exactLon: 'east' }), [['exactLon', 'Enter the longitude as a number, like 159.955678.']]);
    assert.deepEqual(issues({ exactLat: '-20', exactLon: '160' }), [['exactLat', 'Set a location inside the Solomon Islands.']]);
    assert.deepEqual(issues({ exactLat: '-9', exactLon: '171' }), [['exactLon', 'Set a location inside the Solomon Islands.']]);
    assert.deepEqual(issues({ address: 'x'.repeat(ADDRESS_MAX + 1) }), [['address', 'Use at most 300 characters for the address.']]);
    assert.equal(locationSchema.safeParse({ address: 'x'.repeat(ADDRESS_MAX) }).success, true);
  });

  test('locationColumns, publicPointOf, locationView, mapTilesForClient', () => {
    assert.deepEqual(locationColumns({ exactLat: -9.4, exactLon: 160, address: null }), { exact_lat: '-9.400000', exact_lon: '160.000000', address: null });
    assert.deepEqual(locationColumns({ exactLat: null, exactLon: null, address: 'A' }), { exact_lat: null, exact_lon: null, address: 'A' });
    assert.deepEqual(publicPointOf(-9.435, 159.955), { publicLat: -9.44, publicLon: 159.96 });
    assert.equal(publicPointOf(null, 160), null);
    assert.deepEqual(locationView({ exact_lat: '-9.431234', exact_lon: '159.955678', address: 'A', public_lat: '-9.43', public_lon: '159.96' }), {
      exactLat: -9.431234, exactLon: 159.955678, address: 'A', publicLat: -9.43, publicLon: 159.96,
    });
    assert.deepEqual(LOCATION_COLUMNS, ['exact_lat', 'exact_lon', 'address']);
    assert.deepEqual(SOLOMONS_BOUNDS, { latMin: -12.9, latMax: -4.9, lonMin: 155, lonMax: 170.5 });
    // Tests run without MAP_TILES_URL: no satellite, the fallback map.
    assert.equal(mapTilesForClient(), null);
  });
});

// The trigger: the public point always follows the exact spot, rounded, and a direct
// write to the public columns is put back while an exact spot is set.
describe('the database derives the public point', () => {
  test('insert and update follow the exact spot; direct public writes revert while it is set', async () => {
    const p = await makeProject({ exact_lat: '-9.431234', exact_lon: '159.955678' });
    assert.deepEqual(await point(p.id), { exact_lat: -9.431234, exact_lon: 159.955678, public_lat: -9.43, public_lon: 159.96 });
    await db('projects').where({ id: p.id }).update({ exact_lat: '-8.765432', exact_lon: '160.123456' });
    assert.deepEqual(await point(p.id), { exact_lat: -8.765432, exact_lon: 160.123456, public_lat: -8.77, public_lon: 160.12 });
    await db('projects').where({ id: p.id }).update({ public_lat: -10, public_lon: 161 });
    assert.deepEqual(await point(p.id), { exact_lat: -8.765432, exact_lon: 160.123456, public_lat: -8.77, public_lon: 160.12 });
    // Clearing the exact spot keeps the last public point (the home map is not emptied).
    await db('projects').where({ id: p.id }).update({ exact_lat: null, exact_lon: null });
    assert.deepEqual(await point(p.id), { exact_lat: null, exact_lon: null, public_lat: -8.77, public_lon: 160.12 });
    // Without an exact spot, public writes stick (the rough points set before).
    await db('projects').where({ id: p.id }).update({ public_lat: -9.5, public_lon: 160.5 });
    assert.deepEqual(await point(p.id), { exact_lat: null, exact_lon: null, public_lat: -9.5, public_lon: 160.5 });
    await db('projects').where({ id: p.id }).update({ exact_lat: '-9.435000', exact_lon: '159.955000' });
    assert.deepEqual(await point(p.id), { exact_lat: -9.435, exact_lon: 159.955, public_lat: -9.44, public_lon: 159.96 });
  });

  test('JS and Postgres round the same: 500 random spots and the half cases', async () => {
    let state = 20261202;
    const rand = () => {
      state = (state * 1103515245 + 12345) % 2 ** 31;
      return state / 2 ** 31;
    };
    const values = [];
    for (let i = 0; i < 250; i += 1) {
      values.push(formatCoord(SOLOMONS_BOUNDS.latMin + rand() * (SOLOMONS_BOUNDS.latMax - SOLOMONS_BOUNDS.latMin)));
      values.push(formatCoord(SOLOMONS_BOUNDS.lonMin + rand() * (SOLOMONS_BOUNDS.lonMax - SOLOMONS_BOUNDS.lonMin)));
    }
    values.push('-9.435000', '-9.445000', '-9.434999', '-9.425000', '155.005000', '170.495000', '-12.895000', '-4.905000', '159.955000', '160.005000');
    const { rows } = await db.raw('select v, round(v::numeric(9,6), 2)::text as r from unnest(?::text[]) as v', [values]);
    for (const { v, r } of rows) assert.equal(roundPublic(v), Number(r), `round(${v}, 2)`);
    // And what the trigger stores for a few of them.
    const p = await makeProject();
    for (const [lat, lon] of [['-9.435000', '159.955000'], ['-12.895000', '170.495000'], [values[0], values[1]]]) {
      await db('projects').where({ id: p.id }).update({ exact_lat: lat, exact_lon: lon });
      const got = await point(p.id);
      assert.deepEqual([got.public_lat, got.public_lon], [roundPublic(lat), roundPublic(lon)]);
    }
  });

  test('the CHECKs refuse half a spot, a spot outside the islands and an empty address', async () => {
    const p = await makeProject();
    await assert.rejects(db('projects').where({ id: p.id }).update({ exact_lat: '-9.4' }), /projects_exact_point_both_or_neither/);
    await assert.rejects(db('projects').where({ id: p.id }).update({ exact_lat: '-14', exact_lon: '160' }), /projects_exact_lat_check/);
    await assert.rejects(db('projects').where({ id: p.id }).update({ address: '' }), /projects_address_check/);
  });
});

// The privacy check: a published project is given an exact spot and an address, then
// no public view, page or API may carry either.
describe('the exact spot and address never reach the public', () => {
  let p;
  before(async () => {
    p = await db('projects')
      .whereNotNull('published_version_id')
      .where({ status: 'active' })
      .orderBy('id')
      .first('id', 'slug');
    assert.ok(p, 'the seed has a published project');
    await db('projects').where({ id: p.id }).update({ exact_lat: '-9.123457', exact_lon: '159.654321', address: 'Location test address 7f3a' });
  });

  test('no public view selects them', async () => {
    const { rows } = await db.raw(
      `select view_name, column_name from information_schema.view_column_usage
        where table_name = 'projects' and column_name in ('exact_lat', 'exact_lon', 'address')`,
    );
    assert.deepEqual(rows, []);
  });

  test('public pages and APIs carry neither the spot nor the address', async () => {
    const pages = ['/', '/our-impact', '/our-work', `/projects/${p.slug}`, '/api/public/map-pins', '/api/public/results'];
    let checked = 0;
    for (const url of pages) {
      const res = await request.get(url);
      if (res.status >= 400) continue;
      checked += 1;
      const text = res.text ?? JSON.stringify(res.body);
      for (const secret of ['123457', '654321', '7f3a']) assert.ok(!text.includes(secret), `${url} leaks ${secret}`);
    }
    assert.ok(checked >= 4, `only ${checked} public pages answered`);
  });
});

const ejs = (await import('ejs')).default;
// The staff-side picker escapes everything it prints, needs no inline style or script,
// and is read-only for viewers.
describe('the admin Location partial (partials/admin/location-picker.ejs)', () => {
  const file = fileURLToPath(new URL('../../src/views/partials/admin/location-picker.ejs', import.meta.url));
  const render = (locals) => ejs.renderFile(file, locals);
  const hostile = '"><script>alert(1)</script><img src=x onerror=alert(2)>';

  test('escapes the address and errors, never prints markup from the data', async () => {
    const html = await render({
      location: { exactLat: -9.431234, exactLon: 159.955678, address: hostile, publicLat: -9.43, publicLon: 159.96 },
      mapTiles: null,
      canEdit: true,
      errors: { address: hostile },
    });
    assert.ok(!html.includes('<script>alert'), 'no script from the data');
    assert.ok(!/<img src=x/.test(html), 'no element from the data');
    assert.ok(html.includes('&lt;script&gt;'), 'the address is shown as text');
    assert.match(html, /id="exactLat"[^>]*value="-9\.431234"/);
    assert.match(html, /id="address"[^>]*aria-invalid="true"/);
    assert.match(html, /aria-describedby="address-hint address-error"/);
  });

  test('no inline style or script; a viewer gets read-only boxes and no keyboard help', async () => {
    const html = await render({ location: { exactLat: null, exactLon: null, address: null, publicLat: null, publicLon: null }, mapTiles: null, canEdit: false });
    assert.ok(!/\sstyle=/.test(html), 'no style attribute');
    assert.ok(!/<script(?![^>]*\ssrc=)/.test(html), 'scripts only by src');
    assert.ok(!/\son[a-z]+=/.test(html), 'no inline handlers');
    for (const id of ['exactLat', 'exactLon', 'address']) assert.match(html, new RegExp(`id="${id}"[^>]*readonly`));
    assert.match(html, /data-readonly="true"/);
    assert.ok(!html.includes('id="loc-keys"'));
    assert.match(html, /Not on the website map until a spot is set\./);
  });

  test('the tile template goes only where it is passed (staff pages), and the public point is described', async () => {
    const tiles = { url: 'https://tiles.example.org/{z}/{y}/{x}?token=abc', attribution: 'Example imagery' };
    const html = await render({ location: { exactLat: -9.431234, exactLon: 159.955678, address: 'Kukum', publicLat: -9.43, publicLon: 159.96 }, mapTiles: tiles, canEdit: true });
    assert.match(html, /data-satmap-tiles="https:\/\/tiles\.example\.org\/\{z\}\/\{y\}\/\{x\}\?token=abc"/);
    assert.match(html, /The website shows only a rough point: -9\.43, 159\.96\./);
    assert.match(html, /id="loc-keys"/);
  });
});
