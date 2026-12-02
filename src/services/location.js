// A project's exact spot and address (brief §1.3, §1.9, §2.3.2): staff and the
// project's field team only, never in a public view, page or API. The public map point
// (public_lat/public_lon) follows the exact spot, rounded to 2 decimals (about 1 km,
// §2.7), through the database trigger projects_public_point, so every writer (the
// project page, Data → Tables, scripts) stays consistent; services never write the
// public point from a form once an exact spot exists.
//
// The maths is the browser's own (public/field/tilemath.js), so the rounding the admin
// sees before saving is the rounding Postgres stores (decimal-exact, half away from
// zero; tests/api/location.test.js compares 500 values).

import { z } from 'zod';
import config from '../config.js';
import { SOLOMONS_BOUNDS, toMicro, roundPublic, formatCoord } from '../../public/field/tilemath.js';

export { SOLOMONS_BOUNDS };
export const ADDRESS_MAX = 300;
export const LOCATION_COLUMNS = Object.freeze(['exact_lat', 'exact_lon', 'address']);

/**
 * {url, attribution} for staff clients (the field bootstrap, the admin Location
 * section), or null when no satellite provider is configured. The template holds the
 * provider key, so it is passed explicitly to staff pages, never through app.locals.
 */
export function mapTilesForClient() {
  const tiles = config.mapTiles ?? null;
  return tiles?.template ? { url: tiles.template, attribution: tiles.attribution ?? '' } : null;
}

const OUTSIDE = 'Set a location inside the Solomon Islands.';

/**
 * One coordinate box: '' / null / undefined → null; trimmed; a U+2212 minus is fine; a
 * comma decimal, a non-number or a point outside the islands is refused in words.
 */
function coordinate(which) {
  const [min, max, example, name] =
    which === 'lat'
      ? [SOLOMONS_BOUNDS.latMin, SOLOMONS_BOUNDS.latMax, '-9.431234', 'latitude']
      : [SOLOMONS_BOUNDS.lonMin, SOLOMONS_BOUNDS.lonMax, '159.955678', 'longitude'];
  return z
    .union([z.string(), z.number(), z.null(), z.undefined()])
    .transform((v, ctx) => {
      if (v == null) return null;
      const text = typeof v === 'number' ? String(v) : v.trim().replace(/−/g, '-');
      if (text === '') return null;
      if (/^[+-]?\d+,\d+$/.test(text)) {
        ctx.addIssue({ code: 'custom', message: `Use a point for decimals, like ${example}.` });
        return z.NEVER;
      }
      const micro = typeof v === 'number' ? toMicro(v) : toMicro(text);
      if (Number.isNaN(micro)) {
        ctx.addIssue({ code: 'custom', message: `Enter the ${name} as a number, like ${example}.` });
        return z.NEVER;
      }
      const value = micro / 1e6;
      if (value < min || value > max) {
        ctx.addIssue({ code: 'custom', message: OUTSIDE });
        return z.NEVER;
      }
      return value;
    });
}

const address = z
  .union([z.string(), z.null(), z.undefined()])
  .transform((v) => (v == null ? null : v.replace(/[\r\n\t]+/g, ' ').trim() || null))
  .refine((v) => v == null || v.length <= ADDRESS_MAX, `Use at most ${ADDRESS_MAX} characters for the address.`);

/** The Location section's form: exactLat, exactLon (6 decimals, inside the islands), address. */
export const locationSchema = z
  .object({ exactLat: coordinate('lat'), exactLon: coordinate('lon'), address })
  .superRefine((v, ctx) => {
    if ((v.exactLat == null) !== (v.exactLon == null)) {
      ctx.addIssue({
        code: 'custom',
        path: [v.exactLat == null ? 'exactLat' : 'exactLon'],
        message: 'Enter both latitude and longitude, or leave both empty.',
      });
    }
  });

/** DB columns from a parsed location: numerics as exact 6-decimal strings. */
export function locationColumns({ exactLat, exactLon, address: addr }) {
  return {
    exact_lat: exactLat == null ? null : formatCoord(exactLat),
    exact_lon: exactLon == null ? null : formatCoord(exactLon),
    address: addr ?? null,
  };
}

/** What the trigger will store for an exact spot: {publicLat, publicLon}, or null. */
export function publicPointOf(exactLat, exactLon) {
  if (exactLat == null || exactLon == null) return null;
  const publicLat = roundPublic(exactLat);
  const publicLon = roundPublic(exactLon);
  return Number.isNaN(publicLat) || Number.isNaN(publicLon) ? null : { publicLat, publicLon };
}

const num = (v) => (v == null ? null : Number(v));

/** A projects row → {exactLat, exactLon, address, publicLat, publicLon} (numbers or null). */
export function locationView(row = {}) {
  return {
    exactLat: num(row.exact_lat),
    exactLon: num(row.exact_lon),
    address: row.address ?? null,
    publicLat: num(row.public_lat),
    publicLon: num(row.public_lon),
  };
}
