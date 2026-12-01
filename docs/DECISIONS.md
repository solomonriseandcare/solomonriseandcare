# Decisions

The build specification is the source of truth. This file records (1) the decisions the
specification itself asks us to write down, and (2) every choice we made where the
specification was silent or needed interpreting, each with a short reason. New entries
are added at the end of each build phase, grouped by area, without repeating one
another. "§" numbers refer to the specification.

## 1. Decisions the specification lists (§20)

| Decision | Why |
|---|---|
| **GPS is automatic but non-blocking.** The field app records location when the phone has a fix, and a post never waits for or requires one. | Field staff work where a fix can take minutes or never come; losing a visit report over GPS would be worse than a report without coordinates. |
| **Images and PDFs are stored in PostgreSQL (`bytea`), not S3.** | One store to back up, restore and secure; the volumes are small (photos are resized on the phone), and a single RDS backup then covers everything. |
| **No NAT gateway.** App instances sit in public subnets behind the load balancer, with security groups allowing only the load balancer in. | Saves about US$30+ a month on a small nonprofit budget; "private app subnets + NAT" is documented as the hardening option with its cost (phase 8). |
| **MapLibre GL JS pinned at 5.24.0** (and Lenis 1.2.3), self-hosted in `public/vendor/`. | The tour (Appendix C) was matched against this exact version. Its advisory GHSA-jrc7-96c5-q579 (popup HTML) is accepted with a rule: never pass untrusted text to `Popup.setHTML`; build popup DOM with `textContent` (also in `docs/CONVENTIONS.md`). |
| **The bounds change:** the map's north edge moves from −5.5 to −4.9 (bounds lon 155.0–170.5, lat −12.9 to −4.9). | Keeps Ontong Java atoll (Malaita Province) inside the area pins can be placed. |
| **Three admin roles plus field accounts** (admin, editor, viewer, field). | The brief asks for admin, editor and viewer; field staff need a fourth kind of account that can use only the field app. |
| **AI features are deferred** (triage, draft replies, donor updates). | Team decision for version 1.0; the plan, safeguards and test approach go in `docs/AI_PLAN.md`. |
| **Donate is an inquiry, not a payment.** Donate pages end at the shared inquiry form, and staff follow up with giving options; only an admin-approved external giving link may add a "Give online" button. | SRCA has no donation process yet and wants donors and partners to go through the inquiry/CRM flow; tax deductibility for US donors to an overseas NGO is not simple. |

## 2. Foundation: app pipeline, configuration and operations (phase 1)

- **Proxy trust is 2 hops** (`TRUST_PROXY_HOPS` in `src/app.js`), not §15's 1. In the
  §17.6 deployment a request passes the ALB and then Beanstalk's nginx; with 1 hop
  every visitor would share the ALB's address, collapsing the per-IP limits and the
  salted `ip_hash`. Two hops is still unspoofable. nginx must keep its default
  `X-Forwarded-For` handling; if that ever changes, drop to 1 in the same change.
- **`GET /api/health/deep`** (admins only, `no-store`) also returns the client IP and
  protocol the app sees, as the post-deploy check for the proxy setting. The address
  goes back to the caller only and is never logged or stored.
- **`/api/health` is mounted before the session middleware**, so a load-balancer probe
  never reads the session table and a database outage does not mark instances unhealthy.
- **CSP is exactly §15's list, plus `frame-src 'self'`.** Helmet runs with its defaults
  off so it adds nothing else (such as `upgrade-insecure-requests`). Without
  `frame-src`, browsers fall back to `child-src blob:` and refuse the same-origin iframe
  the §8.3 visual editor needs; cross-origin frames stay blocked.
- **Referrer-Policy is `same-origin`**, not helmet's `no-referrer`, because no-referrer
  makes browsers send `Origin: null` on same-origin form posts, which would fail the
  §15 Origin check.
- **HSTS** (`max-age=31536000`) is sent only when `NODE_ENV=production` and
  `PUBLIC_BASE_URL` is https on a host other than `*.elasticbeanstalk.com`: that is how
  "once the custom domain works" is detected without a new variable.
- **The app's HTTPS redirect** fires only when `X-Forwarded-Proto` is present and says
  http, and it redirects to `PUBLIC_BASE_URL` (308 for non-GET), so health checks are
  never redirected and a forged Host header cannot choose the target.
- **Two environment names beyond §3:** `DB_POOL_MAX` (optional pool size per instance,
  default 10, to stay within a small RDS's connection limit) and `DB_ADMIN_URL` (local
  scripts and tests only; never on Beanstalk, where the SQL runs from CloudShell).
- **Empty variables count as unset**, so `cp .env.example .env` gets the defaults.
  Outside production, missing `SESSION_SECRET`, `MFA_ENC_KEY` or `IP_HASH_SALT` get
  random values for that process with a warning; production stops at boot.
- **RDS TLS always verifies the certificate** (CA bundle in `certs/`, added in phase 8,
  falling back to `NODE_EXTRA_CA_CERTS`); never `rejectUnauthorized: false`.
- **Database types:** bigints arrive as JS numbers and `date` columns as `YYYY-MM-DD`
  strings, avoiding `'12'` vs `12` comparisons and off-by-one-day time-zone bugs.
- **Sessions share the Knex pool** through a small adapter (one connection cap per
  instance). Expired-session pruning is off under test.
- **Static caching:** vendor, fonts, brand and any `?v=` URL are cached for a year;
  `public/field/**` and `.html` are `no-cache` because the service worker owns offline
  caching; everything else 5 minutes. `asset(path)` adds `?v=` + the first 10 hex of the
  file's SHA-256 (cached in production only, so CSS edits show in development).
- **`jsonForScript()`** escapes `<`, `>` and `&` as unicode escapes: the safe way to put
  data in `<script type="application/json">` under the no-inline-script CSP.
- **Request logs** strip query strings and replace token-like path segments with
  `:token`, keeping invite tokens and visitors' emails out of logs while keeping UUIDs.
- **Body limits:** urlencoded 64 kB (`extended: false`), JSON 256 kB; uploads use multer
  on their own routes.
- **Error pages are public pages**, so their text comes from CMS keys
  (`src/content/pages/errors.js`); `HttpError` messages go only to API clients and logs.
- **`maplibre-gl` and `lenis` are devDependencies**: production serves the committed
  copies in `public/vendor/`.
- **`npm run zip`** also leaves out `.git`, `.scratch`, `test-results` and
  `playwright-report`, and stores paths from the repo root so `Procfile`, `.platform`
  and `.ebextensions` sit where Beanstalk looks.

### Background jobs

- **Each job computes its exact next run in the target time zone**; a time skipped by
  daylight saving runs just after the jump. Missed runs are not caught up after a
  restart, which prevents duplicate digests on every deploy.
- **The instance that wins a job's advisory lock holds it at least 2 minutes**, because
  both instances fire at nearly the same moment and a quick job would otherwise release
  the lock before the other tried. Tested with two processes: exactly one ran.
- **Jobs are registered in `src/jobs/<area>.js`**, loaded automatically, owned by area.
- **`runJobNow` is for "run now" buttons and tests only**; it returns `{ran: false}`
  without waiting while the lock is held. §12's "when a project or rule is saved,
  generate its check-ins at once" calls the job's idempotent per-project function
  directly rather than the job; `ON CONFLICT (rule_id, due_date) DO NOTHING` makes an
  overlap with the nightly run harmless, and a save never waits behind a long run.
  (Phase 2 moved that call inside the save's own transaction, after locking the project
  row: see section 11.)
- **"Expire invites" (hourly)** switches nothing off, because a link already stops
  working the moment `expires_at` passes. It writes one `user.invite_expire` audit row
  (actor "system") per link that ran out unused, so the owner sees who never signed up.
  A natural expiry is `expires_at >= created_at + 7 days` (withdrawn or replaced links
  have `expires_at` moved earlier); reruns are idempotent. People still "invited" keep
  that status, because a disabled account could not be sent a new link.
- **`email_log` prune (weekly, Sunday 04:00 UTC)** deletes rows older than 180 days; it
  is retention housekeeping, logged by the job runner rather than audited.

## 3. Database (phase 1)

### Running the SQL

- **`schema.sql` runs in one transaction** with `SET LOCAL ROLE srca_owner` and plain
  `CREATE` (no `IF NOT EXISTS`): a failure leaves nothing behind, a second run on a live
  database fails loudly, and it behaves the same through `db:reset` or psql in CloudShell.
- **`roles.sql` makes `srca_owner` the database owner** (since Postgres 15 only the
  owner can create objects in `public`), and grants `srca_owner` to a non-superuser
  runner with INHERIT and SET (since Postgres 16 the RDS master gets only ADMIN on roles
  it creates). Tested with a simulated non-superuser master.
- **`roles.sql` is safe to run concurrently**: no `ALTER ROLE` or `COMMENT ON ROLE`, and
  `CREATE ROLE` catches both `duplicate_object` and `unique_violation`. `db:reset`
  serializes the cluster-wide steps with an advisory lock (tested with 8 parallel builds).
- **`db:reset` and the test helper refuse any database name not shaped like `srca` or
  `srca_<lowercase>`**, protecting `postgres`, the templates and other projects.
- **SQL errors report `file:line:column`**; harmless psql settings lines are skipped so
  the same files run in CloudShell.

### Roles and grants

- **CONNECT and TEMP are taken from PUBLIC**; only `srca_app` and `srca_readonly` get
  CONNECT back (least privilege: `srca_app` cannot even create temp tables).
- **`srca_readonly` is a NOLOGIN group role** (grant it to a named login; no shared
  password). Beyond §5.4's exclusions it is also denied password hashes, invite and
  portal token hashes, the MFA columns (including `users.mfa_last_step`) and the whole
  `mfa_recovery_codes` table, because §9.14 treats password, MFA and token columns alike.
- **`srca_app` gets only SELECT on views** (simple views are otherwise auto-updatable).

### Table design

- **`updated_at` is `timestamptz(3)`**, set by one trigger with `clock_timestamp()` that
  skips no-op updates. It doubles as the optimistic-locking token, and a JS Date holds
  only milliseconds; no-op saves do not break someone else's lock.
- **`created_at` is on every table** except `session` (the library's fixed shape).
- **All six publishable records also have** `published_by/at`,
  `approval_requested_by/at` and `approval_note` (§8.5 records who published, and "Send
  for approval" needs a place on records without a status column).
- **Version pointers are composite foreign keys** `(id, published_version_id)` →
  `versions(<record>_id, id)`, so a record can only point at its own versions.
  Convention: `draft_version_id` is the newest saved version, `published_version_id` the
  live one; after publishing they are equal (seeds point both at version 1).
- **Controlled redundancy kept consistent by composite keys:** inquiries and
  applications `(record_id, contact_id)` → `crm_contacts`; stories `(project_id,
  report_id)` → `field_reports`; `crm_notes (record_id, inquiry_id)` → `inquiries`, all
  `ON UPDATE CASCADE`, so moving a contact to another record moves its inquiries and
  notes too. Added in phase 1 because version 1.0 has no migrations.
- **`map_pins.project_id` is unique only among pins not soft-deleted** (a plain unique
  constraint would stop a project ever being featured again).
- **`crm_contacts.email` is nullable**, with a CHECK requiring email or phone (staff
  add phone-only contacts by hand); uniqueness still applies to every email.
- **Added `media.keep_internal`** (the field app's "Keep this photo internal") and
  **`consent_records.is_example`** (example stories need example consents). Elsewhere
  `is_example` is on root rows only; children inherit it.
- **Added `users.mfa_last_step`** (gate, phase 1): the newest 30 s sign-in code step
  the account has used, so each code works once (section 5).
- **Added `unique(giving_ranges.label)`** (a natural key for an idempotent seed), the
  `pg_trgm` extension with trigram indexes for CRM and media search (no pgcrypto;
  `gen_random_uuid()` is built in), `STORAGE EXTERNAL` on media bytes (already
  compressed), and expression indexes on `session` for `sess->>'userId'` and the
  pending sign-in's user id ("sign out all devices" uses both through a BitmapOr).
- **Multi-column CHECKs have descriptive names** (e.g. `checkins_skip_needs_reason`) so
  the Data screen can map violations to plain messages.
- **Rules enforced in the database as well as in routes:** no self-approval of field
  reports (CHECK); a `review_scores` trigger for conflict of interest, the criterion's
  maximum and same-problem; active users need a name and password. A conflict of
  interest declared after scoring is refused (the phase 7 service must delete that
  reviewer's scores and clear the recommendation in the same transaction).
- **PDF and SVG rules:** PDFs only for documents, SVG only for site images; the
  field-photo JPEG-only check is left to the upload code.

### Views and results

- **"Today" is `srca_today()`**: the `srca.today` setting when set (tests), otherwise
  the current date in the `staff_time_zone` setting. Invalid settings rows fall back to
  §9.13's defaults (`show_example_data` true, `America/Denver`), matching the settings
  service; the time zone is checked by catching the conversion error (pg_timezone_names
  cost 4 to 36 ms per lookup).
- **`checkin_due_dates()`** is the one schedule function the generator and progress view
  share. Months are added to the first due date, not chained (Jan 31 → Feb 28 → Mar 31).
- **`v_project_progress`** counts completion-rule occurrences not yet generated (the
  generator works 60 days ahead) and leaves skipped check-ins out of the total, so a
  long recurring rule never shows 100% early. (Phase 2 narrowed "not yet generated" to
  dates that will still be written, and added `v_checkins.is_tracked`: section 11.)
- **`v_public_results`:** month, quarter and year metrics cover the calendar period of
  the newest included entry (`period_start` exposed); metrics without data still get a
  row with a null value. "latest" adds each project's latest value; "max" is the single
  highest included value, not a sum of maxima. Percent metrics (unit "percent" or "%")
  are averaged, never added (e.g. progress toward self-sustaining is the mean of each
  business's latest value, rounded to 1 decimal).
- **"Included entries"** are the entries that actually make the number (each project's
  newest in the window for latest; the entry or tied entries holding the maximum for
  max). `as_of_date` and `source_report_count` use that set.
- **Helper views** `v_public_metrics`, `v_public_metric_entries` (also the "Where does
  this number come from?" list) and `v_project_results` make Our impact, project pages
  and pin cards apply one gate and one aggregation.
- **Example badges on figures:** `v_public_results` and `v_project_results` carry one
  `is_example` meaning "show the Example badge" (the metric, an entry or its project is
  an example); `v_business_figures` keeps the row flag and adds per-figure flags.
- **`v_business_figures` does not wait for the employees and self-sustaining
  definitions to be approved** (§6.3 requires the figures on every business page; the
  seeded definitions are drafts), but respects `show_example_data`.
- **`v_media_public_usable`** also accepts PDFs used by a published public document,
  excludes `keep_internal` media, and hides example media when example data is off.
  **`v_project_latest_photo`** uses only photos from approved entries.

### Seed data

- **Metric starting values:** people_served sum/all time; employees latest/all time;
  hours_worked sum/month; monthly_revenue (SBD) latest/month; self_sustaining_progress
  percent latest/all time; attendance latest/month. Pillars: jobs for the four business
  metrics, education for attendance, none for people_served. All are drafts; version 1
  of each metric's text is published so "has unpublished changes" starts false. The
  example metric `example_people_reached` is approved and `is_example`.
- **Check-in templates:** recurring check-ins are first due one interval after the start
  (30/90/365 days); "once at start" is day 0; Households helped is day 60 with the After
  photos; the Monthly visit has no hard requirement; weight 1, window 7 days.
- **Entry-type default numbers are resolved in code by key**, not stored as rule
  metrics; a check-in's own numbers are added on top.
- **Settings:** "empty" and "—" are stored as JSON null; `business_days` is the ISO
  weekday list `[1,2,3,4,5]`.
- **Reference lists:** the province is seeded literally as §5.2 writes it ("Honiara
  (capital territory)"); countries use short English names generated from
  `src/data/countries.js`; US states are the 50 states plus DC (territories are
  separate countries).
- **`seed-demo.sql` grows by phase**, each phase in its own banner and transaction,
  looking up earlier rows by slug or key; phase 1 adds no rows.

### Database documents

- **`db/erd.md` and `db/normalization.md` are generated from the live catalog** after
  `db:reset`, so every column, key and foreign key matches what `schema.sql` creates.
- **Crow's-foot markers are derived mechanically**; "one or more" is never drawn,
  because no constraint can force a parent to have children. Solid lines mark
  identifying relationships, dashed non-identifying.
- **Composite keys share one line** with a label such as `contact_id (same record_id)`
  and appear separately in the foreign-key table. The `id` of the six publishable
  records is marked PK only, since the version-pointer columns carry the FK and line.
- **Superkey and partial uniques are not drawn as UK or 1:1**; they are explained in
  notes. Area diagrams leave out the "who did it" lines to `users` outside the Identity
  area (they are listed under each diagram) so `users` does not become a hub of 40+ lines.
- **Normalization starts from 23 named source documents** (screens and forms in the
  spec), with one subsection per step per table (`<table> · UNF/1NF/2NF/3NF`), so the
  1NF to 3NF splits are real derivations the team can copy into its spreadsheet.
- **Documented exceptions, not findings:** CHECK coupling rules, defaults copied then
  edited, and "as submitted" snapshots are not functional dependencies; `media`'s
  content columns are written only with the bytes; `session.sess`/`expire` belong to
  the session library.

## 4. Roles and permissions (phase 1)

- **Routes check one named capability with `requireCan(...)`** instead of repeating
  role lists, and the name is resolved when the route is declared, so a typo fails at
  boot. Capabilities beyond the required names cover §4's view cells (`admin.home`,
  `website.view`, `website.approve`, `projects.view`, `metrics.view`, `metrics.edit`,
  `entries.view`, `board.view`).
- **Approvals uses `entries.review`** (admin, editor): a viewer could never empty it.
  **Map & featured projects and Photos & files use `website.view`** (viewers may look,
  not change). **People & consent uses `consent.manage`**, hidden from viewers, because
  the records name community members and children.
- **Signed-in field-only accounts see "Field app" instead of "Admin"** in the public
  top bar, and may only be redirected to `/field/*` after sign-in, because they get a
  403 at `/admin` (§4).

## 5. Sign-in and account security (phase 1)

- **Sign-in is two steps** (password, then code), with the session ID regenerated after
  each. A planted session ID is useless and a password alone grants nothing. Pending
  sign-ins expire after 15 minutes.
- **Sign-in codes are single-use** (gate, phase 1; RFC 6238 §5.2). `verifyUserTotp`
  claims the code's 30 s step in `users.mfa_last_step` with a conditional UPDATE and
  accepts only a later step, so a code seen or phished together with the password
  cannot be replayed within its ±30 s window, even from a parallel sign-in. The code
  that finishes set-up is spent too. The cost: signing in on two devices within one
  half-minute needs the next code. (Replaces the earlier "no replay protection" choice.)
- **Lockout bookkeeping:** each password, code or recovery-code try is claimed with a
  conditional UPDATE before the secret is checked, so at most 5 are compared per
  15-minute lock window however many arrive in parallel, without holding a row lock
  through bcrypt. A correct password gives its try back but does not reset the run (so
  wrong codes still add up); a completed sign-in clears it. Wrong codes during first-time
  set-up do not count (people are still learning the app; the rate limit still applies).
- **Rate limits:** sign-in allows 10 failures per 15 min per IP + email (the §15 row,
  counting failures only, because an office of field staff shares one public IP), plus
  30 wrong credentials per 15 min per IP (only 401 answers count). The same limiter
  covers `/mfa`, `/mfa/recovery` and `/invite/:token`. Forms: 5/h per IP plus 3/h per
  email; portal links 3/h per email; field APIs per user; media per IP. All use the
  per-instance memory store; the database lockout holds across instances.
- **Passwords:** bcrypt cost 12 (cost 4 under `NODE_ENV=test`; the cost is stored in each
  hash). At most 72 UTF-8 bytes, because bcrypt silently ignores the rest. The common
  password list is transcribed (downloading needs approval): SecLists top-1000 (MIT),
  lower-cased and de-duplicated, plus 91 long breach-common passwords, since every
  top-1000 entry is already under 12 characters. A listed word padded with digits or
  symbols, fewer than 4 distinct characters, or the email's local part is also refused.
- **TOTP secrets** are encrypted with AES-256-GCM using the user id as authenticated
  data in a versioned `v1.` format, so a ciphertext copied onto another account fails
  and the key can be rotated later.
- **Recovery codes** are 16 characters from an alphabet without 0/O/1/I/L/U (about
  78 bits), shown as `XXXX-XXXX-XXXX-XXXX` and stored as SHA-256 (that much randomness
  makes a fast hash safe). They are rendered straight from the enrolment POST, never
  stored or redirected to; all auth pages send `Cache-Control: no-store`. They don't
  wrap on narrow phones, because they are copied by hand.
- **MFA for field accounts:** an account that already enrolled is still asked for a
  code when `require_mfa_for_field` is off (the setting exists for phones without an
  authenticator, not to weaken accounts that have one). A session that never passed MFA
  ends on its next request if the account now needs MFA (the setting switched back on,
  an admin-site role added, or a code app set up elsewhere).
- **Session idle limits follow the account's current roles on every request:** 30 days
  for field-only accounts, 12 hours otherwise (cookie `srca.sid`, rolling); written only
  when it changes.
- **CSRF:** the token is created lazily on first render, so anonymous visitors reading
  pages without forms create no session row. The Origin check accepts the configured
  public origin or the request's own scheme and host (localhost ports and the
  Beanstalk name work); with neither Origin nor Referer the token alone decides.
  Multipart forms may carry the token as `?_csrf=` (multer parses the body after the
  check). The field exemption needs `/api/field/*` **and** `X-SRCA-Client: field`
  **and** a JSON or multipart body (otherwise 415).
- **Signed-out non-GET requests** to protected routes redirect to `/login` without
  `next=` (a POST address can't be shown after sign-in).
- **Added `GET /api/auth/session`** (`{user, csrfToken}`) for admin `fetch` calls, the
  field app and tests; `POST /logout` answers 204 to field and JSON clients.
- **Audit:** sign-in attempts are recorded with actor "sign-in attempt" and never store
  the attempted email; credential-named keys in before/after are masked; IPs are stored
  only as a salted hash (`hashIp()`, shared with inquiries).

### Invites and accounts

- **An invite creates the user row as "invited" immediately**, and a newer invite ends
  older open ones, so the Team list shows invited people and only one link is ever live.
- **A new sign-up link is the only recovery route** for a forgotten password or lost
  phone (§15 has no self-service reset). Re-inviting an existing account needs a
  deliberate choice (`allowExisting`: the CLI or the admin's "Send a new sign-up link");
  accepting replaces the password and MFA and ends old sessions.
- **Disabled accounts cannot get or use a link** (409 / 410); enabling is a separate,
  audited admin step, so "Disable" is never undone as a side effect of password
  recovery. Changing someone's roles or disabling them ends their open links in the
  same transaction (audited `user.invite_withdraw`).
- **Account changes lock the users row first, then invite rows**, in every function, so
  they never deadlock.
- **The bootstrap invite from `create-admin`** names the new admin as `invited_by`
  (the column is required and there is no other inviter); the role is granted with
  `granted_by = NULL` and the audit row says "command line (create-admin)".
- **The last active admin cannot lose the admin role or be disabled** (409
  `last_admin`), and the Team screen refuses acting on your own account (sign out,
  reset, disable, remove your own Admin role), so one mis-click can't lock the owner out.
- **"Sign out everywhere"** deletes sessions for the user id and for half-finished
  sign-ins of that user (a lost phone mid-sign-in is ended too).

## 6. Team screen and email (phase 1)

- **Each email template is a plain-text subject and message** (blank line = new
  paragraph) plus one shared footer; the HTML copy is generated from that text, so what
  the owner types is exactly what arrives. Keys are `emails.<template>.subject/.body`
  with snake_case template names for every §13 template; `src/content/pages/emails.js`
  also exports each template's tokens for the phase 4 Emails screen.
- **Only addresses typed into the template, or tokens marked as links, become links**,
  and token values are forced onto one line, so text a visitor typed can never become a
  link we send on their behalf.
- **Emails use live (published) wording only**, falling back to the registry default;
  drafts are never sent, because jobs have no preview.
- **Reserved example domains** (`example.*`, `*.test`, `*.invalid`, `*.localhost`) are
  logged and never handed to SES, so demo data can't cause bounces.
- **Log mode writes full message text only outside production**; in production it
  writes recipient, template and subject (bodies carry single-use links).
- **SES calls time out after 10 s with at most 2 attempts**, and the SDK loads only on
  first use. `setEmailTransportForTests` works only under `NODE_ENV=test`.
- **Inviting, resending and "Send a new sign-up link" need a recent MFA check**, like
  role changes, because each creates a link that grants roles or replaces a password.
- **Destructive Team actions are links to confirmation pages**, which work without
  JavaScript and give the MFA re-check a page to return to.
- **Invited people appear in the one Team list** with their link status; "Withdraw
  invite" handles a wrong address.
- **Your account is at `/admin/account`**; "Sign out everywhere" posts to the one
  `/logout` implementation.
- **Row-action links carry the person's name in `aria-label`** (starting with the
  visible text, WCAG 2.5.3) instead of a hidden span, which had widened the page on phones.

## 7. CMS, versions and settings (phase 1)

- **Publishing keeps `draft_version_id` equal to `published_version_id`** rather than
  clearing it (as the schema and seeds document); "has unpublished changes" means the
  draft is set and differs from the published version.
- **Saving content identical to the working copy creates no version**, and typing back
  the live content drops the pending draft, since §8.3 autosaves every 2 s.
- **Restore copies the old version into a new draft** ("Restored version N"); history is
  never rewritten. Publishing with nothing pending is a quiet no-op.
- **One publish guard for every kind:** each media field must be publicly usable (the
  §8.7 consent rule); pin- and story-specific gates stay in their services, which share
  the transaction. The versions service never changes status columns.
- **Audited actions are `<prefix>.publish` and `<prefix>.restore`**; draft saves and
  discards are not audited (the versions table records who saved what).
- **Content saves** clear columns that don't apply to the block type, enforce maximum
  lengths (rich text by visible characters) and refuse unsafe links.
- **When consent is withdrawn, an image falls back** to the newest older version whose
  image is usable now, or the default illustration.
- **Placeholders:** a placeholder's default is itself a neutral public sentence (no
  brackets or TODO); publishing the owner's own content clears the flag; placeholder
  or unsafe links render as plain text, never a dead or dangerous link.
- **Modes:** `?edit=1` by an admin or editor edits; `?preview=1` (or `?edit=1` by a
  viewer) previews drafts without badges; visitors can't switch modes.
- **If content can't be loaded**, public pages serve the last cached snapshot or the
  registry defaults (logged); edit and preview show the error instead, so nobody edits
  blind. Content is not loaded for `/api/` and `/media/`.
- **Registry rules, checked with zod at boot:** duplicate keys stop the app; text and
  rich-text blocks and list fields must declare `maxLength` (a link label defaults to
  80); image defaults must be self-hosted `/img` or `/brand` paths with width, height
  and alt text unless decorative (alt up to 500). `blockSchema` and `listSchema` are
  exported so tests can prove a bad declaration is refused.
- **Boot sync** refreshes code-owned metadata, never changes a block's type, and
  updates the default text only of blocks nobody has edited, with row locks and SKIP
  LOCKED (a block being saved is about to stop being "untouched"; waiting could
  deadlock and stop the boot). Such refreshes are audited as `content.publish` by
  "system". Renamed or removed keys keep their rows and history, drop out of the
  checklist and are logged.
- **Lists** have keys ending in `.items` (no block key may sit under a list key);
  `defaultItems` are created once, at the first sync (Donate's four "Ways to give"),
  and an item the owner removes is never re-added.
- **Uniform page keys:** `<page>.meta.title/.meta.description/.hero.title/.hero.intro`;
  Our work pages are keyed by pillar key, Donate audience pages as
  `donate.individuals/businesses/nonprofits`. Home's headline is two words
  (`home.hero.title_word_1/2`, §7.1) and its mission line is `home.hero.intro`.
- **The contact email reuses `global.footer.email`** (the owner fills it once); it
  becomes a mailto link only when it is no longer a placeholder and looks like an
  address. "Giving examples" (§8.8) are three placeholders, one per Donate audience.
- **Links:** whether a link leaves the site is decided from its scheme after
  browser-style normalisation, independent of the environment's base URL; any backslash
  is refused. Tokens in formatted text are filled before a second sanitize pass.
- **The CMS helpers' `link()` returns a complete `<a data-cms-key>`** and `value()` the
  raw value for attributes and `<title>`, so the content-coverage test finds every
  visible string inside a `data-cms-key` element.
- **Settings ranges where §9.13 is silent:** photo size 800–2000 px, quality 0.4–0.95,
  upcoming check-ins 1–60 days (the generator works 60 days ahead), response limit 1–30
  business days, at least one business day; the giving link must be https; a 10 s
  cache; a stored value that no longer validates falls back to the default with a
  warning; one audit row per changed key. Ids from phones are checked as any
  8-4-4-4-12 hex value (`z.guid()`), as Postgres accepts.

## 8. Public layout (phase 1)

- **Menu and footer labels are CMS text; the links are fixed in templates** (§6.1), so
  the owner can rename items but not break the menu.
- **Menus:** the Donate flyout opens to the left (Get involved sits near the right edge),
  offset to meet the parent card with no gap. A hover-opened menu closes when the
  pointer leaves (300 ms); a button-opened one stays until Escape, an outside click or
  focus leaving; clicking the chevron of a hover-opened menu pins it. Escape closes the
  innermost menu holding focus and returns focus to its button. "On hover or focus" is
  implemented as keyboard focus (`:focus-visible`) on the parent link on desktop, so a
  mouse click does not open a menu by itself; a hover menu holding keyboard focus stays
  open after the pointer leaves (WCAG 1.4.13). Phones (≤ 760 px) expand groups only by
  the chevron. A keyboard-activated chevron always toggles, matching `aria-expanded`.
- **Without JavaScript**, desktop menus open with CSS `:hover`/`:focus-within`, and on
  phones "Menu" is a link to `#site-nav` that `:target` opens. Chevrons are
  `visibility: hidden` until `nav.js` loads, so nothing shifts (CLS) and nothing breaks
  if the script fails. The phone panel makes the rest of the page inert as well as
  trapping Tab.
- **The top bar is dark on every page** with light dropdown cards; the Home blur sits on
  `.site-top::before` (a backdrop filter on the header would trap the fixed phone panel).
- **The footer "Our work" link goes to `/about/impact#our-work`** (§6.3 has no Our work
  index; the impact hub holds the three cards).
- **The tab title is a CMS block** `{name} · Solomon Rise & Care Association`; page
  headings fall back to the menu label if a page module is missing (the test fails
  loudly if a fallback is used).
- **One shared "Example" label** (`global.example_badge`) for every sample record (§2.3).
- **`/projects/:slug` and `/our-businesses/:slug` answer 404** unless the record is
  published and visible under `show_example_data`, never an empty 200.
- **Staff preview shows a fixed "Draft" ribbon** when drafts are rendered (only staff see
  it, like the editor's own badges).
- **Contrast fixes:** progress bars fill with ink, not coral (coral on the track is
  about 2:1, below WCAG 1.4.11's 3:1); form controls keep §6.4's `#c6d6d2` border plus an
  inset muted bottom edge (5.3:1).
- **Class names avoid the prototype's** (`.content-card`, `.button`, `.skip-link`
  instead of `.card`, `.btn`, `.skip`) so phase 5 can port `tour.css` unchanged.
- **The bare layout** (sign-in, portal, print) loads `site.css` and is `noindex`.
- **CMS editor markers are styled only in edit mode**, so preview looks exactly like the
  public page (§8.3).

## 9. Admin layout (phase 1)

- **Area addresses and router files are fixed one-word nouns**: `/admin/{approvals,
  crm, website, map, projects, entries, media, consent, board, team, data, activity,
  settings}` plus `/admin/account`. Until a phase adds `<area>.js`, `areas.js` shows an
  "arrives in a later phase" screen behind the area's real capability.
- **The sidebar is built in JS from `can()`** and passed to the layout; without it the
  layout draws no sidebar (show less rather than guess permissions in a template). The
  shell locals are built for all of `/admin` before the role guard, so the guard's own
  403 has the full shell and a field-only account's 403 points to the field app.
- **Home cards appear only for lists the person can open.** "New inquiries" means not
  yet answered by staff and not spam; "Website changes waiting" counts records with an
  approval request across the six publishable tables (admins only); "Sections that need
  content" groups placeholder blocks by page and section (from the registry until the
  CMS has synced) and links to `/admin/website?page=<page>`. The greeting uses the staff
  time zone.
- **Destructive actions use `data-confirm`** and one shared dialog that focuses Cancel
  first (no inline JS; a habitual Enter never deletes). Without JavaScript such forms
  submit directly, so screens with destructive actions also offer a confirmation page.
- **Toasts:** errors stay until closed, others close after 8 s (WCAG 2.2.1);
  server-rendered flash messages are re-inserted after load so screen readers announce
  them. `adminFetch` shows the server's own plain 4xx message but its own wording for
  sign-in, CSRF and MFA-needed failures.
- **The guide renderer** escapes everything and allows only https, mailto, same-site and
  `#` links; no new dependency. The guide is cached in production only.
- **The admin skip link's focus ring** follows §6.4's dark-background rule (2 px lagoon,
  3 px offset), because it appears over the dark top bar.
- **Shared class vocabulary** follows the Team screen (`button`, `page-header`,
  `notice`, `table`, `field__help`, `confirm-dialog`).

## 10. Testing and team process (phase 1)

- **Test databases** are named `srca_test_<pid>_<random>` and dropped after each file;
  ones whose process died are removed on the next run. Tests log nothing (four files
  run in parallel and trigger errors on purpose).
- **Sign-in codes in tests come from `freshTotp()`** (gate), which remembers the steps
  already used per secret and, rarely, waits for the next step, because the server now
  spends each code once.
- **Playwright runs one worker** against a database it rebuilds from empty on every run,
  with its own name and port (the tests share one server and a per-IP sign-in limit).
- **Hover-timing E2E tests measure inside the page**, from pointer events to the class
  change (open within 110–300 ms, close within 290–600 ms), so harness latency can't
  cause flakes.
- **File ownership by area** is recorded in `docs/CONVENTIONS.md` §2 (including job
  files and the content page modules); `README.md` and this file are written by the
  phase gate.
- **The threat model was started in phase 1** (`docs/THREAT_MODEL.md`) to keep the
  sign-in findings from this phase; phase 9 completes it.

## 11. Projects and check-in plans (phase 2)

### What a plan change touches

- **Past and upcoming are split at today** (staff time zone). A check-in due on or before
  today is past, and no plan change alters it; only check-ins due after today are
  re-dated, added or removed. Keeping the live rule's id stable also keeps check-in ids
  held offline on phones valid.
- **Earlier versions of a rule.** An edit that changes what check-ins ask for or how
  they count, or switches once ↔ repeating, copies the old rule into an inactive
  `project_checkin_rules` row (`end_date` = the last day it applied) and moves the past
  check-ins, and any reported off-schedule ones, onto it. The live rule keeps its id. A
  rename alone, or a schedule-only edit of a repeating rule, changes the rule in place.
  Why: the schema keeps requirements on the rule and computes states in views, and
  §9.6 says past check-ins stay as they were. No column links the versions, so admin
  lists label these check-ins "From an earlier version of the plan".
- **`v_checkins.is_tracked`** = the rule is active, or the check-in is due on or before
  the inactive row's `end_date`, or an approved or waiting entry covers it.
  `v_project_progress`, overall on-schedule, the admin lists, the Home overdue count and
  the field bootstrap all filter on it, so they agree. Past check-ins of earlier versions
  and of removed rules keep counting as overdue until they are sent or skipped.
- **One-time check-ins are a single milestone, never split.** While nobody has reported
  on it, an edit applies to its open check-in even after its date has passed, and moving
  the date moves it with the same id; the impact summary then says "including the one
  due X that field staff have not sent yet". Once reported, only its name can change
  (409 `checkin_finished`).
- **Removing a rule, or starting again from the template,** keeps past check-ins and
  deletes only upcoming ones nobody sent. An admin-only option (`data.manage`) also
  removes past check-ins nobody sent, for a plan set up by mistake, audited as
  `checkin_rule.delete_with_history` / `checkin_plan.apply_template_with_history`. After
  a template restart that keeps the past, the new plan starts after today.
- **Upcoming check-ins with an entry are kept**, and a skip on a date that stays on the
  schedule carries over.
- **Pausing or completing a project** removes its upcoming check-ins that have no entry;
  making it active again writes future dates only. Why: paused projects should not pile
  up overdue check-ins.

### Generation and progress

- **The generator writes only dates after today.** Exceptions: (1) when a plan is first
  set up (a project created as active, switched from planned to active, or a template
  applied when nothing has been reported) it also writes past dates, and only while the
  project has no check-in due on or before today; (2) a brand-new rule may also get a
  date that falls today. Why: an edit or the nightly job never creates a check-in that
  is already late, while a project entered after it began still shows what was due.
- **Plan changes, skips and generation lock the project row** (`FOR NO KEY UPDATE`) and
  save-time generation runs inside the save's own transaction. Why: this stops a nightly
  `INSERT … SELECT` racing an edit and writing back removed dates, and a plan and its
  check-ins change together. Field-report foreign-key checks do not wait on this lock.
- **A rule's `start_date` always mirrors the project's start date.** Changing the
  project start re-anchors the active rules (future check-ins only), and rule end dates
  equal to the old project end follow a new project end. Why: the editor speaks only of
  "N days after the project starts".
- **"Not yet generated" in `v_project_progress` counts only dates that will still be
  written:** every date of a planned project, future dates of an active or paused one,
  none for a completed one. Dates stop at the earlier of the rule's and the project's
  end. A "once" rule that already has its check-in gets no second one. Why: a rule added
  later would otherwise cap completion below 100% for good.
- **A repeating check-in that counts toward completion needs a stop date.** Without
  one, the project's end date is used; if the project has none, the save is refused
  (422 `completion_needs_end`). A template's repeating completion rule copied to a
  project with no end date keeps its requirements but does not count toward completion.
  Why: the §5.2 constraint, and there is no finite total to divide by.
- **Plan cards, the API plan list and the editor preview show `plannedDueDates()`:**
  real check-ins due today or later that are still to do, then the dates the nightly job
  will add (beyond the 60-day window for active projects, after today for paused ones,
  from today for planned ones).
- **On-schedule with nothing sent yet reads "No check-ins sent yet"** (the same as the
  field app), not "Nothing due yet", which could contradict a "Due since …" line.

### Editor and screens

- **Edit summaries and previews come from a rolled-back run of the real change.** The
  form sends the summary's signature, and the server skips its own confirmation page
  only when the signature still matches. Why: §9.6 says show the summary first, and it
  must not disagree with what saving does.
- **The rule editor uses stacked, labelled controls** with the sentence built live in a
  preview panel; the "every N" label names the unit for the chosen schedule. The project
  sections are separate pages (Details, Public text, Check-in plan, Field team,
  Progress). Why: `admin.css` has no inline-control or tab styles, `style=""` is
  forbidden by the CSP, and separate pages work without JavaScript and can be bookmarked.
- **Skipping is refused (409 `has_update`) on a check-in that already has an update**,
  and an audited **Undo skip** (`checkin.unskip`) exists for a mis-click.
- **The admin Home overdue card links to the cross-project overdue list**, filtered the
  same way as the count.

### Projects

- **A project is a business when its type's default focus area is job creation** (the
  seeded "Small business"); its `business_profiles` row and a first draft version are
  created automatically. Why: it keeps working if the owner renames the type.
- **Public coordinates are rounded to 2 decimals on the server** and checked against
  §7.12 (lat −12.9 to −4.9, lon 155.0 to 170.5) rather than Appendix C's −13, because
  §7.12 and the database CHECK agree on −12.9.
- **Ticking "Show on the website" counts as publishing:** it needs `website.publish`,
  and while "Require approval before publishing" is on only an admin may do it. An
  editor's Publish of the public text then becomes a request for approval
  (`project.request_approval`). Why: §4 note 1.
- **The field team accepts field-role accounts, admins** (testing the field app, §4) and
  invited people whose open invite grants the field role, so teams can be set up before
  someone signs up.

### Demo data

- **The demo seed uses the six example projects of §7.14** (so phase 5 pins attach by
  slug), with dates relative to `srca_today()` and check-ins generated by
  `checkin_due_dates()`, mirroring the app's generator, so the demo always shows overdue,
  due, upcoming and skipped states without hand-written dates.
- **The demo seed's field and editor accounts are invited only**, with no password and
  an invite link nobody holds; an admin uses Team → "Send the invite again". A password
  in a committed seed file would be a known credential. Tests and E2E create their own
  users.
- **The nightly job is registered in `src/jobs/checkins.js`** (the auto-loaded area
  file), leaving `src/jobs.js` untouched.

## 12. Field sync API (phase 2)

### Protocol additions to §11.2

- **`photoIds`** (uuid[], at most 30) on posts and revisions. The photo requirement of a
  ticked check-in counts the distinct ids the post declares, because photos upload after
  their post (§11.2 step 2).
- **`planAsOf`** (optional) on posts and revisions: the `serverTime` of the bootstrap the
  phone showed. The requirement check is skipped, and the link kept, only for a ticked
  check-in where `checkin.created_at <= planAsOf < rule.updated_at`. Both times come
  from the database, so a made-up timestamp only reaches check-ins whose rule really
  changed after they were written, and an editor still reviews every post (§11.2 step 5).
  Posts queued by older app versions fall back to `deviceCreatedAt`. Why the server's
  time rather than only `deviceCreatedAt`: it compares directly with `rule.updated_at`,
  and it covers a phone that synced, went offline, and saved a post after an admin's edit
  but before it could download the new plan, the usual case in the provinces. Nothing
  records yet that a link was kept this way (see README known issues; phase 3).
- **A ticked check-in id that no longer exists is dropped** from the post's links and
  the post is saved (201); one that belongs to another project is still refused (422
  `checkin_not_in_project`). The empty-post check uses the payload as sent. Why: plan
  edits delete upcoming check-ins nobody sent, and a 4xx parks a post on the phone for
  good (§10.7 rule 7), losing the visit.
- **A check-in's required numbers are its entry type's defaults plus the rule's own**,
  from one function in `services/checkins.js`; the bootstrap's `metricIds` is the same
  list, so the phone's live ✓/✗ and the server's 422 cannot disagree.
- **Consents answer `rejected: [ids]`** for ids already owned by another person's
  record; without it a client would retry forever.
- **A new photo answers 201** `{id, reviewStatus: 'pending'}` (the spec fixed only 200
  for the same SHA and 409).
- **Bootstrap extras (additive):** `today`, each project's `isExample`, `focusName`,
  `pillarName`, `nextDue {id, name, dueDate, state}` (the earliest open check-in,
  overdue included, any horizon, since `v_project_progress.next_due_date` excludes
  overdue and has no name), check-in `dueBy`, metric `key`.
- **Error codes:** 422 for content problems (`exif_present`, `unsupported_file`,
  `unreadable_image`, `sha256_mismatch`, `consent_required`, `consent_not_found`,
  `checkin_requirements_unmet` with per-check-in `missing[{kind: photos|report|number}]`,
  `checkin_not_in_project`, `empty_post`, `unknown_number`, `invalid_number`,
  `report_mismatch`); 400 for schema failures.

### Idempotency and access

- **Repeats (report id, `revisionId`, photo id) are recognised before validation**, so a
  retry after a lost response gets its 2xx even if the worker was unassigned or a
  check-in was skipped meanwhile; `ON CONFLICT DO NOTHING` then settles real races.
- **`createReport` uses an untargeted `ON CONFLICT DO NOTHING`** instead of §11.2's
  `ON CONFLICT (id)`. `field_reports` also has `UNIQUE (project_id, id)`, which can only
  clash when `id` does, so the meaning is the same; under concurrency the targeted form
  could raise 23505 (a 500) instead of a duplicate 200.
- **Assignment applies to admins in the field app too** (§4's table says "assigned
  projects and businesses only" for both), and an unknown project gets the same 403
  `not_assigned` as an unassigned one, so ids can't be probed.
- **Other people's posts:** 403 `not_your_report` for revisions and photos; reusing
  someone else's id gets 409 `id_conflict` without echoing their status.
- **Photos for one's own already-accepted post are accepted without re-checking
  assignment**; refusing later would strand part of an accepted post.
- **A post or photo may link only consents the same user recorded** (else 422
  `consent_not_found`, which also signals that the consent batch hasn't arrived yet);
  declared consents get `consent_records.report_id` set when still null.

### Revisions ("Fix and resend")

- **An applied revision** (`baseVersion` = current) replaces content, links and numbers,
  sets `version + 1` and status `pending_review` even from approved (§11.2), and leaves
  the review fields untouched.
- **A conflict revision** keeps the live post untouched with `version = baseVersion + 1`.
  Before the first applied revision the original post is snapshotted as revision 1
  (base 0, no client id), so every version stays comparable. A revision may not change
  the project (422 `report_mismatch`); its optional id echo must match the URL.

### Bootstrap

- **Only overdue, due and upcoming check-ins are sent** (strict §11.2), only for active
  projects; paused and completed projects are listed with no check-ins and `nextDue`
  null. The phone shows Waiting and ticked states from its own copies. Why: the spec
  text is explicit, §12 generates only for active projects, and field staff should not
  be asked for updates on paused work.
- **`since`** filters `myReports` to `updated_at ≥ since − 10 min` (covers commit lag);
  without it, the last 60 days (matching history pruning); capped at 500. Projects and
  check-ins are always sent in full.
- **ETag** = SHA-256 (base64url) over the body minus `serverTime`; `If-None-Match` uses
  weak comparison (RFC 9110); `Cache-Control: private, no-cache` so the browser
  revalidates and a second account on the phone never sees a cached copy.
- **Read in one `REPEATABLE READ READ ONLY` transaction**, so states, progress and
  statuses agree.
- **A business's name is its business profile's working-copy name**; a project's cover
  is its working-copy cover (not deleted), else `v_project_latest_photo`.

### Numbers, GPS and photos

- **Numbers:** ≥ 0, ≤ 1e12, whole for integer metrics, ≤ 100 for percent units; null
  means an empty box. `visitDate` must lie between 2000-01-01 and the latest calendar
  date on Earth (UTC+14). GPS coordinates are stored only when the status is `captured`.
- **Photo checks go beyond §10.4's "EXIF APP1" wording.** The declared Content-Type is
  ignored and the magic bytes decide. Refused as metadata (422 `exif_present`): EXIF in
  any APPn segment, XMP, APP13 Photoshop/IPTC, PNG raw-profile text chunks (exif, xmp,
  iptc, 8bim), and any data after a JPEG's end marker, a PNG's IEND or a WebP's RIFF end
  (`details.metadata` includes `trailing`). Each of these can carry the same GPS (§2.7),
  and the phone's canvas re-encode never writes them. Trailing bytes that are all zero
  are allowed (some encoders pad), and ICC colour profiles are allowed. A JPEG without
  its end marker gets 422 `unreadable_image`. Stored width and height are parsed from
  the JPEG; the declared ones are ignored.
- **The thumbnail is optional but checked when present** (JPEG, no metadata, ≤ 200 KB
  → 413), because `media_blobs.thumb` is nullable and a missing thumbnail shouldn't
  strand a photo. `meta` is accepted as a text field or a JSON file part, so FormData
  strings and Blobs both work.
- **Test fixtures come from a pure-Node baseline JPEG encoder**, a hand-built EXIF GPS
  block (example Honiara-area coordinates) and a zlib PNG (`tests/fixtures/
  make-fixtures.mjs`): no image dependency, byte-identical on every rebuild.

### Server robustness

- **A request whose client disconnected before its body arrived** is logged at warn with
  the reason and no stack, and gets no response; a multer limit error (413) still drains
  the body and answers normally. Why: dropped uploads are routine on field networks and
  would otherwise be logged as 500s that bury real faults.
- **Session-length constants live in `src/middleware/auth.js`**, beside
  `applySessionLifetime`, and `app.js` re-exports them. This broke an import cycle that
  hung startup when an admin API area file imported `auth.js`, so those files now use
  `requireCan` like the rest of the app.
- **`server.js` exits when it cannot listen** (Express 5 passes the error to the
  callback), so Beanstalk restarts it instead of keeping a process that holds no port.

## 13. Field app (phase 2)

### Storage, versions and caching

- **Field app version `1.0.0-p2.4`.** `APP_VERSION` lives in `public/field/version.js`,
  is bumped by hand whenever a precached file changes, and names the shell cache. Why:
  there is no build step to hash files (§3), and a service worker only updates when its
  own module bytes change.
- **A 7th IndexedDB store, `drafts`** (one per person and project, photos included).
  Why: Android often kills the browser while the camera app is open on low-memory
  phones, which would lose an unsaved photo.
- **The service worker precaches with `cache: 'no-cache'`**: unchanged files cost a 304,
  and a new version never precaches a stale HTTP-cache copy.
- **Cover thumbnails are stored as Blobs in the `projects` store** (§10.6), and the
  service worker's thumbnail cache is emptied on sign-out, so one person's images don't
  stay on a shared phone.
- **No `src/routes/site/field.js`:** `express.static` already serves `/field/**`
  no-cache, `sw.js` as JavaScript and the manifest with the right type.

### Sync engine

- **Order: consents, then every report oldest first, then all photos one at a time**
  (§10.7 rule 5). Reports are tiny and carry the numbers, so on a weak signal they all
  arrive before the first photo starts, and a dropped connection only restarts the photo
  in flight. The "photo N of M" banner counts across the whole queue.
- **An item counts as confirmed only when the server answers 2xx and echoes its id**
  (report id, `revisionId`, photo id, consent `accepted`); a 2xx without the echo is
  treated as unreachable, because captive Wi-Fi portals answer 200 with their own HTML.
- **Answers:** 409 and other 4xx (400/403/404/422, or a consent listed as `rejected`)
  park that item as "Couldn't send. Contact support" with Try again, and the run moves
  on; 401 stops the run; 408, 429, 5xx, network failures and timeouts back off and
  retry (§10.7 rule 7). One exception: on 422 `consent_not_found`, if the post's consents
  are still unsent on the phone, the app sends them and retries the report once, because
  this happens when a post is saved after a running sync already sent its consent batch.
- **Every run first checks `GET /api/auth/session`.** A different person's session
  clears the cached projects and history, and only rows with the matching `userId` are
  ever sent (§10.10). On open, with a cached profile and `navigator.onLine` true, the app
  waits up to 5 s for that check before drawing anything ("Opening…"); with no
  connection it opens straight away. Every person's outbox is kept; a new person with no
  field access sees the forbidden screen.
- **Signing out while offline sets `pendingLogout`**, and the next run ends the server
  session first, so the still-valid cookie can't sign the person straight back in.
- **Background Sync:** on a failure the service worker's handler rejects (the browser
  schedules its own retry) and never re-registers from inside the sync event, which
  would refire immediately and spin while the server is down; the page re-registers
  after each failure. Automatic triggers do nothing while `navigator.onLine` is false;
  Sync now always tries, so plain offline time doesn't push the backoff up.
- **Wi-Fi only treats only `connection.type === 'wifi'` as Wi-Fi**; the banner's Send now
  asks the same mobile-data question as Sync now (§10.7 rule 6).
- **Each outbox post keeps a copy of the check-ins it covers**, carried into history,
  because the bootstrap leaves out submitted and done check-ins and §10.2's Waiting and
  ticked states would otherwise disappear after sync.

### Posting

- **The app enforces the server's number rules before Post**, with specific messages,
  so a post is never parked as "Couldn't send" for a typo.
- **GPS:** a fix only counts as the visit's location while it is under 60 s old (§10.5's
  `maximumAge`); Post always asks for a new one. A post saved before any fix arrives gets
  status `skipped` and is filled in if a fix arrives while it is still on the phone. A
  post fixed and resent keeps the original visit's location, since fixes are often made
  later at the office.
- **Consent sheet:** every permission (show photo, share story, show name) starts
  unticked, and Save needs at least one ticked per person; a person who agreed to nothing
  is recorded with "Keep this photo/story internal" (§10.3 step 5), so a refusal is
  never saved as a consent. The name and the method (They told me / Signed paper form)
  must be filled in. A child becomes relationship `parent_or_guardian`, with an optional
  child's name. Closing the "people in photo?" sheet without an answer stores
  `peopleInPhoto: 'unknown'` and keeps the photo internal, and if anyone recorded has
  "Show this photo publicly" unticked the whole photo stays internal (§10.3 "not sure →
  internal").
- **A story needs its subject's consent answered** (recorded, or "Keep this story
  internal", which sends no story consent). The app asks after Write, when the type
  becomes Story, when a story check-in is ticked, and on Post, which refuses until it is
  answered.

### Screens

- **Due chips:** "Overdue N days" counts from the due date; "Due today", "Due tomorrow"
  and "Due {weekday}" within a week; "In N days" beyond; once posted the chip loses its
  red tone. The spec gives only examples.
- **A project with no progress yet** (server `pct` null) shows a label and no bar: "No
  completion check-ins yet" or "No check-ins sent yet". Showing 0% would read as failing.
- **Post is a full-width fixed bar**, with scroll padding top and bottom, because a
  floating button covered chips and inputs (WCAG 2.4.11).
- **The retry banner rounds its countdown up to whole minutes**, because it is an
  `aria-live` region and a seconds countdown would be read aloud every few seconds.
- **The signed-out banner's text links to `/login?next=/field/`**, since §10.8 lists no
  action for that state but the person needs a way to sign in.
- **Thumbnail object URLs are keyed by photo or project**, and lists redraw only when
  what they show changes, because bursts of sync events otherwise leaked URLs and stole
  keyboard focus.
- **Mini-map:** the narrowest view is 360 map units (about 130 km), and the GPS dot is
  only included in the framing when it falls inside 150–175°E, 0–16°S, so a bad fix or a
  phone abroad doesn't wreck the view. `coastline.js` (shared with the phase 5 tour)
  also exports `LON0`, `LAT0`, `K`, `CX` and `KM`; everything else was moved unchanged
  except `BOUNDS.lat1 = -4.9` (the bounds change).
- **Temporary icon:** an abstract sun over water in the site palette, drawn by
  `scripts/field-icons.mjs` with only `node:zlib`; it claims nothing about SRCA and is
  replaced by the brand kit in phase 4.

## 14. End-to-end tests (phase 2)

- **Each run is self-contained:** a free port in 20000-29999 and a database named
  `srca_e2e_<runner pid>_<random>`, chosen once in the config and passed on through
  `E2E_PORT`, `E2E_DB_NAME` and `E2E_BASE_URL` (workers re-load the config, so only the
  environment keeps all processes in agreement; the pid lets later runs sweep databases
  from crashed runs). `E2E_DB_NAME` must match `srca_e2e[_…]` and `E2E_PORT` may not be
  8080, because the run drops and rebuilds that database.
- **Global setup starts `node server.js` itself** instead of Playwright's `webServer`,
  because Playwright 1.65 starts `webServer` before global setup (before the database
  exists) and stops it after teardown (after the database is dropped). The app counts as
  ready only when the port was free before the spawn, the child logged its start-up
  line, `/api/health` answers, and a probe's `X-Request-Id` appears in the child's own
  log. It runs with `NODE_ENV=development`, keeping the real boot path (registry sync,
  jobs, graceful SIGTERM).
- **Each run's output** (server log, traces, screenshots, `.last-run.json`) lives in
  `test-results/<database>/`; folders from runs that have exited are swept at the next
  start. Side effect: `--last-failed` only works between runs that use the same
  `E2E_DB_NAME`.
- **Test accounts are created in a child process** with the API tests' `createUser`
  (`e2e-admin/editor/field@example.org`, fresh TOTP secrets, the field account on every
  example project), because `config.js` reads its settings once at import; missing
  `MFA_ENC_KEY`, `SESSION_SECRET` and `IP_HASH_SALT` are generated so the child and the
  server share them. Sign-in picks the TOTP step from `users.mfa_last_step` (the server
  spends each code once), and each step times out after 15 s with the page's error text.
- **Phone by default:** the desktop project runs only `*.desktop.spec.js`; everything
  else runs as "Pixel 7".
- **Camera fixtures are generated in memory** (2000 × 1500, so the 1600 px shrink runs,
  with EXIF GPS pointing somewhere other than the phone's Geolocation), so no photo of
  anyone is committed and every run uses identical bytes.
- **Network control:** Playwright's `setOffline` handles offline, the reload and the
  hand-over (it also covers the service worker); a page CDP session carries the throttle
  once Playwright switches off (measured: the session that switched emulation on first
  keeps control, and `navigator.onLine` follows the latest call). Only the geolocation
  permission is granted, which makes Chromium refuse Background Sync, so every byte
  travels over the throttled page connection; the test asserts no field API request came
  from the worker.
- **The mid-photo cut uses a forward HTTP proxy** chosen through the context's `proxy`
  option (Playwright forces `<-loopback>` into Chromium's bypass list, so localhost goes
  through it while the page keeps its origin, cookie, CSRF and service-worker scope). It
  cuts at half of the multipart body's Content-Length, inside the photo's own bytes,
  ends the upstream connection gracefully so the app reads the half body, resets the
  browser's connections, and stays down until `restore()` so Chromium's automatic resend
  can't heal the cut. It listens on 127.0.0.1 on an OS-picked port and forwards only to
  the run's own app origin. (Measured: Chromium's offline emulation lets an in-flight
  throttled request complete, and `route.abort()` fails one before it leaves the page.)
- **Check-ins are picked from the phone's own bootstrap copy:** 10 due or overdue,
  non-story, taken in turn from each project, each with as many photos as it requires
  (at least 1), so the test is date-independent against the relative-date demo seed.
- **The offline spec runs once per database** (no retries; `--repeat-each` fails on the
  second attempt with a clear message): its 10 posts use up 10 of the seed's due
  check-ins, and a flaky acceptance test should be read, not retried.
- **Server-side assertions read the database** through a superuser connection
  (`helpers/db.js`, used for reads only), because the admin review screen arrives in
  phase 3 and the stored image bytes (`media_blobs`) must be inspected directly.

## 15. Review: Field entries, Approvals and Numbers we count (phase 3)

### Decisions and the states they start from

- **Which decision from which state.** Approve works from Waiting and from Sent back
  for changes; Send back and Reject only from those two waiting states; Withdraw only
  from Approved. A reviewer may change their mind until a decision is final, and an
  approved entry changes only through the audited Withdraw.
- **Self-approval (§4 note 2) is about approving.** Approving, correcting an approved
  entry or approving its photos is refused for one's own entry (403 `own_entry`);
  sending one's own entry back, rejecting or withdrawing it is allowed, since none of
  those can inflate results. Admin+field users don't see their own entries in their
  Approvals inbox; the queue still lists them, marked "You sent this", and Home's count
  stays global so it matches the queue it links to.
- **Nothing unseen is approved.** Approving is refused while two versions of the entry
  wait for a choice (409 `conflict_open`) and on a stale form (409 `stale_entry`).
- **Reject and Withdraw close an open conflict instead of refusing.** A phone version
  still waiting for "Keep this version" is marked not used in the same transaction and
  listed in the audit row (`after.phoneVersionsNotUsed`); it stays in the history.
  Closing an entry publishes nothing, and refusing would delay "take this off the
  results now".
- **One comment column.** The needs-changes comment and the reject or withdraw reason
  are stored in `field_reports.review_comment`, and approving clears it, so the phone
  never shows a stale "needs changes"; the audit log keeps every comment.
- **Withdrawing an approved entry reverts only its numbers and check-ins.** Its photos
  and any story stay as they are, so a wrong number never breaks a page; taking a
  person's photo or story down is a consent withdrawal (§9.9).
- **A check-in covered by two entries.** Approving removes the link from the entry that
  does not complete it and records the move in the `report.approve` audit row; by
  default an already-approved entry keeps the check-in, so credit never moves silently
  (§9.7: the other stays a regular approved entry).

### Photos during review

- **"Keep internal only" sets `media.review_status = 'rejected'`** and never touches
  `media.keep_internal`, which stays the field worker's own choice (§10.3): their
  refusal on the phone can't be overridden, and both reviewer choices can be reversed
  per photo. Keeping a public photo internal runs `consent.fallBackFromMedia` in the
  same transaction (CMS cache cleared after commit).
- **The approve form preselects "Approve photo" only for photos that could go public**
  under `v_media_public_usable`; every other photo defaults to internal, so a hurried
  click never approves a photo nobody may see.
- **Photos that arrive after approval** (§10.7 uploads photos after their report) stay
  pending and get their own Approve / Keep internal buttons on the entry page, so
  nobody approves a photo they haven't seen. Such entries count as waiting: one
  definition, `WAITING_SQL` in `services/reports.js`, feeds the queue's "Waiting for
  review" list, Home's "Field entries to review" card and the Approvals section (which
  also lists open conflicts).
- **Rejecting an entry marks its still-pending photos 'rejected'**, so photos from a
  rejected entry are never offered for the website.
- **Viewers** (entries.view without consent.manage) see how many consent records an
  entry and each photo has and the photo's website verdict, never who gave consent or
  what they allowed; the records are removed in the service, so they never reach the
  template (§4, §5.2).
- **The entry page's mini-map imports `drawMiniMap` from `/field/minimap.js`** rather
  than copying it: the same renderer and look, no tiles, no third-party code.

### Conflicts and staff corrections

- **Keeping the phone's version** gives it the next version number, marks the replaced
  live revision 'discarded', re-links its consents and drops check-in or number links
  that no longer exist, so `field_reports.version` always matches one kept revision.
- **Staff corrections cover visit date, note and numbers only** and leave the status
  as it is (editing a waiting entry is part of reviewing it). The sender may not
  correct their own approved entry; rejected and withdrawn entries are closed to edits.

### Stories from approved entries

- **Approving a story entry calls `stories.createStoryFromEntry` inside the approval
  transaction**, so there is one rule for drafts: one story per entry (idempotent),
  titled "Story from {project}", the note cut at a word to 1500 characters with an
  ellipsis (the flash and the change note say so; notes may hold 2000, stories 1500,
  §5.2), linked to the entry's non-withdrawn, story-allowing consent that is not
  attached to a photo (the story's subject), else the earliest. Nothing is published.
- **Lock order.** `approveEntry` updates the status and creates the draft story (which
  share-locks the story's consent) before touching photo rows, the same order as
  consent withdrawal (consent, then stories and media), so an approval and a
  withdrawal on the same consent wait for each other instead of deadlocking.

### Queue, Home and the Approvals inbox

- **Queue order:** waiting and conflict lists oldest first (§9.7); decided lists newest
  decision first; "All" newest received first.
- **Home:** "Field entries to review" uses `reports.countWaiting()`, so it matches the
  queue's default list; "Project progress" orders active projects by the later of the
  project's `updated_at` and its newest entry's.
- **Approvals is a registry.** Sections register through `registerApprovalSource()` or
  a module in `src/services/approvals/` (auto-imported in name order), each with key,
  label, capability, order, `count()`, `list()` and optional `listHref` / `emptyText`,
  so later phases add sections without editing Approvals. The Field entries section
  also lists entries with two versions waiting, even if decided; the Stories section
  lists draft, in-review and sent-for-approval stories and links to the project's
  Stories tab (`/admin/projects/{id}/stories#story-{id}`, §9.6).
- **Website changes sent for approval live in one section**,
  `src/services/approvals/website-changes.js` (project text and business profiles so
  far). Phase 4 adds its blocks and lists to that file rather than a second section.

### Numbers we count (metric definitions, §9.6)

- **Address:** `/admin/projects/numbers`, inside Projects & check-ins where §9.6 places
  it; `metrics.js` loads before `projects.js` alphabetically, so it matches before
  `/projects/:id`.
- **What clears an approval.** Changing unit, value type, currency, aggregation or
  period clears it; changing "Show on the website" or the pillar does not. The site
  never shows a figure computed differently from the one approved.
- **No placeholder goes public as an explanation.** Approval is refused (422
  `needs_definition`) while the published meaning is empty or the seed's "Needs SRCA
  definition", or the counting rule is that text; an empty counting rule is allowed
  (the figure then shows none). Once approved, publishing text that fails the same
  check is refused with the draft kept; the approval is not removed automatically.
- **A new number's key** is made from its label (lower_snake, `_2`/`_3` when taken) and
  never changes. Its first text is published at creation, like the seeds, but it
  starts not public and not approved.

## 16. Public results and data pages (phase 3)

### Approved-only figures, progress and check-ins

- **Public progress is approved-only** (§2.2 wins over showing §5.3's on-schedule
  share, which counts check-ins sent but not yet reviewed). New schema objects:
  `v_checkins.public_state` (no 'submitted'), `is_public_tracked` and
  `public_done_by_example`, and `v_project_progress`'s `public_progress_pct`,
  `public_progress_is_example`, `public_next_due_date`, `public_approved_report_count`,
  `public_last_approved_visit_date` and `public_last_update_is_example`. They behave as
  if entries waiting for review, and example entries while `show_example_data` is off,
  did not exist: a check-in sent inside its window counts nowhere publicly until
  approved, and one past its window stays Overdue. Staff columns keep §5.3's meaning
  (admin Home's "Check-ins on schedule" and the phone still use them). The phase 5 map
  reads the `public_*` columns. The earlier column `on_schedule_pct_approved` was
  removed: it was wrong for check-ins still inside their window, and nothing used it.
- **Recent check-ins** on a project page (§6.3 "done or overdue") are the latest 6
  tracked check-ins in public state done or overdue: the check-in's name, its due date
  and a badge. No people are named.
- **The progress bar.** "{count}% complete" or "{count}% of check-ins on schedule",
  following the rule's kind. With nothing measurable yet the words say "Progress not
  measured yet" and no bar is drawn, since an empty bar would read as 0%.
- **Example badges on progress.** On a real project, progress and a recent check-in
  marked done only by sample entries carry the Example badge (card, project page);
  example projects already carry one, so they get no second badge.
- **Empty states** say results appear "once SRCA publishes figures", not "once entries
  are reviewed": a reviewed entry makes no public figure until SRCA approves the number
  for the website (§9.6).
- **Shared figure wording** (As of {date}, How we count this, What this number means,
  How we avoid counting twice, Based on {n} / Based on 1 entry) is declared once in
  `src/content/pages/impact.js`, labelled "used on many pages", and reused everywhere,
  so the owner edits it in one place. The keys keep their `impact.results.*` names.

### Results API (§11.1)

- **`/api/public/results`** returns a bare array: the 7 §11.1 fields plus `key` (labels
  are editable), `isExample` (§2.3) and `countingRule`; `pillar` is the pillar's key. A
  metric with no counted entry is left out (it would have no number and no As-of date).
  `Cache-Control: public, max-age=30, must-revalidate`, like the pins API.

### Where a number comes from (§9.7)

- **Every public figure links to its sources for signed-in staff**, decided per request
  from metrics.view. Signed-in pages are already `private, no-store`, so no shared
  cache can carry the link to visitors; its wording is a CMS block. Our impact links to
  `/admin/projects/numbers/:id/sources`, a project's figure adds `?projectId=`, a
  pillar's share adds `?pillarId=`, and a business figure links to the single entry it
  comes from. With both parameters `projectId` wins; a bad value falls back to the Our
  impact list, so an old bookmark still opens.

### Our work pages and each pillar's share

- **"That pillar's results" (§6.3)** are (1) the numbers assigned to the pillar, with
  their Our impact figure, then (2) every public number with no pillar ("Any pillar"),
  counted over only that pillar's projects (`projects.focus_area_id` →
  `focus_areas.pillar_id`) with `v_public_results`' rules. Without (2), people_served,
  seeded with no pillar because it covers every area, could never appear on a pillar
  page. Approved entries of unpublished projects still count, as on Our impact.
- **The share has its own §5.3-style views**, new in this phase:
  `v_pillar_metric_entries` (the entries that count; its provenance list) and
  `v_pillar_results` (the figure). They narrow `v_public_metric_entries`' counted rows
  to projects whose newest period is the pillar's newest period, which gives exactly
  the per-pillar window with no second set of ranking rules, and neither the page nor
  the admin computes the figure inline, so the list and the number cannot disagree.
- **Shared page parts.** Our work pages share section headings and empty states
  (`our_work.common.*`); only meta, hero and goals are per pillar, so a pillar added
  later through the Data screen still gets a complete page.

### Project board, cards and formats

- **Card wording and the four status words** live in `projectBoard.js` and are reused
  by Our work cards and project pages.
- **The star means "featured on the map":** a live, published pin with a published
  version, on a project with at least one approved entry, ordered by `tour_order`. That
  mirrors the map's own gate, so the star never promises a pin the tour leaves out.
- **Filters** are `?pillar=<page address>&status=<status>&province=<id>`; values that
  are invalid or name nothing are ignored rather than answering 400, so old or
  hand-typed links still show the board. Provinces are offered only where a published
  project exists. The board renders every card and marks those outside the filters
  `hidden`; the server and `board.js` match on the same three data attributes, so the
  paths with and without JavaScript agree, and `board.js` uses `replaceState` so filter
  clicks don't pile up history entries.
- **Formats:** dates "Mar 5, 2026", next check-in "March 2026"; numbers with en-US
  grouping, whole numbers without decimals, others to 1 decimal (2 for money), percent
  units as "45%". Card summaries are cut at a word after about 220 characters; the
  project page shows the full summary.
- **Cover image:** the project's published cover if publicly usable, else its newest
  usable field photo (`v_project_latest_photo`), else none (the six illustrations
  arrive in phase 5). Photos are thumbnails only, with no link to the full size, to
  keep pages light on slow connections.

### Project and business pages

- **Check-in plan sentences** are built from CMS pieces (schedule phrase, "with", "and",
  "a photo", "{count} photos", "a written report") plus the numbers' published labels;
  a number with no published label is left out. Quarterly is worded as every 3×N
  months; one-time phrases get a comma before "with". Only active rules show, each
  with its name; the wrapper carries `data-cms-source="checkin_rule:id"`.
- **Stories** come only from `stories.listPublicStories()`; a person's name appears only
  when the consent allows it, through the CMS line `project.stories.name`.
- **Business pages:** a business with no published text uses its project's name; its
  help link is `/contact?project=<project address>`. A figure carries its own Example
  badge only on a real business. Story, photo and business sections are left out when
  empty; results, goals and check-ins sections show a CMS empty-state sentence.

## 17. People & consent and media serving (phase 3)

### Serving files (`/media/:id`, §11.4)

- **Who sees non-public files:** admins, editors and viewers see any file (§11.4);
  field-only accounts see public files plus their own uploads and the photos and covers
  of their assigned projects (§4 limits them to those projects). Anything else answers
  404, never 403, even when If-None-Match matches, so nobody can probe which ids exist.
- **ETags and types.** A thumbnail's ETag is `"<sha256>-thumb"` (the SHA-256 describes
  the full file, and a strong ETag must change with the bytes); its Content-Type comes
  from its magic bytes (thumbnails have no stored type). `size=thumb` for a file with no
  thumbnail (PDFs, seeded SVGs) sends the full file.
- **Every media response carries `Content-Security-Policy: default-src 'none';
  sandbox`**, so a seeded SVG or a PDF opened directly can never run script on the
  site's origin. PDFs download as `srca-<id>.pdf` (media rows have no file name).

### What a consent link means

- **A linked consent always means "someone is shown".** Linking marks the photo
  `people_in_photo = 'yes'`; the field API refuses consents with "nobody" or "not
  sure" (422 `consent_without_people`); `v_media_public_usable` and the reviewer's
  website note apply the consent checks to any field photo with links.
- **`keep_internal` is never changed on field photos**: it is the field worker's own
  choice, shown that way on the review screen. A link to a consent that refuses photos
  hides the picture through `v_media_public_usable` only while the link exists, so
  unlinking a mistaken link is a full undo.
- **Unlinking does not reverse the "yes" mark.** A field photo first marked "nobody
  shown" stays off the website if its only consent link is removed, until a consent
  that allows photos is linked. This is fail-closed under §2.5 "consent first": the app
  can't tell whether the link or the original "nobody" was the mistake (documented on
  `unlinkMedia`). An editor's "People in this photo" correction belongs to the phase 4
  Photos & files screen (§8.4).
- **Website images obey linked consents too** in `v_media_public_usable`, so the view
  is the single guarantee; a withdrawal also sets `keep_internal` on linked website
  images as a second guard (their links can never be removed afterwards, so the flag
  never needs undoing).
- **A consent added in the admin must allow at least one thing**, the phone's rule.

### The withdrawal cascade (§9.9)

- **The cascade rewrites version history**, not only read-time checks: pins clear
  `photo_media_id` (falling to the project's newest usable photo, then the
  illustration), image blocks take their newest earlier usable version (or the registry
  default; versions with no description that aren't marked decorative are skipped,
  since they would fail §8.7's alt-text check), and project covers and business photos
  are cleared, so the admin screens, the history and "Used on" agree with the public.
  Read-time checks stay as the safety net. The same fallback runs whenever a link,
  unlink or "Keep internal only" stops a picture being usable.
- **Fallback versions publish immediately**, even with "Require approval before
  publishing" on: taking a picture down must not wait for a second person.
- **An editor's pending draft on an affected record is kept:** set aside, the live
  version republished without the photo, then the draft restored (minus the photo if
  it used it), with its approval request restored when it didn't use the photo.
- **One savepoint per record inside the single transaction.** A record that can't be
  rewritten is listed in `needsAttention` and the flash instead of rolling back the
  withdrawal: a failed withdrawal is the worse outcome, and the public is already
  protected by the read-time checks.
- **Stories are withdrawn by `stories.withdrawStoriesForConsent`** (status 'withdrawn',
  audited `story.withdraw`), called after the consent row is locked and marked. Lock
  order everywhere: the consent row first, then stories.
- **Withdrawal date:** today means now; a past day means the start of that day in the
  staff time zone, never earlier than `obtained_at`. Future dates and dates before the
  consent was given are refused (422).
- **A withdrawal can't be undone:** a second attempt is 409 `already_withdrawn`, and a
  withdrawn consent can be neither linked nor unlinked (the link keeps its photos
  hidden). If the person agrees again, staff add a new record.
- **Audit actions** `consent.create`, `consent.link_media`, `consent.unlink_media`,
  `consent.withdraw`; names are left out of the audit snapshots (minimal data).
- **The list** shows 50 per page, newest consent first; bad filter values in a
  hand-edited address are ignored.

## 18. Stories and business profiles (phase 3)

- **Admin pages live under the project** (`/admin/projects/:id/stories` and `/business`):
  §9.6 makes them project tabs, and the sidebar marks Projects & check-ins with no
  change to `areas.js`.
- **Story statuses.** 'withdrawn' is set only by a consent withdrawal and is final
  (read-only, never republished); an editor's "Take off the website" sets 'draft'. A
  live story whose new draft is sent for approval stays 'published' and carries
  `approval_requested_*`; 'in_review' is only for stories not yet live, otherwise asking
  for approval of an edit would take the live story down.
- **Consent locking.** Every path that depends on a consent share-locks the consent row
  before the story, the withdrawal's order, so a publish and a withdrawal queue rather
  than deadlock, and whichever commits second sees the other.
- **Names (§5.2 "names are staff-only").** The public name is the subject's, or the
  consenter's when they agreed for themselves, and only with `allows_name`; a guardian's
  name is never shown. Publishing is refused (422 `name_not_allowed`) when the title or
  text contains the subject's full name without `allows_name`, or a parent's or
  guardian's name at all (they agreed for the child, not to be named, and naming them
  identifies the child). Only whole names are checked (first names alone are too common
  to refuse on), and the name the public list itself would show is never refused.
- **The story consent picker** offers consents from this project's own entries plus
  consents entered without an entry; one given for another project's entry is about
  someone in that project.
- **Discard draft is refused for a record never published**; `versions.discardDraft`
  would otherwise leave it with no text at all.
- **Taking off and cancelling.** Cancelling the approval request of a record that was
  never live is audited as `story.cancel_approval` / `business.cancel_approval`, not
  `*.unpublish`. The flash afterwards is worded from what the service found (`wasLive`),
  not from the button pressed, so it stays true when someone else acted first.
- **Both ask on a page of their own** (gate, phase 3). "Take off the website" and
  "Cancel the approval request" are links to a confirmation page
  (`views/admin/businesses/confirm.ejs`, shared with stories), as on Team, so the
  question is asked even without JavaScript (CONVENTIONS "Admin shell"). Its button
  reads "Yes, cancel the request" next to "Cancel", so two buttons never both start
  with "Cancel".
- **Business profiles.** Stage and start date are plain columns (§5.2), saved directly
  and audited `business.update`; name, text and photo are versioned. Publishing sets
  `is_published = true`, "Take off the website" sets it false. A newly chosen photo must
  already be in `v_media_public_usable`; keeping one that has since lost its consent is
  allowed, so the rest can still be fixed, and Publish then refuses it. Figures come
  from `v_business_figures`; with example data switched off, the admin says so instead
  of "Not reported yet". Viewers never see consent names or withdrawal reasons on story
  pages (§4 gives viewers no People & consent access).

## 19. Database, app and demo data (phase 3)

- **JIT is switched off per connection** (a `pg` startup option), not with ALTER ROLE:
  the progress views otherwise spend about 350 ms compiling a sub-millisecond query,
  and the option travels with the app to RDS with no extra DDL step or round trip.
- **A redirect carrying a flash saves the session first** (app-wide), and sign-in steps
  save explicitly; only those cases, since saving on every redirect would create
  session rows for anonymous visitors.
- **Demo data for phase 3** ticks only 2 check-ins (the rainwater installation photos,
  100% complete; the co-op's first monthly numbers, 25% on schedule); the other approved
  entries are "Something else" posts, because the offline E2E test needs 10 due or
  overdue check-ins and phase 2 leaves 13.
- **Only the approved example number (`example_people_reached`) feeds Our impact.**
  SRCA's own seeded numbers stay unapproved with "Needs SRCA definition" text;
  approving them would publish that placeholder.
- **Demo pictures** are flat SVG illustrations drawn by Playwright's Chromium
  (`scripts/make-demo-images.mjs`: 960×640 JPEG plus a 240×160 thumbnail, quality 0.72),
  embedded as base64 that Postgres decodes (about 191 KB), so the seed stays plain SQL;
  they pass the same no-EXIF/XMP/IPTC/trailing-bytes rules as uploads. No photo of a
  real person is committed.
- **Phase 3 demo rows use fixed UUIDs** with an `e3` prefix (entries `e3000000-…`,
  consents `e3c00000-…`, media `e3a00000-…`, stories `e3500000-…`), so rows can link by
  id and the section is safe to run twice.

## 20. End-to-end tests (phase 3)

- **The core-loop and check-in plan specs build their own School / education project**
  through the admin instead of using a seeded school: the offline spec needs every due
  check-in the demo seed leaves, and runs after them alphabetically.
- **A second field account, `field2`**, starts on no project and is added to each
  spec's field team through the admin; posting as `field` would add projects to that
  phone and break the offline spec's exact count of 6.
- **The test check-in counts toward completion** with an end date of today + 40 days
  (always 2 check-ins), so only approval, never posting, can move the public bar; the
  expected 50% is confirmed against `v_project_progress`.
- **Staff use Desktop Chrome contexts** while the phone stays a Pixel 7 (§1.1), and
  separate contexts keep the staff and field sessions apart.
- **Our impact is checked as before/after** (+17 on the value, +1 on the entry count,
  As of = the post's visit date), so it holds whatever the seed or earlier specs
  counted. Project and consenter names carry a random tag, so specs can be repeated in
  one database and the consent search finds only that record.
- **Waiting for the right thing.** Admin form helpers wait for the navigation the POST
  causes, not just a matching address (a form that redirects to its own address would
  pass early); `postAndSend` waits for a new history record and empty outbox stores
  (an empty outbox alone also holds just before Post saves anything; this race caused
  the first core-loop failure).
