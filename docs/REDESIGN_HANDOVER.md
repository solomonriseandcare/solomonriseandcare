# Admin and field app redesign: hand-over (2026-12-02 morning)

Branch `admin-field-redesign` (pushed; not merged to `main` or `srca-v1`). Built overnight from
`ADMIN_FIELD_REDESIGN_PROMPT.md`, then put through a security hardening pass and a whole-site
sweep (design consistency, code and black-box security, bot resistance, functional tests, loose
code). Every decision is in `docs/DECISIONS.md` §64–§96; §65, §93, §94, §95 and §96 list the
defaults chosen while Julian was asleep. Admin help: `docs/ADMIN_GUIDE.md`; old addresses:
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
5. **Turn sign-in codes ON for field accounts before the graded run** (Data → Tables → Settings →
   `require_mfa_for_field`). Wrong passwords now lock per account and address, so a password-only
   account has no account-wide guess limit. Cost: field workers need an authenticator app.
6. **Cloudflare: keep the apex DNS-only (grey cloud) for the graded run.** Proxying first needs a
   code change (trust Cloudflare's IP ranges). Never use Bot Fight Mode or Under Attack Mode: the
   field app's background sync can't pass their challenges. DNSSEC and CAA records are free extras.
7. **ALB (free): yes** to `drop_invalid_header_fields`, a host-header rule with a default fixed 404,
   and access logs in S3 (14-day lifecycle). **AWS WAF: skip for now** (paid; the app has its own
   per-IP limits).
8. **Budget: US$30** in both AWS Budgets and the Spending page (`HOSTING_BUDGET_USD`, now $70 from
   the brief), plus a 50 GB/month data-transfer alert.
9. **Holidays:** "working days" still skip US holidays. **Switch to Solomon Islands holidays**
   (small change in `src/services/holidays.js`).
10. **Roles: confirm** (no permission was changed). Invites offer Field staff, Admin, View only;
    existing editors stay "Website editor". Editors see only website changes in Activity and may
    Undo them. Spending & traffic: admin and viewer. Data → Tables and CSV downloads: admins with a
    fresh code. Help-message pictures: Team managers and the sender only.
11. **Product calls left open:** a Try again / Delete screen for refused field entries (Contact us
    has one; entries don't); whether a viewer or editor following `/login?next=/field/` should land
    in the field app (today: /admin with a note); whether the demo database should show the three
    headline numbers; the form limits on shared networks (5 accepted posts an hour per IP per form).
12. **Have a Pijin speaker check `public/field/strings.json`** (marked `"draft": true`).
13. **Write SRCA's own meaning and counting rule for the six real indicators** (Projects → Tags &
    indicators); an indicator can only go on the website with a definition.

## 2. Defaults to confirm (all in DECISIONS §65, §93–§96)

Pijin code `pis`; up to 60 photos per entry; phones hold every waiting/sent-back entry plus the
newest 50 others and the exact point and address of each assigned project (shelters included); a
new Entry links itself to the earliest due check-in; To do looks 14 days ahead; one check-in line
per project (older rules drop out on the first Save); a goal can use any project indicator (sum for
summed ones, else the latest value) and shows publicly whenever set; no exact points were copied
from the rounded public points ("Location not set yet" until set); Featured goes live at once but
stays off the map until an approved entry; field upload caps 500 uploads / 500 MB / 20 Contact us
messages per account per day; one Contact us email per sender per 15 minutes; staff alert emails at
most 30 an hour per person (shared across kinds); weekly summary Mondays 08:00; "File storage" for
the brief's "photo storage"; no self-service email change.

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
- Public progress: a goal project ("105 of 150 …" bar), an ongoing one ("Ongoing since …").
- Inquiries → Contacts: several emails, Make main, Merge two contacts.
- DevTools: cookies are `__Host-srca.sid` / `__Host-srca.csrf`; nobody was signed out.

## 4. Known limits

- No satellite imagery until the key is set, and none offline with Esri.
- Pijin is an unreviewed draft; words from the database (indicator names) stay English.
- The required-number leniency for old phones trusts the phone's clock.
- Website editor: the picture picker has no framing control (framing is in the picture panel);
  "Projects on the website" is tight at 1280 px.
- nginx still accepts 52 MB bodies on every address (narrowing it is a later, tested change);
  MapLibre 5.24.1 needs a network install (`scripts/vendor.mjs`).
- Everyone behind one NAT shares the per-IP sign-in and visitor limits: during the graded run,
  sign in before the attack starts and present over mobile data if "Too many requests" appears.

## 5. For the build session

1. Merge `origin/main` into this branch again before deploying; `npm test` and `npm run test:e2e`.
2. Snapshot the database; record the pre-flight numbers (`infra/DB_INIT.md`, Applying a migration).
3. Apply, in order: `2026-12-01-website-image-framing.sql` (if production still lacks it),
   `2026-12-02-admin-field-redesign.sql`, `2026-12-03-users-last-seen-updated-at.sql`. The new app
   refuses to start without them (`missingColumns()` in server.js). On "deadlock detected" or a lock
   timeout, run the file again. `2026-12-02-team-inbox.sql` only once the contact@ mailbox exists.
4. Environment: `STAFF_TZ=Pacific/Guadalcanal`; once the mailbox exists `MAIL_FROM` and
   `MAIL_REPLY_TO` = `contact@solomonriseandcare.org` (optional `MAIL_FROM_NAME`); `MAP_TILES_URL`
   through Secrets Manager (never printed); `MAP_TILES_ATTRIBUTION` unset for Esri; `COST_EXPLORER`
   unset (auto = on in production).
5. IAM (Julian applies it): `infra/iam/srca-eb-ec2-role-policy.json`, statement
   `ReadMonthlyCostsForTheAdmin` (`ce:GetCostAndUsage`); steps in `infra/iam/README.md`. Until then
   Spending & traffic shows "Not connected yet".
6. Production cookie names change to `__Host-`; old cookies carry over until 2027-02-15.
7. After deploy: the partners check query in the migration header; each project's indicators and
   goals; if the Privacy policy or "Reply from staff" text was edited in production, update it by
   hand (see DECISIONS §92).
8. Withdrawn: `2026-12-04-unused-cms-blocks.sql` (it deleted 35 retired text blocks; their rows
   stay, DECISIONS §96). Ignore any note asking to apply it.
