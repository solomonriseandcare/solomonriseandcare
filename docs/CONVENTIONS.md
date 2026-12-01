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
| Foundation (scaffold) | `package.json`, lockfile, `server.js`, `Procfile`, `.env*`, `.gitignore`, `src/app.js`, `src/config.js`, `src/db.js`, `src/logger.js`, `src/jobs.js`, `src/middleware/{errors,https}.js`, `src/routes/health.js`, `src/routes/api/admin.js` (the auto-loader only), `scripts/{db-reset,vendor,zip,smoke}.mjs`, `scripts/lib/*`, `tests/helpers/{testDb,app}.js`, `tests/api/health.test.js`, `public/vendor/**`, `public/fonts/**`, this file |
| Database | `db/*.sql`, `db/erd.md`, `db/normalization.md` |
| Auth & security | `src/middleware/{auth,csrf,rateLimits}.js`, `src/services/{audit,users}.js`, `src/routes/auth.js`, `src/views/public/auth/*`, `src/content/pages/auth.js`, `src/data/common-passwords.txt`, `src/jobs/auth.js`, `scripts/create-admin.mjs`, `tests/helpers/auth.js` |
| Roles | `src/middleware/roles.js` (change only with §4) |
| CMS | `src/services/{cms,versions,media}.js`, `src/middleware/cmsLocals.js`, `src/content/registry.js`, `src/content/pages/*.js` except `global.js`, `auth.js` and `emails.js` (so `_page.js`, `errors.js`, `forms.js` and the page modules) |
| Settings | `src/services/settings.js` |
| Public site | `src/routes/public.js`, `src/routes/site/*.js`, `src/routes/api/public.js` (STUB: results API in P3, map pins in P5), `src/views/layouts/{public,bare}.ejs`, `src/views/public/*.ejs` (including `error.ejs`), `src/views/partials/public/*`, `public/css/site.css`, `public/js/site/*`, `src/content/pages/global.js`, `src/data/countries.js` (the inquiry-form country and state lists) |
| Admin | `src/views/layouts/admin.ejs`, `src/routes/admin/*.js` except `team.js` and `account.js`, `src/routes/api/admin/*.js`, `src/views/admin/*` except `team/` and `account/`, `src/views/partials/admin/*`, `public/css/admin.css`, `public/js/admin/*` except `team.js`, `docs/ADMIN_GUIDE.md` |
| Team & email | `src/routes/admin/{team,account}.js`, `src/views/admin/{team,account}/*`, `public/js/admin/team.js`, `src/services/email.js`, `src/jobs/email.js`, `src/views/email/*`, `src/content/pages/emails.js` |
| Field app | `src/routes/api/field.js` (STUB), `public/field/*` |
| Media serving | `src/routes/media.js` (STUB) |
| Deploy | `src/routes/wellKnown.js` (STUB), `.platform/`, `.ebextensions/`, `infra/`, `certs/` |
| Tests | each area owns `tests/api/<area>.test.js` and `tests/e2e/<area>.spec.js`; `playwright.config.js` and `tests/helpers/*` are shared (change them with care) |

`README.md` and `docs/DECISIONS.md` are written by the phase gate only: return your
decisions in your report instead.

## 3. Request pipeline (`src/app.js`)

`createApp()` is **async** (it discovers routers on disk) and does not listen:
`const app = await createApp()`. Order: request id → `renderPage` → pino-http → trust
proxy (2 hops: the ALB, then Beanstalk's nginx; see the app.js comment) → HTTPS
fallback → helmet (the §15 CSP plus `frame-src 'self'` for the §8.3 editor iframe) →
compression → static `public/` → body parsers (urlencoded 64 kB, `extended:false`; JSON 256 kB) →
`GET /api/health` → session → `loadUser` → `csrf` → `cmsLocals` → routes → 404 → error handler.
Under `/admin`, `adminShellLocals` (sidebar data) runs before the role guard, so every
admin page, including the guard's own 403 and area files that sort before `areas.js`,
gets the full shell.

Mount points:

| Router | Mounted at |
|---|---|
| `routes/health.js` | `/api/health` (`/` before sessions, `/deep` after) |
| `routes/wellKnown.js`, `routes/auth.js`, `routes/media.js` | `/` (declare full paths) |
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

### Logger — `req.log` in requests, `import logger from '../logger.js'` elsewhere
Never log passwords, tokens, session ids, email bodies or beneficiary data.

### Auth — `src/middleware/auth.js`
| Export | Behaviour |
|---|---|
| `loadUser` | sets `req.user` and `res.locals.user`: `null` or `{ id, email, displayName, roles: string[], mfaEnabled }`; read from the database on every request, so a disabled account or a role change applies on the next click |
| `requireAuth` | not signed in → pages `303 /login?next=<url>`, `/api` → `401 {"error":{"code":"unauthenticated"}}` |
| `requireRole(...roles)` | as above; signed in without a role → 403 (page via error handler, or JSON `forbidden`) |
| `requireCan(capability)` | same, using `can()` from roles.js. **Prefer this in routes.** |
| `requireFieldClient` | needs header `X-SRCA-Client: field`, else JSON 400 `field_client_required` |
| `requireRecentMfa(minutes=15)` | MFA re-check (CSV export, role change, MFA reset): pages → `303 /mfa?next=<url>` (for a POST, `next` is the same-origin Referer page); API → 403 `mfa_required` |

Session lifetime: cookie `srca.sid`, rolling. `applySessionLifetime(req, user)` (this
file) sets 30 days (`FIELD_SESSION_MS`) for field-only accounts and 12 h
(`STAFF_SESSION_MS`) otherwise, at sign-in and on every request, so a role change takes
effect on the next click. Sign-in stores `req.session.userId` and `mfaAt`; `loadUser`
ends a session without `mfaAt` whose account now needs MFA (field MFA switched back on,
or an admin-site role given).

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
refused (409 `last_admin`). Lockout: `startAttempt` / `refundAttempt` / `failAttempt` /
`refusedAttempt` / `clearFailures` (a try is counted before it is checked, so parallel
guesses can't overrun the 5-try limit). Sign-in codes are single-use (RFC 6238 §5.2):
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
audit.view, settings.manage`. Data-level rules (assigned projects, no self-approval,
conflicts of interest) are checked in services, not here.

### CSRF — `src/middleware/csrf.js` exports `csrf`
Sets `res.locals.csrfToken` (created lazily on first render, so pages without forms make
no session row). Forms: `<input type="hidden" name="_csrf" value="<%= csrfToken %>">`.
Admin `fetch`: header `X-CSRF-Token`. Multipart forms may put the token in the action URL
(`?_csrf=…`), because multer parses the body after the check runs. Every non-GET request
also needs a same-site `Origin` or `Referer`. Field APIs: `/api/field/*` with header
`X-SRCA-Client: field` and a JSON or multipart body skip the token (Origin is still checked).

### Rate limits — `src/middleware/rateLimits.js`
`signIn, forms, portalLink, fieldApi, media` (middleware). Put them on the route:
`router.post('/login', signIn, handler)`. `signIn` is two limits: 10 failures per 15 min
per IP + email, plus 30 wrong credentials (401 answers) per 15 min per IP. `forms` and `portalLink` key on the email too,
so on multipart routes put them **after** multer (the email must be in `req.body`).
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
- Block: `{ key: 'page.section.name', page: 'Home', section: 'Top of page', label: 'Big headline at the top', type: 'text'|'rich_text'|'image'|'link', default, maxLength, required, help, placeholder }`.
  `default` is a string (text, rich_text), `{label, href}` (link) or
  `{src, alt, width, height, decorative}` (image; `src` a path under `/img` or `/brand`, or null).
  `placeholder: true` marks an honest "needs SRCA content" default (§8.8).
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

### Errors — `src/middleware/errors.js`
`throw new HttpError(status, code, message?, details?)` (or `httpError(...)`). API
responses are always **`{"error":{"code":"snake_case","message":"Plain sentence."}}`**
(+ `details` when useful, e.g. zod `fields`). Page errors render `public/error.ejs`
with CMS text. Uncaught errors → 500 with a reference id; details only in the log.

### Rendering — `res.renderPage(view, locals, { layout })`
Renders `src/views/<view>.ejs`, then `src/views/layouts/<layout>.ejs` with `body` plus
the same locals. `layout`: `'public'` (default), `'admin'`, `'bare'` (no chrome) or
`null` (unwrapped). Returns a promise (`return res.renderPage(...)`). Sets
`Cache-Control: no-cache` (public) or `private, no-store` (signed in).
Locals in every view and layout: `cms`, `editMode`, `user`, `csrfToken`, `flash`,
`title` (pass it), `currentPath`, `requestId`, `asset()`, `jsonForScript()`, `appVersion`.

### Admin shell — `src/routes/admin/areas.js`, `src/views/layouts/admin.ejs`
Area addresses and router file names are fixed: `/admin/<key>` served by
`src/routes/admin/<key>.js` for `approvals, crm, website, map, projects, entries, media,
consent, board, team, data, activity, settings`, plus `account` (user menu only). Until
an area's file exists, `areas.js` answers its address (and sub-addresses) with an
"arrives in a later phase" screen behind the area's real capability; adding the file
replaces it with no other edit. Sidebar, labels, capabilities and "?" tips are written
once in `ADMIN_AREAS`. Views may pass `tip` and `guideAnchor` (a heading id in
`docs/ADMIN_GUIDE.md`) to override the area's tip.

`public/js/admin/shell.js` (ES module) exports `adminFetch(url, {method, body, headers})`
(sends `X-CSRF-Token`, JSON or FormData; throws `AdminFetchError` with a plain message),
`csrfToken()`, `plainMessage(code, status)`, `toast(message, {type})` and
`confirmAction({title, message, confirmLabel})`. Destructive forms or buttons carry
`data-confirm="Question?"` (+ optional `data-confirm-title`, `data-confirm-label`); the
shared dialog focuses Cancel first. Without JavaScript they submit without asking, so
screens with destructive actions also offer a confirmation page (as Team does).
`public/css/admin.css` classes: `page-header(__title)`, `admin-section`, `panel`,
`button(--primary|--danger)`, `button-row`, `notice(--warning|--error)`, `table-wrap`,
`table`, `field`, `field__label`, `field__help`, `fieldset`, `check-list`, `check`,
`badge--ok|waiting|off`, `details-list`, `action-list`, `empty-state`, `visually-hidden`.
No admin text below 16 px.

### Public layout — `src/views/layouts/public.ejs`, `public/css/site.css`
Locals (all optional): `title` (tab title, already read from the CMS), `description`,
`bodyClass` (`site--map` floats the bar over the Home map), `styles` and `scripts`
(arrays of paths under `public/`, loaded through `asset()`). Menu and footer labels are
CMS blocks; their links are fixed in the templates (§6.1). Shared classes: `.wrap`,
`.section(--sand|--tight)`, `.page-hero(__title|__intro|__kicker|__pills|__meta)`,
`.surface-dark` / `.surface-light`, `.button(--primary|--on-dark|--large|--external)`,
`.button-row`, `.pill`, `.content-card(__media|__body|__title|__meta|__footer)`,
`.card-grid`, `.form`, `.field(__label|__help|__error)`, `.control`, `.check`, `.fieldset`,
`.notice(--error)`, `.flash`, `.progress`, `.badge--{planned,active,completed,paused,due,
overdue,done,waiting,skipped,upcoming,example}`, `.as-of`, `.sr-only`. The class names
avoid the prototype's (`.card`, `.btn`) so the phase 5 `tour.css` can be ported as is.
Sign-in screens use the `bare` layout (no chrome, same `site.css`) and `.auth*` classes.

### Flash messages
After a form POST: `req.session.flash = { type: 'success'|'error'|'info', message }` then
redirect (303). The next `renderPage` passes it as `flash` and clears it; layouts show it
once in a `role="status"` region. On public pages, `message` must come from the CMS
(`cms.value(key)`).

### Static assets
Reference with `asset('/css/site.css')` → `/css/site.css?v=<hash>` (cached for a year).
`public/vendor/**`, `public/fonts/**`, `public/brand/**` are always cached for a year,
so never change a file there in place; add a new name. `public/field/**` is `no-cache`
(the service worker caches). Fonts: copy the `@font-face` rules from
`public/fonts/fonts.css` into `site.css` (stable names `figtree-{400,500,600,700}.woff2`,
`instrument-serif-400.woff2`, `instrument-serif-400-italic.woff2`). Vendor:
`/vendor/maplibre-gl/maplibre-gl.{js,css}`, `/vendor/lenis/lenis.min.js` (sets `window.Lenis`).

### Jobs — `src/jobs.js`
`registerJob(name, schedule, fn)`, `runJobNow(name)`, `startJobs()`, `loadJobs()`,
`listJobs()`. Put registrations in `src/jobs/<area>.js` (auto-loaded). Registered so
far: `invites.expire` (hourly; records each sign-up link that ran out unused as
`user.invite_expire`, since a link already stops working at `expires_at`) and
`email_log.prune` (weekly; deletes rows older than 180 days). Schedules:
`{every:'day', at:'02:00', tz:'staff'|'UTC'|<zone>}`, `{every:'hour', minute:0}`,
`{every:'week', day:'sun', at:'04:00', tz}`. Each run holds `pg_try_advisory_lock` so
only one instance runs it; jobs must still be idempotent. Jobs never start under
`NODE_ENV=test`: tests call `await loadJobs(); await runJobNow('name')`.
`runJobNow` returns `{ ran: false }` without waiting when the lock is held (a run in
progress, or one that ended under 2 minutes ago), so use it only for "run now" buttons
and tests. **Save-time work** (§12: "when a project or rule is saved, generate its
check-ins at once") calls the job's idempotent service function for that one record
directly, after the save's transaction commits and outside the lock (e.g. a
`checkins.js` generator for one project, which the nightly job loops over); `ON
CONFLICT (rule_id, due_date) DO NOTHING` makes overlapping with the nightly run harmless.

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
  set a desktop viewport with `test.use`). `npm run test:e2e` rebuilds its own database
  (`E2E_DB_NAME`, default `srca_e2e`) and starts the server on `E2E_PORT` (default 28090).
- **A job:** `src/jobs/<area>.js` calling `registerJob(...)`.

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
