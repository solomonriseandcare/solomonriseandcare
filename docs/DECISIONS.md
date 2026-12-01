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
  directly after the save commits; `ON CONFLICT (rule_id, due_date) DO NOTHING` makes an
  overlap with the nightly run harmless, and a save never waits behind a long run.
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
  long recurring rule never shows 100% early.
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
