# Admin and field app redesign: hand-over (2026-12-02 morning)

Branch `admin-field-redesign` (pushed; not merged to `main` or `srca-v1`). Built overnight from
`ADMIN_FIELD_REDESIGN_PROMPT.md`, then put through a security hardening pass and a whole-site
sweep (design consistency, code and black-box security, bot resistance, functional tests, loose
code), then the build session's verification fixes (`bfix/*`, merged 2026-12-02 morning), then
Julian's 2026-12-02 request (several check-ins per project, picture framing; `feat/checkins` and
`feat/framing`). Every decision is in `docs/DECISIONS.md` §64–§139; §65, §93, §94, §95, §96 and
§97 list the defaults chosen while Julian was asleep, and §100 those of his request (§139 its review fixes). Admin help: `docs/ADMIN_GUIDE.md`; old addresses:
`docs/ADMIN_NAVIGATION.md`.

## 1. Decisions only Julian can make (recommendation in bold)

1. **Satellite map: Esri World Imagery, online only** (free tier; Esri's terms forbid offline
   caching). Offline, phones show the island map with the exact point, address and coordinates.
   The alternative is a paid provider with offline tiles (about US$80 a month plus new code).
2. **Create the ArcGIS Location Platform key today**: imagery basemap only, referrers limited to
   the production and test hosts, a usage alert, no payment method. Give the full tile URL to the
   build session privately (it goes into Secrets Manager as `MAP_TILES_URL`).
3. **Confirm the contact@solomonriseandcare.org mailbox exists.** `MAIL_FROM`, `MAIL_REPLY_TO` and
   the `2026-12-02-team-inbox.sql` migration all wait on it.
4. **Allow one real test email** (a staff reply with the new signature and logo) to your own
   address, to check SES accepts the inline logo. If Gmail shows it as an attachment, turn the logo
   off in Inquiries → Automatic emails.
5. **Field accounts keep password-only sign-in (DECISIONS §44)**, now with an account-wide
   ceiling (§97): after about 30 wrong passwords for one account in 24 hours, a password from an
   address that account has never signed in from is refused, and every active admin gets one
   email ("Many wrong passwords for one account"). Addresses it signed in from before keep working
   under their own per-address lock; the next good sign-in clears the count. Below 30, guessing
   is still limited only per address. The full fix stays available: sign-in codes for field
   accounts (Data → Tables → Settings → `require_mfa_for_field`); cost: field workers need an
   authenticator app. Confirm the 30 / 24 h / admin email defaults.
6. **Cloudflare: keep the apex DNS-only (grey cloud) for the graded run.** Proxying first needs a
   code change (trust Cloudflare's IP ranges). Never use Bot Fight Mode or Under Attack Mode: the
   field app's background sync can't pass their challenges. DNSSEC and CAA records are free extras.
7. **ALB (free): yes** to `drop_invalid_header_fields`, a host-header rule with a default fixed 404,
   and access logs in S3 (14-day lifecycle). **AWS WAF: skip for now** (paid; the app has its own
   per-IP limits).
8. **Budget: US$30** in both AWS Budgets and the Spending page (`HOSTING_BUDGET_USD`, now $70 from
   the brief), plus a 50 GB/month data-transfer alert.
9. **Holidays: done.** "Working days" skip Solomon Islands public holidays since the final polish
   (R35, DECISIONS §128; `HOLIDAY_COUNTRY = 'SB'` in `src/services/holidays.js`).
10. **Roles: confirm.** Invites offer Field staff, Admin and Website editor; View only stays for the
    accounts that already have it and is no longer offered (final polish D4, R23). A Website editor
    sees and edits only the Website; Activity history, with Undo, is for admins only
    (`activity.website` in `src/middleware/roles.js`). CSV downloads and Data → Tables (now reading
    a table as well as changing one, §97) need an admin with a sign-in code from the last 15
    minutes. Spending & traffic: admin and viewer. Help-message pictures: Team managers and the
    sender only.
11. **Product calls left open:** a Try again / Delete screen for refused field entries (Contact us
    has one; entries don't); whether a viewer or editor following `/login?next=/field/` should land
    in the field app (today: /admin with a note); whether the demo database should show the three
    headline numbers; the form limits on shared networks (20 accepted posts an hour per IP per form
    since final polish call 26, `FORM_POSTS_PER_HOUR` in `src/middleware/rateLimits.js`).
12. **Have a Pijin speaker check `public/field/strings.json`** (marked `"draft": true`).
13. **Write SRCA's own meaning and counting rule for the six real indicators** (Projects → Tags &
    indicators); an indicator can only go on the website with a definition.
14. **The quarterly report's late decisions** (DECISIONS §148): 15 (Stop), 16 ("Send news" off
    pauses a send), 17 (form sign-ups greeted "Hello there,"), 18 (names taken out of story text
    before Claude) and 22 (the no-AI draft's wording stays in code). **Approved as built**
    (Julian, 2026-12-02, §150).
15. **The privacy page's words about Claude** (`src/content/pages/privacy.js`, and
    `docs/PRIVACY_POLICY.md`): it says story text is sent "without names"; the late review asks
    for "with people's names taken out" (names are removed as far as the app can find them).
    **Approved as built** (Julian, 2026-12-02, §150): the words stay "without names".
16. **After the deploy:** the v1 logo files under `/brand/v1/` were replaced in place and are served
    with a one-year cache (`staticCacheControl` in `src/app.js`). The app's names are DNS-only in
    Cloudflare, so Cloudflare holds no copy and there is nothing to purge; browsers that already
    loaded the old files keep them for up to a year (only new file names would reach them sooner).
    If the site is ever proxied through Cloudflare, purge `/brand/v1/*` then. In Photos & files
    replace or delete the old logo rows (production keeps the Figtree SVG bytes and old captions).
    Re-create or edit any quarterly report draft made before launch (for example the Q4 2026
    example report, if someone made it): its links use the preview host.

## 2. Defaults to confirm (all in DECISIONS §65, §93–§100)

New this morning (DECISIONS §98, Julian's request): **admins see every project in the field app** and can post to any of them; their To do and check-in links stay limited to the projects whose field team they are on (default to confirm).

From Julian's 2026-12-02 request (DECISIONS §100, review fixes §139; he asked to push the questions off for now): **several check-ins per project**, each with a name, a type (Entry, Photos or Story) and how often or once, replacing §72's one line (Save no longer takes other rules out of the plan; numbers stay per project); To do shows one row per check-in and Add entry lists them under "Due now", each opening its own form, linked; a post without a check-in links to the earliest due one **of its own type** (not one sent after the form's ×, field app 2.1.1); a new or moved one-time check-in must be today or later, whatever the project's status (a first plan's past days and an open check-in that moves with it excepted), two identical check-ins are refused, and a sent one-time check-in keeps its day when the project's start moves; the phone groups a check-in's dates by name and type. Open: a removed check-in's late dates stay on To do (no Skip in the new admin). **Picture framing** is back in the Website editor's picture panel (open, with previews in each place's shapes, part of the draft, undone from Activity), a project's Website section (a new cover framed in the same Save) and Projects on the website (a Framing dialog); Activity says a picture's framing on each side; the old Photos & files screen stays gone.

Pijin code `pis`; up to 60 photos per entry; phones hold every waiting/sent-back entry plus the
newest 50 others and the exact point and address of each assigned project (shelters included); a
new post links itself to the earliest due check-in of its own type; To do looks 14 days ahead;
several check-ins per project (§100, above); a goal can use any project indicator (sum for
summed ones, else the latest value) and shows publicly whenever set; no exact points were copied
from the rounded public points ("Location not set yet" until set); Featured goes live at once but
stays off the map until an approved entry; field upload caps 500 uploads / 500 MB / 20 Contact us
messages per account per day; one Contact us email per sender per 15 minutes; staff alert emails at
most 30 an hour per person (shared across kinds); weekly summary Mondays 08:00; "File storage" for
the brief's "photo storage"; no self-service email change. From the verification fixes (§97): the
password ceiling (30 wrong passwords in 24 h, admins emailed); Data → Tables asks for a fresh code
to read; the Dashboard's eighth card, Key figures (median first reply over 30 days, share within 5
working days, Check-ins on schedule); a field phone whose session the server ended forgets its
projects, exact points and map key (outboxes and drafts stay), and lost field access shows "This
account can't use the field app"; the field photo cap is strict (the photo that would cross it is
refused); numbers from approved entries become optional indicators (below). From the release
verification (§99): the ceiling's admin email goes out again when an account signs in and is then
guessed at 30 more times the same day, and an alert whose emails were all over the hourly cap is
sent on a try after that hour.

## 3. What to check on the test site

- Sign in as admin, editor, viewer: Dashboard, every sidebar item, badges; `/admin/review` and
  `/admin/map` redirect. Below 1024 px the Menu opens the sidebar as a drawer.
- Field app on Android and iPhone: projects search, Late/Due tags, a project with an exact point
  shows the satellite map (with the key set); airplane mode shows the island map; Directions opens
  the maps app; post an Entry, Photos and a Story; Pijin, text sizes, high contrast; Contact us.
- Send an entry back with a reason; the phone shows "Why it came back" and Fix; the fixed entry
  returns as waiting. Sending back without a reason is refused.
- To review: a photo with People = Yes and a consent record appears on the public page.
- A project page: one Save; set a goal; click the satellite map to move the pin.
- Website → About: edit a part, Preview at laptop and phone, Publish, Undo from Activity history.
- Website → Home or About: click a picture; frame it (click or drag the ring, or the arrow keys), watch the
  previews and the page, Preview, Publish, then Undo the framing from Activity history. A project page:
  choose a new cover, frame it, one Save; Website → Projects on the website: **Framing** under a picture.
- A project page → Check-ins: add an Entry every month, a Photos check-in every 3 months and a
  one-time Story; Save; Remove one (its past check-ins stay). On the phone (after a sync, then in
  airplane mode): To do has one row per check-in, Add entry lists them under "Due now", a row opens
  its own form with the check-in named and a ×, and a post from the three choices clears the
  earliest due check-in of its own type.
- Public progress: a goal project ("105 of 150 …" bar), an ongoing one ("Ongoing since …").
- Inquiries → Contacts: several emails, Make main, Merge two contacts.
- DevTools: cookies are `__Host-srca.sid` / `__Host-srca.csrf`; nobody was signed out.
- Dashboard: the Key figures card (median working days to first reply, % within 5, Check-ins on
  schedule). Data → Tables asks for a code again after 15 minutes.
- Field app: deactivate a test worker; on the next sync with signal their phone shows "You are
  signed out" with no projects left, and a post they made offline sends after they sign in again.

## 4. Known limits

- No satellite imagery until the key is set, and none offline with Esri.
- Pijin is an unreviewed draft; words from the database (indicator names) stay English.
- The field app is now "Rise OnTheGo" (DECISIONS §151), but the sideloaded Android app's launcher label changes only when Julian rebuilds it with Bubblewrap (he holds the keystore); `twa/` was not touched.
- The required-number leniency for old phones trusts the phone's clock.
- Website editor: the picture picker has no framing control (framing is in the picture panel,
  shown as soon as a picture is chosen, DECISIONS §100); "Projects on the website" is tight at
  1280 px.
- Reports & documents: a legitimate photo-heavy PDF can be refused as active content ("This PDF
  contains parts that run or open other files") about 1 time in 25 at 10 MB, because the safety
  check scans picture bytes too and a photo's data can happen to read `/JS`. Exporting the same
  file again gives the same bytes; the way round is an export that re-encodes the pictures (for
  example Print, then "Save as PDF"). Skipping picture data would let a hidden script through;
  relaxing only `/JS` (refuse it only when `/JavaScript` also appears) is Julian's call after a
  security review, as it changes the refused names.
- nginx still accepts 52 MB bodies on every address (narrowing it is a later, tested change);
  MapLibre 5.24.1 needs a network install (`scripts/vendor.mjs`).
- Everyone behind one NAT shares the per-IP sign-in and visitor limits: during the graded run,
  sign in before the attack starts and present over mobile data if "Too many requests" appears.
- Not fixed by the verification round (§97): a field phone that never comes back online keeps its
  cached projects (no offline time limit), and map tiles in the browser's own cache can't be
  cleared; below the 30-failure ceiling a password-only account is limited only per address;
  §9.2's separate "Check-ins overdue" card (they are in field workers' To do and the weekly
  summary); the carousel can show fewer than 24 updates when older entries qualify. For the build
  session: the two deploy findings (check `MAP_TILES_URL` with `src/config.js` before writing it;
  the deploy block's smoke test against the preview host and a live-version check), and
  `infra/DB_INIT.md`, `infra/README.md` and `docs/RUNBOOK.md` still say the 2026-12-03 file may run
  "before or after" the deploy and that old cookies last until 2027-02-15.

- Known gaps from the quarterly report's late review: news sign-up is single opt-in (no
  confirmation email; form sign-ups are greeted "Hello there,"), and `public-safe.js`
  `scrubNames` does not NFC-normalise, skips 2-letter name parts and possessives
  (`prepareFacts` redacts capitalised words in story text first, DECISIONS §148, 18).

## 5. For the build session

1. Merge `origin/main` into this branch again before deploying; `npm test` and `npm run test:e2e`.
2. Snapshot the database; record the pre-flight numbers (`infra/DB_INIT.md`, Applying a migration).
3. Apply, in order: `2026-12-01-website-image-framing.sql` (if production still lacks it),
   `2026-12-02-admin-field-redesign.sql`, `2026-12-03-users-last-seen-updated-at.sql` and
   `2026-12-04-final-polish.sql`, all four **before** the deploy, then
   `2026-12-05-adjustments-removals.sql` before deploying indicator adjustments (DECISIONS
   §160). The new app refuses to start without them (`missingColumns()` and, for the
   2026-12-03, final-polish and adjustments triggers, `missingTriggers()` in server.js). `db-init --migrate` now waits at most 5 s
   for a lock and prints each file's notices; on "deadlock detected" or a lock timeout nothing
   changed: look for "idle in transaction" in `pg_stat_activity` and run the file again.
   **Correction to a comment in `2026-12-04-final-polish.sql` (review MIG-1):** lines 120-124 say
   that locking the views first, before their tables, avoids a deadlock with a public page. Under
   load that is not true: a page query that names a table before a view takes the table first,
   locking a view also locks the tables it reads, and the two can each wait for the other, so
   Postgres ends one of them with `deadlock detected`. When that is the migration, nothing changed
   (the file is one transaction). The file is frozen (production runs it as written), so the
   comment stays; apply it on a quiet database (no busy `srca_app` sessions in `pg_stat_activity`)
   and on `deadlock detected` or a lock timeout run it again at once.
   `2026-12-02-team-inbox.sql` only once the contact@ mailbox exists. The redesign file changed
   after the sweep (item 10, §97; old sha256 `32cf16ca…`): besides each project's check-in rule
   numbers it now also adds every number from the project's approved, non-example entries as an
   optional indicator after them (never Required). Production has not applied it, so nothing to
   undo; a local database that recorded the old file needs `npm run db:reset` to see the change.
   Later (§158, 2026-12-03): `2026-12-05-project-indicator-website.sql` adds
   `project_indicators.on_website` (default true, idempotent); apply it before deploying any
   main that includes it, since `missingColumns()` refuses to start without it. (The file's own header says
   "before or after the deploy": that holds only for the old app; it is frozen, so not corrected there.)
   Later still (§164, 2026-12-04): `2026-12-07-project-indicator-website-choice.sql` adds the
   empty table `project_indicator_website_off` (an Off website choice kept for an unticked
   indicator); apply it after the 2026-12-06 file and before deploying any main that includes
   it, since `missingColumns()` refuses to start without it. The app before it runs on it unchanged.
4. Environment: `STAFF_TZ=Pacific/Guadalcanal`; once the mailbox exists `MAIL_FROM` and
   `MAIL_REPLY_TO` = `contact@solomonriseandcare.org` (optional `MAIL_FROM_NAME`); `MAP_TILES_URL`
   through Secrets Manager (never printed); `MAP_TILES_ATTRIBUTION` unset for Esri; `COST_EXPLORER`
   unset (auto = on in production). Two new keys in the `srca/prod/app` secret (DECISIONS §137):
   `EMAIL_LINK_SECRET` (48 random bytes, base64, in place before the sending switches go on and
   before `SESSION_SECRET` is ever rotated) and `ANTHROPIC_API_KEY` (Julian adds it, after
   production's `/privacy` names Anthropic). Their Beanstalk mappings, as option settings (the
   `XXXXXX` is the secret's own ARN suffix):
   `[{"Namespace":"aws:elasticbeanstalk:application:environmentsecrets","OptionName":"ANTHROPIC_API_KEY","Value":"arn:aws:secretsmanager:ap-southeast-2:366622680836:secret:srca/prod/app-XXXXXX:ANTHROPIC_API_KEY"},{"Namespace":"aws:elasticbeanstalk:application:environmentsecrets","OptionName":"EMAIL_LINK_SECRET","Value":"arn:aws:secretsmanager:ap-southeast-2:366622680836:secret:srca/prod/app-XXXXXX:EMAIL_LINK_SECRET"}]`
5. IAM (Julian applies it): `infra/iam/srca-eb-ec2-role-policy.json`, statement
   `ReadMonthlyCostsForTheAdmin` (`ce:GetCostAndUsage`); steps in `infra/iam/README.md`. Until then
   Spending & traffic shows "Not connected yet".
6. Production cookie names change to `__Host-`; old cookies carry over until 2027-03-02 (the
   deploy day 2026-12-02 + 90 days, `HOST_PREFIX_DEPLOYED_ON` in `src/middleware/auth.js`; move it
   to the real day if the deploy slips past 2027-01-31).
7. After deploy: the partners check query in the migration header; each project's indicators and
   goals (loader-made projects get their baseline numbers as optional indicators; review the
   Required attendance on school-fees); if the Privacy policy or "Reply from staff" text was edited
   in production, update it by hand (DECISIONS §92; for the policy also §97: remove the
   `srca_admin_prefs` item, say "up to three cookies", and use the new "No tracking" sentence).
8. Withdrawn: `2026-12-04-unused-cms-blocks.sql` (it deleted 35 retired text blocks; their rows
   stay, DECISIONS §96). Ignore any note asking to apply it.
