# SRCA web: public website, staff admin and field app

Version 1.0, the first release of the web system for **Solomon Rise & Care Association
(SRCA)**, a nonprofit charitable association in the Solomon Islands. SRCA had no website
before this one, so there is nothing to upgrade or migrate.

One Express app serves three surfaces:

| Surface | Address | For |
|---|---|---|
| Public website (scroll-map tour on Home) | `/` | Donors, funders, partners |
| Admin (website editor, approvals, CRM, check-in plans, map pins) | `/admin` | The owner and US staff |
| Field app (offline-first PWA) | `/field/` | Field staff on Android phones |

**Build status: phase 1 of 9 (Foundation) is complete.** Phases 2 to 7 add the field
app, the review flow, the public content, the map tour, the CRM and the university
project board; phase 8 deploys to AWS; phase 9 hardens and finishes the documents.
Until SRCA sends its own text and photos, public pages show honest placeholders that
the owner replaces in the admin ("Needs SRCA content"). Nothing about SRCA is made up.

## Architecture

A single Node.js 24 / Express 5 app renders every page on the server with EJS and
serves small vanilla JavaScript modules and hand-written CSS from `public/` (no
framework, bundler or build step). All data lives in PostgreSQL 17, reached through
Knex as the least-privileged `srca_app` role; images and PDFs are stored in the
database too, and sessions live there so any number of app instances can share them.
The public site reads only published, approved data through SQL views; every visible
word on it comes from a CMS registry the owner edits in the admin. Field staff will use
an offline-first PWA that stores entries and photos in IndexedDB and syncs them through
idempotent APIs. In production the app runs on Elastic Beanstalk behind an Application
Load Balancer in `ap-southeast-2`, with Amazon RDS, SES for email and Secrets Manager
for secrets (phase 8).

## What works now (feature status)

Statuses: **Built, tested** (automated tests cover it) · **Partial** (part of it
exists; the rest is scheduled) · **Not started** (a later phase) · **Deferred** (not in
version 1.0, by decision).

| Area | Status | Notes and evidence |
|---|---|---|
| Repository, config, scripts | Built, tested | `src/config.js` validates every variable at boot; `npm run db:reset`, `seed:demo`, `create-admin`, `vendor`, `zip`, `smoke`. `tests/api/health.test.js` |
| Database: roles, schema, seed | Built, tested | `db/roles.sql`, `db/schema.sql` (63 tables, 9 views, every §5.2 table), `db/seed.sql` (roles, pillars, provinces, countries, project types, metric definitions, check-in templates, settings). `db:reset` rebuilds from empty and can run twice in a row |
| ERD and normalization | Built | `db/erd.md` (Mermaid, full and by area), `db/normalization.md` (UNF to 3NF per table), generated from the live catalog |
| Sign-in, MFA, recovery codes | Built, tested | Two-step sign-in, TOTP (single-use codes), 10 hashed recovery codes, 5-try lockout, re-check before sensitive actions. `tests/api/auth.test.js` |
| Invites and team management | Built, tested | Admin → Team: invite, roles, resend, withdraw, new sign-up link, sign out all devices, reset MFA, disable/enable. `tests/api/team.test.js`, E2E owner flow |
| Roles (admin, editor, viewer, field) | Built, tested | `src/middleware/roles.js` capability map from §4. `tests/api/roles.test.js` |
| Sessions | Built, tested | Postgres sessions; 12 h idle for staff, 30 days for field-only accounts; ID regenerated at sign-in and after MFA |
| CSRF, security headers, HTTPS fallback | Built, tested | Synchronizer token + Origin/Referer check, field-API exemption; helmet with the §15 CSP; HSTS on the custom domain. `tests/api/csrf.test.js`, `health.test.js` |
| Rate limits | Built, tested | Sign-in, forms, portal links, field APIs, media (per-instance memory store) |
| Audit log | Built, tested | Append-only at the database level; sign-ins, MFA, user and role changes, publishes, settings |
| Versions service (drafts, publish, restore) | Built, tested | One implementation for every publishable table (§5.1). `tests/api/versions.test.js` |
| CMS registry and helpers | Built, tested | Every public string and image is a registry key; edit and preview modes. `tests/api/cms.test.js`, `pages.test.js` |
| Settings | Built, tested | Typed and range-checked (§9.13); each change audited. `tests/api/settings.test.js` |
| Public layout: top bar, menus, footer | Built, tested | Hover, click and keyboard menus, Donate flyout, phone panel. `tests/e2e/foundation.spec.js` |
| Public pages (§6.3) | Partial | Every page renders inside the layout with placeholder copy; real content, the shared inquiry form and the visual editor arrive in phase 4 |
| Admin shell and Home | Built, tested | Sidebar by role, Home cards, "?" tips, this guide inside the admin. Areas from later phases show "arrives in a later phase". `tests/api/admin-shell.test.js` |
| Email (log and SES) and templates | Built, tested | `EMAIL_MODE=log` locally; the invite email is live; other templates are written for later phases. SES itself is not yet tried against AWS. `tests/api/email.test.js` |
| Background jobs | Built, tested | Advisory-locked runner; `invites.expire` (hourly) and `email_log.prune` (weekly). `tests/api/jobs.test.js` |
| Health checks | Built, tested | `GET /api/health` (load balancer), `GET /api/health/deep` (admins: database and proxy check) |
| Check-in plans and generator | Not started | Phase 2 |
| Field app (offline PWA, photos, sync, field APIs) | Not started | Phase 2 (`/field/` is a 404 until then) |
| Review queue, approvals, results views and pages | Not started | Phase 3 (`/api/public/results` is a 404 until then) |
| Public content, inquiry form, visual editor, media library, brand kit, `brand:export` | Not started | Phase 4 |
| Map tour, pin editor, pins API | Not started | Phase 5 (`/api/public/map-pins` is a 404 until then) |
| CRM, holidays API, CSV exports, Data screen | Not started | Phase 6 |
| University project board | Not started | Phase 7 |
| Deploy to AWS, `assetlinks.json`, Play wrapper | Not started | Phase 8 |
| Performance, accessibility audit, threat model, runbook, remaining docs | Not started | Phase 9 (`docs/THREAT_MODEL.md` is started) |
| Online payments | Not built, by design | Donate pages end at an inquiry form and staff follow up; tax deductibility for US donors is not simple for an overseas NGO. An admin may later add one approved external giving link |
| AI features (triage, draft replies, donor updates) | Deferred | Team decision; the plan goes in `docs/AI_PLAN.md` (phase 9) |
| Video on Home | Deferred | Not in version 1.0 |

## Local setup

You need **Node.js 24**, **npm** and **PostgreSQL 17**. The simplest Postgres is Docker
(any free port works; this example uses 55433 so it never clashes with another local
Postgres):

```sh
docker run -d --name srca-pg -e POSTGRES_PASSWORD=choose-a-local-password \
  -p 55433:5432 postgres:17
```

Then:

```sh
npm ci
cp .env.example .env
```

Fill in `.env` (empty values use the defaults listed below):

- `DB_PORT=55433` (or your port).
- `DB_ADMIN_URL=postgres://postgres:choose-a-local-password@localhost:55433/postgres`:
  the superuser connection `db:reset` and the tests use to create databases.
- `DB_PASSWORD`: any password; `db:reset` gives it to the `srca_app` role.
- `SESSION_SECRET`, `MFA_ENC_KEY`, `IP_HASH_SALT`: 32 random bytes each, base64. Make
  them with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`.
  Without them the app makes temporary ones for each run (with a warning), so sessions
  and sign-in codes from an earlier run stop working after a restart.

`db:reset` stops with "DB_PASSWORD is not set" or "DB_ADMIN_URL is not set" until those
two are filled in. Then build the database, start the app and create the first admin:

```sh
npm run db:reset && npm run seed:demo
npm run dev                                   # http://localhost:8080
npm run create-admin -- --email you@example.org
```

`create-admin` prints a one-time sign-up link in the terminal. Open it, choose a name
and password, and set up a sign-in code app. Locally, emails are written to the log
(`EMAIL_MODE=log`), never sent.

Working next to teammates on one Postgres? Give yourself a database and port:
`DB_NAME=srca_yourname npm run db:reset`, then `PORT=2xxxx DB_NAME=srca_yourname npm run dev`.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the app with `node --watch` (restarts on file changes) |
| `npm start` | Start the app (`node server.js`; Beanstalk's Procfile does the same) |
| `npm run db:reset` | Drop and rebuild `DB_NAME` from `db/roles.sql`, `schema.sql` and `seed.sql`. Refuses production and any name not shaped like `srca` or `srca_<name>` |
| `npm run seed:demo` | Add `db/seed-demo.sql` (example data, all marked `is_example`) to `DB_NAME`. Phase 1 adds no rows; later phases append theirs |
| `npm run create-admin -- --email …` | Print a one-time sign-up link for an admin (also the way back in if the only admin loses phone and recovery codes) |
| `npm run vendor` | Copy MapLibre 5.24.0, Lenis 1.2.3 and the fonts into `public/` (committed, so deploys need no build) |
| `npm run brand:export` | Render the logo files to PNG and PDF. **Arrives in phase 4**; fails until then |
| `npm test` | API tests (`node:test` + supertest), four files in parallel, each on its own throwaway database |
| `npm run test:e2e` | Playwright end-to-end tests (Chromium, "Pixel 7") on a freshly rebuilt database |
| `npm run smoke` | Read-only check of a running server (`BASE_URL=https://… npm run smoke`); used after deploys and in the restore test |
| `npm run zip` | Write `dist/srca-web.zip` for Elastic Beanstalk (no `node_modules`, `.env` or `dist`) |

## Environment variables

The app reads only `process.env` (through `src/config.js`). Locally `.env` supplies
them; in production they are Elastic Beanstalk environment properties, and the secrets
among them come from AWS Secrets Manager. Empty values count as unset.

| Name | What it is for | Default |
|---|---|---|
| `NODE_ENV` | `development`, `test` or `production`. Production turns on secure cookies and stops at boot if a secret is missing | `development` |
| `PORT` | Port the app listens on (Beanstalk's nginx proxies to 8080) | `8080` |
| `DB_HOST` | Postgres host (the RDS endpoint in production) | `localhost` |
| `DB_PORT` | Postgres port | `5432` |
| `DB_NAME` | Database name | `srca` |
| `DB_USERNAME` | Login the app uses: always `srca_app` | `srca_app` |
| `DB_PASSWORD` | Password for `DB_USERNAME` (secret) | none |
| `DB_SSL` | `true` to require verified TLS to the database (true on RDS) | `false` |
| `SESSION_SECRET` | Signs the session cookie (secret) | random per run outside production |
| `MFA_ENC_KEY` | 32-byte base64 key that encrypts sign-in code secrets with AES-256-GCM (secret) | random per run outside production |
| `IP_HASH_SALT` | Salt for hashing IP addresses before they are stored (secret) | random per run outside production |
| `AWS_REGION` | Region for SES | `ap-southeast-2` |
| `EMAIL_MODE` | `log` writes emails to the log and `email_log`; `ses` sends through Amazon SES | `log` |
| `MAIL_FROM` | Sender address | `SRCA <hello@solomonriseandcare.org>` |
| `PUBLIC_BASE_URL` | Public origin for links in emails and redirects, e.g. `https://solomonriseandcare.org` | `http://localhost:<PORT>` |
| `STAFF_TZ` | Staff time zone for schedules and digests (the Settings screen can override it) | `America/Denver` |
| `TWA_PACKAGE_NAME` | Android package name of the Play wrapper | `org.solomonriseandcare.field` |
| `TWA_SHA256_FINGERPRINTS` | Comma-separated signing-key fingerprints for `/.well-known/assetlinks.json` (phase 8) | empty |
| `ADMIN_EMAIL` | Email `npm run create-admin` uses when `--email` is not given | empty |
| `DB_POOL_MAX` | Optional: database connections per app instance; keep instances × this under the database's limit | `10` (tests: 3) |
| `DB_ADMIN_URL` | Local scripts and tests only: Postgres superuser URL for creating databases. Never set on Beanstalk | none |

Test-only: `E2E_PORT` (default 28090) and `E2E_DB_NAME` (default `srca_e2e`) let two
end-to-end runs share a machine; `BASE_URL` points `npm run smoke` at a server.

## Tests

```sh
npm test                 # 271 API tests, about 6 s
npx playwright install chromium   # once, before the first E2E run
npm run test:e2e         # 31 end-to-end tests, about 15 s
E2E_PORT=28191 E2E_DB_NAME=srca_e2e_me npm run test:e2e   # a second run side by side
```

API tests (`tests/api/`) each create a database named `srca_test_<pid>_<random>` and
drop it afterwards (leftovers from crashed runs are swept on the next run), so they
never touch your database. Sign-in in tests goes through the real `/login` → `/mfa`
pages. The E2E suite (`tests/e2e/`) rebuilds its own database, starts the server, and
checks every public page inside the layout, the menus with mouse, keyboard and no
JavaScript, the owner's first sign-in from a `create-admin` link, and axe accessibility
scans on the pages it visits.

## Deploy (summary; the full steps arrive in phase 8)

Production is AWS in `ap-southeast-2`: Elastic Beanstalk (Node.js 24, behind an
Application Load Balancer, HTTP redirected to HTTPS), Amazon RDS for PostgreSQL 17
reachable only from the app and CloudShell, Secrets Manager for `DB_PASSWORD`,
`SESSION_SECRET`, `MFA_ENC_KEY` and `IP_HASH_SALT`, SES with DKIM, SPF and DMARC, and
DNS for `solomonriseandcare.org`. In outline:

1. Create the network from `infra/vpc.yaml` and the RDS instance.
2. From CloudShell, run `db/roles.sql`, `db/schema.sql` and `db/seed.sql` once (never
   `db:reset` and never `seed-demo.sql` in production).
3. `npm run zip` and upload `dist/srca-web.zip` to Beanstalk with the environment
   properties and secrets above.
4. `npm run create-admin -- --email …` against production for the owner's first link.
5. `BASE_URL=https://solomonriseandcare.org npm run smoke`, then sign in and open
   `/api/health/deep` to confirm the database and proxy settings.

`docs/RUNBOOK.md` (phase 8) will hold the exact commands, rollback, the restore test and
the hand-over checklist.

## Git workflow

The repository is `github.com/solomonriseandcare/solomonriseandcare`. `main` always
works and is what gets deployed.

1. Branch from an up-to-date `main`: `git switch -c feature/<area>-<short-name>`.
2. Commit small, clear changes. Never commit `.env` or anything secret.
3. Run `npm test` and `npm run test:e2e` before pushing.
4. Push and open a pull request into `main`; a teammate reviews it.
5. Merge when it is approved and green, then delete the branch.

Who owns which files, and the code contracts everyone builds against, are in
`docs/CONVENTIONS.md`. Decisions made where the specification was silent are in
`docs/DECISIONS.md`; requirement-by-requirement status is in `docs/REQUIREMENTS_STATUS.md`.

## Known issues

- `npm run smoke` fails 3 of its 11 checks today: `/api/public/results` (phase 3),
  `/api/public/map-pins` (phase 5) and `/field/` (phase 2) are not built yet.
- `npm run brand:export` points at `scripts/brand-export.mjs`, which arrives in phase 4.
- `/media/:id`, `/.well-known/assetlinks.json` and `/api/field/*` are empty stubs until
  phases 2 to 8.
- Most public text is placeholder copy until SRCA supplies its own words and photos;
  the admin's Home lists every section that still needs content.
- Only two of the six §12 jobs exist (`invites.expire`, `email_log.prune`); the others
  come with their features.
- Rate limits are kept in each instance's memory, so with two instances a client can
  get up to twice the limit; the database-backed account lockout is shared.
- MapLibre 5.24.0 (pinned by the specification) has advisory GHSA-jrc7-96c5-q579 in its
  popup HTML path. The code never passes untrusted text to `Popup.setHTML`.
- The app trusts two proxy hops (the load balancer, then Beanstalk's nginx). If nginx
  is ever set to pass `X-Forwarded-For` through unchanged, `TRUST_PROXY_HOPS` in
  `src/app.js` must drop to 1 in the same change.
- SES sending has not been tried against AWS yet (phase 8); locally email is logged.

## Documents

- `docs/ADMIN_GUIDE.md`: plain-language guide for the owner (also shown inside the admin).
- `docs/CONVENTIONS.md`: code contracts and file ownership.
- `docs/DECISIONS.md`: decisions where the specification was silent.
- `docs/REQUIREMENTS_STATUS.md`: every client requirement with its status and evidence.
- `docs/THREAT_MODEL.md`: started in phase 1; completed in phase 9.
- `db/erd.md`, `db/normalization.md`: the data model.
