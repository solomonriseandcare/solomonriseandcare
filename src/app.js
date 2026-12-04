// Builds the Express app (no listen) so server.js and the supertest suites share
// exactly the same middleware stack. See docs/CONVENTIONS.md for the contracts.
//
//   const app = await createApp();
//
// createApp is async because area routers are discovered on disk (see loadRouterDir).
//
// The request pipeline, in order (each numbered step in createApp explains itself):
//   request id + renderPage + body-less redirects → request log (URLs scrubbed)
//   → trust proxy (2 hops) → HTTPS fallback → helmet (CSP, HSTS, Referrer-Policy)
//   → Permissions-Policy / X-Robots-Tag / 405 for odd methods → gzip
//   → static files (brotli for css/js) → body parsers (req.body at least {})
//   → strip NUL and invisible chars
//   → /api/health and /.well-known (no session) → session (Postgres) → loadUser
//   → backstop rate limit → the project page Save's body (signed-in editors only) → CSRF → CMS helpers → routes (auth, media, APIs, /admin
//   behind a role guard, public site) → 404 → error handler.
// Anything answered early (static files, the health probe) never touches the database.
//
// Also defined here: the view helpers every template can call (asset() for cache-busted
// URLs, jsonForScript() for CSP-safe data blocks), res.renderPage (the one way pages are
// rendered, with the cache policy), and the session cookie's carry-over from its old name.

import { SITE_NAV } from './content/siteNav.js';
import { randomUUID, createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import express from 'express';
import ejs from 'ejs';
import helmet from 'helmet';
import compression from 'compression';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { pinoHttp } from 'pino-http';

import config, { ROOT_DIR } from './config.js';
import logger, { scrubUrl, errSerializer } from './logger.js';
import { pgPoolAdapter } from './db.js';
import { httpsRedirect } from './middleware/https.js';
import { loadUser, requireRole, STAFF_SESSION_MS, FIELD_SESSION_MS, SESSION_COOKIE, LEGACY_SESSION_COOKIE, LEGACY_COOKIE_UNTIL } from './middleware/auth.js';
import { ADMIN_SITE_ROLES, can } from './middleware/roles.js';
import { csrf } from './middleware/csrf.js';
import { cmsLocals } from './middleware/cmsLocals.js';
import { imgSrcTail } from './middleware/csp.js';
import { countPageViews } from './middleware/pageViews.js';
import { adminDisplayLocals } from './services/preferences.js';
import { notFound, errorHandler, refuseOtherMethods } from './middleware/errors.js';
import { extraHeaders } from './middleware/headers.js';
import { stripNul, stripNulFrom } from './middleware/input.js';
import { backstop } from './middleware/rateLimits.js';

import { healthRouter, deepHealthRouter } from './routes/health.js';
import wellKnownRouter from './routes/wellKnown.js';
import authRouter from './routes/auth.js';
import mediaRouter from './routes/media.js';
import publicApiRouter from './routes/api/public.js';
import fieldApiRouter from './routes/api/field.js';
import adminApiRouter from './routes/api/admin.js';
import publicRouter from './routes/public.js';
import { adminShellLocals, prepareAdminLayout } from './admin/shell.js';

// src/ (views and the router folders) and public/ (static files, served as they are).
const SRC_DIR = path.join(ROOT_DIR, 'src');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// The session idle limits are defined in middleware/auth.js (see the note there on the
// import cycle); re-exported so existing imports from app.js keep working.
export { STAFF_SESSION_MS, FIELD_SESSION_MS };

/** Proxies between the visitor and Node in production: the ALB, then nginx (§17.6). */
export const TRUST_PROXY_HOPS = 2;

// A year, never revalidated: only for URLs that change whenever their file does.
const YEAR = 'public, max-age=31536000, immutable';

/**
 * Cache-Control for a file under public/ (§16: ?v= URLs for a year, HTML no-cache).
 * @param {string} rel path under public/, with forward slashes
 * @param {boolean} versioned the URL carries ?v=
 */
function staticCacheControl(rel, versioned) {
  // The field app's service worker owns offline caching; the browser must revalidate
  // the shell (and sw.js) so updates reach phones (§10.11).
  if (rel.startsWith('field/') || rel.endsWith('.html')) return 'no-cache';
  // ?v=hash URLs, and vendor/fonts/brand files whose names are pinned to a version.
  if (versioned || /^(vendor|fonts|brand)\//.test(rel)) return YEAR;
  // ES modules a page loads through `import` (the tour's coastline/core/art/canvas/
  // connector, the admin's shared modules) are asked for without ?v=, while their
  // importer is versioned and cached for a year. A 5-minute cache could pair a new
  // importer with an old module after a deploy, and a module missing an export fails
  // to link, so the page's script never runs. no-cache revalidates them against their
  // ETag every time: a 304 on repeat visits, never a stale copy.
  if (rel.startsWith('js/')) return 'no-cache';
  return 'public, max-age=300';
}

const brotli = promisify(zlib.brotliCompress);
// The site's own stylesheets and modules: the bytes on Home's 3G critical path (§16),
// small enough to keep in memory, and unchanged between deploys. Fonts and images are
// already compressed; vendor files load only after first paint (§7.12) and MapLibre is
// too big to keep a second copy of in memory for the few visitors on fast links.
const BROTLI_STATIC = /^(css|js)\/[\w\-/.]+\.(css|js)$/;
const brotliCache = new Map(); // rel → { key: "size-mtime", body: Promise<Buffer> }

/**
 * Serve public/css/** and public/js/** brotli-compressed at quality 11, compressed once
 * per file and kept in memory. `compression` compresses each response as it streams at
 * quality 4, which suits pages; for static text the best quality is about 15-20%
 * smaller (site.css 11.3 → 9.3 kB, tour.js 13.9 → 11.8 kB), and on Home every byte
 * shares the 3G link with the render-blocking CSS (§16 "main content visible within
 * 5 s"; docs/PERFORMANCE.md). Anything this doesn't handle (no br in Accept-Encoding,
 * another folder, a missing file) falls through to express.static and `compression`.
 */
async function brotliStatic(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  let rel;
  try {
    rel = decodeURIComponent(req.path).replace(/^\/+/, '');
  } catch {
    return next();
  }
  // Two guards against reading outside public/: no path segment may start with a dot
  // (so no "..", no dotfiles), and the joined path must still be inside PUBLIC_DIR.
  if (!BROTLI_STATIC.test(rel) || /(^|\/)\./.test(rel) || !req.acceptsEncodings('br')) return next();
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return next();
  let info;
  try {
    info = await stat(file);
  } catch {
    return next();
  }
  if (!info.isFile()) return next();
  // Keyed on size and mtime, so an edited file (development, or a deploy that reuses
  // the process) is compressed again rather than served stale.
  const key = `${info.size}-${info.mtimeMs}`;
  let entry = brotliCache.get(rel);
  if (!entry || entry.key !== key) {
    // The promise itself is cached, so requests arriving while a file is still being
    // compressed wait for that one compression instead of starting their own.
    const body = readFile(file).then((buf) =>
      brotli(buf, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
          [zlib.constants.BROTLI_PARAM_MODE]: zlib.constants.BROTLI_MODE_TEXT,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length,
        },
      }),
    );
    entry = { key, body };
    brotliCache.set(rel, entry);
    body.catch(() => brotliCache.get(rel) === entry && brotliCache.delete(rel));
  }
  let body;
  try {
    body = await entry.body;
  } catch {
    return next();
  }
  res.type(path.extname(rel));
  // send's own weak validator (size-mtime), so a revalidation matches whichever
  // encoding the browser cached: a weak ETag allows either (RFC 9110 §8.8.1).
  res.set({
    'Cache-Control': staticCacheControl(rel, Object.hasOwn(req.query ?? {}, 'v')),
    ETag: `W/"${info.size.toString(16)}-${info.mtime.getTime().toString(16)}"`,
    'Last-Modified': info.mtime.toUTCString(),
    Vary: 'Accept-Encoding',
  });
  if (req.fresh) return res.status(304).end();
  res.set({ 'Content-Encoding': 'br', 'Content-Length': String(body.length) });
  return res.status(200).end(req.method === 'HEAD' ? undefined : body);
}

// ---------------------------------------------------------------------------------
// View helpers available in every template (app.locals)

const assetCache = new Map();
/**
 * Versioned URL for a file in public/: asset('/css/site.css') → '/css/site.css?v=3f2a…'.
 * The ?v= is a hash of the file, so it changes exactly when the file does and the
 * year-long immutable cache (§16) is safe. Cached per process in production; in
 * development it is recomputed so edited CSS shows on reload without a restart.
 * @param {string} urlPath path starting with '/'
 */
export function asset(urlPath) {
  if (assetCache.has(urlPath)) return assetCache.get(urlPath);
  const file = path.join(PUBLIC_DIR, urlPath);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new Error(`asset() path escapes public/: ${urlPath}`);
  let version = config.version;
  try {
    version = createHash('sha256').update(readFileSync(file)).digest('hex').slice(0, 10);
  } catch {
    logger.warn({ urlPath }, 'asset() file not found; using the app version');
  }
  const url = `${urlPath}?v=${version}`;
  if (config.isProd) assetCache.set(urlPath, url);
  return url;
}

/**
 * Serialize data for <script type="application/json"> (the CSP forbids inline code).
 * JSON.stringify alone is unsafe there: a "</script>" inside a value would end the
 * element. Writing <, > and & as JSON unicode escapes keeps it valid JSON and inert HTML.
 *   <script type="application/json" id="pin-data"><%- jsonForScript(pins) %></script>
 */
export function jsonForScript(value) {
  return JSON.stringify(value ?? null)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

// ---------------------------------------------------------------------------------
// Rendering contract

/**
 * The current year in the staff time zone (STAFF_TZ, Honiara in production), for the
 * public footer's copyright line. The server's own clock is UTC on Beanstalk, which
 * would show last year for the first 11 hours of 1 January in Solomon Islands.
 * config.js has already checked that STAFF_TZ is a valid IANA zone.
 */
const yearInStaffTz = new Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: config.staffTz });

/**
 * Adds res.renderPage(view, locals, { layout }) to every response.
 * Renders src/views/<view>.ejs, then src/views/layouts/<layout>.ejs with `body` (the
 * rendered view) and all the same locals. layout: 'public' | 'admin' | 'bare' | null
 * (null sends the view unwrapped). Also passes `flash` (req.session.flash, cleared so
 * it shows once) and sets the HTML cache policy: no-cache for public pages (§16),
 * private no-store when someone is signed in (staff pages carry personal data) or the
 * page printed a form's CSRF token (a per-visitor secret that no cache may keep or
 * hand to someone else).
 * Returns a promise; render errors go to the error handler unless opts.onError is given.
 */
function renderPageMiddleware(req, res, next) {
  res.renderPage = (view, locals = {}, { layout = 'public', onError } = {}) =>
    new Promise((resolve) => {
      const fail = (err) => {
        if (onError) onError(err);
        else req.next(err);
        resolve();
      };
      const send = (html) => {
        if (!res.get('Cache-Control')) res.set('Cache-Control', req.user || res.locals.csrfPrinted ? 'private, no-store' : 'no-cache');
        res.type('html').send(html);
        resolve();
      };
      let flash = null;
      if (req.session?.flash) {
        flash = req.session.flash;
        delete req.session.flash;
      }
      // The admin layout's badges (and the tab counts the page header shows inside the
      // view) are counted before the view renders; prepareAdminLayout never rejects.
      // A throw while rendering goes to the error handler like a render error, rather
      // than becoming an unhandled rejection (which ends the Node process).
      const ready = layout === 'admin' ? prepareAdminLayout(req, res) : Promise.resolve();
      ready
        .then(() => {
          const all = { flash, ...locals };
          res.render(view, all, (err, body) => {
            if (err) return fail(err);
            if (!layout) return send(body);
            res.render(`layouts/${layout}`, { ...all, body }, (err2, html) => (err2 ? fail(err2) : send(html)));
          });
        })
        .catch(fail);
    });
  res.locals.currentPath = req.path;
  res.locals.requestId = req.id;
  res.locals.thisYear = yearInStaffTz.format(new Date());
  // Defaults for the documented locals, so a layout never hits a ReferenceError when
  // an error page is rendered before loadUser/csrf/cmsLocals have run.
  res.locals.user = null;
  res.locals.editMode = false;
  res.locals.csrfToken = '';
  next();
}

// ---------------------------------------------------------------------------------
// Cache policy and the session cookie

/** Cache-Control: private, no-store (staff areas). */
function privateNoStore(req, res, next) {
  res.set('Cache-Control', 'private, no-store');
  next();
}

/**
 * A response that sets a cookie (the rolling session cookie, a visitor's CSRF cookie)
 * must never be kept by a shared cache, which could hand the cookie to someone else.
 * Registered before express-session, so its writeHead wrapper runs after the session's
 * own (on-headers calls the newest wrapper first) and sees the Set-Cookie it adds.
 * A policy that is already private or no-store is left as it is (the field app's
 * bootstrap revalidates with 'private, no-cache'); 'public' becomes 'private' with the
 * same lifetimes (media and API answers for someone signed in); anything else, such as
 * a page's no-cache, becomes 'private, no-store'.
 */
function privateWhenSettingCookies(req, res, next) {
  const writeHead = res.writeHead;
  res.writeHead = function writeHeadPrivate(...args) {
    if (res.getHeader('Set-Cookie')) {
      const cc = String(res.getHeader('Cache-Control') ?? '');
      if (/\bpublic\b/i.test(cc)) res.setHeader('Cache-Control', cc.replace(/\bpublic\b/gi, 'private'));
      else if (!/\b(private|no-store)\b/i.test(cc)) res.setHeader('Cache-Control', 'private, no-store');
    }
    return writeHead.apply(this, args);
  };
  next();
}

/**
 * Until LEGACY_COOKIE_UNTIL (middleware/auth.js: the prefix's deploy day plus the
 * 90-day field-only absolute session lifetime, 2027-03-02) a session cookie under the
 * old name (srca.sid, before the __Host- prefix) is carried over once, so deploying the
 * prefix signs nobody out: the request is read as if it had sent the new cookie, the
 * response sets the new one (sessions are rolling) and clears the old. After it, the old
 * name is only cleared.
 */

function adoptLegacySessionCookie(req, res, next) {
  if (SESSION_COOKIE === LEGACY_SESSION_COOKIE || !req.headers.cookie) return next();
  const header = req.headers.cookie;
  const pairs = header.split(';').map((p) => p.trim());
  const legacy = pairs.find((p) => p.startsWith(`${LEGACY_SESSION_COOKIE}=`));
  if (!legacy) return next();
  if (Date.now() < LEGACY_COOKIE_UNTIL && !pairs.some((p) => p.startsWith(`${SESSION_COOKIE}=`))) {
    req.headers.cookie = `${header}; ${SESSION_COOKIE}=${legacy.slice(LEGACY_SESSION_COOKIE.length + 1)}`;
  }
  res.clearCookie(LEGACY_SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'lax', secure: config.isProd });
  next();
}

/**
 * res.redirect([status], url) without Express's body (uniform answers, harden pass).
 * The URL is encoded and set by res.location exactly as Express would; the status
 * defaults to 302 as in Express. Later wrappers (the flash save below) wrap this one.
 */
function plainRedirects(req, res, next) {
  res.redirect = function plainRedirect(statusOrUrl, maybeUrl) {
    const [status, url] = typeof statusOrUrl === 'number' ? [statusOrUrl, maybeUrl] : [302, statusOrUrl];
    this.location(url);
    this.status(status);
    this.set('Content-Length', '0');
    this.end();
  };
  next();
}

// ---------------------------------------------------------------------------------
// Router discovery

/**
 * Import every *.js in a directory (alphabetical) and return their default-exported
 * Routers. Later phases add an admin area or a public route family by adding one file,
 * without editing app.js, so parallel work never collides here.
 */
async function loadRouterDir(relDir) {
  const dir = path.join(SRC_DIR, relDir);
  if (!existsSync(dir)) return [];
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.js'))
    .sort();
  const routers = [];
  for (const file of files) {
    const mod = await import(pathToFileURL(path.join(dir, file)).href);
    if (typeof mod.default !== 'function') throw new Error(`src/${relDir}/${file} must default-export an Express Router`);
    routers.push({ file, router: mod.default });
  }
  return routers;
}

// ---------------------------------------------------------------------------------

/**
 * Build the app.
 * @returns {Promise<import('express').Express>}
 */
export async function createApp() {
  const app = express();

  app.set('views', path.join(SRC_DIR, 'views'));
  app.set('view engine', 'ejs');
  app.engine('ejs', ejs.renderFile);
  app.disable('x-powered-by');
  app.locals.asset = asset;
  app.locals.jsonForScript = jsonForScript;
  app.locals.appVersion = config.version;
  // The public site's menus (src/content/siteNav.js), for the top bar and footer.
  app.locals.siteNav = SITE_NAV;

  const adminRouters = await loadRouterDir('routes/admin');
  const siteRouters = await loadRouterDir('routes/site');
  app.locals.loadedRouters = { admin: adminRouters.map((r) => r.file), site: siteRouters.map((r) => r.file) };

  // Order matters; each step depends on the ones before it:
  // 1. Request id first, so every log line and error page can quote it; renderPage
  //    straight after, so even a malformed body (rejected before sessions) gets a page.
  app.use((req, res, next) => {
    req.id = randomUUID();
    res.set('X-Request-Id', req.id);
    next();
  });
  app.use(renderPageMiddleware);
  // Redirects carry no body. Express's own ("See Other. Redirecting to /login", or its
  // HTML twin) names the framework to anyone looking; browsers only read Location.
  app.use(plainRedirects);

  // 2. Request logging. URLs are scrubbed of query strings and token-like segments
  //    (privacy, §15); the ALB health probe is not logged (one line per 10 s per target).
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => req.id,
      autoLogging: config.isTest ? false : { ignore: (req) => req.url === '/api/health' },
      customLogLevel: (req, res, err) => (err || res.statusCode >= 500 ? 'error' : 'info'),
      serializers: {
        req: (req) => ({ id: req.id, method: req.method, url: scrubUrl(req.raw?.originalUrl ?? req.url) }),
        res: (res) => ({ statusCode: res.statusCode }),
        // pino-http would otherwise use its own error serializer, which keeps the
        // database's `detail`/`where` echo of what was sent (harden note D1).
        err: errSerializer,
      },
    }),
  );

  // 3. req.ip, req.protocol and secure cookies come from X-Forwarded-* headers, so the
  //    app trusts exactly the proxies in front of it. In the §17.6 deployment there are
  //    two: the ALB appends the visitor's address to X-Forwarded-For, then Beanstalk's
  //    nginx appends the ALB's private address. §15's `trust proxy 1` would make req.ip
  //    the ALB, so every visitor would share one rate-limit bucket (5 inquiries an hour
  //    for the whole site) and one ip_hash. Two is still unspoofable: whatever a client
  //    writes into X-Forwarded-For sits left of the address the ALB appended.
  //    Recorded in docs/DECISIONS.md. It relies on nginx keeping its default
  //    X-Forwarded-For handling; /api/health/deep shows the address the app sees so
  //    the runbook can check it after a deploy.
  app.set('trust proxy', TRUST_PROXY_HOPS);

  // 4. HTTPS fallback before anything is served (§15).
  app.use(httpsRedirect());

  // 5. Security headers with the §15 CSP plus one directive. useDefaults is off so
  //    helmet adds nothing else (e.g. upgrade-insecure-requests) the spec did not ask for.
  //    Referrer-Policy is same-origin rather than helmet's no-referrer: with
  //    no-referrer, browsers send `Origin: null` on same-origin form POSTs, which
  //    would defeat the CSRF Origin check; same-origin still sends nothing to other sites.
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'"],
          // The last source is 'blob:', plus the satellite tile host on /field and
          // /admin responses when MAP_TILES_URL is set (middleware/csp.js).
          imgSrc: ["'self'", 'data:', imgSrcTail(config.mapTiles)],
          fontSrc: ["'self'"],
          connectSrc: ["'self'"],
          // MapLibre starts its worker from a blob: URL.
          workerSrc: ["'self'", 'blob:'],
          childSrc: ['blob:'],
          // Not in the §15 list: without frame-src, browsers fall back to child-src
          // (blob: only) and refuse every same-origin iframe, which would break the
          // §8.3 visual editor (Website → Edit pages loads /{path}?edit=1 in an
          // iframe). 'self' admits only our own pages; frame-ancestors already lets
          // them be framed by us. Recorded in docs/DECISIONS.md.
          frameSrc: ["'self'"],
          frameAncestors: ["'self'"],
          formAction: ["'self'"],
          baseUri: ["'self'"],
          objectSrc: ["'none'"],
        },
      },
      strictTransportSecurity: config.hsts ? { maxAge: 31536000, includeSubDomains: false, preload: false } : false,
      referrerPolicy: { policy: 'same-origin' },
    }),
  );
  // Permissions-Policy and X-Robots-Tag (middleware/headers.js), and the uniform 405 for
  // OPTIONS, TRACE and other methods nothing here answers (harden notes SB-12, uniform
  // errors).
  app.use(extraHeaders);
  app.use(refuseOtherMethods);

  // 6. gzip (§16). Before static so CSS/JS/fonts' text siblings are compressed too.
  app.use(compression());

  // 7. Static files, before sessions so assets never touch the database. The site's
  //    CSS and JS go out precompressed (brotliStatic) when the browser takes br.
  app.use(brotliStatic);
  // The field app's address without its slash. express.static's own folder redirect is
  // off (below): it answered every folder (/css, /js) with a framework-made
  // "Redirecting" page, which told a scanner which folders exist; those are 404s now.
  app.get('/field', (req, res, next) => {
    // Routing is not strict, so this route also matches "/field/", which must fall
    // through to the app's index.html (redirecting it to itself looped for ever).
    if (req.path !== '/field') return next();
    const q = req.originalUrl.indexOf('?');
    res.status(301).set('Location', `/field/${q === -1 ? '' : req.originalUrl.slice(q)}`).end();
  });
  app.use(
    express.static(PUBLIC_DIR, {
      cacheControl: false, // set below per path
      dotfiles: 'ignore',
      redirect: false,
      setHeaders(res, filePath) {
        const rel = path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
        // Chrome's installability check wants this exact type for the field manifest.
        if (rel.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', staticCacheControl(rel, Object.hasOwn(res.req.query ?? {}, 'v')));
      },
    }),
  );

  // 8. Body parsers with small limits: the largest legitimate JSON is a field report;
  //    uploads go through multer on their own routes with their own limits (§15).
  //    extended:false: repeated fields still become arrays, but no nested-object syntax.
  //    The admin project page is the one large form (every indicator, tag, team member and
  //    check-in row with its own ticks), so its Save gets more room (DECISIONS §158). That
  //    body is NOT read here: it waits until step 10 knows who is asking (projectPageBody
  //    below), so a signed-out client can never make the server parse 256 kB / 3000
  //    fields (W1, review of b9b35ea; DECISIONS §165).
  const smallForm = express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 300 });
  const projectPageForm = express.urlencoded({ extended: false, limit: '256kb', parameterLimit: 3000 });
  // Case-insensitive, as Express's routing is.
  const PROJECT_PAGE_POST = /^\/admin\/projects(?:\/\d+)?\/?$/i;
  const isProjectPageSave = (req) => req.method === 'POST' && PROJECT_PAGE_POST.test(req.path);
  app.use((req, res, next) => (isProjectPageSave(req) ? next() : smallForm(req, res, next)));
  app.use(express.json({ limit: '256kb' }));
  // Express 5 leaves req.body undefined when no parser matched (no body, text/plain, or
  // multipart on a route without multer), and a handler reading req.body.name would
  // answer 500. An empty object instead, with no prototype like the form parser's, so
  // such a request meets the handler's own checks (4xx). multer still replaces it on
  // upload routes.
  app.use((req, _res, next) => {
    req.body ??= Object.create(null);
    next();
  });
  // No NUL characters past this point (middleware/input.js, harden note D1).
  app.use(stripNul);

  // 9. Sessions in Postgres so every instance behind the ALB shares them (§3). The
  //    table comes from db/schema.sql (createTableIfMissing would need DDL rights
  //    srca_app does not have). Uninitialised sessions are not saved, and a visitor's
  //    form token lives in a cookie rather than the session (csrf.js), so anonymous
  //    visitors create no rows until a POST has something to keep. The cookie is
  //    __Host-srca.sid in production (middleware/auth.js SESSION_COOKIE).
  //
  //    A session read from the table is only ever updated, never inserted again.
  //    Ending sessions (Sign out everywhere, Team → sign out devices or reset sign-in
  //    codes, a password change, accepting an invite: users.js deleteSessions) deletes
  //    their rows, but a request on one of them that was already running still saves
  //    the session when it ends (touchLastSeen and flash messages change it), and the
  //    store's own save is an insert-or-update, so the row came back signed in. Here
  //    an update that finds no row writes nothing and the next request is signed out.
  //    Sessions made in this request (sign-in's regenerate, a visitor's first save) are
  //    new objects and are inserted as before. createSession is called only for a
  //    session loaded from the table (each request, and reload()).
  const PgStore = connectPgSimple(session);
  const loadedSessions = new WeakSet();
  class SessionStore extends PgStore {
    createSession(req, sess) {
      const loaded = super.createSession(req, sess);
      loadedSessions.add(loaded);
      return loaded;
    }

    set(sid, sess, fn) {
      if (!loadedSessions.has(sess)) return super.set(sid, sess, fn);
      // The same expiry rule as connect-pg-simple's own set (a day when there is no date).
      const expires = sess.cookie?.expires ? new Date(sess.cookie.expires).getTime() : Date.now() + 86_400_000;
      return this.query(
        `UPDATE ${this.quotedTable()} SET sess = $1, expire = to_timestamp($2) WHERE sid = $3`,
        [sess, Math.ceil(expires / 1000), sid],
        (err) => fn?.(err),
      );
    }
  }
  const sessionStore = new SessionStore({
    pool: pgPoolAdapter,
    tableName: 'session',
    createTableIfMissing: false,
    pruneSessionInterval: config.isTest ? false : 15 * 60,
    errorLog: (...args) => logger.error({ detail: args.map(String).join(' ') }, 'session store error'),
  });
  app.locals.sessionStore = sessionStore;

  // The cheap health probe is answered before the session layer (see routes/health.js),
  // and so is /.well-known/assetlinks.json, which is built from config alone.
  app.use('/api/health', healthRouter);
  app.use(wellKnownRouter);

  app.use(privateWhenSettingCookies);
  app.use(adoptLegacySessionCookie);
  app.use(
    session({
      name: SESSION_COOKIE,
      secret: config.sessionSecret,
      store: sessionStore,
      resave: false,
      saveUninitialized: false,
      // Rolling: the idle limit restarts with each request (§15 "idle limits").
      rolling: true,
      cookie: { httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: STAFF_SESSION_MS },
    }),
  );
  // A session stored before this deployment's settings (or by a script) keeps its own
  // cookie attributes; in production the cookie must be Secure whatever they say, or a
  // browser refuses the __Host- name.
  if (config.isProd) {
    app.use((req, res, next) => {
      if (req.session?.cookie && !req.session.cookie.secure) req.session.cookie.secure = true;
      next();
    });
  }
  // A flash message is set just before a redirect, but express-session stores a changed
  // session from inside res.end, after the headers have gone, and browsers follow a 303
  // as soon as they see them: under load the next page could render before the flash
  // was stored, and the message never showed. A redirect that carries a flash stores
  // the session first. (Sign-in steps save explicitly in routes/auth.js, same reason.)
  app.use((req, res, next) => {
    const redirect = res.redirect;
    res.redirect = function redirectAfterSave(...args) {
      if (!req.session?.flash) return redirect.apply(this, args);
      req.session.save((err) => (err ? next(err) : redirect.apply(this, args)));
    };
    next();
  });

  // 10. Who is signed in → CSRF (needs the session) → CMS helpers (edit mode needs the user).
  app.use(loadUser);
  // A ceiling for visitors on everything without a limit of its own
  // (middleware/rateLimits.js backstop, harden note SB-4); after loadUser, which tells
  // signed-in people (not counted) from visitors.
  app.use(backstop);
  // The project page Save's body, held back in step 8: the big parser only for a signed-in
  // account that may save projects (the route's own projects.edit guard), after the
  // visitor rate limit; anyone else gets the small parser every other form has, so a large
  // body is a cheap 413 and a small one meets CSRF and the sign-in redirect as before.
  // Before CSRF, which reads the form's _csrf field (a forged cross-site Save from a
  // signed-in browser is parsed, then refused there). The NUL strip of step 8 runs again
  // on what this parsed.
  app.use(function projectPageBody(req, res, next) {
    if (!isProjectPageSave(req)) return next();
    const parser = can(req.user, 'projects.edit') ? projectPageForm : smallForm;
    parser(req, res, (err) => {
      // Nobody signed in (often a session that ran out while the page was open): a body
      // too large for the small parser is left unread and the request goes on to CSRF,
      // which answers with its "form expired" page as it did before W1, rather than a 413
      // that would suggest the project itself is too big (review of PR #31).
      if (err && !req.user && (err.type === 'entity.too.large' || err.type === 'parameters.too.many')) return next();
      if (err) return next(err);
      stripNulFrom(req.body);
      next();
    });
  });
  app.use(csrf);
  app.use(cmsLocals);

  // 11. Routes. Specific prefixes first; the catch-all public router last.
  app.use('/api/health', deepHealthRouter);
  app.use(authRouter);
  app.use(mediaRouter);
  app.use('/api/public', publicApiRouter);
  app.use('/api/field', fieldApiRouter);
  // Staff JSON and pages carry personal data: never stored by the browser or anything
  // in between (renderPage already does this for /admin pages; this covers the APIs,
  // redirects and downloads too). A route may still set its own policy.
  app.use(['/api/admin', '/admin'], privateNoStore);
  app.use('/api/admin', adminApiRouter);

  // The admin shell (sidebar, src/admin/shell.js) is built before the role guard rather
  // than inside an area router: area files load alphabetically, so the first ones would
  // otherwise render without a sidebar, and the guard's own 403 for a field-only account
  // could not point them to the field app.
  app.use('/admin', adminShellLocals);
  // Deny by default under /admin (§4): field-only accounts and visitors never reach an
  // area router; each area then checks its own capability.
  app.use('/admin', requireRole(...ADMIN_SITE_ROLES));
  // Text size, high contrast and reduce motion for the admin layout (Settings → Display).
  app.use('/admin', adminDisplayLocals);
  for (const { router } of adminRouters) app.use('/admin', router);

  // Public page views for Spending & traffic (a path and a day, nothing personal).
  app.use(countPageViews);
  for (const { router } of siteRouters) app.use(router);
  app.use(publicRouter);

  // 12. Nothing matched → 404; every error → one handler (JSON for /api, page otherwise).
  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export default createApp;
