# SRCA web: public website, staff admin and field app

Version 1.0, the first release of the web system for **Solomon Rise & Care Association
(SRCA)**, a nonprofit charitable association in the Solomon Islands. SRCA had no website
before this one, so there is nothing to upgrade or migrate.

One Express app serves three surfaces:

| Surface | Address | For |
|---|---|---|
| Public website (scroll-map tour on Home) | `/` | Donors, funders, partners |
| Admin (website editor, approvals, CRM, check-in plans, map pins, university board) | `/admin` | The owner and US staff |
| Field app (offline-first PWA) | `/field/` | Field staff on Android phones |

**Build status: all nine build phases are built** (Foundation; Check-in plans and the
field app; Review → public; Public site, CMS and brand; Map tour and pin editor; CRM and
the Data screen; University project board; Deploy; Hardening). What is left before
launch needs people rather than new code: deploying this build to production, the
real-phone demo, the usability run with an SRCA staff member, SRCA's approvals and the
switch to the custom domain (`docs/RUNBOOK.md`, "Acceptance runs" and "Launch
checklist"). The core loop runs end to end:
field staff record visits, numbers, notes and photos with consent on a phone with no
signal; every post arrives exactly once and waits in **Field entries**; an editor
approves it (never their own); the approved, dated numbers update Our impact, Our work,
business pages, project pages and the map tour on Home (a scroll
journey from island to island, one stop per featured project, whose pins appear only
once their project has an approved entry);
and visitors send inquiries through one shared form on every Get involved, Donate and
Contact page, which stores them, sends the auto-reply and notifies the owner; staff
then follow up in the **CRM** (records, contacts, inquiries, statuses, owners, notes,
calls and email replies, a red flag on inquiries waiting over 5 business days, a daily
08:00 summary email, spam kept under its own tab, and admin-only CSV exports). Every
word, image, button and menu label on the public site is editable by the owner in
**Website** (a visual editor with drafts, publish, approval and earlier versions; All
text & images; Navigation & footer; Brand; Emails; Documents), **Photos & files** and
**Map & featured projects** (the pin editor: which projects the tour visits, where, in
what order, with drafts, approval and earlier versions). The logo and brand kit (`brand/`, `npm run brand:export`) are in place as a first draft
for the team to refine. Admins can also list, search, view, add, change and delete
rows in every table on the **Data** screen, through the same rules as the main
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

## What works now (feature status)

Statuses: **Built, tested** (automated tests cover it) · **Built** (checked another
way, or with a limit the row names) · **Written** (documents) · **Deferred** (not in
version 1.0, by decision) · **Not built, by design**. What still needs people is under
Known issues.

| Area | Status | Notes and evidence |
|---|---|---|
| Repository, config, scripts | Built, tested | `src/config.js` validates every variable at boot; `npm run db:reset`, `db:migrate`, `seed:demo`, `create-admin`, `vendor`, `zip`, `smoke`. `tests/api/health.test.js` |
| Database: roles, schema, seed | Built, tested | `db/roles.sql`, `db/schema.sql` (65 tables, 11 views, every §5.2 table), `db/seed.sql` (roles, pillars, provinces, countries, project types, metric definitions, check-in templates, settings), `db/seed-demo.sql` (six example projects with plans and check-ins, plus approved example entries, placeholder pictures, consents, stories and business figures; all `is_example`). `db:reset` rebuilds from empty and can run twice in a row. `db/migrations/2026-12-01-after-4af5c83.sql` brings the production database built on 2026-12-01 (commit `4af5c83`) up to the current schema in place, applied once with `db-init --migrate`, followed by `2026-12-01-individual-donor-label.sql`, phase 9's `2026-12-01-p9-view-grants.sql` (every view read-only for `srca_app`) and `2026-12-01-website-image-framing.sql` (four nullable columns for image framing, DECISIONS §62), in that order; production has the first three, and the image framing file is the next to apply there; checked against a copy of that build (`infra/DB_INIT.md`, "How this was tested") |
| ERD and normalization | Built | `db/erd.md` (Mermaid, full and by area), `db/normalization.md` (UNF to 3NF per table), generated from the live catalog |
| Sign-in, MFA, recovery codes | Built, tested | Two-step sign-in, TOTP (single-use codes), 10 hashed recovery codes, 5-try lockout, re-check before sensitive actions. `tests/api/auth.test.js` |
| Invites and team management | Built, tested | Admin → Team: invite, roles, resend, withdraw, new sign-up link, sign out all devices, reset MFA, disable/enable. `tests/api/team.test.js`, E2E owner flow |
| Roles (admin, editor, viewer, field) | Built, tested | `src/middleware/roles.js` capability map from §4. `tests/api/roles.test.js` |
| Sessions | Built, tested | Postgres sessions; 12 h idle for staff, 30 days for field-only accounts, 24 h for a visitor with a form open (no session at all on pages without a form); ID regenerated at sign-in and after MFA; an expired form shows an editable "This form has expired" page with a way back |
| CSRF, security headers, HTTPS fallback | Built, tested | Synchronizer token + Origin/Referer check, field-API exemption; helmet with the §15 CSP; HSTS on the custom domain. `tests/api/csrf.test.js`, `health.test.js` |
| Rate limits | Built, tested | Sign-in, forms (inquiries and applications share the per-email count), portal links (3 an hour per IP and per email), field APIs, media (per-instance memory store). `tests/api/auth.test.js`, `forms.test.js`, `portal.test.js` |
| Audit log | Built, tested | Append-only at the database level; sign-ins, MFA, user and role changes, publishes, settings, projects and plans, review decisions (`report.*`), consents and withdrawals (`consent.*`), stories, business profiles and numbers, website content (`content.*`: publish, approval, send back, list changes), photos and files (`media.*`), documents (`document.*`), the CRM (`crm.*`, including `crm.export_csv` with the filter and row count), the university board (`application.submit`, `board.*`: problems, criteria, reviews and conflicts, decisions, milestones, reports, releases, the public-site toggle) and every Data screen write (`data.create`, `data.update`, `data.delete`). Entries about CRM records, contacts, inquiries and notes name the columns that changed but keep no personal values; a deleted email log row or university application keeps only its ids, status and (for an application) its kind (DECISIONS §54). Read in Administration → Activity history (below). `tests/api/activity.test.js`, `data-screen.test.js`, `crm.test.js` |
| Versions service (drafts, publish, restore) | Built, tested | One implementation for every publishable table (§5.1). `tests/api/versions.test.js` |
| CMS registry and helpers | Built, tested | Every public string and image is a registry key (`src/content/pages/*.js`); edit and preview modes; "Needs SRCA content" placeholders. `tests/api/cms.test.js`, `pages.test.js` |
| Content coverage (§8.1, §21.1 #13) | Built, tested | Every public route (found from the app's routers, dynamic addresses from links the site prints) is rendered as a visitor, as staff, with example data hidden, with the owner's own entries filled in, with form errors and on the sign-in steps; any visible text, image, illustration, alt/title/aria-label/placeholder or tab title outside a `data-cms-key` / `data-cms-source` element fails. `tests/api/content-coverage.test.js` |
| Settings (service and screen) | Built, tested | Typed and range-checked (§9.13); each change audited. Admin → Settings: example data, approval before publishing, online giving link (https only), staff time zone, business days, inquiry response limit, auto-reply, notification email, field photo size and quality, Wi-Fi-only default, upcoming days, field sign-in codes (off by default by team decision, DECISIONS §44; turning them off again needs a confirmation tick). `tests/api/settings.test.js`, `settings-screen.test.js` |
| Public layout: top bar, menus, footer | Built, tested | Brand-kit logo and favicons; hover (120 ms open, 300 ms close), click and keyboard menus (About and Get involved, each repeating its own page first; no Home item and no Donate item, DECISIONS §43, §49), the phone Menu panel with a focus trap; works without JavaScript. `tests/e2e/foundation.spec.js`, `tests/e2e/nav.spec.js` |
| Public pages (§6.3) | Built, tested | Every §6.3 page with its content as CMS blocks and lists: Home (the map tour of the featured projects with "Help with this project" on each card, every other project as a dot, three headline figures), About (mission with What we do and Our values, history beside a photo of the founders, Our founders, board and leadership, Organization details with team size and contact details, partners from the CRM; board and partners are left out while empty, DECISIONS §48), Our impact, Our work per pillar, a page per business (the Our businesses list now redirects to Our impact, DECISIONS §49), Accountability (legal status, where the money goes, published documents by category, data and consent), Contact (named people, a plain message form with nothing about money, DECISIONS §49), Get involved (a short introduction, then the shared form with every kind of inquiry in a drop-down), Donate (one form in three steps: a featured project or where it's needed most, the ways to give, the donor's details; the "no payments" note, an optional "Give online" button), the University project board (open problems taking applications, funded teams with their milestone progress), project pages, Privacy and Accessibility (drafts for SRCA review). Project pages are a dashboard (photos, results, progress, location; DECISIONS §49). Placeholders where SRCA must supply facts. `tests/api/public-pages.test.js`, `public-pages-data.test.js`, `tests/e2e/a11y-public.spec.js` |
| Shared inquiry form (§6.3, §15) | Built, tested | One partial on every form page: Get involved with every kind of inquiry in a drop-down (no "Other"), Donate's three steps ("I'm getting in touch as: Individual donor · Change"), and Contact's plain message (name, email, phone, country, message), filed as "Other" with nothing about money (DECISIONS §49); conditional fields (organization, giving range, university and program) shown by script and always present without it; required consent box and privacy link; country and US state lists; an optional project list, which `?project=` preselects. `POST /inquiries`: CSRF, rate limit, zod, honeypot, signed render time (3 s to 24 h), link and repeat rules; suspected spam is stored and flagged, never refused; repeat submitters are matched by email; auto-reply and owner notification. `tests/api/forms.test.js` (§21.1 #11) |
| Visual editor and All text & images (§8.3) | Built, tested | Website → Edit visually (was Edit pages; names the page's kind, live address and editing mode, with Preview and a Publish changes / Send for approval / Up to date control, DECISIONS §60): the real page in a frame with outlines and labels, a side panel per type (text with counter, formatted text toolbar, image with Replace/Upload/description/decorative, link with page picker), lists (add, remove and put back, drag or Move up/Move down, Undo the new order), autosave as drafts, Phone/Tablet/Desktop, "This comes from … Edit it there" for data. Website → All text & images: the same controls in a searchable, keyboard-only list. `tests/api/content-api.test.js`, `tests/e2e/owner.spec.js` |
| Publishing, approval and history (§8.5, §8.7) | Built, tested | Publish a page or one item with a summary first ("3 changes on Home"); guardrails (required, image description, field-photo consent, length, link warnings, the accent rule); Require approval before publishing turns an editor's button into Send for approval, and admins approve or send back in Needs review with Live vs. Draft side by side (or one at a time on a phone, at phone, tablet or desktop width, every change outlined; DECISIONS §62); Edit visually's Draft / Live switch compares in place; See earlier versions with Restore. **Image framing**: drag or slide the point of a picture kept in view where a card or banner crops it. On a website page it is previewed live and saved on the version (drafted, approved, published and restored with the change); in Photos & files it is the picture's own framing, used everywhere it appears, map tour included (`tests/api/image-framing.test.js`). `tests/api/content-api.test.js`, `approvals.test.js`, `tests/e2e/owner.spec.js` (§21.2 owner flow) |
| Navigation & footer, Brand, Emails, Documents (§8.6) | Built, tested | Every menu and footer label; logo (pick or upload), site name and accent colour (3:1 on paper and deep, button text switching dark/white, Reset to default, served as `/brand.css`); every email template's subject and body with token checks; Accountability documents with title, category and period. `tests/api/settings-screen.test.js`, `media-library.test.js` |
| Photos & files (media library, §8.4) | Built, tested | Grid with Website images / Field photos you can use / Documents filters and search; drag-and-drop upload resized in the browser (≤ 1600 px, 400 px thumbnail, no metadata), PDFs up to 10 MB; detail with description, caption, credit, linked consents, "Used on", Replace (same address everywhere), soft delete blocked while in use; locks that name the reason a photo can't be used. `tests/api/media-library.test.js` |
| "Needs content" checklist (§8.8) | Built, tested | Website → Live pages: "N sections still need SRCA's own words", each linking to where it is filled in (linked from Needs review; DECISIONS §62); placeholders show a neutral sentence publicly and a yellow badge in the editor. `tests/api/settings-screen.test.js`, `cms.test.js` |
| Logo and brand kit (§6.5) | Built, tested | `brand/` full and icon logos in colour, black and white (editable SVG), `brand/BRAND_GUIDE.md` (clear space, minimum sizes, palette with contrast table, fonts, one-colour print, photo style), `brand/LICENSE.md`; `npm run brand:export` renders 42 PNGs, 6 PDFs, favicons, the apple-touch icon and the PWA icons into `public/brand/v1/` and `public/field/icons/`, deterministically. `tests/api/brand-files.test.js` |
| Colour contrast (§6.4, §21.1 #14) | Built, tested | Every text and UI colour pair the test can place on every public page (with and without script, at three widths), the admin screens, the field shell and the field app's drawn screens meets WCAG AA; coral is never small text on a light background. 31 selectors drawn only by scripts (on the merged tree) are covered by the axe scans instead. `tests/api/contrast.test.js` |
| Accessibility audit (§16, §21.2) | Built, tested | axe (WCAG 2.0, 2.1 and 2.2 A and AA): no violation of any impact on every public page (Pixel 7 and desktop), every kind of admin screen reached by links as admin, editor and viewer (167 screens as admin on a desktop, 168 on a Pixel 7), 27 further admin states, and the field app's screens, sheets and banners; target sizes (24 px, 48 px in the field app), visible and uncovered focus on every Tab stop, the keyboard alone for every public page and the four §21.4 tasks. No screen reader was used. `docs/ACCESSIBILITY.md`, `tests/e2e/a11y-public.spec.js`, `a11y-staff.spec.js`, `a11y-staff.desktop.spec.js`, `keyboard.desktop.spec.js` |
| Public results (§5.3) and `/api/public/results` | Built, tested | Every public number comes from approved, non-withdrawn entries through SQL views, with "As of" the latest counted visit date; example data only while `show_example_data` is on; public progress bars count approved check-ins only; signed-in staff get "Where does this number come from?" on every figure. `tests/api/public-results.test.js` (§21.1 #6), `public-pages-data.test.js`, `metrics.test.js` |
| Field entries review (§9.7) | Built, tested | Queue (waiting oldest first, filters), entry page with requirements ✓/✗, numbers, photos and consents, staff-only location and mini-map; Approve (per-photo choice), Send back for changes, Reject, Withdraw, staff corrections as new versions, both versions side by side for a conflict, "Where does this number come from?", and "Sent under the earlier plan" on a check-in whose plan changed after the entry was saved on the phone (DECISIONS §56). Nobody approves their own entry. `tests/api/review.test.js` |
| Needs review (§9.3; was Approvals), the admin's landing screen | Built, tested | `/admin` opens it for admins and editors (viewers open People → CRM records; DECISIONS §62). One queue at `/admin/review` (the old `/admin/approvals` opens it too), grouped into **Reply needed** (inquiries no staff reply, call or meeting has answered, the CRM list's own rule, with the record owner as responsible) and **Decision needed**: field entries, new photos after approval, stories, website page text and images (one row per page, opening a Live vs. Draft review), project and business text sent for approval, map pins, and university applications and progress reports (phase 7); each row shows its kind, state (one wording: New, Waiting for a reply, Overdue, Sent for approval, Sent back for changes, Approved), sender, age and next step, and opens the specialist screen; filters by need and kind; an **Also needs attention** line links overdue check-ins, unpublished website drafts and sections needing SRCA content; a new section is added by dropping in a file. `tests/api/approvals.test.js`, `admin-shell.test.js`, `content-api.test.js`, `board.test.js` |
| Numbers we count (metric definitions, §9.6) | Built, tested | Admins add numbers, edit their meaning and counting rule (versioned), and approve them for the public site; a placeholder meaning can't be approved. `tests/api/metrics.test.js` |
| People & consent (§9.9) | Built, tested | Search and filters, add a consent from a paper form, link and unlink photos, record a withdrawal: one transaction that hides the photos (404), withdraws stories, moves pins and website images to another picture, and audits it all. `tests/api/consent-withdrawal.test.js` (§21.1 #8), `tests/e2e/core-loop.spec.js` |
| Stories and business profiles (§9.6) | Built, tested | Draft stories from approved story entries or written by staff, always tied to a consent; names only when allowed; publish, send for approval, take off the website (with a confirmation page), discard, restore. Business name, text, photo, stage and start date; figures read-only from approved entries. `tests/api/stories.test.js`, `businesses.test.js` |
| Media serving (`/media/:id`, §11.4) | Built, tested | Visitors get a file only while it is publicly usable (else 404); staff see any file, field accounts their own and their projects'; strong ETags, thumbnails, PDFs as downloads, a sandboxing CSP on every file. `tests/api/media-serving.test.js` |
| Admin shell | Built, tested | Top bar of six areas by role (Needs review, People, Projects, Website, University board, Administration; DECISIONS §59, §60, §62: Home retired, `/admin` redirects), one row from 1200 px, a scrolling second row on tablets and a Menu on phones, with a contextual menu of the area's screens beside each screen (a collapsible column on desktops, a list behind a button on tablets and phones); every earlier address still works (`docs/ADMIN_NAVIGATION.md`). List screens have compact filter toolbars with removable filter chips and reflow into labelled cards on narrow screens. Home's figures live where their work is (`docs/ADMIN_NAVIGATION.md`, "§62: where everything went"): inquiry replies overdue and not answered yet with the key metric (median first staff response time over the last 30 days in business days and "% answered within 5 business days") on People → CRM records; "Check-ins on schedule" and the recently updated projects on Projects → Progress; applications waiting on the University board; phase 9's Recent activity (admins) is Administration → Advanced tools → Activity history, newest first, each row opening its entry and its item (DECISIONS §63); example rows left out once example data is hidden, and said so. Contextual menu headings set apart from links; Home page map under Website → Edit visually. Routine results are a quiet status line inside the page (errors stay until closed); each screen's guide topic is "Help with this screen"; the admin guide inside the admin. `tests/api/admin-shell.test.js`, `settings-screen.test.js`, `crm.test.js` |
| Email (log and SES) and templates | Built, tested | `EMAIL_MODE=log` locally; the invite, inquiry auto-reply, inquiry notification, overdue digest and CRM reply emails are live, each editable in Website → Emails (the digest's line wording and the reply's starting texts too); every send is in `email_log`. The four applicant emails (confirmation, decision, milestone report due, progress report reviewed) and "new portal link" are live too, each carrying a fresh portal link, with the words that fill `{decision}` and `{result}` editable alongside them. SES production access was granted on 2026-12-01; no email sent by the app through SES has been recorded yet. `tests/api/email.test.js`, `forms.test.js`, `crm.test.js`, `board.test.js`, `portal.test.js` |
| Background jobs | Built, tested | Advisory-locked runner; all six §12 jobs: `invites.expire` (hourly), `email_log.prune` (weekly), `checkins.generate` (02:00 staff time), `holidays.refresh` (03:00 UTC, and once at boot while the table is empty), `milestones.report_due` (07:00 staff time; also run when staff save a milestone due within 14 days; idempotent) and `digest.send` (08:00 staff time, safe to re-run). `tests/api/jobs.test.js`, `checkins.test.js`, `holidays.test.js`, `email.test.js`, `board.test.js` |
| Health checks | Built, tested | `GET /api/health` (load balancer), `GET /api/health/deep` (admins: database and proxy check) |
| Projects (admin) | Built, tested | All projects with a compact filter toolbar; read-only Check-in plans and Progress overviews across projects (DECISIONS §60); add a project (its type's template plan, a business profile for job-creation types and its check-ins are made at once); Details, Public text (drafts, publish, earlier versions), Check-in plan, Field team and Progress pages; cross-project list of upcoming and overdue check-ins. `tests/api/projects.test.js`, `tests/api/checkins.test.js` |
| Check-in plans: rule editor, templates, generator | Built, tested | Plain-language rule editor with a live preview of the sentence, what field staff see and the next due dates (a half-filled rule is told what it is missing, with no error, DECISIONS §56); templates per project type; edits change only check-ins due after today; skip with a reason and undo; `v_checkins` states; nightly `checkins.generate` job (02:00 staff time, idempotent). `tests/api/checkins.test.js` (§21.1 #5), `tests/e2e/rule-editor.desktop.spec.js` |
| Progress (completion and on-schedule) | Built, tested | Read only from `v_project_progress` (§5.3); shown on the Progress page, the plan page and in the field app; public bars use its approved-only `public_*` columns. `tests/api/checkins.test.js` |
| Field app (offline PWA) | Built, tested | `/field/`: Home, Projects and Project screens; works with no signal after the first visit; photo resize and re-encode on the phone (no EXIF or GPS leaves the phone); per-person consent; GPS that never blocks a post; outbox with automatic and Background Sync, retry with backoff, Wi-Fi-only photos; "Fix and resend"; brand-kit icons; a second person signing in on the same phone never sees or sends the first person's saved posts; check-ins as task cards grouped by when they are due (now, coming up, late by days, weeks or a month, sent and waiting for review, approved), each with its steps, progress and its own draft, and one card per update holding its photos and text (main's field app work, merged in DECISIONS §61). Field app version `1.0.0-p9.3`. `tests/e2e/offline.spec.js` (the 10-entry airplane-mode test, §21.2), `tests/e2e/field-users.spec.js`, `tests/e2e/field-tasks.spec.js`, `tests/api/field-tasks.test.js` |
| Field sync APIs | Built, tested | `GET /api/field/bootstrap` (ETag and 304), `POST /consents`, `POST /reports`, `POST /reports/:id/revisions`, `PUT /photos/:id`; every write is idempotent by its client id; posts arrive `pending_review`; check-in requirements enforced. `tests/api/field-*.test.js` (§21.1 #1 to #3, #5) |
| Photo checks and storage | Built, tested | JPEG only by its bytes; EXIF, XMP, IPTC and anything after the image's end are refused; SHA-256 checked; stored in Postgres (`media_blobs`) as pending review. `tests/api/field-photos.test.js` |
| Consent records from the phone | Built, tested | Who agreed, how and when, per person, for each photo and story; a child needs a parent or guardian; "keep internal" when unsure. `tests/api/field-photos.test.js`, `field-reports.test.js` |
| Map tour on Home (§7) | Built, tested | The Appendix C prototype ported, not rewritten: the same timeline, camera, easing, cards, pins, snapping, Lenis, HUD, rail, outro and canvas fallback, measured equal to the prototype at 41 scroll positions on 1440×900 and 390×844 (`docs/TOUR_COMPARISON.md`). Added per §7.8: numbered pins, a connector line and card notch, dimming, two-way highlight, live region. Server-rendered Featured projects (works without JavaScript), a still layout in edit mode, a "Reduce motion" toggle, "Load detailed map" on slow connections, example badges, every word from the CMS. `tests/e2e/tour.spec.js` (every stop by scrolling, rail and previous/next; Show on map; reduced motion; connector and numbers), `tests/api/map-art.test.js`, `tests/api/public-pages.test.js`, `tests/api/contrast.test.js`, `tests/api/content-coverage.test.js` |
| Public pins API (§11.1) | Built, tested | `GET /api/public/map-pins`: GeoJSON in tour order, only pins that pass the §7.10 gate (published, project published with an approved entry and a location, card text, example data only when allowed), points rounded to 2 decimals, strong ETag and 304, 30 s cache; Home embeds the same body. `tests/api/pins.test.js` (§21.1 #7) |
| Pin editor `/admin/map` (§9.5) | Built, tested | Full-height map with the pin list, Feature a project, card text, location by click, drag, arrow keys or typed coordinates (moves the project's public location; refused outside the Solomon Islands), zoom, illustration, photo (latest approved, library, upload with its description), consent box, status, live preview card, reorder, earlier versions, soft delete, conflict messages, Preview tour, approval review (Approve, Send back with a note) when approval is required. `tests/api/admin-map.test.js`, `tests/api/pins.test.js`, `tests/e2e/pin-flow.spec.js` (a published pin appears on an open Home page within 30 s), `tests/e2e/pin-approval.spec.js` (sent for approval, sent back with a note, sent again, approved, then shown on an open Home page), `tests/e2e/pin-errors.desktop.spec.js` (an error stays until it is closed) |
| Project pages' static map | Built, tested | A small canvas map of the project's rounded public area (`public/js/site/static-map.js`, drawn by `canvas.js`'s `drawStaticMap`). The slot is checked by `tests/api/public-pages-data.test.js`; the drawing (basemap to every edge, the pin at the centre, the screen's pixel ratio) by `tests/e2e/static-map.spec.js` on a Pixel 7 |
| CRM records list (§9.4) | Built, tested | `/admin/crm`: Name, Type, Status, Owner, Pillars of interest, Last activity, an "Awaiting response" badge; filters by type, status, pillar, owner (anyone, me, nobody), awaiting response, not answered yet, date range and a search across name, email, organization and message; 50 rows a page; the filter remembered in `srca_admin_prefs` (180 days); a **Possible spam** tab; **Add a record**. `tests/api/crm.test.js`, `tests/e2e/crm.desktop.spec.js` (§21.3 steps 8 and 9: an inquiry from Get involved as an "Individual donor" (the spec's Donate → Individuals; DECISIONS §45, §49) reaches the CRM with its auto-reply logged, a call clears the overdue flag, a reply by email, the Records export) |
| CRM record page (§9.4) | Built, tested | Status New → Contacted → In conversation → Partner/Donor → Closed, one step at a time, Closed from anywhere (a stale page can't skip a step); owner (admins and editors); contacts (add, edit, main contact, remove someone who never wrote, move to another record); every inquiry with its form answers, source page, project and reply-due date; timeline of notes, calls and meetings, status and owner changes and emails sent; Add a note; Log a call or meeting and Reply by email (a starting text, edited, sent through the `crm_reply` template), both counting as the staff response; Mark as spam / not spam; the website partner listing (About → Current partners). `tests/api/crm.test.js` |
| Repeat submitters and the "another contact" suggestion | Built, tested | Email trimmed and lowercased; the same email gives one contact and record; the same organization under a new email (including one staff added by hand) shows "Add {name} as another contact on {record}?" with Yes and No. `tests/api/crm.test.js`, `forms.test.js` |
| 5-business-day flag and the holidays API (§9.4, §14) | Built, tested | Business days Mon–Fri (Settings) in the staff time zone minus US public holidays from `holidays`; the Nager.Date v4 API with the legacy v3 one as fallback, 5 s timeout, keeps stored data on failure and falls back to weekends only; a logged call or email reply clears the flag. `tests/api/holidays.test.js`, `crm.test.js` (§21.1 #9, the API mocked) |
| Daily digest (§9.4, §12) | Built, tested | 08:00 staff time: each owner's inquiries waiting over the limit and the overdue check-ins per project, in one editable email per person. `tests/api/email.test.js`, `jobs.test.js` |
| CRM CSV exports (§9.4) | Built, tested | Admin only: Records, Contacts and Inquiries for the current filter; a confirmation page states the row count; MFA re-check after 15 minutes; UTF-8 with a BOM; cells starting `= + - @`, a tab or a carriage return get a leading `'`, and so does the text after a ";" or a line break inside a cell (DECISIONS §55); audited as `crm.export_csv` with the filter and row count. `tests/api/csv.test.js` (§21.1 #9), `tests/e2e/crm.desktop.spec.js` |
| Data screen (§9.14) | Built, tested | `/admin/data` and `/api/admin/data/:table`, admin only: every table in `src/admin/tables.js` can be listed, searched, viewed, added, changed and deleted, or shows its documented reason; writes go through the main screens' services (versions, rules, audit); deletes are soft where history matters and blocked, with the rows named, while anything refers to them; sign-in tables need a fresh sign-in code. `tests/api/data-screen.test.js` (§21.1 #12) |
| Activity history (§9.12) | Built, tested | Administration → Advanced tools → Activity history (`/admin/activity`), admins only and read-only: newest first, 50 to a page; filters (who, what happened: one action, a whole area or one family of actions, the kind of item and its number, dates in the staff time zone) in the admin's list toolbar with removable chips, as a plain form that works without JavaScript; each row with its reason and a link to the item where its address is known; a list of what the log does and does not record (drafts, new CRM notes and calls, new inquiries, field entries as they arrive, emails, page views) and where to look instead; each entry in plain words with a Before / After table, links to the item and to everything recorded for that person or item; never the hashed network address. Each `audit_log` row on the Data screen links to its entry (DECISIONS §51; the first version built on main and what it brought, §59, §61). With admin Home retired (DECISIONS §62), this list is also where Home's "Recent activity" went (§63). `tests/api/activity.test.js`, `tests/e2e/activity.spec.js` |
| University board: open problems and scoring guides (§9.10) | Built, tested | `/admin/board`: admins add and edit problems (title, summary, details, pillar, skills, funding, open and close days in staff time, status) with weighted criteria (name, description, weight, highest score; move up and down); a problem opens only with a criterion; a scored criterion can't be removed. Editors read the board and score; viewers can't open it (§4). `tests/api/board.test.js` |
| University board: applications, scoring and decisions (§9.10) | Built, tested | List filtered by problem and status, with "waiting for my review / a decision" shared by Needs review and the board's own waiting count; detail with team, university, program, advisor, proposal and its PDF, reviews and the CRM record. Score each criterion 0 to its maximum with comments and a recommendation; drafts never count; a conflict of interest blocks scoring (page, service and database) and removes earlier scores; the weighted score (to one decimal) appears once a review is submitted. Admins approve or decline (a note is needed to decline) once, emailing the team a fresh portal link and noting it on the CRM record; link the team to a project or create one; Show on the public site. `tests/api/board.test.js`, `tests/e2e/university.spec.js` |
| University board: milestones, progress reports and funds (§9.10) | Built, tested | Admins add milestones (title, due day, US$ amount) to approved teams; planned → report due (14 days ahead, daily job) → report sent → approved → funds released (day and reference), or cancelled; committed and released totals per team and board-wide; Mark as completed. Progress reports appear under their milestone and in Needs review (admins): Accept approves the milestone, Request changes lets the team send it again. No payment is processed anywhere. `tests/api/board.test.js`, `portal.test.js`, `tests/e2e/university.spec.js` |
| Public application form and applicant portal (§9.10) | Built, tested | `/get-involved/universities/apply/:problem`: the §9.10 fields plus country (and US state) for the CRM record, a PDF proposal up to 10 MB checked by its bytes, the consent box; works without JavaScript; the inquiry form's spam rules (suspected spam is kept as a flagged CRM inquiry, its file dropped) and rate limits; creates or matches the university CRM record and contact by email; confirmation email with the portal link. `/get-involved/universities/my/:token`: status, decision note, milestones with due dates, amounts and states, and a progress report form (text plus up to 3 PDF, JPEG or PNG files, 10 MB each; photos stripped of location data in the browser and refused with metadata on the server) once a milestone is due; "Email me a new link" (rate-limited, same answer whether or not the email matched); replaced, expired and unknown links answer 410 with a way to ask for a new one; never cached or indexed. `tests/api/portal.test.js`, `tests/e2e/university.spec.js` (application through decision to an accepted progress report, with axe scans of the applicant's pages) |
| University board files | Built, tested | Proposals and report files are kept in Postgres as private board records: never in Photos & files, never usable on the public site, served by `/media/:id` only to admins and editors (404 for everyone else), refused if their id is typed into a website picture, a partner logo or an Accountability document; deleting an application, milestone or report on the Data screen soft-deletes its files and audits each. `tests/api/portal.test.js` |
| Deploy to AWS (§17) | Built; running at a hidden preview, not yet on the custom domain | The CloudShell runbook `infra/README.md` (network stack `infra/vpc.yaml`, RDS, secrets, IAM, Beanstalk with environment secrets, health checks, SES, Cloudflare DNS with DMARC, the IS 404 outputs, first admin, deploys and rollback, secret rotation, teardown, the restore test), `infra/DB_INIT.md` with `scripts/db-init.mjs`, `infra/iam/`, `.ebextensions/01-options.config`, `.platform/nginx/`, `docs/RUNBOOK.md`, `docs/COSTS.md`, `docs/ARCHITECTURE.md`. Production was built from it on 2026-12-01 (`docs/infrastructure.md`, "Production environment"): it answers only at `https://preview-rl9vjv.solomonriseandcare.org`, where `http://` is redirected to `https://`; the restore test passed the same day (`docs/RUNBOOK.md`). The apex and `www` still show the placeholder; `infra/README.md`, "What is not verified", lists what is still unchecked. Checked locally as well: `db-init --migrate`, which applies a file from `db/migrations/` to the built database once (`tests/api/db-migrate.test.js`), and the 2026-12-01 migration against a copy of that day's build (`infra/DB_INIT.md`, "How this was tested") |
| `/.well-known/assetlinks.json` (§11.1, §17.8) | Built, tested | Built from `TWA_PACKAGE_NAME` and `TWA_SHA256_FINGERPRINTS`, answered before the session layer with a 5-minute public cache; an empty fingerprint list until the Play app exists. `tests/api/well-known.test.js` |
| Android app (§17.8) | Built (sideloaded demo) | Google Play skipped for the Friday demo: a signed APK (Bubblewrap, package `org.solomonriseandcare.field`) is installed directly on demo phones; key fingerprint in `TWA_SHA256_FINGERPRINTS`. `twa/README.md` |
| Performance budgets (§16, §10.12) | Built, measured locally (before the merge with main's site changes; the merged site is to be measured again) | Every public page of phase 9 showed its heading and introduction within 4.68 s on the 3G preset with a 4× CPU slowdown (local, HTTP/2; budget 5 s, DECISIONS §50) and transferred at most 307 kB on its first load (budget 1 MB); Home drew the canvas map at 8.65 s, before Lenis and MapLibre; the field app's precached shell was 108.8 kB (budget 250 KB; `budgets.test.js` prints 114.5 kB on the merged tree, which adds `tasks.js`). The deployed preview has not been measured with these changes. Since then main's changes of 2026-12-01 (DECISIONS §45 to §49) removed five of the measured pages and changed About, Our impact, Contact, Get involved and Donate; `budgets.test.js` (bytes, images, caching) passes on the merged site, but its times have not been measured again. `docs/PERFORMANCE.md`, `scripts/perf-all.mjs`, `tests/api/budgets.test.js`, `static-assets.test.js` |
| Security review and documents (§15, §18, §20) | Built, tested | `docs/THREAT_MODEL.md` (the ten §15 threats with their controls, tests and remaining risk; `npm audit`), `docs/DB_ROLES.md` (every role and grant, checked by `tests/api/db-roles.test.js`), `docs/TRUST.md`; every view read-only for `srca_app` (DECISIONS §53); `tests/api/route-guards.test.js` (every mounted route's sign-in, role, field-header and CSRF guard), `production.test.js` (cookie flags, HSTS, CSP and the HTTPS redirect with `NODE_ENV=production`), `rate-limits.test.js`, `upload-metadata.test.js` (XMP) |
| Remaining documents (§20) | Written | `docs/ARCHITECTURE.md`, `docs/AI_PLAN.md`, `docs/BUILD_CONFIGURE_BUY.md` (with marked spaces for the team's research), `docs/AI_USE_DISCLOSURE.md` (a template), `docs/COSTS.md`, `docs/RUNBOOK.md`; checked by `tests/api/docs.test.js` |
| Online payments | Not built, by design | Donate pages end at the inquiry form and staff follow up; tax deductibility for US donors is not simple for an overseas NGO, and no page promises it. A "Give online" button appears only if an admin sets an https giving link in Settings |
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

**Trying the review loop.** Sent posts appear in the admin under **Projects → Field entries** (and
**Needs review**). Sign in as someone other than the sender, open the entry, choose a
website verdict for each photo and **Approve entry**; Our impact, the project cards on
Our work and the business page then show the new figures with their "As of" date, and
the project's page shows them on its dashboard and the entry under Field updates (no "As of"
there, DECISIONS §49). Signed in, each figure has a "Where does this number come from?" link. Only
numbers an admin approved in **Projects → Numbers we count** appear on Our
impact; the demo seed approves one example number.

**Trying the CRM.** Send the form on any Get involved, Donate or Contact page (a form
sent within 3 seconds of opening is kept as suspected spam, as are more than 3 links or
the same message from another address within 10 minutes). It appears in the admin
under **CRM** with its auto-reply and staff notification in the log (`EMAIL_MODE=log`).
Each IP may send 5 forms an hour and each email 3; the counts live in the app's memory,
so restarting `npm run dev` resets them locally. On its first start with an empty
`holidays` table the app fetches this year's and next year's US public holidays from
the Nager.Date API; with no internet, business days count weekends only until the next
daily refresh. Admins also see **Data**, where every table can be looked up and fixed.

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
| `npm run content:client [-- --apply]` | Publish SRCA's own text (`scripts/client-content/content.js`) as new versions of the About, Accountability, Contact and Our work blocks (page introductions stay empty, as the team chose; About's mission and history edited for one voice, DECISIONS §48), and load SRCA's photos from `--content-dir` (default `../team-inputs/client-materials`, never in git) into Photos & files as approved website images. A dry run unless `--apply`. Running it again changes nothing already in place and never replaces text someone published in the editor since (reported as "edited", exit status 1; `--overwrite-edits` replaces it). `--text-only` / `--photos-only` do one half; `--list-files` prints the files it reads. Start the app once against the database first. Production: `infra/README.md` step (j2) |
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
| `node scripts/art-export.mjs` | Rewrite the generated "map illustrations" section of `db/seed.sql` from the six §7.9 scenes in `public/js/map/art.js`, so they appear in Photos & files. Run it after changing `art.js` |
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
| `MAIL_FROM` | Sender address. On Beanstalk it is the bare address `hello@solomonriseandcare.org`, because property values may not contain `<`, `>` or `&` (`infra/README.md` f.3) | `SRCA <hello@solomonriseandcare.org>` |
| `PUBLIC_BASE_URL` | Public origin for links in emails and redirects, e.g. `https://solomonriseandcare.org` | `http://localhost:<PORT>` |
| `STAFF_TZ` | Staff time zone for schedules and digests (the Settings screen can override it) | `America/Denver` |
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
npm test                                   # 1372 API tests, about 40 s
npx playwright install chromium            # once, before the first E2E run
npm run test:e2e                           # 88 end-to-end tests, about 13 minutes
npx playwright test tests/e2e/offline.spec.js   # only the airplane-mode test (about 1.6 min)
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
date, §21.1 #6), `public-pages-data.test.js` (an approved entry updates the project
cards and pages, Our impact and the business figures with their dates; pillar shares;
example badges; every word CMS text), `consent-withdrawal.test.js` (the one-transaction
cascade, §21.1 #8), `media-serving.test.js`, `stories.test.js` and `businesses.test.js`.
Phase 4 added `content-coverage.test.js` (§8.1, §21.1 #13: every public route, in every
state that changes its words, has no visible text, image or attribute outside a CMS
block or marked data, and the rule itself is tested against planted words),
`contrast.test.js` (§21.1 #14: every colour pair in use meets its WCAG target; the
palette matches §6.4 exactly), `forms.test.js` (§21.1 #11: rate limits, honeypot, the
signed render time, conditional required fields, the consent box, spam stored not
refused, repeat submitters, auto-reply and notification), `content-api.test.js` (drafts,
publish, guardrails, lists, approval, restore), `media-library.test.js`,
`settings-screen.test.js` (Settings, Navigation & footer, Brand, Emails, and the
needs-content checklist and draft counts that were admin Home's phase 4 cards),
`image-framing.test.js` (framing saved, previewed, approved, published and restored), `public-pages.test.js` (every §6.3 page's content) and
`brand-files.test.js` (every logo, export and icon exists, matches its source and keeps
its minimum stroke widths). Phase 5 added `pins.test.js` (§21.1 #7: draft, in-review,
withdrawn and deleted pins and projects with no approved entry are excluded; points are
rounded to 2 decimals and out-of-bounds ones refused; ETag and 304; the photo rule; the
editor API's permissions, versions, reorder, conflicts, delete and approval),
`admin-map.test.js` (the pin editor page and its client logic), `map-art.test.js` (the
prototype fixture's SHA-256, the ported illustrations and their seed rows) and
`static-assets.test.js` (brotli and the caching rules for CSS and JS). Phase 6 added
`crm.test.js` (§21.1 #9: the same email twice gives one contact and record with two
inquiries; a new email under a known organization gives the "add as another contact"
suggestion; statuses New → Contacted → In conversation → Partner/Donor → Closed; overdue
after 5 business days counting weekends and a seeded US holiday, with the weekends-only
fallback when the holidays API fails; a logged call clears the flag; role limits, the
list, filters and the prefs cookie, contacts, notes, replies, spam and the partner
listing), `holidays.test.js` (business-day maths, the SQL cut-off against the rule
across a DST change, the refresh with `fetch` mocked: v4, the v3 fallback, both
failing, the 5 s timeout), `csv.test.js` (§21.1 #9: formulas neutralized, BOM and
quoting, admin only, the MFA re-check, the filter in all three files, the audit entry)
and `data-screen.test.js` (§21.1 #12: `tables.js` matches the live database; every table
supports list, view, create, update and delete or has its documented reason; deleting a
referenced row is refused with a plain message naming the rows; writes go through the
main screens' services). Phase 7 added `board.test.js` (who may do what on the board,
§4; problems open only with a criterion and use staff-time days; a scored criterion
can't be removed; a conflict of interest blocks scoring in the page, the service and the
database and removes earlier scores; the weighted score counts submitted reviews only;
decisions are admin-only, made once, emailed with a fresh portal link and noted in the
CRM; milestones planned → report due by the job and at save time → report sent →
approved → funds released, or changes requested; Needs review and the board's waiting
count agree) and `portal.test.js` (portal links: 32 random bytes, only the SHA-256
stored, 90 days, replaced by each email; the private page and its 410 for bad links;
"Email me a new link" with its matching rules and rate limits; the application form's
fields, PDF checks, spam rules, rate limits and CRM matching; progress reports with
files checked by their bytes and no EXIF; board files never reachable outside the
board, even by id; the board page's problems and funded teams; every word is CMS text).
`client-content.test.js` covers `npm run content:client` with a content folder it makes
itself (two generated JPEGs and a `photos.json`): `--list-files` names only the files a
run reads; the dry run changes nothing; `--apply` gives each block a new version,
audited as the command line, with SRCA's words (About's mission and history as edited
for one voice, the history giving the spec's founding year) and the placeholder flag
cleared; the page introductions stay empty; the board and leadership list gets no one
(the founders have their own section on About); the photos are usable
website images; a second run changes nothing; held-back text appears nowhere and "Where
the money goes" stays a placeholder; text the owner published since (a Restore
included) is left alone unless `--overwrite-edits`, and unpublished changes always are;
`--photos-only` ignores the text; a deleted photo is never loaded again; an editor's
save between the plan and the writes stops the run with nothing written; a
`photos.json` field the library refuses stops `--apply` before any write; the command
line exits 1 for edited text and works with a one-connection pool.
Phase 9 added `activity.test.js` (Activity history: every action the code writes has a
label, who may open it, each filter and its index, the staff-time day boundary, paging,
the entry page in words with nothing hidden leaking, write methods refused),
`budgets.test.js` (§16: each public page's first load under 1 MB, the field app's
shell under 250 KB, the image and caching rules), `db-roles.test.js` (every claim in
`docs/DB_ROLES.md` against a database built as production is), `route-guards.test.js`
(every mounted route's sign-in, role, field-header and CSRF guard),
`production.test.js` (the app with `NODE_ENV=production`: cookie flags, idle limits,
HSTS, CSP, the HTTPS redirect, `/media` headers), `rate-limits.test.js` (the field API
and media limits), `upload-metadata.test.js` (XMP refused on every upload path) and
`docs.test.js` (what §20 asks each document to contain, the figures they quote, no
stray placeholders).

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
public until an editor approves it; then the project card's bar, the Home figure
and its "As of" date, the project page's figure and photo update; recording the
person's consent withdrawal then removes the photo from every public page (404).
`tour.spec.js` (§21.2, about 4 minutes, at 1440×900 and on a Pixel 7) reaches every stop
by scrolling, by the rail and by previous/next, checks that the connector line and the
numbers match the open card at each stop (by sampling the map's canvas), follows
Featured projects → Show on map, and checks reduced motion from the system setting,
the cookie and the toggle, and that tabbing never scrolls the stage.
`pin-flow.spec.js` (§21.2, about 40 s): an editor features a project that has an
approved entry, types its location, publishes, and an already-open Home page shows the
pin after its next 30 s poll. `university.spec.js` (§19 phase 7, about 40 s): a visitor
applies on a phone with a PDF proposal; an editor scores every criterion and the
weighted score appears; a second reviewer declares a conflict of interest and a score
sent anyway is refused; an admin approves with a note and adds two milestones, the first
due within 14 days so it turns to Report due; the applicant follows the newest emailed
link (earlier ones answer 410), sees the decision and milestones, and sends a progress
report with a PDF and a phone photo whose EXIF location never reaches the server; the
admin accepts it and the milestone is approved. Its axe scans cover the application form
with its errors, the private page, a report sent back and the "link no longer works"
page. Phase 9 added `a11y-staff.desktop.spec.js` and `a11y-staff.spec.js` (axe, target
size and a Tab walk on every kind of admin screen as admin, editor and viewer, on
desktop and a Pixel 7, and every field app screen, sheet and banner), `keyboard.desktop.spec.js`
(every public page and the four §21.4 tasks with the keyboard alone), `activity.spec.js`,
`crm.desktop.spec.js` (§21.3 steps 8 and 9), `pin-approval.spec.js` (the pin editor's
approval review), `field-users.spec.js` (a second person on the same phone),
`rule-editor.desktop.spec.js` (a new rule's preview logs no console error) and
`static-map.spec.js` (the project page's small map is drawn). The PR #8 merge added
`pin-errors.desktop.spec.js` (the pin editor keeps an error until it is closed,
DECISIONS §63).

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
DECISIONS §62). Create the owner's first sign-up link with `create-admin` (step (j)), then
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
- **No email sent by the app through SES has been recorded yet.** SES production
  access was granted on 2026-12-01, so mail is no longer limited to verified addresses.
  The invite, the CRM reply, the auto-reply, the notifications and the 08:00 digest all
  go through the same `sendEmail`, and locally and in the tests they run with
  `EMAIL_MODE=log`. Step (g2) of `infra/README.md` tests SES from the app.
- **SRCA's confirmations:** the team size (About's editable default is the
  specification's "About 115 people work with SRCA." from §1.1 and §6.3; the
  client-content loader publishes the deck's 110 instead, DECISIONS §46), the meaning of
  SRCA's own numbers (the projects loader writes and approves four from SRCA's deck at
  the user's request, DECISIONS §47; with the demo seed alone they are drafts with
  "Needs SRCA definition", so Our impact shows only the example number until an admin
  approves them in Numbers we count; business figures don't wait for that, §6.3), the
  privacy policy and accessibility statement drafts (`docs/PRIVACY_POLICY.md` lists the
  reviewer's questions), and whether field accounts keep signing in without a code
  (DECISIONS §44). Website → Live pages lists every section that still needs SRCA's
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
  §5.3 makes every approved website image usable; the Photos & files detail page warns
  when such a picture has no consent linked. Hiding them automatically would need a
  change to `v_media_public_usable` and the team's agreement.
- **Home's hero has no picture by default.** `home.hero.image` is an optional image the
  owner chooses (only consented photos are allowed, §6.4); when set it fills the map
  stage behind the headline, dimmed. It loads eagerly, beside the stylesheets, so a
  chosen photo delays Home's first paint (by about 0.2 s with the demo seed's 17.5 kB
  picture, `docs/PERFORMANCE.md`). Our work and project pages don't use the six map
  illustrations, so a project without a usable photo has no cover image there.
- A field photo first marked "nobody shown" that later had a consent linked and then
  unlinked stays off the website (fail-closed, `docs/DECISIONS.md` §17) until someone
  sets **People in this photo** back to "No" in Photos & files, or links a consent that
  allows photos.
- **"Sent under the earlier plan" is worked out, not stored** (DECISIONS §56). The
  review can't see a post saved after a plan change on a phone that had not yet
  downloaded the new plan; its missing requirement shows as ✗ without the explanation.
- The field app's version (`APP_VERSION` in `public/field/version.js`, now
  `1.0.0-p9.3`) is bumped by hand. Any change to a file the service worker precaches
  (anything in `public/field/`, or `/js/map/coastline.js`) needs a bump, or phones keep
  the old app.
- Rate limits are kept in each instance's memory, so with two instances a client can
  get up to twice the limit; the database-backed account lockout is shared.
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
- **Moving a pin moves its project's public location at once,** even while approval is
  required (the editor says so). Location isn't a versioned field anywhere (the project
  form changes it directly too), so it has no draft or approval step.

## Documents

- `docs/ADMIN_GUIDE.md`: plain-language guide for the owner (also shown inside the admin):
  publishing an update (the visual editor, lists, earlier versions, approval, menu,
  brand, emails, Photos & files, documents), featuring projects on the home page map,
  filling in SRCA's own content, settings,
  approving a field entry, projects and check-in plans, Numbers we count, the field team
  and the field app, stories and business profiles, answering an inquiry, exporting the
  CRM, running the university board, using the Data screen, Activity history, recording
  a consent withdrawal, adding a team member and signing out a lost phone.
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
