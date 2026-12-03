// Finding every public page (§6.3) the way a visitor can reach it, for the checks that
// must cover "every public route" (§8.1 content coverage, §16 axe, §21.1 #14 contrast).
//
//   // API tests (supertest), with the app's own routers as the list of addresses:
//   const routes = await publicRoutes(ROOT_DIR);             // ['/', '/about', '/projects/:slug', …]
//   const { pages, missing } = await discoverPages({ get, routes, samples });
//
//   // End-to-end specs (no access to the app's modules): follow links from Home.
//   const { pages } = await discoverPages({ get, start: ['/', '/login'] });
//
// Why both a route list and a crawl: the routers are the truth about which addresses
// exist, so a page added later is covered without anyone editing a test, but an
// address like /projects/:slug can only be visited with a real slug, and the links the
// site itself prints are the honest source of those (a slug the site never links to is
// not a page a visitor sees). Addresses no page links to (an invite link arrives by
// email) take a sample value from the caller.
//
// Shared by tests/api/content-coverage.test.js, tests/api/contrast.test.js and
// tests/e2e/a11y-public.spec.js, which is why it lives with the e2e helpers (the
// API-test helper folder belongs to the scaffold) and imports nothing from src/.

import { parse } from 'node-html-parser';

// Addresses that are not public pages even though the public routers or the site's own
// links reach them: the staff areas, the field app, JSON, files and assets, and the
// form handlers (POST-only addresses that a GET would only 404).
const NOT_PAGES = [/^\/admin(\/|$)/, /^\/field(\/|$)/, /^\/api\//, /^\/media\//, /^\/(css|js|fonts|img|brand|vendor)\//, /^\/\.well-known\//, /^\/logout$/, /^\/brand\.css$/];

/** True for an address that is a public page rather than a staff screen, file or API. */
export function isPagePath(pathname) {
  return pathname.startsWith('/') && !NOT_PAGES.some((re) => re.test(pathname));
}

/**
 * Every GET path an Express router declares (Express 5 / router 2: route layers carry
 * `route.path`, a string or an array, and `route.methods`).
 * @param {import('express').Router} router
 * @returns {string[]}
 */
export function getPaths(router) {
  const out = [];
  for (const layer of router?.stack ?? []) {
    if (!layer.route?.methods?.get) continue;
    for (const p of [layer.route.path].flat()) if (typeof p === 'string') out.push(p);
  }
  return out;
}

/**
 * The public site's page addresses, read from the routers src/app.js mounts at "/"
 * (routes/auth.js, every routes/site/*.js, routes/public.js). Import only after
 * createTestApp() has chosen the test database (config.js reads it once).
 * @param {string} rootDir the repository root
 * @returns {Promise<string[]>}
 */
export async function publicRoutes(rootDir) {
  const { readdir } = await import('node:fs/promises');
  const path = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const siteDir = path.join(rootDir, 'src', 'routes', 'site');
  const files = [
    path.join(rootDir, 'src', 'routes', 'auth.js'),
    ...(await readdir(siteDir)).filter((f) => f.endsWith('.js')).sort().map((f) => path.join(siteDir, f)),
    path.join(rootDir, 'src', 'routes', 'public.js'),
  ];
  const paths = new Set();
  for (const file of files) {
    const mod = await import(pathToFileURL(file).href);
    for (const p of getPaths(mod.default)) if (isPagePath(p.replace(/:[^/]+/g, 'x'))) paths.add(p);
  }
  return [...paths];
}

/** A route pattern ("/projects/:slug") as an anchored regular expression. */
export function patternRegex(pattern) {
  const source = pattern
    .split('/')
    .map((part) => (part.startsWith(':') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${source}$`);
}

// True for a route pattern with a parameter (":slug"), which needs a real value to visit.
export const isDynamic = (pattern) => /(^|\/):/.test(pattern);

/**
 * Same-site page links in a page: pathname plus query (the query matters for pages
 * such as /contact?project=…, which print more), without the #fragment.
 * @param {string} html
 * @returns {string[]}
 */
export function pageLinks(html) {
  const doc = parse(html, { comment: false });
  const out = new Set();
  for (const a of doc.querySelectorAll('a[href]')) {
    const href = a.getAttribute('href') ?? '';
    if (!href.startsWith('/') || href.startsWith('//')) continue;
    const url = new URL(href, 'http://site.invalid');
    if (isPagePath(url.pathname)) out.add(url.pathname + url.search);
  }
  return [...out];
}

/**
 * Visit pages breadth first and return every page address found.
 *
 * With `routes`, the static routes are visited and links are followed only to fill in
 * the dynamic ones (one page per distinct linked address, so every project and
 * business the site lists is rendered); with only `start`, every linked page is
 * followed (the e2e specs, which can't read the routers).
 *
 * @param {{
 *   get: (path: string) => Promise<{status: number, html: string|null}>,
 *   routes?: string[],
 *   start?: string[],
 *   samples?: Record<string, string[]>,
 *   maxPages?: number,
 * }} opts
 * @returns {Promise<{pages: {path: string, pattern: string|null, status: number}[], missing: string[]}>}
 */
export async function discoverPages({ get, routes = null, start = ['/'], samples = {}, maxPages = 200 }) {
  const dynamic = (routes ?? []).filter(isDynamic).map((pattern) => ({ pattern, re: patternRegex(pattern) }));
  const patternOf = (pathname) => {
    if (!routes) return null;
    if (routes.includes(pathname)) return pathname;
    return dynamic.find((d) => d.re.test(pathname))?.pattern ?? null;
  };
  const queue = routes ? routes.filter((r) => !isDynamic(r)) : [...start];
  const seen = new Set(queue.map((p) => p));
  const pages = [];
  while (queue.length && pages.length < maxPages) {
    const path = queue.shift();
    const { status, html } = await get(path);
    const pathname = path.split('?')[0];
    // A redirect from an old address (such as /our-businesses, 302) is not a page; the
    // page it points to is checked in its own right.
    if ([301, 302, 307, 308].includes(status)) continue;
    pages.push({ path, pattern: patternOf(pathname), status });
    if (!html) continue;
    for (const link of pageLinks(html)) {
      const linkPath = link.split('?')[0];
      // Queries only for pages that print something from them (?project=, ?type=):
      // the same address with a different filter is the same template.
      const key = link.includes('?') && !/[?&](project|type)=/.test(link) ? linkPath : link;
      if (seen.has(key)) continue;
      if (routes) {
        const p = patternOf(linkPath);
        // Static routes are already queued; only new dynamic addresses are added.
        if (!p || (!isDynamic(p) && !key.includes('?'))) continue;
      }
      seen.add(key);
      queue.push(key);
    }
  }
  // Dynamic routes no page linked to: the caller's samples (e.g. an invite token).
  const missing = [];
  for (const { pattern } of dynamic) {
    if (pages.some((p) => p.pattern === pattern)) continue;
    const values = samples[pattern];
    if (!values?.length) {
      missing.push(pattern);
      continue;
    }
    for (const path of values) {
      const { status } = await get(path);
      pages.push({ path, pattern, status });
    }
  }
  return { pages, missing };
}
