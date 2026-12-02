// Every old admin address and where it goes now (brief §2.13: "Redirect their old
// addresses to the new place (301) so bookmarks work"; MASTER_PLAN §3.2,
// admin-shell.md §8). One file per area in src/admin/redirects/<area>.js, owned by that
// area; this file collects them in sidebar order and src/routes/admin/_redirects.js
// serves them (GET only, behind the admin role guard, before every area router).
//
// A row is a promise about an address that is going away. Areas are rebuilt one at a
// time, so a row may be written before its old screen is removed: while some live GET
// route still answers the old address, the row is INACTIVE (it steps aside with
// next()), and it starts redirecting the day that route is deleted, with no edit here.
// Targets are built by the area link builders (src/admin/nav.js adminLinks), so they are
// the area's final address once the area is built and an address that opens today
// until then.

import { ADMIN_NAV } from './nav.js';
import dashboard from './redirects/dashboard.js';
import inquiries from './redirects/inquiries.js';
import projects from './redirects/projects.js';
import website from './redirects/website.js';
import board from './redirects/board.js';
import team from './redirects/team.js';
import activity from './redirects/activity.js';
import data from './redirects/data.js';
import spending from './redirects/spending.js';
import settings from './redirects/settings.js';
import guide from './redirects/guide.js';

/**
 * @typedef {object} LegacyRedirect
 * @property {string} from   Express 5 string pattern starting /admin (':id', '{/*rest}')
 * @property {string|((req) => string)} to  the new address; a string may use ':param'
 * @property {true|string[]} [keepQuery] query keys carried over (true = all)
 * @property {(req) => boolean} [when]   false → not this row (e.g. a numeric id only)
 * @property {string} why
 * @property {string} area   the sidebar item whose file the row is in
 */

const BY_AREA = { dashboard, inquiries, projects, website, board, team, activity, data, spending, settings, guide };

/** @type {ReadonlyArray<Readonly<LegacyRedirect>>} */
export const LEGACY_REDIRECTS = Object.freeze(
  ADMIN_NAV.flatMap((item) => (BY_AREA[item.key] ?? []).map((row) => Object.freeze({ ...row, area: item.key }))),
);

for (const r of LEGACY_REDIRECTS) {
  if (typeof r.from !== 'string' || !r.from.startsWith('/admin/')) throw new Error(`Redirect row "${r.from}" must be a string under /admin/`);
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The row's `from` as an anchored RegExp: ':x' → one segment, '{/*rest}' → anything below. */
export function compileLegacy(from) {
  let re = '';
  let i = 0;
  while (i < from.length) {
    if (from.startsWith('{/*', i)) {
      const end = from.indexOf('}', i);
      re += '(?:/.*)?';
      i = end + 1;
    } else if (from[i] === ':') {
      const m = /^:(\w+)/.exec(from.slice(i));
      re += '([^/]+)';
      i += m[0].length;
    } else {
      re += escapeRe(from[i]);
      i += 1;
    }
  }
  return new RegExp(`^${re}/?$`);
}

const COMPILED = new Map(LEGACY_REDIRECTS.map((r) => [r, compileLegacy(r.from)]));

/** The first row whose pattern matches this path (query and hash ignored), or null. */
export function matchLegacy(path) {
  const p = String(path ?? '').split(/[?#]/)[0];
  return LEGACY_REDIRECTS.find((r) => COMPILED.get(r).test(p)) ?? null;
}

/**
 * Where a row sends this request: the target with its ':params' filled in, the kept
 * query keys merged into the target's own query, the target's #hash last.
 * @param {LegacyRedirect} row
 * @param {import('express').Request} req
 */
export function legacyLocation(row, req) {
  let to = typeof row.to === 'function' ? row.to(req) : row.to;
  to = to.replace(/:(\w+)/g, (m, name) => (req.params?.[name] != null ? encodeURIComponent(req.params[name]) : m));
  const [beforeHash, hash = ''] = to.split('#');
  const [path, query = ''] = beforeHash.split('?');
  const params = new URLSearchParams(query);
  if (row.keepQuery) {
    for (const [k, v] of Object.entries(req.query ?? {})) {
      if (row.keepQuery !== true && !row.keepQuery.includes(k)) continue;
      if (typeof v === 'string' && !params.has(k)) params.set(k, v);
    }
  }
  const q = params.toString();
  return `${path}${q ? `?${q}` : ''}${hash ? `#${hash}` : ''}`;
}

// ---------------------------------------------------------------------------------
// Which rows are active

/** Marks the redirect router's own handlers, so they are not mistaken for live screens. */
export const LEGACY_HANDLER = Symbol('srca.legacyRedirect');

const join = (...parts) => `/${parts.join('/')}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');

/** A concrete address for a route pattern: ':id' → '1', '{/*rest}' → '/x'. */
export function samplePath(pattern) {
  return pattern
    .replace(/\{\/?\*\w+\}/g, '/x')
    .replace(/\*\w+/g, 'x')
    .replace(/:\w+/g, '1')
    .replace(/[{}]/g, '');
}

/** Every GET route the app serves (string paths), except the legacy redirects themselves. */
export function liveGetRoutes(app) {
  const out = [];
  const visit = (stack, prefix) => {
    for (const layer of stack ?? []) {
      if (layer.route) {
        if (!layer.route.methods?.get && !layer.route.methods?._all) continue;
        if (layer.route.stack?.some((l) => l.handle?.[LEGACY_HANDLER])) continue;
        for (const p of [].concat(layer.route.path)) if (typeof p === 'string') out.push(join(prefix, p));
      } else if (Array.isArray(layer.handle?.stack)) {
        if (!layer.slash && typeof layer.rawPath !== 'string') continue;
        visit(layer.handle.stack, layer.slash ? prefix : join(prefix, layer.rawPath));
      }
    }
  };
  visit(app.router?.stack, '');
  return out;
}

const activeByApp = new WeakMap();

/**
 * The rows that redirect in this app: those no live GET route still answers (a live
 * route's sample address matches the row's pattern). Worked out once per app, on the
 * first request, when every router is mounted.
 * @returns {Set<LegacyRedirect>}
 */
export function activeRedirects(app) {
  if (activeByApp.has(app)) return activeByApp.get(app);
  const samples = liveGetRoutes(app).map(samplePath);
  const active = new Set(LEGACY_REDIRECTS.filter((r) => !samples.some((s) => COMPILED.get(r).test(s))));
  activeByApp.set(app, active);
  return active;
}
