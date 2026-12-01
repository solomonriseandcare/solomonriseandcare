// Builds the Express app (no listen) so server.js and the supertest suites share
// exactly the same middleware stack. See docs/CONVENTIONS.md for the contracts.
//
//   const app = await createApp();
//
// createApp is async because area routers are discovered on disk (see mountDir).

import { randomUUID, createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import express from 'express';
import ejs from 'ejs';
import helmet from 'helmet';
import compression from 'compression';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { pinoHttp } from 'pino-http';

import config, { ROOT_DIR } from './config.js';
import logger, { scrubUrl } from './logger.js';
import { pgPoolAdapter } from './db.js';
import { httpsRedirect } from './middleware/https.js';
import { loadUser, requireRole, STAFF_SESSION_MS, FIELD_SESSION_MS } from './middleware/auth.js';
import { ADMIN_SITE_ROLES } from './middleware/roles.js';
import { csrf } from './middleware/csrf.js';
import { cmsLocals } from './middleware/cmsLocals.js';
import { notFound, errorHandler } from './middleware/errors.js';

import { healthRouter, deepHealthRouter } from './routes/health.js';
import wellKnownRouter from './routes/wellKnown.js';
import authRouter from './routes/auth.js';
import mediaRouter from './routes/media.js';
import publicApiRouter from './routes/api/public.js';
import fieldApiRouter from './routes/api/field.js';
import adminApiRouter from './routes/api/admin.js';
import publicRouter from './routes/public.js';
import { adminShellLocals } from './routes/admin/areas.js';

const SRC_DIR = path.join(ROOT_DIR, 'src');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// The session idle limits are defined in middleware/auth.js (see the note there on the
// import cycle); re-exported so existing imports from app.js keep working.
export { STAFF_SESSION_MS, FIELD_SESSION_MS };

/** Proxies between the visitor and Node in production: the ALB, then nginx (§17.6). */
export const TRUST_PROXY_HOPS = 2;

const YEAR = 'public, max-age=31536000, immutable';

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
 * Adds res.renderPage(view, locals, { layout }) to every response.
 * Renders src/views/<view>.ejs, then src/views/layouts/<layout>.ejs with `body` (the
 * rendered view) and all the same locals. layout: 'public' | 'admin' | 'bare' | null
 * (null sends the view unwrapped). Also passes `flash` (req.session.flash, cleared so
 * it shows once) and sets the HTML cache policy: no-cache for public pages (§16),
 * private no-store when someone is signed in (staff pages carry personal data).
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
        if (!res.get('Cache-Control')) res.set('Cache-Control', req.user ? 'private, no-store' : 'no-cache');
        res.type('html').send(html);
        resolve();
      };
      let flash = null;
      if (req.session?.flash) {
        flash = req.session.flash;
        delete req.session.flash;
      }
      const all = { flash, ...locals };
      res.render(view, all, (err, body) => {
        if (err) return fail(err);
        if (!layout) return send(body);
        res.render(`layouts/${layout}`, { ...all, body }, (err2, html) => (err2 ? fail(err2) : send(html)));
      });
    });
  res.locals.currentPath = req.path;
  res.locals.requestId = req.id;
  // Defaults for the documented locals, so a layout never hits a ReferenceError when
  // an error page is rendered before loadUser/csrf/cmsLocals have run.
  res.locals.user = null;
  res.locals.editMode = false;
  res.locals.csrfToken = '';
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
          imgSrc: ["'self'", 'data:', 'blob:'],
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

  // 6. gzip (§16). Before static so CSS/JS/fonts' text siblings are compressed too.
  app.use(compression());

  // 7. Static files, before sessions so assets never touch the database.
  app.use(
    express.static(PUBLIC_DIR, {
      cacheControl: false, // set below per path
      dotfiles: 'ignore',
      setHeaders(res, filePath) {
        const rel = path.relative(PUBLIC_DIR, filePath).split(path.sep).join('/');
        // Chrome's installability check wants this exact type for the field manifest.
        if (rel.endsWith('.webmanifest')) res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        const versioned = Object.hasOwn(res.req.query ?? {}, 'v');
        if (rel.startsWith('field/') || rel.endsWith('.html')) {
          // The field app's service worker owns offline caching; the browser must
          // revalidate the shell (and sw.js) so updates reach phones (§10.11).
          res.setHeader('Cache-Control', 'no-cache');
        } else if (versioned || /^(vendor|fonts|brand)\//.test(rel)) {
          // ?v=hash URLs, and vendor/fonts/brand files whose names are pinned to a version.
          res.setHeader('Cache-Control', YEAR);
        } else {
          res.setHeader('Cache-Control', 'public, max-age=300');
        }
      },
    }),
  );

  // 8. Body parsers with small limits: the largest legitimate JSON is a field report;
  //    uploads go through multer on their own routes with their own limits (§15).
  //    extended:false: repeated fields still become arrays, but no nested-object syntax.
  app.use(express.urlencoded({ extended: false, limit: '64kb', parameterLimit: 300 }));
  app.use(express.json({ limit: '256kb' }));

  // 9. Sessions in Postgres so every instance behind the ALB shares them (§3). The
  //    table comes from db/schema.sql (createTableIfMissing would need DDL rights
  //    srca_app does not have). Uninitialised sessions are not saved, so anonymous
  //    visitors create no rows.
  const PgStore = connectPgSimple(session);
  const sessionStore = new PgStore({
    pool: pgPoolAdapter,
    tableName: 'session',
    createTableIfMissing: false,
    pruneSessionInterval: config.isTest ? false : 15 * 60,
    errorLog: (...args) => logger.error({ detail: args.map(String).join(' ') }, 'session store error'),
  });
  app.locals.sessionStore = sessionStore;

  // The cheap health probe is answered before the session layer (see routes/health.js).
  app.use('/api/health', healthRouter);

  app.use(
    session({
      name: 'srca.sid',
      secret: config.sessionSecret,
      store: sessionStore,
      resave: false,
      saveUninitialized: false,
      // Rolling: the idle limit restarts with each request (§15 "idle limits").
      rolling: true,
      cookie: { httpOnly: true, sameSite: 'lax', secure: config.isProd, maxAge: STAFF_SESSION_MS },
    }),
  );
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
  app.use(csrf);
  app.use(cmsLocals);

  // 11. Routes. Specific prefixes first; the catch-all public router last.
  app.use('/api/health', deepHealthRouter);
  app.use(wellKnownRouter);
  app.use(authRouter);
  app.use(mediaRouter);
  app.use('/api/public', publicApiRouter);
  app.use('/api/field', fieldApiRouter);
  app.use('/api/admin', adminApiRouter);

  // The admin shell (sidebar, tips) is built before the role guard rather than inside
  // areas.js: area files load alphabetically, so account.js and later activity.js /
  // approvals.js would otherwise render without a sidebar, and the guard's own 403 for
  // a field-only account could not point them to the field app.
  app.use('/admin', adminShellLocals);
  // Deny by default under /admin (§4): field-only accounts and visitors never reach an
  // area router; each area then checks its own capability.
  app.use('/admin', requireRole(...ADMIN_SITE_ROLES));
  for (const { router } of adminRouters) app.use('/admin', router);

  for (const { router } of siteRouters) app.use(router);
  app.use(publicRouter);

  // 12. Nothing matched → 404; every error → one handler (JSON for /api, page otherwise).
  app.use(notFound);
  app.use(errorHandler);

  return app;
}

export default createApp;
