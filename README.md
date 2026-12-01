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

**Build status: phases 1 to 3 of 9 are complete** (Foundation; Check-in plans and the
field app; Review → public). The core loop now runs end to end up to the website: field
staff record visits, numbers, notes and photos with consent on a phone with no signal;
every post arrives exactly once and waits in **Field entries**; an editor approves it
(never their own); and the approved, dated numbers update Our impact, Our work, Our
businesses, the Project board and project pages, each figure with its "As of" date.
Consent withdrawal takes a person's photos and stories off every public page in one
step. Phases 4 to 7 add the public content and inquiry form, the map tour, the CRM and
the university project board; phase 8 deploys to AWS; phase 9 hardens and finishes the
documents.
Until SRCA sends its own text and photos, public pages show honest placeholders that
the owner replaces in the admin ("Needs SRCA content"). Nothing about SRCA is made up.

## Architecture

A single Node.js 24 / Express 5 app renders every page on the server with EJS and
serves small vanilla JavaScript modules and hand-written CSS from `public/` (no
framework, bundler or build step). All data lives in PostgreSQL 17, reached through
Knex as the least-privileged `srca_app` role; images and PDFs are stored in the
database too, and sessions live there so any number of app instances can share them.
The public site reads only published, approved data through SQL views; every visible
word on it comes from a CMS registry the owner edits in the admin. Field staff use an
offline-first PWA at `/field/` (vanilla ES modules, a service worker and IndexedDB) that
keeps posts, photos and consents on the phone and sends them through idempotent APIs
(`/api/field/*`) whenever there is signal; check-in plans set in the admin tell the
phone what each project needs and when, and a nightly job writes the dates. Staff
review each post in the admin; only approved entries feed the public figures, which are
computed by SQL views (`v_public_results`, `v_project_results`, `v_pillar_results`,
`v_business_figures`, `v_project_progress`) rather than typed in, and photos and stories
reach the public only through consent-aware views and services, so a withdrawal hides
them everywhere at once. In production the app runs on Elastic Beanstalk behind an Application
Load Balancer in `ap-southeast-2`, with Amazon RDS, SES for email and Secrets Manager
for secrets (phase 8).

## What works now (feature status)

Statuses: **Built, tested** (automated tests cover it) · **Partial** (part of it
exists; the rest is scheduled) · **Not started** (a later phase) · **Deferred** (not in
version 1.0, by decision).

| Area | Status | Notes and evidence |
|---|---|---|
| Repository, config, scripts | Built, tested | `src/config.js` validates every variable at boot; `npm run db:reset`, `seed:demo`, `create-admin`, `vendor`, `zip`, `smoke`. `tests/api/health.test.js` |
| Database: roles, schema, seed | Built, tested | `db/roles.sql`, `db/schema.sql` (63 tables, 11 views, every §5.2 table), `db/seed.sql` (roles, pillars, provinces, countries, project types, metric definitions, check-in templates, settings), `db/seed-demo.sql` (six example projects with plans and check-ins, plus approved example entries, placeholder pictures, consents, stories and business figures; all `is_example`). `db:reset` rebuilds from empty and can run twice in a row |
| ERD and normalization | Built | `db/erd.md` (Mermaid, full and by area), `db/normalization.md` (UNF to 3NF per table), generated from the live catalog |
| Sign-in, MFA, recovery codes | Built, tested | Two-step sign-in, TOTP (single-use codes), 10 hashed recovery codes, 5-try lockout, re-check before sensitive actions. `tests/api/auth.test.js` |
| Invites and team management | Built, tested | Admin → Team: invite, roles, resend, withdraw, new sign-up link, sign out all devices, reset MFA, disable/enable. `tests/api/team.test.js`, E2E owner flow |
| Roles (admin, editor, viewer, field) | Built, tested | `src/middleware/roles.js` capability map from §4. `tests/api/roles.test.js` |
| Sessions | Built, tested | Postgres sessions; 12 h idle for staff, 30 days for field-only accounts; ID regenerated at sign-in and after MFA |
| CSRF, security headers, HTTPS fallback | Built, tested | Synchronizer token + Origin/Referer check, field-API exemption; helmet with the §15 CSP; HSTS on the custom domain. `tests/api/csrf.test.js`, `health.test.js` |
| Rate limits | Built, tested | Sign-in, forms, portal links, field APIs, media (per-instance memory store) |
| Audit log | Built, tested | Append-only at the database level; sign-ins, MFA, user and role changes, publishes, settings, projects and plans, review decisions (`report.*`), consents and withdrawals (`consent.*`), stories, business profiles and numbers. The Activity screen to read it arrives later |
| Versions service (drafts, publish, restore) | Built, tested | One implementation for every publishable table (§5.1). `tests/api/versions.test.js` |
| CMS registry and helpers | Built, tested | Every public string and image is a registry key; edit and preview modes. `tests/api/cms.test.js`, `pages.test.js` |
| Settings | Built, tested | Typed and range-checked (§9.13); each change audited. `tests/api/settings.test.js` |
| Public layout: top bar, menus, footer | Built, tested | Hover, click and keyboard menus, Donate flyout, phone panel. `tests/e2e/foundation.spec.js` |
| Public pages (§6.3) | Partial | Every page renders inside the layout with placeholder copy. Built and tested with data: Our impact, Our work (one page per pillar, with its share of the results), Our businesses and each business, the Project board (filters, progress, next check-in, last approved update, "Help with this project") and project pages. Real content, the shared inquiry form and the visual editor arrive in phase 4. `tests/api/public-pages-data.test.js` |
| Public results (§5.3) and `/api/public/results` | Built, tested | Every public number comes from approved, non-withdrawn entries through SQL views, with "As of" the latest counted visit date; example data only while `show_example_data` is on; public progress bars count approved check-ins only; signed-in staff get "Where does this number come from?" on every figure. `tests/api/public-results.test.js` (§21.1 #6), `public-pages-data.test.js`, `metrics.test.js` |
| Field entries review (§9.7) | Built, tested | Queue (waiting oldest first, filters), entry page with requirements ✓/✗, numbers, photos and consents, staff-only location and mini-map; Approve (per-photo choice), Send back for changes, Reject, Withdraw, staff corrections as new versions, both versions side by side for a conflict, "Where does this number come from?". Nobody approves their own entry. `tests/api/review.test.js` |
| Approvals inbox (§9.3) and admin Home | Built, tested | Field entries, new photos after approval, stories, and website changes sent for approval; later phases add sections by dropping in a file. `tests/api/approvals.test.js`, `admin-shell.test.js` |
| Numbers we count (metric definitions, §9.6) | Built, tested | Admins add numbers, edit their meaning and counting rule (versioned), and approve them for the public site; a placeholder meaning can't be approved. `tests/api/metrics.test.js` |
| People & consent (§9.9) | Built, tested | Search and filters, add a consent from a paper form, link and unlink photos, record a withdrawal: one transaction that hides the photos (404), withdraws stories, moves pins and website images to another picture, and audits it all. `tests/api/consent-withdrawal.test.js` (§21.1 #8), `tests/e2e/core-loop.spec.js` |
| Stories and business profiles (§9.6) | Built, tested | Draft stories from approved story entries or written by staff, always tied to a consent; names only when allowed; publish, send for approval, take off the website (with a confirmation page), discard, restore. Business name, text, photo, stage and start date; figures read-only from approved entries. `tests/api/stories.test.js`, `businesses.test.js` |
| Media serving (`/media/:id`, §11.4) | Built, tested | Visitors get a file only while it is publicly usable (else 404); staff see any file, field accounts their own and their projects'; strong ETags, thumbnails, PDFs as downloads, a sandboxing CSP on every file. `tests/api/media-serving.test.js` |
| Admin shell and Home | Built, tested | Sidebar by role, Home cards (the overdue check-ins card links to the overdue list), "?" tips, the admin guide inside the admin. Areas from later phases show "arrives in a later phase". `tests/api/admin-shell.test.js` |
| Email (log and SES) and templates | Built, tested | `EMAIL_MODE=log` locally; the invite email is live; other templates are written for later phases. SES itself is not yet tried against AWS. `tests/api/email.test.js` |
| Background jobs | Built, tested | Advisory-locked runner; `invites.expire` (hourly), `email_log.prune` (weekly) and `checkins.generate` (daily). `tests/api/jobs.test.js`, `checkins.test.js` |
| Health checks | Built, tested | `GET /api/health` (load balancer), `GET /api/health/deep` (admins: database and proxy check) |
| Projects & check-ins (admin) | Built, tested | List with filters; add a project (its type's template plan, a business profile for job-creation types and its check-ins are made at once); Details, Public text (drafts, publish, earlier versions), Check-in plan, Field team and Progress pages; cross-project list of upcoming and overdue check-ins. `tests/api/projects.test.js`, `tests/api/checkins.test.js` |
| Check-in plans: rule editor, templates, generator | Built, tested | Plain-language rule editor with a live preview of the sentence, what field staff see and the next due dates; templates per project type; edits change only check-ins due after today; skip with a reason and undo; `v_checkins` states; nightly `checkins.generate` job (02:00 staff time, idempotent). `tests/api/checkins.test.js` (§21.1 #5) |
| Progress (completion and on-schedule) | Built, tested | Read only from `v_project_progress` (§5.3); shown on the Progress page, the plan page and in the field app; public bars use its approved-only `public_*` columns. `tests/api/checkins.test.js` |
| Field app (offline PWA) | Built, tested | `/field/`: Home, Projects and Project screens; works with no signal after the first visit; photo resize and re-encode on the phone (no EXIF or GPS leaves the phone); per-person consent; GPS that never blocks a post; outbox with automatic and Background Sync, retry with backoff, Wi-Fi-only photos; "Fix and resend". Field app version `1.0.0-p2.4`. `tests/e2e/offline.spec.js` (the 10-entry airplane-mode test, §21.2) |
| Field sync APIs | Built, tested | `GET /api/field/bootstrap` (ETag and 304), `POST /consents`, `POST /reports`, `POST /reports/:id/revisions`, `PUT /photos/:id`; every write is idempotent by its client id; posts arrive `pending_review`; check-in requirements enforced. `tests/api/field-*.test.js` (§21.1 #1 to #3, #5) |
| Photo checks and storage | Built, tested | JPEG only by its bytes; EXIF, XMP, IPTC and anything after the image's end are refused; SHA-256 checked; stored in Postgres (`media_blobs`) as pending review. `tests/api/field-photos.test.js` |
| Consent records from the phone | Built, tested | Who agreed, how and when, per person, for each photo and story; a child needs a parent or guardian; "keep internal" when unsure. `tests/api/field-photos.test.js`, `field-reports.test.js` |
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

**Trying the field app.** In the admin, invite someone with the **Field staff** role
(Team), add them to a project's **Field team** (Projects & check-ins → a project → Field
team), then open `/field/` in Chrome on an Android phone or with the browser's phone
emulation and sign in. After the first visit it opens with no connection; posts wait on
the phone ("Saved on phone") and send when there is signal. An admin may also use the
field app, but sees only the projects whose field team includes them. On a phone the
field app needs HTTPS (or `localhost`) for the service worker and the camera.

**Trying the review loop.** Sent posts appear in the admin under **Field entries** (and
**Approvals**). Sign in as someone other than the sender, open the entry, choose a
website verdict for each photo and **Approve entry**; Our impact, the Project board,
Our businesses and the project's page then show the new figures with their "As of"
date. Signed in, each figure has a "Where does this number come from?" link. Only
numbers an admin approved in **Projects & check-ins → Numbers we count** appear on Our
impact; the demo seed approves one example number.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the app with `node --watch` (restarts on file changes) |
| `npm start` | Start the app (`node server.js`; Beanstalk's Procfile does the same) |
| `npm run db:reset` | Drop and rebuild `DB_NAME` from `db/roles.sql`, `schema.sql` and `seed.sql`. Refuses production and any name not shaped like `srca` or `srca_<name>` |
| `npm run seed:demo` | Add `db/seed-demo.sql` (example data, all marked `is_example`) to `DB_NAME`: the six example projects with their check-in plans, check-ins dated around today (overdue, due, upcoming and skipped), approved example field entries with placeholder pictures, consents, stories and business figures (so the public data pages have something to show), and an example field account and editor who are invited only (no password; an admin sends the invite again from Team) |
| `npm run create-admin -- --email …` | Print a one-time sign-up link for an admin (also the way back in if the only admin loses phone and recovery codes) |
| `npm run vendor` | Copy MapLibre 5.24.0, Lenis 1.2.3 and the fonts into `public/` (committed, so deploys need no build) |
| `npm run brand:export` | Render the logo files to PNG and PDF. **Arrives in phase 4**; fails until then |
| `npm test` | API tests (`node:test` + supertest), four files in parallel, each on its own throwaway database |
| `npm run test:e2e` | Playwright end-to-end tests (Chromium, "Pixel 7") on a freshly rebuilt database |
| `npm run smoke` | Read-only check of a running server (`BASE_URL=https://… npm run smoke`); used after deploys and in the restore test |
| `npm run zip` | Write `dist/srca-web.zip` for Elastic Beanstalk (no `node_modules`, `.env` or `dist`) |
| `node scripts/field-icons.mjs` | Redraw the field app's temporary icons (`public/field/icons/`). Replaced by the brand kit in phase 4 |
| `node scripts/make-demo-images.mjs` | Redraw the demo seed's placeholder pictures (flat illustrations, no people) with Playwright's Chromium and write them into `db/seed-demo.sql` |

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

Test-only: `E2E_PORT` (default: a free port in 20000-29999, never 8080) and
`E2E_DB_NAME` (default `srca_e2e_<pid>_<random>`; must start with `srca_e2e`, because the
run drops and rebuilds it) choose where an end-to-end run lives; `E2E_KEEP_DB=1` keeps
its database afterwards. `BASE_URL` points `npm run smoke` at a server.

## Tests

```sh
npm test                                   # 533 API tests, about 8 s
npx playwright install chromium            # once, before the first E2E run
npm run test:e2e                           # 34 end-to-end tests, about 2 minutes
npx playwright test tests/e2e/offline.spec.js   # only the airplane-mode test (about 1.7 min)
```

API tests (`tests/api/`) each create a database named `srca_test_<pid>_<random>` and
drop it afterwards (leftovers from crashed runs are swept on the next run), so they
never touch your database. Sign-in in tests goes through the real `/login` → `/mfa`
pages. Phase 2 added `checkins.test.js` (generation is idempotent, every `v_checkins`
state around a fixed "today", completion and on-schedule progress, edits change only
future check-ins), `projects.test.js`, and the field API files: `field-reports.test.js`
(one row for the same post sent twice and for 10 parallel identical posts; a post whose
ticked check-in lacks a requirement is refused), `field-photos.test.js` (same id and
SHA-256 → 200, different SHA-256 → 409, EXIF → 422, people with no consent → 422),
`field-access.test.js` (unassigned projects → 403, nobody else's posts) and
`field-bootstrap.test.js`. Phase 3 added `review.test.js` (approve, send back, reject,
withdraw, corrections, conflicts; nobody approves their own entry, §21.1 #4),
`approvals.test.js`, `metrics.test.js`, `public-results.test.js` (only approved,
non-withdrawn data, example data only when allowed, "As of" the latest included visit
date, §21.1 #6), `public-pages-data.test.js` (an approved entry updates the Project
board, Our impact and the business figures with their dates; pillar shares; example
badges; every word CMS text), `consent-withdrawal.test.js` (the one-transaction
cascade, §21.1 #8), `media-serving.test.js`, `stories.test.js` and `businesses.test.js`.

Each E2E run (`tests/e2e/`) picks its own free port and builds its own database with
the demo seed and test accounts, starts `node server.js`, and drops the database at the
end; its server log, traces and screenshots are in `test-results/<database>/`.
`foundation.spec.js` checks every public page inside the layout, the menus with mouse,
keyboard and no JavaScript, the owner's first sign-in, and axe scans. `offline.spec.js`
is the client's acceptance test (§21.2): sign in, go offline, make 10 posts with photos
that carry EXIF GPS while ticking due check-ins, reload offline, come back over a
throttled connection (2000 ms, 50,000 bytes/s), cut the connection halfway through a
photo, and check that exactly 10 posts and the right photos arrive, with no EXIF, an
empty outbox and the check-ins shown as Waiting. `checkin-plan.spec.js` (§21.2): an
admin sets "School: every month, 1 photo + attendance", the phone shows it with its
requirements, and posting then approving it marks it done and moves the progress bar.
`core-loop.spec.js`: a post with a consented photo and a public number changes nothing
public until an editor approves it; then the Project board bar, the Our impact figure
and its "As of" date, the project page's figure and photo update; recording the
person's consent withdrawal then removes the photo from every public page (404).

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

- `npm run smoke` fails 1 of its 11 checks today: `/api/public/map-pins` (phase 5) is
  not built yet.
- When a post's check-in link was kept without the requirement check because the plan
  changed after the phone downloaded it (`planAsOf`, see `docs/DECISIONS.md`), nothing
  records that, and the review screen does not say "sent under the earlier plan". It
  needs a flag on `field_report_checkins` or a comparison with the rule's `updated_at`.
- A field photo marked "nobody shown" that later had a consent linked and then
  unlinked stays off the website (fail-closed, `docs/DECISIONS.md` §17). An editor's
  "People in this photo" correction to set it back arrives with the phase 4 Photos &
  files screen (§8.4).
- SRCA's own numbers (people served, attendance, employees…) are seeded as drafts with
  "Needs SRCA definition" and are not approved for the public site, so Our impact shows
  only the example number until SRCA writes and approves their meaning (Numbers we
  count). Business figures do not wait for that approval (§6.3).
- Our work and project pages show no illustrations yet, and a project without a
  usable photo has no cover image; the six illustrations arrive with the map tour in
  phase 5. The inquiry form behind "Help with this project" arrives in phase 4.
- The field app's icons are temporary (an abstract sun over water drawn by
  `scripts/field-icons.mjs`) until the brand kit in phase 4.
- The field app's version (`APP_VERSION` in `public/field/version.js`, now
  `1.0.0-p2.4`) is bumped by hand. Any change to a file the service worker precaches
  (anything in `public/field/`, or `/js/map/coastline.js`) needs a bump, or phones keep
  the old app.
- Background Sync (sending while the app is closed) works in Chrome on Android, but the
  E2E test cannot exercise it: Chromium refuses Background Sync in the test's permission
  set, so the test sends everything from the open page. It needs a check on a real
  phone (the §21.3 demo).
- The check-in rule editor asks the server for a preview as soon as it opens; while the
  name is still empty the answer is a 400 ("Give this check-in a name."), which the
  page shows as a hint but the browser also logs as a console error.
- The demo seed's field and editor accounts are invited only, with no password (a
  password in a committed file would be a known credential). Send the invite again from
  Team, or create your own accounts.
- `npm run brand:export` points at `scripts/brand-export.mjs`, which arrives in phase 4.
- `/.well-known/assetlinks.json` is an empty stub until phase 8.
- Most public text is placeholder copy until SRCA supplies its own words and photos;
  the admin's Home lists every section that still needs content.
- Three of the six §12 jobs exist (`invites.expire`, `email_log.prune`,
  `checkins.generate`); the others come with their features.
- Rate limits are kept in each instance's memory, so with two instances a client can
  get up to twice the limit; the database-backed account lockout is shared.
- MapLibre 5.24.0 (pinned by the specification) has advisory GHSA-jrc7-96c5-q579 in its
  popup HTML path. The code never passes untrusted text to `Popup.setHTML`.
- The app trusts two proxy hops (the load balancer, then Beanstalk's nginx). If nginx
  is ever set to pass `X-Forwarded-For` through unchanged, `TRUST_PROXY_HOPS` in
  `src/app.js` must drop to 1 in the same change.
- SES sending has not been tried against AWS yet (phase 8); locally email is logged.

## Documents

- `docs/ADMIN_GUIDE.md`: plain-language guide for the owner (also shown inside the admin), now
  including approving a field entry, Numbers we count, stories and business profiles
  and recording a consent withdrawal, besides projects, check-in plans, the field team
  and the field app.
- `docs/CONVENTIONS.md`: code contracts and file ownership.
- `docs/DECISIONS.md`: decisions where the specification was silent.
- `docs/REQUIREMENTS_STATUS.md`: every client requirement with its status and evidence.
- `docs/THREAT_MODEL.md`: started in phase 1; completed in phase 9.
- `db/erd.md`, `db/normalization.md`: the data model.
