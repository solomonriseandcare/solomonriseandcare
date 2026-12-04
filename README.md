# SRCA: the website, staff admin and field app

This repository is the whole web system of **Solomon Rise & Care Association (SRCA)**, a
small nonprofit charitable association in Solomon Islands, established in 2025, working in
three areas: education, basic human needs and job creation. A BYU student team built it for
SRCA as its 2026 INTEX project; this file is for whoever takes it over next: a new
developer, SRCA's next volunteer, or a grader.

If you read only one more document, read [`docs/ADMIN_GUIDE.md`](docs/ADMIN_GUIDE.md): it
shows what staff do with the system, in plain steps.

## What the system does

One Node.js app serves three things:

| Part | Address | Who it is for | What it does |
|---|---|---|---|
| **Public website** | `/` (solomonriseandcare.org) | Donors, partners, universities, people in Solomon Islands | Says who SRCA is and what it does; shows its projects on a scrolling map of the islands and its results, counted only from field reports staff approved; publishes its reports and documents; lets people get in touch, offer help or ask to give (a form, never an online payment); runs a University project board where student teams apply to work on SRCA's problems |
| **Staff admin** | `/admin` | SRCA's staff | Inquiries (a small CRM with replies, archive and a quarterly report email), Projects (each project's page, field entries to review, stories), the Website editor (every word and picture on the site, drafts, preview, publish), the University board, Team, Activity history, Data, Spending & traffic and Settings |
| **Rise OnTheGo** (the field app) | `/field/` | SRCA's field staff, on Android phones | An app that works with no signal: field staff record visits, numbers, notes, photos and stories; everything waits on the phone and sends itself, exactly once, when there is signal |

**The core loop:** a field worker sends an entry from a village with no signal; it arrives
in **Projects → To review**; a staff member checks its numbers and photos (and the consent of
anyone shown) and approves it; only then do its numbers count on the public website, with
an "As of" date. Nothing a field worker sends is public until a person approves it.

**Where it stands (December 2026).** Everything the brief asked for is built and tested,
plus the team's final polish (`docs/DECISIONS.md` §101 to §138). Production runs on AWS at an
unlisted preview address; switching it to solomonriseandcare.org, a few account steps
(email mailbox, API keys) and SRCA's own content are what is left
([`docs/RUNBOOK.md`](docs/RUNBOOK.md), "Launch checklist"). What each requirement's status is,
with its evidence: [`docs/REQUIREMENTS_STATUS.md`](docs/REQUIREMENTS_STATUS.md).

## Who uses it, and the roles

| Who | Role | What they can do |
|---|---|---|
| Visitors | none (not signed in) | Read the public website, send a form, apply to the University board. No account, no tracking cookies |
| SRCA's managers | **Admin** | Everything in the admin, and Rise OnTheGo (the field app) for any project |
| Someone who looks after the website | **Website editor** | Only the Website area (pages, pictures, reports and documents), their own settings and the Admin guide; everything else is locked |
| Field staff | **Field staff** | Only Rise OnTheGo, for the projects whose field team they are on |
| Older accounts | **View only** | Can look at most of the admin and change nothing; kept for accounts that have it, no longer offered |
| University teams | none (a private link) | Their own application's page: decisions, milestones, progress reports |

Staff sign in with a password and a 6-digit code from a phone app (field staff use a
password only). Accounts are created by invitation from **Team** in the admin.

## How the pieces fit

```mermaid
flowchart LR
  people["Visitors, staff and field phones"] --> cf["Cloudflare DNS<br/>(also the field. and admin. short addresses)"]
  cf --> alb["AWS Application Load Balancer<br/>(HTTPS)"]
  subgraph aws["AWS, Sydney (ap-southeast-2)"]
    alb --> eb["Elastic Beanstalk: nginx, then the<br/>Node.js 24 / Express app (1 to 2 servers)"]
    eb --> rds[("Amazon RDS PostgreSQL 17<br/>all data, photos and PDFs, sessions")]
    eb --> ses["Amazon SES<br/>(sends email)"]
    eb --> sm["Secrets Manager<br/>(passwords and keys)"]
    eb --> ce["Cost Explorer<br/>(the hosting bill, once a day)"]
  end
  eb --> nager["Nager.Date<br/>(public holidays, once a day)"]
  eb --> claude["Claude API<br/>(quarterly report drafts, on request)"]
  people -. "staff and field pages only" .-> esri["Esri satellite tiles"]
```

- **One Express app** (`server.js`, `src/`) renders every page on the server with EJS and
  serves small plain-JavaScript modules and hand-written CSS from `public/`. No front-end
  framework, no bundler, no build step.
- **PostgreSQL holds everything**: the data, the sessions, and every photo and PDF (in the
  `media_blobs` table, not S3), so one database backup covers it all. The app connects as a
  least-privileged role (`docs/DB_ROLES.md`). S3 holds only the deploy bundles.
- **Every public word and picture comes from the database** through a content registry
  (`src/content/`), so SRCA edits the site in the admin, with drafts and history.
- **Public numbers are computed by SQL views** from approved entries only; nobody types a
  figure in.
- **Email** goes through Amazon SES in production; locally it is written to the server's
  log instead (`EMAIL_MODE=log`).
- **Cloudflare** holds the domain's DNS (not a proxy in front of the site) and the two short
  redirects, `field.solomonriseandcare.org` and `admin.solomonriseandcare.org`.
- **The field app** (`public/field/`) is an offline-first web app: a service worker and
  IndexedDB on the phone, idempotent APIs under `/api/field/` on the server. An Android
  wrapper for it (a Trusted Web Activity) is described in `twa/README.md`, with its
  Bubblewrap manifest; the generated Android project and its signing key are kept outside
  git.

The AWS diagram with its subnets and security groups is
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md); what was built, with its IDs, is
[`docs/infrastructure.md`](docs/infrastructure.md).

## Outside services (and the IS 403 external API)

The course requires at least one call to an external API. The app makes two, and talks to
three AWS services and one map provider:

| Service | What the app sends | What comes back | When | If it fails |
|---|---|---|---|---|
| **Nager.Date** public holidays API (free, no key) | A country (`SB`, Solomon Islands) and a year: `GET https://nagerholidays.com/api/v4/Holidays/SB/{year}`, fallback `https://date.nager.at/api/v3/PublicHolidays/{year}/SB` | The year's public holidays, stored in the `holidays` table | The `holidays.refresh` job, daily at 03:00 UTC, and once at start-up while the table is empty, **in production only** (`HOLIDAYS_FETCH`); never during a page request | 5-second timeout, then the fallback; the stored holidays are kept; with none, working days count weekends only |
| **Claude API** (Anthropic), model `claude-opus-5-5` | The public facts of a quarter: project summaries, public figures as tokens, approved updates and published stories **without names**; never personal data or photos | A draft quarterly report (subject, preview, sections) that an admin edits before anything is sent | When an admin presses **Draft with AI** (at most 3 a day, 30 a month), only with `ANTHROPIC_API_KEY` set and AI drafting switched on | The report is drafted from a template of the same facts instead |
| **Amazon SES** | Each email: recipient, subject, body, unsubscribe headers | A message id | Every email, in production (`EMAIL_MODE=ses`) | Logged in `email_log`; news and project updates are held and retried, never an error for the visitor |
| **AWS Cost Explorer** | A request for this account's monthly costs | Costs by service | Once a day, production only (`COST_EXPLORER`), about US$0.01 a call | Spending & traffic says "Not connected yet" |
| **Esri World Imagery** satellite tiles | From a staff or field browser (not the server): which map squares to draw | Map pictures | On the admin's and field app's location maps, when `MAP_TILES_URL` is set | A simple island map is drawn instead |

The holidays call is in `src/services/holidays.js` (`refreshHolidays`), the Claude call in
`src/services/ai-draft.js` with its client in `src/services/ai-client.js`.
**Tests and local servers never reach any of these**: tests mock them, and the defaults
keep a local server from calling out (below). Why each exists and what it may see:
[`docs/DECISIONS.md`](docs/DECISIONS.md) §124 and §128, [`docs/AI_PLAN.md`](docs/AI_PLAN.md),
[`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md).

## Quick start on a fresh laptop

You need **git**, **Node.js 24** (with npm) and **Docker** (for PostgreSQL 17). Nothing
else, and no account anywhere.

**1. Get the code and its packages.**

```sh
git clone https://github.com/solomonriseandcare/solomonriseandcare.git srca-web
cd srca-web
npm ci
```

**2. Start PostgreSQL 17 in Docker.** Any free port works; 55433 keeps clear of a Postgres
you may already run on 5432. Choose your own local password in place of
`choose-a-local-password`, here and in step 3.

```sh
docker run -d --name srca-pg -e POSTGRES_PASSWORD=choose-a-local-password \
  -p 55433:5432 postgres:17
```

**3. Make your `.env`.**

```sh
cp .env.example .env
```

Open `.env` and fill in these five lines (they are already there, empty). Leave every
other line empty: the app treats an empty value as "use the default".

```sh
DB_NAME=srca
DB_PORT=55433
DB_USERNAME=srca_app
DB_PASSWORD=any-password-for-the-app-role
DB_ADMIN_URL=postgres://postgres:choose-a-local-password@localhost:55433/postgres
```

`DB_ADMIN_URL` is the superuser connection the setup scripts and tests use to create
databases; `DB_PASSWORD` is given to the app's own database role (`srca_app`). `DB_NAME`
and `DB_USERNAME` are the defaults, so either may also stay empty: the app and the
database scripts (`db:reset`, `db:migrate`) read an empty line as "use the default"
(DECISIONS §140).
Optionally also set `SESSION_SECRET`, `MFA_ENC_KEY` and `IP_HASH_SALT` to 32 random bytes
each, made with
`node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`; without
them the app makes temporary ones on each start (with a warning), so you are signed out when
it restarts.

**4. Build the database, with the example data.**

```sh
npm run db:reset
npm run db:migrate
npm run seed:demo
```

`db:reset` creates the roles and the database `srca` from `db/roles.sql`, `db/schema.sql`
and `db/seed.sql` (it refuses anything that looks like production). `db:migrate` then runs
every migration in `db/migrations/` (on a new database it prints "Done: N migrations
applied"; each one is safe to run again). One of them switches example data off in the
admin's counts, which is expected. After a later `git pull`, the same command applies new
migrations and keeps your data. `seed:demo` adds example projects, entries, pictures and
stories, all marked as examples. They start hidden: step 7 shows them.

**5. Start the app, with every outside call blocked.**

```sh
npm run dev:lane
```

Open <http://localhost:8080>. `dev:lane` is `npm run dev` (which restarts when a file
changes) plus a network block that makes any call to the outside world fail at once, a
built-in fake AI (so **Draft with AI** can be tried for free), emails written to the
terminal, and no holidays or Cost Explorer calls. Plain `npm run dev` also calls out to
nothing with an empty `.env`; `dev:lane` makes sure. To use another port, add `PORT=8090`
in front (`PORT=8090 npm run dev:lane`).

**6. Sign in.** The example data has no passwords in it (a password in a public file would
be everyone's password), so make yourself the first admin. In a second terminal:

```sh
npm run create-admin -- --email you@example.org
```

It prints a one-time sign-up link (on port 8080; if you started the app on another port, put
the same `PORT=` in front of this command too, or change the port in the link). Open it,
choose your name and a password, and scan the code with any authenticator app on your
phone (Google Authenticator, Microsoft Authenticator, 1Password and the like), then type
the 6-digit code it shows. You land on the
admin's Dashboard. Keep the recovery codes it shows you.

To try the other roles, the example data has two invited accounts,
`field.demo@example.org` (Field staff) and `editor.demo@example.org` (Website editor). In the
admin, open **Team**, choose one and **Send new invite** (it asks you to confirm): the email,
with its sign-up link, appears in the terminal running the app (look for `EMAIL_MODE=log`
and `staff_invite`). Open the link in a private window. The field app, Rise OnTheGo, is at <http://localhost:8080/field/>; on a phone it needs
HTTPS (or `localhost`) for its offline features and the camera.

**7. See the example projects.** A new database shows no projects on the public site until
you turn the examples on: in the admin open **Website → Projects on the website**, switch on
**Show example projects on the website** and press **Save**. Example projects shown this way
never count in SRCA's public totals, so the figures on Home and Our impact stay at 0
until real entries are approved. They carry an **Example** label unless
**Mark example projects with an Example label**, in the same card, is switched off (it is on
until an admin turns it off; the admin's own screens keep their labels either way). `show_example_data` (**Data → Tables →
Settings**; `db:migrate` sets it to `false`) goes further: set to `true`, it counts the example
data everywhere, in the admin's badges and Dashboard and also in the public totals and the
three impact numbers on Home, so leave it off to see the site as it will look with real data.

**Starting again** at any time: `npm run db:reset && npm run db:migrate && npm run seed:demo`.
Working beside teammates on one Postgres? Use your own database name
(`DB_NAME=srca_yourname` in `.env`, or in front of each command), and **the same
`DB_PASSWORD` as everyone else**: the app role is shared by every database on that
Postgres, and `db:reset` sets its password, so a different one would stop your
teammates' running apps from connecting.

## Running the tests

```sh
npm test                          # about 2,700 API tests, 1.5 to 2 minutes
npx playwright install chromium   # once, before the first browser test run
npm run test:e2e                  # about 200 browser tests, about 45 minutes
npx playwright test tests/e2e/offline.spec.js   # one file: the airplane-mode test
```

- **API tests** (`tests/api/`, Node's own test runner with supertest) run four files at a
  time; each file makes its own throwaway database (`srca_test_…`) with `DB_ADMIN_URL` and
  drops it, so they never touch yours. `npm test` runs them behind the same network block
  as `dev:lane`: a test that tried to call the outside world would fail.
- **Browser tests** (`tests/e2e/`, Playwright) share one database and one app server per
  run: global setup builds the database (`srca_e2e_…`) and starts the app on a free port, and
  global teardown drops it, so two runs side by side never meet; `*.desktop.spec.js` files
  run in desktop Chrome, the rest on a phone size (Pixel 7). They include the brief's
  10-entry airplane-mode test of the field app, accessibility scans (axe) of every screen,
  and keyboard-only walkthroughs.
- What each test file covers is in its first lines; what each requirement is proved by is
  in `docs/REQUIREMENTS_STATUS.md`.

## A map of the folders

| Folder | What is in it |
|---|---|
| `server.js` | Start-up: checks the database has every migration's columns, then starts the app and the background jobs |
| `src/app.js` | The Express app: security headers, sessions, CSRF, rate limits, then the routers |
| `src/config.js` | The only place that reads environment variables (and checks them at start-up) |
| `src/routes/` | One router per area: `public.js` and `site/` (the website), `admin/` (each admin area), `api/` (the field app's and the admin's JSON APIs), `auth.js` (sign-in) |
| `src/services/` | The work itself, one file per subject (`projects.js`, `review.js`, `crm.js`, `email.js`, `sync.js` for the field app, `public-safe.js` for what may leave the site, …) |
| `src/views/` | EJS templates: `public/`, `admin/`, `email/`, `layouts/`, `partials/` |
| `src/content/` | The content registry: every public word and picture, by page |
| `src/admin/` | The admin's sidebar and tabs (`nav/`), old-address redirects, the Data → Tables definitions, Select more |
| `src/jobs/` | Background jobs (check-ins, holidays, costs, the weekly summary, project updates, …), run on a schedule under a database lock |
| `src/middleware/` | Sign-in and roles (`roles.js` is the permission map), CSRF, rate limits, errors |
| `public/` | Files served as they are: `css/`, `js/` (`site/`, `admin/`, `map/` for the Home tour), `field/` (the field app), `brand/`, `fonts/`, `vendor/` (MapLibre and Lenis, committed so deploys need no build) |
| `db/` | `schema.sql` (the whole database), `roles.sql`, `seed.sql` (reference data), `seed-demo.sql` (example data), `migrations/` (changes for an existing database), `erd.md`, `normalization.md` |
| `scripts/` | The npm scripts' code: database set-up and migrations, `create-admin`, the deploy zip, brand export, performance measuring, the content loaders |
| `tests/` | `api/` (API tests), `e2e/` (browser tests), `helpers/`, `fixtures/` |
| `docs/` | Every document (next section) |
| `infra/` | How production on AWS is built and changed, as CloudShell commands, and its IAM policies |
| `brand/` | The logo files and the brand guide |
| `twa/` | Notes and the Bubblewrap manifest for the Android wrapper of the field app (the Android project itself is kept outside git) |
| `.ebextensions/`, `.platform/` | Elastic Beanstalk settings and nginx configuration |

## Where the other documents are

| Document | What it is for |
|---|---|
| [`docs/ADMIN_GUIDE.md`](docs/ADMIN_GUIDE.md) | How staff use every screen, in plain steps (also shown inside the admin) |
| [`docs/ADMIN_NAVIGATION.md`](docs/ADMIN_NAVIGATION.md) | Every admin screen's address, and where every old address goes |
| [`docs/DECISIONS.md`](docs/DECISIONS.md) | Every decision made where the specification was silent or was changed, with who decided and why (§101 onward: the final polish) |
| [`docs/REQUIREMENTS_STATUS.md`](docs/REQUIREMENTS_STATUS.md) | Every client requirement, its status and its evidence |
| [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) | What could go wrong, the controls, the tests that prove them, the risks accepted |
| [`docs/TRUST.md`](docs/TRUST.md) | The same, short, for SRCA: why the system can be trusted |
| [`docs/RUNBOOK.md`](docs/RUNBOOK.md) | Operations: deploys and rollback, health checks, troubleshooting, secrets, the launch and hand-over checklists |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | The AWS diagram and how a request travels from the internet to the database |
| [`docs/infrastructure.md`](docs/infrastructure.md) | The accounts, DNS records and what production was built with |
| [`docs/COSTS.md`](docs/COSTS.md) | What it costs to run each month, and why |
| [`docs/DB_ROLES.md`](docs/DB_ROLES.md) | The database roles and their grants |
| [`docs/PRIVACY_POLICY.md`](docs/PRIVACY_POLICY.md), [`docs/ACCESSIBILITY.md`](docs/ACCESSIBILITY.md) | The drafts behind `/privacy` and `/accessibility` (SRCA approves them), and the accessibility measurements |
| [`docs/AI_PLAN.md`](docs/AI_PLAN.md), [`docs/AI_USE_DISCLOSURE.md`](docs/AI_USE_DISCLOSURE.md) | The AI features (the quarterly report is built), and the team's record of its own AI use |
| [`docs/BUILD_CONFIGURE_BUY.md`](docs/BUILD_CONFIGURE_BUY.md) | Why this was built rather than bought |
| [`docs/CONVENTIONS.md`](docs/CONVENTIONS.md) | Code contracts and the test ids the browser tests use |
| [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md), [`docs/TOUR_COMPARISON.md`](docs/TOUR_COMPARISON.md) | Page speed on slow 3G, and the Home map tour checked against its prototype |
| [`docs/REDESIGN_HANDOVER.md`](docs/REDESIGN_HANDOVER.md) | The hand-over notes of the December 2026 admin redesign |
| [`infra/README.md`](infra/README.md), [`infra/DB_INIT.md`](infra/DB_INIT.md), [`infra/iam/README.md`](infra/iam/README.md) | Building and changing production, step by step |
| [`brand/BRAND_GUIDE.md`](brand/BRAND_GUIDE.md) | Logo use, colours, fonts, photography and writing |
| [`db/erd.md`](db/erd.md), [`db/normalization.md`](db/normalization.md) | The data model |
| [`twa/README.md`](twa/README.md) | The Android app |

## Deploys, in outline

Production is AWS in Sydney (`ap-southeast-2`): Elastic Beanstalk behind a load balancer,
RDS PostgreSQL 17 reachable only from the app and CloudShell, Secrets Manager, SES, and
Cloudflare DNS. Everything is done by pasting blocks into AWS CloudShell; no access keys
exist. A deploy is, in short:

1. If the release adds a file to `db/migrations/`, apply it to production **first**, from
   the database bundle of the same commit (`npm run bundle:db`, then
   `node scripts/db-init.mjs --migrate db/migrations/<file>.sql` in CloudShell). The app
   refuses to start on a database missing a migration, so a forgotten one fails the deploy's
   health check instead of serving broken pages. Migrations only add; a file is never
   edited once it is on `main`.
2. `npm run zip` makes `dist/srca-web.zip` from the files git tracks; Beanstalk deploys it
   one server at a time.
3. Run the post-deploy check (`npm run smoke` against the site, and `/api/health/deep`
   signed in).

The exact steps, the pending migrations in order, the environment and secrets, rollback
and the launch checklist are in [`docs/RUNBOOK.md`](docs/RUNBOOK.md) and
[`infra/README.md`](infra/README.md) step (k). Never run `db:reset` or the whole demo seed
against production.

## Security and privacy, in one section

Staff sign in with a password and a single-use 6-digit code; field staff with a password;
every admin route checks a role and a permission, and a test walks every route to prove it.
Forms carry CSRF tokens; the pages run under a strict content security policy with no
inline script and no third-party scripts (no analytics, no social media widgets). Personal
data (inquiries, consent records, exact project locations and GPS, field notes) never
reaches a public page, an email to the public, a flyer or the AI: a photo or story is public
only with recorded consent, and a withdrawal takes it down everywhere at once. Uploads are
checked by their bytes, stripped of location data, and published PDFs are refused if they
can run code. Every email can be unsubscribed from, or says why it can't. Secrets live only in
AWS Secrets Manager (a gitignored `.env` locally). Everything staff change is in an
append-only activity history. Details: [`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md);
what visitors are told: [`docs/PRIVACY_POLICY.md`](docs/PRIVACY_POLICY.md). Found a
security problem? Email the address in `/.well-known/security.txt` on the live site, not a
public issue.

## Who to contact

- **SRCA** (the owner of the site, its content and its accounts): through the Contact page
  of the website, or `contact@solomonriseandcare.org` once that mailbox exists.
- **The build team** (BYU INTEX 2026, led by Julian Miles): through the GitHub repository
  (`github.com/solomonriseandcare/solomonriseandcare`); `git log` shows who wrote what.
- **The accounts** (AWS, Cloudflare, Google Workspace, GitHub, the domain): listed with
  their owners in [`docs/infrastructure.md`](docs/infrastructure.md); the hand-over to SRCA is
  in [`docs/RUNBOOK.md`](docs/RUNBOOK.md), "Handing the accounts and the domain over to SRCA".

---

## Reference

### Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the app with `node --watch` (restarts on file changes) |
| `npm run dev:lane` | The same, with every outside call blocked, the built-in fake AI, emails to the log, no holidays or Cost Explorer calls |
| `npm start` | Start the app (`node server.js`; production does the same) |
| `npm run db:reset` | Drop and rebuild `DB_NAME` from `db/roles.sql`, `schema.sql` and `seed.sql`. Refuses production and any name not shaped like `srca` or `srca_<name>` |
| `npm run db:migrate [-- --check]` | Apply every `db/migrations/*.sql` file `DB_NAME` has not recorded, in name order (one transaction each); `--check` only lists them |
| `npm run seed:demo` | Add `db/seed-demo.sql` (example data, all marked `is_example`) to `DB_NAME`. Refuses a database holding any real project (its phase 9 would put example words on real indicators) unless `-- --i-mean-it` is given |
| `npm run create-admin -- --email …` | Print a one-time sign-up link for an admin (also the way back in if the only admin loses their phone and recovery codes) |
| `npm test` | API tests, behind the network block |
| `npm run test:e2e` | Browser tests (Playwright) |
| `npm run smoke` | Read-only check of a running server (`BASE_URL=https://… npm run smoke`) |
| `npm run zip` | `dist/srca-web.zip` for Elastic Beanstalk: only the files git tracks |
| `npm run bundle:db` | `dist/srca-db-init.zip`, to initialise or migrate the production database from CloudShell (`infra/DB_INIT.md`) |
| `npm run vendor` | Copy MapLibre 5.24.1, Lenis 1.2.3 and the fonts into `public/` (committed) |
| `npm run brand:export` | Render the logo files in `brand/` into every PNG, PDF and icon size |
| `npm run content:client [-- --apply]` | Publish SRCA's own text and photos into the site (a dry run without `--apply`; `docs/DECISIONS.md` §46) |
| `node scripts/load-srca-projects.mjs [--apply]` | Load SRCA's real programmes and figures (`docs/DECISIONS.md` §47) |
| `node scripts/db-init.mjs …` | Production only, from the bundle in CloudShell: build, check or migrate the database; `--seed-demo-only --phase N` loads one phase of the example data (`infra/DB_INIT.md`) |
| `node scripts/perf-all.mjs` | Measure every page on slow 3G (`docs/PERFORMANCE.md`) |

### Environment variables

The app reads only `process.env`, through `src/config.js`, which checks every value at
start-up. Locally `.env` supplies them (`.env.example` lists them all with a line each); in
production they are Elastic Beanstalk properties, and the secrets come from Secrets Manager.
Empty means unset.

| Name | What it is for | Default |
|---|---|---|
| `NODE_ENV` | `development`, `test` or `production` (secure cookies; stops at start-up if a secret is missing) | `development` |
| `PORT` | Port the app listens on | `8080` |
| `DB_HOST`, `DB_PORT`, `DB_NAME` | Where the database is | `localhost`, `5432`, `srca` |
| `DB_USERNAME`, `DB_PASSWORD` | The app's database login (always `srca_app`; the password is a secret) | `srca_app`, none |
| `DB_SSL` | `true` to require verified TLS to the database (RDS) | `false` |
| `DB_ADMIN_URL` | Local scripts and tests only: the Postgres superuser connection that creates databases | none |
| `DB_POOL_MAX` | Database connections per app server | `10` |
| `SESSION_SECRET`, `MFA_ENC_KEY`, `IP_HASH_SALT` | Session signing, the key that encrypts sign-in code secrets, the salt for hashing IP addresses (secrets) | random per run outside production |
| `PUBLIC_BASE_URL` | The public address used in emails and redirects | `http://localhost:<PORT>` |
| `STAFF_TZ` | Staff time zone | `Pacific/Guadalcanal` |
| `EMAIL_MODE` | `log` (write emails to the log) or `ses` (send; production only) | `log` |
| `MAIL_FROM`, `MAIL_FROM_NAME`, `MAIL_REPLY_TO` | Sender, its display name and the Reply-To address | `SRCA <contact@solomonriseandcare.org>`, none, none |
| `AWS_REGION` | Region for SES and Cost Explorer | `ap-southeast-2` |
| `EMAIL_LINK_SECRET` | Key for unsubscribe links (secret, 32+ characters) | derived from `SESSION_SECRET` |
| `ANTHROPIC_API_KEY` | The Claude API key for quarterly report drafts (secret; must start `sk-ant-`) | none: no AI, the template draft works |
| `AI_MODE` | `off`, `mock` or `live` (`live` only in production; `mock` refused there) | `live` in production with a key, else `off` |
| `AI_LIVE`, `AI_MOCK_SCENARIO` | A deliberate local trial of the real API; what the fake AI does | off, `success` |
| `AI_DAILY_DRAFTS`, `AI_MONTHLY_DRAFTS` | AI draft limits | `3`, `30` |
| `HOLIDAYS_FETCH` | `auto`, `on` or `off`: the Nager.Date call (`auto` = production only) | `auto` |
| `COST_EXPLORER` | `auto`, `on` or `off`: the daily AWS cost reading (`auto` = production only) | `auto` |
| `MAP_TILES_URL`, `MAP_TILES_ATTRIBUTION` | Satellite tiles for the staff and field maps (a secret, it holds a key), and their credit | none (the island map) |
| `TWA_PACKAGE_NAME`, `TWA_SHA256_FINGERPRINTS` | The Android app's identity for `/.well-known/assetlinks.json` | `org.solomonriseandcare.field`, empty |
| `ADMIN_EMAIL` | Default email for `npm run create-admin` | empty |
| `MFA_EXEMPT_EMAILS` | Staff emails that sign in with a password alone, no sign-in code (DECISIONS §166, the judges' demo login). Delete it when grading ends | empty: every staff account needs a code |

Test-only: `E2E_PORT`, `E2E_DB_NAME` (must start `srca_e2e`) and `E2E_KEEP_DB=1` choose
where a browser test run lives; `BASE_URL` points `npm run smoke` at a server.

### Known limits

The ones that matter day to day; the full list with reasons is in
[`docs/REQUIREMENTS_STATUS.md`](docs/REQUIREMENTS_STATUS.md),
[`docs/THREAT_MODEL.md`](docs/THREAT_MODEL.md) ("Accepted risks") and
[`docs/DECISIONS.md`](docs/DECISIONS.md) §127.

- **No screen reader has been used** on the site, the admin or the field app; the automated
  checks test the markup screen readers rely on (`docs/ACCESSIBILITY.md`).
- **The Pijin words in the field app are a first draft** for SRCA's team to check
  (`public/field/strings.json`).
- **Rate limits and the per-address password lock are kept in each app server's memory**, so
  with two servers a client can get up to twice a limit; the code lock and the email caps
  are in the database.
- **The field app's version** (`APP_VERSION` in `public/field/version.js`) is bumped by
  hand; any change to a file in `public/field/` needs a bump, or phones keep the old app.
- **The satellite map is online only** (Esri's terms forbid storing tiles).
- **SRCA's own facts** (the meaning of each public number, goals, the privacy policy and
  accessibility statement) need SRCA's approval before launch; the Website editor marks
  every part that still needs SRCA's content.
