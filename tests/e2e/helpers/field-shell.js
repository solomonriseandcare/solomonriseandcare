// A field app shell as some commit shipped it, for the specs that move a phone from one
// shell to another (field-update.spec.js, field-update-2-2.spec.js): every /field/ file
// served from git, a persistent phone profile that keeps the service worker, its
// caches, IndexedDB and the cookie between two sessions, and small reads of what the
// phone runs.
//
//   const ctx = await launchPhone(profile, baseURL);
//   const served = await serveShellAt(ctx, '713445b');   // this context gets 713445b's shell
//   shellVersionAt('713445b');                            // '2.2.0', read from git
//   const release = await holdApi(ctx);                   // no API, as with no signal
//   await shellCaches(page);                              // ['srca-field-shell-v2.2.0']
//
//   const server = await startShellServer(baseURL);       // a deploy the spec can switch
//   const ctx = await launchPhone(profile, baseURL, { proxy: { server: server.url } });
//   server.serve('713445b');  …  server.serve(null);      // 713445b's files, then the server's
//
// serveShellAt (ctx.route) covers a first install: the page, the worker script, its
// imports and its precache all go through the context's routes. It does NOT cover an
// update check of an installed worker: registration.update() fetched the server's own
// sw.js past the routes, found it unchanged and offered nothing (measured with
// Playwright 1.65 and its Chromium). A phone that must be offered another commit's shell
// over one it has installed (a rollback) needs startShellServer, a forward proxy below
// the browser, like a server that was redeployed.
//
// The files come from `git show <ref>:public/field/<file>`, so these specs need the git
// history: a shallow clone that lacks the commit gets the server's own files instead,
// and the specs' "served" and version checks fail with a clear message.
//
// A file answered from git keeps the headers the server sends for that address (its
// Content-Security-Policy, Permissions-Policy and the rest), so the old shell runs under
// the same policy as on a phone; only the body and what describes it are git's. The
// header code is the same at 904271c, 713445b and today, comments aside.

import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { chromium, devices } from '@playwright/test';

// Content types for the files served from git, by file extension.
const TYPES = { js: 'text/javascript', css: 'text/css', json: 'application/json', html: 'text/html; charset=utf-8', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', png: 'image/png', woff2: 'font/woff2' };

/**
 * One file of the field app as `ref` shipped it, or null when it had none.
 * @param {string} ref a commit
 * @param {string} pathname '/field/' (the page) or '/field/<file>'
 * @returns {Buffer|null}
 */
export function shellFileAt(ref, pathname) {
  const rel = pathname === '/field/' ? 'index.html' : pathname.slice('/field/'.length);
  if (!rel || rel.includes('..')) return null;
  try {
    return execFileSync('git', ['show', `${ref}:public/field/${rel}`], { maxBuffer: 16 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/**
 * The field app's version at `ref` (APP_VERSION in its version.js).
 * @param {string} ref
 */
export function shellVersionAt(ref) {
  const m = /APP_VERSION = '([^']+)'/.exec(shellFileAt(ref, '/field/version.js')?.toString() ?? '');
  if (!m) throw new Error(`No field app version at ${ref}: this spec reads it with git show, so it needs the git history (a shallow clone lacks it).`);
  return m[1];
}

/**
 * Every /field/ file of the shell `ref` shipped: its sw.js and the /field/ entries of
 * that sw.js's SHELL list (the page, every module, the styles, strings and icons). A
 * spec checks that each was answered from git, so no file of the server's own slips
 * into an old shell.
 * @param {string} ref
 * @returns {string[]}
 */
export function shellFilesAt(ref) {
  const list = /^const SHELL = \[([^]*?)^\];/m.exec(shellFileAt(ref, '/field/sw.js')?.toString() ?? '');
  const files = list ? [...list[1].matchAll(/'(\/field\/[^']*)'/g)].map((m) => m[1]) : [];
  if (!files.length) throw new Error(`No SHELL list in ${ref}'s public/field/sw.js: this spec reads it with git show, so it needs the git history (a shallow clone lacks it).`);
  return ['/field/sw.js', ...files];
}

// The server's headers that describe its own body, not the git body sent in its place:
// sending its etag or date with git's body would let the browser revalidate one against
// the other. The type and the cache rule are set for the git file instead.
const BODY_HEADERS = new Set(['content-length', 'content-encoding', 'content-type', 'cache-control', 'etag', 'last-modified']);
// Request headers dropped when asking the server for those headers, so it answers a
// plain 200 (no 304, no range, no compression) whatever the browser had cached.
const CONDITIONAL = new Set(['if-none-match', 'if-modified-since', 'if-match', 'if-unmodified-since', 'if-range', 'range', 'accept-encoding']);

/** The content type of a /field/ file served from git, by its extension. */
const typeOf = (pathname) => TYPES[pathname === '/field/' ? 'html' : pathname.split('.').pop()] ?? 'application/octet-stream';

/**
 * Serve every /field/ file from `ref` in this browser context: the page's own requests
 * and the service worker's (its script, its imports and the shell it precaches).
 * Files `ref` did not have fall through to the real server (route.fallback). Each git
 * answer carries the server's headers for the same address (route.fetch).
 * @param {import('@playwright/test').BrowserContext} ctx
 * @param {string} ref
 * @returns {Promise<Set<string>>} the paths answered from git so far, so a spec can
 *   prove the page and the worker really were that commit's
 */
export async function serveShellAt(ctx, ref) {
  const served = new Set();
  await ctx.route(
    (url) => url.pathname.startsWith('/field/'),
    async (route) => {
      const { pathname } = new URL(route.request().url());
      const body = shellFileAt(ref, pathname);
      if (!body) return route.fallback();
      served.add(pathname);
      const asked = Object.entries(await route.request().allHeaders()).filter(([name]) => !CONDITIONAL.has(name));
      const answer = await route.fetch({ headers: Object.fromEntries(asked) });
      const kept = Object.entries(answer.headers()).filter(([name]) => !BODY_HEADERS.has(name));
      return route.fulfill({ status: 200, body, headers: { ...Object.fromEntries(kept), 'content-type': typeOf(pathname), 'cache-control': 'no-store' } });
    },
  );
  return served;
}

// Headers about one hop of the connection, which a proxy must not pass on (RFC 9110
// §7.6.1), as in helpers/cut-proxy.js.
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);
/** Node's raw headers ([name, value, name, value, …]) without the names in `names`. */
const without = (raw, names) => raw.flatMap((v, i) => (i % 2 === 0 && !names.has(v.toLowerCase()) ? [v, raw[i + 1]] : []));
const endToEnd = (raw) => without(raw, HOP_BY_HOP);

/**
 * The app under test as a server that can be redeployed: a forward proxy (Playwright's
 * `proxy` option; for Chromium it carries localhost too) that passes every request on
 * to the app, except, after serve(ref), GETs of /field/ files, which it answers with
 * `ref`'s copy from git under the app's own headers. Everything below the browser goes through it: the page, the
 * worker, and the browser's own update checks of an installed worker. Only the app's
 * origin is reachable through it; it listens on 127.0.0.1 at a port the system picks.
 * @param {string} appOrigin the run's baseURL
 */
export async function startShellServer(appOrigin) {
  const app = new URL(appOrigin);
  let ref = null;
  let served = new Set();
  const server = http.createServer((req, res) => {
    let url = null;
    try {
      url = new URL(req.url);
    } catch {
      /* origin-form: not sent by a browser using a proxy */
    }
    if (!url || url.origin !== app.origin) {
      res.writeHead(502, { 'content-type': 'text/plain' }).end('This proxy only reaches the app under test.');
      return;
    }
    const body = ref && req.method === 'GET' && url.pathname.startsWith('/field/') ? shellFileAt(ref, url.pathname) : null;
    if (body) served.add(url.pathname);
    // For a git answer the app is still asked, for its headers only.
    const headers = body ? without(endToEnd(req.rawHeaders), CONDITIONAL) : endToEnd(req.rawHeaders);
    const upstream = http.request({ hostname: app.hostname, port: app.port, method: req.method, path: url.pathname + url.search, headers });
    upstream.on('response', (answer) => {
      if (body) {
        // The server's own headers for this address, with git's body in place of its own.
        answer.resume();
        const kept = without(endToEnd(answer.rawHeaders), BODY_HEADERS);
        res.writeHead(200, [...kept, 'content-type', typeOf(url.pathname), 'content-length', String(body.length), 'cache-control', 'no-cache']).end(body);
        return;
      }
      res.writeHead(answer.statusCode, answer.statusMessage, endToEnd(answer.rawHeaders));
      answer.pipe(res);
    });
    upstream.on('error', () => (res.headersSent ? res.destroy() : res.writeHead(502, { 'content-type': 'text/plain' }).end('The app did not answer.')));
    req.pipe(upstream);
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    /**
     * From now on answer /field/ files from `ref` (a commit), or pass them on to the
     * app (null, the server's own files). Starts a new `served` set.
     * @param {string|null} next
     */
    serve(next) {
      ref = next;
      served = new Set();
    },
    /** The /field/ paths answered from git since the last serve(). */
    get served() {
      return served;
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

/**
 * Fail every request to SRCA's API and /logout in this context, the page's and the
 * service worker's (its Background Sync runs too), until the returned function is
 * called: a phone with no signal to SRCA that can still be sent a new shell. Nothing
 * else changes, so navigator.onLine stays true.
 * @param {import('@playwright/test').BrowserContext} ctx
 * @returns {Promise<() => void>} call it to let the requests through again
 */
export async function holdApi(ctx) {
  let held = true;
  await ctx.route(
    (url) => url.pathname.startsWith('/api/') || url.pathname === '/logout',
    (route) => (held ? route.abort('internetdisconnected') : route.fallback()),
  );
  return () => {
    held = false;
  };
}

/**
 * A Pixel 7 browser on a persistent profile in `profile` (a temp folder the spec makes
 * and deletes): closing and launching it again keeps the service worker, its caches,
 * IndexedDB and the cookie, like a phone switched off and on.
 * @param {string} profile
 * @param {string} baseURL
 * @param {object} [options] more launchPersistentContext options (e.g. `proxy`)
 */
export function launchPhone(profile, baseURL, options = {}) {
  const { defaultBrowserType: _type, ...pixel } = devices['Pixel 7'];
  return chromium.launchPersistentContext(profile, { ...pixel, baseURL, timezoneId: 'Pacific/Guadalcanal', ...options });
}

const watchedContexts = new WeakSet();

/**
 * Collect the page's uncaught errors and console errors in `errors`, and the console
 * errors of every service worker of its context (sync.js logs a failed run there with
 * console.error). Playwright only reports a service worker's console once something
 * listens on that worker, and then also on the pages in its scope; those copies are
 * left to the worker's listener, which hears them on /login too. Failed loads are
 * expected while a spec holds the API back, so they are left out. Once per context: a
 * second page of the same context adds its own page events only. A service worker's
 * uncaught exception reaches neither listener (Playwright 1.65 has no 'pageerror' for
 * workers; measured with a throw in sw.js), only its console does.
 * @param {import('@playwright/test').Page} page
 * @param {string[]} errors
 */
export function watchErrors(page, errors) {
  const keep = (m, from = '') => m.type() === 'error' && !/Failed to load resource|net::ERR_/.test(m.text()) && errors.push(from + m.text());
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => (m.worker() && !m.page() ? null : keep(m)));
  const ctx = page.context();
  if (watchedContexts.has(ctx)) return;
  watchedContexts.add(ctx);
  const watchWorker = (w) => w.on('console', (m) => keep(m, `service worker ${new URL(w.url()).pathname}: `));
  ctx.serviceWorkers().forEach(watchWorker);
  ctx.on('serviceworker', watchWorker);
}

/** The APP_VERSION of the shell the page runs. */
export const runningVersion = (page) => page.evaluate(() => import('/field/version.js').then((m) => m.APP_VERSION));

/** The field app's shell caches on the phone, sorted (srca-field-shell-v{version}). */
export const shellCaches = (page) => page.evaluate(() => caches.keys().then((k) => k.filter((n) => n.startsWith('srca-field-shell-')).sort()));

/**
 * One file's text in one shell cache, or null when the cache does not hold it.
 * @param {import('@playwright/test').Page} page
 * @param {string} cache e.g. 'srca-field-shell-v2.2.0'
 * @param {string} pathname e.g. '/field/version.js'
 */
export const cachedText = (page, cache, pathname) =>
  page.evaluate(([c, p]) => caches.open(c).then((x) => x.match(p, { ignoreSearch: true })).then((r) => (r ? r.text() : null)), [cache, pathname]);

/**
 * The field page's Content-Security-Policy and Permissions-Policy: as the server sends
 * them now (no `page`), or as the page is kept in one shell cache. A shell served from
 * git must carry the server's, or the old shell would run under no policy at all.
 * @param {string} baseURL
 * @param {import('@playwright/test').Page} [page]
 * @param {string} [cache]
 */
export async function fieldPolicies(baseURL, page, cache) {
  const names = ['content-security-policy', 'permissions-policy'];
  if (!page) {
    const res = await fetch(new URL('/field/', baseURL));
    await res.arrayBuffer();
    return names.map((n) => res.headers.get(n));
  }
  return page.evaluate(([c, n]) => caches.open(c).then((x) => x.match('/field/')).then((r) => n.map((h) => r?.headers.get(h) ?? null)), [cache, names]);
}

/**
 * One value of the app's `meta` store, or undefined. Opened without a version number,
 * so the test never upgrades the database itself.
 * @param {import('@playwright/test').Page} page
 * @param {string} key
 */
export function metaValue(page, key) {
  return page.evaluate(
    (k) =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('srca-field');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const req = db.transaction('meta', 'readonly').objectStore('meta').get(k);
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            db.close();
            resolve(req.result);
          };
        };
      }),
    key,
  );
}
