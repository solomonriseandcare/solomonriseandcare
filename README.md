# SRCA web: public website, staff admin and field app

Version 1.0, the first release of the web system for **Solomon Rise & Care Association
(SRCA)**, a nonprofit charitable association in the Solomon Islands. SRCA had no website
before this one, so there is nothing to upgrade or migrate.

One Express app serves three surfaces:

| Surface | Address | For |
|---|---|---|
| Public website (scroll-map tour on Home) | `/` | Donors, funders, partners |
| Admin (Dashboard, Inquiries, Projects, Website, University board, Team, Activity history, Data, Spending & traffic, Settings) | `/admin` | The owner and US staff |
| Field app (offline-first PWA) | `/field/` | Field staff on Android phones |

**Build status: all nine build phases are built** (Foundation; Check-in plans and the
field app; Review → public; Public site, CMS and brand; Map tour and pin editor; CRM and
the Data screen; University project board; Deploy; Hardening). What is left before
launch needs people rather than new code: deploying this build to production, the
real-phone demo, the usability run with an SRCA staff member, SRCA's approvals and the
switch to the custom domain (`docs/RUNBOOK.md`, "Acceptance runs" and "Launch
checklist"). The core loop runs end to end:
field staff record visits, numbers, notes and photos with consent on a phone with no
signal; every post arrives exactly once and waits in **Projects → To review**; an editor
approves it (never their own); the approved, dated numbers update Our impact, Our work,
business pages, project pages and the map tour on Home (a scroll
journey from island to island, one stop per featured project, whose pins appear only
once their project has an approved entry);
and visitors send inquiries through one shared form on every Get involved, Donate and
Contact page, which stores them, sends the auto-reply and notifies the owner; staff
then follow up in **Inquiries** (messages, contacts with several emails and a manual
merge, statuses, notes, calls and signed email replies, a Late mark on inquiries waiting
over 5 working days, a weekly summary email, spam kept, never deleted). Every word, image,
button and menu label on the public site is editable by the owner in **Website** (one
screen: the page itself with section-level parts, drafts, Preview, Publish and earlier
versions; Header & footer; the image picker), and each project's Website section and
Website → Projects on the website choose which projects the map tour visits and in what
order. The logo and brand kit (`brand/`, `npm run brand:export`) are in place as a first draft
for the team to refine. Admins can also list, search, view, add, change and delete
rows in every table on **Data → Tables**, through the same rules as the main
screens. The **University board** lets SRCA post open problems for university student
teams: teams apply on the website with a PDF proposal, reviewers score each application
against the problem's weighted criteria (with a conflict-of-interest box), an admin
approves or declines it, and an approved team is funded milestone by milestone, sending
a progress report for each from its own private page; no money moves in the system.
Admins can read everything the system records (sign-ins, publishes, reviews, CRM and
Data screen changes) in **Activity history**, which can't be changed or deleted.
Production (phase 8) was built in AWS on 2026-12-01 and answers only at a hidden
preview address until launch; that preview still runs a build from before phase 9.
Phase 9 added Activity history, the performance budgets (met on every public page,
measured locally before main's site changes of 2026-12-01 were merged in), an accessibility audit of the public site, the admin and the field
app, the threat model, the database roles document and the remaining documents.
With the demo seed alone, public pages show honest placeholders that the owner
replaces in the admin ("Needs SRCA content"; Website → Live pages lists each one). SRCA's own
text, photos, programs and figures are published by two loaders (`npm run
content:client`, then `node scripts/load-srca-projects.mjs`; DECISIONS §46, §47), whose
few best guesses (start dates, map points, goal wording) are listed in §47.

## Architecture

A single Node.js 24 / Express 5 app renders every page on the server with EJS and
serves small vanilla JavaScript modules and hand-written CSS from `public/` (no
framework, bundler or build step). All data lives in PostgreSQL 17, reached through
Knex as the least-privileged `srca_app` role; images and PDFs are stored in the
database too, and sessions live there so any number of app instances can share them.
The public site reads only published, approved data through SQL views; every visible
word and image on it comes from a CMS registry (`src/content/`) whose blocks and lists
are versioned in the database, so the owner edits them in the admin (a same-origin
editor frame over the real page in `?edit=1` mode) and publishes or restores them, with
an optional admin approval step; a content-coverage test fails the build if any visible
text escapes the registry. The shared inquiry form posts to `/inquiries`, which applies
the §15 spam rules and stores a CRM record, contact and inquiry before emailing the
auto-reply and the owner; the CRM screens (`/admin/crm`) read and answer them, with one
business-day clock (`src/services/holidays.js`: Mon–Fri in the staff time zone minus US
public holidays, refreshed daily from the Nager.Date API into the `holidays` table and
never fetched during a request) deciding which inquiries are overdue for the list, the
CRM's Replies panel, the exports and the 08:00 digest. The Data screen (`/admin/data`) is one generic
screen driven by `src/admin/tables.js`, whose writes go through the main screens'
services so versions, rules and the audit log still apply. Field staff use an
offline-first PWA at `/field/` (vanilla ES modules, a service worker and IndexedDB) that
keeps posts, photos and consents on the phone and sends them through idempotent APIs
(`/api/field/*`) whenever there is signal; check-in plans set in the admin tell the
phone what each project needs and when, and a nightly job writes the dates. Staff
review each post in the admin; only approved entries feed the public figures, which are
computed by SQL views (`v_public_results`, `v_project_results`, `v_pillar_results`,
`v_business_figures`, `v_project_progress`) rather than typed in, and photos and stories
reach the public only through consent-aware views and services, so a withdrawal hides
them everywhere at once. Home's scroll-map tour is the Appendix C prototype ported into
ES modules (`public/js/map/`): pure timeline and camera maths in `core.js` (shared with
the pin editor and Node tests), a canvas renderer (loaded by `boot.js` once the
stylesheets are in) drawn from the inline pin data and the bundled coastline, then
self-hosted Lenis and MapLibre after first paint (MapLibre skipped on slow connections); it polls `GET /api/public/map-pins` (ETag, 304) every
30 s, so a pin published in `/admin/map` reaches open pages within a minute. The
university board (`src/services/board.js` for staff, `src/services/portal.js` for
applicants) reuses the same pieces: applications arrive through a multipart form with the
inquiry form's spam rules and become CRM records and contacts; each application has one
private portal link (`/get-involved/universities/my/:token`, 32 random bytes stored only
as a SHA-256 hash, 90 days), replaced by every email the team is sent; proposal PDFs and
report files are private board records in the same `media` tables, never usable on the
public site; the weighted score is computed by SQL when read, never stored; and the
daily `milestones.report_due` job (07:00 staff time) asks teams for their report 14
days before each milestone is due. In
production the app runs on Elastic Beanstalk behind an Application
Load Balancer in `ap-southeast-2`, with Amazon RDS, SES for email and Secrets Manager
for secrets (see Deploy below).

## External API (IS 403)

The course requires the app to call at least one external API. Ours is the
**Nager.Date public holidays API** (free, no key):

| | |
|---|---|
| Endpoint | `GET https://nagerholidays.com/api/v4/Holidays/US/{year}`; fallback `GET https://date.nager.at/api/v3/PublicHolidays/{year}/US` (the legacy address) |
| Code | `src/services/holidays.js` (`refreshHolidays`), with a comment at the call explaining the decision |
| When it runs | The `holidays.refresh` job, daily at 03:00 UTC, and once at boot while the `holidays` table is empty. It fetches this year and next. It is **never** called during a page request |
| Why we need it | SRCA promises inquirers a reply within 5 *business* days. US staff don't work on federal holidays, so the CRM's overdue flag and Replies panel, the CSV exports and the 08:00 digest skip them, without anyone typing in a holiday list each year |
| Where the data goes | Upserted into the `holidays` table (insert and rename only, never delete), then read from the database |
| If it fails | 5-second timeout per call, then the fallback address. On failure the stored holidays are kept; with none stored, business days count weekends only. A request never waits on, or fails because of, the API |
| Tests | `tests/api/holidays.test.js` and `tests/api/crm.test.js` (API mocked) |

Amazon SES, which sends the app's email in production (`EMAIL_MODE=ses`), is a second
external API call.

**The admin and field app redesign (December 2026).** On 2026-12-01 Julian walked
through every admin screen and the field app and approved two prototypes; the admin and
the field app were rebuilt from his brief (DECISIONS §64 to §91; the old-to-new address
map is `docs/ADMIN_NAVIGATION.md`, the how-to is `docs/ADMIN_GUIDE.md`). The admin is a
sidebar of eleven areas with a Dashboard and count badges instead of a top bar, Home and
Needs review; Projects has one page per project with one Save, indicators chosen per
project, a goal or "Ongoing since" for progress and several check-ins (each an Entry,
Photos or Story, every so often or once; DECISIONS §100); reviewing an
entry decides each photo's use and consent, and Send back needs a reason; the Website
editor is one screen with section-level parts, staging, Preview and Publish and no
approval queue (Activity history can undo a change); Inquiries is a small CRM with
contacts that have several emails, a manual merge and one signature on every email,
sent from contact@; Team gains Field app help; Data becomes an insights page (the table
editor is kept as Data → Tables); Spending & traffic shows AWS costs and page views
counted without personal data. The field app has one projects screen, Add entry
(the check-ins due now, then Photos, Entry, Story), To do (one row per check-in), Your entries, Settings with a Pijin draft, Contact us and
a satellite map (Esri, online only). The public site changes only where project progress,
About's partners and Donate's Give online come from. Production needs
`2026-12-02-admin-field-redesign.sql` applied before this release is deployed, and
`2026-12-03-users-last-seen-updated-at.sql` right after it (see Deploy).

## What works now (feature status)

Statuses: **Built, tested** (automated tests cover it) · **Built** (checked another
way, or with a limit the row names) · **Written** (documents) · **Deferred** (not in
version 1.0, by decision) · **Not built, by design**. What still needs people is under
Known issues.

| Area | Status | Notes and evidence |
|---|---|---|
| Repository, config, scripts | Built, tested | `src/config.js` validates every variable at boot; `npm run db:reset`, `db:migrate`, `seed:demo`, `create-admin`, `vendor`, `zip`, `smoke`. `tests/api/health.test.js` |
| Database: roles, schema, seed | Built, tested | `db/roles.sql`, `db/schema.sql` (74 tables, 12 views, every §5.2 table), `db/seed.sql` (roles, pillars, provinces, countries, project types, metric definitions, check-in templates, settings), `db/seed-demo.sql` (six example projects with plans and check-ins, plus approved example entries, placeholder pictures, consents, stories and business figures; all `is_example`). `db:reset` rebuilds from empty and can run twice in a row. `db/migrations/2026-12-01-after-4af5c83.sql` brings the production database built on 2026-12-01 (commit `4af5c83`) up to the current schema in place, applied once with `db-init --migrate`, followed by `2026-12-01-individual-donor-label.sql`, phase 9's `2026-12-01-p9-view-grants.sql` (every view read-only for `srca_app`) and `2026-12-01-website-image-framing.sql` (four nullable columns for image framing, DECISIONS §62) and the redesign's `2026-12-02-admin-field-redesign.sql` and `2026-12-03-users-last-seen-updated-at.sql` (DECISIONS §90), in that order, then `2026-12-02-team-inbox.sql` once the contact@ mailbox exists; production has the first three, and the image framing file is the next to apply there; checked against a copy of that build (`infra/DB_INIT.md`, "How this was tested") |
| ERD and normalization | Built | `db/erd.md` (Mermaid, full and by area), `db/normalization.md` (UNF to 3NF per table), generated from the live catalog |
| Sign-in, MFA, recovery codes | Built, tested | Two-step sign-in, TOTP (single-use codes), 10 hashed recovery codes, re-check before sensitive actions; 5 wrong passwords lock the account for that address only (15 minutes, doubling up to 24 hours), 5 wrong codes lock the account (DECISIONS §92); bcrypt on worker threads. `tests/api/auth.test.js`, `tests/api/auth-hardening.test.js`, `tests/api/password-hashing.test.js` |
| Team and Field app help (DECISIONS §76, §82) | Built, tested | Team → **People**: name, role, projects and last active (`users.last_seen_at`); a person's panel with email, phone, sign-in set-up, projects and entries sent, **Change role**, **Send new invite** (also the password reset), **Deactivate**, sign out all devices, reset sign-in codes, withdraw invite, edit details (admins change emails). **Invite someone** as Field staff, Admin or View only (`editor` kept for existing accounts as "Website editor"). Team → **Field app help**: the field app's Contact us messages (`field_help_messages`, private `help_picture` pictures), Reply by email (`field_help_replies`, signed), Send new invite, New / Answered, the Team badge. `tests/api/team.test.js`, `tests/api/field-help.test.js` |
| Roles (admin, editor, viewer, field) | Built, tested | `src/middleware/roles.js` capability map from §4. `tests/api/roles.test.js` |
| Sessions | Built, tested | Postgres sessions; 12 h idle for staff, 30 days for field-only accounts, and an absolute limit of 7 days (staff) or 90 days (field-only) from sign-in; cookie `__Host-srca.sid` in production (`srca.sid` locally, the old name carried over until 2027-03-02, the deploy day plus the 90-day longest session); a visitor's GET stores no session (the form token is a signed `srca.csrf` cookie, 24 h), and a session row is written only when a POST must keep something; ID regenerated at sign-in and after MFA; an expired form shows an editable "This form has expired" page with a way back (DECISIONS §92) |
| CSRF, security headers, HTTPS fallback | Built, tested | Synchronizer token for signed-in people and a signed double-submit token for visitors, Origin/Referer check, field-API exemption; helmet with the §15 CSP; HSTS on the custom domain; `Permissions-Policy` on every response, `X-Robots-Tag: noindex` on staff, field, sign-in, applicant and API addresses, `public/robots.txt`, `/.well-known/security.txt`, uniform error bodies and bodiless redirects (DECISIONS §92). `tests/api/csrf.test.js`, `health.test.js`, `harden-surface.test.js` |
| Rate limits | Built, tested | Sign-in, forms (inquiries and applications each with their own counts; only accepted posts count toward the per-email limit, and 30 posts an hour per IP per form bound the rest), portal links (3 an hour per IP and per email), field APIs, media (1200 requests and 512 MB a minute per IP), portal progress reports, and a backstop of 600 a minute per IP for visitors (per-instance memory store); email caps counted in the database (DECISIONS §92). `tests/api/auth.test.js`, `forms.test.js`, `portal.test.js`, `rate-limits.test.js`, `harden-surface.test.js`, `harden-uploads.test.js` |
| Audit log | Built, tested | Append-only at the database level; sign-ins, MFA, user and role changes, publishes, settings, projects and plans, review decisions (`report.*`), consents and withdrawals (`consent.*`), stories, business profiles and numbers, website content (`content.*`: publish, approval, send back, list changes), photos and files (`media.*`), documents (`document.*`), the CRM (`crm.*`, including `crm.export_csv` with the filter and row count), the university board (`application.submit`, `board.*`: problems, criteria, reviews and conflicts, decisions, milestones, reports, releases, the public-site toggle) and every Data screen write (`data.create`, `data.update`, `data.delete`). Entries about CRM records, contacts, inquiries and notes name the columns that changed but keep no personal values; a deleted email log row or university application keeps only its ids, status and (for an application) its kind (DECISIONS §54). Read in Administration → Activity history (below). `tests/api/activity.test.js`, `data-screen.test.js`, `crm.test.js` |
| Versions service (drafts, publish, restore) | Built, tested | One implementation for every publishable table (§5.1). `tests/api/versions.test.js` |
| CMS registry and helpers | Built, tested | Every public string and image is a registry key (`src/content/pages/*.js`); edit and preview modes; "Needs SRCA content" placeholders. `tests/api/cms.test.js`, `pages.test.js` |
| Content coverage (§8.1, §21.1 #13) | Built, tested | Every public route (found from the app's routers, dynamic addresses from links the site prints) is rendered as a visitor, as staff, with example data hidden, with the owner's own entries filled in, with form errors and on the sign-in steps; any visible text, image, illustration, alt/title/aria-label/placeholder or tab title outside a `data-cms-key` / `data-cms-source` element fails. `tests/api/content-coverage.test.js` |
| Settings (four tabs, DECISIONS §85) | Built, tested | **Your account** (name, phone, email read-only, change password, move the sign-in code app, recovery codes, sign out everywhere), **Notifications** and **Display** (per person, `user_preferences`, not audited), **Organization** (admins: the team inbox, audited). Removed from the screen with fixed values: example data off, no approval step, Monday to Friday, `Pacific/Guadalcanal`, field photo 1600 px / 0.7, 14 days ahead, Wi-Fi-only off, field sign-in codes off (changeable only on Data → Tables → Settings). The settings service is unchanged (typed, range-checked, audited). `tests/api/settings.test.js`, `settings-account.test.js`, `settings-preferences.test.js`, `settings-organization.test.js`, `preferences.test.js` |
| Public layout: top bar, menus, footer | Built, tested | Brand-kit logo and favicons; hover (120 ms open, 300 ms close), click and keyboard menus (About and Get involved, each repeating its own page first; no Home item and no Donate item, DECISIONS §43, §49), the phone Menu panel with a focus trap; works without JavaScript. `tests/e2e/foundation.spec.js`, `tests/e2e/nav.spec.js` |
| Public pages (§6.3) | Built, tested | Every §6.3 page with its content as CMS blocks and lists: Home (the map tour of the featured projects with "Help with this project" on each card, every other project as a dot, three headline figures), About (mission with What we do and Our values, history beside a photo of the founders, Our founders, board and leadership, Organization details with team size and contact details, partners from the CRM; board and partners are left out while empty, DECISIONS §48), Our impact, Our work per pillar, a page per business (the Our businesses list now redirects to Our impact, DECISIONS §49), Accountability (legal status, where the money goes, published documents by category, data and consent), Contact (named people, a plain message form with nothing about money, DECISIONS §49), Get involved (a short introduction, then the shared form with every kind of inquiry in a drop-down), Donate (one form in three steps: a featured project or where it's needed most, the ways to give, the donor's details; the "no payments" note, an optional "Give online" button), the University project board (open problems taking applications, funded teams with their milestone progress), project pages, Privacy and Accessibility (drafts for SRCA review). Project pages are a dashboard (photos, results, progress, location; DECISIONS §49). Placeholders where SRCA must supply facts. `tests/api/public-pages.test.js`, `public-pages-data.test.js`, `tests/e2e/a11y-public.spec.js` |
| Shared inquiry form (§6.3, §15) | Built, tested | One partial on every form page: Get involved with every kind of inquiry in a drop-down (no "Other"), Donate's three steps ("I'm getting in touch as: Individual donor · Change"), and Contact's plain message (name, email, phone, country, message), filed as "Other" with nothing about money (DECISIONS §49); conditional fields (organization, giving range, university and program) shown by script and always present without it; required consent box and privacy link; country and US state lists; an optional project list, which `?project=` preselects. `POST /inquiries`: CSRF, rate limit, zod, honeypot, signed render time (3 s to 24 h), link and repeat rules; suspected spam is stored and flagged, never refused; repeat submitters are matched by email; auto-reply and owner notification. `tests/api/forms.test.js` (§21.1 #11) |
| Website editor (§8.3, DECISIONS §78) | Built, tested | One Website screen: the page list (Projects on the website, every public page, Header & footer, Other words), the page itself with every editable part outlined (a part = one registry section or one list; click, or Tab and Enter), and a panel (text with bold, italic, list and link; pictures uploaded or chosen with the image picker, a description and framing: the picture with a ring to click, drag or move with the arrow keys, and previews in the shapes that place uses, part of the draft, DECISIONS §100). Parts from data are marked "From projects". Drafts, lists included, until **Publish**; "N unpublished changes"; **Preview** at laptop and phone widths; Draft / Live; earlier versions. `tests/api/content-api.test.js`, `tests/api/website-editor.test.js`, `tests/e2e/owner.spec.js` (§21.2 owner flow) |
| Publishing and Undo (§8.5, §8.7, DECISIONS §77) | Built, tested | No approval queue: anyone who may publish publishes (the approval setting is gone and fixed off). Publish shows a summary first and refuses known problems (guardrails of §8.7: required fields, image descriptions, field-photo consent, lengths, sanitized rich text, link warnings). Every publish in Activity history with before and after; **Undo** there puts back the earlier version and publishes it (admins and Website editors). `tests/api/content-api.test.js`, `tests/api/website-undo.test.js`, `tests/api/activity.test.js` |
| Header & footer, documents, partners and Give online (§8.6, DECISIONS §78, §79) | Built, tested | Header & footer (logo, site names, accent colour with the contrast rule, menu and footer words) in the Website editor; Accountability's documents on the Accountability page (PDF, title, category, period; on or off the website at once); About's partners as a website list (name, logo, https link); Donate's Give online link as a block (https only, empty = no button); both filled once from the CRM partners and the old setting on the first boot. Emails moved to Inquiries → Automatic emails. `tests/api/website-partners-giving.test.js`, `tests/api/content-api.test.js` |
| Image picker (was Photos & files, §8.4) | Built, tested | In the Website editor's panel and the project cover picker: search website images and usable field photos, or upload (resized in the browser to at most 1600 px with a 400 px thumbnail, no metadata; the server refuses larger ones), with a description first; framing for every picture (PR #8), in the editor's panel, a project's Website section and Projects on the website (DECISIONS §100). `tests/api/media-library.test.js`, `tests/api/image-framing.test.js` |
| "Needs SRCA content" marks (§8.8) | Built, tested | Neutral sentences in public; a yellow "Needs SRCA content" mark on each such part in the Website editor (replacing the count on admin Home and Live pages). `tests/api/cms.test.js`, `tests/api/public-pages.test.js` |
| Logo and brand kit (§6.5) | Built, tested | `brand/` full and icon logos in colour, black and white (editable SVG), `brand/BRAND_GUIDE.md` (clear space, minimum sizes, palette with contrast table, fonts, one-colour print, photo style), `brand/LICENSE.md`; `npm run brand:export` renders 42 PNGs, 6 PDFs, favicons, the apple-touch icon and the PWA icons into `public/brand/v1/` and `public/field/icons/`, deterministically. `tests/api/brand-files.test.js` |
| Colour contrast (§6.4, §21.1 #14) | Built, tested | Every text and UI colour pair the test can place on every public page (with and without script, at three widths), the admin screens, the field shell and the field app's drawn screens meets WCAG AA; coral is never small text on a light background. 31 selectors drawn only by scripts (on the merged tree) are covered by the axe scans instead. `tests/api/contrast.test.js` |
| Accessibility audit (§16, §21.2) | Built, tested | axe (WCAG 2.0, 2.1 and 2.2 A and AA): no violation of any impact on every public page (Pixel 7 and desktop), every kind of admin screen reached by links as admin, editor and viewer (167 screens as admin on a desktop, 168 on a Pixel 7), 27 further admin states, and the field app's screens, sheets and banners; target sizes (24 px, 48 px in the field app), visible and uncovered focus on every Tab stop, the keyboard alone for every public page and the four §21.4 tasks. No screen reader was used. `docs/ACCESSIBILITY.md`, `tests/e2e/a11y-public.spec.js`, `a11y-staff.spec.js`, `a11y-staff.desktop.spec.js`, `keyboard.desktop.spec.js` |
| Public results (§5.3) and `/api/public/results` | Built, tested | Every public number comes from approved, non-withdrawn entries through SQL views, with "As of" the latest counted visit date; example data only while `show_example_data` is on; public progress bars count approved check-ins only; signed-in staff get "Where does this number come from?" on every figure. `tests/api/public-results.test.js` (§21.1 #6), `public-pages-data.test.js`, `metrics.test.js` |
| To review (§9.7, DECISIONS §74) | Built, tested | Projects → To review: every waiting entry as a card, newest first, Waiting / Sent back / Approved and a project filter; per photo Website OK / No and People shown No / Yes with the consent that covers them (pick, or record one inline), feeding `v_media_public_usable`; Approve; Send back only with a reason (zod and the CHECK `field_reports_needs_changes_has_comment`). The entry page (`/admin/entries/:id`) keeps Reject, Withdraw, Correct and the conflict chooser; nobody approves their own entry (§21.1 #4). `tests/api/review.test.js`, `tests/api/review-photos.test.js`, `tests/e2e/project-review.desktop.spec.js` |
| Dashboard and count badges (§9.2, §9.3, DECISIONS §75) | Built, tested | `/admin` is the Dashboard for every admin-site role: new inquiries, entries to review, new applications, this month's hosting cost (admins and viewers), page views over 7 days, field app help and the latest website changes. Count badges on Inquiries, Projects, University board and Team replace Needs review, shown only to people who can act on them and equal to their tab and list counts (`src/services/badges.js`, one query per page). `tests/api/admin-shell.test.js`, `tests/api/dashboard.test.js` |
| Tags & indicators (§9.6, DECISIONS §70) | Built, tested | Projects → Tags & indicators: both lists with how many projects use each, Rename (an indicator's own page: name, unit, what it means, how entries add up), + New, Remove (retire with `retired_at` when in use, delete when not, Bring back); an indicator's On website switch needs SRCA's definition. Indicators are chosen per project (`project_indicators`, What workers report, Required). `tests/api/tags-indicators.test.js`, `tests/api/indicators.test.js`, `tests/api/metrics.test.js` |
| Consent at review and in Stories (§9.9, DECISIONS §74) | Built, tested | Staff record or pick the consent that covers people in a photo on the review card, and a story's consent on its Confirm consent page; a child needs a parent or guardian (zod and a CHECK). The consent page and **Record a withdrawal** stay at `/admin/consent/:id`: one transaction hides the photos (404), withdraws stories, moves pins and website images to another picture, audited (§21.1 #8). `tests/api/consent-withdrawal.test.js`, `tests/api/review-photos.test.js`, `tests/api/field-stories.test.js`, `tests/e2e/core-loop.spec.js` |
| Stories and business profiles (§9.6) | Built, tested | Projects → Stories: every story with its project, where it came from, consent (On file / To confirm) and an On website switch (only with consent on file). Field stories wait there until staff confirm consent; staff can write one with its consent. Names only when allowed; a story's `about_name` never public. Business name, text, photo, stage and start date; figures read-only from approved entries. `tests/api/stories.test.js`, `businesses.test.js` |
| Media serving (`/media/:id`, §11.4) | Built, tested | Visitors get a file only while it is publicly usable (else 404); staff see any file, field accounts their own and their projects'; strong ETags, thumbnails, PDFs as downloads, a sandboxing CSP on every file. `tests/api/media-serving.test.js` |
| Admin sidebar (DECISIONS §75) | Built, tested | One sidebar of eleven areas in the brief's order (`src/admin/nav.js`), tabs under each page title, a Menu button and drawer below 64rem, the person with View the website, Open the field app and Sign out at the foot, Help with this screen in every page header, per-person display preferences (text size, high contrast, reduce motion). Every removed address answers 301 (`src/admin/redirects/`, `docs/ADMIN_NAVIGATION.md`). `tests/api/admin-shell.test.js`, `tests/e2e/admin-shell.spec.js`, `tests/e2e/foundation.spec.js` |
| Email (log and SES), templates and the signature (DECISIONS §81) | Built, tested | `EMAIL_MODE=log` locally; every email sent from `MAIL_FROM` (`contact@solomonriseandcare.org`) with the optional `MAIL_REPLY_TO`; one editable signature on every email (`{name}` = the sender of a reply, "The SRCA team" on automatic emails) with an optional inline logo; every template's wording in Inquiries → Automatic emails; new templates for field app help, entries to review and new university applications; every send in `email_log`. The four applicant emails and "new portal link" carry a fresh portal link. SES production access was granted on 2026-12-01. `tests/api/email.test.js`, `forms.test.js`, `crm.test.js`, `board.test.js`, `portal.test.js` |
| Background jobs | Built, tested | Advisory-locked runner: `invites.expire` (hourly), `email_log.prune` (weekly), `checkins.generate` (02:00 staff time), `holidays.refresh` (03:00 UTC, and once at boot while the table is empty), `milestones.report_due` (07:00 staff time), `digest.send` (the weekly summary, Mondays 08:00 staff time), `notify.entries` (every 15 minutes: entries to review) and `costs.fetch` (06:00 UTC: AWS costs, only when Cost Explorer is on). `tests/api/jobs.test.js`, `checkins.test.js`, `holidays.test.js`, `email.test.js`, `board.test.js`, `spending.test.js` |
| Health checks | Built, tested | `GET /api/health` (load balancer), `GET /api/health/deep` (admins: database and proxy check) |
| Projects (DECISIONS §73) | Built, tested | Projects → All projects (photo, name and address, tags, field team, progress, Showing / Archived, ★ Featured, waiting); one page per project with a section list that follows the scroll: Basics, Location, Field team, What workers report, Progress, Check-ins, Website, Entries, Stories; **one Save** in one transaction with the stale-page check (409); + New project. `tests/api/projects.test.js`, `tests/api/project-page.test.js`, `tests/e2e/project-page.desktop.spec.js` |
| Check-ins: several per project (§9.6, DECISIONS §72, §100) | Built, tested | The project page's **Check-ins** is a short list, one row per check-in: a name, a type (Entry, Photos or Story: the field form it opens), how often (once on a date, every week, 2 weeks, month or 3 months) and a starting day, with Remove and + Add a check-in, saved in the page's one Save through the history-safe rule services (past check-ins keep their earlier version; Remove keeps them). They drive the field To do list and Add entry's "Due now" rows; a post without a check-in links itself to the earliest due one of its own type. Numbers stay per project (indicators, §70). No schema change; the generator, skips and `v_checkins` are unchanged; templates left the admin. `tests/api/checkins.test.js`, `tests/api/project-schedule.test.js`, `tests/e2e/field-checkins.spec.js` |
| Project progress: a goal or ongoing (DECISIONS §71) | Built, tested | `projects.progress_mode`: a goal (one of the project's indicators, a target, an optional date: "105 of 150 wash stations" with a `<progress>` bar, approved entries only) or ongoing ("Ongoing since 2025" and the latest update's date), from `v_project_goal_progress`, on All projects, the project page, Data, the public project page's Progress card and the project cards on Our work and Our impact. Replaces the check-in bar. `tests/api/goal-progress.test.js`, `tests/api/public-progress.test.js`, `tests/api/public-pages-data.test.js` |
| Field app (offline PWA, DECISIONS §66, §67, §100) | Built, tested | `/field/`, version `2.1.1`: one Projects screen with search, Due / Late tags and a ! for an entry sent back; a project with its photos, satellite location, address with Copy and Directions, its next check-ins ("Next:") and entries; **Add entry** with the project's check-ins under "Due now" (each opens its own form, linked, with the photos it needs and a × to unlink), then Photos, Entry (the project's indicators, required ones checked offline and on the server) or Story; Fix with "Why it came back"; a Menu with To do (sent back, then one row per check-in: late, the next 14 days), Your entries, Settings (text size, high contrast, English or Pijin, Wi-Fi only) and Contact us. Works with no signal after the first visit; photos resized and re-encoded on the phone (no EXIF or GPS leaves it), no questions about photos; GPS that never blocks a post; outbox with automatic and Background Sync; a second person on the same phone never sees or sends the first person's items. Words in `public/field/strings.json` (English and a Pijin draft). `tests/e2e/offline.spec.js` (the 10-entry airplane-mode test, §21.2), `tests/e2e/field-users.spec.js`, `tests/e2e/field-app.spec.js`, `tests/api/field-*.test.js` |
| Field sync APIs | Built, tested | `GET /api/field/bootstrap` (ETag and 304; a superset of the old answer, so old phones keep working), `POST /reports` and `/reports/:id/revisions` (with `form`: entry, photos or story; checked against the project's indicators; an entry links itself to the check-in it answers), `PUT /photos/:id`, `POST /help` (Contact us), `PUT /prefs` (language and text size); every write is idempotent by its client id; posts arrive `pending_review`. `tests/api/field-*.test.js` (§21.1 #1 to #3, #5) |
| Photo checks and storage | Built, tested | JPEG only by its bytes; EXIF, XMP, IPTC and anything after the image's end are refused; SHA-256 checked; stored in Postgres (`media_blobs`) as pending review. `tests/api/field-photos.test.js` |
| Photos without questions on the phone (DECISIONS §66) | Built, tested | The field app asks nothing about who is in a photo; every photo stays off the website until staff decide at review (§74). Old phones that still send consents keep working. `tests/api/field-photos.test.js`, `tests/api/review-photos.test.js` |
| Map tour on Home (§7) | Built, tested | The Appendix C prototype ported, not rewritten: the same timeline, camera, easing, cards, pins, snapping, Lenis, HUD, rail, outro and canvas fallback, measured equal to the prototype at 41 scroll positions on 1440×900 and 390×844 (`docs/TOUR_COMPARISON.md`). Added per §7.8: numbered pins, a connector line and card notch, dimming, two-way highlight, live region. Server-rendered Featured projects (works without JavaScript), a still layout in edit mode, a "Reduce motion" toggle, "Load detailed map" on slow connections, example badges, every word from the CMS. `tests/e2e/tour.spec.js` (every stop by scrolling, rail and previous/next; Show on map; reduced motion; connector and numbers), `tests/api/map-art.test.js`, `tests/api/public-pages.test.js`, `tests/api/contrast.test.js`, `tests/api/content-coverage.test.js` |
| Public pins API (§11.1) | Built, tested | `GET /api/public/map-pins`: GeoJSON in tour order, only pins that pass the §7.10 gate (published, project published with an approved entry and a location, card text, example data only when allowed), points rounded to 2 decimals, strong ETag and 304, 30 s cache; Home embeds the same body. `tests/api/pins.test.js` (§21.1 #7) |
| Featured projects and the tour order (§9.5, DECISIONS §73, §78) | Built, tested | A project's Website section: Featured on the home page map (the pin published at once, shown publicly once the project has an approved entry and a location), card text and cover; Website → Projects on the website: every project's switches, card text and the tour order (drag, or Move up and Move down). The pin editor at `/admin/map` was removed (301). `tests/api/project-page.test.js`, `tests/api/pins.test.js` |
| Project pages' static map | Built, tested | A small canvas map of the project's rounded public area (`public/js/site/static-map.js`, drawn by `canvas.js`'s `drawStaticMap`). The slot is checked by `tests/api/public-pages-data.test.js`; the drawing (basemap to every edge, the pin at the centre, the screen's pixel ratio) by `tests/e2e/static-map.spec.js` on a Pixel 7 |
| Inquiries: Messages (§9.4, DECISIONS §80) | Built, tested | Every inquiry newest first with All / New / Replied / Spam and kind filters; New (not answered) and Late (past the working-day limit) in words; a message with its contact, kind, project and page, the conversation, Reply (signed, starting texts), contact status (a free choice), Answered another way (a call or meeting), spam kept and Not spam. `tests/api/crm.test.js`, `tests/e2e/inquiries.desktop.spec.js` |
| Inquiries: Contacts and merge (§9.4, DECISIONS §80) | Built, tested | Everyone SRCA heard from; several emails and phones per contact (`crm_contact_emails`, `crm_contact_phones`, one Main each, email unique), name, kind, status, notes and history; + Add a contact; **Merge** two by hand (`srca_crm_merge` moves every child row); **Delete** for privacy (admins, fresh sign-in code). Owners, the pillar filter and the partner listing are retired. `tests/api/crm.test.js`, `tests/api/crm-merge.test.js` |
| Intake matching (§9.4) | Built, tested | Every website form creates a contact or adds to the one with any of its emails (case-insensitive); nothing detects duplicates automatically (the "add as another contact" suggestion is retired). `tests/api/forms.test.js`, `tests/api/crm.test.js` |
| Reply limit and the holidays API (§9.4, §14) | Built, tested | Working days Monday to Friday in Solomon Islands time minus US public holidays from `holidays` (the Nager.Date v4 API with v3 as fallback, 5 s timeout, keeps stored data on failure, weekends only as the last resort); an inquiry past the limit (5 working days unless changed in Inquiries → Automatic emails) is Late; a reply or a logged call answers it. `tests/api/holidays.test.js`, `crm.test.js` (§21.1 #9) |
| Weekly summary and staff notifications (§9.4, §12, DECISIONS §81) | Built, tested | Each person chooses which staff emails they get (role defaults until they do); team alerts also go to the team inbox. The weekly summary (Mondays 08:00 staff time) lists what each person's role can act on; entries-to-review emails at most every 15 minutes. `tests/api/email.test.js`, `inquiries-emails.test.js`, `settings-preferences.test.js`, `jobs.test.js` |
| Spreadsheet downloads (§9.4, DECISIONS §86) | Built, tested | Data → Download a spreadsheet: inquiries, contacts, field entries and projects; admins only, a fresh sign-in code, a row-count confirmation, UTF-8 with a BOM, formulas neutralized (§55), audited; no exact GPS, address, story name, hashed IP or spam. The old CRM export addresses answer 301. `tests/api/csv.test.js` (§21.1 #9), `tests/api/roles.test.js` |
| Data: insights and Tables (§9.14, DECISIONS §86) | Built, tested | `/admin/data`: charts with a period (inquiries by week and kind, where they came from, reply speed, entries per month, each field worker, project progress, page views, most-viewed projects), server-drawn SVG with a "Show the numbers" table; `/admin/data/tables` (admins): the generic table editor of §9.14, every per-table address unchanged. `tests/api/insights.test.js`, `tests/api/data-screen.test.js` (§21.1 #12), `tests/e2e/data-spending.desktop.spec.js` |
| Activity history (§9.12, DECISIONS §84) | Built, tested | `/admin/activity`: Everything / Website / Projects / Inquiries / Team, newest first (routine sign-ins under More filters); choosing an item shows what happened beside the list (before and after, the reply sent, the entry approved, the invite sent) with **Undo** on website changes; admins see everything, Website editors only website changes; read-only, no download; labels kept for every past action (`HISTORIC_ACTIONS`). `tests/api/activity.test.js`, `tests/e2e/activity.spec.js` |
| Spending & traffic (DECISIONS §87) | Built, tested | `/admin/spending` (admins and viewers): hosting cost this month from AWS Cost Explorer (copied once a day into `aws_cost_cache`; a linear month-end estimate; the US$70 budget line; plain categories), cost by month, Cloudflare's free plan, page views over 30 days and the most-viewed pages. "Not connected yet" until the instance role may call `ce:GetCostAndUsage`; admins' Check now at most once an hour. `tests/api/spending.test.js`, `tests/e2e/data-spending.spec.js` |
| Page views without personal data (DECISIONS §88) | Built, tested | A middleware counts GETs of known public pages that answer 200 or 304, from non-bot browsers with nobody signed in, into `page_view_counts (path, day, views)`, flushed every 30 s; no cookie, IP, user agent or session is stored. `tests/api/page-views.test.js` |
| Satellite map, online only (DECISIONS §68) | Built, tested | Esri World Imagery tiles (`MAP_TILES_URL`) in the field app's project location and the admin's Location section; a small viewer of our own (no library), CSP `img-src` for the tile host on `/field/` and `/admin` only; no tile is ever cached by the service worker; offline or unset, the island map with the exact point, the address and the coordinates. `tests/api/map-tiles.test.js`, `tests/api/field-map-tiles.test.js`, `tests/e2e/satmap.spec.js` |
| Exact location and address, staff only (DECISIONS §69) | Built, tested | `projects.exact_lat/exact_lon/address`, set on the project page; a trigger derives the public point (2 decimals); never in a public view, page, API or download. `tests/api/location.test.js`, `tests/api/public-privacy-guard.test.js` |
| University board: open problems and scoring guides (§9.10) | Built, tested | `/admin/board`: admins add and edit problems (title, summary, details, pillar, skills, funding, open and close days in staff time, status) with weighted criteria (name, description, weight, highest score; move up and down); a problem opens only with a criterion; a scored criterion can't be removed. Editors read the board and score; viewers can't open it (§4). `tests/api/board.test.js` |
| University board: applications, scoring and decisions (§9.10) | Built, tested | List filtered by problem and status, with "waiting for my review / a decision" (chips New, Scoring, Funded, Declined, Finished work, and a panel beside the list since the redesign, DECISIONS §83); detail with team, university, program, advisor, proposal and its PDF, reviews and the CRM record. Score each criterion 0 to its maximum with comments and a recommendation; drafts never count; a conflict of interest blocks scoring (page, service and database) and removes earlier scores; the weighted score (to one decimal) appears once a review is submitted. Admins approve or decline (a note is needed to decline) once, emailing the team a fresh portal link and noting it on the CRM record; link the team to a project or create one; Show on the public site. `tests/api/board.test.js`, `tests/e2e/university.spec.js` |
| University board: milestones, progress reports and funds (§9.10) | Built, tested | Admins add milestones (title, due day, US$ amount) to approved teams; planned → report due (14 days ahead, daily job) → report sent → approved → funds released (day and reference), or cancelled; committed and released totals per team and board-wide; Mark as completed. Progress reports appear under their milestone and in the Applications list's waiting count (admins): Accept approves the milestone, Request changes lets the team send it again. No payment is processed anywhere. `tests/api/board.test.js`, `portal.test.js`, `tests/e2e/university.spec.js` |
| Public application form and applicant portal (§9.10) | Built, tested | `/get-involved/universities/apply/:problem`: the §9.10 fields plus country (and US state) for the CRM record, a PDF proposal up to 10 MB checked by its bytes, the consent box; works without JavaScript; the inquiry form's spam rules (suspected spam is kept as a flagged CRM inquiry, its file dropped) and rate limits; creates or matches the university CRM record and contact by email; confirmation email with the portal link. `/get-involved/universities/my/:token`: status, decision note, milestones with due dates, amounts and states, and a progress report form (text plus up to 3 PDF, JPEG or PNG files, 10 MB each; photos stripped of location data in the browser and refused with metadata on the server) once a milestone is due; "Email me a new link" (rate-limited, same answer whether or not the email matched); replaced, expired and unknown links answer 410 with a way to ask for a new one; never cached or indexed. `tests/api/portal.test.js`, `tests/e2e/university.spec.js` (application through decision to an accepted progress report, with axe scans of the applicant's pages) |
| University board files | Built, tested | Proposals and report files are kept in Postgres as private board records: never in the media library, never usable on the public site, served by `/media/:id` only to admins and editors (404 for everyone else), refused if their id is typed into a website picture, a partner logo or an Accountability document; deleting an application, milestone or report on the Data screen soft-deletes its files and audits each. `tests/api/portal.test.js` |
| Deploy to AWS (§17) | Built; running at a hidden preview, not yet on the custom domain | The CloudShell runbook `infra/README.md` (network stack `infra/vpc.yaml`, RDS, secrets, IAM, Beanstalk with environment secrets, health checks, SES, Cloudflare DNS with DMARC, the IS 404 outputs, first admin, deploys and rollback, secret rotation, teardown, the restore test), `infra/DB_INIT.md` with `scripts/db-init.mjs`, `infra/iam/`, `.ebextensions/01-options.config`, `.platform/nginx/`, `docs/RUNBOOK.md`, `docs/COSTS.md`, `docs/ARCHITECTURE.md`. Production was built from it on 2026-12-01 (`docs/infrastructure.md`, "Production environment"): it answers only at `https://preview-rl9vjv.solomonriseandcare.org`, where `http://` is redirected to `https://`; the restore test passed the same day (`docs/RUNBOOK.md`). The apex and `www` still show the placeholder; `infra/README.md`, "What is not verified", lists what is still unchecked. Checked locally as well: `db-init --migrate`, which applies a file from `db/migrations/` to the built database once (`tests/api/db-migrate.test.js`), and the 2026-12-01 migration against a copy of that day's build (`infra/DB_INIT.md`, "How this was tested") |
| `/.well-known/assetlinks.json` (§11.1, §17.8) | Built, tested | Built from `TWA_PACKAGE_NAME` and `TWA_SHA256_FINGERPRINTS`, answered before the session layer with a 5-minute public cache; an empty fingerprint list until the Play app exists. `tests/api/well-known.test.js` |
| Android app (§17.8) | Built (sideloaded demo) | Google Play skipped for the Friday demo: a signed APK (Bubblewrap, package `org.solomonriseandcare.field`) is installed directly on demo phones; key fingerprint in `TWA_SHA256_FINGERPRINTS`. `twa/README.md` |
| Performance budgets (§16, §10.12) | Built, measured locally (before the merge with main's site changes; the merged site is to be measured again) | Every public page of phase 9 showed its heading and introduction within 4.68 s on the 3G preset with a 4× CPU slowdown (local, HTTP/2; budget 5 s, DECISIONS §50) and transferred at most 307 kB on its first load (budget 1 MB); Home drew the canvas map at 8.65 s, before Lenis and MapLibre; the field app's precached shell was 108.8 kB (budget 250 KB; `budgets.test.js` prints 114.5 kB on the merged tree, which adds `tasks.js`). The deployed preview has not been measured with these changes. Since then main's changes of 2026-12-01 (DECISIONS §45 to §49) removed five of the measured pages and changed About, Our impact, Contact, Get involved and Donate; `budgets.test.js` (bytes, images, caching) passes on the merged site, but its times have not been measured again. `docs/PERFORMANCE.md`, `scripts/perf-all.mjs`, `tests/api/budgets.test.js`, `static-assets.test.js` |
| Security review and documents (§15, §18, §20) | Built, tested | `docs/THREAT_MODEL.md` (the ten §15 threats with their controls, tests and remaining risk; `npm audit`), `docs/DB_ROLES.md` (every role and grant, checked by `tests/api/db-roles.test.js`), `docs/TRUST.md`; every view read-only for `srca_app` (DECISIONS §53); `tests/api/route-guards.test.js` (every mounted route's sign-in, role, field-header and CSRF guard), `production.test.js` (cookie flags, HSTS, CSP and the HTTPS redirect with `NODE_ENV=production`), `rate-limits.test.js`, `upload-metadata.test.js` (XMP) |
| Remaining documents (§20) | Written | `docs/ARCHITECTURE.md`, `docs/AI_PLAN.md`, `docs/BUILD_CONFIGURE_BUY.md` (with marked spaces for the team's research), `docs/AI_USE_DISCLOSURE.md` (a template), `docs/COSTS.md`, `docs/RUNBOOK.md`; checked by `tests/api/docs.test.js` |
| Online payments | Not built, by design | Donate pages end at the inquiry form and staff follow up; tax deductibility for US donors is not simple for an overseas NGO, and no page promises it. A "Give online" button appears only if staff set an https link in the Donate page's Give online part (Website editor) |
| AI features (triage, draft replies, donor updates) | Deferred | Team decision (DECISIONS §1); the plan, with human approval, the data each feature may see, a proposed service, its cost and outage behaviour and the 30-inquiry test, is `docs/AI_PLAN.md` |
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

### Updating a local database after a pull (migrations)

When a pull adds a file to `db/migrations/`, your existing local database is missing what
it adds. The server then refuses to start and says so ("The database is missing
media.focal_x: a migration in db/migrations/ has not been applied"). Apply what is
pending, keeping your data, then start the server again:

```sh
npm run db:migrate -- --check   # list applied and pending migrations, change nothing
npm run db:migrate              # apply every pending one, in name order
npm run dev
```

`db:migrate` uses `DB_ADMIN_URL` and `DB_NAME` from `.env` (so `DB_NAME=srca_yourname
npm run db:migrate` for your own database) and runs each file with the production runner
(`scripts/db-init.mjs --migrate`): one transaction per file, as `srca_owner`, recorded in
`schema_migrations` so it never runs twice. A failed file changes nothing; the message
says why. Every migration is safe on a database that already has its changes, so a
database built by `db:reset` simply records them. To start over instead (losing local
data), `npm run db:reset && npm run seed:demo`.

Applying a migration by hand with `psql` works but records nothing, so `db:migrate`
lists it as pending afterwards; running `db:migrate` then is harmless and records it.

Working next to teammates on one Postgres? Give yourself a database and port:
`DB_NAME=srca_yourname npm run db:reset`, then `PORT=2xxxx DB_NAME=srca_yourname npm run dev`.

**Trying the field app.** In the admin, invite someone with the **Field staff** role
(Team), add them to a project's **Field team** (Projects → All projects → a project → Field
team), then open `/field/` in Chrome on an Android phone or with the browser's phone
emulation and sign in. After the first visit it opens with no connection; posts wait on
the phone ("Saved on phone") and send when there is signal. An admin may also use the
field app, but sees only the projects whose field team includes them. On a phone the
field app needs HTTPS (or `localhost`) for the service worker and the camera.

**Trying the review loop.** Sent entries appear in the admin under **Projects → To review** (the
Projects badge counts them). Sign in as someone other than the sender, choose **Website:
OK** or **No** and **People shown** for each photo on the entry's card and **Approve**; Our impact, the project cards on
Our work and the business page then show the new figures with their "As of" date, and
the project's page shows them on its dashboard and the entry under Field updates (no "As of"
there, DECISIONS §49). Signed in, each figure has a "Where does this number come from?" link. Only
indicators an admin switched **On website** in **Projects → Tags & indicators** appear
on Our impact; the demo seed approves one example number.

**Trying the CRM.** Send the form on any Get involved, Donate or Contact page (a form
sent within 3 seconds of opening is kept as suspected spam, as are more than 3 links or
the same message from another address within 10 minutes). It appears in the admin
under **Inquiries** with its auto-reply and staff notification in the log
(`EMAIL_MODE=log`).
Each IP may send 5 forms an hour and each email 3; the counts live in the app's memory,
so restarting `npm run dev` resets them locally. On its first start with an empty
`holidays` table the app fetches this year's and next year's US public holidays from
the Nager.Date API; with no internet, business days count weekends only until the next
daily refresh. Admins also see **Data → Tables**, where every table can be looked up and
fixed.

**Trying the university board.** The demo seed adds two example open problems with
their scoring guides and two example applications (one approved, with milestones and a
progress report waiting) on the example university's CRM record. Apply to a problem
from Get involved → Universities (wait a few seconds before sending, as a person would;
the PDF is required). The confirmation email, with the team's private link, is written
to the log (`EMAIL_MODE=log`). In the admin, **University board** → the application:
score it (editors and admins), then **Approve** with a note and **Add a milestone**
(one due within 14 days turns to Report due at once and emails the team). Open the
newest link from the log to send the progress report, then accept it in the admin and
record the release of funds. Each email to the team carries a new link and the earlier
one stops working, so always follow the newest. The seeded example applications' links
are random values nobody holds, so to see the applicant's side, make your own application.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | Start the app with `node --watch` (restarts on file changes) |
| `npm start` | Start the app (`node server.js`; Beanstalk's Procfile does the same) |
| `npm run db:reset` | Drop and rebuild `DB_NAME` from `db/roles.sql`, `schema.sql` and `seed.sql`. Refuses production and any name not shaped like `srca` or `srca_<name>` |
| `npm run db:migrate [-- --check]` | Apply every `db/migrations/*.sql` file `DB_NAME` has not recorded yet, in name order, with `scripts/db-init.mjs --migrate` (one transaction each, as `srca_owner`, recorded in `schema_migrations`); `--check` only lists applied and pending files. Keeps the data. Refuses production (see Deploy) |
| `npm run seed:demo` | Add `db/seed-demo.sql` (example data, all marked `is_example`) to `DB_NAME`: the six example projects with their check-in plans, check-ins dated around today (overdue, due, upcoming and skipped), approved example field entries with placeholder pictures, consents, stories and business figures (so the public data pages have something to show), and an example field account and editor who are invited only (no password; an admin sends the invite again from Team) |
| `npm run create-admin -- --email …` | Print a one-time sign-up link for an admin (also the way back in if the only admin loses phone and recovery codes) |
| `npm run content:client [-- --apply]` | Publish SRCA's own text (`scripts/client-content/content.js`) as new versions of the About, Accountability, Contact and Our work blocks (page introductions stay empty, as the team chose; About's mission and history edited for one voice, DECISIONS §48), and load SRCA's photos from `--content-dir` (default `../team-inputs/client-materials`, never in git) into the media library as approved website images. A dry run unless `--apply`. Running it again changes nothing already in place and never replaces text someone published in the editor since (reported as "edited", exit status 1; `--overwrite-edits` replaces it). `--text-only` / `--photos-only` do one half; `--list-files` prints the files it reads. Start the app once against the database first. Production: `infra/README.md` step (j2) |
| `npm run vendor` | Copy MapLibre 5.24.0, Lenis 1.2.3 and the fonts into `public/` (committed, so deploys need no build) |
| `npm run brand:export` | Render `brand/*.svg` with Playwright's Chromium into `public/brand/v1/` (PNG at 16, 32, 48, 180, 192, 512 and 1024 px, a one-page PDF of each variant, `favicon.svg`, `favicon-32.png`, `apple-touch-icon.png`, PWA icons) and `public/field/icons/`, and rewrite the generated logo section of `db/seed.sql`. Unchanged artwork produces identical files. When the artwork changes, bump `BRAND_VERSION` in the script first (published brand files are cached for a year) |
| `npm test` | API tests (`node:test` + supertest), four files in parallel, each on its own throwaway database |
| `npm run test:e2e` | Playwright end-to-end tests (Chromium, "Pixel 7") on a freshly rebuilt database |
| `npm run smoke` | Read-only check of a running server (`BASE_URL=https://… npm run smoke`); used after deploys and in the restore test |
| `npm run zip` | Write `dist/srca-web.zip` for Elastic Beanstalk: only the files git tracks, so no `node_modules`, `.env`, `dist` or worktrees (commit or `git add` a new file first) |
| `npm run bundle:db` | Write `dist/srca-db-init.zip` for initialising and later migrating the production database from a CloudShell VPC environment: `scripts/db-init.mjs`, the SQL files and every `db/migrations/*.sql`, the RDS certificate bundle and its own copy of `pg`. It unpacks the zip outside the repository and loads `db-init` from there as a check, and prints the migrations it carries and the zip's SHA-256 (`infra/DB_INIT.md`) |
| `node scripts/db-init.mjs [--check \| --seed-demo \| --migrate db/migrations/<file>.sql]` | Production only, run from that bundle in CloudShell (TLS to RDS, passwords from Secrets Manager): build the empty database from `roles.sql`, `schema.sql` and `seed.sql` in one transaction (refuses a database that has tables), or with `--migrate` apply one migration to the built database in one transaction as `srca_owner` and record it in `schema_migrations`, refusing a file already applied (exit status 2). `--check` reports, including the migrations applied; `--help` lists the other modes (`infra/DB_INIT.md`, "Applying a migration") |
| `node scripts/load-srca-projects.mjs [--apply] [--as EMAIL]` | Load SRCA's real programmes and figures (`scripts/srca-projects/data.js`) in place of the example data: turns Show example data off, writes, orders and approves the public numbers, adds the programmes as published projects with tags, cover photos and check-in plans, records the deck's figures as approved baseline entries, features three on the map and publishes the remaining website text. A dry run unless `--apply`; safe to run again. Run it after `content:client` (`docs/DECISIONS.md` §47) |
| `node scripts/make-demo-images.mjs` | Redraw the demo seed's placeholder pictures (flat illustrations, no people) with Playwright's Chromium and write them into `db/seed-demo.sql` |
| `node scripts/art-export.mjs` | Rewrite the generated "map illustrations" section of `db/seed.sql` from the six §7.9 scenes in `public/js/map/art.js`, so they are in the media library. Run it after changing `art.js` |
| `node scripts/perf-3g.mjs <path> [runs]` | Load a page on Chrome's "3G" preset with a 4× CPU slowdown and print first paint, largest paint (and whether it is text), when the tour's map draws and the bytes transferred (`BASE=` the server, default `http://localhost:8080`; `VERBOSE=1` prints the waterfall). Results go in `docs/PERFORMANCE.md` |
| `node scripts/perf-all.mjs [runs]` | Run `perf-3g` over every public page, a project, a business, an application form, `/login`, a 404, the field app and (with `PERF_EMAIL`, `PERF_PASSWORD`, `PERF_TOTP_SECRET` for a local test account) `/admin`; prints the median, pass or fail for 1 MB and 5 s, and the machine's load (`OUT=file.json` keeps every run, `ONLY=/about,/field/` picks pages) |
| `node scripts/h2-front.mjs [port] [backend]` | A local HTTP/2 front for measuring as the load balancer serves pages: TLS with a self-signed certificate made in memory at start-up (nothing written to disk), forwarding to the app |
| `node scripts/make-hero-variants.mjs` | Write the 640, 960 and 1400 px WebP copies of the starting banner photos in `public/img/heroes/` with Playwright's Chromium. Run it after replacing one of those JPEGs |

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
| `MAIL_FROM` | Sender of every email: `contact@solomonriseandcare.org`, the team mailbox, where replies land (DECISIONS §81). On Beanstalk it is the bare address, because property values may not contain `<`, `>` or `&` (`infra/README.md` f.3); SES's domain identity already covers it | `SRCA <contact@solomonriseandcare.org>` |
| `MAIL_FROM_NAME` | Optional sender name shown with a bare `MAIL_FROM`, e.g. `Solomon Rise and Care Association` (letters, digits, spaces and `. , ' -` only, at most 80) | none |
| `MAIL_REPLY_TO` | Optional Reply-To address on every email; production: `contact@solomonriseandcare.org` | none (no Reply-To header) |
| `COST_EXPLORER` | `auto`, `on` or `off`: whether the app reads AWS costs from Cost Explorer once a day for Spending & traffic (US$0.01 a call; the instance role needs `ce:GetCostAndUsage`, `infra/iam/README.md`). `auto` is on only when `NODE_ENV=production`, so development and tests never call AWS | `auto` |
| `PUBLIC_BASE_URL` | Public origin for links in emails and redirects, e.g. `https://solomonriseandcare.org` | `http://localhost:<PORT>` |
| `STAFF_TZ` | Staff time zone (an IANA name) for schedules, the weekly summary and working days. The `staff_time_zone` settings row wins once the database is readable; it is no longer on the Settings screen (DECISIONS §85) | `Pacific/Guadalcanal` |
| `MAP_TILES_URL` | Satellite map tiles for the field app and the admin (staff pages only): a template with `{z}`, `{y}` and `{x}` and the provider's key, e.g. `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=…` (Esri World Imagery, online only, DECISIONS §68). Secret: on Beanstalk an environment secret (`srca/prod/app` key `map_tiles_url`), because property values can't hold `{`, `}` or `?`. Its host is allowed in `img-src` on `/admin` and `/field/` responses only. Unset: no satellite; the simple island map shows. A change reaches field phones with the next `APP_VERSION` | none |
| `MAP_TILES_ATTRIBUTION` | The provider's credit on the satellite map; built in for an Esri host | none (Esri's credit for an Esri host) |
| `TWA_PACKAGE_NAME` | Android package name of the Play wrapper | `org.solomonriseandcare.field` |
| `TWA_SHA256_FINGERPRINTS` | Comma-separated signing-key fingerprints for `/.well-known/assetlinks.json`; in production, the Play app signing key (`twa/README.md`) | empty |
| `ADMIN_EMAIL` | Email `npm run create-admin` uses when `--email` is not given | empty |
| `DB_POOL_MAX` | Optional: database connections per app instance; keep instances × this under the database's limit | `10` (tests: 3) |
| `DB_ADMIN_URL` | Local scripts and tests only: Postgres superuser URL for creating databases. Never set on Beanstalk | none |

Test-only: `E2E_PORT` (default: a free port in 20000-29999, never 8080) and
`E2E_DB_NAME` (default `srca_e2e_<pid>_<random>`; must start with `srca_e2e`, because the
run drops and rebuilds it) choose where an end-to-end run lives; `E2E_KEEP_DB=1` keeps
its database afterwards. `BASE_URL` points `npm run smoke` at a server.

## Tests

```sh
npm test                                   # 1759 API tests in 102 files, about 1 minute
npx playwright install chromium            # once, before the first E2E run
npm run test:e2e                           # 123 end-to-end tests in 29 files, about 21 minutes
npx playwright test tests/e2e/offline.spec.js   # only the airplane-mode test (about 1.6 min)
```

API tests (`tests/api/`, run four files at a time) each create a database named
`srca_test_<pid>_<random>` and drop it afterwards (leftovers from crashed runs are swept
on the next run), so they never touch your database. Sign-in in tests goes through the
real `/login` → `/mfa` pages. The files, by area:

- **Sign-in, roles and security:** `auth.test.js` (sign-in, MFA, recovery codes,
  invites, sessions, the audit trail), `auth-hardening.test.js` (the per-address
  password lock, session-counted code re-checks, absolute session lifetimes, `__Host-`
  cookies and the carry-over, visitor form tokens without a session row, the open
  redirect, identical answers for real and unknown emails; DECISIONS §92),
  `password-hashing.test.js` (bcrypt on worker threads, the busy gate), `csrf.test.js`
  (§21.1 #10), `roles.test.js`, `route-guards.test.js` (every mounted route's sign-in,
  role, field-header and CSRF guard), `rate-limits.test.js`, `production.test.js` (the
  app with `NODE_ENV=production`: cookie names and flags, HSTS, CSP, the HTTPS
  redirect), `harden-surface.test.js` (robots.txt, security.txt, Permissions-Policy and
  X-Robots-Tag, uniform errors, NUL characters, the statement timeout, the backstop
  limit, short public caches), `harden-uploads.test.js` (the media byte budget and
  cache, portal report uploads, the pixel cap, the email caps including the shared
  staff alert budget, board records hidden from viewers), `upload-metadata.test.js`
  (XMP refused on every upload path), `health.test.js`, `well-known.test.js`,
  `zip-bundle.test.js` (`npm run zip` never packs another checkout, a secret or
  `node_modules`).
- **Database and migrations:** `db-roles.test.js` (every claim in `docs/DB_ROLES.md`),
  `db-migrate.test.js` (the runner, and a fresh build equal to a migrated one),
  `redesign-migration.test.js` (the three redesign migrations on a pre-redesign copy),
  `data-screen.test.js` (Data → Tables: `tables.js` matches the database, every table's
  list, view, create, update and delete or its documented reason; §21.1 #12).
- **Admin shell:** `admin-shell.test.js` (who opens the admin, each role's sidebar, page
  headers, tabs and the Admin guide's anchors), `admin-redirects.test.js` (every old
  address answers 301, no screen links to one, and each is listed in
  `docs/ADMIN_NAVIGATION.md`), `badges.test.js`, `dashboard.test.js`, `charts.test.js`.
- **Projects and review:** `projects.test.js`, `project-page.test.js` (one Save, the
  exact spot staff-only, the goal), `project-indicators.test.js`,
  `project-schedule.test.js` (several check-ins per project), `indicators.test.js`,
  `tags-indicators.test.js`, `goal-progress.test.js`, `checkins.test.js` (§21.1 #5),
  `location.test.js`, `review.test.js` (nobody approves their own entry, §21.1 #4),
  `review-photos.test.js` (photo publicity from the review, Send back needs a reason),
  `field-stories.test.js`, `stories.test.js`, `businesses.test.js`,
  `consent-withdrawal.test.js` (§21.1 #8), `metrics.test.js`, `pins.test.js` (§21.1 #7,
  and the Featured switch).
- **Field app:** `field-access.test.js` (§21.1 #3), `field-bootstrap.test.js`,
  `field-forms.test.js` (required indicators on the server, the 60-photo cap, Fix),
  `field-reports.test.js` (§21.1 #1), `field-photos.test.js` (§21.1 #2),
  `field-client.test.js` (the phone's own rules, To do and both languages, run in
  Node), `field-help-intake.test.js` (Contact us, one staff email per sender per 15
  minutes), `field-map-tiles.test.js`, `map-tiles.test.js` (the tile settings and the
  per-path CSP), `satmap-math.test.js`.
- **Website and content:** `website-editor.test.js`, `website-lists-staging.test.js`,
  `website-partners-giving.test.js`, `website-documents.test.js`,
  `website-undo.test.js`, `content-api.test.js`, `cms.test.js`, `versions.test.js`,
  `image-framing.test.js`, `media-library.test.js`, `media-serving.test.js`,
  `content-coverage.test.js` (§21.1 #13: every public word is CMS text or marked data),
  `client-content.test.js` (`npm run content:client`), `srca-projects.test.js`
  (`scripts/load-srca-projects.mjs`), `brand-files.test.js`, `accent.test.js` (the §6.4
  accent rule the Brand check and the server share), `map-art.test.js`,
  `page-banners.test.js`.
- **Public site:** `pages.test.js`, `public-pages.test.js` (every §6.3 page, and the
  Privacy and Accessibility texts in step with `docs/`), `public-pages-data.test.js`,
  `public-results.test.js` (§21.1 #6), `public-progress.test.js` (goal, ongoing,
  completed and planned lines), `public-privacy-guard.test.js` (exact points,
  addresses, GPS and story names never public), `forms.test.js` (§21.1 #11),
  `portal.test.js` (the University board's public half), `budgets.test.js` (§16 page
  weights), `static-assets.test.js`, `contrast.test.js` (§21.1 #14: every colour pair,
  public, admin and field app).
- **Inquiries, Team, Activity, Data, Settings:** `crm.test.js` (intake matched by any
  email, replies, the Late mark; §21.1 #9), `crm-merge.test.js`,
  `inquiries-emails.test.js` (Automatic emails and the signature), `email.test.js`,
  `holidays.test.js`, `csv.test.js` (§21.1 #9: formulas neutralized, admin only, the
  MFA re-check), `team.test.js`, `field-help.test.js` (Team → Field app help),
  `board.test.js`, `board-panel.test.js`, `activity.test.js`,
  `activity-panel.test.js`, `activity-undo.test.js`, `insights.test.js`,
  `spending.test.js` (the cost page when Cost Explorer isn't connected),
  `page-views.test.js` (page views with no personal data), `jobs.test.js`,
  `settings.test.js`, `settings-account.test.js`, `settings-preferences.test.js`,
  `settings-organization.test.js`, `preferences.test.js`.
- **Documents:** `docs.test.js` (what §20 asks each document to contain, the figures
  they quote, no stray placeholders).

Each E2E run (`tests/e2e/`) picks its own free port and builds its own database with
the demo seed and test accounts, starts `node server.js`, and drops the database at the
end; its server log, traces and screenshots are in `test-results/<database>/`. Specs
named `*.desktop.spec.js` run in desktop Chrome, the rest on a Pixel 7.

- **Public site:** `foundation.spec.js` (every public page in the layout, the menus, the
  owner's first sign-in, axe), `nav.spec.js` (the top bar's menus with hover, click and
  keyboard), `a11y-public.spec.js` (axe on every public page and its interactive
  states), `tour.spec.js` (§21.2: the Home map tour at 1440×900 and on a Pixel 7,
  reduced motion), `static-map.spec.js` (a project page's small map is drawn),
  `keyboard.desktop.spec.js` (every public page and the four §21.4 tasks with the
  keyboard alone).
- **Field app:** `offline.spec.js` (the client's acceptance test, §21.2: 10 entries with
  EXIF-tagged photos made offline from To do, sent over a throttled connection that is
  cut halfway through a photo; exactly 10 posts and the right photos arrive, with no
  EXIF), `field-app.spec.js` (search, a project's location and entries, Fix, the menu,
  Settings and the Pijin switch), `field-checkins.spec.js` (several check-ins: To do,
  Add entry's "Due now", the linked forms), `field-contact.spec.js` (refused Contact us messages:
  Send again and Delete), `field-users.spec.js` (a second person on the same phone),
  `field-screens.desktop.spec.js` (every field screen at desktop size), `satmap.spec.js`
  (the satellite viewer and its island-map fallback).
- **The core loop and the owner:** `core-loop.spec.js` (a field post changes nothing
  public until it is approved; then the cards, figures and photo update, and a consent
  withdrawal removes the photo everywhere), `owner.spec.js` (Website → Home: change a
  heading and a picture, publish, then restore), `website-editor.spec.js` (the Website
  screen as the owner uses it), `website-framing.desktop.spec.js` (framing a picture in
  the editor, a project's cover and Projects on the website), `university.spec.js` (§19 phase 7: apply on a phone,
  score, decide, milestones, a progress report).
- **Admin screens:** `admin-shell.spec.js` and `admin-shell.desktop.spec.js` (the
  sidebar, the phone drawer, badges), `project-page.desktop.spec.js`,
  `project-review.desktop.spec.js` (Send back needs a reason, + Record new consent,
  Approve), `location-picker.desktop.spec.js` (the exact spot from the project page to
  the phone), `inquiries.spec.js` and `inquiries.desktop.spec.js` (§21.3 steps 8 and 9),
  `team-settings.spec.js`, `activity.spec.js`, `data-spending.spec.js` and
  `data-spending.desktop.spec.js`.
- **Accessibility of the staff screens:** `a11y-staff.spec.js` and
  `a11y-staff.desktop.spec.js` (axe, target size and a Tab walk on every kind of admin
  screen as admin, editor and viewer, and every field app screen, sheet and banner).

## Deploy

Production is AWS in `ap-southeast-2` (Sydney): Elastic Beanstalk (Node.js 24, behind an
Application Load Balancer, HTTP redirected to HTTPS), Amazon RDS for PostgreSQL 17
reachable only from the app and CloudShell, Secrets Manager for `DB_USERNAME`,
`DB_PASSWORD`, `SESSION_SECRET`, `MFA_ENC_KEY` and `IP_HASH_SALT` (delivered as
Beanstalk environment secrets), SES with DKIM, SPF and DMARC, and Cloudflare DNS for
`solomonriseandcare.org`. Everything is run by pasting blocks into AWS CloudShell; no
access keys are used.

| Document | What it covers |
|---|---|
| [`infra/README.md`](infra/README.md) | The ordered commands: (a) network stack from `infra/vpc.yaml`, (b) RDS, (c) secrets, (d) IAM, (e) database, (f) Beanstalk, (g) health checks, (g2) SES, (h) Cloudflare DNS, (i) saved configuration and IS 404 outputs, (j) first admin, (j2) SRCA's own text and photos, (k) deploys and rollback, (l) rotating secrets, (m) teardown, (n) the restore test |
| [`infra/DB_INIT.md`](infra/DB_INIT.md) | Running `db/roles.sql`, `schema.sql` and `seed.sql` from a CloudShell VPC environment with `npm run bundle:db` and `scripts/db-init.mjs`, and applying a migration from `db/migrations/` to the live database (`--migrate`) |
| [`infra/iam/README.md`](infra/iam/README.md) | The instance role and why each permission is there |
| [`twa/README.md`](twa/README.md) | The Google Play wrapper and `assetlinks.json` |
| [`docs/RUNBOOK.md`](docs/RUNBOOK.md) | Day-to-day operations: health checks, troubleshooting, the SES sandbox, the restore test record, the acceptance runs, the launch checklist, the hand-over checklist |
| [`docs/infrastructure.md`](docs/infrastructure.md) | What production was built with on 2026-12-01, the accounts and the DNS records |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | The deployment diagram and the traffic flow |
| [`docs/COSTS.md`](docs/COSTS.md) | The monthly cost range and its assumptions |

In outline: create the network and the database, initialise the database (for the
course demo with `seed-demo.sql` too; its example data is labelled as such and the
`show_example_data` setting hides all of it at launch), then `npm run zip` and create
the Beanstalk environment from `dist/srca-web.zip`. Never run `db:reset` against
production.

**Migrations before a deploy.** When a release adds a file to `db/migrations/`, apply it
to production **before** deploying that release, from the db-init bundle of the same
commit (`npm run bundle:db`, then in CloudShell `node scripts/db-init.mjs --migrate
db/migrations/<file>.sql`; `infra/DB_INIT.md`, "Applying a migration";
`infra/README.md` step (k)). `node scripts/db-init.mjs --check` lists what is applied.
The new version refuses to start on a database missing a migration's columns, so a
forgotten migration fails the deploy's health check instead of serving broken pages.
Pending for this release: `2026-12-01-website-image-framing.sql` (image framing,
DECISIONS §62), then `2026-12-02-admin-field-redesign.sql` (the admin and field app
redesign, DECISIONS §90; additive, the old app keeps working on it), then
`2026-12-03-users-last-seen-updated-at.sql` (a last-active write no longer moves
`users.updated_at`; before or after the deploy). Apply `2026-12-02-team-inbox.sql` only
once the contact@solomonriseandcare.org mailbox exists, even though it sorts before the
2026-12-03 file.
The redesign release also changes environment properties: `MAIL_FROM` and
`MAIL_REPLY_TO` to `contact@solomonriseandcare.org`, `STAFF_TZ` to `Pacific/Guadalcanal`,
and, once the ArcGIS key exists, `MAP_TILES_URL` as an environment secret; and the
instance role gains Cost Explorer's read permission (`infra/README.md` steps (d2) and
(k), `infra/iam/README.md`). Create the owner's first sign-up link with `create-admin` (step (j)), then
run `BASE_URL=https://solomonriseandcare.org npm run smoke` and open
`/api/health/deep` signed in to confirm the database and proxy settings. SRCA's own
text and photos are published afterwards with `npm run content:client` (step (j2)).

Production was built this way on 2026-12-01. Until launch it answers only at
`https://preview-rl9vjv.solomonriseandcare.org` (use that address wherever the
documents say `https://solomonriseandcare.org`); the launch checklist in
`docs/RUNBOOK.md` moves it to the custom domain.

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

**Before launch** (the full list is `docs/RUNBOOK.md`, "Acceptance runs" and "Launch
checklist"):

- **The deployed preview runs a build from before phase 9.** On 2026-12-01 it served
  field app version `1.0.0-p9.1`, without Activity history or the phase 9 changes.
  Deploy the release build (`infra/README.md` step (k)), run the post-deploy check, and
  measure the pages there again (`docs/PERFORMANCE.md`, "Still open"). Before phase 9
  the preview read 0.25–0.47 s slower than the same pages locally, so Home and the
  pages with the inquiry form (4.59–4.68 s locally) may read just over 5 s there;
  loading `forms.js` after the first paint is the next step for those pages.
- **People still have to run two checks:** the live demo on a real Android phone
  (§21.3), which also covers Background Sync with the app closed (Chromium refuses it in
  the E2E test's permission set), and the usability run with an SRCA staff member using
  only `docs/ADMIN_GUIDE.md` (§21.4). Record both in `docs/RUNBOOK.md`.
- **The custom domain is not switched yet.** `solomonriseandcare.org` and `www` still
  show the placeholder; HTTPS, the redirect and HSTS have been checked on the preview
  address only.
- **The production database needs the image framing migration.** The admin
  decluttering release (PR #8, DECISIONS §62) reads four new nullable columns, so
  `db/migrations/2026-12-01-website-image-framing.sql` must be applied with
  `db-init --migrate` before that release or any later build is deployed
  (`infra/README.md` step (k)0). Production already has the three earlier files; the
  last of them, `2026-12-01-p9-view-grants.sql`, revoked the two leftover view grants on
  2026-12-01 (DECISIONS §53).
- **The redesign release needs its own steps** (`docs/RUNBOOK.md`, Launch checklist):
  apply `2026-12-02-admin-field-redesign.sql` and `2026-12-03-users-last-seen-updated-at.sql`
  before deploying it; set `MAIL_FROM` and
  `MAIL_REPLY_TO` to contact@ and `STAFF_TZ` to `Pacific/Guadalcanal`; Julian creates the
  ArcGIS key for `MAP_TILES_URL` (until then the field app and admin show the simple
  island map) and adds the Cost Explorer permission (until then Spending & traffic says
  "Not connected yet"). The team inbox migration waits for the contact@ mailbox.
- **Every project reads "Ongoing since" after the redesign is deployed** until an admin
  sets goals (DECISIONS §71); the start years are the best guesses of DECISIONS §47.
  Staff should also look over each project's Required indicators, which the migration
  set from the old check-in rules (DECISIONS §70).
- **The Pijin words are a first draft** for SRCA's team to check (DECISIONS §67);
  correcting one means editing `public/field/strings.json` and redeploying. Words from
  the database (project and indicator names) stay in English.
- **The satellite map is online only** (Esri's terms forbid storing tiles, DECISIONS
  §68); offline the field app shows the island map, the address and the coordinates.
- **Budget figures differ:** Spending & traffic shows the brief's US$70 a month; the
  AWS Budgets alert is US$25 (DECISIONS §87). Julian raises the alert or gives the
  figure.
- **No email sent by the app through SES has been recorded yet.** SES production
  access was granted on 2026-12-01, so mail is no longer limited to verified addresses.
  The invite, the inquiry reply, the auto-reply, the notifications and the weekly summary
  all go through the same `sendEmail`, and locally and in the tests they run with
  `EMAIL_MODE=log`. Step (g2) of `infra/README.md` tests SES from the app.
- **SRCA's confirmations:** the team size (About's editable default is the
  specification's "About 115 people work with SRCA." from §1.1 and §6.3; the
  client-content loader publishes the deck's 110 instead, DECISIONS §46), the meaning of
  SRCA's own numbers (the projects loader writes and approves four from SRCA's deck at
  the user's request, DECISIONS §47; with the demo seed alone they are drafts with
  "Needs SRCA definition", so Our impact shows only the example number until an admin
  approves them in Projects → Tags & indicators; business figures don't wait for that, §6.3), the
  privacy policy and accessibility statement drafts (`docs/PRIVACY_POLICY.md` lists the
  reviewer's questions), and whether field accounts keep signing in without a code
  (DECISIONS §44). The Website editor marks every section that still needs SRCA's
  content (8 with the demo seed alone, such as Our history, Governance, Legal status and Where the
  money goes); the two loaders fill most of them (DECISIONS §46, §47).
- **The demo seed's field and editor accounts are invited only,** with no password (a
  password in a committed file would be a known credential). Send the invite again
  from Team, or create your own accounts. At launch, example data is turned off with
  one setting and the demo accounts are disabled.

**Limits of version 1.0:**

- **Holidays are stored on their actual date, not the observed weekday.** The Nager.Date
  API gives no observed dates, so when a holiday falls on a weekend (July 4, 2026 is a
  Saturday) the Friday before still counts as a business day. Only nationwide public
  holidays are stored; an admin can add a day on the Data screen (Holidays), and the
  daily refresh never removes it.
- **Each university application has one working portal link.** Every email to a team
  (confirmation, decision, report due, report reviewed, new link) carries a new link and
  the previous one stops working, even when two emails go out seconds apart, because
  §5.2 stores one link hash per application and links are kept only as hashes. A team
  that opens an older email sees "This link no longer works" and can have a fresh link
  emailed at once. If SRCA wants older links to keep working, that needs a separate
  table of link hashes (a schema change), not a quick fix.
- **A request for a new portal link that doesn't come from the current link never
  replaces a link issued in the last 24 hours** (the answer is the same either way), so
  knowing a student's email is not enough to keep revoking their link. A team whose
  newest email is lost within a day of it being sent asks SRCA, or uses the current link.
- **A team can send a progress report only once a milestone is Report due** (14 days
  before it is due, or after Request changes). A team that finishes early asks SRCA to
  move the due date nearer; the private page says so on planned milestones.
- **The University board's end-to-end test runs on a phone only;** declining an
  application, cancelling a milestone and Request changes are covered by API tests only.
- **The Data screen writes the board tables directly** (audited, with the schema's checks
  and triggers guarding conflict-of-interest scores and released funds), not through
  `services/board.js`, so a milestone or decision changed there sends no email and runs
  none of the board screen's extra rules. Use the University board screens for normal work.
- **Personal values in older activity entries.** Since phase 9, entries about CRM
  records, contacts, inquiries and notes keep no personal values, and deleting an email
  log row or a university application keeps only its ids, status and (for an
  application) its kind (DECISIONS §54). Entries written before that change keep what
  they hold, because the log is append-only, and edits to other tables that hold names
  (for example a consent record's names on the Data screen) still keep their before and
  after values (`docs/THREAT_MODEL.md`).
- **Activity history shows only what the audit log records.** Saving drafts, new CRM
  notes and logged calls or meetings, new website inquiries, field entries as they
  arrive and emails sent are not audited; the screen lists these and where to look
  instead (DECISIONS §59, §61).
- **An expired form keeps the visitor's words only in their browser.** When a form's
  security token has expired (a session over 24 hours old), the visitor sees an editable
  "This form has expired" page that tells them to use Back to copy their message; most
  browsers restore the typed text on Back. Keeping the answers on the server would mean
  accepting a token-less POST, which weakens the CSRF protection for a rare case.
- **No screen reader has been used** on the site, the admin or the field app. The
  automated checks test the markup screen readers rely on, not the speech
  (`docs/ACCESSIBILITY.md`, "Known limitations").
- **Logo minimum size.** The full logo's thinnest letters ("ASSOCIATION") need at least
  320 px of width on screen and 56 mm in print (`brand/BRAND_GUIDE.md` §2.5); below that,
  use the icon. Thickening the wordmark is left to the team in Figma (the guide gives
  the steps, including bumping `BRAND_VERSION`).
- **Website images marked "people in photo" with no consent linked are still usable.**
  §5.3 makes every approved website image usable, and nothing on screen warns when
  such a picture has no consent linked (the Photos & files page that did went with the
  redesign, brief 2.13). Hiding them automatically would need a
  change to `v_media_public_usable` and the team's agreement.
- **Home's hero has no picture by default.** `home.hero.image` is an optional image the
  owner chooses (only consented photos are allowed, §6.4); when set it fills the map
  stage behind the headline, dimmed. It loads eagerly, beside the stylesheets, so a
  chosen photo delays Home's first paint (by about 0.2 s with the demo seed's 17.5 kB
  picture, `docs/PERFORMANCE.md`). Our work and project pages don't use the six map
  illustrations, so a project without a usable photo has no cover image there.
- A field photo first marked "nobody shown" that later had a consent linked and then
  unlinked stays off the website (fail-closed, `docs/DECISIONS.md` §17) until someone
  sets **People in it** back to "Nobody" in Data → Tables → Photos and documents, or links a consent that
  allows photos.
- **"Sent under the earlier plan" is worked out, not stored** (DECISIONS §56). The
  review can't see a post saved after a plan change on a phone that had not yet
  downloaded the new plan; its missing requirement shows as ✗ without the explanation.
- The field app's version (`APP_VERSION` in `public/field/version.js`, now
  `2.1.1`) is bumped by hand. Any change to a file the service worker precaches
  (anything in `public/field/`, or `/js/map/coastline.js`) needs a bump, or phones keep
  the old app.
- Rate limits and the per-address password lock are kept in each instance's memory, so
  with two instances a client can get up to twice the limit; the database-backed lock on
  wrong sign-in codes and the email caps are shared.
- MapLibre 5.24.0 (pinned by the specification) has advisory GHSA-jrc7-96c5-q579 in its
  popup HTML path. The code never passes HTML to MapLibre, and both maps turn the
  attribution control off; the fix is in 5.24.1 (`docs/THREAT_MODEL.md`, "Dependency
  audit").
- The app trusts two proxy hops (the load balancer, then Beanstalk's nginx; confirmed on
  the preview with `/api/health/deep`). If nginx is ever set to pass `X-Forwarded-For`
  through unchanged, `TRUST_PROXY_HOPS` in `src/app.js` must drop to 1 in the same change.
- **The sign-in pages and the pin editor link the plain `/brand.css`,** cached for 60 s
  rather than a year, so a returning visitor revalidates it (`docs/PERFORMANCE.md`,
  "Still open").
- **A pin's card shows its project's first public figure.** Which figure a card shows
  can't be chosen yet; it is the first by number id, the same one the project page lists
  first.
- **A project's public location follows its exact spot at once.** Once an admin sets the
  exact point on the project page, a database trigger rounds it to the public point
  (DECISIONS §69); location isn't a versioned field, so it has no draft step. Projects
  without an exact point keep the best-guess public point of DECISIONS §47.

## Documents

- `docs/ADMIN_GUIDE.md`: plain-language guide for the owner (also shown inside the admin),
  rewritten for the redesign: one section per sidebar area (Dashboard, Inquiries,
  Projects, Website, University board, Team, Activity history, Data, Spending & traffic,
  Settings) and how field staff use the field app, with the §20 tasks (publishing an
  update, approving a field entry, exporting the CRM, setting up a check-in plan,
  recording a consent withdrawal, adding a team member, signing out a lost phone).
- `docs/ADMIN_NAVIGATION.md`: the sidebar, each area's screens and addresses, and every
  old admin address with the screen it now opens (301).
- `docs/RUNBOOK.md`: health checks, troubleshooting, deploy and roll back, rotating
  secrets, the restore test record, the SES sandbox, email authentication, a lost phone,
  a consent withdrawal, the acceptance runs, the launch checklist, the hand-over
  checklist and the IS 404 CloudShell commands.
- `docs/ARCHITECTURE.md`: the AWS diagram (AZs, subnets, the load balancer, Beanstalk
  instances, RDS, security groups) and the traffic flow from the internet to the
  database, plus the application's own parts.
- `docs/infrastructure.md`: the account inventory, DNS records and what production was
  built with on 2026-12-01 (IDs only, no secrets).
- `docs/COSTS.md`: the monthly AWS range (US$68 to US$105) with its assumptions, and the
  costs outside AWS.
- `docs/DB_ROLES.md`: every database role and grant, and queries to check a live
  database.
- `docs/THREAT_MODEL.md`: the ten §15 threats with their controls, tests and remaining
  risk, the dependency audit, and the accepted risks.
- `docs/TRUST.md`: why SRCA can trust the system, with security, reliability and
  scalability points.
- `docs/AI_PLAN.md`: the deferred AI features (triage, draft replies, donor updates)
  and how they would be built and tested.
- `docs/BUILD_CONFIGURE_BUY.md`: build, configure or buy for the CRM, site management
  and email, with a recommendation and marked spaces for the team's research.
- `docs/AI_USE_DISCLOSURE.md`: a template for the team to record what AI was used for.
- `docs/CONVENTIONS.md`: code contracts and file ownership.
- `docs/DECISIONS.md`: decisions where the specification was silent.
- `docs/REQUIREMENTS_STATUS.md`: every client requirement with its status and evidence.
- `docs/TOUR_COMPARISON.md`: the phase 5 side-by-side check of the Home tour against the
  Appendix C prototype, with screenshot pairs in `docs/img/tour/`.
- `docs/PERFORMANCE.md`: the §16 budgets, the method and every page's measurements.
- `docs/PRIVACY_POLICY.md` and `docs/ACCESSIBILITY.md`: the drafts for SRCA's review that
  seed `/privacy` and `/accessibility` (a test keeps the page defaults and the documents
  word for word the same); `docs/ACCESSIBILITY.md` also records the accessibility
  measurements.
- `brand/BRAND_GUIDE.md` and `brand/LICENSE.md`: logo use, palette and contrast, fonts,
  print and photo guidance; SRCA owns the logo and brand.
- `db/erd.md`, `db/normalization.md`: the data model.
