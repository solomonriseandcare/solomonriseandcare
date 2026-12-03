// public/field/tilemath.js: the pure maths behind the satellite map (brief §1.9). Tile
// numbers, a view's tiles, screen ↔ point, decimal-exact rounding that matches Postgres
// round(numeric, 2) (checked against the database in location.test.js), coordinate
// parsing and the Directions links.
//
// Set-up: none. tilemath.js is a browser module with no imports, so the test loads it
// straight from public/field and calls its functions; no database, app or network.
// Why it matters: the field map must place a project on the right satellite tile, the
// staff must see the same rounded public point the database stores, and a pasted
// coordinate must be read exactly, or the public map would show a different place.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  TILE, SOLOMONS_BOUNDS, project, unproject, tileXY, tilesInView, toScreen, fromScreen, fillTemplate,
  toMicro, roundExact, roundPublic, formatCoord, inBounds, parseCoordPair, platformOf, directionsUrl,
} from '../../public/field/tilemath.js';

// An independent formula for the tile row, so tileXY is checked against a second
// derivation rather than against itself.
/** The other textbook form: y from asinh(tan φ). */
function tileByAsinh(lat, lon, z) {
  const n = 2 ** z;
  const phi = (lat * Math.PI) / 180;
  return { x: Math.floor(((lon + 180) / 360) * n), y: Math.floor(((1 - Math.asinh(Math.tan(phi)) / Math.PI) / 2) * n) };
}

// Web Mercator tiles: which 256-pixel tile holds a point at a zoom level, and which
// tiles cover the visible map.
describe('tiles', () => {
  test('tileXY matches known tiles and the asinh form', () => {
    const cases = [
      [-9.431234, 159.955678, 16, { x: 61887, y: 34492 }],
      [-9.431234, 159.955678, 17, { x: 123774, y: 68985 }],
      [-8.7766, 160.6968, 15, { x: 31010, y: 17186 }],
      [0, 0, 0, { x: 0, y: 0 }],
    ];
    for (const [lat, lon, z, want] of cases) {
      assert.deepEqual(tileXY(lat, lon, z), want);
      assert.deepEqual(tileByAsinh(lat, lon, z), want);
    }
  });

  test('project / unproject round trip; latitude clamped at the Mercator limit', () => {
    for (const z of [0, 6, 16, 19]) {
      for (const [lat, lon] of [[-9.431234, 159.955678], [-12.9, 155], [-4.9, 170.5], [51.5, -0.12]]) {
        const p = project(lat, lon, z);
        const back = unproject(p.x, p.y, z);
        assert.ok(Math.abs(back.lat - lat) < 1e-9, `lat at z${z}`);
        assert.ok(Math.abs(back.lon - lon) < 1e-9, `lon at z${z}`);
      }
    }
    assert.equal(project(89, 0, 3).y, project(85.05112878, 0, 3).y);
    assert.ok(Math.abs(unproject(0, 0, 0).lat - 85.0511) < 1e-3);
  });

  test('tilesInView covers the view exactly, with integer offsets and no duplicates', () => {
    const c = project(-9.431234, 159.955678, 16);
    const view = { z: 16, cx: c.x, cy: c.y, width: 360, height: 160 };
    const tiles = tilesInView(view);
    const keys = new Set(tiles.map((t) => t.key));
    assert.equal(keys.size, tiles.length);
    for (const t of tiles) {
      assert.ok(Number.isInteger(t.left) && Number.isInteger(t.top));
      assert.equal(t.z, 16);
    }
    // Every pixel of the view is inside some tile.
    for (let x = 0; x < 360; x += 7) {
      for (let y = 0; y < 160; y += 7) {
        assert.ok(tiles.some((t) => x >= t.left && x < t.left + TILE && y >= t.top && y < t.top + TILE), `pixel ${x},${y}`);
      }
    }
    // The tile under the centre is the point's tile.
    const centreTile = tiles.find((t) => 180 >= t.left && 180 < t.left + TILE && 80 >= t.top && 80 < t.top + TILE);
    assert.deepEqual({ x: centreTile.x, y: centreTile.y }, tileXY(-9.431234, 159.955678, 16));
  });

  test('rows outside the world are dropped; columns wrap at the antimeridian', () => {
    const top = tilesInView({ z: 1, cx: 256, cy: 10, width: 512, height: 200 });
    assert.ok(top.every((t) => t.y >= 0));
    const edge = tilesInView({ z: 2, cx: 1024, cy: 512, width: 512, height: 256 });
    const xs = edge.map((t) => t.x);
    assert.ok(xs.includes(3) && xs.includes(0), 'both sides of the antimeridian');
    assert.ok(edge.every((t) => t.x >= 0 && t.x < 4));
    assert.equal(new Set(edge.map((t) => t.key)).size, edge.length);
  });

  test('toScreen puts the centre in the middle; fromScreen inverts it', () => {
    const c = project(-9.431234, 159.955678, 17);
    const view = { z: 17, cx: c.x, cy: c.y, width: 361, height: 161 };
    const s = toScreen(view, -9.431234, 159.955678);
    assert.ok(Math.abs(s.x - 180.5) <= 0.5 && Math.abs(s.y - 80.5) <= 0.5);
    for (const [sx, sy] of [[0, 0], [100, 50], [360, 160], [230.5, 60.25]]) {
      const p = fromScreen(view, sx, sy);
      const back = toScreen(view, p.lat, p.lon);
      assert.ok(Math.abs(back.x - sx) < 1e-6 && Math.abs(back.y - sy) < 1e-6);
    }
  });

  test('fillTemplate fills every placeholder and keeps the key', () => {
    const url = fillTemplate('https://t.example.test/tile/{z}/{y}/{x}?token=k&z={z}', { z: 16, x: 61887, y: 34492 });
    assert.equal(url, 'https://t.example.test/tile/16/34492/61887?token=k&z=16');
  });
});

// The public point must equal what Postgres stores: values are rounded to 6
// decimals as numeric(9,6) and then to 2, half away from zero, using integer
// millionths so floating-point error never moves a point to the wrong side.
describe('rounding (Postgres numeric semantics)', () => {
  test('toMicro is decimal-exact, half away from zero at the 7th decimal', () => {
    assert.equal(toMicro('-9.4312345'), -9431235);
    assert.equal(toMicro('-9.43123449'), -9431234);
    assert.equal(toMicro('159.9556785'), 159955679);
    assert.equal(toMicro('−9.5'), -9500000);
    assert.equal(toMicro('+9'), 9000000);
    assert.equal(toMicro(' 159.95 '), 159950000);
    assert.equal(toMicro(-9.431234), -9431234);
    assert.equal(Object.is(toMicro(-0), 0), true);
    for (const bad of ['1e3', '9,4', '', 'abc', '1234.5', '-', null, undefined, Number.NaN, Infinity]) {
      assert.ok(Number.isNaN(toMicro(bad)), `${bad} is not a coordinate`);
    }
  });

  test('roundExact and roundPublic', () => {
    assert.equal(roundExact('-9.4312345'), -9.431235);
    assert.equal(roundPublic(-9.435), -9.44);
    assert.equal(roundPublic(-9.445), -9.45);
    assert.equal(roundPublic(159.955), 159.96);
    assert.equal(roundPublic(-9.434999), -9.43);
    assert.equal(roundPublic(155.005), 155.01);
    assert.equal(roundPublic(170.495), 170.5);
    // round to 6 first, then to 2 (as numeric(9,6) is stored, then rounded)
    assert.equal(roundPublic('-9.4349995'), -9.44);
    assert.equal(roundPublic('0.004'), 0);
  });

  test('formatCoord', () => {
    assert.equal(formatCoord(-9.4312341), '-9.431234');
    assert.equal(formatCoord(159.95, 2), '159.95');
    assert.equal(formatCoord(-9.4, 2), '-9.40');
    assert.equal(formatCoord(160), '160.000000');
    assert.equal(formatCoord('-0.0000004'), '0.000000');
    assert.equal(formatCoord('abc'), '');
  });

  test('inBounds uses the Solomons box, inclusive', () => {
    assert.deepEqual(SOLOMONS_BOUNDS, { latMin: -12.9, latMax: -4.9, lonMin: 155, lonMax: 170.5 });
    assert.ok(inBounds(-9.43, 159.95));
    assert.ok(inBounds(-12.9, 155) && inBounds(-4.9, 170.5));
    assert.ok(!inBounds(-13, 160) && !inBounds(-9, 171) && !inBounds(Number.NaN, 160));
  });
});

// What a field worker types or pastes, and the Directions link that opens the
// phone's own maps app (Android geo:, Apple Maps, or Google Maps elsewhere).
describe('typed and pasted coordinates, Directions', () => {
  test('parseCoordPair reads Google Maps copies and refuses the rest', () => {
    assert.deepEqual(parseCoordPair('-9.431234, 159.955678'), { lat: -9.431234, lon: 159.955678 });
    assert.deepEqual(parseCoordPair('(−9.43 159.95)'), { lat: -9.43, lon: 159.95 });
    assert.deepEqual(parseCoordPair('  -9.4;160 '), { lat: -9.4, lon: 160 });
    assert.equal(parseCoordPair('abc'), null);
    assert.equal(parseCoordPair('200, 10'), null);
    assert.equal(parseCoordPair('-9.4'), null);
    assert.equal(parseCoordPair('1, 2, 3'), null);
    assert.equal(parseCoordPair(null), null);
  });

  test('platformOf', () => {
    const pixel = 'Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36';
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
    const ipad = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15';
    const desktop = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
    assert.equal(platformOf(pixel, 5), 'android');
    assert.equal(platformOf(iphone, 5), 'ios');
    assert.equal(platformOf(ipad, 5), 'ios');
    assert.equal(platformOf(ipad, 0), 'other');
    assert.equal(platformOf(desktop, 0), 'other');
  });

  test('directionsUrl per platform, six decimals, label encoded', () => {
    const at = [-9.431234, 159.955678];
    assert.equal(directionsUrl(...at, { label: 'Kids & Co', platform: 'android' }), 'geo:-9.431234,159.955678?q=-9.431234,159.955678(Kids%20%26%20Co)');
    assert.equal(directionsUrl(...at, { label: 'Kids & Co', platform: 'ios' }), 'https://maps.apple.com/?ll=-9.431234,159.955678&q=Kids%20%26%20Co');
    assert.equal(directionsUrl(...at, { label: 'Kids & Co' }), 'https://www.google.com/maps/search/?api=1&query=-9.431234%2C159.955678');
    assert.equal(directionsUrl(-9.4, 160, { platform: 'android' }), 'geo:-9.400000,160.000000?q=-9.400000,160.000000');
  });
});
