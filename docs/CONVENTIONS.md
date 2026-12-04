# Conventions (read first)

The build spec is the source of truth; this file is the set of code contracts the
team builds against. Keep both open. When a contract here changes, change this file
in the same pull request.

## 1. Ground rules that show up in every file

- Node 24, ES modules (`import`), Express 5, EJS, Knex on `pg`. No bundler, no
  TypeScript, no front-end framework, no third-party CDN, font, tracker or analytics.
- **Comments explain why** (decision, trade-off, § reference), never what a line does.
- **SQL is parameterized.** Knex builder or `db.raw('… ?', [value])`. Never build SQL
  with template strings from input.
- **Every input has a zod schema** with per-field length limits. Parse with
  `schema.parse(req.body)`; a `ZodError` becomes a 400 automatically (see Errors below).
- **EJS:** `<%= %>` for data. `<%- %>` only for CMS helpers, `include`, `jsonForScript`.
- **CSP (§15):** no inline `<script>` code, no `style=""`, no inline event handlers.
  Page data goes in `<script type="application/json" id="…"><%- jsonForScript(data) %></script>`
  and is read with `JSON.parse(el.textContent)`. Setting `element.style` from JS is fine.
- **No invented SRCA facts** (§2.1). Example rows have `is_example = true`.
- **Public pages: every visible string comes from the CMS registry** (§8.1).
  Admin screens use plain language (§2.9): no "slug", "JSON", "CRUD", "block key".
- MapLibre 5.24.0 is pinned by the spec and has a known advisory in its
  `DOM.sanitize`/popup HTML path: never pass untrusted text to `Popup.setHTML`; build
  popup DOM with `textContent`.

## 2. Where things live (ownership by area)

Edit only files your task says you own. If you need a change elsewhere, report it
(file + exact change) instead of editing. Every file has exactly one owner below; a
file not listed belongs to whoever creates it in a later phase, who adds it here.
Files marked STUB are still the scaffold's placeholders: their **exported names are
fixed** and the owning engineer replaces the body (then drops the mark here).

| Area | Files |
|---|---|
| Foundation (scaffold) | `package.json`, lockfile, `server.js`, `Procfile`, `.env*`, `.gitignore`, `src/app.js`, `src/config.js`, `src/db.js`, `src/logger.js`, `src/jobs.js`, `src/middleware/{errors,https,csp}.js` (`csp.js`: the per-path additions to the §15 policy, DECISIONS §68), `src/routes/health.js`, `src/routes/api/admin.js` (the auto-loader only), `scripts/{db-reset,db-migrate,vendor,zip,smoke,perf-3g,perf-all,h2-front}.mjs`, `scripts/lib/*`, `tests/helpers/{testDb,app}.js`, `tests/api/{health,static-assets}.test.js` (`static-assets` guards `src/app.js`'s caching and brotli rules), `public/vendor/**`, `public/fonts/**`, this file |
| Database | `db/*.sql`, `db/migrations/*.sql`, `db/erd.md`, `db/normalization.md`, `scripts/make-demo-images.mjs` (the demo seed's pictures) |
| Auth & security | `src/middleware/{auth,csrf,rateLimits,input,headers,concurrency}.js` (`input.js` strips NUL and invisible characters, `headers.js` sets Permissions-Policy and X-Robots-Tag, `concurrency.js` is the semaphore for media reads and public uploads; DECISIONS §92), `src/services/{audit,users,passwordHash,passwordHashWorker,signInThrottle}.js`, `src/routes/auth.js`, `src/views/public/auth/*`, `src/content/pages/auth.js`, `src/data/common-passwords.txt`, `src/jobs/auth.js`, `scripts/create-admin.mjs`, `tests/helpers/auth.js`, `tests/api/{auth,auth-hardening,password-hashing,csrf,rate-limits,route-guards,harden-surface,harden-uploads,upload-metadata}.test.js` |
| Roles | `src/middleware/roles.js` (change only with §4) |
| CMS | `src/services/{cms,versions}.js`, `src/middleware/cmsLocals.js`, `src/content/registry.js`, `src/content/pages/*.js` except `global.js`, `auth.js` and `emails.js` (so `_page.js`, `errors.js`, `forms.js` and the page modules) |
| Settings | `src/services/settings.js` |
| Public site | `src/routes/public.js`, `src/routes/site/*.js` except the inquiry form's, brand's and University board's rows, `src/routes/api/public.js` (the results API; the map-pins route is the Map pins row's), `src/views/layouts/{public,bare}.ejs`, `src/views/public/*.ejs` (including `error.ejs`; `home.ejs` with the Map tour row; `universities*.ejs` are the University board's), `src/views/partials/public/*` except the Map tour row's `tour-*.ejs` (including `data/*`, the P3 figure, card, progress, story, business-figure and photo partials), `public/css/site.css`, `public/js/site/*` except `static-map.js`, `src/content/pages/global.js`, `src/content/siteNav.js` (the top bar's and footer's structure; their labels are CMS blocks), `src/services/shortCache.js` (the few-second cache of the public results, map pins and the inquiry form's project list), `src/data/countries.js` (the inquiry-form country and state lists), `scripts/make-hero-variants.mjs` |
| Admin shell (brief 2.1) | `src/views/layouts/admin.ejs`, `src/admin/{nav,shell,redirects,format,filters,charts}.js` (`src/admin/nav/<area>.js` and `src/admin/redirects/<area>.js` belong to their area's row), `src/routes/admin/{_redirects,dashboard,guide}.js`, `src/services/{badges,dashboard}.js`, `src/views/admin/{_header.ejs,guide.ejs,dashboard/*}`, `src/views/partials/admin/*`, `public/css/admin.css` (the shared vocabulary; area sheets add only their prefixed rules), `public/js/admin/{shell,split-panel,charts}.js`, `docs/ADMIN_GUIDE.md`, `docs/ADMIN_NAVIGATION.md`, `tests/api/{admin-shell,admin-redirects,dashboard,badges}.test.js` |
| Inquiries (brief 2.5) | `src/routes/admin/inquiries{,-contacts,-emails}.js`, `src/admin/inquiries-screen.js`, the staff half of `src/services/crm.js` (the intake is the Inquiry form row's), `src/services/{crm-contacts,crm-model,email-wording}.js`, `src/views/admin/inquiries/*`, `public/css/admin-inquiries.css`, `public/js/admin/{inquiries,email-tokens}.js`, `tests/api/{crm,crm-merge,inquiries-emails}.test.js` |
| Projects (brief 2.3) | `src/routes/admin/{projects,projects-review,projects-stories,projects-tags,entries,consent,stories,businesses,metrics}.js`, `src/admin/review-helpers.js`, `src/services/{projects,checkins,progress,reports,review,stories,businesses,metrics,indicators,projectTags,location}.js`, the admin and withdrawal half of `src/services/consent.js` (the field half is the Field app row's), `src/jobs/checkins.js`, `src/views/admin/{projects,entries,consent,stories,businesses,metrics}/*`, `public/css/{admin-projects,admin-review}.css`, `public/js/admin/{project-page,review,entries,stories,location-picker,framing}.js`, the Phase 3 section of `db/seed-demo.sql`, `scripts/load-srca-projects.mjs` and `scripts/srca-projects/*` (SRCA's real programmes, DECISIONS §47) |
| Website (brief 2.4) | `src/routes/admin/website.js`, `src/routes/api/admin/{content,documents}.js`, `src/services/{website-editor,website-undo,project-website,approvals-website}.js`, `src/views/admin/website/*`, `public/css/editor.css`, `public/js/admin/{editor,editor-overlay,editor-preview,editor-projects,editor-documents,accent}.js` (`accent.js` is the §6.4 accent rule the server imports too), `src/content/first-values.js` (the first sync of About's partners and Donate's Give online link into website content), `src/routes/site/brand-css.js`, `scripts/load-client-content.mjs` and `scripts/client-content/*` (`npm run content:client`), `tests/api/{content-api,website-*,accent,client-content}.test.js` |
| Photos and documents | the library half of `src/services/media.js` (from `LIBRARY_PX` down), `src/routes/api/admin/media.js`, `public/js/admin/{media-picker,resize}.js`, `tests/api/media-library.test.js` |
| University board, staff (P7) | `src/services/board.js`, `src/jobs/board.js`, `src/routes/admin/board.js`, `src/views/admin/board/*`, `public/js/admin/board.js`, the Phase 7 section of `db/seed-demo.sql`, `tests/api/{board,board-panel}.test.js` |
| Team (brief 2.6) | `src/routes/admin/team.js`, `src/services/{team,field-help,field-help-intake}.js`, `src/views/admin/team/*` (`team/confirm.ejs` is also Settings' confirmation page: keep its locals), `public/css/admin-team.css` (Team's, the board's, Activity's and Settings' prefixed rules), `public/js/admin/team.js`, `tests/api/{team,field-help,field-help-intake}.test.js` |
| Activity history (brief 2.8) | `src/routes/admin/activity.js`, `src/services/{activity,activity-labels,activity-detail}.js`, `src/views/admin/activity/*`, `tests/api/activity*.test.js` |
| Data, and Spending & traffic (brief 2.9, 2.10) | `src/admin/tables.js`, `src/admin/tables/*.js`, `src/services/{data,insights,exports,csv,costs,pageViews}.js`, `src/middleware/pageViews.js` (counts a public page view after it is sent), `src/routes/admin/{data,data-tables,spending}.js`, `src/routes/api/admin/data.js`, `src/jobs/costs.js`, `src/views/admin/{data,spending}/*`, `public/css/admin-data.css`, `public/js/admin/data.js`, `tests/api/{data-screen,csv,insights,spending,page-views}.test.js` |
| Settings screen (brief 2.11) | `src/routes/admin/settings.js`, `src/services/preferences.js`, `src/views/admin/settings/*`, `public/js/admin/preferences.js`, `tests/api/settings-{account,preferences,organization}.test.js` |
| Email and staff notifications | `src/services/{email,emailCaps,notify}.js` (the Monday summary is `notify.js` `buildWeeklySummary`/`sendWeeklySummary`), `src/jobs/email.js`, `src/views/email/*`, `src/content/pages/emails.js`, `tests/api/email.test.js` |
| Business days | `src/services/holidays.js`, `src/jobs/holidays.js`, `registerJob`'s `atBoot` option in `src/jobs.js`, `tests/api/{holidays,jobs}.test.js` |
| Map pins | `src/services/pins.js` (the pin editor was removed in the redesign: the project page's Featured switch and Website → Projects on the website call `setProjectFeature` and `reorderPins` through `project-website.js`; its other exports stay for Data → Tables and the tests), the `GET /map-pins` route in `src/routes/api/public.js`, the §7.14 section of `db/seed-demo.sql`, `tests/api/pins.test.js` |
| Field app | `src/routes/api/field.js`, `src/services/{sync,consent,media,field-quota}.js` (`media.js` validation and insert-only storage; the media library row below extends it; `field-quota.js` the daily upload and Contact us caps, DECISIONS §96), `public/field/*` except `public/field/icons/**` (brand kit), `public/js/map/coastline.js` (the shared basemap; the P5 tour imports it) |
| Inquiry form (P4) | `src/views/partials/public/inquiry-form.ejs`, `public/js/site/forms.js`, `src/routes/site/inquiries.js`, `src/services/{crm,spam}.js` (P6 extends `crm.js`), `src/content/pages/forms.js`, `tests/api/forms.test.js` |
| Brand kit (P4) | `brand/**`, `public/brand/**`, `public/field/icons/**`, `scripts/brand-export.mjs`, the generated `-- >>> brand kit logos` section of `db/seed.sql` (never hand-edit it: change `brand/*.svg` and run `npm run brand:export`), `tests/api/brand-files.test.js` |
| Map tour (P5) | `public/js/map/{boot,core,art,canvas,connector,tour}.js`, `public/css/tour.css`, `src/views/partials/public/tour-{stage,svg-defs,icon}.ejs`, Home's tour (`src/views/public/home.ejs`, `src/content/pages/home.js`), the project page's static map (`public/js/site/static-map.js`), `tests/fixtures/prototype/index.html` (Appendix C byte for byte; never edit), `docs/TOUR_COMPARISON.md`, `docs/img/tour/*`, `tests/e2e/tour.spec.js`, `tests/e2e/helpers/tour.js`, `scripts/art-export.mjs` and the generated `-- >>> map illustrations` section of `db/seed.sql` (§7.9's six scenes in the media library; never hand-edit it: change `art.js` and run `node scripts/art-export.mjs`), `tests/api/map-art.test.js` |
| University board, public (P7) | `src/services/portal.js`, `src/routes/site/universities.js`, `src/views/public/universities*.ejs`, `src/views/public/portal/*`, `src/content/pages/universities.js`, `public/js/site/apply.js`, `tests/api/portal.test.js`, `tests/e2e/university.spec.js` (with the shared `helpers/{email,accounts}.js` and `helpers/create-account.mjs`) |
| Media serving | `src/routes/media.js` |
| Deploy | `src/routes/wellKnown.js`, `.platform/`, `.ebextensions/`, `infra/`, `certs/`, `scripts/{db-init,cloudshell-bundle}.mjs`, `docs/PERFORMANCE.md` (started in P5 with Home's figures; P8/P9 re-measure on the deployed site and add every page) |
| Tests | each area owns `tests/api/<area>.test.js` and `tests/e2e/<area>.spec.js`; the phase 4 acceptance tests (`tests/api/{content-coverage,contrast}.test.js`, `tests/e2e/{owner,nav,a11y-public}.spec.js`) guard every area; shared (change with care): `tests/helpers/*`, `tests/fixtures/*` (rebuilt by `make-fixtures.mjs`), and the e2e infrastructure `playwright.config.js`, `tests/e2e/global-{setup,teardown}.js`, `tests/e2e/helpers/*`, `tests/e2e/fixtures/*` |

`README.md` and `docs/DECISIONS.md` are written by the phase gate only: return your
decisions in your report instead.

## 3. Request pipeline (`src/app.js`)

`createApp()` is **async** (it discovers routers on disk) and does not listen:
`const app = await createApp()`. Order: request id → `renderPage` → pino-http → trust
proxy (2 hops: the ALB, then Beanstalk's nginx; see the app.js comment) → HTTPS
fallback → helmet (the §15 CSP plus `frame-src 'self'` for the §8.3 editor iframe) →
compression → `brotliStatic` (`public/css`, `public/js`) → static `public/` → body parsers (urlencoded 64 kB, `extended:false`; JSON 256 kB) →
`GET /api/health` → `GET /.well-known/assetlinks.json` → session → `loadUser` → backstop rate limit → the project page Save's body → `csrf` → `cmsLocals` → routes → 404 → error handler.
The project page Save (POST `/admin/projects`, `/admin/projects/:id`) is the one form parsed late:
its 3000-field / 256 kB parser (DECISIONS §158) runs only once `loadUser` has found an account
with `projects.edit`; anyone else gets the 300-field / 64 kB form parser at that point.
Under `/admin`, `adminShellLocals` (`src/admin/shell.js`: the sidebar's items, the current
area and its tabs) runs before the role guard, so every admin page, including the
guard's own 403, gets the full shell.

Mount points:

| Router | Mounted at |
|---|---|
| `routes/health.js` | `/api/health` (`/` before sessions, `/deep` after) |
| `routes/wellKnown.js` | `/`, before sessions (declares `/.well-known/assetlinks.json`; needs no session or database) |
| `routes/auth.js`, `routes/media.js` | `/` (declare full paths) |
| `routes/api/public.js` | `/api/public` |
| `routes/api/field.js` | `/api/field` |
| `routes/api/admin.js` | `/api/admin`; auto-loads every `src/routes/api/admin/*.js` |
| every `src/routes/admin/*.js` (alphabetical) | `/admin`, behind `requireRole('admin','editor','viewer')` |
| every `src/routes/site/*.js` (alphabetical) | `/` |
| `routes/public.js` | `/`, last |

Express 5 notes: async handlers may throw (errors reach the handler); wildcard paths
are `'/{*rest}'`; `req.query` is read-only.

## 4. Contracts

### Config — `import config from '../config.js'`
Frozen. Never read `process.env` elsewhere in `src/`. Environment names are §3's list
plus two: `DB_POOL_MAX` (optional, connections per instance, default 10) and
`DB_ADMIN_URL` (local scripts and tests only, never on Beanstalk).
`env, isProd, isTest, isDev, version, port, db {host, port, name, user, password, ssl, poolMax, adminUrl},
sessionSecret, mfaEncKey (32-byte Buffer), ipHashSalt, aws {region}, email {mode:'log'|'ses', from},
publicBaseUrl ('https://solomonriseandcare.org', no trailing slash), publicOrigin, hsts, staffTz,
twa {packageName, sha256Fingerprints[]}, adminEmail`. Also exports `ROOT_DIR`.

### Database — `import db from '../db.js'`
One Knex instance, connected as `srca_app` (no DDL; audit_log is SELECT/INSERT only).
- `bigint` (ids, `count(*)`) arrive as **numbers**; `date` columns arrive as
  **'YYYY-MM-DD' strings** (never Date objects: avoids off-by-one-day bugs).
  `timestamptz` arrives as `Date`. `numeric` arrives as a string.
- Use `db.transaction(async (trx) => { … })` for multi-row changes and pass `trx` to `audit()`.
- `closeDb()` closes the pool.
- Sessions run with `jit = off` (connection option): the progress views otherwise
  spend ~350 ms compiling a sub-millisecond query.

### Logger — `req.log` in requests, `import logger from '../logger.js'` elsewhere
Never log passwords, tokens, session ids, email bodies or beneficiary data. Log errors
that may quote a recipient (SES, `email_log` inserts) through `services/email.js`
`loggableError(err)` (addresses masked), never as the raw `err`.

### Auth — `src/middleware/auth.js`
| Export | Behaviour |
|---|---|
| `loadUser` | sets `req.user` and `res.locals.user`: `null` or `{ id, email, displayName, roles: string[], mfaEnabled }`; read from the database on every request, so a disabled account or a role change applies on the next click |
| `requireAuth` | not signed in → pages `303 /login?next=<url>`, `/api` → `401 {"error":{"code":"unauthenticated"}}` |
| `requireRole(...roles)` | as above; signed in without a role → 403 (page via error handler, or JSON `forbidden`) |
| `requireCan(capability)` | same, using `can()` from roles.js. **Prefer this in routes.** |
| `requireFieldClient` | needs header `X-SRCA-Client: field`, else JSON 400 `field_client_required` |
| `requireRecentMfa(minutes=15)` | MFA re-check (CSV export, role change, MFA reset, every Data → Tables row screen and `/api/admin/data/:table…`): pages → `303 /mfa?next=<url>` (for a POST, `next` is the same-origin Referer page); API → 403 `mfa_required` |

Session lifetime: cookie `SESSION_COOKIE` (`__Host-srca.sid` in production, `srca.sid`
in development and tests; `src/app.js` carries an old `srca.sid` cookie over once until
`LEGACY_COOKIE_UNTIL`, 2027-03-02: `HOST_PREFIX_DEPLOYED_ON` plus the 90-day field-only
absolute lifetime), rolling. `applySessionLifetime(req, user)` (this file) sets 30 days
(`FIELD_SESSION_MS`) for field-only accounts and 12 h (`STAFF_SESSION_MS`) otherwise, at
sign-in and on every request, so a role change takes effect on the next click. On top of
that, `loadUser` ends a session once it is `STAFF_SESSION_ABSOLUTE_MS` (7 days) or
`FIELD_SESSION_ABSOLUTE_MS` (90 days, field-only) past `session.signedInAt`, however
often it is used. A visitor's session (nobody signed in, no sign-in under way) gets 24 h
(`VISITOR_SESSION_MS`, the inquiry form's `SPAM_RULES.maxAgeMs`), so a form left open
overnight still sends; a visitor's GET stores no session row at all, because the form
token is a signed double-submit cookie (`VISITOR_CSRF_COOKIE`, `src/middleware/csrf.js`,
DECISIONS §92). Sign-in stores `req.session.userId` and `mfaAt`;
`loadUser` ends a session without `mfaAt` whose account now needs MFA (field MFA
switched back on, or an admin-site role given).

Auth routes (`src/routes/auth.js`): `GET/POST /login`, `/mfa`, `/mfa/recovery`, `/invite`,
`/invite/:token` (bare layout, every word from `src/content/pages/auth.js`).
`GET /api/auth/session` → `{ user, csrfToken }` (no token, and no session row, for
signed-out callers) for admin `fetch` and the field app. `POST /logout` (CSRF-protected)
→ `303 /login?signed_out=1`, or 204 for `X-SRCA-Client: field` / JSON clients;
`everywhere=1` ends every session of that person.

### Users — `src/services/users.js`
All account logic lives here (routes never write `users`, `user_roles` or `invites`
directly): `createInvite`, `withdrawInvite`, `acceptInvite`, `setUserRoles`,
`setUserStatus`, `resetMfa`, `signOutEverywhere`, `regenerateRecoveryCodes`,
`listUsers`, `getUser`, `getUserByEmail`, plus the password and MFA helpers. Each
audits itself. Removing the admin role from, or disabling, the last active admin is
refused (409 `last_admin`). Account-wide lock on wrong sign-in and recovery codes:
`startAttempt` / `refundAttempt` / `failAttempt` / `refusedAttempt` / `clearFailures` (a
try is counted before it is checked, so parallel guesses can't overrun the 5-try limit).
Wrong passwords (at sign-in and as Change password's current password) are counted per
account and address in `src/services/signInThrottle.js` instead (DECISIONS §92), and
every hash and compare goes through `checkPassword` / `hashPassword` in
`src/services/passwordHash.js` (worker threads; err.code `busy` → 503). Sign-in codes are single-use (RFC 6238 §5.2):
`verifyUserTotp` claims the code's 30 s step in `users.mfa_last_step` with a conditional
UPDATE, and `enableMfa(…, { step })` spends the set-up code. `findInvite` answers `open`, `expired`, `used`,
`disabled` (in date, but the account is disabled) or `unknown`; `createInvite` throws 409
`account_disabled` for a disabled account; `setUserRoles` and `setUserStatus('disabled')`
end the person's open sign-up links in the same transaction. `npm run create-admin -- --email …` prints a one-time invite
link to the terminal (never to the log).

### Roles — `src/middleware/roles.js`
`ROLES {ADMIN, EDITOR, VIEWER, FIELD}`, `ADMIN_SITE_ROLES`, `hasRole(user, ...roles)`,
`can(user, capability)` (throws on an unknown name), `capabilitiesOf(user)`,
`CAPABILITIES`. Names: `field.use, admin.home, website.view, website.edit,
website.publish, website.approve, projects.view, projects.edit, metrics.view,
metrics.edit, metrics.approve, entries.view, entries.review, consent.manage, crm.view,
crm.edit, crm.export, board.view, board.manage, board.score, team.manage, data.manage,
audit.view, settings.manage`. Data-level rules (assigned projects, no self-approval except by an admin (DECISIONS §106),
conflicts of interest) are checked in services, not here.

### CSRF — `src/middleware/csrf.js` exports `csrf`
Sets `res.locals.csrfToken` (created lazily on first render, so pages without forms make
no session row). Forms: `<input type="hidden" name="_csrf" value="<%= csrfToken %>">`.
Admin `fetch`: header `X-CSRF-Token`. Multipart forms may put the token in the action URL
(`?_csrf=…`), because multer parses the body after the check runs. Every non-GET request
also needs a same-site `Origin` or `Referer`. Field APIs: `/api/field/*` with header
`X-SRCA-Client: field` and a JSON or multipart body skip the token (Origin is still checked).

### Rate limits — `src/middleware/rateLimits.js`
`signIn, inquiryForm, applicationBeforeUpload, applicationPerEmail, portalLink, portalPost,
fieldApi, media` (middleware). Put them on the route:
`router.post('/login', signIn, handler)`. `signIn` is two limits: 10 failures per 15 min
per IP + email, plus 30 wrong credentials (401 answers) per 15 min per IP. The inquiry
form and the University application each have their own counts (never shared): 5 per
hour per IP plus 3 per hour per email, counting only posts the form accepted, plus 30
posts an hour per IP over every post. A route's send-back for fixing sets
`res.locals.formSentBack = true` before its 303, which hands the post back to the 5 and
the 3. `portalLink` is 3 per hour per IP plus 3 per hour per email. The per-email limit
needs the email in `req.body`, so the multipart application route runs the per-IP
limits **before** multer (a client over its limit is refused before any upload is read)
and the per-email one **after** it:
`router.post(path, applicationBeforeUpload, upload, applicationPerEmail, handler)`.
Tests call `await resetRateLimits()`. Per-instance memory stores (see the file for why).

### CMS — `res.locals.cms` in every view (`src/services/cms.js`)
| Helper | Returns (output with `<%- %>`) |
|---|---|
| `cms.text(key, {tag='span', attrs, vars})` | `<tag data-cms-key="key" …>escaped text</tag>`; `vars` fills `{count}`-style tokens (values escaped) |
| `cms.rich(key, {tag='div', attrs, vars})` | sanitized HTML (p, strong, em, a, ul, ol, li, br) in a `data-cms-key` wrapper |
| `cms.img(key, {size, attrs})` | `<img src alt width height loading="lazy" decoding="async" data-cms-key>` or `''`; `size` is `'thumb'` or `'full'` (default); `src` is `/media/{id}?size=…` or the registry illustration |
| `cms.link(key, {attrs, vars})` | `<a href data-cms-key>label</a>` (`rel="noopener"` on external links); a placeholder or unsafe destination renders as `<span>` text |
| `cms.list(key)` | `[{ id, key, status, isDraft, fields }]` published items (plus drafts in edit/preview); render a field with `cms.text(item.key + '.title')`, or read `item.fields.title` |
| `cms.value(key, {vars})` | raw value for attributes and `<title>` (`<%= cms.value('home.meta.description') %>`): a string, `{label, href}` or `{mediaId, src, alt, width, height, decorative}` |
| `cms.source(type, id)` | ` data-cms-source="type:id"` for dynamic records (projects, pins, metrics…) |
| `cms.isPlaceholder(key)`, `cms.draftsShown()`, `cms.mode` | still "needs SRCA content"?; drafts rendered so far (the layout's "Draft" ribbon); `'public'`, `'edit'` or `'preview'` |

Modes: `?edit=1` by an admin/editor → `'edit'` (drafts, `data-cms-draft`, `data-cms-type`,
`data-cms-label`, and `.cms-badge--placeholder` "Needs SRCA content" / `.cms-badge--draft`
"Draft" badges); `?preview=1` (or `?edit=1` by a viewer) → `'preview'` (drafts, no badges);
otherwise `'public'`. `res.locals.editMode` is true only in edit, `res.locals.previewMode`
whenever drafts show. Public pages read a per-instance snapshot cached 30 s; edit and
preview read the database every request. Placeholders always carry `data-cms-placeholder`.

Also `syncRegistry()` (server.js calls it at boot), `clearCache()` (versions.publish
calls it), `addListItem(listKey, {values, status, user, trx})`, `listNeedsContent()`
(the §8.8 checklist), `cmsMode(req)`, `loadContent()`, `TOKENS` (token → chip name),
`escapeHtml`, `sanitizeRich`, `safeHref`, `isExternalHref(href)` (the one "needs
`rel=noopener`" rule), `renderAttrs`, `isDeclared(key)`. `listNeedsContent()` leaves out
blocks no page declares any more. Unknown keys **throw**: declare before use.

### Versions — `src/services/versions.js` (§5.1, one implementation for every publishable table)
Kinds: `content_block, project, business_profile, metric_definition, story, map_pin`.
Fields are camelCase (`{ textValue, mediaId, altText, decorative, href }`, `{ cardText, span, artKey … }`).
- `saveDraft(kind, id, fields, {user|req, changeNote, expectedUpdatedAt, trx})` → `{version, record, created}`.
  Partial fields merge onto the working copy; saving identical content creates nothing.
- `publish(kind, id, {user|req, expectedUpdatedAt, trx})` → `{changed, record, version}`: sets
  `published_version_id`, `published_by/at`, clears approval fields, audits `<prefix>.publish`
  (content, project, business, metric, story, pin) with before/after, clears the CMS cache after commit.
  422s: `required_empty`, `missing_alt`, `media_not_usable` (§8.7). Status columns (pins,
  stories) and their own gates stay with their services: pass `trx` to share the transaction.
- `discardDraft(kind, id)`, `restore(kind, versionId, {user})` (copies into a new draft; audits
  `<prefix>.restore`), `listVersions(kind, id)`, `getLive`, `getDraft`, `getVersion`.
- Pointers: after publish, draft = published. "Has unpublished changes" is
  `hasPendingDraft(row)` / `pendingDraftSql('alias')`. 409 `stale_update` on a stale
  `expectedUpdatedAt` (§9.5); 404 for a missing or soft-deleted record.

### Registry — `src/content/registry.js`
Exports `REGISTRY`, `LISTS`, `REGISTRY_BY_KEY`, `LISTS_BY_KEY`, collected from every
`src/content/pages/*.js` (each exports `blocks` and `lists`; one owner per file).
Validated at boot; duplicate keys stop the app.
- Block: `{ key: 'page.section.name', page: 'Home', section: 'Top of page', label: 'Big headline at the top', type: 'text'|'rich_text'|'image'|'link', default, maxLength, required, help, placeholder, fills }`.
  `default` is a string (text, rich_text), `{label, href}` (link) or
  `{src, alt, width, height, decorative}` (image; `src` a path under `/img` or `/brand`, or null).
  `placeholder: true` marks an honest "needs SRCA content" default (§8.8).
  `fills: ['page', 'pages']` (optional) lists every placeholder the page fills in a text that
  takes no others; Publish then warns about any other `{token}` a draft holds (DECISIONS §155).
  `maxLength` is required for text and rich_text blocks and list fields (boot fails
  without it); a link with no `maxLength` gets 80. An image default's `src` is null or a
  path under `/img` or `/brand`; an illustration needs `width` and `height`, and `alt`
  unless `decorative: true`.
- List: `{ key, page, label, maxItems, fields: [{name, label, type, maxLength, required, help}], emptyKey, defaultItems }`;
  item fields are blocks keyed `<list key>.<item id>.<field>`, so no block key may start
  with `<list key>.` (name lists `….items`). `defaultItems: [{field: value}]` are created,
  published, only when the list is first synced. Placeholder defaults must be neutral
  public sentences (no brackets/TODO).
- Every page module uses the same four keys: `<page>.meta.title`, `<page>.meta.description`,
  `<page>.hero.title`, `<page>.hero.intro` (`pageBasics()` in `pages/_page.js`).

### Audit — `audit(reqOrNull, {action, entityType, entityId, before, after, reason, actorLabel, actorUserId}, trx)`
Async. Insert-only (srca_app cannot UPDATE or DELETE `audit_log`). `actorUserId` overrides
`req.user` (e.g. sign-in, before `req.user` exists); credential-named keys in `before` /
`after` are masked. `hashIp(ip)` (same file) is the one salted hash for every `ip_hash`
column (inquiries). Actions are dotted: `auth.login_success`, `content.publish`, `pin.publish`,
`report.approve`, `consent.withdraw`, `crm.export_csv`, `user.role_grant`,
`settings.update`, `data.update`. Never put secrets in `before`/`after`.

### Settings — `getSetting(key)`, `getSettings()`, `setSetting(key, value, user, {req, trx})`, `setSettings(patch, user, {req, trx})` (all async)
Typed and range-checked by `SETTING_SCHEMAS` (bad value → ZodError 400; nothing written);
cached 10 s per instance; each changed key audits `settings.update`.
Keys (§9.13): `show_example_data, require_publish_approval, staff_time_zone, business_days
([1..5], ISO weekday), inquiry_response_business_days, auto_reply_enabled,
require_mfa_for_field, field_photo_max_px, field_photo_quality, field_wifi_only_default,
field_upcoming_days, online_giving_link, notification_email`. Unknown keys throw.

### Email — `sendEmail({ to, templateKey, data, related })` (`src/services/email.js`)
Never throws into the request: returns `{ id, status: 'logged'|'sent'|'failed', … }` and
writes `email_log`. Subject and body are CMS keys `emails.<templateKey>.subject` / `.body`
(live versions only; `src/content/pages/emails.js` also exports `templates` with each
template's tokens). `EMAIL_MODE=log` logs instead of sending (full text outside
production only); reserved example domains (`example.org`, `*.test`, …) are never sent to
SES. `renderEmail(templateKey, data, textOverride)` renders a draft for previews.
Templates: §13's nine plus `crm_reply` (the CRM's reply wrapper: `{name}`, `{message}`,
`{sender}`; its starting texts are the blocks `emails.crm_reply.starter_<key>`,
`REPLY_STARTER_TEXTS` / `replyStarterKey` in `src/content/pages/emails.js`). Blocks a
template declares under `emails.<template>.` beyond `subject` and `body` are edited on
that template's Inquiries → Automatic emails screen, below the message. The Monday summary
(§12, brief 2.11): `notify.js` `buildWeeklySummary({now})` → `{date, days, recipients:
[{to, name, counts, data}]}` (no email sent) and `sendWeeklySummary({now})` → `{date,
sent, skipped, failed}`. Each person who chose it gets what their role can act on
(inquiries waiting and the late ones, entries to review, field app help, applications,
overdue check-ins); someone with nothing waiting gets no email. Minimal data (§15):
inquiry number, kind and dates only. One summary per person per Monday, tracked in
`email_log` (`related_type 'weekly_summary'`, `related_id` = the staff date): sent or
logged ones are skipped on a re-run, failed ones retried. Every phrase of its `{summary}`
is a CMS text block, `emails.overdue_digest.*` (`DIGEST_LINES` in
`src/content/pages/emails.js`, with `_one` variants for 1; the building blocks are
`email.js` `digestParts`); the shared-inbox greeting is
`emails.overdue_digest.shared_inbox_greeting`.

### Errors — `src/middleware/errors.js`
`throw new HttpError(status, code, message?, details?)` (or `httpError(...)`). API
responses are always **`{"error":{"code":"snake_case","message":"Plain sentence."}}`**
(+ `details` when useful, e.g. zod `fields`). Page errors render `public/error.ejs`
with CMS text: kind `not_found`, `forbidden` (401/403), `too_many` or `generic`, except
a refused CSRF token (`csrf_failed`), which renders `form_expired` ("This form has
expired") with a button back to the same-site page the form was on. Uncaught errors →
500 with a reference id; details only in the log. Only `HttpError` messages reach
clients: a library error gets the generic text and a code from its type
(`invalid_json` for a body that doesn't parse, `too_large`, `unsupported_type`); a
Postgres refusal of a client value is 400 `invalid_input`; a statement timeout or a full
pool is 503 `unavailable`; an unused method (OPTIONS, TRACE…) is 405
`method_not_allowed` with an `Allow` header. Redirects carry no body (DECISIONS §92).

### Rendering — `res.renderPage(view, locals, { layout })`
Renders `src/views/<view>.ejs`, then `src/views/layouts/<layout>.ejs` with `body` plus
the same locals. `layout`: `'public'` (default), `'admin'`, `'bare'` (no chrome) or
`null` (unwrapped). Returns a promise (`return res.renderPage(...)`). Sets
`Cache-Control: no-cache` (public) or `private, no-store` (signed in).
Locals in every view and layout: `cms`, `editMode`, `user`, `csrfToken`, `flash`,
`title` (pass it), `currentPath`, `requestId`, `asset()`, `jsonForScript()`, `appVersion`.

### Admin shell — `src/admin/{nav,shell}.js`, `src/views/layouts/admin.ejs`
The sidebar is eleven items in the brief's order (Dashboard, Inquiries, Projects,
Website, University board, Team, then a divider, Activity history, Data, Spending &
traffic, Settings, Admin guide). Each is one module, `src/admin/nav/<key>.js`, owned by
its area: `item` (label, `href`, icon, `capabilities` (any one opens it), `aliases`,
`badges`, `guide` topic and `tabs`, each tab with its own capabilities and badge) and
`links` (the address builders every other area calls, `adminLinks.<area>.<builder>()`,
so an address is written once). `src/admin/nav.js` only orders them and answers
`canOpen`, `areaForPath`, `tabsFor` and `adminShellFor(user, path)`. `/admin` is the
Dashboard for every admin-site role. Old addresses answer 301 from
`src/admin/redirects/<key>.js` through `src/routes/admin/_redirects.js`
(`docs/ADMIN_NAVIGATION.md` lists them; `admin-redirects.test.js` fails on a stale link).

`src/admin/shell.js` `adminShellLocals` (mounted on `/admin` before the role guard) gives
the layout `adminShell` and `adminDisplay` (Settings → Display: text size, High contrast
`html.hc`, Reduce motion). `prepareAdminLayout` adds the sidebar and tab count badges
(`src/services/badges.js`, one statement, only what this person can act on, words from
`nav.js` `BADGE_TEXT`) just before an admin view renders; error pages have none.

Every screen draws its title with `partials/admin/page-header` (`title`, `lede` (text or
parts with links and badges), `back: {href, label}` (the chevron link), `actions` (icons
from the sprite, never a typed `+`), `meta`, `tabs`, `help`, `titleId`); it writes
`data-page-header`, so the layout adds no second "Help with this screen". Team, the
board, Activity and Settings call it through `src/views/admin/_header.ejs`. No view writes
`<header class="page-header">` by hand (`admin-shell.test.js` checks these areas). A list
beside its detail uses `.split` (two columns from 80rem; below it the chosen item shows
under the list and an empty "Choose …" panel is hidden) and `public/js/admin/split-panel.js`.

List screens use the shared toolbar (`.toolbar`, `.toolbar__more`, chips from
`src/admin/filters.js filterChips` drawn by `partials/admin/filter-chips.ejs`) and mark
tables that should reflow into labelled cards on narrow screens with `.table--cards` and
a `data-label` on each cell. Publish controls on content editors use
`partials/admin/publish-state.ejs` (Publish changes / Send for approval / Up to date).

`public/js/admin/shell.js` (ES module) exports `adminFetch(url, {method, body, headers})`
(sends `X-CSRF-Token`, JSON or FormData; throws `AdminFetchError` with a plain message),
`csrfToken()`, `plainMessage(code, status)`, `toast(message, {type})` (the status line at
the top of the page: one routine message at a time, cleared after 15 s; an error stays
until closed; DECISIONS §62, §63) and
`confirmAction({title, message, confirmLabel})`. Destructive forms or buttons carry
`data-confirm="Question?"` (+ optional `data-confirm-title`, `data-confirm-label`); the
shared dialog is [Yes, continue][Cancel] and focuses Cancel first. Without JavaScript they submit without asking, so
screens with destructive actions also offer a confirmation page (as Team does).
`public/css/admin.css` classes: `page-header(__title|__back|__lede)`, `admin-section`,
`card`, `panel`, `button(--primary|--danger|--dark|--link|--small)`, `button-row`,
`notice(--warning|--error)`, `table-wrap`, `table`, `field`, `field__label`, `field__help`,
`field__error`, `fieldset`, `check-list`, `check`, `chip`, `seg`, `tabs`, `switch` (on an
`input`), `badge--new|bad|ok|off|needs|waiting|example|dark`, `details-list`, `action-list`,
`empty-state`, `visually-hidden`. Tokens: `--control-line` (secondary button, chip and
segment frames), `--off`/`--off-bg`, `--placeholder`, `--card-pad`, `--chart`. No admin
text below 16 px (DESIGN_SPEC 2.2's recorded exceptions aside).

### Public layout — `src/views/layouts/public.ejs`, `public/css/site.css`
Locals (all optional): `title` (tab title, already read from the CMS), `description`,
`bodyClass` (`site--map` fixes the bar on Home; it floats, translucent, only while
`tour.js` keeps `site--bar-float` on `<body>`, i.e. while the map is under it, and is
solid `--deep` over the light sections and without JavaScript), `styles` and `scripts`
(arrays of paths under `public/`, loaded through `asset()`), `previewPins` (Home in
staff preview: the ribbon reads "Preview — includes drafts", §9.5). Menu and footer labels are
CMS blocks; their links are fixed in the templates (§6.1). Shared classes: `.wrap`,
`.section(--sand|--tight)`, `.page-hero(__title|__intro|__kicker|__pills|__meta)`,
`.surface-dark` / `.surface-light`, `.button(--primary|--on-dark|--large|--external)`,
`.button-row`, `.pill`, `.content-card(__media|__body|__title|__meta|__footer)`,
`.card-grid`, `.form`, `.field(__label|__help|__error)`, `.control`, `.check`, `.fieldset`,
`.notice(--error)`, `.flash`, `.progress`, `.badge--{planned,active,completed,paused,due,
overdue,done,waiting,skipped,upcoming,example}`, `.as-of`, `.sr-only`. The class names
avoid the prototype's (`.card`, `.btn`) so the phase 5 `tour.css` can be ported as is.
Sign-in screens use the `bare` layout (no chrome, same `site.css`) and `.auth*` classes.
Both layouts link `/brand.css` after `site.css` (the Brand screen's accent overrides
`--accent` and `--on-accent`, so colour accents through those two variables only) and the
brand kit's favicons.

### Flash messages
After a form POST: `req.session.flash = { type: 'success'|'error'|'info', message, key? }` then
redirect (303). The next `renderPage` passes it as `flash` and clears it; layouts show it
once in a `role="status"` region. On public pages, `message` must come from the CMS
(`cms.value(key)`) and `key` names that block, so the public and bare layouts mark the
message with `data-cms-key` (§8.1; the content-coverage test fails without it).

### Static assets
Reference with `asset('/css/site.css')` → `/css/site.css?v=<hash>` (cached for a year).
`public/css/**` and `public/js/**` go out brotli quality 11, compressed once per file and
kept in memory (`brotliStatic` in `src/app.js`); everything else goes through
`compression`. ES modules a page reaches through `import` are asked for without `?v=`
and are served `no-cache` (revalidated against their ETag), so a year-cached importer is
never paired with an old module after a deploy; their importer is the versioned
`<script>`. Page speed is checked with `node scripts/perf-3g.mjs <path>` (§16 3G preset;
`docs/PERFORMANCE.md`). The public layout's `preloadFont: false` leaves out the body
font's preload (Home only).
`public/vendor/**`, `public/fonts/**`, `public/brand/**` are always cached for a year,
so never change a file there in place; add a new name. Brand files live under a version
folder (`/brand/v1/…`): when the artwork changes, bump `BRAND_VERSION` in
`scripts/brand-export.mjs` and run `npm run brand:export`. `public/field/**` is `no-cache`
(the service worker caches). Fonts: copy the `@font-face` rules from
`public/fonts/fonts.css` into `site.css` (stable names `figtree-{400,500,600,700}.woff2`,
`instrument-serif-400.woff2`, `instrument-serif-400-italic.woff2`). Vendor:
`/vendor/maplibre-gl/maplibre-gl.{js,css}`, `/vendor/lenis/lenis.min.js` (sets `window.Lenis`).

### Jobs — `src/jobs.js`
`registerJob(name, schedule, fn, { atBoot })`, `runJobNow(name)`, `startJobs()`,
`loadJobs()`, `listJobs()`. Put registrations in `src/jobs/<area>.js` (auto-loaded).
`atBoot: async () => boolean` also runs the job once just after `startJobs()` when it
answers true (not awaited, under the same lock and hold as a scheduled run). Registered
so far: `invites.expire` (hourly; records each sign-up link that ran out unused as
`user.invite_expire`, since a link already stops working at `expires_at`),
`email_log.prune` (weekly; deletes rows older than 180 days), `checkins.generate`
(daily 02:00 staff time; `generateAllCheckins()` in `services/checkins.js`),
`holidays.refresh` (daily 03:00 UTC, and at start-up while `holidays` is empty;
`refreshHolidays()`) and `digest.send` (Mondays 08:00 staff time;
`sendWeeklySummary()` in `services/notify.js`) and `milestones.report_due` (daily 07:00
staff time, `src/jobs/board.js`; `markReportsDue()` in `services/board.js`, which saving
a milestone also calls with `{milestoneIds}`); since the redesign and the final polish also
`digest.retry` (hourly at :30), `notify.entries` (every 15 minutes), `costs.fetch` (daily
06:00 UTC), `deleted.purge` (daily 03:30 UTC), `project_updates.send` (daily 18:00 staff
time), `quarterly_report.sweep` and `quarterly_report.send` (every 5 minutes); the list in
the header of `src/jobs.js` is kept complete. Schedules:
`{every:'day', at:'02:00', tz:'staff'|'UTC'|<zone>}`, `{every:'hour', minute:0}`,
`{every:'minutes', step:15}`, `{every:'week', day:'sun', at:'04:00', tz}`. Each run holds `pg_try_advisory_lock` so
only one instance runs it; jobs must still be idempotent. Jobs never start under
`NODE_ENV=test`: tests call `await loadJobs(); await runJobNow('name')`.
`runJobNow` returns `{ ran: false }` without waiting when the lock is held (a run in
progress, or one that ended under 2 minutes ago), so use it only for "run now" buttons
and tests. **Save-time work** (§12: "when a project or rule is saved, generate its
check-ins at once") calls the job's idempotent service function for that one record
directly rather than `runJobNow`. Check-ins do it inside the save's own transaction,
after locking the project row (`lockProject`), so a plan and its check-ins change
together and the nightly run can't write back dates an edit removed; `ON CONFLICT
(rule_id, due_date) DO NOTHING` makes overlapping with the nightly run harmless.

### Check-ins — `src/services/checkins.js` (§5.2, §9.6, §12)
States and progress are never stored: read `v_checkins` (state, `days_until_due`,
`rule_is_active`, `is_tracked`, `project_status`) and `v_project_progress`. Public
pages read `public_state` / `is_public_tracked` instead: the same rules as if entries
waiting for review (and example entries while `show_example_data` is off) did not
exist, so there is no public 'submitted'; `public_done_by_example` marks a check-in
done only by sample entries (§2.2, §2.3). Field and
to-do lists filter `is_tracked` and `project_status = 'active'`: an inactive rule row
is an earlier version of a rule (kept by an edit) or one taken out of the plan, and its
check-ins due on or before its end_date still count. An edit that changes what
check-ins ask for keeps the past ones on an earlier version; one-time check-ins nobody
sent follow edits. `plannedDueDates(rule, {projectStatus, projectEndDate})` gives the
dates the plan will write; `deleteProjectRule` takes `{removePast}`
(data.manage only). `listCheckins({projectId, states, withinDays})`,
`skipCheckin(id, reason, {req})` / `unskipCheckin` (audited
`checkin.skip` / `checkin.unskip`), `generateForProject(projectId, {trx})`,
`generateAllCheckins()` (the nightly job), `describeRule(rule, catalog)` (the
plain-language sentences), `metricCatalog()`, `defaultMetricIds(entryType, catalog)`,
`requiredMetricIds(rule, catalog)` (entry-type defaults plus the rule's own numbers:
the one definition the field app's live ✓/✗ and the server's 422 share),
`ENTRY_TYPES`, `staffToday()`. Plan edits change only check-ins due after today and
delete upcoming ones no entry covers, so a check-in id held offline can vanish (the
field API then drops the link and keeps the post). Admin JSON: `/api/admin/checkin-rules`.

### Progress — `src/services/progress.js`
`progressFor(projectIds?)` → `Map<projectId, {kind: 'completion'|'on_schedule', pct,
pctWithSubmitted, nextDue, overdueCount, approvedReportCount, lastApprovedVisitDate,
label}>` ("60% complete" / "On schedule 90%"), `projectProgress(id)`,
`overallOnSchedule()` (the "Check-ins on schedule" figure on Projects → Progress; admin Home's until DECISIONS §62). Percentages come from the view only.
Public pages read the view's `public_*` columns instead (see Public results).

### Projects — `src/services/projects.js`
`createProject` (copies the type's template plan, starts a business profile for
job-creation types, writes check-ins), `updateProject`, `assignFieldStaff` /
`unassignFieldStaff` (field users only see assigned projects, §4), the public text via
versions (`saveProjectText`, `publishProjectText`),
`PUBLIC_BOUNDS` and `roundCoord` (§7.12, 2 decimals) for every public location.

### Field sync — `src/routes/api/field.js` (contract in its header), `src/services/{sync,consent,media}.js`
Posts always arrive `pending_review`. A post carries `planAsOf` (the serverTime of
the bootstrap the phone showed); a ticked check-in that existed then but whose rule
changed since keeps its link without the requirement check, so a post saved under the
earlier plan is never refused for good. `currentSnapshot(conn, reportId)` (sync.js)
gives a post's content in the revision-snapshot shape for staff edits (§9.7). The
original post is kept as revision 1 (base 0) before the first applied revision; a
conflict revision has `is_conflict = true` and `version = baseVersion + 1`. Photos
are `media` rows of kind `field_photo` (pending review) whose bytes are in
`media_blobs`; `media.js` validates uploads (magic bytes; no EXIF, XMP or IPTC block
and nothing after the image's end; SHA-256; dimensions) and never selects
`media_blobs`. `consent.js`: `recordConsents`, `assertOwnConsents`,
`linkConsentsToReport`.

### Field entries review — `src/services/reports.js` (§9.7)
`getEntry(id, {consentDetails})` (pass `can(user, 'consent.manage')`: without
it `consents` and `photos[].consents` are `[]` and only `consentCount` is set, with
`consentsHidden: true`); the To review list is `services/review.js listReviewCards`.
`OPEN_CONFLICT_SQL`, `PHOTOS_TO_REVIEW_SQL` and
`WAITING_SQL` are raw conditions on `field_reports as fr`, shared by the queue and
Needs review ("waiting" includes approved entries whose photos arrived after the decision).
`approveEntry(id, {expectedVersion, photoDecisions: {mediaId: 'approve'|'internal'},
checkinChoices: {checkinId: 'this'|'other'}}, {req})`, `sendBack`, `rejectEntry`,
`withdrawEntry` (each `{comment|reason, expectedVersion}`), `staffEdit` (a staff
revision; the original stays version 1), `resolveConflict` (Keep this version),
`setPhotoDecision`, `STATUS_LABELS`. `rejectEntry` / `withdrawEntry` mark an open
phone version as discarded (audit `after.phoneVersionsNotUsed`); `setPhotoDecision` and
`approveEntry` call `fallBackFromMedia` when a public photo is kept internal. A field
photo with any consent linked obeys it whatever `people_in_photo` says (the field API
refuses consents with "no people", 422 `consent_without_people`). Every decision audits
`report.<verb>`. Nobody but
an admin approves their own entry (403 `own_entry`; since the final polish an admin may,
and the audit row gets `after.ownEntry: true`, DECISIONS §106); approving is refused while two versions
wait (409 `conflict_open`) or on a stale form (409 `stale_entry`). Approving a story
entry calls `stories.createStoryFromEntry` in the same transaction. "Keep internal
only" sets `media.review_status = 'rejected'`; `media.keep_internal` stays the field
worker's own choice.

### Needs review (was Approvals) — removed in the 2026-12 redesign

> **Removed** (brief 2.13): Needs review, `src/services/approvals.js` and
> `src/services/approvals/*` are gone; their work is Projects → To review, the
> Dashboard and the sidebar badges (`src/services/badges.js`). The contract below is
> kept as the record of the phase 3 to 7 screens; don't build on it.

`registerApprovalSource(source)`, `loadApprovalSources()`, `sourcesFor(user)`,
`approvalsFor(user, {limit})`, `approvalsWaitingCount(user)`,
`NEEDS`, `STATES`. A source is `{key, label, capability, order, need?: 'reply'|'decide',
typeLabel?, nextAction?, count({user}), list({user, limit}), listHref?, listText?,
emptyText?}`; `list` returns `{id, title, detail?, by?, owner?, state?, nextAction?,
waitingSince, href, badges?}` oldest first, `state` a key of `STATES` (the one wording
for New, Waiting for a reply, Overdue, Sent for approval, Sent back for changes,
Approved). `src/services/approvals/crm-inquiries.js` (5, need 'reply', crm.edit) is the
CRM list's "Not answered yet" filter.
Built in: field entries (order 10; leaves out the signed-in user's own entries, which
they can't approve, and lists approved entries with new photos, badge "New photos to
review", href `…#photos`), stories ready to publish (40);
`src/services/approvals/website-changes.js` (21, "Website changes: projects and
businesses") lists project text and business profiles sent for approval; the website's
own page text and images are a separate section, `website_pages` (20, "Website
changes: page text and images", one row per page, opening `/admin/website/review`),
defined in `src/services/approvals-website.js` and re-exported by
`approvals/website-pages.js`. Map pins (30, "Map pins sent for approval", key `map_pins`)
live in `src/services/approvals-pins.js`, re-exported by `approvals/map-pins.js`; each
row opens `/admin/map?pin=<id>`. The University board's two sections live in
`src/services/approvals-board.js`, re-exported by `approvals/university.js`:
`university_applications` (50, `board.score`, the board's "waiting for you" rule) and
`university_progress_reports` (51, `board.manage`; each row opens
`/admin/board/applications/<id>#milestone-<id>`). Every kind that can be sent for
approval (`approval_requested_at`, on six tables) must be listed in a source, or a
request would wait where Needs review doesn't show it.

### Metric definitions — `src/services/metrics.js` (§9.6 "Numbers we count", admin only)
Screens at `/admin/projects/numbers` (Projects → Set-up → Numbers we count).
`listMetrics`, `getMetric`, `createMetric`, `updateMetricSettings` (changing unit,
value type, currency, aggregation or period clears the approval), `approveMetric` /
`removeMetricApproval` (approval is refused, 422 `needs_definition` with
`details.field`, while the published meaning is empty or the seed's "Needs SRCA
definition", or the counting rule is that placeholder), `saveMetricText` /
`publishMetricText` (refused the same way for an approved number whose draft meaning
or counting rule fails that check) / `restoreMetricText`,
`metricSources(id, {projectId, pillarId})` (the §9.7 "Where does this number come
from?" list: exactly the rows `v_public_metric_entries` counts, or with `pillarId` the
rows of `v_pillar_metric_entries`; route `?projectId=` / `?pillarId=`).

### Public results and figures — `src/routes/public.js`, `src/views/partials/public/data/*`
Every public number comes from a §5.3 view: `v_public_results` (Our impact, the
`/api/public/results` API; one function, `publicResults({pillarId})`, feeds both),
`v_project_results`, `v_pillar_results` (an Our work page's share of a metric with no
pillar; its entries are `v_pillar_metric_entries`), `v_business_figures`, and
`v_project_progress`'s `public_*` columns for every public bar, next due month, last
approved update and the "has an approved entry" gate (`public_progress_pct`,
`public_progress_is_example`, `public_next_due_date`, `public_last_approved_visit_date`,
`public_last_update_is_example`, `public_approved_report_count`): worked out as if
entries waiting for review, and hidden example entries, did not exist (§2.2, §2.3),
whereas §5.3's `on_schedule_pct` counts sent check-ins, which staff and the phone see.
The P5 map uses the same columns. `v_checkins.public_state` is what a public
view of check-ins would read (the project page no longer lists them, DECISIONS §49). `formatFigure(value, {unit, valueType})`
(`src/services/metrics.js`) formats numbers. Partials: `figure` (label, number and "As of"; "How we count this" left the public pages, DECISIONS §49;
and for signed-in staff the "Where does this number come from?" link, from
`res.locals.showSources`), `project-card`, `progress`, `story`, `business-figures`,
`photos`. Shared figure words are CMS keys `impact.results.{as_of, source_link}` (the
"How we count this" words are no longer declared, LC-1; their database rows are kept,
DECISIONS §96). Photos
only through `v_media_public_usable` / `v_project_latest_photo`; stories only through
`stories.listPublicStories()`. "Help with this project" links to
`/contact?project=<project slug>` (P4's inquiry form preselects it).

### Media — `GET /media/:id?size=thumb|full` (`src/routes/media.js`, §11.4)
The only code that reads `media_blobs`. Visitors get a file only while it is in
`v_media_public_usable` (else 404, never 403, even with a matching ETag); admin,
editor and viewer see any file except University board files, which need `board.view`
(viewers get 404); field-only accounts see public files, their own
uploads and their assigned projects' photos. ETag is the SHA-256 (`"<sha>-thumb"` for
thumbnails); public `max-age=300`, staff-only `private, no-store`; PDFs download.

### Consent — `src/services/consent.js` (§9.9)
`withdrawConsent(consentId, {reason, withdrawnOn?}, {user|req})` is the one-transaction
cascade (409 `already_withdrawn`): marks the consent, hides its media, withdraws its
stories (`stories.withdrawStoriesForConsent`), runs `fallBackFromMedia`, audits
`consent.withdraw`. `fallBackFromMedia(trx, mediaIds, {user, req, changeNote})`
republishes every pin, website image, project cover and business photo that used a
picture which can no longer be shown: call it from any change that makes a picture
unusable. Also `mediaUsage(conn, mediaIds)`, `createConsent`, `linkMedia`,
`unlinkMedia`, `getConsent`. Lock order
everywhere: consent row first, then stories.

### Stories and business profiles — `src/services/{stories,businesses}.js`
`listPublicStories({projectId, pillarKey, limit})` is the one rule for which stories
are public (name only when the consent allows it, never a guardian's); publishing a
story refuses text that names its subject without `allows_name`, or names a parent or
guardian at all (422 `name_not_allowed`); `unpublishStory` / `unpublishBusinessProfile`
return `{changed, wasLive}` (a story audits `story.cancel_approval` when it was only
waiting; a business profile has no approval step, LC-4);
`createStoryFromEntry(reportId, {trx, user, req})` (idempotent);
`withdrawStoriesForConsent(trx, consentId, {req, user, reason})` (call after the
consent row is updated). Business figures are
read-only (`businessFigures`, from `v_business_figures`); stage and start date save
directly; name, text and photo are versioned. Admin pages live under the project:
`/admin/projects/:id/{business,stories}`; every project section page gets its header
and tabs from `projectSectionLocals(req, projectId, activeTab)` in
`src/routes/admin/businesses.js` (the one tab list). "Take off the website" and "Cancel
the approval request" are links to `GET …/unpublish`, a confirmation page
(`src/views/admin/businesses/confirm.ejs`, shared by both) that posts to the same address.

### Inquiry form — `src/views/partials/public/inquiry-form.ejs` (§6.3)
A page includes it with `<%- include('../partials/public/inquiry-form') %>`; the preset
type is the page's `inquiryType` local, else `?type=`, else Individual donor (`donor`;
"Other" is not offered). The page's `formMode` local picks 'standard', 'open' (Get
involved: every kind but Other in a drop-down, none chosen), 'donate' (Donate's steps,
with `donateProjects`) or 'contact' (Contact's plain message form, filed as Other; the
server forces that type, DECISIONS §49). Everything else
(choices, the signed render time, `?project=`, answers kept after a refused submit) is
`res.locals.inquiryForm`, set on every public GET by `src/routes/site/inquiries.js`,
which also handles `POST /inquiries` (CSRF → `forms` rate limit → zod → §15 spam rules →
`crm.receiveInquiry` → 303 back to the source page with the thank-you flash).
`services/crm.js`: `receiveInquiry`, `contactSuggestionFor`, `notificationRecipients`,
`greetingName(name)` (the name an email may greet someone with, or null),
`inquiryLookups` / `clearInquiryLookups` (call after editing inquiry types, pillars,
support types or giving ranges), `findPublicProject`, `INQUIRY_FIELD_RULES`.
`services/spam.js`: `SPAM_RULES`, `signRenderTime`, `checkRenderTime`,
`spamCheck({honeypot, timestamp, text, name})` (`name` is optional; a web address in it
is reason `link_in_name`, so pass the applicant's name whenever an email will greet
them), `countLinks`, `spamReasonText` (the University application form reuses them;
a suspected-spam application becomes a spam university inquiry). Suspected spam is
stored with `is_spam` and a reason, gets the same thank-you, and emails nobody.

### Website editing — `src/services/approvals-website.js` (§8.3, §8.5, §8.7)
The one meaning of "a change", "waiting" and "can't publish" for the visual editor,
All text & images, Navigation & footer, Brand and Emails. `editorPages()` (plain page
names → addresses), `pageContent({page, q})`, `getBlock`, `getList`, `saveBlock(key,
input, {req})`, `discardBlock`, `blockVersions`, `restoreBlock`,
`publishSummary(target)` / `publishChanges(target, {req})` (`target` is `{page}` or
`{keys}` → `{published, sentForApproval, count, pages, changes, problems, warnings}`;
any guardrail problem → 422 `cannot_publish` with `details.problems`), `approveChanges`,
`sendBackChanges`, `waitingChanges`, the list functions (`addItem`, `updateItem`,
`reorderItems`, `removeItem`, `restoreItem`, `removedItems`; `reorderItems` refuses a
change to the order of published items without `website.publish` (403 `forbidden`), or
for an editor while approval is required (403 `approval_required`), like `removeItem`),
`describeSource(type, id)`
("This comes from … Edit it there"; `SOURCE_TYPES` knows every `cms.source` type a
public page prints, including the board's `open_problem`, `application` and `milestone`), `knownPaths`, `destinationPages`. Edit mode is
`/{path}?edit=1` in the editor's iframe; `public/js/admin/editor-overlay.js` is
attached from the admin page, so no editor code reaches visitors. JSON:
`/api/admin/content`, `/api/admin/content-lists/:key/items`.

### Media library — `src/services/media.js` (library half), `GET/POST /api/admin/media` (§8.4)
`listLibrary`, `getLibraryItem`, `mediaUses` ("Used on"), `uploadLibraryFile`,
`updateLibraryItem`, `replaceLibraryFile` (same id, new bytes; while "Require approval
before publishing" is on, `liveChangesNeedAdmin(user)` is true for editors, and Replace
of a file with a live use, publishing a document, or changing a published one answers
403 `approval_required`; taking down never waits), `deleteLibraryItem`
(soft; 409 `media_in_use` names each place), and the documents functions behind
Website → Documents. Uploads refuse SVG and any image over 1600 px or carrying
metadata. A screen that chooses a picture uses the picker:
`<button type="button" data-media-picker="#input" data-media-picker-preview="#img">` with
`/js/admin/media-picker.js` loaded, or `openMediaPicker()` from a script; uploads from a
script use `uploadToLibrary(file)` from `/js/admin/resize.js`.

### Brand — `GET /brand.css` (`src/routes/site/brand-css.js`, §6.4)
Serves `:root{--accent;--on-accent}` from the CMS block `global.brand.accent` (60 s
cache, ETag; `?preview=1` shows staff the draft). `public/js/admin/accent.js` exports
`checkAccent` and `public/js/admin/email-tokens.js` exports `findTokenProblems`, each
imported by both the browser and the server so the live check and the refusal agree. The logo is the CMS image `global.brand.logo`;
the name `global.brand.full_name` / `short_name`.

### Map tour modules — `public/js/map/*.js` (§7, Appendix C)
The prototype ported, not rewritten: function bodies are its own lines; every change
is one the porting map lists and is marked `Port:` in the code. Only `tour.js` and the
editor's `pins.js` touch the DOM, so Node tests and the server import the rest.
- `coastline.js` (Field app row): `PATHS`, `proj`, `unproj`, `rings`, `toFC`, `BOUNDS`
  (lat1 −4.9), `KM`, `CX`, `K`, `LON0`, `LAT0`.
- `core.js`: `clamp`, `eio`, `eo`, `back`, `r2`, `WORDS`/`word(n)` (§7.10 spelled-out
  counts); live bindings `W`, `H`, `mobile`, `reduce`, `pins`, `N`, `SEG`, `T`, `HOLD`,
  `OUTRO_P`, changed **only** through `setStage(w, h)`, `setReduce(on)`, `setPins(list)`
  (each clears the flight cache; `clearCache()` too); `buildTimeline`, `storyHeight(vh)`,
  `segAt`, `overview`, `outroFrame`, `frameAt(p, tx, ty, k)`, `stopFrame`, `holdFrame`,
  `zoomPath`, `flight`, `toML`, `evalState(p)`, `snapTarget(p, dir)` (dir ±1 from the
  caller's scroll listener); `clean(id, d)` (the browser's guard; adds `focusName`,
  `photoAlt`, `photoW`/`photoH` (the photo's pixel size, 0 when unknown), `metric`,
  `url`, `isExample`), `placed`, `isPublic`, `byOrder`, and the API adapter
  `fromFeature` / `fromCollection` (§11.1 Feature → `clean()` record; `photoW`/`photoH`
  come from the Feature's `photoWidth`/`photoHeight`);
  `phys`, `mapStyle()`, `MAP_OPTIONS`.
- `art.js`: `esc`, `fill(text, vars)` (CMS `{token}`s), `I`, `PILLARS`, `PINI`,
  `UPDOWN`, `palm`, `scene`, `ART` (the six §7.9 scenes; they need the
  `tour-svg-defs.ejs` partial on the page), `metricText(m, template)`,
  `artHTML(r, size, defer)` (prints width/height from `photoW`/`photoH`, scaled for
  `"thumb"`; `defer` writes `data-src` for the tour's cards, which tour.js swaps in as
  each stop comes near), `exampleBadge(p, label)`, `cardBody(p, tag, idp, n, {seeProject,
  metricLine})`: the one card component for the tour, the Featured list and the
  editor's preview.
- `canvas.js`: `LABELS`, `coastPaths`, `canvasProjection`, `drawCanvasBase`,
  `drawGraticule`, `drawLabels`, `accentRGB` (reads `--accent`), `drawStaticMap(canvas,
  {lon, lat, span})` (project pages, via `public/js/site/static-map.js`).
- `connector.js`: `cardBox(el, a, {mobile, reduce})`, `drawConnector(ctx, {box, px, py,
  a, mobile, reduce, active, hl, rgb})` (§7.8 line, ring and notch, on the overlay canvas).
- `tour.js`: the page. Reads `#pins-data` (the API's FeatureCollection) and
  `#tour-strings` (every visitor-facing word, keyed by CMS key), polls
  `/api/public/map-pins` every 30 s with `If-None-Match` while visible (`?preview=1`
  when `#story[data-preview="1"]`), keeps `site--bar-float` on `<body>` (see Public
  layout), and writes the `srca_motion` cookie (`reduce`|`full`, a year) from the
  "Reduce motion" toggle; the cookie wins over `prefers-reduced-motion`.
- `tour.css` (Home and the pin editor): the prototype's CSS. Its still layout (edit
  mode `.story--static`, and `html:not(.js)`) is one selector list. `.story` is the
  tour's track: don't reuse that class name on Home.

### Map pins — `src/services/pins.js` (§7.10, §9.5, §11.1, §11.3)
Public: `listPublicPins({preview})` (the one §7.10 gate, photo rule and order; preview
adds draft and waiting pins for signed-in staff, every other rule still applies),
`toFeature` / `toFeatureCollection` / `pinFeatureCollection` (the API body and Home's
`#pins-data`; properties add `metric.{valueText,unitText,asOfText}`, `projectSlug` and
`photoWidth`/`photoHeight`), `strongEtag(body)`, `etagMatches(header, etag)`. Home's
Featured list and `pinsData` come from one `listPublicPins` call (`homeData` in
`src/routes/public.js`), which also passes `pinsEtag` (the API's ETag for that body,
printed as `#pins-data[data-etag]`) so the tour's first poll is a 304.
Editor: `listPins` / `getPin` (every status, tour order, the form's fields, `live`,
`problems`, `isPublic`, `metric`), `featurableProjects`, `editorPermissions(user)`
(`canEdit`, `canPublish`, `canApprove`, `sendForApproval`, always false);
`createPin`, `updatePin` (needs `updatedAt`; 409 `stale_update`, also when a move's
`fromLat`/`fromLon` no longer match the project's location; 404 "That pin was removed
elsewhere."), `publishPin` (refuses a chosen photo with no description: 422
`missing_alt`, §8.7), `removePin` (soft), `reorderPins`
(`{id, move}` or `{ids}`), `pinVersions`, `restorePinVersion`. A pin's location **is**
its project's public location: saving a point rounds it (`roundCoord`), refuses it
outside `PUBLIC_BOUNDS` (422 `invalid_location`) and audits `project.update`. Messages
are §9.5's (`MESSAGES`). The JSON API and its error codes are listed in the header of
`src/routes/api/admin/map-pins.js`.

### Pin editor — `/admin/map` (§9.5) — removed in the 2026-12 redesign

> **Removed** (brief 2.13): `/admin/map` and `src/routes/api/admin/map-pins.js` are gone
> (301 to Projects); a project's own location is set on its page. Kept as the record.

Drawn without the admin shell (`layout: null`, `<main id="main">`); its data is one
`#pin-editor-data` element (permissions including `canApprove`, bounds, API addresses,
card words, pins, featurable projects). Stable hooks for tests: `#addPin`, `#f-project`,
`#f-title`, `#f-desc`, `#f-lat`, `#f-lon` (fire `change` to re-frame), `#f-span`,
`#f-status`, `#f-status-note` (the send-back note, or "waiting for an admin"), `#f-save`,
`#toast`, `.arow[data-edit]`, `[data-move]`, `.apin.sel`, `#f-del` / `#f-del-yes`,
`#f-versions`, `[data-vprev]` / `[data-vrestore]`, `#previewTour`, `#f-photo-alt` /
`#f-photo-err` (the upload's description, asked for before the file), `#showPanel` (the
second Escape closes the panel). `/admin/map?pin=<id>` opens that pin; for an admin a
pin waiting for approval shows `#f-review` (`#f-review-h`, `#f-live` beside `#f-sent`,
`#f-approve`, `#f-note`, `#f-sendback`, `#f-review-err`). `public/js/admin/pins.js` also
exports `approvePin`, `sendBack`, `pinFromQuery` and `moved` for Node tests; its `recOf`
sends a point only when the form moved it, with the loaded point as `fromLat`/`fromLon`.
The media picker's `requireDescription: true` (used here) asks for a new upload's
description before its file.

### Business days — `src/services/holidays.js` (§9.4, §12, §14)
The one clock for "waiting too long". Business days are Settings → Business days in
the staff time zone, minus the Solomon Islands public holidays stored in `holidays`
(`HOLIDAY_COUNTRY = 'SB'` since the final polish, DECISIONS §128; never read from the API
during a request). `getBusinessCalendar()` → a calendar with synchronous `dayOf`,
`today(now)`, `isBusinessDay`, `addBusinessDays(day, n)`, `businessDaysBetween(from,
to)` (counts (from, to]: same day 0, Friday → Monday 1), `responseDueDate(submittedAt,
days)`, `isResponseOverdue(submittedAt, days, now)` and `responseOverdueCutoff(days,
now)` → `{lastOverdueDay, submittedBefore}`; async wrappers with the same names take
`{calendar, days, now}` (days default: Settings → Inquiry response limit).
**Overdue** = not spam, `first_staff_response_at` null, and `submitted_at <
(await responseOverdueCutoff()).submittedBefore`: the CRM list's badge and filter, the
record page, the CRM's Replies panel, the exports and the digest all use it.
**Example data on staff screens (§2.3), one rule:** figures that ask for attention
(the CRM's Replies panel and key metric, Needs review's "Also needs attention" line, the
University board's waiting count, Projects → Progress's on-schedule figure, the 08:00
digest; admin Home's cards until DECISIONS §62) leave example rows out while
`show_example_data` is off (SQL `srca_show_example_data() or not is_example`); lists,
record pages and exports keep showing them with their "Example" label, and a count
whose list shows more says how many example rows it left out. A reply is
due by the end of the Nth business day after the staff day it arrived, and overdue from
the next day on, weekends included. `makeCalendar({tz, businessDays, holidays})` for
tests and loops; `startOfDayIn(tz, day)`, `dayIn(tz, instant)`. `refreshHolidays()`
(this year and next from the Nager.Date v4 API, the legacy v3 one as fallback, 5 s
timeout; never throws, never deletes, keeps stored rows on failure; with nothing
stored the calendar counts weekends only), `holidaysMissing()`. The holiday list is
cached 60 s per instance: tests that insert holidays call `clearHolidayCache()`.

### CRM — `src/services/crm.js` staff half (§9.4), screens at `/admin/crm`
Statuses `RECORD_STATUSES` / `STATUS_LABELS` (New → Contacted → In conversation →
Partner/Donor → Closed, one step at a time, Closed from anywhere, a closed record
reopens as New): `nextStatuses(status)`, `changeStatus(id, {status, from}, opts)` (409
when `from` is not the current status). Every write takes `opts = {req}` or `{user}`
and leaves a timeline note (`crm_notes`) and bumps `last_activity_at`; ones that change
what the public sees, remove or send something also audit `crm.<verb>`
(`record_create, record_update, status_change, owner_change, partner_update,
note_update, reply_send, contact_create, contact_update, contact_primary,
contact_delete, contact_move, suggestion_dismiss, inquiry_spam, inquiry_not_spam`).
- List: `crmClock(now?)` (`{now, days, submittedBefore, calendar, today}`, in
  `src/services/crm-model.js`) is what remains of the old record list. The list, its
  filters (`parseRecordFilters`, `applyRecordFilter`, `listRecords`, the owner choices)
  and `listSpam` / `countSpam` were removed with the old CRM screen (DECISIONS §80); the
  Inquiries screens' lists (Messages with its Donor type and Message type dropdowns,
  Contacts with Show archived; DECISIONS §107, §108) are built by
  `src/admin/inquiries-screen.js` and `src/routes/admin/inquiries*.js`. No filter is
  remembered between visits: the old screen's `srca_admin_prefs` cookie was removed with
  the redesign (DECISIONS §80), and the privacy policy lists only the cookies the app sets
  (`tests/api/public-pages.test.js`).
- Record: `getRecord(id)`, `createRecord`, `updateRecordDetails`, `assignOwner` /
  `assignableOwners()` (active admins and editors), `updatePartnerListing` (About →
  Current partners), `addNote`, `editNote` (notes and call notes only),
  `logCallOrMeeting(id, {body, answers: 'all'|'none'|<inquiryId>})` → `{noteId,
  answered}`, `sendReply(id, {contactId, answers, body})` (template `crm_reply`,
  starting texts `replyStarters()`: the published words of the CMS blocks
  `replyStarterKey(key)` = `emails.crm_reply.starter_<key>`, shipped as
  `REPLY_STARTERS`; text still holding `[square brackets]` is refused;
  a failed send records nothing). A call or a reply is the staff response: it sets
  `first_staff_response_at` on the inquiries it answers, and a later one never moves it.
- Contacts: `addContact`, `updateContact`, `makePrimaryContact`, `removeContact` (only
  someone who never sent an inquiry or application), `moveContact(id, contactId,
  {targetRecordId})` (their inquiries follow; an emptied record is removed),
  `keepSeparate` (answers the "Add {name} as another contact on {record}?" suggestion,
  which points at the matching record's latest inquiry, `possible_duplicate_of`, or at a
  record added by hand that has none, `possible_duplicate_record_id`; never both).
  `setInquirySpam(id, inquiryId, spam)`: spam is flagged, never deleted; "not spam" on
  a record only spam made gives it the type's default owner, as the intake would have.
  Deleting a CRM record, contact or inquiry audits which row went, never the person's
  details (`docs/PRIVACY_POLICY.md`).
  `spamReasonForStaff(stored)`: the stored `spam_reason` without its rule key, as staff
  read it (record page, Spam tab, Inquiries export).
- The CRM's Replies panel (was admin Home): `inquiryCounts()` → `{waiting, overdue, examplesLeftOut: {waiting,
  overdue}, days}` (records, as the CRM list counts them; example inquiries only while
  `show_example_data` is on), `responseTimes({days: 30})` (median first response in
  business days and % answered within the limit, same example rule).

### CRM exports — `src/services/csv.js` (§9.4)

> **Moved** (brief 2.9): the downloads are Data → Download a spreadsheet
> (`/admin/data/download/:kind`, `src/routes/admin/data.js`, `src/services/exports.js`);
> `/admin/crm/export/*` answers 301. The rules below (MFA re-check, audit, CSV writer)
> still hold for them.

`GET /admin/crm/export/{records|contacts|inquiries}?<list filter>` is the confirmation
page (row count, the filter in words; Team's `admin/team/confirm` view); `POST` on the
same address streams the file. Both `requireCan('crm.export')` (admin) and
`requireRecentMfa(15)`; the download writes `crm.export_csv` (filter and row count)
before the first byte, and reads count and rows in one read-only REPEATABLE READ
snapshot. The filter travels only in the address: the CRM list links its buttons with
`recordFilterParams` of the effective (remembered) filter. `csv.js`: `neutralizeFormula`
(a text cell starting `= + - @`, tab or CR gets a leading `'`), `csvCell`, `csvRow`,
`csvChunks`, `toCsv`, `csvFilename`, `sendCsv(res, {filename, columns, rows})` (UTF-8
BOM, CRLF, RFC 4180 quoting, `Cache-Control: private, no-store`), `cursorRows(trx,
query)` (a server-side cursor, 500 rows a fetch).

### Data screen — `/admin/data`, `/api/admin/data/:table` (§9.14, admin only)
`src/admin/tables.js` describes every table and column (plain labels, input types,
CHECK limits and choices, references, read-only, fixed and secret columns, and each
action as offered or a written reason). **Add a descriptor in the same change as any
`db/schema.sql` table or column**: `data-screen.test.js` compares it with the database.
Writes go through `src/services/data.js` `HOOKS`, keyed by table name: a table with a
main-screen service writes through it (route a new table to its service there);
publishable records and `*_versions` save a new draft through the kind's own save
(`projects.saveProjectText`, `businesses.saveBusinessText`, `metrics.saveMetricText`,
`stories.saveStoryText`, `pins.updatePin`, `approvals-website.saveBlock`; never
publish); other tables are written directly with their audit row. A hook may add
`update.check` (refusals known before anything is written) and `previewDelete`
(`{ blockers }` or `{ refusal }` for the confirmation page; a blocker may be `{ text,
href }`, one place in words, as `media` lists each place still showing a picture,
DECISIONS §163). A column that points at `media` shows the picture beside its link
(`cells[].preview`, `fields[].preview`; Photos and files has `rows[].preview`), served
by `/media/:id` under its own rules. A change refused part-way
audits what was written (`data.update`, `after.partial: true`) and says so; a create
whose text is refused after a service made the record returns 201 with `warning`. Every
write also audits `data.create|update|delete`. Deletes are soft where the main screen's are;
a hard delete is refused (409 `in_use`) while rows refer to it, following ON DELETE
CASCADE chains, and the refusal names them. Changes to sign-in tables need a sign-in
code from the last 15 minutes. The JSON API's shapes and errors are in the header of
`src/routes/api/admin/data.js`. Exceptions (405 `not_offered` with the reason):
`audit_log` read-only, `session` and `media_blobs` hidden, secret columns never selected;
field entries and the check-ins they cover are not added here (field app only);
inquiries are never deleted, and their `submitted_at` is fixed once added (reply times
count from it); CRM timeline entries other than written notes are kept; a business
profile that was public is taken off the website, not deleted.

### University board — `src/services/board.js` (staff), `src/services/portal.js` (public) (§9.10)
Applicants are not users: the only key to an application is its portal link,
`/get-involved/universities/my/:token`. **Portal** (`portal.js`): `issueToken(applicationId,
{trx})` → `{token, url, path, expiresAt}` (32 random bytes base64url; only the SHA-256 is
stored in `applications.access_token_hash`; 90 days; replaces the previous link, so
every email that carries a link calls it and the earlier link stops working; never log a
token), `findByToken(token)` → `{state: 'valid'|'expired'|'unknown', applicationId}` (the
portal answers anything but valid with one 410 page), `hashToken`, `portalPath`,
`portalUrl`; `publicBoard()` / `listOpenProblems()` / `listFundedTeams()` /
`getPublicProblem(slug)` (accepting = status open and now between the open and close
instants; funded teams only when published, with no amounts); `submitApplication(input,
{proposal, spamReason, ipHash, req})` (one transaction: matches or creates the CRM record
and lead contact by email under the intake's `srca.crm.intake:<email>` lock, stores the
PDF, inserts the application, a CRM note and the audit row `applicant #<id>`; emails
`applicant_confirmation` after commit; spam becomes a spam university inquiry with no
file kept); `loadPortal(id)`, `canReport(appStatus, milestoneStatus, reportStatus)` (the
one rule for the page and the POST), `submitProgressReport`, `requestNewLink({token,
email})` → `{count, deliver()}` (the route answers identically whatever matched, then
delivers; without the application's current link it leaves alone any link issued in
the last 24 hours, so someone who only knows the address can't keep replacing it).
`canReport` allows a `report_due` milestone only (a first report, or the re-send after
Request changes, which puts the milestone back to `report_due`). A re-sent report's
new files replace the old ones, which keep their `progress_report_files` rows but are
soft-deleted, so code reading a report's current files filters `media.deleted_at is
null`. A new applicant email under a university name already in the CRM gets a new
record plus a `system` note with the §9.4 same-name suggestion (the form matches by
email only). Board files are `keep_internal` media with review status `pending`
(proposal PDF `document`, report files `document` / `site_image`): that pair is what
marks them (`services/media.js` `BOARD_FILE_SQL` / `isBoardFile(conn, id)`, which also
count a link row), so they stay board files after their application or report is
deleted. They are kept out of the media library and the Accountability document
picker and served by `/media/:id` only to `board.view` (viewers get 404); store any
new board file the same way. Deleting an application, milestone or progress report on
the Data screen soft-deletes its files in the same transaction.
**Staff** (`board.js`; routes check `board.view` / `board.score` / `board.manage`, and
every write checks again): problems and criteria (`createProblem`, `updateProblem`,
`addCriterion`, `updateCriterion`, `moveCriterion`, `removeCriterion`; a problem opens
only with a criterion; dates are staff-time days), `listApplications(filters, {user})`,
`getApplication(id, {user})`, `applicationsForRecord(recordId)` (the CRM record page's
list, shown to `board.view` only), `saveReview` (draft or submit; submit needs every
criterion and a recommendation), `setConflictOfInterest` (removes that reviewer's scores;
schema triggers refuse scores with a conflict too), `decideApplication` (admin, once, not
by an admin with a conflict), `setPublished`, `linkProject`,
`createProjectForApplication`, `completeApplication`, milestones (`addMilestone`,
`updateMilestone`, `cancelMilestone`, `releaseFunds`; order planned → report_due →
report_submitted → approved → funds_released, or cancelled), `reviewProgressReport`
(accept approves the milestone; changes needs a comment and sends it back to
report_due), `markReportsDue({milestoneIds})`, `boardTotals()` (committed vs released).
One weighted score, `weightedScores(conn)` / `weightedScoresFor(ids)`: per review
Σ(weight × score ÷ max) ÷ Σ weight over submitted, conflict-free reviews, averaged,
as a percentage; computed on read, never stored. One "waiting for you" rule,
`waitingCondition(user)` → `{sql, bindings}` on `applications as a` (admins: every
undecided one; editors: undecided ones they have not submitted or declared a conflict
on), shared by the list filter, Approvals and `waitingCounts(user)` (the top of University board → Applications, admin Home's card until DECISIONS §62;
`{applications, examplesLeftOut, progressReports}`). Emails to a team go through one
helper that issues a fresh link (messages sent together share it); the words filling
`{decision}` / `{result}` are the CMS blocks `emails.applicant_decision.word_{approved,
declined}` and `emails.progress_report_reviewed.word_{accepted,changes}`. Every change
audits `board.*`; the decision also writes a `system` note on the team's CRM record.

## 5. How to add…

- **An admin area:** create `src/routes/admin/<area>.js` that default-exports a
  `Router` with paths relative to `/admin` (`router.get('/inquiries', requireCan('crm.view'), …)`).
  Views in `src/views/admin/<area>/…`, rendered with `{ layout: 'admin' }`. No app.js edit.
- **An admin JSON API:** create `src/routes/api/admin/<area>.js`, default-export a
  `Router` declaring full sub-paths (`router.get('/map-pins', requireCan(...), …)`).
  Already behind an admin-site role; add `requireCan` per route.
- **A public route family** (forms, portal…): create `src/routes/site/<name>.js`
  (default-export a `Router` with full paths). Plain pages go in `src/routes/public.js`.
- **A registry key or list:** add it to your area's `src/content/pages/<area>.js`.
- **A test:** `tests/api/<area>.test.js`:
  ```js
  import { test } from 'node:test';
  import assert from 'node:assert/strict';
  import { createTestApp } from '../helpers/app.js';
  const { request, agent, db } = await createTestApp(); // own database, dropped afterwards
  test('…', async () => { const res = await request.get('/api/health').expect(200); });
  ```
  Never import `src/` modules statically in a test file (config must load after the
  test database is chosen); use `await import(...)` after `createTestApp()`.
  Sign-in helpers live in `tests/helpers/auth.js`: `createUser`, `signIn(agent, user)`
  (the real /login → /mfa flow), `getCsrfToken`, `freshTotp` (await it for any code
  that must be accepted: the server spends each code once), `totp` (wrong or unchecked
  codes only), `signOut`, and
  `signedInCookie(roles)` (a ready session cookie, for tests about what a role sees).
- **An end-to-end test:** `tests/e2e/<area>.spec.js` (Playwright, "Pixel 7" by default;
  set a desktop viewport with `test.use`, or name a desktop-only file `*.desktop.spec.js`).
  `npm run test:e2e` builds its own database (`srca_e2e_<pid>_<random>`, dropped
  afterwards; `E2E_KEEP_DB=1` keeps it) and starts `node server.js` on a free port in
  20000-29999 (override with `E2E_DB_NAME=srca_e2e_…` / `E2E_PORT`); the server log is
  `test-results/<db>/server.log` (each run's traces and screenshots are in
  `test-results/<db>/` too). Sign in through the real pages with
  `signIn(page, 'admin'|'editor'|'field')` from `tests/e2e/helpers/auth.js` (accounts
  `e2e-<role>@example.org`, made by global setup; the field account is assigned to every
  example project); read the database with `query()` from `tests/e2e/helpers/db.js`
  (read-only); field-app helpers are in `tests/e2e/helpers/field.js`;
  `helpers/cut-proxy.js` cuts a connection partway through a request (offline spec).
  Staff screens: `helpers/admin.js` (`staffSession`, `createProject`, `addToFieldTeam`,
  `addCheckin`, `approveEntry`, `withdrawConsent`); public data cards:
  `helpers/site.js` (`projectCard`, `readProgress`, `readFigure`, `siteDay`,
  `addDays`); one online post: `helpers/field-post.js` (`addPhoto`, `postAndSend`).
  Every public page: `helpers/site-pages.js` (`publicRoutes`, `discoverPages`,
  `pageLinks`; the API tests use it too, passing the app's modules in); the owner's
  own content filled in (contact person, board member, partner, report):
  `helpers/owner-content.js` (`fillOwnerContent`). The Home tour: `helpers/tour.js`
  (`openTour`, `tourModel`, `readTour`, `settle`, `wheelScale`, `aimAtMap`,
  `scrollGesture`, `expectStop`, `expectOutro`, `expectNumbersMatch`,
  `expectConnector`, `measureConnector`, `fill`, `countWord`, `railPlace`, `yAt`, `pIn`).
  `tour.spec.js` takes about 4 minutes.
  Global setup also creates `field2` (`e2e-field2@example.org`, on no project) for
  specs that set up their own project; `field` must keep exactly the example
  projects (the offline spec counts them). Extra staff accounts:
  `helpers/accounts.js` `addAccount(key, {roles, displayName})` creates an
  MFA-enrolled account usable with `signIn(page, key)` / `staffSession(browser, key)`.
  Emails: `helpers/email.js` `loggedEmail({templateKey, relatedType, relatedId})` →
  `{row, text}` (the `email_log` row plus the text the run's server logged, which needs
  `EMAIL_MODE=log` outside production, as `helpers/server.js` starts it) and
  `portalPathIn(text)`. `university.spec.js` (application → scoring → decision →
  progress report) takes about 20 s.
- **A job:** `src/jobs/<area>.js` calling `registerJob(...)`.
- **A table or column:** `db/schema.sql`, its descriptor in `src/admin/tables.js`, and,
  when a main screen writes it through a service, a `HOOKS` entry in
  `src/services/data.js` (the Data screen then uses that service too).
- **A sidebar count:** a `BADGE_SOURCES` entry in `src/services/badges.js` (capability and
  one SQL expression), its words in `nav.js` `BADGE_TEXT`, and `badges: [key]` on the
  area's or tab's item in `src/admin/nav/<area>.js`.

## 6. Running things without stepping on each other

- **Your own database:** `DB_NAME=srca_<your_label> npm run db:reset` then
  `DB_NAME=srca_<your_label> npm run seed:demo`. Never reset the database named `srca`.
  Database names must match `srca` or `srca_<lowercase…>`.
- **Your own port** between 20000 and 29999: `PORT=2xxxx DB_NAME=srca_<label> npm run dev`.
  Stop every server you start.
- **Tests** create and drop their own databases (`srca_test_<pid>_<random>`); they
  never touch yours. Abandoned ones from crashed runs are swept automatically.
- Postgres is the `srca-pg` container at `localhost:55433`. Never use port 5432.
- Only the scaffold runs `npm install`; ask for new dependencies in your report.
- Scratch files: `.scratch/<your label>/` (gitignored).

## 7. Naming

- Files: lower camelCase `.js` in `src/` (`wellKnown.js`), kebab-case for scripts and
  public assets (`brand-export.mjs`, `site.css`). Area router files are named after the
  URL area (`inquiries.js`).
- Database: snake_case. JS: camelCase; convert at the service boundary.
- API JSON: camelCase keys. Error codes: snake_case. Audit actions: `area.verb`.
- URLs: lower-case, hyphenated (`/get-involved/donate`), nouns for resources.
- CSS classes: BEM-ish `block__element--modifier`.

## Field app test hooks

The field app (`/field/`, §10; redesigned 2026-12 after `field-app-prototype.html`) is
vanilla ES modules over IndexedDB. Tests drive it through these `data-testid` hooks and
attributes; they are stable, so change them only with this list. Every visible word comes
from `public/field/strings.json` (English and draft Pijin), so prefer test ids over text.
`tests/e2e/helpers/field.js` (`openFieldApp`, `openMenuItem`, `goHome`, `openProject`,
`openForm`, `currentScreen`, `readStore`, `outboxCounts`, `waitForSyncIdle`,
`signOutFromMenu`, `slowNetwork`) and `tests/e2e/helpers/field-post.js` (`addPhoto`,
`fillIndicator`, `fillRequired`, `fillNotes`, `postAndSend`) wrap the common steps.

**Ready signals and preferences.** `html[data-field-ready="1"]` once the first screen is
drawn; `html[data-sw-ready="1"]` once the service worker is active, which means the app
shell is precached and a reload works offline. Wait for both before
`context.setOffline(true)`. `<html>` also carries the person's settings: `data-lang`
(`en` | `pis`) and the classes `hc` (high contrast), `fs-s` / `fs-l` (small / large text).

**Routes** (hash): `#projects` (the home), `#p/{id}` (a project), `#p/{id}/map` (full-screen
map; `#project/{id}/map` still opens it), `#p/{id}/entry`, `#p/{id}/entry/c/{checkinId}`
(an Entry for that check-in), `#p/{id}/photos`, `#p/{id}/story`, `#e/{entryId}` (one entry),
`#e/{entryId}/fix` (fixing a sent-back entry), `#todo`, `#mine`, `#settings`, `#contact`.
Each route has one `screen-{name}` section (`screen-projects`, `screen-project`,
`screen-map`, `screen-entry`, `screen-photos`, `screen-story`, `screen-detail`,
`screen-todo`, `screen-mine`, `screen-settings`, `screen-contact`), plus `screen-gate`
(not signed in on this phone; `gate-message`, `gate-sign-in`). Hidden screens keep their
old DOM, so scope selectors (`#screen-project [data-testid=…]`) or use `currentScreen(page)`.

**Top bar, menu and status.** `title`, `back` (hidden on the home), `sync-now` (the sync
button), `sync-badge` (anything unsent; `data-count`, hidden at 0), `menu-open`,
`menu-dot` (something needs you: a To do row that is sent back, late or due today, an
item the server refused, or a signed-out phone). The menu is the `menu` dialog: `menu-name`, `menu-email`, `menu-close`,
`menu-home`, `menu-todo`, `menu-mine`, `menu-settings`, `menu-contact` (the current one has
`aria-current="page"`), `menu-todo-count`, `menu-mine-count`, `sign-out`. `update-ready`
(a new version is waiting), `toast` (class `is-shown` while a message shows; after Send it
reads "Saved. It sends when there is signal." even online). `sync-banner` has
`data-state`: `none`, `offline`, `retrying`, `wifi`, `signed-out`, `forbidden`, `error`,
`storage-low`, `storage-full`; its parts are `sync-banner-text` and `sync-banner-action`.

**Projects (home).** `project-search`, `projects-found`, `projects-none`, `project-row`
(`data-project-id`) with `project-tag` (`data-kind`) and `project-flag` (one of your
entries there was sent back).

**A project.** `project-location` with `project-map` (the small map), `gallery`
(`gallery-photo`, or `gallery-empty`), `project-entries` (or `no-entries`) of `entry-card`
rows (`data-entry-id`, `data-status` = `waiting` | `sentBack` | `approved` | `notUsed` |
`onPhone` | `error`) with `entry-status`, `entry-number`, `entry-why` (the reviewer's
reason), `fix` and `entry-open`. `add-entry` (the + button) opens the `add-sheet` dialog:
`choose-entry`, `choose-story` (in that order; `choose-photos` went with the Photos form
in field app 2.2.0, DECISIONS §126), `add-close`. Full-screen map:
`map-screen-map`, `map-address`, `map-coords`, `map-copy`, `map-directions`, or
`map-not-set` when the project has no exact spot.

**Entry and Story forms** (the Photos form was removed in 2.2.0; old `#p/:id/photos`
addresses open the Entry form). **The service worker's import graph stays as 2.1 had it**
(`sw.js` → `sync.js` → `idb.js`, `version.js`): a new module imported by `sync.js` stopped
Chromium starting the updated worker, so no phone could update. Page-only modules may be
added (in `SHELL` and the `modulepreload` list); `sync.js` must not import new ones
(DECISIONS §126). `form-for` (the project it is for),
`form-why` (while fixing: the reviewer's reason), `form-problems` (filled when Send is
refused), `visit-date`, `indicator` rows (`data-metric-id`, `data-required` = `1` | `0`)
with `indicator-input`, `indicator-less`, `indicator-more`; `notes`, `story-who`,
`story-text`; photos: `add-photo`, `draft-photos` of `draft-photo` (and, while fixing,
`existing-photo-item` with its `existing-photo` and, unless staff approved it,
`remove-existing-photo`), `remove-photo`. `send`, and `delete-draft` (asks `delete-confirm`). Photos
come in through two tiles (2.2.0, DECISIONS §126): **Take photo**, the file input
`photo-camera` (`capture="environment"`), and **Choose photos**, the hidden file inputs
`photo-input` (several) and `photo-input-one` (Story and Contact us):
`addPhoto(page, file)` (`tests/e2e/helpers/field-post.js`) sets them.

**One entry (`#e/{id}`).** `detail-project`, `detail-status`, `detail-why`, `detail-fix`,
`detail-number`, `detail-photo` (opens the `photo-viewer` dialog; `viewer-close`),
`detail-note`.

**To do, Your entries, Settings, Contact us.** `todo-list` of `todo-row` links
(`data-kind` = `fix` | `late` | `soon`, `data-project-id`) with `todo-when`, or
`todo-empty`. Field app 2.2.4 (DECISIONS §162): a project's Check-ins list
`project-next` (heading `project-checkins-h`) holds every open date as
`project-next-row` (`data-kind` = `late` | `soon` | `later`, `data-checkin-id`); the Add
entry sheet's `add-extra-hint` and a form for no check-in's `form-extra` say an extra
entry has nothing required. Your entries (2.2.0, DECISIONS §126): three `mine-group` sections
(`data-group` = `fix` | `waiting` | `approved`, `data-count`), each with its
`mine-group-toggle` (`aria-expanded`; absent on an empty group, which is only its bar) and
`mine-group-list`, and the group's count `mine-count` in its bar; the filter `mine-filter` is
gone. Settings: `settings-profile`, radios
`text-size-small` / `text-size-normal` / `text-size-large`, `high-contrast`, `lang-en` /
`lang-pis` (`pijin-draft-note` while the Pijin words are a draft), `wifi-only` (checkbox,
`role=switch`; only where the browser reports `navigator.connection.type`, otherwise the
note `wifi-unknown`, as in desktop Chromium and so in the e2e runs), `install`. Contact us: `contact-name`, `contact-email`, `contact-phone`,
`contact-message`, `contact-add-picture`, `contact-picture`, `contact-remove-picture`,
`contact-send`; messages the server refused are listed in `contact-failed` as
`contact-failed-item` (`data-help-id`) with `contact-retry` (Send again: a new copy with a
new id) and `contact-delete` (asks `contact-delete-confirm`).

**Questions** use one dialog, `#confirm`, whose `data-testid` names the question:
`signout-confirm` (unsent entries), `wifi-confirm` ("Send N photos (size) using mobile
data?"), `delete-confirm`, `contact-delete-confirm`; answer with `confirm-yes` /
`confirm-no`. The destructive ones (`signout-confirm`, `delete-confirm`,
`contact-delete-confirm`) give `confirm-yes` the class `btn--danger`.

**IndexedDB** `srca-field` stores: `meta`, `projects`, `entries` (the server's entries from
the bootstrap), `outbox_reports`, `outbox_photos`, `outbox_consents`, `outbox_help`
(Contact us messages), `history`, `drafts`. "The outbox is empty" means the four outbox
stores count 0 (`outboxCounts(page)` reads them; an entry moves to `history` once its
report and every photo are confirmed). Read others with `readStore(page, store)`.

**Things that trip tests up.**
- Don't edit a spec file while a run is using it: Playwright copies the spec's source
  into each trace when a context closes, and a size change fails the test with "file
  data stream has unexpected number of bytes".
- While the network is cut, Chromium logs `Failed to load resource: net::ERR_INTERNET_DISCONNECTED`
  for the sync engine's own requests. That is expected; filter it out of console-error checks.
- After `page.reload()` under `context.setOffline(true)`, `navigator.onLine` can read true,
  so the banner may say `retrying` rather than `offline`. Both keep everything on the phone.
- With 2000 ms latency every request takes 2-4 s, and reports go before photos (§10.7),
  so ten posts take about 45 s before "photo 1 of N" appears. Poll the outbox counts
  rather than waiting on the short-lived `done` banner.
- Sign-in codes are single-use per 30 s step: use `freshTotp` from `tests/helpers/auth.js`.
- With a profile on the phone and `navigator.onLine` true, the app asks
  `/api/auth/session` (5 s limit) before drawing anything, so a different person who
  signed in never sees the previous one's data (§10.10). A route that hangs that
  endpoint delays `data-field-ready` by up to 5 s; a cut connection fails it at once.
- A GPS fix older than 60 s (the `maximumAge`) is never shown or posted as `captured`:
  opening a project and Post both ask again, and a post saved meanwhile goes `skipped`
  until a fix arrives while it is still on the phone.
- Any change to a precached file (anything in `public/field/`, or `/js/map/coastline.js`)
  needs `APP_VERSION` in `public/field/version.js` bumped, or phones keep the old shell.
- Network emulation: the DevTools session that switched emulation on first (Playwright's
  own, after `context.setOffline`) keeps control of requests while `navigator.onLine`
  follows the latest call, so throttle with `slowNetwork(context, page)` and its
  `takeOver()` (`tests/e2e/helpers/field.js`). Going offline does not fail a request
  already in flight, and `route.abort()` fails one before any of it leaves the page, so
  the offline spec cuts an upload partway through with `helpers/cut-proxy.js`: the cut
  upload then fails with `net::ERR_CONNECTION_RESET` (or a similar `net::ERR_`), not
  `ERR_INTERNET_DISCONNECTED`, so console-error filters match `net::ERR_` as a whole.
  Granting only `permissions: ['geolocation']` makes Chromium refuse Background Sync, so
  the service worker never syncs in such a spec (every byte goes over the page's
  throttled connection).
