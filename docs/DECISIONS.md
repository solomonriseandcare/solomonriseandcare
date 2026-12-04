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
| **MapLibre GL JS pinned at 5.24.0** (and Lenis 1.2.3), self-hosted in `public/vendor/`. | The tour (Appendix C) was matched against this exact version. Its advisory GHSA-jrc7-96c5-q579 (popup HTML) is accepted with a rule: never pass untrusted text to `Popup.setHTML`; build popup DOM with `textContent` (also in `docs/CONVENTIONS.md`). Moved to 5.24.1, which fixes the advisory, in the final polish (§127). |
| **The bounds change:** the map's north edge moves from −5.5 to −4.9 (bounds lon 155.0–170.5, lat −12.9 to −4.9). | Keeps Ontong Java atoll (Malaita Province) inside the area pins can be placed. |
| **Three admin roles plus field accounts** (admin, editor, viewer, field). | The brief asks for admin, editor and viewer; field staff need a fourth kind of account that can use only the field app. |
| **AI features are deferred** (triage, draft replies, donor updates). | Team decision for version 1.0; the plan, safeguards and test approach go in `docs/AI_PLAN.md`. Donor updates were built in the final polish as the AI-assisted quarterly report with the Claude API (§124); triage and draft replies stay deferred. |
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
- **`npm run zip`** packs only the files git tracks (`git ls-files`), so nothing
  untracked can leak: no `.env`, `node_modules`, `.git`, `.scratch` or test output, and
  not the agent worktrees under `.claude/worktrees/` (each with its own `.env`), which
  `.git/info/exclude` hides from `git status` (security audit finding D3, 2026-12-01).
  It says how many untracked files it left out. Outside a git checkout it excludes
  those paths by name. Paths are stored from the repo root so `Procfile`, `.platform`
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
  index; the impact hub holds the three cards). Superseded: the link left the footer
  (§49).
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
  asks the same mobile-data question as Sync now (§10.7 rule 6). A phone that can't report
  its network type at all (iPhone Safari has no `navigator.connection`, desktop browsers
  no `type`) is not offered the switch and ignores a stored "on": there it would hold
  every photo for good. Settings says photos send on any connection (final sweep FP-3,
  2026-12-02).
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

## 21. Public pages and their content (phase 4)

### Home
- **Featured projects always renders**, with §7.13's "No published projects yet." when
  no pin is public, instead of being hidden: §7.13 and the prototype give it an empty
  state, and `#featured` is the target of the tour's skip link and the outro's "See
  featured projects".
- **Featured pins use the §7.10 public gate and order** (published, not deleted, card
  text present, a published project with a public location and at least one approved
  entry, the example rule; `tour_order`, then title by `localeCompare`), so the list
  never shows a pin the tour leaves out and a card's index equals its stop number.
- **A pin's photo** is its own photo only when publicly usable and
  `photo_consent_confirmed`, else the project's newest usable photo, else none (phase 5
  adds the illustration), as §7.10 says.
- **"Show on map" links to `#story` with `data-go=<stop index>`** (the hero section's
  id): without script it lands on the map area, and the phase 5 tour can catch
  `data-go` clicks as the prototype does.
- **The hero image is an optional CMS image, `home.hero.image`, with no default
  picture.** §21.2's owner flow changes it, §6.4 allows only consented photos, and the
  illustrations arrive in phase 5; in edit mode `cms.img` draws a "No image yet"
  stand-in so the owner can choose one. Phase 5 may move it into the tour stage but must
  keep it inside `#hero`.

### About, Contact, Get involved and Donate
- **The mission is a rich-text block, `about.mission.body`**, holding §6.3's mission and
  job-creation seed copy word for word, so SRCA's vision, mission and values (several
  paragraphs and a list) fit later. The hero intro became the neutral "Who we are, how
  we started and who we work with." so the mission isn't shown twice.
- **Team size stays the spec's "About 115 people work with SRCA"** (§1.1, §6.3 seed
  copy, which has no full stop; §48 added one so it reads as a sentence). Its help text asks the owner to confirm the headcount before
  launch; the gate could not check SRCA's own materials in this run, so no other figure
  is quoted.
- **Contact gets a placeholder rich block, `contact.details.body`** ("Our office address
  and phone numbers will be published here soon."), for office and postal addresses and
  phone numbers; the email reuses the footer's placeholder `global.footer.email`, so it
  is entered once.
- **Get involved cards and Donate path cards are CMS lists** with title, text and link
  fields and fixed default destinations; menu labels stay text-only (§6.1 fixes the
  structure in code).
- **"Volunteer or mentor" links to `/contact?type=volunteer_mentor#message-form`.** The
  form partial reads `?type=` itself; Contact passes no preset (so the default is
  Other), and the other form pages pass `inquiryType` as a page local.
- **Donate copy never promises or implies tax deductibility** (client guidance: it is
  complicated for US donors to an overseas NGO), and a test enforces it. "Why give" uses
  SRCA's own programme descriptions without numbers; `donate.note.questions` invites
  giving and tax questions in the message; the FAQ defaults say there is no online
  payment and point to Our impact and Accountability. "What your support makes
  possible" stays a §8.8 placeholder (giving examples).
- **"Give online"** opens in the same tab with `rel="noopener"`, an inline external-link
  icon and a screen-reader hint. The route checks again that the setting is https and
  passes it through `safeHref`, because a value could reach the table outside the
  Settings screen.

### About's partners, Accountability and Universities
- **Partners show only `public_name`, an http(s) website and a usable logo**; the logo is
  decorative because the name sits beside it as text. The CRM `display_name` never
  appears; example partners are badged and follow `show_example_data`.
- **Documents are grouped in a fixed category order** (money first,
  `DOCUMENT_CATEGORIES` in `accountability.js`); empty groups are left out; links go to
  `/media/:id`; the "PDF" label and the period are separated by CSS, so no punctuation
  sits outside the CMS.
- **Universities includes the university form now** (the shared phase 4 form); Open
  problems shows its empty-state sentence (true until phase 7), and two marked PHASE 7
  SLOT comments hold the board and the funded teams.

### Layout, logo and messages
- **The top bar logo is the CMS image `global.brand.logo`**, default
  `/brand/v1/logo-icon-white.svg` (byte-identical to the seeded media item; registry
  image defaults can only be `/img` or `/brand` paths), 40×40 and decorative. The SRCA
  name follows as real text and is the link's name, so screen readers don't hear it
  twice; CSS sizes the logo by height, so a replacement of another shape keeps its
  proportions.
- **Every form section sits on the paper background, never sand**: axe flagged the
  form's muted help text at 4.25:1 on sand.
- **Flash messages on public pages carry an optional `key`** naming their CMS block, so
  the layout marks them with `data-cms-key` (contract in `docs/CONVENTIONS.md`).
- **The MFA set-up key and recovery codes count as generated data** (`cms.source`), not
  CMS text: they are per-person secrets, not words anyone edits.

### Privacy policy and accessibility statement
- **Bold lead-ins instead of headings** in both page bodies, because §8.2 rich text
  allows no headings. A test compares the registry defaults word by word with the
  "Policy text" and "Statement text" sections of `docs/PRIVACY_POLICY.md` and
  `docs/ACCESSIBILITY.md`, so they can't drift apart.
- **The privacy policy states only what the system does**: the fields collected, the
  consent box, the newsletter opt-in, the salted IP hash, the three §14 cookies with
  lifetimes from the code (12 h, 30 days for field accounts, 180 days, 1 year), no
  trackers, AWS Sydney, the 180-day email-log purge, spam kept rather than deleted,
  consent and withdrawal, area-level locations, deleted data kept in RDS automated
  backups for up to 7 days (§15), and how to ask for access, correction or deletion. It
  names no law, registration or privacy officer; questions for SRCA's reviewer are
  listed in the document.
- **Cookie wording follows the code:** `srca.sid` is set when a page containing a form is
  opened (the CSRF token is created lazily at render); pages without forms set no
  cookie and create no session row.
- **A phase 6 constraint written into the policy:** audit entries for deleting an
  inquiry, contact or CRM record hold only the table and id, never the person's name,
  email, phone or message (`audit_log` is append-only); otherwise the policy must say
  the history keeps them.
- **The Accessibility hero intro stays "We want everyone to be able to use this
  website."** (`tests/api/cms.test.js` pins it); the statement's first paragraph was
  reworded so the sentence isn't repeated.

## 22. The shared inquiry form (phase 4)

### Route and rendering
- **The form posts to `POST /inquiries`** (`src/routes/site/inquiries.js`) and redirects
  back to the page it came from; the spec names no address, and area files are named
  after their URL. A source path that could leave the site (`//host`, `/\host`, a full
  URL) falls back to `/contact`.
- **Every public GET gets `res.locals.inquiryForm`** from a middleware in the site router
  (choices cached 60 s, a fresh signed time stamp, `?project=`, kept answers), so pages
  only include the partial. If the database fails there, the page still renders without
  the form.
- **Answers sent back for fixing are kept in the session for that one page**, shown once
  and dropped after 30 minutes; the session is saved before the redirect (the shared
  redirect wrapper only saves first when there is a flash).
- **Error messages are one CMS block per field**, plus `message_long`, `too_long` and the
  list heading; no other per-error variants.
- **Data rows are marked for the editor** with `data-cms-source` (`inquiry_type:id`,
  `pillar:id`, `support_type:id`, `giving_range:id`, `project:id`, and `countries:all` /
  `us_states:all` on the two selects).

### Fields
- **"Organization and role" and "University and program" are two boxes each**, joined
  into `organization_and_role` and `university_program` as "A, B": the record is named
  after the organization, the contact's `role_title` is filled, and organization names
  can be matched exactly.
- **For universities the organization box is hidden** and the university name is used,
  so the same name isn't asked twice (WCAG 3.3.7); the record is named after the
  university even if a no-script visitor also filled the organization box.
- **Giving range is required for donors and funders** ("Prefer not to say" is an option);
  university and program are required for universities. Answers the chosen type doesn't
  ask for (organization, university, program, giving range) are dropped on the server
  (`isShownFor`), because without script every box is on the page.
- **A new record is an organization record named after the organization**, except for
  donors and volunteers/mentors, who are individuals named after the person even if
  they give an employer.
- **A later inquiry from a known contact only fills an empty phone and role** and can
  turn the newsletter opt-in on, never off: staff edits are never overwritten, and
  unticking a box is not an unsubscribe.

### Spam rules (§15)
- **Every time-stamp failure** (missing, altered, under 3 s, over 24 h) and messages with
  more than 3 links are stored as spam, not refused: §15 says suspected spam goes to the
  Spam filter and is never deleted, and refusing would tell scripts which rule they
  broke.
- **The time stamp is an HMAC of the render time keyed on `SESSION_SECRET`** with its own
  context string: no session row is needed and it works across instances. On send-back
  the original stamp is reused only if it is genuine and unexpired (accepted, or
  `too_fast`), so a send-back can't turn a forged or expired stamp into a valid one.
- **An identical message within 10 minutes** from the same email is ignored (no new row,
  same thank-you); from a different email it is stored as spam with reason
  `repeated_message`. "Ignored" covers double sends while a stranger's message is never
  dropped.
- **A web address in the name box is a fifth spam signal, `link_in_name`**, using the
  same `countLinks` pattern as the message rule: real people don't type URLs as their
  name, and this stops SRCA sending its own DKIM-signed email with attacker links. The
  organization box isn't checked (it never goes into an email, and people may type
  their website there). The name limit stays 200, because length alone doesn't stop
  reflection.
- **Suspected spam gets no owner, no newsletter opt-in, no `last_activity_at` bump and
  no emails**, but still creates a record and contact (`inquiries.record_id` and
  `contact_id` are NOT NULL).
- **A genuine inquiry takes over a spam-made record** only when every inquiry on it is
  still flagged as spam and the record was created in the same transaction as its first
  inquiry (`created_at = min(submitted_at)`), so a record staff added by hand is never
  overwritten. A takeover resets the status to New, keeps any owner staff set, and
  leaves a plain-language system note on the timeline.

### Emails
- **Who gets the notification:** the record's owner, else the type's default owner, else
  the `notification_email` setting, else every active admin; disabled owners are
  skipped. This combines §9.4's "all admins if none" with the notification-email
  setting.
- **The auto-reply greets by name only when `greetingName()` accepts it** (≤ 60
  characters, ≤ 6 words, letters, marks, `'’.-` and spaces, nothing shaped like a
  domain); otherwise it uses `forms.inquiry.reply_greeting_fallback` ("there"). People
  with unusual names still get a reply, just a neutral one.
- **`auto_reply_sent_at` is set when `sendEmail` returns `sent` or `logged`**: in log
  mode the reply exists and staff can read it.

### Sessions and expired forms
- **Visitor sessions last 24 h, rolling** (`VISITOR_SESSION_MS = SPAM_RULES.maxAgeMs`),
  matching the form's signed render-time window, so a form left open overnight still
  sends. §15's idle limits cover accounts only; a half-finished sign-in keeps the 12 h
  staff default.
- **A refused CSRF token on a page renders an editable "This form has expired" page**,
  not the 403 "no access" page. Its "Open the form again" button uses only the path and
  query of a same-origin Referer; cross-site, protocol-relative or missing Referers get
  no button. JSON answers are unchanged (`csrf_failed`). The visitor's typed message is
  not kept on the server (the page tells them to use Back, where most browsers restore
  it): keeping it would mean accepting a token-less POST.

## 23. Website editing (phase 4)

### Structure
- **The overlay is a module `editor.js` attaches from the admin page into the
  same-origin iframe**; it only adds `editor.css` to the framed page. The page under
  edit stays what visitors get, no editor code reaches visitors, and neither the public
  layout nor `app.js` had to change.
- **All website-editing rules live in `src/services/approvals-website.js`**, so the
  content API, the Website screens, the inbox and the Brand/Navigation/Emails screens
  share one meaning of "a change", "waiting" and "can't publish".
- **The page list** (plain name → address, in site order) is one list in code; pillar,
  first published project and first published business addresses come from the
  database; pages with no address (Emails, Error pages, Staff sign-in) are only in All
  text & images. `/admin/website?page=X` redirects to All text & images for that page
  (admin Home's "needs content" links use it).
- **Viewers can open Edit pages and All text & images read-only** (§4 gives viewers
  "view" of the website editor).
- **Endpoints beyond §11.3's list** (`GET /content`, `GET /content/blocks/:key`,
  discard, approve, send-back, sources, `GET /content-lists/:key`, restore an item, and
  reorder as `POST …/items/reorder {itemIds}`) are needed for Discard draft, the admin's
  review, "Edit it there" and Put back.

### Approval and publishing
- **Website page changes are their own Approvals section**, `website_pages` (order 20,
  "Website changes: page text and images", opening `/admin/website/review`), next to
  "Website changes: projects and businesses" (21), which opens the record's own screen.
  Requests are stored per block but listed one row per page, and Approve publishes only
  the keys shown on the review screen: an admin never approves something they didn't
  see.
- **Editing after Send for approval keeps the request open** and marks the item "Changed
  after it was sent": the admin always approves the newest draft, and says so.
- **Publishing is all-or-nothing:** any guardrail problem answers 422 `cannot_publish`
  with every problem, and `dryRun` returns the summary (§8.3 asks for a summary first).
- **Too-long text is checked again at publish** (a limit tightened in code after a draft
  was saved must still hold, §8.7); unknown internal links and a dropped `{token}` are
  warnings only, so urgent fixes aren't blocked.
- **The accent colour's §6.4 rule also runs at publish** (`problemsFor`), so every way of
  publishing that block shares one rule.
- **A "Needs SRCA content" flag follows what is published:** true only while the
  registry declares a placeholder and the published content equals the default (or a
  starting version the sync wrote). List-item blocks are never placeholders.

### Lists
- **List order and removal take effect at once** (`content_list_items` has no draft for
  them). Removing a live item counts as a publish; removed items stay in the database
  and can be put back as drafts. A field of a new item brings the whole item into a
  publish, and a new item counts as one change.
- **Only a change to the order visitors see counts as a publish:** the server compares
  the relative order of published items before and after, so editors may move drafts
  while approval is required. The editor applies the same rule and turns Move up/Move
  down off (with a note) rather than letting a keyboard user hit a refusal.
- **Undo for list order lives in the editor** ("Undo the new order", re-posting the
  previous order): `sort_order` has no version table in §5.2; the audit
  (`content.list_reorder` before/after) is the lasting record.

### Panel behaviour
- **Autosave waits 800 ms after typing stops**, well inside §8.3's 2 s. Every open block
  editor is flushed before any action that publishes, redraws or leaves the screen.
- **Every text block uses a textarea** (§8.3); for single-line texts Enter is blocked,
  because a line break would silently become a space on the page.
- **Choosing an image with no description typed copies the library's description in**;
  a photo without usable consent can be saved as a draft but not published (as
  `versions.publish`).
- **Image Replace and Upload reuse `media-picker.js` and `resize.js`**; a slot with no
  picture draws its preview inside the edit-mode placeholder, so selection, focus and
  the Draft badge carry on until the frame reloads.
- **"Edit it there" destinations for dynamic records:** project text, business profile,
  story, metric, the project plan, the Data screens for pillars, focus areas, provinces,
  inquiry types, support types and giving ranges (`/admin/data/<table>`), `/admin/crm/:id`
  for partners, `/admin/map` for pins, `/admin/media` for photos. Until phases 5 and 6
  those addresses show "arrives in a later phase" behind the right capability. Unknown
  kinds say the text comes from SRCA's records; there is never a fake edit button. Which
  kinds also show "Numbers and dates from field data" is a client-side set.

## 24. Photos & files and documents (phase 4)

### What the library holds
- **Website images, PDFs, and field photos only once a reviewer approved them** (§8.4);
  pending and "keep internal only" photos stay in Field entries. University application
  and progress-report PDFs are left out of the library and its routes: they are private
  board records (`board.view`), and viewers can open the library.
- **Approved field photos that can't be used publicly are listed with a lock** under
  "Field photos you can use", while the picker lists only usable ones: staff see why and
  can fix it, but no screen can save a photo publishing would refuse. Lock messages name
  the actual reason; §8.4's "no consent recorded" is used only when that is the cause.
- **Seeded brand-kit logos are told apart from demo media by `image/svg+xml`**, not an
  `is_example` flag: logos are real website images (§2.3), and uploads refuse SVG, so
  only `seed.sql` can add SVG rows.

### Uploading
- **The server checks the 1600 px limit and that the thumbnail is the same picture**
  (≤ 400 px, same proportions within 1 px), so the §16 budget holds for requests that
  don't come from the page.
- **WebP when the browser can write it, otherwise JPEG at 0.8** (transparent areas
  painted white); WebP keeps logo transparency. PDFs get `people_in_photo = 'none'`.
- **Uploading the same bytes again returns the existing item** (200, `duplicate: true`),
  so a double drop or a retry creates no copies.
- **Upload is script-first, but the forms still post multipart without script** (at most
  5 files per request; the API takes 1, because multer holds every part in memory), and
  every other action is a plain form with its own confirmation page (§9.1). Multer
  errors come back as a flash on the form's page, which says what the limits are.
- **The picker is styled through `element.style`**, so it needs nothing in `admin.css`.

### Using, replacing and deleting
- **"In use"** means a record's live version or unpublished draft (`mediaUsage`), any
  `public_documents` row, a CRM partner logo or a university file; older versions don't
  count, because publishing a restored version re-checks the picture
  (`media_not_usable`). Stories have no picture column, so "Used on" never lists one; a
  field photo's own entry is shown as "From", not as a use.
- **Replace keeps the media id and swaps the bytes** (every use updates at once, and the
  SHA-256 ETag changes so caches refetch). It is refused for field photos and for images
  with consent records linked, because a consent covers that exact picture.
- **Setting "people in photo" to none while consents are linked is refused** (422
  `consent_without_people`), as in the field API; a change that makes a used picture
  unusable calls `fallBackFromMedia` in the same transaction. Consent links change
  through `consent.js` after the field edits commit, and withdrawn or missing consents
  are checked first, so such a request writes nothing.
- **`v_media_public_usable` is unchanged:** §5.3 makes every approved website image
  usable ("decided means decided"). The view is already stricter than the spec on
  refused or withdrawn consents, and the detail page warns when a picture marked "people
  in photo" has no consent linked.

### While "Require approval before publishing" is on
- **Live changes need an admin:** publishing a document, editing a published one, and
  Replace of a file with a live use answer 403 `approval_required` for editors.
  `public_documents` and `media` have no draft or approval columns, so there is nowhere
  to hold an editor's pending change; taking an item down never waits. Only live uses
  count, because a file used only in a draft reaches the public through that draft's
  own approval. `liveChangesNeedAdmin` is also true for anyone without
  `website.publish`, so the service holds even if a route forgets. The refusal is
  checked after comparing the form with the saved row, so saving an unchanged form
  never fails.
- **Descriptions, captions and the people-in-photo answer stay editable by editors:**
  blocking them would block accessibility fixes, editors already hold
  `consent.manage`, publishing refuses unusable pictures, and every change is audited.
- **Documents live at `/admin/website/documents`**, so the sidebar shows Website as
  current (§8.6). Unpublishing keeps the last `published_at`/`published_by` so the list
  can say when it was last on the page; removing a document deletes only its row, and
  its PDF stays in Photos & files.

## 25. Brand, settings and admin Home (phase 4)

- **The accent colour rule:** §6.4 asks for 3:1 against both `--paper` and `--deep`, but
  its own default coral is only 2.7:1 on paper. Every colour must meet 3:1 on both and
  have button words reaching 4.5:1 (dark `#2b0d07` by default, white only when dark
  falls short); the default coral is the single exception, so "Reset to default" always
  works.
- **The accent is the CMS text block `global.brand.accent`, not a setting:** §4 and §8.6
  make the brand part of website editing (editors allowed, publish and approval rules,
  version history). It is declared in `global.js`.
- **The contrast and email-token checks live in `public/js/admin/settings.js`** and the
  server imports them, so the live check in the browser and the server's refusal can
  never disagree. (Since the final sweep they live in `public/js/admin/accent.js` and
  `public/js/admin/email-tokens.js`; settings.js was removed with the old screens.)
- **`/brand.css` is cached 60 s for visitors** (strong ETag, 304), close to the CMS's
  30 s cache; it blocks rendering, so it must not cost a round trip on every page. It is
  linked without the `asset()` hash, because it is a dynamic route the owner changes.
  Staff previewing with `?preview=1` get the draft colour and no caching, and the route
  keeps a coral fallback as a second line of defence.
- **Logo choices are usable website images only** (field photos excluded), SVG first,
  labelled by caption (the brand-kit files share one description). A chosen logo is
  saved as decorative, because the site name sits beside it in the same link. The server
  accepts any public website image (or the logo already saved) by id, checked with
  `z.guid()` because seeded ids are fixed strings.
- **Uploading a logo uses a file box on the Brand screen**, not the shared picker (which
  lists field photos and has no filter). The upload only adds the picture to Photos &
  files and selects it; the logo changes when the form is saved or published, so the
  same checks, approval rule and §8.7 guardrails apply. A new upload has no description
  until someone adds one, and is labelled by its file name meanwhile.
- **Saving, publishing, approval, discard and restore reuse `approvals-website.js`.**
  Drafts are saved first, so if a guardrail then stops publishing, the drafts stay and
  the form says so. A hidden per-field timestamp (`seen:<key>`) protects against
  overwriting someone else's change (§9.5); publishing or discarding a draft the person
  never saw is refused too.
- **Email token problems:** a change is held only for problems it introduces itself, and
  ticking "Keep these words" lets it through (§8.6 says warn, not forbid). A removed
  `{link}` is a problem, because the email is useless without it.
- **Settings form:** each help text reads its numeric limits from `SETTING_SCHEMAS`; a
  hidden "0" before each checkbox means every field is always sent, so a request that
  leaves a setting out leaves it unchanged; turning off field sign-in codes needs a
  server-checked confirmation tick, turning them on needs none.
- **Admin Home:** "Sections that need content" uses `cms.listNeedsContent()`, so filled
  lists and renamed keys drop off and the count can reach zero; each item links to
  Navigation, Brand or Email words, or to All text & images searched for that label.
  "Website changes waiting" keeps its count equal to the Approvals inbox (admins only);
  unpublished drafts are an extra line, not added to the count.

## 26. Logo and brand kit (phase 4)

- **The sun rays were thickened from 4 to 7 units** (the baseline's weight) in every
  file, rather than dropped from a small variant: one mark at every size, and the
  thinnest stroke is 1.87 px at 32 px. At 16 px the rays merge into one gold sunrise
  shape (documented).
- **§6.5's "no stroke under 1.5 px at 32 px" is checked on the icon**, the variant used at
  small sizes (top bar, favicons, app icons). No outlined wordmark can meet it at 32 px
  (the "ASSOCIATION" strokes would be 0.34 px), and the guide says so.
- **The full logo's minimum size is 320 px wide on screen and 56 mm in print**, raised
  from 180 px / 38 mm, so its thinnest letters stay at least 1 px on screen and 0.5 pt
  (0.18 mm, twice the usual print-shop limit) in print. The icon's 24 px / 8 mm minimums
  already pass. The 16, 32 and 48 px full-logo PNGs exist because §6.5 asks for them,
  and the guide marks them as below the minimum. Nothing in the app shows the full logo.
- **The artwork is otherwise unchanged**, so the published `/brand/v1` files stay valid.
  Thickening "ASSOCIATION" is left to the team in Figma; the guide gives the steps (save
  over the SVGs, bump `BRAND_VERSION`, lower the guide's and the test's minimum). The SVG
  comments about the rays stay as they are, because editing them would change bytes in
  year-cached files.
- **The wordmark is outlined from Figtree 700/600** (the `@fontsource/figtree` files),
  not Noto Sans, which isn't installed and couldn't be added; a small WOFF/TrueType
  reader with GPOS kerning (`node:zlib` only) replaces opentype.js, checked against
  Chromium's rendering to within 1 px at 2×. Team sizes, positions and spacing are kept.
- **Canvases:** the full logo is trimmed from 900 to 568 units wide (the right margin
  mirrors the left) so it doesn't crowd a bar; the icon canvas is square and centred so
  favicons and app icons are balanced.
- **Exports go to `public/brand/v1/`** (`BRAND_VERSION`), because `/brand/**` is cached for
  a year; the script refuses to overwrite a published SVG whose artwork differs, and a
  re-render whose PDF differs only in Chromium's dates doesn't rewrite it, so the export
  is deterministic (checked again at the phase 4 gate: no file changed).
- **PNGs and PDFs have transparent backgrounds;** PDFs are single-page vectors sized from
  the viewBox, so white PDFs look blank on screen, as the guide explains. Full-logo PNG
  sizes are widths.
- **Icons:** `favicon.svg`, `favicon-32.png`, the "any" app icons and the field top-bar
  icon show the colour icon on a white rounded tile, so Deep Ocean stays visible on dark
  tabs and launchers; the maskable icon is full-bleed with the mark inside the 40% safe
  zone; the apple-touch icon is opaque, because iOS fills transparency with black. All
  live in `public/brand/v1/` (one versioned location), plus the field app's copies.
- **The six SVGs are seeded as website images** (alt "Solomon Rise & Care Association", a
  caption naming the variant, people "none", approved, `is_example = false`), keyed by
  SHA-256 so re-runs are idempotent. The seed section is generated by `brand:export`
  between markers, inside the seed's transaction, and a test catches drift.
- **The field app's `APP_VERSION` went to `1.0.0-p4.2`** (new icons and `index.html`,
  then the `field.css` focus-ring fix), so phones pick up the new shell.
- **In the guide, SRCA's own tagline "Rising Together, Caring Forever"** replaces the
  team's suggestion, and contrast ratios were recomputed (Deep Ocean on white is
  11.98:1, not 8.94:1).
- **`brand/LICENSE.md` states SRCA's ownership** as §6.5 decides; contributor sign-off is
  a handover task, and trademark status is left unstated rather than invented (§2.1).

## 27. Acceptance tests and contrast (phase 4)

### Content coverage (§8.1, §21.1 #13)
- **Routes come from the app's routers**, and dynamic addresses are filled from links the
  site prints, so a new page is covered without editing the test and only records a
  visitor can reach are rendered. The invite link uses a made-up sample token.
- **Attributes count:** words in `alt`, `title`, `aria-label` and `placeholder`, the tab
  title and the meta description must match a published CMS text (with `{tokens}`
  filled in). `global.meta.title_pattern` is used only for the tab-title check.
- **Tokens:** `{count}`, `{n}` and `{year}` match only numbers; date and name tokens match
  any text, because the site formats dates several ways. A block with no letters once its
  tokens are removed (the record pages' `{name}` tab titles) is not used as a general
  matcher; those are checked against the record on the page.
- **`data-cms-data` allows only numbers and dates** (checked by pattern), so the §8.1
  exception can't hide ordinary text; the © year is a `{year}` token inside CMS text.
- **Words inside a `data-cms-source` region are checked against values stored in the
  database** (the CMS, session, log and settings tables excluded; a label with its first
  letter lowercased also counts), which catches fixed words written into a record's card
  without new template attributes. Recovery codes and the MFA key are checked by shape,
  because only a hash or an encrypted copy is stored.
- **An inline `<svg>` counts as an illustration unless `aria-hidden="true"`.**

### Contrast (§6.4, §21.1 #14)
- **Styles are worked out from the rendered HTML plus the parsed CSS**, because most rules
  set only a text colour and only the page shows the background behind it. Script-drawn
  rules carrying both colours are checked directly. Elements with `hidden` are checked
  as if visible (scripts reveal them); pages are checked with and without the `js` class
  at 412, 820 and 1280 px; the skip links are treated as sitting over the dark top bar,
  where they are positioned.
- **UI components (3:1):** focus rings, form-field edges, progress fill against its track
  and ticked boxes. Button fills aren't checked: the button's text identifies it, and
  §6.4 itself puts coral fills on light backgrounds.
- **Admin form fields keep §6.4's input border `#c6d6d2` and add an inset muted bottom
  edge** for WCAG 1.4.11, the same approach as the public `.control`.
- **The field app:** `field.css` need not declare `--accent` (the public site's brand
  setting, which the offline app doesn't load). `ui.js` draws its screens in the
  browser, so the test checks the server-sent shell in every banner state, the rules that
  set both colours, and dark text colours on the light surfaces, deciding which rules sit
  on a dark fill by selector. A full axe scan of the drawn field screens stays §21.2 work
  for phase 9.

### End-to-end specs
- **The owner spec** finds the hero image as any CMS image inside `#hero`, uploads a
  fixture photo with "Upload new", and restores the version just before the live one;
  the missing-image check is a soft assertion so the headline publish-and-restore is
  still exercised and reported on every run.
- **Menu tests stay in one Pixel 7 file** and switch the desktop blocks to 1440×900;
  timings are measured inside the page from pointer and class-change events, so runner
  lag can't skew them.
- **The axe spec finds pages by following links** from Home, `/login` and `/invite`
  (specs can't load the routers), keeps one page per query type, uses axe's WCAG
  2.0/2.1/2.2 A and AA rules, and fails on serious or critical issues.
- **Shared helpers live in `tests/e2e/helpers/`** even though API tests use them too; they
  take the app's modules as arguments instead of importing `src/`.

## 28. Map tour (phase 5)

### Porting the prototype (Appendix C)
- **`core.js` keeps the prototype's script-wide state** (`W`, `H`, `mobile`, `reduce`,
  `pins`, `N`, `SEG`, `T`, `HOLD`, `OUTRO_P`) as exported live bindings changed only
  through `setStage`, `setReduce` and `setPins`. A module can't let importers assign its
  variables, and this way the function bodies stay line for line.
- **`snapTarget(p, dir)` takes the scroll direction as an argument.** The direction
  belongs to the page's scroll listener; passing it keeps `core.js` free of the DOM and
  testable in Node.
- **`clean()` adds `focusName`, `photoAlt`, `metric`, `url` (same-site `/projects` or
  `/our-businesses` paths only) and `isExample`, and the API adapter
  (`fromFeature` / `fromCollection`) sits in `core.js`.** The real card needs these
  fields, and keeping the adapter beside `clean()` lets Node tests run it.
- **Spelled-out counts use a `{how_many}` token and the number words (`WORDS`) stay in
  code.** The content-coverage test treats `{count}` as digits; the server prints "six
  projects" so visitors without JavaScript and the first paint match the script. Number
  words are number formatting, like digits; the sentences around them are CMS texts.
- **The pin pop-in stagger is `min(.07, .45/(N−1))` instead of §7.7's fixed `.07`.** With
  the fixed value the 10th pin stops at scale .87 and pins from the 11th on never
  appear; with 7 pins or fewer (the demo has 6) the timing is the prototype's exactly.
- **The connector, its ring and the card notch are drawn on the overlay canvas, and the
  card highlight is an `::after` overlay.** The card's `clip-path` would cut off a CSS
  notch, and the line must follow a moving pin every frame.
- **The prototype fixture (`tests/fixtures/prototype/index.html`) is spec lines
  2543–3496 with the trailing line break.** That range matches Appendix C's SHA-256
  exactly; the side-by-side check (`docs/TOUR_COMPARISON.md`) runs a scratch copy whose
  fonts and scripts point at the self-hosted files.
- **Basemap (§7.15):** the prototype's `PATHS` (Natural Earth 1:10m coastlines, public
  domain) in `public/js/map/coastline.js`. Later option, not in this build: a
  self-hosted Protomaps PMTiles file over the `pmtiles://` protocol, credited
  "© OpenStreetMap contributors", swapped in at `mapStyle()` in `public/js/map/core.js`
  (the prototype's `initML()` swap point).

### Home around the tour
- **The top bar floats over the map only while the map is under it** (`tour.js` keeps
  `body.site--bar-float` in step); below the tour, and without JavaScript, it is solid
  `--deep`. §7.1's translucent gradient over §6.4's light sections left text and hover
  colours well under 4.5:1. Nothing changes while the tour is on screen.
- **One still layout for edit mode and for no JavaScript** (`.story--static` and
  `html:not(.js)` in one selector list); `tour.js` also sets the `js` class.
  `@media (scripting: none)` fails the contrast test's media-query parser, and
  `html:not(.js)` is the switch `nav.js` and `site.css` already use. Measured: the still
  layout is never painted when JavaScript runs.
- **The Featured list is server-rendered with the prototype's `.list/.item` markup on a
  light sand background,** and the script redraws it from data as `rebuild()` does,
  except in edit mode and on the first rebuild when nothing changed. §7.1 asks for a
  no-JavaScript list and §6.4 for light content sections; the server can't run `art.js`,
  so illustrations arrive as `figure[data-art]` and the script fills them.
- **An "Example" badge sits over the picture** on sample tour cards and Featured items
  (§2.3); on the picture it leaves the prototype's card layout unchanged.
- **The owner's hero picture (`home.hero.image`) fills the stage behind the headline,
  dimmed, and fades with the hero;** in the still layout it is a 720 px block. An empty
  image leaves the prototype's hero untouched, and the owner flow test needs
  `#hero img`.
- **`.outro h2` and `.list h2` reset letter-spacing and text wrapping,** because
  `site.css`'s `h2` rules otherwise moved the outro heading's line break and the panel's
  height.
- **Staff preview.** On `?preview=1` (or `?edit=1`) Home shows draft and waiting pins
  using their working copy, and the script polls `/api/public/map-pins?preview=1`; in
  edit mode it doesn't poll, or a preview would revert to the public map after 30 s. The
  ribbon "Preview — includes drafts" (§9.5) shows whenever staff preview Home, even with
  no CMS drafts, because draft pins are records rather than blocks; it sits under the
  top bar, where it covers neither the phone card's buttons nor the HUD.
- **"Reduce motion" sits above the HUD on desktop and under the top bar on phones,**
  hidden until JavaScript runs. It changes motion live (stops Lenis, clears the
  shutter's inline styles) and writes `srca_motion` (SameSite=Lax, a year, Secure on
  https). §7.11 puts it "in the HUD area", but the HUD is `aria-hidden`, so the button
  can't go inside it. The visitor's own choice wins over the system's
  `prefers-reduced-motion`: the spec doesn't say which wins, and a toggle the visitor
  chose should.
- **"Load detailed map" appears only when MapLibre was skipped for connection reasons,**
  not when WebGL is missing: without WebGL it couldn't load anyway.
- **Card photos load as their stop comes near** (`data-src`, a one-stop look-ahead, stop
  1 fetched once the intro begins), not with the page (§16).
- **Project pages get a static map:** a 640×360 canvas framed with span 700 at the
  rounded public location, decorative, with the area as its caption, inside the
  existing `data-project-map` slot. No new CMS key, and the phase 3 test's slot stays.
- **§7.9's illustrations are seeded into `db/seed.sql`** (site assets, not example data)
  through a generated, marked section written by `node scripts/art-export.mjs`,
  mirroring the brand kit's logo section; the SHA-256 is the natural key, so the seed
  can run twice.
- **Removed:** Home's phase 4 hero and featured-card partials and their CSS, and
  `home.ejs`'s fallback that linked the tour files in the body, now that the tour
  partials replace them and the route passes the files to the layout's `<head>`.

### Accessibility of the tour (§7.11, WCAG 2.2)
- **The MapLibre canvas gets `tabindex="-1"`** (public tour and pin editor): `#map` is
  `aria-hidden`, and MapLibre's focusable canvas would add an invisible tab stop. In the
  editor, keyboard placement uses the selected pin's arrow keys and the coordinate
  fields.
- **Only `#story` and `#featured` links are intercepted** (§7.4's two), and focus moves to
  `#featured`; "Show on map" in the list focuses that stop's pin after the flight. The
  prototype intercepted every `#` link, which broke the layout's skip link to `#main`.
- **Focus after tour navigation (2.4.3)** goes to the same arrow on the destination card
  (or its title when that arrow is disabled); Finish goes to the outro heading, Back to
  the start to the `h1`, Load detailed map to Reduce motion. Focus moves after the flight
  lands, never onto anything inert.
- **Hero elements get `visibility: hidden` once faded to 0,** because the pills are now
  links and must leave the tab order when invisible.
- **Pins are tabbable only while wholly on the stage,** below the `scroll-padding-top`
  line and not under an open card (2.4.3, 2.4.11). The stage uses `overflow: clip` (with
  `overflow: hidden` as the fallback and a scroll reset) so nothing can scroll the sticky
  map out of view.
- **The 44 px rule is met with real 44 px boxes,** not invisible hit areas: the hero
  pills are taller than the prototype's 32 px labels, and cards grow about 14 px.
- **The rail's label is "{place}: go to {name}",** because axe reported
  label-content-name-mismatch (2.5.3) for "Go to {name}".
- **"Skip the map tour" also carries the site's `skip-link` class:** it shows over the
  dark top bar, and the contrast test treats `a.skip-link` that way; the prototype's
  `.skip` rules still place it.
- **The active pin's permanent label (§7.8 rule 4) stays beside the pin while it fits,**
  otherwise it is centred above the pin, wrapped and kept 16 px from the stage edges;
  "above" keeps it off the connector, which comes from the side on desktop and from
  below on a phone.
- **Pin labels follow 1.4.13:** a hover label can itself be hovered, and Escape dismisses
  hover and focus labels. The active pin's label is part of the stop, not hover content,
  so it stays.
- **A pin with keyboard focus is exempt from the 45 % hold dimming** (1.4.11); hovered
  pins are not, to keep §7.8's dimming otherwise intact.

### Performance (§16)
- **`public/css/**` and `public/js/**` are served brotli quality 11,** compressed once per
  file per process and kept in memory (`brotliStatic` in `src/app.js`). Pages keep
  `compression`'s quality 4, since they are built per request. Vendor files are
  excluded: they load after first paint, and MapLibre is too large to hold twice.
- **Unversioned ES modules under `public/js/` are served `no-cache` with an ETag,** never
  cached for a fixed time. Their importer is a year-cached `?v=` URL, and a stale module
  missing an export would stop the page's script from linking. Versioning the import
  specifiers was rejected: it needs content rewriting and transitive hashes, and tests
  import `/js/map/core.js` by its plain URL to share the tour's module instance.
- **Home leaves out the body-font preload and doesn't `modulepreload` the tour's
  imports.** On the 3G preset every byte fetched beside the render-blocking CSS delays
  the first paint, whatever its priority. Measured first paint 4.78–4.84 s over HTTP/2
  and 4.80–4.94 s over HTTP/1.1 (5.18–5.34 s before); the canvas map draws at about
  8 s on HTTP/2. Other pages keep the font preload. Method and figures:
  `docs/PERFORMANCE.md`, `scripts/perf-3g.mjs`; re-measured on the deployed site in
  phase 8/9.
- **`docs/PERFORMANCE.md` was started in phase 5 with Home's figures,** because the
  measurements behind these choices belong there; phase 9 extends it to every page and
  the field app's 250 KB budget.

## 29. Map pins and the pin editor (phase 5)

### What a pin may do (`src/services/pins.js`)
- **Out-of-bounds points are refused (422 "Set a location inside the Solomon Islands.")
  rather than clamped.** §21.1 #7 says rejected, and a silent clamp could move a pin to
  another island unnoticed. The point is rounded first, as `services/projects.js` does,
  so a point that rounds onto the edge is accepted.
- **"Has an approved entry" is `v_project_progress.public_approved_report_count`,** both
  for showing a pin and for refusing to publish it: the same column the Project board
  reads, so a hidden example entry never qualifies a real project.
- **Moving a pin moves the project's public location at once and isn't held for
  approval:** it isn't a versioned field, and the project form already lets editors
  change it directly. The move is audited as `project.update` and also bumps the pin's
  `updated_at`, so another editor's open form detects it.
- **A form that moves the pin also sends the point it loaded (`fromLat`/`fromLon`).** The
  Projects screen can move a project without touching the pin, so when the project has
  moved since, the save gets 409 "Someone else changed this pin. Reload to see their
  version." rather than silently undoing that move. Text-only saves send no point, and
  the editor sends a point only when the form actually moved it (rounded comparison).
- **`PATCH` requires `updatedAt` (400 without it) and accepts `expectedUpdatedAt` as
  another name for it:** §11.3 calls it `updatedAt`, the team convention
  `expectedUpdatedAt`, and requiring it means the conflict check can't be skipped by
  accident.
- **Validation follows §9.5's order:** rules 2–3 (card text, then location) on every
  save; rules 4–5 (photo consent, an approved entry) plus "the photo is publicly usable"
  when publishing or sending for approval, so the inbox never fills with pins an admin
  could never approve.
- **A chosen photo must have a library description before Publish, Send for approval or
  Approve (422 `missing_alt`, §8.7).** The fallback to the project's latest field photo
  is exempt, because nobody chose it; the tour then uses the CMS wording "Photo from
  {project}". Choosing a different photo without a consent tick resets
  `photoConsentConfirmed` to false on the server, since §9.5 says a new photo starts
  unticked.
- **Approval (§4 note 1, §8.5).** Choosing Published while approval is required (and the
  person isn't an admin) becomes Send for approval. A pin already on the map keeps
  status `published` and its live version, with `approval_requested_at` set; a pin not
  yet live goes to `in_review`. Asking for approval never takes a pin off the map, as
  with stories. Draft and Withdrawn never wait for approval, but taking a live pin down
  needs publish permission. `POST /:id/send-back {note}` (admins only) is "Send back with
  a note"; Approve is `POST /:id/publish` by an admin.
- **Reorder accepts `{id, move: −1|1}` (swap with a neighbour) or `{ids: [...]}`;** a full
  order that doesn't name exactly the current pins gets 409 `order_changed`. Only rows
  whose number changes are rewritten, so other editors' open forms stay valid. While
  approval is required, an editor who changes the order of published pins gets 403
  `approval_required`, as the website lists do. The editor sends `{id, move}`, which is
  §9.5's "swaps neighbours" and can't conflict with a list someone else changed.
- **Delete is a soft delete that also clears the approval request and leaves gaps in
  `tour_order`:** admin Home counts `approval_requested_at` even on deleted rows, and
  renumbering would make everyone else's open forms stale.

### What the public API shows (§7.10, §11.1)
- **`isExample` is true when the pin, its project, its photo or its displayed figure is
  example data:** §2.3 badges anything sample on the card. A real pin can therefore
  carry the badge while the only public figure is the demo's example one.
- **Each card's figure is the project's first `v_project_results` row by metric id,** the
  same first figure its project page lists. Beyond §11.1 each feature adds
  `valueText`, `unitText` and `asOfText` in the site's own number and date format,
  `projectSlug`, and `photoWidth`/`photoHeight`; `photoAlt` is null when the photo has no
  description, so the page uses its CMS wording instead.
- **`formatFigure` moved to `src/services/metrics.js`:** it is the display format of
  metric values, and a service importing it from a route made an import cycle.
- **`projectUrl` is `/our-businesses/{slug}` when a published, visible business profile
  exists, otherwise `/projects/{slug}`** (§7.7 "See project").
- **Demo seed (§7.14):** `card_title` is left empty, so each card shows its project or
  business name (which already match §7.14's titles); no photo is chosen, so each card
  uses its project's newest usable example photo; `published_by` is the demo editor; the
  section can run twice.

### The pin editor (`/admin/map`, §9.5)
- **It renders its own full page (no admin shell),** because §9.5 asks for a full-height
  map with its own "Back to admin" header and the shell's sidebar would cover the map.
  It loads `site.css`, `tour.css` and `pin-editor.css` (not `admin.css`, whose global
  rules would restyle the ported panel); the few admin classes the media picker uses are
  restyled in `pin-editor.css`.
- **The page embeds the same payload `GET /api/admin/map-pins` returns,** so the list
  draws on first paint; the API is read again only after a 404, a reorder conflict or a
  removal. The preview's figure comes from the editor's own pin record (the same
  first-figure rule as the public card), whatever the pin's status.
- **Error messages follow the porting map** (403 → permission, 409 → conflict, otherwise
  the connection message) with exact exceptions where that would mislead: 404 → "That
  pin was removed elsewhere."; 400/422, other 409s and 403 `approval_required` show the
  server's own sentence; 401 and an expired form say signed out or page open too long.
- **Saving sends the status with the save,** and the server publishes or sends for
  approval in the same transaction; the toast is the server's message, because only the
  server knows whether a publish went live or was sent for approval.
- **Status choices:** "Send for approval" is offered to every editing role and
  "Published" only to people who may publish without approval (§9.5's list). A current
  status the person can't choose is shown as an extra option, so the select never
  misreports it.
- **Escape closes the delete question, then the form, then the panel;** "Show pins"
  brings a closed panel back, and the camera then treats panel and sheet as 0. Leaving
  the page stays the "Back to admin" link's job.
- **Feature a project leaves the card text empty, and the location empty when the
  project has none** (hint "Click the map to place this project."): inventing a point
  would silently move the project's public location.
- **The consent box shows only when a photo is chosen** (library or upload): with "latest
  approved photo" the card uses field photos whose consent is already recorded.
- **Upload asks for the description before the file,** so nothing reaches the library
  without the staff member's own words (the media picker's `requireDescription`, used
  only here; website image blocks have their own description field, and asking twice
  would be redundant entry, WCAG 3.3.7). A duplicate upload keeps the library's existing
  description.
- **Panel text is 16 px, checkboxes, radios and the slider are drawn in ink, the delete
  question's buttons ink on white, and fields get `site.css`'s muted bottom edge:** §9.1
  sets 16 px for admin type, and the prototype's coral controls and `#c6d6d2` borders
  miss WCAG 1.4.11's 3:1. The preview card keeps the public card's sizes.
- **Restore is hidden on the version the form already shows;** restoring it would change
  nothing. **Preview tour opens `/?preview=1` in a new tab** (announced as such), so the
  editor keeps its place.
- **The approval review is drawn inside the pin editor,** because Approvals links each
  pin row to `/admin/map?pin=<id>`; it shows only for a waiting pin and a person who may
  approve. The "Sent for approval" card is the saved copy, not the form, so Approve
  refuses after any form change and asks the admin to Save or Cancel first. The two
  cards sit side by side while each column is at least 170 px and stack on a narrow
  sheet; neither is inert, so screen readers read both. The deep link scrolls to the
  review and focuses its heading. Toasts: "Approved. The public map will update for
  visitors within a minute." and "Sent back with your note. The editor sees it when they
  open this pin."

## 30. Tests (phase 5)
- **Read the page, don't hard-code the seed:** stop count, titles, areas and every
  visitor-facing word come from `core.js` data and `#tour-strings`, because `pin-flow`
  publishes a seventh pin earlier in the same run and the owner can reword any CMS text.
- **The rail is tested on desktop only;** the phone run asserts that the rail, scale bar
  and example chip are hidden (§7.7) and uses the bottom sheet's Previous/Next.
- **"By scrolling" uses real mouse-wheel input plus the §7.4 snap,** measuring the
  wheel-to-pixel ratio at the top of the tour, where it never snaps: Lenis multiplies by
  0.9 and phone emulation divides by the pixel ratio, so a fixed delta would behave
  differently per device.
- **The connector is checked by sampling overlay-canvas pixels** along the line from the
  card's edge (from `connector.js`'s `cardBox`) to the active pin's ring, plus a ring
  check round every other pin: the only way to see a canvas drawing. A scratch run
  scored 1.0 for the active pin and 0 for every other.
- **Reduced-motion checks wait for the state `evalState` gives for the scroll position,
  then two frames;** a fixed two-frame wait was flaky. The one fixed wait (1 s) shows
  that no snap arrives, since a snap would start 160 ms after scrolling stops.
- **`pin-flow` builds its own project and approved entry** (admin creates it, `field2`
  posts a photo with no people, the editor approves): all six seed projects already have
  pins, and `field` must keep exactly the example projects for the offline spec. It types
  coordinates with 4 decimals to check the rounding in the editor, the project and the
  API. Its visitor waits for the real 30 s poll (timeout 45 s) and asserts the pin
  arrived at most 35 s after the save, on the same page (no reload), after a 200 from the
  API; the poll interval is not shortened for the test.
- **Home's featured tests set the seeded pins aside with a soft delete and put them
  back,** so other tests in the file keep the demo seed and the one-live-pin-per-project
  index still applies.

## 31. CRM: records, contacts and inquiries (phase 6)

### The records list and its filters
- **One filter vocabulary for the list and the exports:** `q, type, status, pillar,
  owner=<id>|me|none, awaiting=1, waiting=1` (not answered yet)`, spam=1, from, to`;
  values that don't parse are dropped. The export buttons pass the list's own address
  straight through, so a file always holds what the list shows.
- **A record matches the inquiry filters only when one of its inquiries meets them
  all,** and the date range uses the day a hand-added record was created. The exports
  use the same rule (`applyInquiryFilter`), so the list and the files agree.
- **Records that exist only because of spam** are left out of the list and its count
  and shown under the **Possible spam** tab: §15 says spam goes to its own filter and is
  never deleted. One definition (`MADE_BY_ITS_FIRST_INQUIRY` in `src/services/crm.js`:
  the record was created at its earliest inquiry's `submitted_at`) serves the intake,
  the list, its count and the exports. A record with no inquiries, or added by hand
  before its first inquiry, is never treated as made by spam.
- *(Superseded by §97: the redesign removed this cookie; no list remembers its filters.)*
  **The remembered filter** (`srca_admin_prefs`, §14) stores the list's query string
  under a `crm` key: HttpOnly, SameSite=Lax, Secure in production, Path=/admin,
  180 days. The Spam view and the page number are never remembered, so the list
  reopens on what someone was working through.

### Statuses, owners and the timeline
- **A closed record can be reopened, only as New.** People write again months later;
  restarting the sequence keeps §9.4's order intact.
- **A status change carries the status the person was looking at** (`from`); a
  mismatch is refused with 409, so two people clicking at once can't skip a step.
- **Only written notes and call or meeting notes can be edited.** Emails sent, status
  and owner changes and the system's own notes are history. There is no "edited" marker,
  because the `updated_at` trigger also fires when notes move with a contact.
- **A refused form on the record page redraws the whole page** with that form's
  messages and answers: a no-JavaScript fallback that keeps everything else current.

### The staff response: calls and replies
- **A call or reply answers every waiting inquiry on the record by default,** or one
  chosen inquiry, or none. Talking to someone answers what they asked, and the choice
  stays explicit.
- **Replies use an ordinary editable template, `crm_reply`, beside §13's nine.** §9.4
  says "pick a template, edit the text, send": the wrapper (greeting, sign-off,
  subject) is edited in Website → Emails like every other email, and the message is
  what staff write. `replyByEmailAvailable()` turns a missing template into a plain
  message instead of an error.
- **Four neutral starting texts** live in one place, `src/content/pages/emails.js`
  (`REPLY_STARTER_TEXTS`, `replyStarterKey`), as CMS blocks
  `emails.crm_reply.starter_<key>` shown on that template's own Emails screen;
  `services/crm.js` imports them (no copy to drift, no import cycle). They promise
  nothing SRCA hasn't decided; the owner writes SRCA's ways to give into "Ways to give".
- **A reply still holding `[square brackets]` is refused, and a failed send records
  nothing** and is not a response: nobody receives placeholder text, and the timeline
  never claims an email that didn't go.
- **The SES failure log keeps a scrubbed message** (addresses replaced by `[address]`)
  plus the error's name, code and HTTP status. The message is what tells sandbox
  rejection, throttling and network faults apart; the raw error object is never logged.
  `email_log.error` keeps the full text beside the address it already stores, for its
  180 days. `loggableError` is exported from `services/email.js` for other callers.

### Contacts and the "add as another contact" suggestion
- **Moving a contact** uses the schema's ON UPDATE CASCADE keys. A record left with no
  contacts, inquiries or applications, and not listed as a partner, is removed after its
  remaining notes move to the new record, so the history follows the person.
- **A contact who sent an inquiry or application can't be removed;** staff move them
  instead. Those rows are the conversation, and the foreign key forbids it anyway.
- **An organization added by hand gets the same suggestion** through a new nullable
  column, `inquiries.possible_duplicate_record_id` (references `crm_records`, on delete
  set null; §5.2 allows documented added columns). The check
  `inquiries_one_duplicate_pointer` allows at most one of it and `possible_duplicate_of`,
  so the suggested record is never stored twice (3NF, `db/normalization.md`). Staff see
  the same Yes/No banner either way; the old "Possible match" timeline note is gone.

### Spam
- **`spam_reason` is stored as `<rule key>: <sentence>`** so it stays filterable; staff
  screens and the Inquiries export show only the sentence (`spamReasonForStaff`). The
  export's "Suspected spam" column is the one to filter on.
- **"Not spam" on a record that only spam made gives it the owner the intake would
  have** (the inquiry type's default owner, with the same assignment note), because the
  intake gives spam no owner. A record that already had a genuine inquiry keeps its
  owner question to staff. This was a phase 4 hand-over item; the phase 6 gate added it.

### Privacy in the activity history
- **Deleting a CRM record, contact or inquiry row audits which row went, never its
  contents** (`data.delete` keeps only the ids; `crm.contact_delete` no longer stores the
  name). `audit_log` is append-only, and `docs/PRIVACY_POLICY.md` promises a deletion
  leaves no name, email, phone or message there. Earlier edits still keep their values
  (README, Known issues): changing that is a decision for SRCA with the policy.

### Admin Home's inquiry figures (§9.2)
- **The two inquiry cards count CRM records, not inquiries.** They open the records
  list, and one person who wrote twice is one conversation. The labels keep §9.2's
  wording.
- **"% answered within N business days"** counts only inquiries whose outcome is known
  (answered, or past the limit unanswered) over the last 30 staff days; the median
  counts answered ones, and a same-day reply is 0 business days. One still inside its
  limit may yet be answered on time.
- **Example data on staff screens follows one rule** (`docs/CONVENTIONS.md`, Business
  days): figures that ask for attention (Home's cards and key metrics, including
  "Check-ins on schedule" and "Check-ins overdue", and the 08:00 digest) leave example
  rows out while `show_example_data` is off (SQL `srca_show_example_data() or not
  is_example`). Staff lists, record pages and CSV exports keep showing example rows,
  labelled, so they can be found and cleaned up; a card whose list shows more says how
  many example rows it left out.
- **The demo seed lists no example partner on the public site:** §2.1 forbids invented
  partners.
- **No global `[hidden]{display:none !important}` rule** was added to `admin.css` this
  late in the phase: it would change every admin screen, and `public/js/admin/crm.js`
  already handles it. Only a wrap rule for `.details-list pre` was added.

## 32. Business days, holidays and the daily digest (phase 6)

### Holidays from the Nager.Date API (§14)
- **Only nationwide public holidays are stored** (v4: `nationalHoliday` and
  `holidayTypes` containing Public; v3: `global` and `types` containing Public); entries
  missing those flags are kept. State-only, observance and bank-only days (Good Friday,
  Lincoln's Birthday, the bank-only Columbus Day) are working days for most US staff.
- **Dates are stored as the API gives them,** with no shift to an observed weekday
  (July 4, 2026 is a Saturday): the specification is silent and the API gives no
  observed dates.
- **A refresh only inserts and renames, never deletes,** so a bad or partial answer
  can't empty the table and a day an admin adds on the Data screen survives. An empty
  list, or a body that isn't a list, counts as a failed refresh (every US year has
  public holidays). The years are the UTC year of the run and the next; older rows stay,
  so late-December inquiries still count correctly in January.
- **Each instance caches the list for 60 seconds;** a refresh clears its own copy at
  once. A list page reads the table once, and a day added on the Data screen counts
  everywhere within a minute.
- **"Refresh once at boot if the table is empty"** (§12) is an optional `atBoot` check
  on `registerJob`. It doesn't block `listen()` and runs under the job's lock and
  2-minute hold, so two instances starting together refresh once. The job lives in
  `src/jobs/holidays.js`, the digest in `src/jobs/email.js`, as CONVENTIONS requires.

### The overdue rule (§9.4)
- **A reply is due by the end of the Nth business day after the staff day the inquiry
  arrived** (N = Settings → Inquiry response limit, default 5), and it is overdue from
  the next day on, weekends included. This stops the flag switching off and on over a
  weekend; a Saturday inquiry starts counting on Monday.
- **`responseOverdueCutoff` turns the rule into one `submitted_at` instant** (the start
  of the staff day after the last overdue day), so SQL uses the `ix_inquiries_awaiting`
  index. A test checks it matches `isResponseOverdue` every 37 minutes over 45 days at
  five "now" times, including across the Denver DST change.
- **`businessDaysBetween` counts (from, to]:** the same day is 0, Friday to Monday is 1.
  That is the measure for "median first response time in business days".
- **One condition everywhere:** not spam, no first response, submitted before the
  cut-off. The CRM list's badge and filter, the record page, Home's red card, the
  export's "waiting too long" column and the digest were checked to agree. Closed
  records are still flagged: an unanswered inquiry is unanswered whatever the status.

### The 08:00 digest (§12)
- **Inquiries go to the record's owner, else the type's default owner, else the
  notification email, else every admin** (`crm.notificationRecipients`, the same rule
  as the new-inquiry email; imported lazily because `crm.js` imports `email.js`).
  **Overdue check-ins go to the notification email, else every active admin:**
  projects have no owner column, and these are the people who already hear about
  inquiries nobody owns.
- **Example inquiries and projects appear only while `show_example_data` is on,**
  marked as examples (§2.3); after launch they stop costing anyone attention.
- **Re-runs are safe through `email_log`** (`related_type 'digest'`, `related_id` = the
  staff date; sent or logged rows are skipped, failed ones retried). The job lock
  prevents overlap, not a rerun after a restart.
- **The wording is the owner's:** the subject and body are the editable template (with
  `{summary}`, `{inquiry_count}` and `{checkin_count}`), and each line's phrase is a CMS
  block on the digest's Emails page, because a phrase repeated per item can't live in
  one template string. Plurals use separate `_one` blocks (one-day limit, one project,
  one overdue check-in), like `home.hero.lede_one`. A shared inbox with no staff account
  is greeted with an editable word ("Hello team,").
- **At most 20 lines per section,** then "…and N more in the staff site";
  `DIGEST_MAX_LINES` lives in `src/content/pages/emails.js` so the help text and the cap
  can't disagree.
- **The link opens the CRM's overdue list** when a person has only inquiries waiting;
  anyone with overdue check-ins too lands on admin Home, which has a card for each.
- **Sent every day, weekends included:** §12 says daily.
- **Website → Emails edits every block declared under `emails.<template>.`,** not just
  subject and body (blocks over 300 characters get a text box). The token check still
  covers subject and body only, since the digest lines have their own tokens. That is
  how the CRM starting texts and the digest lines appear on their template's screen.

## 33. CRM exports (phase 6)
- **The confirmation is a GET page and the download a POST from its button.** It works
  without JavaScript, gives the MFA re-check a page to come back to (as Team does), and
  keeps the hand-over of data behind a CSRF-protected POST. The page reuses Team's
  `admin/team/confirm` view, which gained an optional `cancelLabel` (Team's pages are
  unchanged).
- **MFA is re-checked on both the GET and the POST:** the GET so `/mfa` returns to the
  page, the POST because it hands over the data and a page may sit open for more than
  15 minutes.
- **The filter travels only in the query string;** the export never reads the prefs
  cookie, so the file matches exactly what the link and the confirmation page say.
- **The Inquiries file narrows the inquiries themselves** (area of work, dates, waiting,
  spam) with `crm.applyInquiryFilter`; Contacts holds every contact of the matched
  records. All three files then describe the rows the list shows.
- **The audit row is written before streaming,** on its own committed connection, as
  `crm.export_csv` with `{export, filter, rowCount}` (owner "me" stored as the user's
  id), so a cut-off download is still recorded and the entry stays meaningful after
  records change hands. Count and rows come from one REPEATABLE READ, read-only
  transaction, so the audited count equals the file's rows exactly.
- **Streaming uses a Postgres cursor** (DECLARE/FETCH, 500 rows a batch) rather than a
  new dependency.
- **Only text cells are neutralized** (`= + - @`, tab and CR get a leading `'`); numbers
  the app computes, Yes/No and empty cells are not, since prefixing ids would corrupt
  them. Fields are quoted only when RFC 4180 requires it (quotes wouldn't stop formulas
  anyway).
- **Plain-language cells:** Yes/No for true/false, and times as `YYYY-MM-DD HH:MM` on the
  staff clock, a format every spreadsheet reads as a date (§2.9).
- **`ip_hash` is left out of the Inquiries file:** it identifies no one to staff and
  exists only to spot spam inside the app (§15, minimal data).
- **Example rows are included and marked in an "Example" column;** the admin shows
  example data regardless of `show_example_data`, which governs the public site.
- **An unknown export kind is a 404** (zod enum), and the file name is generated as
  `srca-crm-<kind>-<staff date>.csv` with an allowlist check, so no user text reaches
  `Content-Disposition`.

## 34. The Data screen (phase 6, §9.14)

### How tables are described
- **`src/admin/tables.js` is pure data;** each table's write behaviour lives in
  `services/data.js` `HOOKS`, keyed by table name. The description can then be checked
  against `information_schema` in a test, and `tables.js` stays a readable list of every
  table.
- **Foreign keys come from `pg_constraint` and NOT NULL columns from
  `information_schema`,** each read once per process, so the delete check and the
  empty-box rules can never disagree with the database's real constraints. NOT NULL
  columns with a default may be left empty when adding (the default applies) but not
  emptied later; NOT NULL text with a default becomes `''`.
- **Hidden columns:** `users.mfa_enabled` is treated as an MFA column (matching the
  `srca_readonly` grants), and `inquiries.ip_hash` and `audit_log.ip_hash` are hidden
  too. MFA on/off is visible in Team.
- **Reference boxes** are a dropdown for tables up to 300 rows, otherwise a number box
  with a datalist search (`/api/admin/data/:table?pick=1`): no 1000-option selects, and
  it still works without JavaScript.

### Writes go through the main screens' services
- **Soft deletes follow each main screen:** account → Disabled; sign-up link → expires
  now; field entry → reject or withdraw; consent → withdrawal; story → withdrawn; photo
  or file → the library's delete; map pin → removed; list item → removed; a check-in in a
  plan that has updates → retired. Entries and consents ask for a reason. A story delete
  sets `withdrawn` directly, in a transaction and audited, because no service withdraws a
  single story.
- **Publishable records** (pages, projects, stories, pins and so on) show their working
  text (the draft, else the live version); a change is saved as a new draft through the
  kind's own save, and the Data screen never publishes (§5.1). `*_versions` tables:
  create saves a new draft; update and delete are documented exceptions, since versions
  are immutable by design.
- **Whole-form text services** (project, business, number, story) get the working
  version merged in, because their schemas want every field; `pins.updatePin` and
  `saveBlock` get only the changed fields, so their own rules apply (a new photo resets
  the consent tick; a block keeps only its type's fields). `checkText` refuses only
  missing required version fields; empty text is left to each service.
- **Order of a multi-part update:** the text first (it has the most rules that can't be
  checked in advance), then the hook, then plain columns. Hook rules that can be checked
  in advance run first (`update.check`). Anything left is reported honestly
  (`partlySaved`), not rolled back, because the services commit in their own
  transactions.
- **Create with text:** the Data screen's own insert is taken back when the text is
  refused (nothing else knows the row yet). A record a service made (a project with its
  copied plan, check-ins and audit) is kept: `data.create` is audited with
  `textNotSaved`, and the person gets 201 with `warning`, so a retry doesn't duplicate it.
- **Auditing:** service-backed writes audit `data.*` after the service commits (services
  own their transactions); direct writes audit inside their own transaction. Only columns
  that really changed are written, so a no-op save writes nothing. Date-times are
  datetime-local in the staff time zone, converted in SQL with `at time zone`, and a
  value equal to the minute counts as unchanged (seconds aren't lost on re-save).
- **Sign-in tables** ("People and sign-in") need a sign-in code from the last
  15 minutes, as Team's role changes do (§15). Removing a person's only role is refused
  with "disable the account instead", as Team does.
- **Creating a CRM record pre-checks the status step and the partner name** before
  `createRecord` runs, because status and partner listing are separate service calls and
  a refusal there would leave half a record. CRM calls logged here answer no inquiry,
  only notes and call notes can be added, and `crm_contacts.record_id` is fixed (moving
  is the CRM screen's Move): which inquiries a call answers is a CRM-screen choice.

### Deletes
- **A hard delete is blocked while rows refer to it,** following ON DELETE CASCADE
  children up to 3 levels and not counting rows deleted together (such as a record's
  version pointers). §9.14's "blocked while referenced" must include rows a cascade
  would hit, for example a project whose check-ins have entries.
- **A business profile** that is live or waiting is taken off the website (soft); one
  published before is kept (409 `kept`); one never public is deleted for good once
  nothing uses it. A mistaken, never-public profile stays deletable.
- **`crm_notes`:** only written notes can be deleted; call or meeting notes are kept
  because one may be the response that set `first_staff_response_at`.
- **`field_report_checkins` keeps a hard delete with a required reason,** because
  unlinking a check-in is what approval's "which entry completes it" choice does
  (§9.7); the entry's revision snapshot is left as approval leaves it.

### Documented exceptions (each with its reason in `tables.js`)
- §9.14's four: `audit_log` read-only, `session` hidden, `media_blobs` managed in Photos
  & files, and password, MFA and token columns never shown.
- Staff accounts and sign-up links can't be added here (Team → Invite); the four roles
  can't be added or deleted; roles on sign-up links are fixed when the link is sent;
  recovery codes can't be added or edited.
- Website blocks and lists come from the registry (lists also can't be edited);
  settings are a fixed list; photos and files are added in Photos & files;
  applications only come from the public form (which issues the private link).
- Field entries and the check-ins they cover are never added here, and check-in links
  never edited: staff never create entries on any main screen, and re-running the field
  app's checks would still leave a self-approval hole. Entry history
  (`field_report_revisions`) can't be added, changed or deleted; the email log can't be
  added or changed.
- Inquiries are never deleted (mark them as spam), and an inquiry's `submitted_at` is
  fixed once it exists, because reply times and the overdue flag count from it. A
  project's web address is read-only, and a business profile's is fixed once added, so
  public links keep working.

### API and responses
- **An action that isn't offered answers 405 `not_offered`** with the plain reason; a
  GET page shows the reason with 200. "Documented exception" isn't a permission problem,
  so 403 would mislead.
- **Shapes:** top-level keys camelCase; a row's values keyed by column name, version
  fields nested as `{ version: {...} }`. POST may return `warning`; refusals may be 409
  `kept`; part-way refusals carry `details.saved` and `details.textSaved` (documented in
  the header of `src/routes/api/admin/data.js`). Callers naming a column they can't
  write get 422 rather than a silent ignore; forms ignore stray fields.

## 35. Database documents and tests (phase 6)
- **`db/erd.md` counts were corrected** to 63 tables, 613 columns and 138 foreign keys
  (134 relationship lines); before this phase the header said 611 columns while the
  diagram listed 612. The totals match a database freshly built from `schema.sql`.
- **The CRM, export, holidays and Data screen tests** (`crm.test.js`, `csv.test.js`,
  `holidays.test.js`, `data-screen.test.js`) mock the holidays API with a stubbed
  `fetch` and the email transport with `setEmailTransportForTests`, so no test reaches
  the internet or SES. The Data screen test reads every table from `tables.js` and the
  live catalog, so a table added without a descriptor fails the build.

## 36. University board: problems, scoring and decisions (phase 7, §9.10)

### Open problems
- **A problem can be set to Open only once it has at least one criterion** (both dates
  are already required by the schema): every application has to be scored against
  something.
- **Open and close dates are days in the staff time zone:** applications open at 00:00
  on the opening day and close at 23:59:59 on the closing day. The public board, the
  closing date it prints and an application's submitted date use the same calendar.
- **A problem's web address is made from its title once and never changes**, so links
  already shared keep working.
- **A criterion that has scores can't be removed, and its highest score can't drop below
  a score already given;** its weight can change freely. Removing it would silently
  change submitted reviews; a weight change is a deliberate re-weighting.
- **Problems are listed publicly only while they accept applications** (status Open and
  now between the two instants). A closed problem's apply page stays reachable and says
  it is not taking applications; draft, archived and unknown problems are 404.

### Scoring
- **Weighted score:** each review = Σ(weight × score ÷ highest score) ÷ Σ weight over the
  criteria it scored; an application = the average of its submitted reviews, leaving out
  any with a conflict of interest, shown as a percentage with one decimal. The spec gave
  no formula; dividing by each highest score lets 0–5 and 0–10 criteria share one scale.
  It is worked out by one SQL query each time it is read, never stored (§5.1), so a
  weight change applies at once.
- **Submitting a review needs every criterion scored and a recommendation.** Drafts
  never count. Saving a submitted review as a draft takes it out of the score until it
  is submitted again, so the score only reflects finished reviews.
- **Ticking conflict of interest after scoring deletes that person's scores,
  recommendation and comment** in the same transaction (audited with how many were
  removed). It can be unticked until the decision. The schema trigger refuses the tick
  while scores exist, and mistakes need an undo.
- **An admin who declared a conflict can't decide the application** (403), for the same
  reason that stops them scoring it.
- **One "waiting for you" rule** is shared by the list filter, Approvals and the Home
  card: admins see every undecided application; editors see undecided ones they have
  not submitted a review or declared a conflict on, so their inbox empties as they work.

### Decisions
- **Scoring closes when the decision is made, and a decision is made only once** (409).
  Re-deciding is not in the spec and would contradict the emailed outcome.
- **A decision writes a "system" note on the team's CRM record**, so the conversation
  with the team shows in the CRM too.
- **The words that fill `{decision}` and `{result}`** ("approved" / "not approved this
  time", "accepted" / "changes requested") are their own CMS blocks in the template's
  section of Website → Emails, not part of the message: they depend on what staff
  decided, and §13 makes every email word the owner's. `board.js` keeps built-in
  fallbacks so an email still reads right if a block is ever left empty.
- **The public-site toggle only works for approved or completed teams;** taking a team
  off the site is always allowed.
- **"Create a project" goes through `projects.createProject`**, so the project gets its
  type's check-in plan. It starts as planned and off the website, and is marked example
  only if the application is: it must not appear publicly before staff choose to
  publish it.
- **Board-wide money totals leave out example teams while example data is hidden**:
  they are figures, so the staff-side example rule applies.

## 37. University board: milestones, progress reports and funds (phase 7)

- **Milestones can only be added to approved applications, and edited only while
  Planned or Report due.** Moving a due date more than 14 days out sends a Report due
  milestone back to Planned. Saving a milestone runs the same function as the daily job
  (the conventions' rule for save-time work), so one due within 14 days is Report due at
  once and the team is emailed.
- **Milestones follow §9.10's order strictly:** a team can send a progress report only
  once a milestone is Report due, and again after Request changes. A Planned milestone
  takes no report; a team that finishes early asks SRCA to move the due date, and the
  portal says so on planned milestones. This replaced an earlier undocumented "teams may
  report early" shortcut (Planned → Report sent).
- **One progress report per milestone:** a resend updates the same row (status back to
  submitted, milestone to Report sent). Newly chosen files replace the old ones, which
  are soft-deleted, audited and listed to staff as removed; choosing none keeps them.
  The reviewer's last comment stays until their next review.
- **Progress reports in Approvals are admin-only:** accepting a report approves a
  milestone, and §4 makes milestones admin-only.
- **A funds release date can't be in the future** and is stored as the start of that day
  in staff time. Funds can only be released on an approved milestone.
- **A milestone can be cancelled from Planned, Report due, Report sent or Approved;**
  Funds released and Cancelled are final. "Committed" leaves out cancelled milestones.
- **Added "Mark as completed"** (approved → completed) once no milestone is still open:
  the status exists in the schema but the spec gives no path to it.
- **The daily `milestones.report_due` job runs at 07:00 staff time** and is registered in
  `src/jobs/board.js` (the conventions put job registrations in `src/jobs/<area>.js`).

## 38. The application form and the applicant portal (phase 7)

### The application form
- **The form also asks for the university's country, and the state for US universities**
  (`src/data/countries.js`), although §9.10's field list doesn't name them: every
  application creates or matches a CRM record (§9.10) and `crm_records.country_code` is
  NOT NULL (§5.2), as on the inquiry form. Nothing else beyond §9.10's list is collected
  (§2.6), and the state is stored only for US universities.
- **CRM matching (`matchApplicant` in `services/portal.js`) follows the inquiry intake's
  rules** and takes the same `srca.crm.intake:<email>` advisory lock: the email (any
  case) finds the contact and its record, which is left untouched apart from
  `last_activity_at`. A new email creates an organization record named after the
  university (relationship type university, status New, owned by the university inquiry
  type's default owner, with an assignment note) and a primary contact. The same
  university name under a new email is not merged: staff get the §9.4 suggestion "Add
  {name} as another contact on {record}?" as a system note pointing to "Move to another
  record" (the record screen's Yes / No suggestion reads inquiries only). It stays in
  `portal.js` rather than `crm.js`: pulling a shared helper out of `receiveInquiry`'s
  spam and suggestion logic would be a risky refactor for little gain.
- **Suspected spam is stored as a flagged university inquiry** through
  `crm.receiveInquiry` (it shows in the CRM's Possible spam tab and nobody is emailed),
  and its PDF is not kept: applications have no spam column, §15 says spam is never
  deleted, and an unknown file from a likely bot is the "malicious upload" risk.
- **The 10-minute repeat rule:** the same address, problem and proposal summary is a
  double submit (ignored, one confirmation); the same summary from another address is
  spam reason "repeated message", as for inquiries.
- **Uploads are read only after the address is known to accept one** (the problem is
  still open, or the portal link works), so strangers can't make the server hold up to
  30 MB for a request that will be refused anyway.
- **The forms rate limiter is split into `formsPerIp` and `formsPerEmail`.** On a
  multipart route the per-IP half runs before multer and the per-email half after it;
  urlencoded routes keep the combined `forms`. The per-email store is shared, so the cap
  covers inquiries and applications together.
- **The requested amount accepts "$2,500" or "US$2,500"** and must be 0 or more (0 means
  no funding asked). Proposed dates must be real days between 2020-01-01 and 2040-12-31,
  with the end on or after the start; one constant (`portal.DATE_RANGE`) drives the
  service, the server check, the inputs' min and max and the browser check, so a
  mistyped year comes back as a message under the date box. The PDF proposal is required
  (§9.10 lists it without "optional").
- **When multer refuses the PDF (too large), the fields after it are never read**, so
  the consent error is not raised in that case; the form tells the applicant to choose
  the PDF again.
- **Forms sit on the plain background, not the sand section:** muted help text on sand
  is 4.25:1 and failed the contrast test.

### Portal links
- **Each application has one working portal link, and every applicant email issues a new
  one** (confirmation, decision, report due, report reviewed, new link); the previous
  link stops working, even when two emails go out seconds apart, and emails sent
  together share one link. §5.2 fixes one `access_token_hash` per application and §9.10
  stores tokens only as SHA-256 hashes, so a link can't be sent again, and every §13
  applicant email carries the link. The newest email's link always works for 90 days.
  If SRCA later wants older links to keep working, that is a separate table of link
  hashes, scheduled as its own change.
- **Unknown, replaced and expired links get the same 410 page**, which explains why and
  offers "Email me a new link": telling them apart helps nobody and would reveal which
  tokens once existed.
- **"Email me a new link":** if the token still names an application (valid or
  expired), only that application's lead contact matches; otherwise (a stale or
  mistyped link) every application of that email, at most 5. A request that doesn't
  carry an application's current link never replaces a link issued in the last 24 hours
  (the issue time is read as `access_token_expires_at` − 90 days, with no schema
  change), so knowing a student's email is not enough to keep revoking their working
  link; the holder of the current link can always replace it at once. Tokens rotate
  inside the request, the emails go out after the response, and the answer is always
  the same 303 to `/get-involved/universities` with the same message: redirecting back
  to the token page would show whether the email matched.
- **The portal-link limit is 3 an hour per IP and 3 an hour per email.** §15 says
  "3 per hour" without a key, so both readings apply: per email stops one applicant
  being flooded from many machines; per IP stops one client getting round it by changing
  the address.
- **Portal pages send `Cache-Control: private, no-store` and `X-Robots-Tag: noindex,
  nofollow`**, and never show the lead contact's name or email. The form state kept in
  the session for a sent-back report is keyed by the token's hash, never the token.

### The public board
- **Funded-team cards show no amounts** (§2.1, money allocation). Milestones show as
  Complete (approved or funds released) or In progress with the due month; cancelled
  ones are hidden. "See the project" appears only for a published project.
- **Public amounts on the portal are formatted like the staff screens:** whole dollars
  with no decimals, otherwise exactly two (US$2,500, US$1,500.50).

## 39. University board files (phase 7)

- **Proposals and report files are stored private:** proposal PDFs as kind `document`,
  report JPEGs and PNGs as `site_image`, all with `keep_internal = true` and
  `review_status = 'pending'`, so `v_media_public_usable` can never include them.
  `media.caption` holds the original file name with any folder path stripped, so staff
  and the portal list files by name.
- **A board file is recognised by how it is stored, without a new column**
  (`BOARD_FILE_SQL` in `services/media.js`): a document or website image with
  `keep_internal` and `pending`, with a link row as a second mark. Only `services/portal.js`
  produces that combination (library uploads and seed files start approved; a consent
  withdrawal sets `keep_internal` on approved images; Field entries reviews only field
  photos; the Data screen can't change those columns), so the mark survives the link
  rows going away (ON DELETE CASCADE) or being removed by hand, with no schema change.
  Any future code that stores a board file must keep `keep_internal = true` and
  `pending` (noted in `portal.js` and `docs/CONVENTIONS.md`).
- **Board files need `board.view` in `/media`** (§4 gives the board to admins and editors
  only); viewers and visitors get 404, not 403, matching the route's rule that ids can't
  be probed. They never appear in Photos & files or the document picker.
- **A board file's id typed in by hand is refused** for an Accountability document, a
  website picture (`approvals-website.js` `checkImage`) and a CRM partner logo, with the
  same message as a missing file. The pickers never offer one; this closes the hand-typed
  path for editors and admins (phase 7 gate).
- **Report photos are redrawn on a canvas in the browser** (`public/js/site/apply.js`),
  which drops EXIF. The server still applies `media.validateUpload` with metadata refused
  (EXIF, XMP, IPTC, trailing data) as the one upload rule, so an unprocessed photo sent
  without JavaScript is refused with a CMS message.
- **Deleting an application, milestone or progress report on the Data screen** still
  deletes the row for good, but first soft-deletes its stored board files in the same
  transaction and audits each as `media.delete` (the pattern `portal.js` uses for
  replaced report files). A library file an admin linked by hand may be in use on a
  page, so it stays and becomes an ordinary library file again.
- **The CRM record page lists a record's university applications only to `board.view`
  holders**, for the same §4 reason. The query lives in `services/board.js` and is called
  from the CRM route, so `crm.js` never imports `board.js` (which imports `crm.js`).

## 40. Code structure, seed and screens (phase 7)

- **`src/services/approvals/university.js` re-exports `approvals-board.js`** (the
  `map-pins.js` pattern), so processes that never load the admin routes still see the
  Approvals sections.
- **The Home view's card `extra` accepts a list as well as one item:** the board card
  needs two separate notes (example applications left out, progress reports waiting).
- **The Data screen keeps writing the board tables directly, audited, for this phase.**
  The schema's CHECKs and triggers already guard the invariants that matter
  (conflict-of-interest scores; released funds need a date and a reference).
- **The board area's "?" tip links to its own admin-guide section.**
- **Seed:** no reviews are seeded, because a review must belong to a real staff account.
  The example applications get hashes of random values nobody holds (like the phase 2
  invites), so their portals can't be opened from the seed. The teams are attached to
  phase 6's "Example State University" record.
- **Saved email text and new default paragraphs:** the applicant emails' default bodies
  gained a sentence explaining that each email carries a new link. Defaults apply to any
  template the owner hasn't saved; text already saved in Website → Emails is the owner's
  and is never overwritten by a code change.

## 41. Tests (phase 7)

- **The portal link is read from the server's log, matched to its `email_log` row.**
  `email_log` has no message-body column by design (§5.2: links are single-use secrets);
  the row proves the email was logged, and its recipient, template and subject identify
  the log line the run's server (`NODE_ENV=development`, `EMAIL_MODE=log`) writes just
  before inserting it.
- **The second, conflicted reviewer is an extra editor account** made by a new helper
  (`tests/e2e/helpers/accounts.js`): the admin can't be that reviewer, because a
  conflicted admin can't decide.
- **Report due is reached through the admin:** a milestone due within 14 days runs the
  daily job's own function at save time. The spec can't call the job runner, because the
  server is a separate process whose jobs run on a schedule.
- **The proposal and report PDFs are built in the spec** as minimal one-page PDFs; there
  is no PDF fixture, and `tests/fixtures/*` is shared and rebuilt by `make-fixtures.mjs`.
- **The visitor waits 3.5 s after the form is drawn before sending**, or the §15
  3-second rule would quietly treat the application as spam.
- **The spec follows the newest email and asserts that replaced links answer 410.**
- **The problem is chosen by query** (any open example problem with criteria), and the
  expected weighted score is computed from the stored weights and maximums, so seed
  edits don't break the spec.
- **The report includes a JPEG with EXIF GPS** to exercise the browser's redraw, and the
  spec checks the stored bytes carry no EXIF block (§15).
- **Content coverage reaches the portal through its 410 page** (an unknown token). The
  working portal page is covered word by word in `portal.test.js`, which can issue a real
  link; giving the shared test a valid token would mean a known working link on a
  seeded database.
- **The applicant's pages are scanned by axe on the Pixel 7 only**, the device the
  spec's applicant uses; a desktop scan would need a second browser context and working
  link. `a11y-public.spec.js` covers the shared layout and CSS at both sizes. The forms'
  script-driven error states are scanned too (apply.js writes its own error list and
  moves focus to it), and the server's send-backs are posted with `page.request` using
  the page's own session, because the script and the browser's required-field checks
  would otherwise stop an incomplete form before the server answers.
- **The application send-back post carries no email**, so only the per-IP forms limit
  (5 an hour) counts it. A full E2E run makes 3 form posts per IP; running this spec alone
  with `--repeat-each=3` or more against one server would hit the limit.
- **One shared axe helper, `tests/e2e/helpers/axe.js`** (WCAG 2.0, 2.1 and 2.2 A and AA
  tags; serious and critical only), now used by `university.spec.js`,
  `a11y-public.spec.js` and `foundation.spec.js` instead of their own copies, so every
  scan applies the same §2.8 / §22 rule.

## 42. Deployment (phase 8)
The commands are in `infra/README.md` (steps (a) to (n)), `infra/DB_INIT.md`,
`infra/iam/README.md` and `twa/README.md`.

- **Deployment policy `RollingWithAdditionalBatch`, batch size 1** (§17.6 says "the
  rolling deployment policy", whose Beanstalk value is `Rolling`). With Auto Scaling at
  min 1, plain `Rolling` takes the only instance out of the load balancer while it
  deploys, so every deploy would answer 503 for a few minutes. The additional batch
  starts a new instance first. `RollingWithAdditionalBatch` is Beanstalk's rolling
  policy with an extra batch; setting `DeploymentPolicy: Rolling` in
  `.ebextensions/01-options.config` restores the literal value.
- **The environment is created with the AWS CLI** (`create-environment` with an
  options file), not the console or `eb create`. The console and the EB CLI write
  "recommended values" for the deployment policy, batch size, health check URL and
  health reporting, and those override `.ebextensions`; the CLI sets only what it is
  given.
- **The saved configuration comes from `eb config save`** (§17.6), with a copy of
  `.ebextensions/01-options.config` beside it in the evidence zip, because a saved
  configuration holds only the settings applied directly to the environment. The AWS
  CLI's `create-configuration-template` is the fallback if the EB CLI fails in
  CloudShell.
- **Environment-specific options live on the environment, shared ones in
  `.ebextensions`.** VPC, subnets, groups, instance profile, the secret ARNs (whose
  random suffix exists only after the secret does) and the certificate ARN are passed
  to `create-environment`; `.ebextensions` keeps placeholders for them and everything
  that is the same in every environment.
- **Instances `t4g.small` (arm64).** §17.6 allows `t4g.small` or `t3.small`; the
  Graviton type costs less, and no dependency has native code.
- **Instance security group: `DisableDefaultEC2SecurityGroup=true` with `app-sg`, and
  no `ManagedSecurityGroup`.** This is the guide's own example for a load-balanced
  environment without the default group, and it keeps the diagram to §17.2's four
  groups. `ManagedSecurityGroup` is left out because Beanstalk then adds a rule to the
  instances' group, and `app-sg` belongs to the network stack, which already holds
  that rule. `infra/README.md` step (g) checks the result and drift.
- **HTTPS listener policy `ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09`**, not the API
  default `ELBSecurityPolicy-2016-08`, which still accepts TLS 1.0. It is the policy
  the console now picks for new listeners; its TLS 1.2 ciphers work on Android 5 and
  later.
- **nginx `client_max_body_size 52M`**, not §17.6's `12M`. The media library's form
  without script accepts up to 5 files of up to 10 MB in one request (phase 4). With
  12M, such a request would get nginx's bare 413 page instead of the app's message.
  52M covers 5 × 10 MB plus a thumbnail and the multipart envelope. Every other upload
  is one file per request. The cost is that nginx buffers bodies up to 52 MB from
  anyone before the app sees them; the app still refuses unauthenticated uploads and
  caps form and JSON bodies at 64 KB and 256 KB.
- **Instance role: the managed `AWSElasticBeanstalkWebTier` policy stays attached
  (§17.6 names it), with an explicit Deny** in the inline policy for its
  `aws-marketplace` subscription and Bedrock actions (added by AWS in version 9 for AI
  environment analysis). A Deny is shorter than a customer managed copy and keeps
  AWS's future changes to the rest. Beanstalk's AI environment analysis cannot work
  here; nobody uses it.
- **SES permission uses `identity/*` with a `ses:FromAddress` condition** while the
  account is in the SES sandbox, because SES then also checks the recipient's identity.
  It can narrow to the domain identity after production access. `infra/README.md` step
  (g2) tests it with the policy simulator and a real email.
- **`MAIL_FROM` on Beanstalk is the bare address `hello@solomonriseandcare.org`.**
  The Elastic Beanstalk guide does not allow `&`, `<` or `>` in property values, so
  "Solomon Rise & Care Association <hello@…>" cannot be set safely. Recipients see the
  address without a name. Follow-up code change (not made in phase 8, to keep app code
  unchanged): an optional `MAIL_FROM_NAME` property without `&`, for example
  `Solomon Rise and Care Association`, that `src/services/email.js` combines with the
  address.
- **`TWA_SHA256_FINGERPRINTS` holds the Play app signing key only by default.** A
  second fingerprint needs a comma, which the guide's list of allowed characters also
  leaves out. Testers install from the internal testing track, which the app signing
  key covers; the upload key is an optional, untested addition (`twa/README.md`).
- **`/.well-known/assetlinks.json` is answered before the session layer**, next to
  `/api/health`, so it never touches the database, with a 5-minute public cache. It
  stays behind the HTTPS fallback: Google fetches it over HTTPS, which is not
  redirected. With no fingerprints set it lists none.
- **RDS storage autoscaling up to 100 GiB**, on top of §17.4's 20 GB gp3. Photos and
  PDFs are stored in Postgres, so the database grows; autoscaling adds storage only
  when free space runs low and costs nothing until then. `docs/COSTS.md` prices the
  storage.
- **RDS details the spec leaves open:** backups at 14:00–14:30 UTC (01:00 in Honiara),
  maintenance Sunday 15:00–15:30 UTC, CA `rds-ca-rsa2048-g1` (in
  `certs/rds-global-bundle.pem`), Extended Support disabled so it cannot start billing
  without a decision, and the default parameter group (`rds.force_ssl` is already 1 on
  PostgreSQL 15 and later).
- **The database is initialised by a Node script, `scripts/db-init.mjs`, not `psql`**
  (§17.4 only says to run the SQL from a CloudShell VPC environment). It runs all files
  in one transaction, refuses a non-empty database, and reads both passwords from
  Secrets Manager without anyone seeing or typing them. `psql` cannot do the last
  part, because a VPC environment has no upload and shares no files with the regular
  one.
- **A temporary stack `srca-prod-dbinit-endpoints`** for that step: an S3 gateway
  endpoint, a Secrets Manager interface endpoint (billed by the hour, one AZ), its own
  security group (a fifth group, HTTPS from `cloudshell-sg` only), and a private S3
  bucket for the bundle. Without a NAT gateway (§17.2) a VPC environment has no other
  path to S3 or Secrets Manager. Everything is deleted when the step ends
  (`infra/DB_INIT.md` step 7), so the lasting network keeps §17.2's four groups.
- **The restore test's "local copy of the app" runs in a CloudShell VPC environment**
  (`infra/README.md` step (n)). The restored instance is private and there is no NAT
  or VPN, so a laptop cannot reach it. The copy runs with `NODE_ENV` and `EMAIL_MODE`
  unset, so it sends no email.
- **Cloudflare DNS: the apex is "DNS only"** (a flattened CNAME to the Beanstalk
  name). Through Cloudflare's proxy, `req.ip` would become a Cloudflare address (the
  app trusts exactly two proxy hops), TLS would end at a third party, and caching
  would save nothing at this traffic. **`www` is a proxied CNAME with a Cloudflare 301
  to the apex**, so one host holds sign-in cookies and the ACM certificate need not
  list `www`. The cost is that Cloudflare's DDoS protection does not front the ALB;
  AWS Shield Standard still applies. Route 53 is not used: §17.7 allows a CNAME
  instead of a Route 53 alias, and the domain's DNS is already on Cloudflare.
- **DMARC starts at `p=none`** (§13), with an optional `rua` address if SRCA has a
  mailbox for reports.
- **Logs stream to CloudWatch Logs, kept 14 days, and kept after the environment is
  terminated.** The app writes JSON lines to stdout; 14 days covers a support question
  about last week at little cost.

## 43. Top bar: no Home item, About repeated in its menu (team request)

The team asked for two changes to the top bar (§6.1) on 2026-12-01:

- **No "Home" menu item.** The logo and name at the left of the bar already link to
  Home on every page, so the separate item was dropped. Its label block
  `global.nav.home` left the registry; its row in `content_blocks` stays, as every
  retired key's does, so its history survives (`syncRegistry`).
- **"About" is also the first item in the About menu.** The label still opens About
  when clicked; the menu now offers the same page too, for people who open the menu
  and look for it there. Both links show the one `global.nav.about` block, so renaming
  About in Navigation & footer renames both.

`tests/e2e/nav.spec.js` and `foundation.spec.js` now start keyboard checks from the logo,
and the About menu's expected links begin with `/about`.

## 44. Field accounts sign in without a sign-in code (team request)

On 2026-12-01 the team decided that field logins should not need MFA. The spec (§4, §9.13)
made field codes optional but on by default; the default is now off:

- `require_mfa_for_field` defaults to `false` in `db/seed.sql` and
  `src/services/settings.js`. Admin, editor and viewer accounts always need a code; that
  is unchanged (`mfaRequired` in `src/services/users.js`).
- Why: field staff use shared or basic phones, often without an authenticator app, and
  the field app must work for them on the first visit.
- The safeguards that remain: a field account can only post to its assigned projects,
  every entry is reviewed before anything is public, an admin can sign a person out
  everywhere from Team, and an admin can turn codes back on in Settings (no
  confirmation needed to make accounts safer; turning them off again still asks for
  one).
- Someone who already set up a code app keeps being asked for it, as before. To stop
  that for a field account, use Team → Reset sign-in codes.
- `docs/THREAT_MODEL.md` records the trade-off.

## 45. The team's website changes (team request, 2026-12-01)

The team went through the site and asked for these changes on 2026-12-01. Each was
confirmed item by item before it was built.

### Home: the map tour

- **The cards have no previous and next arrows.** They flew the map from stop to stop
  too fast to follow. Visitors move through the tour by scrolling, the pins and (on a
  desktop) the list of stops; "Show on map" under Featured projects still jumps to a
  stop. The arrow wording (`home.tour.previous`, `.next`, `.finish`) left the registry.
  On a phone, where the stop list is hidden, scrolling and the pins are the way.
- **"Back to the start" jumps straight to the top** of the page instead of flying back
  through every stop. It is now a link to `#story` (so it also works without script);
  `tour.js` jumps at once and hands focus to the headline.

### Contact

- SRCA's email, contact@solomonriseandcare.org, is the default of `global.footer.email`
  (no longer a placeholder), so the footer and Contact show it as a mailto: link.
- The two phone numbers are the default of `contact.details.body`, as tel: links, on the
  Contact page only. The block keeps its label, so staff can add the office address.
- **"Other" is gone from the form.** The form starts on Donor (`typeResolver`), and
  `FORM_TYPE_KEYS` (every kind but "other") is what the form offers and accepts. "Other"
  stays an `inquiry_types` row and a CRM relationship type: staff's "new record" form,
  older inquiries and records added by hand use it, and the CRM labels records from it.
- **A project list.** Every standard form has an optional "Which project is this
  about?" list of the public projects (`listPublicProjects`); "Help with this project"
  (`?project=`) picks the project for the visitor. It replaced the "About the project:"
  line, which only appeared when a visitor came from a project page.

### Our impact: a table of results

The three figure boxes became a **"Results so far" table** (Result, Number, As of), one
row per public result in `v_public_results`, each with its "How we count this" and, for
staff, its source link. The numbers are still counted from reviewed field entries, never
typed (§2.2). Staff choose which numbers appear and name them in Projects → Numbers, as
before, and now also order them there: **`metric_definitions.public_order`** ("Position
on Our impact", 0–999, lowest first). It is not part of how a number is counted, so
changing it never clears an approval. Every list of public figures (Home, Our work)
follows the same order. The joined dark band under Our impact's banner went with the
boxes.

### Get involved and Donate

- **The menu** under Get involved is Get involved, Donate (no menu of its own) and the
  University project board.
- **Removed pages:** the three Donate paths (Individuals, Businesses, Nonprofits),
  Nonprofits (partnering) and the public Project board, with their routes, templates,
  CMS blocks, banner photos, script (`board.js`) and styles. Their addresses now answer
  404. The project card's words, which the Our work pages and project pages still use,
  moved from `project_board.*` to `project_card.*` (`projectCards.js`). Accessibility's
  "known limitations" now points to Our impact's project list instead of the board.
- **Get involved is the shared form** in its new **'open' mode**: every kind of inquiry
  is laid out as a button and none is chosen, so the visitor picks the one that
  describes them. It replaced the "Ways to get involved" cards and their heading.
- **Donate is one form in three steps** (the form's **'donate' mode**): (1) sponsor a
  project featured on the home map, or "Where it's needed most"; (2) one or more of the
  ways to give, as buttons (the same `donate.ways.items` list as before); (3) the
  donor's details. "Why give" and the path cards went; the "no payments" note and the
  optional "Give online" button stay above the form. Areas of work and type of support
  are not asked on Donate: the project gives the area (`inquiry_pillars`), and the ways
  to give are stored as the labels the donor saw in **`inquiries.ways_to_give`**
  (shown in the CRM, the inquiries CSV and the Data screen). The intake therefore
  accepts an inquiry with no areas or support; the standard form still requires both.
  The step numbers are drawn by CSS counters, so they follow the steps.

### University project board: submissions of finished work

The team asked for open problems that teams answer with **an application when the
problem has funding, and a submission of their finished work when it has none**. Phase
7's University board (sections 36 to 41) already handles problems and applications;
submissions are added to it rather than built beside it:

- **A problem's funding decides what it takes** (`portal.problemKind`): an amount above
  0 takes applications; none, or 0, takes submissions. The board card says "Submit a
  project" and "No funding: teams submit their finished work", and the problem's page
  shows the submission form with its own heading, labels and send button.
- **A submission is an `applications` row with `kind = 'submission'`.** It has no team
  size, amount or dates (those columns became nullable, with checks per kind), may have
  a `work_link`, and its PDF is optional; it must show the work by a link, a PDF or
  both. Everything else is the application's path: CRM matching, the private portal
  link, its own confirmation email (`submission_confirmation`), scoring, decisions and
  the admin screens, which mark it **Submission** and show the link instead of the
  amount and dates.
- **If staff change a problem's funding while a team fills in the form**, the service
  refuses the answer of the wrong kind (409 `problem_changed`) and the form asks the
  team to read the problem again.
- A separate "what we are looking for" field was not added: the problem's details hold
  it.

## 46. SRCA's own text and photos from its content pack (team decision)

SRCA sent its Company Profile, Founders Bio and photos on 2026-12-01
(`team-inputs/client-materials`, outside the repository). The team decided the same day
how they reach the site:

- **Text: new CMS versions, never seed changes.** `scripts/load-client-content.mjs`
  (`npm run content:client`) publishes SRCA's words, kept in
  `scripts/client-content/content.js` (verbatim, except About's mission and history,
  which §48 edited for one voice; the team size, the spec's sentence with the deck's
  110 by team decision; and the team's own phone list in Contact), through
  `approvals-website.js` `saveBlock` → `publishChanges`, the owner's own path with its
  §8.7 guardrails. Each block gets a new version (history and Restore work as for any
  edit) and the audit rows carry the actor label `command line (client content)`.
  `db/seed.sql` keeps the §8.8 placeholders.
  - To support that: `audit.js` `scriptRequest(label)` is a stand-in request whose label
    `audit()` records; `media.js` accepts it as an uploader-less actor and exports
    `uploadFieldsSchema` so the loader checks `photos.json` fields before writing;
    `publishChanges` and `addItem` take the caller's transaction, so the drafts, any
    list items it adds and the publish commit together. On that transaction
    `publishChanges` also reads the approval setting and the known pages
    (`getSetting(key, { trx })`, `knownPaths(conn)`), so it never waits for a second
    pooled connection (`DB_POOL_MAX=1` works). `addItem` / `cms.addListItem` take a
    change note. A version with no author and a change note other than "Starting text"
    shows as "The system" in See earlier versions, so every loaded block (and any list
    item the loader adds) says where it came from.
- **Blocks:** `about.mission.body`, `about.history.body`, `about.legal.body`,
  `accountability.governance.body`, `contact.details.body`,
  `our_work.education.goals.body`, `our_work.basic_needs.goals.body`, and
  `about.team.size` (below). The list `about.board.members` gets no one: it first
  received Corey Lindley and Janis Lindley (Co-founder, no photo), but since §48 the
  founders have their own section on About and `BOARD.items` is empty.
- **Where the content did not fit as given:**
  - About → Our mission is replaced, not extended (the team confirmed this). It first
    held SRCA's vision, mission, values and closing line; since §48 it is SRCA's vision
    as one lead sentence, and what SRCA does and its values have their own blocks
    (`about.mission.work_body`, `about.mission.values_body`). The spec's mission
    sentence stays as Home's hero line. The spec's job-creation sentence that followed
    it on About (`SEED.jobCreation`) is no longer shown: the team wants page
    introductions empty, and Job creation's page is filled with SRCA's real projects by
    the team's projects loader. Restore on About brings the sentence back if wanted.
  - Our history gives the founding year from the spec ("… established in 2025.", the
    first sentence of `SEED.mission`), as CLIENT_CONTENT §3 asks. It first did so with
    the spec's own sentence, then SRCA's founding paragraph and "Our founders" as SRCA
    wrote them; since §48 the year opens SRCA's founding story, edited for one voice
    ("Corey and Janis Lindley founded SRCA in 2025, …"), and the founders' bios are on
    their own cards. Without it, About's visible text would no longer give the year once
    the mission is replaced. `content.js` reads the year from `src/content/pages/_page.js`
    rather than retyping it, and the history's version carries its own change note, so
    history never calls the year SRCA's words.
  - The email is not set: the team's website changes (§45) chose
    contact@solomonriseandcare.org as `global.footer.email`, so the loader leaves it (SRCA's
    profile gives a Gmail address). `contact.details.body` adds SRCA's office and postal
    addresses above the team's phone list, which it keeps as the team wrote it.
  - No page introduction is published. The team asked for every page's introduction
    under its heading to stay empty (e40c5a9), so CLIENT_CONTENT §8's programme
    descriptions are not used as introductions (an earlier draft of this loader did);
    About lists the programme areas instead (in SRCA's mission at first, under What we do
    since §48). The goals blocks hold SRCA's "Future Planning" goal alone.
  - Job creation: the profile does not cover it, so its goals stay a placeholder.
- **Held back until SRCA confirms** (listed in `content.js` `HELD_BACK`; the loader
  refuses a text containing their marker phrases): the beneficiaries statement, the
  Church as a listed partner or its logo, the acknowledgements naming the Church, the
  P-13 funds line, "Partnering with local Church leaders…", and any figures. "Where the
  money goes" stays a placeholder.
- **Photos: SRCA's consent was confirmed through the team, not per person.** SRCA
  consented to the website using its photos that show people, children included; the
  team confirmed this on 2026-12-01. There are no per-person consent records (spec §2.5
  asks for one per person shown), and none are entered up front, because PHOTOS.md
  forbids entering a consent SRCA hasn't confirmed person by person. The 28 photos marked
  for the website go into the library as `site_image`, `review_status = 'approved'`,
  with SRCA's alt text, caption, credit "Solomon Rise & Care Association" and
  `people_in_photo` from `photos.json`; `v_media_public_usable` accepts a website image
  with no refusing consent linked, so they are usable at once. Skipped, without being
  read: the 13 marked not for the website (children's play photos, the founders' group
  photos, the two internal snapshots and the duplicate) and `42-founders-portrait`
  (About uses the founders' own photos, committed in `public/img/about`, §48). Only the
  files the loader reads travel to AWS (`--list-files`, infra/README.md (j2)).
- **What that means for a withdrawal.** The app's immediate take-down (§9.9) works on a
  consent record, so staff create one at the time of the request. When a person shown,
  or SRCA for them, asks for a photo to come down: in People & consent, **Add a consent
  record** for that person (how they agreed: "Another way", `method = 'other'`, because
  consent was given through SRCA; dated 2026-12-01; a child's as given by a parent or guardian), **Link
  photos** to the website image, then **Record a withdrawal** with the date and a reason
  that says who asked. That records the consent SRCA did confirm, and its withdrawal,
  in the same place as every other. The withdrawal keeps the image internal (`hideWithConsent`), and every
  page, pin and image block showing it switches to its fallback in the same transaction
  (`fallBackFromMedia`). Deleting it from Photos & files afterwards is optional (and is
  refused while a page still uses it). Copies a browser or a proxy already fetched can
  stay cached for up to 5 minutes (`/media` answers `public, max-age=300`). The loader
  matches photos by SHA-256, deleted ones included, and never loads a deleted photo
  again; a withdrawn one stays in the library, kept internal, so it is never added
  twice either. If SRCA later supplies per-person consents, linking them to a photo in
  People & consent covers it from then on.
- **Running it again** changes nothing already in place, and only ever publishes over
  text nobody has edited: the code's starting text or the loader's own earlier text (no
  author and a loader change note). Text someone published since, including a Restore
  of the earlier version, is left alone and reported as "edited" (exit status 1);
  `--overwrite-edits` replaces it when that is really wanted. A block with unpublished
  changes in the editor is never touched, even with `--overwrite-edits`. `--photos-only`
  loads photos without looking at the text. The text and the list are written in one
  transaction that locks the planned blocks and checks they have not changed since the
  plan; an editor's save in between stops the run with nothing written.
- **Team size (added 2026-12-01).** The team chose the deck's staff count over the spec's
  "about 115": the loader also publishes `about.team.size` = "About 110 people work with
  SRCA." (its own change note says so), so About agrees with the 110 local employees on
  Local building crews (§47). The registry default stays the spec's sentence (with the
  full stop §48 added); Restore brings it back.

## 47. SRCA's real programmes and figures replace the example data (user decision, 2026-12-01)

The user asked for SRCA's real programmes on the site in place of the example
projects, with no "Example" badges and no "needs SRCA content" placeholders left, using
SRCA's materials or the team's best guess. This overrides TEAM_INPUTS §3b for the
programme figures: the user confirmed on 2026-12-01 that the deck's figures go public
now, rather than waiting for SRCA's approval.

- **Loader:** `node scripts/load-srca-projects.mjs` (dry run by default; `--apply`,
  `--as EMAIL`, `--content-dir DIR`). Every word and number is in
  `scripts/srca-projects/data.js`, with its source. Run it after the client-content
  loader (§46), so the projects can use SRCA's photos as covers. Running it again changes
  nothing, and a later run adds covers once photos arrive.
- **Example data** is turned off ("Show example data"), not deleted: every example
  project, pin, story, entry and figure leaves the site and comes back if the setting is
  turned on.
- **Programmes (8):**
  - Active: school fees, WASH stations, safe home repairs, food support for widows and
    single mothers, local building crews.
  - Completed: microloans.
  - Planned: the café and shave ice pilot, and the farming pilot.
  - Wording is SRCA's own description. Church affiliation, funding sources, partner
    names, the café's location options and the possible HER Project are left out
    (TEAM_INPUTS §3b).
  - Active programmes get their check-in plan from today on, so nothing starts overdue.
- **Best guesses:** start dates (June 2025, the year SRCA was established; February
  2027 for the pilots), area-level map points spread within Honiara, and goal wording.
  Food support uses the "Basic needs: shelter" focus area, because the deck groups it
  under clean water and shelter.
- **Figures** are one approved baseline entry per programme, dated 2026-11-30. Each
  entry's note and review comment name the source: "SR&C program data, November 2026".
  "Where does this number come from?" therefore finds it, and staff can correct or
  withdraw it like any entry. The figures are:
  - people served: 977 + 450 + 65 = 1,492;
  - WASH stations: 105;
  - local employees: 110;
  - microloans: 600.

  Each number's meaning and counting rule is written out (people served says a person
  helped by two programmes may be counted in both). People served, WASH stations,
  employees and microloans are approved for the site, in that order on Our impact. The
  other seed numbers get definitions but stay off the site.
- **Text** the client-content loader leaves open: Where the money goes (no amounts),
  the sentence shown while no contact people are listed, and Job creation's goals (a job
  first, then a business; the two pilots).
- **Empty sections:** Stories (Our impact, Our work) and a project's Results are left
  out until they have content. The site editor still shows them, so their empty-state
  text stays editable. The reports and businesses empty-state sentences now say what
  SRCA does (monthly donor reports, the two planned businesses) instead of "will be
  published here".

## 48. About: one consistent page with the founders' own section (user decision, 2026-12-01)

The user asked on 2026-12-01 for About to read as one page in one voice, with the
founders shown in a section of their own. This changes what §46 publishes on About and
puts in the board list, and sets aside the spec's empty-state sentence for two About
sections.

- **One voice, in US spelling.** About's mission and history are SRCA's words edited
  rather than quoted, in the same voice as the rest of the page: US spelling (Our values
  says "gospel-centered" where SRCA wrote "centred"), the full name once and then
  "SRCA", parallel sentences, full stops. The mission (`about.mission.body`) is SRCA's
  vision as one lead sentence; the history (`about.history.body`) tells the founding
  story, with the spec's founding year (§46), without repeating the mission. Both are in
  `scripts/client-content/content.js`, and their change notes (`ABOUT_NOTE`,
  `HISTORY_NOTE`) say "edited for one consistent voice", so See earlier versions never
  presents them as SRCA's exact words. The loader's other text (Legal status,
  Governance, Contact, the goals) is still SRCA's as written. SRCA's originals stay in
  `team-inputs/client-materials/CLIENT_CONTENT.md`.
- **New blocks** (`src/content/pages/about.js`). They are registry defaults, so every
  database gets them when the app next starts, and none is a placeholder:
  - What we do and Our values, as `h3` subsections under Our mission:
    `about.mission.work_heading` / `work_body` (education, clean water, safe homes,
    humanitarian aid and jobs, one parallel sentence each) and
    `about.mission.values_heading` / `values_body` (the five core values and SRCA's
    closing line), in the same edited voice. Formatted text can't hold headings, so they
    are blocks of their own rather than bold labels inside the mission.
  - `about.history.photo`: a photo of Corey and Janis beside Our history.
    The user kept this small portrait (2026-12-01): the larger photos of the couple in the
    team materials are group shots, mostly of other people, at the 220 px circle.
  - Our founders: `about.founders.heading` and, for each of Corey and Janis,
    `about.founders.{corey,janis}.photo`, `.name`, `.role` ("Co-founder") and `.bio`
    (SRCA's Founders Bio, in full sentences).
  - Organization details (first built as "At a glance", renamed in §49):
    `about.facts.heading`, `about.facts.location_label` ("Based in") and
    `about.facts.location` ("Honiara, Solomon Islands"). One list holds the team size
    and the location; `about.team.heading` is its term rather than a section heading.
    Legal status was in this list too until §49 moved it to Accountability.
- **The founders' cards and photos are registry defaults; the images are committed in
  `public/img/about`** (`corey-and-janis.jpg`, `corey-lindley.jpg`,
  `janis-lindley.jpg`, supplied by the user; SRCA consented to the website using its
  photos, §46). They are files that come with the site, not media rows: they are not in
  Photos & files, and no consent record can link to them, so People & consent can't take
  them down. In Edit pages the owner can replace each with a library photo (Replace
  image, Upload new) and bring the committed one back (Use the original illustration).
  The space can't be left empty: an image block with no photo shows its default.
  `42-founders-portrait.jpg`, the low-resolution crop in the content pack, stays in
  `PHOTOS_NEVER_LOADED`.
- **`BOARD.items` is empty.** The loader adds no one to `about.board.members`; the
  founders are on their own cards. The list stays for board and leadership members SRCA
  names later, and the loader's plan says "none, the founders are on About › Our
  founders" instead of listing anyone.
- **Board and leadership, and Current partners, are hidden while empty.** Spec §8.8
  asks that "the partners list and the documents list start empty, each with an
  empty-state sentence" (§6.3 says the same of Current partners) and lists board and
  leadership as a placeholder. For these two About sections the page instead leaves the
  section out for visitors until it has an entry, and shows it with its sentence in the
  site editor (`cms.mode === 'edit'`), so the words stay editable: the same rule as
  §47's empty sections. Documents on Accountability keep their empty-state sentence.
- **`about.board.empty` no longer counts as a placeholder.** Visitors never see it, so
  it should not appear in admin Home's "Needs content" list. Its default became "SRCA's
  founders lead its work with a local team in Honiara." (seen only in the editor). A
  database where nobody edited it follows on its next start (`refreshUntouched`). A new
  database now has 8 sections needing content, the figure §8.8's example gives.
- **Team size ends with a full stop**, so it reads as a sentence (the location, "Honiara, Solomon Islands", is a place name, not a
  sentence): the default is "About 115 people work with SRCA." and the loader publishes
  "About 110 people work with SRCA." (§46).
- **Trade-off: the founder cards are fixed in code.** `about.ejs` draws a card for
  `corey` and `janis`, and `about.js` declares their blocks. The owner can edit each
  card's name, role and bio and replace its photo, but can't remove a founder or add one
  without a developer. If SRCA needs that, the follow-up is a CMS list (like
  `about.board.members`) with `defaultItems` for the two founders. Two things to solve
  then: a list item's image field has no default picture (`declarationFor` gives it an
  empty image), so the photos would go into Photos & files (or the field would need a
  default); and `defaultItems` are only added when a list is first created, so it needs
  a new list key, with any edits made to the `about.founders.*` blocks moved across.
- Tests: `tests/api/public-pages.test.js` (the About layout and its heading order, the
  committed image files, Board and leadership hidden while empty and shown once it has
  a member, the partners section hidden while empty) and
  `tests/api/client-content.test.js` (the edited text, the empty board list, the
  founding year in Our history on the page).

## 49. Public site consistency pass, footer, Our businesses and sign-in (user requests, 2026-12-01)

The user asked for these changes on 2026-12-01, one at a time, after §48.

- **One voice across the public pages.** US spelling ("programs", "color",
  "Canceled"), curly quotes and apostrophes, Oxford commas and full sentences in every
  goal and governance item. The loaders' text (`scripts/client-content/content.js`,
  `scripts/srca-projects/data.js`) follows the same rules, so a second `--apply`
  republishes over the loaders' own earlier text (untouched: no author and a loader
  change note), never over text a person published.
- **Label lists.** Wherever a list gives each item a bold label (What we do, Our values,
  Governance, Contact, the footer details), every item has one and the label sits on
  its own line (`.label-list`). The closing line of Our values ("Together, we rise…")
  moved out of the list into Our mission as its second paragraph.
- **Legal status moves to Accountability**, as its first section. The blocks keep their
  keys (`about.legal.heading`, `about.legal.body`) so nothing published is lost; their
  registry page is now Accountability. About's "At a glance" is renamed
  **Organization details** and holds the team size and where SRCA is based.
- **The Our businesses list page is retired.** `/our-businesses` answers 302 to
  `/about/impact#our-work`, so old links still land on the projects. It is a 302, not a
  301, because browsers keep a 301 for good and the list may come back when SRCA's
  businesses open. Each business's
  own page (`/our-businesses/:slug`) stays, linked from its project. The list's view is
  gone; its registry blocks stay so its words are not lost. Approvals' page order drops
  "Our businesses". The shared page finder (`tests/e2e/helpers/site-pages.js`) skips
  301, 302, 307 and 308 answers: a redirect is not a page, and where it points is checked in its
  own right.
- **Footer.** The Our work, Our businesses and University project board links left the
  footer. The project board is still in the Get involved menu, and the Our work pages
  still answer though nothing links to them. The footer now shows SRCA's contact details
  from `contact.details.body` (office, mailing address and phones) and the email from
  `global.footer.email`, so they are edited in one place for Contact and the footer.
  The unused footer labels stay in the registry, except `global.footer.email_label`
  ("Email:"), which nothing had used since the email moved into the details list; it
  left the registry.
- **Reports and documents:** "contact us" in the empty-state sentence is a link to
  `/contact`. The sentence and its link are one formatted-text block,
  `accountability.documents.empty_note`, so they are edited together; it replaced a
  text block followed by a link block (`accountability.documents.empty` and
  `.contact_link`), where rewording the sentence to end in "contact us" would have
  repeated the link.
- **Project cards and project pages show the project's tags** as pills, in place of the
  focus area.
- **Home:** the button at the end of the map tour reads "See all projects". "Scroll to
  explore" stays visible through the whole tour, and on a phone it sits just above the
  card.
- **Contact's form is a plain message form** ("it should not be the same form as used
  for the donation page. it should be much much simpler and not ask anything about
  money"). A fourth form mode, `contact`, asks only name, email, an optional phone,
  country (the inquiry needs one), the message and consent: no kind of inquiry,
  organization or role, areas, type of support, giving range, project or newsletter. It
  is filed under the CRM's "Other" inquiry type, which stays off the other forms'
  choices; the server forces that type and drops anything else posted, so a crafted
  post can't add a giving range. A project's "Help with this project" now opens Get
  involved with the project chosen (`/get-involved?project=…`), since Contact no longer
  asks which project.
- **Get involved's kinds of inquiry are a drop-down** (`select#inq-type`, first line
  `forms.inquiry.choose_type` "Choose one"), like the country list, in place of the row
  of buttons; none is chosen until the visitor picks one, and `?type=` still picks one.
- **"Donor" reads "Individual donor"**, beside "Funder" (an organization that funds).
  It is a reference row (`inquiry_types.label`, key `donor` unchanged), so `db/seed.sql`
  seeds the new label and `db/migrations/2026-12-01-individual-donor-label.sql` changes
  it in production, only while it still says "Donor". The CRM's relationship-type label
  (`src/admin/tables.js`) matches.
- **Donate left the Get involved menu** as redundant with Get involved, whose form
  offers "Individual donor". The Donate page still answers at `/get-involved/donate`;
  nothing links to it.
- **The University project board has no inquiry form.** Universities reach SRCA through
  Get involved ("University" is one of the kinds) or Contact. The board's application
  form for open problems is unchanged. The `universities.form.*` blocks stay in the
  registry, unused.
- **Organization details shows SRCA's contact details** (About), in Our mission's two
  columns: Our team (`h3`) and its sentence, then Contact details (`h3`,
  `contact.details.heading`) as the same labelled list as on Contact (a first try with a
  white card per item didn't fit the page). They are Contact's `contact.details.body`
  and the footer's `global.footer.email`, so they are written once. "Based in"
  (`about.facts.location*`) left the page; its blocks stay in the registry, unused.
- **Get involved opens with a short introduction** (`get_involved.form.intro`,
  formatted text): the ways to get involved and what to do, so the form doesn't start
  abruptly. Emptying it starts the page with the form.
- **"WASH" is written "wash"** ("Wash" at the start of a title or sentence) across the
  site's own text: About's What we do, Home's and Our impact's figure label, and the
  projects loader's programs, numbers, map cards and text (user request, 2026-12-01).
  The metric's key stays `wash_stations_built`. One photo's description and caption
  ("A completed WASH station") came from the team's photos.json, which never enters
  git, so the correction is `PHOTO_TEXT` in `scripts/client-content/content.js`: the
  client-content loader uses it in place of photos.json's words, and corrects a photo
  already in the library while it still shows photos.json's own words ("reword"),
  never words staff changed in Photos & files.
- **The projects loader now brings its own earlier words up to date**
  (`scripts/load-srca-projects.mjs`): an existing program's summary, goals and map card
  while their live version is the loader's (its change note) with no draft on top; its
  name and area while they still hold a value an earlier `data.js` loaded (`EARLIER`);
  and a number it created while that number still has only its untouched first version.
  Anything a person changed is reported "kept (edited)" and left alone. Before this, a
  rerun never changed an existing program, so wording fixes in `data.js` didn't reach
  production.
- **Home's map shows every project.** Each published project with a location that is
  not a tour stop is a small red dot (`#project-dots`, from homeData: name and point
  only), under the numbered pins, with its name on hover; only featured projects are
  numbered, carded and flown to. The dots are decoration for screen readers, who have
  Our impact's list. SRCA's projects are all in Honiara, so the dots sit close together.
- **The tour cards' previous and next arrows are back** (`home.tour.previous`, `.next`,
  `.finish`), reversing §45's removal at the user's request; focus follows the arrow to
  the next card as before.
- **Each featured card has "Help with this project"** (`project.help.label`, the
  project page's button) beside "See project", linking to `/get-involved?project=…`.
- **"Help with this project" also ticks the project's area of interest** on Get
  involved (from `?project=`), unless the form was sent back for fixing.
- **Donate's project choices are in alphabetical order**, like the forms' project list.
- **A project's page is a dashboard** (user request, 2026-12-01: "way too much going
  on"). Under the hero (name, summary, the project's tags and "Help with this project";
  no status or "Featured on the map" badge and no area pill) one section holds a photo
  slider (scroll snapping without JavaScript; `public/js/site/photo-slider.js` adds the
  arrows and "{n} of {total}", with the full-size file in a srcset), a Results card with
  the project's key numbers ("As of" and "How we count this" kept, §2.2), the Progress
  card and a Location card with the static map. Two columns on wide screens, one on
  phones. The goals, the check-in plan in words, recent check-ins, stories and the
  business section are no longer shown, so the route no longer loads them; §6.3 asked
  for the plan and recent check-ins, and the user's decision replaces that. Their
  blocks stay in the registry, unused. A business page is now reached from its map card,
  so the crawls take a sample (content-coverage) or start there (a11y).
- **The dashboard's later changes** (user requests, 2026-12-01):
  - "How we count this" left every public figure (the project dashboard and the Our
    work figures), and the "Next check-in due" line left the project page and the
    project cards: the next check-in date is not published. The project dashboard also
    drops each number's "As of" date and the "Last approved update" line (§2.2 asked
    for a date on every number; the user's decision replaces that on project pages,
    and the field updates below carry their own dates). The map's extra dots take the
    numbered pins' coral and dark ring. The definitions stay in
    Projects → Numbers for staff.
  - The photo arrows sit on either side of the photo, with "{n} of {total}" above it.
  - Every project lines up the same way: the photo fills a frame sized by the cards
    beside it (it never sets the height itself), the last card takes any spare height,
    and a project with no photos puts its map in the photos' place.
  - **Field updates** at the foot of a project's page: a row of cards that scrolls
    sideways (arrows move it a screen at a time), one per approved field entry, newest
    first (up to 24): its date, its kind (Site visit, People served, Business numbers),
    the numbers it recorded for published figures and its first usable photo. Story
    entries are left out, and so is the field worker's note, which nobody reviews for
    the public and which can name people (`loadUpdates` in `src/routes/public.js`).
- **Sign-in screens** (the bare layout): the brand's own logo and names above a white
  card with an accent stripe, on the deep brand background. They are the top bar's CMS
  blocks (`global.brand.logo`, `.short_name`, `.full_name`), rendered by
  `layouts/bare.ejs` and shown only on the sign-in screens (`body.bare:has(.auth)`),
  so a new logo or name in Website → Brand reaches them too (§8.1). (A first version
  drew a fixed logo file as a CSS background.)
- **"Show password"** (user request, 2026-12-01): a checkbox under the password box on
  sign-in, and under both boxes when accepting an invite, shows what is typed
  (`auth.show_password`, `public/js/site/show-password.js`). It is hidden without
  JavaScript, turns off phones' auto-capitalisation for the shown text, and puts the
  boxes back to passwords before the form is sent.
- Tests: `tests/api/public-pages.test.js` (Organization details in the About outline,
  legal status first on Accountability, the contact link, the 302, Contact's plain
  form), `tests/api/forms.test.js` (a Contact message is filed as "Other" with nothing
  about money kept),
  `tests/api/pages.test.js` (footer links, the stylesheet's files),
  `tests/api/client-content.test.js` (legal status on Accountability) and the page lists
  in `page-banners`, `content-coverage`, `a11y-public` and `foundation`.
- **Review fixes before the 2026-12-01 deploy.** Four things from the review of this pass
  were fixed before it went to the preview:
  - The business pages' registry page is named `Business pages`, matching Approvals' page
    order, so they are back in Website → Edit pages. A test checks that every named page
    in the order exists in the registry.
  - "Scroll to explore" carries the same dark text halo as the tour's HUD, because it now
    stays over the map (bare text over land was about 2.9:1).
  - Governance, Contact and the two goals blocks are the team's arrangement or wording,
    so the loader publishes them with their own change notes (`EDITED_NOTE`,
    `GOALS_NOTE`) instead of "SRCA's own words".
  - `/our-businesses` answers 302 rather than 301, as described above.
  The "Draft for SRCA review" notices on Privacy and Accessibility stay; the user never
  asked to remove them, and SRCA has not reviewed either text.

## 50. Performance: what "main content visible" means, and the phase 9 changes (phase 9)

Sections 45 to 49 were written on `main` while phase 9 was built on its own branch, so
the phase 9 sections start at 50 and kept their numbers when the branches were merged.

§16 asks for the "main content visible within 5 s" on DevTools' "3G" preset with a 4×
CPU slowdown, without saying which paint that is. The measurements are in
`docs/PERFORMANCE.md`; the tools are `scripts/perf-3g.mjs`, `scripts/perf-all.mjs` and
`scripts/h2-front.mjs`.

- **Main content is the page's heading and its introduction.** It is measured as the
  first contentful paint, or as the largest contentful paint when the largest paint is
  text. All of a page's text paints at once (the web fonts swap in later,
  `font-display: swap`), so the first paint is when the heading and introduction
  appear. The banner photo behind an inner page's heading is decoration (`aria-hidden`,
  under a dark wash) and may arrive after 5 s; its time is reported as LCP beside the
  first paint so it is not lost.
- **The budget is judged locally over HTTP/2, with at least 250 ms to spare.** The
  load balancer serves browsers over HTTP/2, and Chrome orders requests differently
  over HTTP/1.1, so the local runs go through `scripts/h2-front.mjs` (TLS with a
  certificate made in memory at start-up, forwarding to the app). A run against the
  deployed site counts the real round trip from the measuring machine to Sydney (about
  165 ms) as well as the preset's 2,000 ms on every request, so it measures the
  distance to the measuring machine too; it is recorded beside the local figures, not
  used as the pass mark. The margin is there because a busy measuring machine moves
  the results by a few hundred milliseconds (`docs/PERFORMANCE.md`, "Machine load
  matters"); `perf-all` prints the load with each page.
- **Banner photos load lazily, without `fetchpriority="high"`.** Chrome's network
  emulation shares the link evenly between open requests whatever their priority, so
  an eager 120–250 kB photo took most of the link from `site.css`. A lazy photo is
  requested once the CSS has arrived, so the heading paints first on the dark banner.
- **WebP copies of the starting banner photos** (640, 960 and 1400 px at quality 0.6,
  made by `scripts/make-hero-variants.mjs` with Chromium's canvas, so no new package),
  offered through `<picture>` with the JPEG as the fallback. In the visual editor
  `cms.img` keeps a plain `<img>`, because the editor's live preview swaps its `src`.
- **No page preloads the body font.** The preload shared the first window with the
  CSS; it is opt-in now (`preloadFont: true`) and no page asks for it.
- **Home loads the tour from `public/js/map/boot.js`,** which runs once the CSS is in,
  adds `modulepreload` for `tour.js`'s five imports and imports `tour.js`. The title
  paints about 0.2 s sooner and the canvas map about 0.5 s later, still before Lenis
  and MapLibre (§16's two stages). Two other variants were measured and not kept
  (`docs/PERFORMANCE.md`, "Home: what was tried").
- **Public pages link `/brand.css?v=<hash of the stylesheet>`** (`cms.brandCssHref()`),
  and that exact address is cached for a year; any other `?v=` and the plain address
  keep `max-age=60`, so an old accent colour is never pinned for a year under a new
  address. `accentFor` and `brandCss` moved into `src/services/cms.js` for this;
  `src/routes/site/brand-css.js` re-exports them. The sign-in pages and the pin editor
  still link the plain address. The banner photos get `?v=` through `asset()` as well.
- **A regression guard without a browser,** `tests/api/budgets.test.js`: the compressed
  bytes of each public page's first load (at most 1 MB), the field app's precached
  shell (at most 250 KB), the image rules and the caching rules.
- **Not done, and why:** inlining the critical CSS (it would change the CSP, §15, and
  the budgets are met without it); loading `forms.js` after the first paint on the
  pages with the inquiry form, which are the slowest (listed under "Still open" in
  `docs/PERFORMANCE.md`).

## 51. Activity history (§9.12) (phase 9)

`/admin/activity` (`src/routes/admin/activity.js`, `src/services/activity.js`,
`src/services/activity-labels.js`).

- **Admins only** (`audit.view`, §4). It is read-only: the routes are GETs, any other
  method gets a 404, and the database refuses UPDATE and DELETE on `audit_log` anyway
  (§15). There is no download; the Data screen's `audit_log` table stays read-only too.
- **Filters as a plain GET form** (works without JavaScript): who, what happened (one
  action, or "Anything in" one of 11 areas), the kind of item and its number, and From
  and To as whole days in the staff time zone. An area is a list of exact action names,
  never a `LIKE`, so each filter is served by its `ix_audit_log_*` index; a test checks
  this with `EXPLAIN`. A bad value answers 400 with a message beside the field.
- **Newest first, 50 to a page,** ordered by time and then id, so two rows written in
  the same instant keep their order across pages.
- **The entry page shows a Before / After table in words, never the stored JSON**
  (§2.9): Data screen columns use the labels and choices from `src/admin/tables.js`,
  staff account numbers show the person's name, `[redacted]` shows as "hidden", long
  text is shortened, and `ip_hash` is never read. A list of changed columns ("Fields
  changed") shows each column's own label.
- **Every action the code writes has a plain label.** A test scans `src/` and
  `scripts/` for action names and fails on one without a label, or on a label for an
  action no longer written. An action from an older version shows as "Other change"
  with its stored name in small print, so old rows never break the page.
- **Admin Home shows the 8 newest entries** ("Recent activity") to admins, with "See
  all activity". The Data screen's table is labelled "Activity history (stored
  entries)", and each row links to its entry on this screen.

## 52. Accessibility checks: target sizes, focus and the field app (phase 9)

The results are in `docs/ACCESSIBILITY.md`; the checks are in
`tests/e2e/helpers/axe.js`.

- **Every axe finding is recorded, not only serious and critical ones.** §22 fails a
  build on serious or critical violations only; moderate and minor findings are
  attached to the test as `axe-minor.json` without failing it, so they can be seen. On
  2026-12-01 there were none at any impact.
- **Target size: 24×24 px on public and admin pages** (WCAG 2.5.8), with the three
  exceptions a script can decide: a link inside a line of text, a checkbox or radio
  counted with its label, and the spacing rule (a 24 px circle that touches no other
  target). **The field app and the sign-in pages on a phone need 48×48 px** (§10.12),
  with only the label exception.
- **Focus checks are scripted.** Each Tab stop's outline or box-shadow must differ
  from the same element unfocused (2.4.7), and no stop may be wholly covered or off
  screen (2.4.11), checked with Tab and Shift+Tab on public pages.
- **Fixes made at the source:** date boxes show a ring while their calendar button has
  focus (`:focus-within`, because Chromium drops `:focus-visible` there); the admin
  map's pins outside the view are hidden, and only the selected pin is a keyboard and
  screen-reader control, with the list beside the map as the way to open a pin
  (overlapping pins on a phone failed axe's target-size rule); the admin sets
  `scroll-padding-bottom` while a message shows, so the message never covers the
  focused control; the field app's "Sign in to send your saved posts" link is 48 px
  tall; the sign-in pages start with the "Skip to main content" link, as every other
  page does.
- **The field app's drawn screens are checked for contrast from a saved copy**
  (`tests/api/contrast-field-screens.html`, captured from the running app); the test
  fails if a class in it no longer exists in the field app's code or CSS.
- **No screen reader was used.** The checks test the markup screen readers rely on,
  not the speech. `docs/ACCESSIBILITY.md` lists this as a known limitation.

## 53. Database grants and the security documents (phase 9)

- **Every view is made read-only for `srca_app` by a loop over the catalog** in
  `db/schema.sql`, not by a list of names. The list had missed `v_pillar_metric_entries`
  and `v_pillar_results` when they were added, so `srca_app` held INSERT, UPDATE and
  DELETE on them. Neither view can be written through, so this opened nothing, but it
  broke the rule that views are outputs. A database built before the fix (the
  production database) still has the two grants. They are revoked by a migration,
  `db/migrations/2026-12-01-p9-view-grants.sql` (the same loop, applied once with
  `db-init --migrate`), rather than by hand, so the change is recorded in
  `schema_migrations` like the other two 2026-12-01 migrations; `docs/RUNBOOK.md`'s
  launch checklist points to it.
- **`srca_app` keeps its sequence grant** although identity columns take their next
  value without it (tested); it is documented in `docs/DB_ROLES.md` rather than
  removed (it lets the app call `nextval()`, which can only skip ids). The three
  trigger functions keep PostgreSQL's default EXECUTE for PUBLIC; PostgreSQL refuses
  to call a trigger function outside a trigger.
- **`docs/DB_ROLES.md` is checked by a test** (`tests/api/db-roles.test.js`) against a
  database built the way production is, reading tables, views and columns from the
  catalog, so a table or view added later is checked without editing the test.
- **`docs/THREAT_MODEL.md` covers all ten §15 threats,** each with its controls, the
  tests that are its evidence and the risk that remains, plus the AI note, field
  accounts without sign-in codes (§44), the `npm audit` results and the MapLibre
  advisory. **`docs/TRUST.md`** is the short summary §20 asks for.
- **Route inventory instead of a route list:** `tests/api/route-guards.test.js` walks
  the routers `src/app.js` mounts and checks every admin route's sign-in and role
  guard, every field route's session and header rule, and CSRF on every non-GET route,
  so a route added later is covered the day it is added.

## 54. Personal details stay out of the activity history (phase 9)

`audit_log` is append-only (§15), so anything written into it outlives a deletion that
`docs/PRIVACY_POLICY.md` promises. Phase 6 already kept a deleted CRM row's details out
of it; phase 9 extends that to edits and to other tables that hold people's details:

- **Changes to CRM records, contacts, inquiries and timeline notes** (from the CRM
  screens and the Data screen) record the name of every column that changed, but keep
  the values only of columns that say nothing about the person: states, flags, kinds,
  references to other rows and times (`AUDIT_VALUE_COLUMNS` in `src/services/crm.js`).
  A column added to those tables later is recorded by name only until someone lists it.
- **Deleting an `email_log` row** keeps only its id, template, status, related item and
  time (an early delete is most likely a "delete my data" request), and **deleting a
  university application** keeps only its ids, kind (application or submission, §45),
  status and project, as the portal's own entry for a submission already did
  (`DELETE_AUDIT_KEEPS` in `src/services/data.js`).
- **The Data screen's delete form says the reason is kept for good** and should not
  name the person.
- Entries written before this change keep what they hold.

## 55. CSV exports: formulas after a ";" or a line break (phase 9)

§9.4 asks the exports to neutralize spreadsheet formulas, and phase 6 put an apostrophe
before a cell that starts with `=`, `+`, `-`, `@`, a tab or a carriage return. In much of
Europe and Latin America, Excel opens a `.csv` with ";" as its list separator: it then
splits each line at every ";", a quote counts only at the start of one of those pieces,
and a line break inside a quoted message ends the row. So a visitor's
`Jane;=HYPERLINK(…)` would become a formula in a cell of its own, and quoting the field
would not stop that unless it was the first in the row. `neutralizeFormula`
(`src/services/csv.js`) now also puts the apostrophe after every ";" and every line
break that such a character follows. The cost is a visible apostrophe in those places,
for example before a bullet line that starts with "-".

## 56. Check-in plans: "Sent under the earlier plan" and the preview of a half-filled rule (phase 9)

- **The review shows "Sent under the earlier plan"** on a check-in an entry covers when
  that check-in now lacks something its plan asks for and its rule changed after the
  entry was saved on the phone (`keptUnderEarlierPlan` in `src/services/reports.js`).
  The field API already accepted such a post without the new requirements (§10.7);
  until now the review showed only the ✗. It is worked out from what is stored (the
  rule's `updated_at` and the entry's `device_created_at`), with no new column. It
  can't see a post saved after the edit on a phone that had not yet downloaded the new
  plan, which is why the sentence says "may".
- **A rule's `updated_at` now changes when only the numbers it asks for change.** The
  numbers live in their own table, so the row's trigger did not fire, and a post saved
  under the earlier numbers would have been refused for good.
- **The rule editor's preview answers a half-filled rule with 200** and
  `{ valid: false, message, fields }` instead of a 400. A new rule starts with an empty
  name, so "Give this check-in a name." is the normal state of the form, and the 400
  made the browser log a console error every time the form opened. A missing project
  or rule is still a 404.

## 57. Tests (phase 9)

- **Specs that change a shared setting put it back,** even after a failure
  (`pin-approval.spec.js` turns "Require approval before publishing" off again), so
  later specs see the seed's default.
- **Accounts made for one spec,** not the seed's shared ones, wherever a spec types a
  wrong password or code, or signs a person out, so no shared account is locked out
  and no other spec's phone outbox is touched (`a11y-staff*.spec.js`,
  `field-users.spec.js`).
- **The CRM spec's overdue inquiry is the demo seed's one,** because a new inquiry
  can't be 5 business days old within a test run (`crm.desktop.spec.js`).
- **The keyboard spec never sends the inquiry form,** because a full run shares the
  limit of 5 forms an hour per IP with the specs that do. Its error summary is checked
  by pressing Send on the empty form, which the page's script stops before anything is
  sent.
- **`pin-flow.spec.js` places its pin on Rennell Island,** away from the demo seed's
  pins and `pin-approval.spec.js`'s, so no two pins cover each other in the editor or
  on the tour (the target-size check would fail on them).
- **`tests/api/production.test.js` starts the real app with `NODE_ENV=production`** in
  a child process, because every other API test runs with `NODE_ENV=test`, where the
  session cookie is not Secure and HSTS is off.
- **Background Sync with the app closed is still not covered:** Chromium refuses it in
  the test's permission set. It needs the real-phone demo (§21.3).

## 58. Phase 9 merged with main's site changes (2026-12-01)

Main's site changes (§45 to §49) and phase 9 (§50 to §57) were built side by side and
merged on 2026-12-01. Main's choices decide what the site does and says; phase 9's
checks were adapted to them:

- **The keyboard walk starts at Donate too,** as the axe crawl does, because nothing
  links to it any more (§49). Checklist item 7's second disclosure is Donate's "Change"
  for the kind of inquiry, the Donate paths' questions having gone with them (§45).
- **§21.3 step 8 ("Donate → Individuals") is shown from Get involved:** the visitor
  picks "Individual donor" in the drop-down (`crm.desktop.spec.js`), since the Donate
  paths are gone and Donate left the menu.
- **The skip link keeps its lagoon ring on the sign-in screens,** whose background is
  now the deep brand colour (§49); the ink ring phase 9 gave the bare layout's skip link
  (§52) stays for any bare page without the sign-in card, which keeps the light
  background.
- **`entry.baseline`** (the projects loader's starting figures, §47) is labelled in
  Activity history, in the Field entries area. Deleting an application on the Data
  screen also keeps its kind (§45), as the portal's own entry does.
- **The performance times in `docs/PERFORMANCE.md` are phase 9's,** measured before the
  merge; the byte, image and caching budgets (`tests/api/budgets.test.js`) are checked
  on the merged site, which finds a business page through its project now that the Our
  businesses list redirects. The WebP copies of the five removed banners were deleted.

## 59. Admin navigation, Needs review, Activity history and the Website editor's structure (user request, 2026-12-01)

The admin's sidebar had fourteen entries. It now has seven everyday sections, with every
existing screen kept at its address and behind its guard. The full map of old to new
places is `docs/ADMIN_NAVIGATION.md`.

### Sections and section menus

- **Home, Needs review, People, Projects, Website, University board, Administration.**
  `src/routes/admin/areas.js` keeps one entry per area (address, capabilities, tip,
  guide heading) and adds `section`; `ADMIN_SECTIONS` lists each section's menu. A
  section appears when its person may open at least one screen in it, and its sidebar
  link opens the first one.
- **Section menu.** Each section with more than one screen for this person shows a row
  of links at the top of its screens (`partials/admin/section-menu.ejs`). It replaced
  the link row on the projects list and the "More website settings" list. Phones scroll
  it sideways.
- **Where things went:** CRM and consent records → People; Field entries and the map
  editor → Projects; Photos & files → Website; Team, Settings, Data, Activity history →
  Administration, with Data and Activity history under **Advanced tools**.
- **One map editor.** `/admin/map` is in both the Projects and Website menus;
  `?from=projects|website` sends its "Back to admin" there (default `/admin`, as before).
- **Administration** (`/admin/administration`) needs any one of team.manage,
  settings.manage, data.manage or audit.view (`requireAnyCan`); today all four are
  admin-only, so nothing changed about who sees what.

### Needs review (was Approvals)

- `/admin/review`; `/admin/approvals` serves the same screen behind the same guard
  (entries.review), so links and bookmarks keep working.
- **Built on the Approvals source registry** (`services/approvals.js`), the one source
  of truth for what waits on whom. Sources gained `need` ('reply' | 'decide'),
  `typeLabel` and `nextAction`; items gained `state` (one wording: `STATES`) and `owner`.
- **Reply needed** is new: `services/approvals/crm-inquiries.js`, the CRM list's own
  "Not answered yet" filter (`applyRecordFilter` with waiting=1), so its rows and count
  are the CRM list's. Its capability is crm.edit (replying is an edit). Overdue is the
  CRM's overdue rule.
- **Kept, and explained rather than changed:** the field-entries section leaves out the
  person's own entries and includes entries with two versions to choose from, while the
  Field entries queue and Home's card count the queue's default list. Both rules were
  documented before (§9.7, §4 note 2). When the numbers differ, the section says why.
- Home's card counts and links are unchanged except that the website-changes card and
  the progress-report link open Needs review.

### Home

Two tiers: **Do these first** (inquiry replies overdue, field entries to review,
check-ins overdue) and **Also waiting** (the other cards), after a one-line Needs review
summary for admins and editors. The metrics, project progress and needs-content list
follow, unchanged. Two card labels changed: "Inquiries waiting over N business days" →
"Inquiry replies overdue"; "New inquiries" → "Inquiries waiting for a reply".

### Activity history (§9.12)

(In the merged build this version was replaced by phase 9's (§51), with its additions
carried over: §61.)

`/admin/activity`, audit.view (admins). Reads `audit_log` only, newest first, 50 a page,
filtered by person (staff account or label), action (exact, or a family such as
`crm.*`), kind of item and item, and dates in the staff time zone. It shows the reason
and the before and after snapshots (the Data screen already shows them to the same
people) and links to the item where its screen can be named. There are no write routes,
and the database refuses changes anyway. **Coverage is incomplete and the screen says
so** (`services/activity.js` COVERAGE): drafts, CRM notes and logged calls or meetings,
new website inquiries, field entries as they arrive from phones, emails sent and page
views are not audited.

### The Website editor's structure

- **Kinds.** Each registry page is a `page` (a live address), a `template` (words used
  on every page made from a record: project pages, business pages, project cards, the
  shared Our work words) or `shared` (menu and footer, message form, figure labels,
  emails, error pages, staff sign-in). An undeclared kind lists as "Other content",
  never hidden. Website → Pages and content shows each group in its own table; both
  editors' page pickers group by kind.
- **One menu list.** The public top bar and footer read `src/content/siteNav.js`
  (`app.locals.siteNav`), and the editor reads the same list, so each page shows which
  menus link to it.
- **A check, not a guess.** Every load of the overview compares the editor's live pages
  with the public routes (`FIXED_PUBLIC_PATHS` and the pillars) and the menus, and lists
  any mismatch. On 2026-12-01 there were none.
- **Retired content** (`/admin/website/retired`): blocks whose key no page declares,
  kept by `syncRegistry` with their versions, are listed read-only with their last live
  wording and version history. They were already hidden from the editor; nothing about
  them changed, and nothing is deleted. Retired lists are counted too.
- **How a change goes live**: the overview states edit → preview (`?preview=1`, staff
  only) → publish or send for approval → earlier versions, using the buttons' own names.

### Found and fixed on the way

- The Data screen's "main screen" link for Accountability documents pointed at
  `/admin/documents`, which never existed; it now opens `/admin/website/documents`.
  `admin-shell.test.js` checks every such link.

## 60. Top bar, contextual menus, list toolbars and the Website editor revamp (user request, 2026-12-01)

The admin's seven sections (§59) moved from a left sidebar into a horizontal **top bar**,
and each section's screens moved from the row of links at the top of the page into a
**contextual menu** beside it. No address, guard, permission or action changed; the full
map is `docs/ADMIN_NAVIGATION.md`. Supporting context: the UI/UX findings and blueprint
the user supplied (a desktop visual review; their priorities are untested with staff).

### Shell

- **Top bar** (`partials/admin/topbar.ejs`): logo, the seven areas, "View the website",
  the user menu. It never wraps where people work: on one row at 1200 px and wider
  (verified at 1920, 1440, 1366 and 1280), with the words beside the logo and the website
  link folded into the user menu below 1440 px; on tablets (768–1199 px) the areas get a
  row of their own that scrolls sideways if it must; on phones they fold behind **Menu**
  (a link to `#admin-nav`, so `:target` works without JavaScript).
- **Contextual menu** (`partials/admin/context-nav.ejs`, `areas.js buildContextMenu`):
  the area's screens, grouped under short sub-headings (Set-up, Content, Edit,
  Site-wide, Advanced tools). Desktop: a column on the left that stays in view while the
  page scrolls (in its own column, never over content); **Hide menu** folds it to a strip
  for wide tables and the choice is remembered in `localStorage`. Tablets and phones: a
  "*Area* menu · *current screen*" button above the page opens the list. Without
  JavaScript none of the buttons exist and the list always shows.
- A screen may supply its own menu in the same shape: **Needs review** lists every kind
  of waiting work with its count, under Reply needed and Decision needed, linking to the
  `?need=` and `?type=` filters it always had. Its "Only one kind" select was replaced by
  those links (same filter, same addresses).
- **University board**'s two in-page links (Applications, Open problems) became its
  contextual menu; the board's screens are unchanged.
- The "?" tip is lighter (one muted line) and a few page introductions that repeated it
  were removed (CRM, Projects); the tips keep their Admin guide links.

### Lists

- **Toolbars** (`.toolbar`, `src/admin/filters.js`, `partials/admin/filter-chips.ejs`):
  search and the most used filters on one row, the rest behind **More filters** (open
  while one of them is on), and each filter that is on as a removable chip with **Clear
  all filters**. CRM: search, status, owner, replies; more: type, area of work, dates.
  Projects: search, status, kind; more: focus area, province, on the website. Filter
  names, ids and query parameters are unchanged, so bookmarks and the CRM's remembered
  filters keep working.
- **Width**: the main column grew from 1240 px to 1600 px so tables use the screen; prose
  (`p`, ledes, help, notices) is held to 75 characters. Owners, dates and statuses no
  longer wrap (`.nowrap`).
- **Narrow screens**: tables marked `.table--cards` (CRM, Projects, Check-in plans,
  Progress, Needs review, the Website lists) become one labelled card per row below
  960 px; every field and action stays. Other tables scroll inside their box, and
  `shell.js` makes a box that really scrolls a named, focusable region with a visible
  "Scroll sideways" line (axe `scrollable-region-focusable` found one on the CRM record at
  phone width as a viewer).

### Home, Needs review, Projects

- **Home**: each card says its next step ("Reply in the CRM", "Review field entries"),
  using the `linkText` the route already carried. **Also waiting** uses smaller cards; the
  two key metrics sit together under **How we're doing**. Counts, rules, links and order
  are unchanged.
- **Needs review**: columns are item and context (with who it is from), status, waiting,
  responsible, next step; Everything / Reply needed / Decision needed are a segmented
  control. Sources, counts, states and the field-entries note are unchanged (§59).
- **Projects → Check-in plans** (`/admin/projects/plans`) and **Projects → Progress**
  (`/admin/projects/progress`) are new read-only overviews: every project's plan (each
  check-in's sentence and next planned date, from `describeRule` and `plannedDueDates`)
  and every project's bar (`v_project_progress`), each row opening the project's own Plan
  or Progress screen. Active, planned and paused by default; "Active only" and "All,
  including completed" as links.

### The Website editor revamp

- **Four screens** instead of one table per kind on one page: **Live pages**
  (`/admin/website`, with the check against the site's routes and menus), **Shared
  content** (`/admin/website/shared`, with the site-wide screens), **Data-driven content**
  (`/admin/website/data-driven`, new: the words around pages made from records, and for
  each live page the parts that come from records with the screen where they are edited)
  and **Retired pages** (was "Retired content", the same read-only archive).
  `CONTENT_KINDS` labels follow: Live pages, Data-driven content, Shared content. The
  pickers in both editors use them.
- **Edit visually** (was "Edit pages") names the page's kind, live address (a link) and
  editing mode, with **Switch to the text list** for the same page, a labelled **Preview
  width** group, and a **Preview** link (drafts, staff only). All text & images has
  **Switch to visual editing**, Preview and the live address per page.
- **Publish controls** (`partials/admin/publish-state.ejs`): **Publish changes** when
  there are drafts and the person publishes directly, **Send for approval** when approval
  is required for them, **Up to date** (no button) when there are none. The roles and the
  setting decide, exactly as before (`website.publish`, `mustSendForApproval`); the
  control only reflects them. `editor.js` sends every content write through `write()`,
  which fires `cms:changed`; the visual editor and each page in the text list count their
  drafts again from `/api/admin/content?page=` and redraw the control. Navigation &
  footer, Brand and Emails keep their button even when up to date, because there it also
  publishes what is typed in the form; their status line says **Up to date**.

### Activity history

(Replaced in the merged build by phase 9's, with this version's additions: §61.)
Unchanged (§59) apart from two corrections to what it says is not recorded, checked
against the code: CRM note **edits** are recorded (`crm.note_update`), only new notes and
calls are not; emails sent are not in the audit log but are listed on Data → Emails sent
(180 days).

### Merged with §49 (the public site consistency pass)

- The public top bar and footer keep reading `src/content/siteNav.js` (§59), which now
  holds §49's menus: Donate is no longer in the Get involved menu, and the footer lists
  About, Our impact, Accountability, Privacy and Accessibility.
- `/our-businesses` redirects to Our impact (§49), so Our businesses is no longer a live
  page; its declared words are listed under Shared content → Other content, explained,
  and still editable. "Business pages" (`/our-businesses/…`) stays data-driven content,
  with §49's registry name. The message form is described as on Contact, Get involved
  and Donate.

### Known limits

- Reflowed card tables use `display: block` on table elements, which some screen readers
  (Safari/VoiceOver in particular) announce as plain text rather than a table; each value
  carries its column name (`data-label`) on screen, but this was not tested with a screen
  reader.
- The task sessions with staff that the findings recommend were not run; label and
  layout choices are reasoned, not observed.

## 61. One version: main's admin redesign and field app merged into the deployed build (user decision, 2026-12-01)

The build deployed on 2026-12-01 (phase 9 with §58) and main's two pull requests were
merged so the whole team works on one version: PR #5 (§59, §60: the admin's top bar,
contextual menus, Needs review, list toolbars, the Website editor revamp, and an
Activity history of its own) and PR #6 (the field app's task organisation and update
cards). Everything from both sides is kept. Where both built the same thing:

- **Activity history: phase 9's is kept** (§51, §54: the list, one page per entry with
  a Before / After table in words, the label scan, the `EXPLAIN` index checks, Recent
  activity on Home), and it lives where §59 put it: top bar **Administration** →
  **Advanced tools** → **Activity history**; an entry's page marks the same menu entry.
  Its filters use §60's list toolbar: who, what happened and the dates on one row, the
  item behind **More filters** (open while it is set), each filter that is on as a
  removable chip (removing the kind removes its number too), and the list as a
  `table--cards` table.
- **Carried over from §59's Activity history,** so nothing it offered is lost:
  - "What is and isn't recorded here" (`COVERAGE` in `services/activity.js`, its "where
    to look instead" places named as the new menus name them), checked again against
    the services that call `audit()`;
  - whole families of action (its `crm.*`): offered in "What happened" as "Everything
    about …" inside the areas that hold several families (Projects and check-ins,
    Sign-in and accounts, Website, Field entries, University board); a family that is a
    whole area on its own (`crm.*`) reads as that area. A family is a list of exact
    action names (`FAMILY_LABELS`, `actionsInFamily` in `activity-labels.js`), never a
    `LIKE`, so the action index still serves it; the `EXPLAIN` test has a case for it;
  - values only the log holds (its `activityChoices` built every list from the log):
    actions and item kinds with no plain name are offered last, under "Not named yet"
    (`logOnlyChoices`), so every row can still be asked for from the form. A plain
    `SELECT DISTINCT` would read the whole index on every load of the list, so each
    list is read by hopping its index once per distinct value (a recursive query,
    `distinctLogValuesQuery`; the `EXPLAIN` test checks both use their index), and the
    screen stays quick as the log grows (§51);
  - the reason on each row, and the item as a link to its screen where the address
    follows from the item alone (stories, contacts and the other kinds whose address
    needs their row read are linked from the entry page, as before). Skipped and
    brought-back check-ins (`checkin.skip`, `checkin.unskip`) link from the entry page
    to the project's check-in plan, as its `describeSource('checkin', …)` did: a
    check-in's row names only its rule, so the entry page reads the rule's project;
  - **All activity on it** under each row's item: the list filtered to that item,
    built from the row alone (`itemHistoryHref`), the same filter as the entry page's
    "Everything recorded for this item";
  - its addresses: `?who=u12`, `?who=l:system`, `?action=…` and
    `?itemType=…&itemId=…` are read as phase 9's `who`, `what`, `entityType` and
    `entityId`, so its links and bookmarks keep working.
- **Not carried over, on purpose:** raw JSON before-and-after snapshots in the list
  (phase 9 shows them on the entry page, in words, §2.9); the stored action name under
  every action's label (§2.9 keeps code names off the screens: the list and the entry
  page show "Stored as …" only for an action or item kind with no plain name, which the
  label scan keeps to older rows); silently dropping a filter
  that doesn't parse (phase 9 answers 400 with a message beside the field, so §59's
  "nonsense" address now expects the message); and an item number without its kind
  (still refused, because `ix_audit_log_entity` needs the kind). §59's tests were
  folded into `tests/api/activity.test.js` as "(h)" where they still apply.
- **The entry page names places as the menus do:** "Open People → CRM records", "Open
  Projects → Field entries", "Open Administration → Settings" and so on; a map pin opens
  the map editor with `from=projects`, so its "Back to admin" returns to Projects.
- **Home** is §59 and §60's (the Needs review line, two tiers of cards, How we're
  doing), with phase 9's Recent activity after them; its rows link to their items like
  the list's. **`areas.js`** is §59 and §60's (sections, `requireArea`), keeping phase
  9's exported `placeholderRouter(areas)` and Activity history no longer a placeholder;
  `requireArea` also accepts a single `capability`, as the made-up area in
  `admin-shell.test.js` has. The shell test checks both sides: each screen's section
  and phase 9's "no placeholder left, every area has its router file".
- **Field app:** PR #6's task groups and update cards with phase 9's field fixes (the
  date box's focus ring, the 48 px banner link, the muted text-box edges), which merged
  without overlap. `APP_VERSION` is `1.0.0-p9.3`, above both sides' versions
  (`1.0.0-p9.2` and `1.0.0-p9.2-field-tasks.1`), so every phone fetches the merged shell.
  PR #6's unit tests for task groups, draft keys, progress and recent projects moved
  from `tests/field-tasks.test.js`, outside `npm test`'s `tests/api/**` glob, to
  `tests/api/field-tasks.test.js`, so `npm test` and CI run them.
- **`src/routes/public.js`** exports the fixed public paths under both names:
  `FIXED_PUBLIC_PATHS` (§59's check of the editor's page list) and `PUBLIC_PAGE_PATHS`
  (phase 9's budgets).
- **Renumbering.** Main's §50 and §51 collided with phase 9's §50 to §58, which were
  already deployed. Phase 9's numbers stay; main's entries are now §59 (was §50) and
  §60 (was §51), and every reference to them in code comments, docs and tests was
  changed. "§50" and "§51" now mean phase 9's performance and Activity history entries
  everywhere.
- **E2E specs adapted to the new navigation:** the phone admin's open Menu is
  `#admin-nav` (was `#admin-sidebar`), the walks' comments name the top bar and menus,
  and the activity spec no longer opens a "Filter the list" disclosure.
- **E2E specs adapted to the field app's task screens:** a project now opens on its
  list of tasks, so the specs that post from a project (`a11y-staff`, `a11y-staff.desktop`,
  `keyboard.desktop`, `field-users`, `pin-flow`, `pin-approval`) open **Add another
  update** first (`helpers/field.js` `openNewUpdate`), and the phone's accessibility
  walk scans both the task list and the new update. `revealTask` finds a task's
  collapsed group from the row upwards (`filter({ has })` missed it when the row's
  locator started at `#screen-home`), and `core-loop` and `offline` use it. Three
  assertions in main's own `field-tasks.spec.js` were corrected: the Sync button's word
  without its hidden badge's "0", waiting for the task's own screen before reading its
  progress bar, and the status's real wording ("Sent · waiting for review").
- **Fixed on the way: the field app's Sync button name** (WCAG 2.5.3, axe
  `label-content-name-mismatch`, serious, found by the phone walk on the merged tree).
  Main's field app work gave the button the visible word "Sync" but kept the label
  "Sync now. 3 posts waiting", which doesn't contain the visible "Sync 3". The button is
  now named by its own words, with "posts waiting" for screen readers only
  (`sync.waiting` in `strings.js`). `APP_VERSION` stays `1.0.0-p9.3`, which no phone has
  yet.

## 62. Admin decluttering: Needs review first, no Home, quiet copy, editor comparison and image framing (user request, 2026-12-01)

The user asked for a simpler, less cluttered admin with **every** task, record, role and
outcome kept, and supplied a copy review (`admin-decluttering-review.md`, outside the
repository). The functionality inventory and where each item lives now are in
`docs/ADMIN_NAVIGATION.md` ("§62: where everything went"); this section records the
decisions.

### Landing and navigation

- **`/admin` redirects** (302) to `areas.js landingFor(user)`: Needs review for whoever
  holds `entries.review` (admins and editors), otherwise the first top bar section the
  person may open (a viewer's People → CRM records). Viewers were not given Needs review:
  its guard is deliberately `entries.review` (§59, a list they could never empty), and
  this work changes no permission. Sign-in, the logo, bookmarks and every old link to
  `/admin` keep working through the redirect; `/admin/approvals` still opens Needs review.
- **Home left the top bar**, which is now Needs review, People, Projects, Website,
  University board, Administration. `views/admin/home.ejs` and `_home-cards.ejs` and
  their CSS were removed only after each item had a working place (next list).
- **Home's content, relocated** (shared rules in `src/admin/attention.js`, moved from
  `routes/admin/home.js` unchanged, so every count still matches its list):
  - inquiry replies overdue, inquiries not answered yet, the response-time key metric →
    a **Replies** panel at the top of People → CRM records (`crm/_replies.ejs`), with the
    "example records left out" sentence;
  - overdue check-ins, website changes saved but not published, sections that still
    need SRCA content → one quiet **Also needs attention** line under Needs review's
    heading, shown only for items above zero and only to people who may open the list;
  - field entries to review, website changes waiting, map pins, stories, university
    applications and progress reports → Needs review's own sections (unchanged), and
    each list screen;
  - university applications waiting for you (with the example-data note and admins'
    progress reports) → the top of University board → Applications, by the same
    `waitingCounts` rule;
  - "Check-ins on schedule" and "Project progress" → Projects → Progress (the figure on
    top; the list as the new **Recently updated** order, `?sort=recent`);
  - the "needs SRCA content" checklist → Website → Live pages (`#needs-content`);
  - the greeting was dropped: it carried no information.
- **Home page map** moved from Website → Site-wide to Website → Edit, as an indented
  subsection under **Edit visually** (menu links may carry `sub: true`). The map editor's
  "Back to admin" from there returns to Edit visually.
- **Sidebar hierarchy**: group headings are small capitals in the muted colour with a
  rule above and more space, so they no longer read as links; text stays 16 px (§9.1).

### Copy

- The one-line **"?" tip banner** (`partials/admin/tip.ejs`, every area's `tip`, the
  routes' `tip:` overrides) is gone: on almost every screen it restated the title or the
  introduction. Each screen's guide topic is kept as **Help with this screen** in the user
  menu and at the foot of the contextual menu. A tip that said something the page did
  not was moved beside the control it concerns (a new project from an application "starts
  as Planned and stays off the website"; a new open problem's draft → scoring guide →
  open order; the Data screen's "keeps its rules and history in one place").
- Introductions, empty states and status lines were shortened per the review: one
  sentence where the heading and body said the same thing (Needs review's sections,
  Changes to approve, Documents, Field entries), the "Everything on this page is on the
  website" sentence after **Up to date** removed, the Data-driven section blurb that
  repeated the introduction removed, back links that duplicated the contextual menu
  removed. Kept: search hints, approval and publishing rules, status calculations,
  template effects, public-display rules, upload limits, accessible names, table
  captions and keyboard instructions.
- Record forms were scanned at source level for help text that only repeats its label;
  one was found and removed (a business's "Started on"). Every other help line states a
  limit, consequence or example.

### Feedback

- **Toasts became a status line.** The same regions (`partials/admin/status.ejs`, was
  `toasts.ejs`) sit at the top of the page content instead of floating over it. Routine
  results are one quiet line with a tick, one at a time, cleared after 15 s; errors are a
  red notice that stays until closed. The `toast` class names stay as hooks (shell.js,
  tests). The map editor's own toast is a line in its panel. No confirmation was added or
  removed: the existing ones are all destructive or hard-to-reverse actions.

### Website editor

- **Draft / Live switch** in Edit visually: Draft is the page with saved drafts and the
  editing overlay; Live is the plain public page in the same frame, at the same preview
  width, with the badge above the page saying which is shown.
- **Approval comparison** (`public/js/admin/review-compare.js`): Side by side / Live /
  Draft (narrow screens start on Draft), Phone / Tablet / Desktop for both frames, every
  changed item marked in both by a box drawn above it (styled through the CSSOM, which
  the CSP allows; an element's own outline is hidden under a banner's shade), redrawn at
  each width, and **Show on the page** per change. Without JavaScript the two frames stay side by side, as before.
  Approve and Send back are unchanged: still the keys shown, still admins only.
- The Live pages list is still reconciled against the site's routes and menus on every
  load (§60); retired content keeps its own screen and every version.

### Image framing

- Saved on the **version** (`content_versions.focal_x`, `focal_y`, 0–100, both or
  neither; migration `db/migrations/2026-12-01-website-image-framing.sql`), so framing is
  a draft, follows the approval setting, is published with the change, is restored with
  an earlier version, and shows in the publish summary and the review table in words.
  Null keeps the placement's own default (the hero photos' hand-tuned positions), so
  nothing looks different until someone frames a picture.
- Rendered as classes (`cms-framed cms-fx-N cms-fy-N`, 202 rules in `site.css` with
  `!important` over placement defaults) because the CSP forbids style attributes. The
  editor previews with `style.setProperty(…, 'important')` through the CSSOM.
- **Every picture** (user request, same day): a picture's own framing is saved on the
  library file (`media.focal_x`, `focal_y`, same migration) and set in **Photos & files**
  (two numbers without JavaScript; click or drag on the picture, with banner, card and
  square previews, with it). It is used wherever the picture appears: project banners,
  cards and photo grids, business pages, Our impact, Donate's project choices, partner
  logos, the map tour's cards (the pins API sends `photoFocus`; the pin editor's preview
  card shows it), and website image blocks that have no framing of their own. A
  block's own framing still wins in that one place (CMS image blocks: page banners,
  the Home hero, About's photos, founders, list items such as person cards, including
  the registry's own illustrations).
- The library file has no draft, so a new framing shows at once. As with **Replace**,
  while "Require approval before publishing" is on only an admin may reframe a
  picture the website shows (`liveChangesNeedAdmin`); an editor can frame it on one
  page as a draft in the page editor instead. The change is audited (`media.update`)
  and editable on the Data screen. The CMS snapshot carries the (few) framed
  pictures, so templates read it synchronously with `cms.framed(mediaId, class)`.
- Choosing a different picture in a block resets that block's framing to the usual one.

### Known limits

- A picture's own framing is one per file, not per record: a photo used as two
  projects' covers is framed the same in both (a website page can still set its own).
- The review's per-field copy audit was a source-level scan of the record forms, not a
  screen-by-screen pass through every record type with live data.
- Visual checks of the new layouts were made in Chromium through the E2E suite; the
  status line and sidebar headings were not tested with a screen reader.

## 63. One version again: the admin decluttering (PR #8) merged into the unified tree (user decision, 2026-12-01)

GitHub main's PR #8 (§62) was merged into the unified tree of §61 (phase 9, PR #5, PR #6,
the Impact session's dashboard, footer and Show password work, and PR #7), so the team
is on one version again. Everything from both sides is kept; where they met:

- **Admin Home is gone, as §62 decided** (the user's next redesign brief drops the
  combined Home too). Phase 9 had two things on it:
  - **Recent activity** (admins: the 8 newest activity history entries, each opening
    its entry, the item linked) has no box of its own any more. Its rows are
    Activity history's own list (Administration → Advanced tools → Activity history),
    which is newest first and built by the same code (`listRows` in
    `services/activity.js`), with each row's time opening its entry page and its item
    linked as before; its introduction now says "newest first". What is lost is only
    the glance on arrival: an admin now lands on Needs review. `recentActivity()`,
    which only Home called, was removed. `admin-shell.test.js` checks the list in its
    place, and that nobody else sees its rows where they land.
  - **Home's "?" tip and its guide link** ("Getting around") went with the tip banner
    everywhere (§62). Every screen's own topic is **Help with this screen** (user menu,
    and the foot of the contextual menu); "Getting around" is in the Admin guide, which
    the user menu always links.
  - §9.2's Home (cards, the key metric, project progress, Recent activity) is now spread
    over the screens where the work is done; `docs/REQUIREMENTS_STATUS.md` (§9.2 row)
    and `docs/ADMIN_NAVIGATION.md` ("§62: where everything went") say where each part
    lives: the median first response time is in People → CRM records → Replies.
- **Renumbering.** PR #8's entry was §52 on main, which collides with phase 9's §52
  (accessibility checks), deployed. As in §61, the deployed numbers stay: PR #8's entry
  is §62, and inside it main's §50 and §51 read §59 and §60. Every reference that meant
  PR #8's entry was changed (code comments, `docs/ADMIN_NAVIGATION.md`'s "§62: where
  everything went", README, `infra/`, tests). "§52" means phase 9's accessibility checks
  everywhere except one place: the header comment of
  `db/migrations/2026-12-01-website-image-framing.sql`, which keeps main's "§52" so the
  file is byte for byte main's copy (SHA-256 starting `699c42c4`). It was on GitHub main
  before this merge, and PR #9's `npm run db:migrate` may already have applied and recorded
  it on teammates' databases, so editing it would give one file name two checksums. A
  migration file is never edited once it is on main (`infra/DB_INIT.md`).
- **The status line keeps phase 9's accessibility behaviour.** PR #8's design stays (a
  quiet line inside the page, one routine message at a time, cleared after 15 s), with:
  - **announced**: the two regions keep `role="status"` / `aria-live="polite"` and
    `role="alert"`, and an empty region is no longer `display: none` (PR #8 hid empty
    regions; a live region that is not in the accessibility tree when its message is
    added may not be announced). An empty region has no content and takes no room;
  - **errors stay until closed**: a new message replaces only the routine line. An error
    goes only when its ✕ is chosen (PR #8 cleared every message, errors included, when
    the next one came);
  - **focus is not lost**: closing an error with the keyboard puts focus on the page
    content (`main`, where the line was), not the top of the document;
  - phase 9's `scroll-padding-bottom` while a toast showed (WCAG 2.4.11) is removed:
    the line is in the page's flow and can't cover a focused control, and the code
    looked for the old floating stack, which no longer exists;
  - the ✕ keeps its 44 px target and its focus ring.
- **Pictures:** the banner photo partial has PR #8's framing classes with phase 9's lazy
  loading (§50); the map tour's cards carry both PR #8's `photoFocus` and the project
  `slug` for "Help with this project" (dots, tips, focus scrolling and card arrows are
  unchanged). A project page here is the Impact session's dashboard, whose photo
  slider and update cards replaced the photo grid PR #8 framed, so they use the
  picture's own framing too (`project.ejs`; `image-framing.test.js` checks it).
- **Tests that opened `/admin` and expected Home** now follow the redirect to the
  landing screen: phase 9's `activity.test.js` (an editor's and a viewer's landing
  screen has no Activity history link), `production.test.js` (the session is renewed on
  the redirect, which goes to Needs review) and `a11y-staff.desktop.spec.js` (the
  pasted sign-in ends on Needs review).
- **`admin.css`** is PR #8's, with phase 9's date-box focus ring and target sizes; the
  tip and Home styles are gone with their markup. **`areas.js`** is PR #8's (no Home,
  `landingFor`, the `sub` menu links) with phase 9's `placeholderRouter(areas)` export,
  Activity history no longer a placeholder (its entry pages mark its menu entry), and
  `requireArea` accepting a single `capability`. The CRM list has PR #8's Replies panel
  above §60's toolbar.
- **Migration.** `2026-12-01-website-image-framing.sql` was checked against production's
  schema (phase 9's `db/schema.sql`, which has the three applied migrations folded in):
  after it, `pg_dump --schema-only` equals a fresh build of the merged `db/schema.sql`
  except for the order of the four new columns (`ALTER TABLE` adds them last) and
  `schema_migrations`, and every column, constraint, grant, ACL and view definition is
  the same. The merged schema changes no view (no view exposes `focal_x` or
  `focal_y`), so no view needs recreating and phase 9's view grants stay as they are.
  It is the next file to apply on production (`infra/DB_INIT.md`, `infra/README.md`
  step (k)0).
- **Found after the merge, fixed in their own commits:**
  - PR #8 removed admin Home's card styles, which two other screens still used:
    Photos & files' grid (`home-cards`, `home-card`) fell back to a bulleted list, and
    an application's weighted score lost its large figure (`home-card__count`). They
    have their own rules now (`.media-grid`, `.media-card`, `.score-figure`);
    `university.spec.js` reads the score by its new class.
  - The map editor's status line was `display: none` between messages, the same
    live-region problem as the admin's; it is now hidden visually only, so screen
    readers still announce each message (`pin-editor.css`).
  - The map editor's own status line also cleared errors after 15 s (both sides had
    that: phase 9 after 3.2 s). A failed reorder, removal, restore or load now goes in
    an alert region beside the line, is announced at once and stays until its ✕ is
    chosen; closing it with the keyboard puts focus on the panel's heading. "That pin
    was removed elsewhere" stays a routine message, as it is elsewhere in the editor
    (`pins.js`, `map/index.ejs`, `pin-editor.css`; checked by
    `tests/e2e/pin-errors.desktop.spec.js`).
  - `db/erd.md` and `db/normalization.md` lacked PR #8's four columns (and their pair
    CHECKs), and, from earlier, the four columns `2026-12-01-after-4af5c83.sql` added,
    the optional funding columns of `applications` and the three foreign keys of the
    project tags. Both now match a fresh build of the merged schema column for column:
    65 tables, 631 columns, 141 foreign keys.
  - Comments that still described admin Home, the "?" tips or seven areas as current
    were brought up to date; the README, `docs/REQUIREMENTS_STATUS.md` and the runbook's
    launch checklist now say in every place that production has the three earlier
    migrations, so the image framing file is the one left to apply.

## 64. The admin and field app redesign (Julian, 2026-12-01)

*Julian, 2026-12-01.* Julian walked through every admin screen and the field app on
2026-12-01 and approved two clickable prototypes (`admin-prototype.html`,
`field-app-prototype.html`, outside the repository). In his words, the admin "has way too
much going on", and the field app must be "easy to use for someone who doesn't really
understand English all that well". The redesign brief (`ADMIN_FIELD_REDESIGN_PROMPT.md`)
and his notes (`ADMIN_FIELD_REDESIGN_NOTES.md`, both outside the repository) are the
source for §64 to §91. Where they disagree, this order wins: the brief, then the
prototypes (the look and the interactions, built with sample data), then the notes, then
the build specification, this file and the code.

Two kinds of citation open each section below:

- **"Julian, 2026-12-01"**: his walkthrough, his answers and his approval of the
  prototypes.
- **"Claude's default while Julian was unavailable (2026-12-01 night), to be
  confirmed"**: a choice the brief left open, taken while he slept so the work could go
  on. Every one is reversible and is listed in §65 for his check.

The public website is unchanged except for the effects listed in §71 (project progress),
§79 (About's partners and Donate's Give online), §74 (field stories reach the site only
once staff confirm consent and switch them on) and §88 (page views are counted,
invisibly).

**What this changes in the build specification.** Each row points at the section that
records the new decision and at its row in `docs/REQUIREMENTS_STATUS.md`.

| Specification | Now | Section |
|---|---|---|
| §9.1 top bar of areas, admin Home (§9.2) with cards and the key metric, Needs review (§9.3) | A sidebar of eleven areas, a Dashboard, count badges on the areas; no Home or Needs review page | §75 |
| §4 roles admin, editor, viewer, field | Invited as Field staff, Admin or View only; editor kept for existing accounts as "Website editor"; no permission changed | §76 |
| §8.5 publishing with an optional approval step (§9.13 "Require approval before publishing") | Publish straight away; Activity history keeps every change and can undo it | §77 |
| §8.3 visual editor plus the All text & images keyboard alternative; §8.4 Photos & files; §8.6 Navigation & footer, Brand, Emails, Documents | One Website screen: a page list, the page itself with section-level parts, a panel; staged drafts with Preview and Publish; an image picker; Header & footer; Accountability documents on their page; emails in Inquiries | §78 |
| §6.3 About's partners from CRM records marked as partners; §9.13 online giving link setting | A partners list on About and a Give online block on Donate, both website content | §79 |
| §9.4 Lite CRM: owners, pillar filter, the "add as another contact" suggestion, owner notification, the 08:00 digest, CSV exports on the CRM list | Inquiries: Messages, Contacts with several emails and phones and a manual merge, Automatic emails; team inbox and per-person notifications; a weekly summary; CSV downloads in Data | §80, §81, §86 |
| §9.14 and §21.1 #12 CRUD on every table on the Data screen | Kept, as Data → Tables (admins); Data is now the insights area | §86 |
| §9.9 People & consent; consent recorded per person on the phone (§10.4) | Staff record consent while reviewing an entry and in Stories; the consent page and its withdrawal stay | §74 |
| §10 field app "three screens" (Appendix A), four update types, photos with consent questions | One projects screen, a project screen, Add entry with Photos, Entry or Story; To do, Your entries, Settings, Contact us; no questions about photos | §66 |
| §9.6 / §21.2 admin-defined check-in plans (rule editor, templates, generator) | One line per project ("Ask for an entry every … starting …") that drives the field To do list; numbers move to the project's indicators. Since 2026-12-02 several check-ins per project, each with a type (Entry, Photos or Story) and how often, or once | §70, §72, §100 |
| §9.6 numbers we count (metric definitions) | Tags & indicators; indicators chosen per project; Remove retires an indicator still in use | §70 |
| §5.3 / §9.2 public progress bar from check-ins kept on schedule | A goal ("105 of 150 wash stations") or "Ongoing since 2025" | §71 |
| §9.5 pin editor at `/admin/map` and "a published pin appears within 30 s" | Featured, card text and the cover in each project's Website section; the tour order in Website → Projects on the website | §73, §78 |
| §8.8 Home's "needs content" count | The editor's "Needs SRCA content" marks on each page | §78 |
| §9.13 Settings screen (example data, approval, giving link, time zone, business days, field app values, field sign-in codes) | Four tabs: Your account, Notifications, Display, Organization; the rest are fixed values | §85 |
| §10.12 "no map tiles, no third-party code" | Esri satellite imagery on staff and field app pages only, online only | §68 |
| (new) | Spending & traffic, page views without personal data, Field app help, exact location and address | §82, §87, §88, §69 |

The sections that follow: §65 the overnight defaults; §66 to §69 the field app, its words,
the satellite map and the exact location; §70 to §74 Projects; §75 to §77 the admin's
layout, roles and publishing; §78 and §79 the Website editor; §80 to §82 Inquiries, email
and Team; §83 to §85 University board, Activity history and Settings; §86 to §88 Data,
Spending & traffic and page views; §89 the removed pages; §90 the migrations; §91 the
documents and tests. Two sections record what was merged into the same release that
night: §92 the security hardening from the early audit, and §93 the defaults the
integration fixers chose. The final sweep's sections follow: §94 the field app's Contact
us limits, §95 the sweep's admin defaults, and §96 what the sweep checked, its design
tokens, the field upload caps and the migration it withdrew.

## 65. Defaults chosen while Julian was unavailable (2026-12-01 night)

*Claude's default while Julian was unavailable (2026-12-01 night), to be confirmed.*
Julian went to sleep before the build and was told these defaults would be used. Each
can be changed; the last column says where it is recorded and how hard it is to change.

| Default | Recorded in | To change it |
|---|---|---|
| Satellite imagery from **Esri World Imagery, online only** (no tile caching: Esri's terms forbid it outside Esri software); offline the simple island map with the exact point, the address and the coordinates | §68 | Another provider means a new `MAP_TILES_URL`; offline imagery needs a paid provider (Stadia Maps Standard, about US$80 a month) and new code |
| Tile address and credit from `MAP_TILES_URL` and `MAP_TILES_ATTRIBUTION`; unset = no satellite | §68 | Environment only |
| **No exact point backfilled** from today's public points (they were the team's best guesses, §47); a project without one says "Location not set yet" | §69 | An admin sets each point on the project page |
| Roles: **Field staff = `field`, Admin = `admin`, View only = `viewer`**; `editor` kept and shown as "Website editor", not offered on invites; no capability changed | §76 | Code (`src/middleware/roles.js`) |
| Who sees the new areas: Data insights and Dashboard for admins, editors and viewers; **Spending & traffic for admins and viewers**; consent names stay hidden from viewers | §75, §76 | Code |
| **Editors may Undo** the website changes they could publish | §77, §84 | Code |
| Pijin in **one JSON file**, `public/field/strings.json`, with both languages, `"draft": true` and an explanatory comment key; correcting it means editing that file and redeploying | §67 | Moving the words to CMS blocks is a larger change |
| Words that come from the database (indicator names and units, focus areas, project names) **stay in English** | §67 | Translating them needs a second name column per table |
| A field entry may carry **60 photos** (was 30) | §66 | Code constant |
| The field bootstrap stays a **superset** of the old one, so phones still on the old app keep working until they update | §66 | Code |
| **Field phones receive the exact point and address** of every project their worker is assigned to, shelter projects included | §69 | Code; see `docs/THREAT_MODEL.md` §8 |
| **Sign-in codes stay off** for field accounts (`require_mfa_for_field` kept in the database, gone from the screen) | §85 | Data → Tables → Settings |
| **Field stories wait for consent in Projects → Stories**, not in To review; the Projects badge counts entries to review plus field stories waiting for consent | §73, §74, §75 | Code |
| A new entry **links itself to the check-in it answers** (the earliest due or overdue one at or before its date that nothing covers yet; since 2026-12-02 one of its own type, Photos and Stories included), so To do clears without the worker choosing | §66, §72, §100 | Code |
| The **generic table editor stays**, as Data → Tables (admins): privacy deletions and reference lists (§21.1 #12); **Delete** added to Contacts | §80, §86 | Code |
| **To review** has a status filter (Waiting, Sent back, Approved; Waiting first) and a project filter; a project's Entries section links to it | §74 | Code |
| The project page's **one Save is one request and one database transaction** across its sections, with the existing check that nobody else saved in between | §73 | Code |
| **Tags & indicators → Rename** opens an indicator's own page (name, unit, what it means, how entries add up); its On website switch needs a definition first | §70 | Code |
| **No self-service email change**: the email is the sign-in identity; an admin changes it in Team; Settings shows it read-only | §82, §85 | Code |
| **"Entries to review" emails are batched**: at most one every 15 minutes | §81 | Job schedule |
| The **team inbox** becomes `contact@solomonriseandcare.org` only where none is set, and only once that mailbox exists (a separate migration) | §81, §90 | Settings → Organization |
| **Activity history keeps a label for every action** in past audit rows, even when the code that wrote it is gone | §84 | Code |
| **PR #8's lasting pieces kept** (image framing on every picture, the editor's Draft / Live comparison, the status line); its navigation (top bar, Needs review first) replaced by the sidebar | §75, §78 | Code |
| The migration is named **`2026-12-02-admin-field-redesign.sql`** so it sorts after every 2026-12-01 file | §90 | (fixed once applied) |
| Pijin's language code is **`pis`** (ISO 639-3 Solomon Islands Pijin). The overnight note said `pij`, which is the code of Pijao, a language of Colombia; screen readers read `<html lang>`, so the correct code matters (WCAG 3.1.1) | §67 | Code and one CHECK |
| The admin **budget line shows US$70** (the brief's figure) while the AWS Budgets alert is US$25 (`docs/infrastructure.md`) | §87 | Julian raises the AWS alert, or tells us the figure |
| Holidays used for "working days" **stay US public holidays** (`holidays.js`), while the time zone is now the Solomon Islands' | §85 | Code constant; Julian to decide |

## 66. Field app: one projects screen, Add entry, To do, Fix with a reason

*Julian, 2026-12-01* (brief §1, his notes "Field app" and "Decisions and open
questions"); the photo cap, the bootstrap superset, entry linking, the caps on what a
phone keeps and the help messages' phone number are *Claude's default while Julian was
unavailable (2026-12-01 night), to be confirmed*.

The field app (`/field/`) is rebuilt around one list of the worker's projects. It stays
offline-first: everything a worker does is saved on the phone first and sent by
`public/field/sync.js` when there is a connection, and every screen works offline with
the data last synced. Its version is `APP_VERSION 2.0.0` (`public/field/version.js`),
above every `1.0.0-*` build, so phones replace their cached shell.

**Screens.**

- **Top bar:** the SRCA logo on the projects screen and **Back** everywhere else; the
  screen's title; **Sync** (sending, all sent, or waiting for a connection; tap to sync
  now); **Menu**, with a small dot when something needs the worker. No Sign out in the
  top bar.
- **Projects** (the home screen; replaces the Home and Projects tabs and the task cards
  of §61): a search box that filters by name or place, then one list of the worker's
  assigned projects with a photo (or the focus area's icon), name and place. A project
  with something due shows "Due 5 Dec", "Due today" or "Late"; one with an entry sent back shows a
  red **!**. Julian asked for nothing else here ("there's a lot going on there").
- **A project:** its photos (the cover, then the newest photos of its approved entries),
  its **location** (§68, §69: the satellite map with the exact spot, tap for full
  screen, the address in words with **Copy** and **Directions**, which opens the phone's
  own maps app), and its **entries**: every approved entry on the project plus this
  worker's own waiting and sent-back ones, newest first, a sent-back one of theirs on
  top. A card shows who, when, a status mark (an icon and a colour, with the words for
  screen readers; the full entry shows them on screen), the numbers, the note
  and photo thumbnails; tapping it opens the entry in full. **Add entry** is fixed at the
  bottom.
- **Add entry** offers three big choices, shown in the brief's order (§1.4): Photos,
  Entry, Story:
  - **Entry:** a date (today, changeable to an earlier day, never a future one), one
    number box with − and + for each indicator the admin chose for the project (§70),
    required ones marked and checked on the phone (offline) and again on the server
    (422 `indicators_missing`), a notes box, any number of photos, **Send**.
  - **Photos:** a date and photos only (new entry type `photos`). **No questions about
    the photos** (no "people in it?", no consent on the phone, Julian: "Workers just add
    photos"): staff decide at review (§74), and photos stay off the website until then.
  - **Story:** a date, "Who is it about?" (an optional first name, at most 60
    characters, stored as `field_reports.about_name`, staff only and never public), the
    story (required) and one photo (optional, so a story is never lost because a
    picture could not be taken). It arrives in Projects → Stories, waiting for staff to
    confirm the person's consent (§74).
- **Fix:** a sent-back entry opens the Entry form filled in, with **"Why it came back"**
  (the staff reason, which is now always there: §74) at the top; sending replaces that
  entry and puts it back to waiting.
- **Menu** (from the right): the worker's initials, name and email; **Home**; **To do**
  with a count; **Your entries** with the count to fix; **Settings**; **Contact us**;
  **Sign out**, separated at the bottom.
- **To do:** one short list in this order: entries sent back to fix (with the reason),
  late updates, then the ones due in the next 14 days. To keep it short, a project shows
  at most one check-in: its oldest late one, else its next one due. Each row has the
  project's photo, its name, what is needed in two or three words ("Monthly update") and
  when; tapping it opens the Entry form for that project (or Fix). The list comes from the
  admin's check-in line (§72); workers never see plans. *Since §100 (Julian, 2026-12-02):
  one row per check-in, as a project may have several, with the check-in's name and
  type; a row opens that check-in's own form (Entry, Photos or Story), linked to it.*
- **Your entries:** everything this worker sent, across projects, shown as **All** (the
  default), **Fix**, **Waiting** or **Approved**.
- **Settings:** name and email (read only); text size (90 %, 100 % or 120 %); high
  contrast ("black and white": black text on white, thick outlines, no pale greys, for
  bright sun); language, English or Pijin (§67); **Send photos on Wi-Fi only** (moved
  from the home screen). Language and text size follow the account to a new phone
  (`user_preferences`, `PUT /api/field/prefs`, last change wins); high contrast and
  Wi-Fi only stay on the phone.
- **Contact us:** name and email filled in and read only, phone (optional), message, one
  picture (optional), **Send**, no topic buttons. It works offline and is sent with the
  next sync, even while "Wi-Fi only" is on (a help request is urgent and small). It
  arrives under Team → Field app help (§82) and emails the team inbox. A phone number
  typed here fills the worker's `users.phone` only when it is empty (audited as their
  own change); it never overwrites one.

**How it works underneath.**

- **New posts say which form they came from** (`form: 'entry' | 'photos' | 'story'`). A
  post with a form is checked against the project's indicators (§70), never against the
  old check-in rule requirements. A post without one (a phone still on the old app, or
  an old item waiting in its outbox) keeps exactly the old path, so nothing a worker
  saved before the update is refused.
- **An Entry links itself to the check-in it answers:** the earliest due or overdue
  check-in of that project, at or before the entry's date, that no other entry covers
  yet (one at a time per project, under an advisory lock). A To do row may also pass its
  check-in. So To do clears without the worker choosing a check-in.
- **The bootstrap is a superset** of the old one: every old key keeps its name and
  meaning (`myReports`, `entryTypeDefaults`, `checkins[].metricIds`, the photo settings),
  so old phones keep working until they update; the new app reads `entries`, the
  project indicators, `user.prefs` and `settings.mapTiles`.
- **What a phone keeps:** the worker's own waiting and sent-back entries, never capped;
  approved and finished entries (the project's and the worker's own) capped at the
  newest 50, which keeps the bootstrap small on a slow connection. Other people's
  entries carry no GPS, no "about" name and no staff reason.
- **60 photos** per entry (was 30).
- **GPS** is still captured silently when allowed, staff only (§1 table).
- **Dates** are shown with the `en-SB` locale ("5 Dec"); month names stay English in
  Pijin, as Pijin speakers write them.
- **The field app's settings left the admin** (§85) and are constants: photos at most
  1600 px at quality 0.7, "upcoming" 14 days ahead, Wi-Fi only off until the worker turns
  it on. The bootstrap still sends them for old phones.
- **Field workers never create projects**; projects and their field teams are set up only
  in the admin (§73).

This replaces §61's task cards and grouped task list, and the field app rows of the build
specification's Appendix A ("three screens"); `docs/REQUIREMENTS_STATUS.md` has the new
rows.

## 67. Field app words and the Pijin draft (`public/field/strings.json`, language `pis`)

*Julian, 2026-12-01* (brief §1.8: plain words, a Solomon Islands Pijin draft marked as a
draft for SRCA's team); the file format and the English database words are *Claude's
default while Julian was unavailable (2026-12-01 night), to be confirmed*; the language
code `pis` corrects the overnight note's `pij`.

- **Every word the field app shows was rewritten** to be short and plain, preferring an
  icon with one or two words ("Add entry", "Why it came back", "To do").
- **Both languages live in one file, `public/field/strings.json`**: `en` and `pis`, a
  top-level `"draft": true`, and a `_comment` key that explains, in plain words, how to
  change a word (keep every `{token}`, keep plural pairs as pairs, bump `APP_VERSION`,
  deploy) and when to set `draft` to false. `public/field/strings.js` loads it, and the
  service worker precaches it with the rest of the shell, so it works offline.
- **Why a JSON file and not CMS blocks.** The brief asked for one place where SRCA can
  correct the Pijin "without a developer" and let us choose a JSON file or CMS blocks.
  The field app is an offline app whose words must be on the phone before it opens; CMS
  blocks are server-side words for the public site and would need a new download, cache
  and fallback path inside the field app. One JSON file holds every word side by side, is
  easy to review with SRCA's team (a reviewer reads the English and the Pijin on
  neighbouring lines), and is checked by tests (every key in both languages, the same
  tokens and plural forms). The honest limit: a correction is an edit to that file plus a
  redeploy (the build session's job), so it is "without code changes" rather than
  "without a developer". Moving the words to CMS blocks later is possible if SRCA wants
  to edit them in the admin.
- **The Pijin set is a draft.** The JSON says `"draft": true`, the code comment says so,
  and while it is true the app shows one line under the language switch: "Pijin words
  are a first draft. SRCA will check them." SRCA's team checks every word, then sets
  `draft` to false.
- **Language code `pis`** (ISO 639-3 for Solomon Islands Pijin) in `strings.json`, in
  `<html lang>` and in the database check on `user_preferences`. `pij` (the overnight
  note) is Pijao.
- **Words that come from the database stay in English**: project names, indicator names
  and units, focus areas and the staff's "Why it came back" reasons are shown as staff
  wrote them.

## 68. Satellite map: Esri World Imagery, online only, with the island map as fallback

*Claude's default while Julian was unavailable (2026-12-01 night), to be confirmed*
(brief §1.9 asked to raise the provider and offline caching with Julian, who had already
noted that Esri may not allow offline storage).

The field app's project screen and the admin's project Location section show satellite
imagery with the project's pin. The provider research (2026-12-01, fourteen providers)
is summarised here.

- **Provider: Esri World Imagery** through an ArcGIS Location Platform key. It has by far
  the best imagery found over the Solomon Islands (0.34 m from 2026 over Honiara and
  Auki, 0.5 m over rural Guadalcanal), it is the imagery both approved prototypes show,
  and it works with our own small viewer.
- **Cost:** Esri's pricing page gives 2 million basemap tiles a month free, then US$0.15
  per 1,000 tiles. SRCA's expected use (about 30 field workers and 5 admins) is 20,000 to
  100,000 tiles a month, so it is free. Keep the ArcGIS account without a payment method
  and set a usage alert, so it can never bill.
- **Online only, because the terms forbid offline storage.** Esri's offline page says:
  "Systematically requesting ArcGIS tiles for offline use through other apps or services
  is prohibited." Taking tiles offline is allowed only in Esri's own software (Field
  Maps, Survey123 and the like), and the service itself reports `exportTilesAllowed:
  false`. The brief says never to cache tiles against a provider's terms, so **the
  service worker never stores a tile**. The browser's ordinary HTTP cache may keep tiles
  as long as Esri's own cache headers allow; we add nothing to it.
- **Offline fallback:** the existing island map (`public/field/minimap.js`) with the
  project's **exact** point as the star, the address in words and the coordinates, with
  Copy and Directions. A project with no exact point says "Location not set yet" (no pin,
  no Directions). The viewer tries tiles first even offline (the HTTP cache may have
  them) and switches to the fallback after the first failures. With Data Saver on, the
  small map starts on the fallback and tiles load only on the full-screen map.
- **Offline satellite, if SRCA ever needs it,** is billable and needs Julian's decision:
  the only provider found whose current terms allow storing imagery on a device is
  Stadia Maps on its Standard plan (US$80 a month), with weaker imagery (likely 1.5 m in
  the Solomons). It is not built.
- **Configuration:** `MAP_TILES_URL` holds the tile address template with `{z}`, `{y}`
  and `{x}` and the key, for example
  `https://ibasemaps-api.arcgis.com/arcgis/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}?token=…`;
  `MAP_TILES_ATTRIBUTION` the credit (built in for an Esri host). Unset means no satellite
  anywhere: the fallback shows. A malformed value stops the app at boot without printing
  it (`src/config.js`). In production `MAP_TILES_URL` is a Beanstalk **environment
  secret** (key `map_tiles_url` in `srca/prod/app`), because Beanstalk property values
  cannot hold `{`, `}` or `?` and the key should stay out of saved configurations.
- **The key is a browser key** and reaches only signed-in staff: through the field
  bootstrap and the admin's Location section, never through `app.locals`, a public page
  or the public API (tests check both). Restrict it in the ArcGIS account to the
  production and test origins and to the imagery privilege; rotate it there if it leaks.
- **Content security policy:** `img-src` gains the tile host **only on `/field/` and
  `/admin` responses** (`src/middleware/csp.js`); `connect-src` is unchanged (nothing
  fetches tiles from script) and **the public pages' policy is byte for byte the §15
  one**. Because the field app's shell is cached on the phone with its policy, setting
  or changing `MAP_TILES_URL` after a field release reaches phones only with the next
  `APP_VERSION`.
- **Referrer:** each tile image asks for `referrerPolicy = 'strict-origin'`, so Esri sees
  only `https://solomonriseandcare.org/` (the site's own policy, `same-origin`, would send
  nothing, and a referrer-restricted key would fail). No `crossOrigin`: the app never
  reads tile pixels.
- **The viewer** (`public/field/satmap.js`, maths in `public/field/tilemath.js`) is ours,
  about 17 KB plus 7 KB unminified (about 6 KB gzipped for the viewer), with no map
  library: `<img>` tiles placed by CSSOM transforms (no inline
  styles), an SVG pin, a solid credit bar of at least 12 px with AA contrast ("Powered by
  Esri · Source: Esri, Vantor, Earthstar Geographics, and the GIS User Community"; the
  prototype's 9 px white text on imagery failed). MapLibre would have broken the field
  app's 250 KB budget. The admin imports the same module from `/field/`.
- **The admin's location picker** (§69): a click or tap places the pin; zoom − and +
  re-centre on it; arrow keys move it (Shift for larger steps); typed latitude and
  longitude (six decimals) move it, and pasting "−9.431234, 159.955678" into either box
  fills both. No drag is ever needed (WCAG 2.5.7).
- **What Esri learns:** which map squares (about 150 to 600 m) staff and field workers
  look at, with the site's origin and the viewer's IP address; never a name or a
  household. Recorded in `docs/THREAT_MODEL.md`.
- The admin's entry page keeps the island mini map for an entry's GPS fix (no tiles
  there), as §10.12 and the phase 9 accessibility work described it.

## 69. Exact location and address: staff and field only, with the public point derived

*Julian, 2026-12-01* (brief §2.3.2 and §4: the admin sets the exact spot and the address,
the public site keeps the rounded point); no backfill and the exact address on every
assigned worker's phone are *Claude's default while Julian was unavailable (2026-12-01
night), to be confirmed*.

- **New columns on `projects`:** `exact_lat` and `exact_lon` (`numeric(9,6)`, both or
  neither, inside the Solomon Islands box) and `address` (text, 1 to 300 characters).
  Only staff and the project's field team see them.
- **The public point is derived in the database.** A trigger on `projects` sets
  `public_lat` and `public_lon` to the exact point rounded to 2 decimals (about 1 km,
  §2.7) whenever an exact point is set, whoever writes the row (the project page, Data →
  Tables, the loader script). Without an exact point the public point is left as it is.
  Clearing the exact point keeps the last public point, so emptying two boxes never takes
  a featured project off the home map by surprise. The project page never writes the
  public point itself.
- **No backfill.** Today's public points were the team's best guesses (§47), so no exact
  point is made from them; every project starts with "Location not set yet" in the field
  app until an admin sets it.
- **Never public.** No view, public page, public API or CSV download reads `exact_lat`,
  `exact_lon` or `address` (nor an entry's GPS or a story's `about_name`).
  `tests/api/public-privacy-guard.test.js` plants sentinel values and checks every public
  page (as a visitor and as staff previewing), both public APIs and the view catalog.
  The project page's activity entry says only that the exact point was set, moved or
  cleared and that the address changed, never the values, because the activity history
  is kept for good and an address can be a safe home's.
- **Field phones hold the exact point and address** of every project their worker is
  assigned to (brief §1.3), shelter projects included, in the phone's browser storage.
  They are cleared at sign-out and when another person signs in. `docs/THREAT_MODEL.md`
  §8 records the risk and why it is accepted.

## 70. Indicators are chosen per project (they replace the check-in rule metrics)

*Julian, 2026-12-01* ("Indicators must be dynamic": the admin picks what workers report
on each project and can add a new indicator there; tags set on the project; a place to
rename or remove tags and indicators); the indicator's own edit page is *Claude's default
while Julian was unavailable (2026-12-01 night), to be confirmed*.

- **What workers report** (a section of each project's page) lists every indicator SRCA
  tracks, each with a box (used on this project) and a **Required** switch. The field
  app's Entry form asks for exactly these (§66), required ones checked on the phone and
  on the server. Every entry also has notes and photos. Stored in the new table
  `project_indicators` (project, metric, required, sort order).
- **Migrated from the check-in rules.** Required numbers used to hang off check-in rules
  (`project_checkin_rule_metrics`). The migration fills `project_indicators` once, while
  the table is empty: each project's indicators are the union of its active rules'
  numbers plus the numbers each rule's kind of update implied (people served for a
  "people served" rule; nothing for a visit; employees, hours worked, monthly revenue and progress toward self-sustaining
  for business numbers). A number that adds up (aggregation `sum`) starts optional and
  any other starts required, because a total asked on every entry would be counted
  twice; staff should look over each project's Required switches after the deploy. The
  rule tables and their data stay; new posts are no longer checked against them.
- **+ Add a new indicator** (name and unit, on the project page; **+ New indicator** on
  Tags & indicators) saves it for every project from then on. It starts as a whole
  number (a decimal for percentages and hours) that adds up over all time, with no
  definition and off the website. Admins only (`metrics.edit`, unchanged); editors tick
  existing ones. A name equal to an existing indicator ticks that one instead of making
  a duplicate.
- **Tags** are chips on the project's Basics section, with **+ New tag** right there.
- **Tags & indicators** (a Projects tab) lists both with how many projects use each,
  **Rename**, **+ New** and **Remove**. An item still in use can't be deleted: Remove
  **retires** it (`retired_at` on `project_tags` and `metric_definitions`): it is no
  longer offered on projects or asked for in the field app, it leaves the public website
  (tags) or the public results (`v_public_metrics` leaves out retired indicators), and
  past entries keep their numbers. Unused items are deleted. Retired items are listed
  under "Removed" with **Bring back**.
- **An indicator's own page** (Rename): name, what it is counted in, what it means (in
  SRCA's words) and how entries add up. Changing what it is counted in or how it adds up
  takes it off the website until it is switched on again, as approval worked before.
- **On website** (admins, `metrics.approve`): on = approved for the public results (it
  needs SRCA's own published definition first) and public; off = not public, approval
  kept. This replaces Numbers we count's approve button.

## 71. Project progress: working toward a goal, or ongoing

*Julian, 2026-12-01* (Claude's proposal, which Julian accepted with the prototype); the
counting rule for indicators that don't add up and showing a goal whatever the
indicator's own On website switch are *Claude's default while Julian was unavailable
(2026-12-01 night), to be confirmed*.

Julian: "Not every project can be tracked the same way; some are ongoing for good." Each
project's **Progress** section chooses one of two:

- **Working toward a goal:** one of the project's indicators, a target (more than 0, for
  example 150 wash stations) and an optional date. Progress is the **approved total** of
  that indicator for a number that adds up, and its latest approved value otherwise; only
  approved entries count (waiting, sent back, rejected and withdrawn ones never do), and
  example entries only while example data is shown. It reads "105 of 150 wash stations"
  (and "by December 2027" with a date) with a bar on the admin's project page and on the
  public site; the admin's All projects list shows the bar with "105 / 150" (the full
  sentence is the bar's accessible name). The label keeps the true total when it passes the target; the
  bar stops at full.
- **Ongoing:** no bar. The admin shows "Ongoing since {year the project started}" and the
  date of the latest approved update. The public site shows that for an active or paused
  project; without a goal, a finished project reads **Completed**
  (`project_card.status.completed`) and a planned one **Progress not measured yet**
  (`project_card.progress_none`), as in the public-effects design (PE4).

**Data.** `projects.progress_mode` (`goal` or `ongoing`; named so it never collides with
`v_project_progress.progress_kind`), `goal_metric_id`, `goal_target`, `goal_date`. Every
existing project becomes `ongoing`. A switch back to ongoing keeps the goal fields, so
switching again restores them. One new view, **`v_project_goal_progress`**, gives a staff
reading and a public one, so the admin, Data and the website can never disagree; it reads
no exact point, address, GPS or story name.

**The public site** (brief §3):

- The project page's **Progress** card, the project cards on **Our work** and the
  project cards on **Our impact** (which had no progress before) show the goal line and
  bar, or "Ongoing since …" with the latest update's date. The goal shows whenever the
  project has a goal and is shown on the website: setting a goal is the public statement.
  Every word is a CMS block (`project_card.progress_goal`, `project_card.progress_goal_by`,
  `project_card.progress_ongoing`, `project_card.progress_none` and the status words in
  `src/content/pages/projectCards.js`).
- The bar is a `<progress>` element (no inline style), announced as a percentage.
- The latest update's date under an ongoing project partly reverses §49 ("no last update
  date" on the project dashboard), for ongoing projects only.
- This **replaces the check-in-based bar** (`v_project_progress.public_progress_pct`, "on
  schedule"), which visitors found hard to read. `v_project_progress` is kept: it still
  gives the latest approved update's date, the map gate and the field To do list.
- **What production shows after the deploy:** every active or paused project reads
  "Ongoing since {year}" (start years are the best guesses of §47), finished ones
  "Completed" and planned ones "Progress not measured yet", until an admin sets goals. That is in
  the launch checklist (`docs/RUNBOOK.md`).

The goal picker offers the indicators ticked in What workers report; a brand-new
indicator becomes choosable after a Save. No public JSON API changed (neither
`/api/public/results` nor `/api/public/map-pins` carried progress).

A goal whose indicator is later removed (retired, §70) **keeps showing**, on the admin
and on the website, counting the entries already approved: neither
`v_project_goal_progress` nor the staff reading looks at `retired_at`, as setting a goal
is the public statement. The project page says so under the bar; the picker no longer
offers the indicator, so the next Save needs another indicator or Ongoing (the page's
words said the website switched to "Ongoing since" until the final sweep's follow-up,
2026-12-02).

## 72. One check-in line per project (it drives the field To do list)

*Superseded in part by the final polish (2026-12-02): the types are Entry and Story, with "Photos needed" on an Entry (§126).*

*Julian, 2026-12-01* (brief §2.3 item 6: one simple line, mapped onto the existing rule
tables, one rule per project; drop the check-in plan pages, plan templates and the
multi-rule editor).

- A project's **Check-ins** section is one line: "Ask for an entry every [week / 2 weeks /
  month / 3 months / once] starting [date]". It drives the field app's **To do** list
  only (§66); workers never see plans, and numbers are no longer asked per rule (§70).
- **One rule per project, converged on Save.** The line shows and edits the project's
  earliest active check-in rule. Saving writes that rule (through the existing,
  history-safe rule service: past check-ins keep their earlier version) and takes every
  other active rule of the project out of the plan; their past check-ins stay. The
  section warns before saving when other rules exist. No data migration of rules: a
  project changes only when someone saves it.
- A schedule that is none of the five choices (yearly, every 2 months) is offered as a
  sixth choice "as now", kept on Save. "Starting" must be on or after the project's start
  date. Saved rules are named "Weekly update", "Update every 2 weeks", "Monthly update",
  "Update every 3 months" or "One-time update". To do does not show those names: the
  phone picks its words from the schedule in `strings.json` (`public/field/todo.js`
  `whatOf`): "Weekly update", "2-week update", "Monthly update", "3-month update",
  "Yearly update", and only a one-time rule shows its saved name. Entries are asked for
  once the project is Active.
- **New projects no longer copy their kind's template plan;** they get the line from the
  new-project form (every month from the start date by default). The template tables and
  their data stay.
- **Removed from the admin:** Check-in plans (the overview), Check-ins due and overdue,
  Check-in plan templates and the multi-rule editor (their addresses redirect, §89). The
  nightly generator, skips and `v_checkins` are unchanged.
- The specification's §21.2 "check-in plan" task ("School: every month, 1 photo +
  attendance") now means: the monthly line plus the project's indicators with
  attendance required.

**Reversed by Julian, 2026-12-02** (§100: "the admin can set different types of
check-ins that happen at different intervals or maybe a one-time check-in"). A project
now has several check-ins, each with a name, a type (Entry, Photos or Story) and how
often, or once; the one line and "Save takes the other rules out of the plan" are gone,
and To do shows each check-in's own name. The rest of this section stands: numbers are
asked per project (§70), not per check-in; new projects start with one Monthly update and
copy no template plan; the removed plan pages stay removed; the generator, skips and
`v_checkins` are unchanged. The details and the defaults to confirm are in §100.

## 73. Projects: the area, one project page and one Save

*Julian, 2026-12-01* (brief §2.3: "Project set-up is actually okay" and needs tuning, the
field app's simplicity, the section list that follows the scroll); one transaction for
the Save is *Claude's default while Julian was unavailable (2026-12-01 night), to be
confirmed*.

- **Tabs:** All projects, **To review** (with its count, §74), **Stories** (with its
  count), **Tags & indicators** (§70), and **+ New project**.
- **All projects:** photo, name and address, tags, field team (initials), progress (the
  bar or "Ongoing since 2025"), on the website (Showing or Archived), ★ Featured, and
  what waits for review. A row opens the project; the name is a real link for the
  keyboard and without JavaScript.
- **A project's page** has a section list on the left that jumps on click and follows the
  scroll. Sections: **Basics** (name, summary for the website, tags with + New tag, status
  Planned / Active / Finished, and the fields every project needs: kind of project, focus
  area, start and end dates; a Paused chip appears only while the project is paused),
  **Location** (§68, §69; with the province and the area's words the website shows),
  **Field team** (the people on it, Remove, and **+ Add team member** listing field staff
  not on it yet: the `project_assignments` that decide what each worker sees), **What
  workers report** (§70), **Progress** (§71), **Check-ins** (§72), **Website**, **Entries**
  (§74) and **Stories** (§74). The goals text (`project_versions.goals`) left the screen;
  its value is kept on every save.
- **Website section:** **Show on the website** (off = archived: hidden from the public
  site, kept in the admin), **Featured on the home page map** (a numbered stop on the
  tour; it shows once the project has an approved entry and a location), the **card text
  on the map** (one short sentence, required while featured) and the **cover picture**,
  chosen from this project's approved photos or uploaded, with PR #8's framing. Featured
  creates or publishes the project's map pin at once (no approval) and turning it off puts
  the pin back to draft, keeping its text and its place in the tour. Once a project has
  an exact point, a pin can no longer move it.
- **One Save** at the bottom: one request and **one database transaction** across all
  sections, with the existing check that nobody saved the project in between (409, with
  the person's input kept). If any part fails, nothing is saved and the page comes back
  with every error. Project changes **publish straight away** (§77).
- **Business profiles** stay, at `/admin/projects/:id/business`, linked from a job-creation
  project's Website section (the public `/our-businesses/:slug` pages still exist).
- Viewers see every section read only, with no Save.
- **Removed:** Progress (as its own page), Map & featured projects, Numbers we count,
  Project tags (now Tags & indicators), Field entries (now To review), the project's
  separate Public text, Check-in plan, Field team and Progress pages. Their addresses
  redirect (§89).

## 74. Reviewing an entry: photos and consent on the card, and Send back needs a reason

*Julian, 2026-12-01* (brief §2.3.6 and his notes: "Photo consent is handled while
reviewing the entry", "the worker is always told why an entry was sent back"); the To
review filters and field stories in the Stories tab are *Claude's default while Julian
was unavailable (2026-12-01 night), to be confirmed*.

- **To review** lists every waiting field entry, newest first, as a card; filters
  **Waiting** (the default), **Sent back** and **Approved**, and a project. Each project's
  Entries section shows its own waiting cards and links to its approved ones. The entry's
  own page stays at `/admin/entries/:id` (public "Where does this number come from?"
  links and the activity history point there), with the card in place of its old approve
  form plus Reject, Withdraw, Correct and the conflict chooser it had before.
- **A card:** project, who, date, the numbers, notes, and each photo with **Website: OK /
  No** and **People shown: No / Yes**; Yes needs the consent record that covers them
  (pick one, or **+ Record new consent** right there). A photo is public only when Website
  is OK and either nobody is shown or a consent that allows photos (and is not withdrawn)
  is linked: the existing `v_media_public_usable` rules, now fed by this review. A photo
  starts on **No** unless the old app's answers already made it usable (it fails closed);
  a photo the worker asked to keep internal can't be made public. Then **Approve**, or
  **Send back**.
- **Send back needs a reason.** It opens "Why are you sending it back?" and is refused
  without one, in the form and **in the database** (CHECK
  `field_reports_needs_changes_has_comment`: `review_comment` is required when the status
  becomes `needs_changes`). The worker sees the reason under "Why it came back" on the
  entry, in Your entries and in To do (§66). The migration gives any older sent-back
  entry without a reason a placeholder one first ("Sent back before a reason was
  required. Ask the office what to change."); none is expected.
- **Nobody approves their own entry** (unchanged, §21.1 #4).
- **People & consent goes.** Consent records are created and chosen on the review card,
  on a story's Confirm consent page and when staff write a story. A consent made from a
  card or a story is tied to that entry. The **consent record's page** and **Record a
  withdrawal** stay, at `/admin/consent/:id` and `/admin/consent/:id/withdraw` (the
  safeguarding duty of §21.1 #8), reached from every consent shown on cards, stories and
  entry pages; the withdrawal cascade (spec §9.9) is unchanged. Viewers still see how many
  people gave consent, never their names.
- **Stories tab:** every story, its project, where it came from (field app or admin),
  consent (**On file** or **To confirm**) and an **On website** switch, possible only once
  consent is on file. A story sent from the field app does not become a story until staff
  **Confirm consent**: they pick or record the consent of the person it is about (it must
  allow stories), decide the photo, check the title and text, and may put it on the
  website at once; or send it back with a reason. Field stories never appear in To
  review. **+ Add a story** lets staff write one, with its consent recorded. Names reach
  the website only when the consent allows them; a story's `about_name` never does.
- The Projects badge counts entries to review (including approved entries with new
  photos to decide) plus field stories waiting for consent (§75).

## 75. Admin layout: a sidebar, a Dashboard and count badges

*Julian, 2026-12-01* (brief §2.1, §2.2; "No combined Home or 'Needs review' page", "a
simple dashboard for the homepage that kind of shows the key things from each of the
admin areas"); the Projects badge counting field stories is *Claude's default while
Julian was unavailable (2026-12-01 night), to be confirmed*.

- **A left sidebar**, in this order: Dashboard, Inquiries, Projects, Website, University
  board, Team, then below a line Activity history, Data, Spending & traffic, Settings,
  Admin guide; at the bottom the signed-in person (their name opens Settings → Your
  account), **View the website**, **Open the field app** (for those who use it) and
  **Sign out**. A person sees only the areas their role opens (§76). Below 64rem (tablets
  and phones) the sidebar is behind a **Menu** button and opens as a drawer (focus moves
  in, the page behind is inert, Escape, Close or the backdrop closes it); without
  JavaScript the Menu link still opens it. The sidebar never covers the content.
- **The top bar and the contextual menus are gone** (§59, §60), and so are Home, Needs
  review (§62's landing screen) and Administration → Overview. One navigation model,
  `src/admin/nav.js`, puts the eleven items together; each is defined in its area's file
  (`src/admin/nav/<area>.js`) with its capability, badge, guide topic and tabs. Tabs
  appear under each page's title.
- **`/admin` is the Dashboard** (200, no redirect) and the first page after sign-in for
  every admin-site role. Its seven cards (`DASHBOARD_CARDS` in `src/services/dashboard.js`)
  link to their areas: **Inquiries** (the newest nobody has answered), **Field entries to
  review**, **University board** (new applications), **This month's hosting cost** with
  the month-end estimate (for those who may see spending), **Website visits, last 7
  days** with a small chart (Solomon Islands days, the same count as Spending &
  traffic), **Team** (unanswered field app help) and **Latest website changes**.
- **Count badges** on the sidebar replace Needs review: Inquiries (inquiries nobody has
  answered), Projects (entries to review, including approved entries with new photos to
  decide, plus field stories waiting for consent), University board (new, that is
  submitted, applications only; progress reports waiting stay on the board's own
  "waiting" line, amendment I2) and Team (unanswered field app help). A badge is shown only to people who can act on it
  (Inquiries `crm.edit`, entries `entries.review`, stories `consent.manage`, board
  `board.score`, Team `team.manage`): **viewers see no badges**; the Dashboard's cards
  still show them the numbers. Every badge, the matching tab count, list filter and
  Dashboard card use the same SQL (`src/services/badges.js`), computed once per page and
  never on a POST, a JSON answer or an error page.
- **"Help with this screen"** stays in every page header and opens the screen's topic in
  the Admin guide (§62's wording).
- **Kept from PR #8 (§62):** image framing on every picture, the editor's Draft / Live
  comparison, the quiet status line instead of floating messages.
- **Deleted:** the approval registry (`src/services/approvals.js` and its per-kind files),
  whose only readers were Needs review and the old Home; PR #8's `src/admin/attention.js`.
- The §9.1 rule "no text below 16 px" is kept for body text, form labels and buttons:
  the prototype's 12 to 13 px labels are drawn at 1rem, and its status colours were
  darkened to pass AA. Some secondary text is smaller and is an exception to §9.1: help
  lines and small labels on review cards and in the Website editor (14 to 15 px), All
  projects' "105 / 150" figures (14 px) and team initials (13 px), chart labels on Data
  (13 px) and the satellite map's credit bar (12 px, §68). Display → **Small** text
  (§85) scales everything to 93.75 %. Every status has words as well as a colour.
- Every old address answers 301 to its new place (§89; the list is in
  `docs/ADMIN_NAVIGATION.md`).

## 76. Roles: Field staff, Admin and View only (editor kept as "Website editor")

*Superseded by the final polish (2026-12-02): Invite offers Field staff, Admin and Website editor, the editor role is narrowed to the Website area, and View only is kept only for existing accounts (§113).*

*Julian, 2026-12-01* (brief §2.6: invite as Field staff, Admin or View only, keep the role
model underneath); the mapping and who sees each new area are *Claude's default while
Julian was unavailable (2026-12-01 night), to be confirmed*.

- **Invite someone** offers three roles: **Field staff** (`field`), **Admin** (`admin`) and
  **View only** (`viewer`). The `editor` role stays for the accounts that have it, shown
  everywhere as **"Website editor"** (`ROLE_LABELS` in `src/middleware/roles.js`), and is
  offered in Change role only to someone who already holds it. A person can still hold
  more than one role.
- **No existing permission changed.** Four capabilities were added for the new areas:
  `insights.view` (admin, editor, viewer: Data's charts), `spending.view` (admin, viewer:
  Spending & traffic and the Dashboard's cost card), `spending.refresh` (admin: "Check
  now") and `activity.website` (admin, editor: the website part of Activity history,
  §84).
- **Who opens what:** Dashboard, Inquiries, Projects, Website, Data, Settings and the
  Admin guide: admins, Website editors and viewers (viewers read only); University board
  and Activity history: admins and Website editors (editors see only website changes in
  Activity); Team: admins; Spending & traffic: admins and viewers; Data → Tables: admins.
  Field-only accounts still can't open the admin.
- §21.1 #4 ("an editor can't see the audit log") is narrowed to "an editor sees only the
  website's changes in Activity history" (§84).

## 77. Publish straight away: no approval queue, and Undo in Activity history

*Julian, 2026-12-01* ("Website changes publish straight away. No approval queue";
"Activity history records every change, and Restore undoes one"); editors' Undo is
*Claude's default while Julian was unavailable (2026-12-01 night), to be confirmed*.

- **Nothing waits for approval any more.** Anyone allowed to publish publishes: website
  text and pictures (through the editor's Publish, §78), project text, cover, featured
  and card text (on Save), stories, business profiles and map pins. The "Require approval
  before publishing" setting is gone from the screen and the migration sets it to false.
  Website content, stories, project text, pictures and map pins no longer read it; Send
  for approval, Approve, Send back (for website content) and Changes to approve are
  removed there. **One leftover:** business profiles still read the setting
  (`src/services/businesses.js` `publishBusinessProfile`, `src/routes/admin/businesses.js`),
  so their "Send for approval" / "Send back with a note" path is still in the code. It
  never fires while the setting is false, which only Data → Tables → Settings could
  change; removing it is on the website lane's list of what is not done. The `approval_*`
  columns and old `in_review` rows stay, unread (additive rule).
- **What still protects the website** (`docs/THREAT_MODEL.md` §6): edits are drafts until
  Publish; Preview shows the page exactly as it will look at laptop and phone widths;
  Publish shows a summary first and refuses known problems (a picture with no
  description); every publish is in Activity history with before and after; and **Undo**.
  The remaining risk, accepted by Julian: no second person sees a change before it is
  public.
- **Undo** (Activity history, on a website change): puts back what the website showed
  before that change and publishes it, in one transaction, writing the usual activity
  rows. It is refused, with the reason, when there is nothing earlier, when the part was
  changed again since, when it has unpublished edits, or when the earlier picture can no
  longer be shown publicly. The service is `src/services/website-undo.js`; the button and
  route are Activity history's (`POST /admin/activity/:id/undo`). Admins and Website
  editors may Undo what they could publish (`website.publish`).
- Field entries still wait for staff review before anything reaches the website; that is
  review, not approval, and is unchanged (§74).

## 78. Website editor: one screen, section-level parts, staging with Preview and Publish

*Julian, 2026-12-01* (brief §2.4; his notes "Website, much less tedious", "Editable at
section level, not a million different things to click on", "Bring back a staging
step"); the choices below that the brief left open are *Claude's default while Julian was
unavailable (2026-12-01 night), to be confirmed*.

- **One Website screen in three columns.** Left: the page list, in four groups
  (`VIEW_GROUPS` in `src/services/website-editor.js`): **Projects** (Projects on the
  website), **Pages** (every public page (Home, About, Our impact, the three Our work pages,
  Accountability, Get involved, Donate, Contact, University board, Privacy,
  Accessibility), **On every page** (Header & footer), then **Other words** (a
  project's page, a business's page, error messages, staff sign-in), which would
  otherwise have become uneditable when All text & images, Shared content and
  Data-driven content went. Middle: **the page as it looks**, with every editable part
  outlined on hover and focus. Right: the part being changed.
- **A part is one section of the page or one list** (a heading with its paragraph and
  picture, a list of cards), the registry's own sections, never word by word. Clicking or
  pressing Enter on any element of a part opens the whole part in the panel, its fields
  stacked and the clicked one focused. Tab moves through the parts, so the keyboard path
  is the editor itself (All text & images, the old keyboard alternative of §8.3, is gone).
- **The panel:** for text, a box (with bold, italic, list and link for formatted text)
  that updates the page as you type; for a picture, **Upload a picture** or **choose one
  already uploaded** (any approved website or project photo), its description for screen
  readers, and PR #8's framing. This picker replaces Photos & files.
- **Parts worked out from data** (impact numbers, the map tour, project cards) are marked
  **"From projects"** and are edited with the project, not here.
- **Staging.** Edits are drafts, lists included: removing a live item or changing a live
  order now waits for Publish too (two new columns on `content_list_items`:
  `pending_remove`, not null, default false, and `pending_sort_order`, nullable).
  The bar above the page shows "N unpublished changes", **Preview** (the page exactly as
  it will look, at laptop and phone widths, drafts shown, no draft ribbon, links inert)
  and **Publish** (a summary first). Publish is only in that bar and in Preview: the
  per-part "Publish this change" went.
- **No approval queue** (§77).
- **Header & footer** opens a short page where only the header and footer can be chosen;
  the logo, site names and accent colour (Brand) and the menu and footer words
  (Navigation & footer) are edited there.
- **Projects on the website:** every project with its **Show on website** and **On the
  map** switches and its map card text, and the order of the map tour (drag, or Move up
  and Move down). The same switches as each project's Website section (§73); saved at
  once with **Save**, not through Publish (projects have no drafts).
- **Accountability's documents** are managed on the Accountability page (add a PDF with a
  title, category and period; put it on the website or take it off), live at once.
- **Emails** moved to Inquiries → Automatic emails (§81).
- **Removed:** Live pages, Shared content, Data-driven content, Retired pages, All text &
  images, Changes to approve, Navigation & footer, Emails, Brand, Documents, Photos &
  files, Home page map; their addresses redirect (§89). The public pages render exactly
  as before. Built on the existing CMS (`content_blocks`, versions, lists, `cms.js`); the
  service file keeps its historical name `src/services/approvals-website.js` because
  scripts and other services import it.
- **"Needs SRCA content"** marks stay on the parts that still need SRCA's words (§8.8),
  replacing the count that was on admin Home and then Live pages.

## 79. About's partners as a website list, and Donate's Give online link as a block

*Julian, 2026-12-01* ("when someone gets to the stage where they are a legit partner we
will go out of our way to add them on About"; the giving link moves to the Donate page);
how the existing data moves is *Claude's default while Julian was unavailable
(2026-12-01 night), to be confirmed*.

- **About's partners** are an ordinary website list on the About page
  (`about.partners.items`): name, logo and website link (an `https` address, checked on
  save and at publish). Staff add a partner there, in the Website editor; the CRM's "show
  as a partner" switch is gone (§80). The section stays hidden from visitors while the
  list is empty (§48).
- **Donate's "Give online"** link is a block on the Donate page
  (`donate.give_online.link`), edited there: an `https` address, and an empty one means
  no button (as §1's table and the online giving setting did).
- **How the existing data moved:** on the new app's first boot, when the registry sync
  first creates the partners list it copies the CRM records marked as partners (real ones
  with a public name), and when it first creates the Give online block it takes the
  `online_giving_link` setting's value. It runs once per database, inside the sync's
  transaction and lock, audited as the system. It is done at boot and not in the SQL
  migration because those CMS rows exist only once the new code declares them, and
  copying at boot also catches a partner edited between the migration and the deploy.
  The CRM columns and the setting stay, unread. The migration's header has the check
  query for the build session.

## 80. Inquiries: a small CRM with contacts that have several emails, and a manual merge

*Superseded in part by the final polish (2026-12-02): Merge is removed from the screens (the SQL function stays), and Messages and Contacts gain Select more, Archive and Delete (§107, §108).*

*Julian, 2026-12-01* (brief §2.5, "nothing too crazy"; every form creates or adds to a
contact; several editable emails and phones with one main; merge by hand, nothing
detects duplicates; no partner switch); Delete on Contacts is *Claude's default while
Julian was unavailable (2026-12-01 night), to be confirmed*.

- **Tabs:** **Messages** (with its count), **Contacts**, **Automatic emails** (§81).
- **Messages:** every inquiry, newest first, with filters All, New, Replied (and Spam,
  shown only when there is any), and by kind. **New** means not answered yet (no email
  reply, call or meeting); **Late** means new for longer than the reply limit in working
  days. Opening a message changes nothing. A message shows its contact (a link), kind,
  project and the page it came from, the conversation, a **Reply** box (emailed from
  SRCA, signed with the sender's name, kept with the message), the contact's status and
  "Answered another way?" (a call or meeting counts as the answer, §9.4). The reply
  starting texts stay, as "Start from:" links. Spam is kept, never deleted (§15); "Not
  spam" and "Mark as spam" stay.
- **Statuses** are a free choice of New, Contacted, In conversation, Partner / donor,
  Closed (no longer one step at a time); sending a reply moves a New contact to
  Contacted.
- **Contacts:** everyone SRCA has heard from. **Every website form creates a contact or
  adds to the existing one**, matched by any of its emails (case-insensitive). A contact
  has a name, kind, status, notes and **several emails and phone numbers**, each editable
  and removable, one email and one phone marked **Main** ("Make main"), and its history
  (messages, replies, notes, calls, status changes, applications).
- **Merge:** tick two contacts, **Merge 2 contacts**, choose whose name stays (its kind
  and status stay too) and which email is main; everything from both (emails, phones,
  inquiries, replies, notes, applications) ends up on one contact. **Nothing detects
  duplicates automatically:** the old same-organization suggestion is retired (its
  columns stay).
- **Data:** a contact in the screens is a `crm_records` row; its addresses are the new
  child tables `crm_contact_emails` and `crm_contact_phones` (each with `is_primary`; an
  email is unique across contacts so intake matching is never ambiguous). `crm_contacts`
  stays as the "person who wrote" row that inquiries and applications point at, kept in
  step with the lists. The merge is one SQL function, `srca_crm_merge(keep, other,
  main_email)`, which moves every child row and refuses if anything still points at the
  merged contact before it deletes it; the app calls it in one transaction with the
  timeline note and the `crm.merge` activity entry (ids and counts only).
- **Owners are retired** from routing and the screens (`owner_id` and the default owners
  stay, unused). Staff emails go to the team inbox and to each person who switched them
  on (§81).
- **Delete for privacy** (admins only, with a fresh sign-in code): deletes the contact,
  its people, emails, phones, inquiries, notes and the email records about it, in one
  transaction; refused while the contact has university applications. The activity entry
  keeps counts and the optional reason only (§54).
- **+ Add a contact** by hand stays, for a donor who phoned.
- **CSV downloads** of inquiries and contacts moved to Data (§86).
- **Data → Tables** shows the four CRM tables read only (changes go through Contacts, so
  the email lists and merge rules hold); deleting a contact there runs the same Delete.
- **Removed:** the CRM records list and record page, owners, the pillar and owner filters,
  the "add as another contact" suggestion, the partner listing, the Replies panel of §62
  (its figures are on Data, §86). The old addresses redirect (§89).

## 81. Email: one signature with {name}, sent from contact@ with a Reply-To, and who gets which alert

*Superseded in part by the final polish (2026-12-02): the first bullet's reply settings moved to Settings → Organization (§109), and every automated email carries an unsubscribe line or says why it can't (§110).*

*Julian, 2026-12-01* (brief §2.5 "Sender" and "the email signature", §2.11
Notifications); the 15-minute batching and the team inbox migration are *Claude's
default while Julian was unavailable (2026-12-01 night), to be confirmed*.

- **Automatic emails** (Inquiries tab): the automatic reply on or off, "reply to every
  inquiry within N working days" (working days are always Monday to Friday, minus the US
  public holidays the `holidays.refresh` job stores, §65), and the wording of every
  automatic email: the four the brief names first (thank-you reply, new inquiry for
  staff, team invite, weekly summary), then the others in the registry's order
  (`EMAIL_GROUPS` in `src/services/email-wording.js`): reply from staff and its starting
  texts, the six University board emails, field app help alert and reply, entries to
  review, new university application, and the footer line. Saving
  wording publishes at once (admins and Website editors, as before); the reply switch,
  the limit and the signature are admins' (`settings.manage`). Viewers read everything.
- **The signature** is added to **every** email, text and HTML, after the message: editable
  plain text (at most 600 characters and 10 lines; web and email addresses become links in
  the HTML copy), an optional SRCA logo, and a live preview. `{name}` becomes **the name of
  the signed-in admin who sends a reply** (an inquiry reply or a field app help reply) and
  "The SRCA team" on automatic emails. No personal signatures. Stored as two settings,
  `email_signature` and `email_signature_logo`. The logo is attached inline
  (`cid:srca-logo`), so nothing loads from anywhere; if SES refused an email with it, the
  email is sent once more without it and the email record says so.
- **Sender: `contact@solomonriseandcare.org`** (the mailbox SRCA creates in Google
  Workspace; replies land there). `MAIL_FROM` now defaults to `SRCA
  <contact@solomonriseandcare.org>` (it was `hello@`); on Beanstalk it is the bare
  address, because property values can't hold `<` or `>`, and the optional
  `MAIL_FROM_NAME` adds a sender name (letters, digits, spaces and `. , ' -`; the lasting
  fix §42 asked for). The new optional **`MAIL_REPLY_TO`** is sent as the Reply-To on
  every email. The SES domain identity and the instance role's `ses:FromAddress`
  condition (`*@solomonriseandcare.org`) already cover the address.
- **Who gets which staff email** (Settings → Notifications, per person): new inquiries,
  field entries to review, field app help messages, university applications and the
  weekly summary, each switch shown only to people whose role can act on it. Until a
  person chooses, admins get all but university applications, and everyone else gets
  none. Team alerts (new inquiries, field app help, university applications) also go to
  the **team inbox** (`notification_email`, Settings → Organization); if nobody at all
  would get one, every active admin does, so nothing is lost.
- **The weekly summary replaces the daily 08:00 digest:** Mondays at 08:00 staff time, one
  email per person listing what their role can act on: inquiries waiting (the late ones
  named), entries to review, unanswered field app help, university applications waiting
  and overdue check-ins. Nothing waiting, no email. The job keeps its name `digest.send`
  and the template its key `overdue_digest`, so production's saved wording and the job
  lock carry over.
- **Entries to review** emails are batched: the job `notify.entries` runs every 15
  minutes and emails each opted-in reviewer once if entries arrived in the previous
  slot. A slot missed by a restart sends nothing (the badge and the weekly summary still
  show them).
- **New templates:** `field_help_notification`, `field_help_reply`, `entries_to_review`,
  `application_notification`. Staff alerts never copy what someone wrote; they link to
  the admin. Those four staff alerts (with `inquiry_notification`) share one budget of 30
  emails an hour per person, and a field worker's Contact us messages alert staff at
  most once per 15 minutes (§92, §93).
- **The team inbox** becomes `contact@solomonriseandcare.org` through a separate
  migration, `2026-12-02-team-inbox.sql`, applied only once that mailbox exists and
  receives mail, and only where no inbox is set (§90).

## 82. Team, Field app help and phone numbers

*Julian, 2026-12-01* (brief §2.6; "click a person to see more"; Contact us messages land
under Team; a password reset is a new invite); last-active times and email changes by
admins only are *Claude's default while Julian was unavailable (2026-12-01 night), to be
confirmed*.

- **People:** a list (name, role, projects, last active). Choosing a person shows their
  email, phone, role, projects, last activity, sign-in set-up and entries sent, with
  **Change role**, **Send new invite** (also how a password is reset) and
  **Deactivate**; signing out all devices and resetting sign-in codes stay (§21.1, the
  lost phone). **Invite someone:** email and role (§76), then Send invite. An admin
  changes someone's email here; nobody changes their own (it is how they sign in).
- **Last active** is `users.last_seen_at` with `last_seen_app` (admin or field), written
  at most once every 5 minutes per session; field sessions last 30 days, so the last
  sign-in alone would go stale.
- **`users.phone`** (optional, 3 to 40 characters of digits, spaces and `+ ( ) - . /`):
  set in Settings → Your account, by an admin, or from a Contact us message when it is
  empty (§66). The reporting role may read it, like the email.
- **Field app help:** the field app's Contact us messages (§66): who, message, phone,
  picture, when and status (**New** or **Answered**), with **Reply** (by email, signed
  with the sender's name) and **Send new invite**, which also marks the message answered.
  New tables `field_help_messages` (the id is made on the phone, so a message sent twice
  is stored once) and `field_help_replies` (a message can have several replies; Activity
  shows the reply that was sent). The picture is a `media` row of a new kind,
  `help_picture`, which a CHECK keeps private (internal, rejected for the website, a
  JPEG, not part of an entry), so it can never be public. Arriving messages are not
  audited (like arriving entries); replies and status changes are. The Team badge counts
  New messages.

## 83. University board: copied over into the new layout

*Superseded in part by the final polish (2026-12-02): the Applications tab and list are removed, each problem lists its applications, and Open problems gain Edit, Select more and an Archived view (§116, §117).*

*Julian, 2026-12-01* (brief §2.7: "copy it over").

Everything the board did is kept: open problems and their scoring guides, applications
and submissions, scoring with the conflict-of-interest box, decisions, milestones,
progress reports, releasing funds, the public listing of funded teams and each team's
private page. Only the layout changed:

- **Applications** with chips **New**, **Scoring**, **Funded**, **Declined**, **Finished
  work** (submissions for problems without funding), and a panel beside the list with the
  proposal, contact, team, request, your scores, a note and **Fund** / **Decline**. "Open
  the full page" keeps milestones, reports, the project link and the public listing. The
  old filters (problem, status, waiting for you) are under More filters.
- **Open problems:** the list with area, funding, close date, status and applications;
  **New problem**; the status buttons Publish (a draft), Close (an open problem), Reopen
  or Archive (a closed one) and Back to draft (an archived one), the same audited change
  as before.
- The badge counts new (`submitted`) applications only (amendment I2). Progress reports
  waiting for review, which Needs review used to show, stay on the board's own
  "waiting" line.

## 84. Activity history: filters, what happened, Undo, and labels kept for removed actions

*Superseded in part by the final polish (2026-12-02): Website editors no longer open Activity history or Undo (§113), and admins' self-approvals are flagged with their own filter (§106).*

*Julian, 2026-12-01* (brief §2.8: "click an item to see what happened"; it must show every
change made to the website); editors' access and keeping old labels are *Claude's default
while Julian was unavailable (2026-12-01 night), to be confirmed*.

- **Filters:** Everything, Website, Projects, Inquiries, Team (fixed groups of action
  families; University board, Data and Settings appear under Everything). Everything
  leaves out routine sign-ins and sign-outs, which were nine rows in ten; **More filters**
  (the who, what, item and dates form of §51) still finds them.
- **Choosing an item** shows what happened beside the list: a website change as before and
  after (with **Undo**, §77), the reply that was sent, the entry that was approved, the
  invite that was sent. The entry's own page stays at `/admin/activity/:id`.
- **Website editors** see Activity history limited to website changes (no other filter, no
  More filters; any other entry answers 404) and may Undo (`activity.website`). Admins see
  everything (`audit.view`). Viewers don't see it.
- **Labels are kept for every action** that exists in past audit rows, even when no code
  writes it any more: a frozen list of the 148 action keys labelled before the redesign,
  `tests/api/audit-actions-before-redesign.json`, makes the label test fail if any of
  them loses its label. `HISTORIC_ACTIONS` in `src/services/activity-labels.js` is a
  separate list, empty today, for actions added during the redesign and later retired.
  New actions: tag and indicator retire and restore, indicator delete and its On website
  switch, `content.undo`, `crm.merge`, `crm.record_delete`, `data.export_csv`,
  `data.cost_refresh`, `field_help.reply`, `field_help.status`, `user.update` (a
  person's name, email or phone, by an admin, from Settings or from a Contact us
  message), `user.password_change` and `mfa.change_app` (Settings → Your account).
- The activity history stays append-only and personal values stay out of it (§54): Data →
  Tables never writes an address, exact point, story name, phone number, help message text
  or contact email or phone value into it.

## 85. Settings: four tabs, and the settings that left the screen

*Superseded in part by the final polish (2026-12-02): example projects show on the live site under their own switch, badged and out of the totals, while example data stays off (§122); the reply settings and three sending switches are on Organization (§109, §136); working days skip Solomon Islands holidays (§128).*

*Julian, 2026-12-01* (brief §2.11, his notes: "only settings SRCA actually cares about",
remove working days and time zone); the team inbox handling and keeping US holidays are
*Claude's default while Julian was unavailable (2026-12-01 night), to be confirmed*.

**Tabs:**

- **Your account** (everyone): name and phone (saved here), email (read only, §82),
  **Change password** (the current one first; a wrong one counts toward the same per
  account and address lock as a wrong password at sign-in, §92, never the account
  everywhere; a change signs out the person's other devices), the **sign-in code app** (Move to a new phone), recovery
  codes and Sign out everywhere (moved from `/admin/account`).
- **Notifications** (everyone): which staff emails you get (§81).
- **Display** (everyone): text size (small, normal, large), high contrast and reduce
  motion, for the admin, per person (`user_preferences`; not audited: personal UI
  choices).
- **Organization** (admins): the team inbox (`notification_email`, audited), with notes
  that the signature is in Inquiries → Automatic emails and the Give online link on the
  Donate page.

**Removed from the screen, with the value they now have** (their settings rows stay;
the only way to change one is Data → Tables → Settings, admins, audited):

| Setting | Now |
|---|---|
| Show example data on the website | Always off in production (the migration sets it to false; seeds keep it on for local demos) |
| Require approval before publishing | Gone (§77); set to false |
| Working days | Monday to Friday; set by the migration |
| Staff time zone | **Solomon Islands, `Pacific/Guadalcanal`** (was America/Denver): the default of `STAFF_TZ`, the migration's new value (only while it held the seed's America/Denver) and `srca_today()`'s fallback |
| Field photo size and quality | 1600 px, quality 0.7 (code constants, §66) |
| Field "upcoming" window | 14 days (it drives To do) |
| Field Wi-Fi-only default | Off; each worker sets it in the app |
| Field sign-in codes (`require_mfa_for_field`) | Stay off (§44); the emergency switch is Data → Tables → Settings |
| Auto-reply and reply-within | Moved to Inquiries → Automatic emails |
| Online giving link | Moved to the Donate page (§79) |

**What the time zone change shifts.** Days in the admin and the jobs are Solomon Islands
days (UTC+11, no daylight saving): when an inquiry becomes Late, the weekly summary's
Monday 08:00, check-in due dates, "today" for field dates and Activity's date filters.
The holidays that don't count as working days are still US public holidays
(`HOLIDAY_COUNTRY` in `src/services/holidays.js`); whether SRCA wants Solomon Islands
holidays instead is for Julian to decide.

## 86. Data: insights, spreadsheet downloads, and Tables kept

*Julian, 2026-12-01* (brief §2.9: "the intense spot", a manageable dashboard of insights
plus the downloads); keeping the table editor as Tables is *Claude's default while Julian
was unavailable (2026-12-01 night), to be confirmed*.

- **Data** (`/admin/data`, admins, Website editors and viewers) is a page of charts with a
  period (last 30 days, last 3 months (the default), this year, all time): inquiries by
  week (by month for this year and all time) and by kind, where they came from (which
  page's form), how fast the team replies (average first reply in working days, share
  within the limit), field entries per month (approved and sent back), each field
  worker's entries with their share on time and sent back, each project's progress,
  website page views by month and the most-viewed projects. Entries and page views are
  counted by week for the last 30 days (`inquiryBucket` and `monthlyBucket` in
  `src/services/insights.js`). Each figure has a one-line definition under it (for example "On
  time: of the entries that answered a To do item, the share made on the phone on or
  before its last day").
- **Charts** are drawn on the server as SVG with no inline style (colours are classes),
  each with a one-line summary and a "Show the numbers" table, so they work without
  JavaScript, with a screen reader and in high contrast. No chart library was added.
- **Download a spreadsheet** (at the bottom; `/admin/data/download/:kind`): inquiries,
  contacts, field entries and projects as CSV, admins only (inquiries and contacts need
  `crm.export`, the other two `data.manage`), all four after a fresh sign-in code, with
  the confirmation page and formula neutralising of §55. They **leave out** exact GPS,
  the projects' exact points and addresses, stories and their names, hashed IP addresses
  and suspected spam; the confirmation page says so. Inquiry and contact downloads still
  write `crm.export_csv`, the other two the new `data.export_csv`. The CRM's export
  addresses redirect here.
- **Tables** (`/admin/data/tables`, admins) is the generic table editor of §9.14, kept for
  privacy deletions and reference lists (§21.1 #12 still holds). Every per-table address
  stays as it was. It is also the only place to change a setting that left the Settings
  screen (§85).

## 87. Spending & traffic, with AWS costs read once a day

*Julian, 2026-12-01* (brief §2.10: "a simple page showing website traffic and what hosting
costs, by category"); the linear estimate, "File storage" and the budget figure are
*Claude's default while Julian was unavailable (2026-12-01 night), to be confirmed*.

- **Spending & traffic** (`/admin/spending`, admins and viewers): **Hosting cost this month
  (AWS)** (spent so far, the month-end estimate, the budget alert line, and the cost by
  category in plain names: Web servers, Database, Load balancer, File storage, Email,
  Monitoring, Other), **Cost by month** (the last six months), a one-line note that
  Cloudflare's plan for the domain is free (US$0), **Website page views, last 30 days**
  (a chart) and **Most-viewed pages, last 30 days** (§88).
- **Costs come from the AWS Cost Explorer API**, read **once a day** by the job
  `costs.fetch` (06:00 UTC, and also at start-up when nothing was tried in the last 20
  hours, since a deploy restarts the app: `costsCheckDueAtStart`) with one `GetCostAndUsage` call (monthly, grouped by service,
  unblended, credits and refunds left out, six months), and copied into `aws_cost_cache`;
  each attempt is recorded in `aws_cost_fetches`. Opening the page never calls AWS. Each
  call costs US$0.01, about US$0.30 a month. Admins also get **Check now** while the page
  is not connected or the copy is over 20 hours old, at most once an hour.
- **The month-end estimate is linear** (spent so far ÷ days covered × days in the month),
  not AWS's forecast: SRCA's costs are almost all hourly (EC2, RDS, the load balancer), so
  it is accurate and easy to explain, and it needs no second API call.
- **"File storage"**, not the brief's "photo storage": photos live in the database
  (`media_blobs`, §1 table); S3 holds only deploy bundles and logs.
- **Budget:** the page shows the brief's **US$70** a month (`HOSTING_BUDGET_USD` in
  `src/services/costs.js`), while the AWS Budgets alert is still **US$25**
  (`docs/infrastructure.md`). Julian raises the AWS alert, or tells us the figure.
- **"Not connected yet"** whenever no copy has worked: no permission yet, no credentials,
  Cost Explorer not turned on in the account, or `COST_EXPLORER=off`. The page never
  fails.
- **The permission** is a new statement, `ReadMonthlyCostsForTheAdmin`, in the instance
  role's inline policy (`infra/iam/srca-eb-ec2-role-policy.json`): `ce:GetCostAndUsage`
  on `*` only (Cost Explorer has no resource-level permissions). There is no
  `ce:GetCostForecast`: the app estimates the month-end figure itself, so the role is not
  given an action it never uses. Julian applies it from CloudShell and turns Cost Explorer
  on in the billing console (`infra/iam/README.md`, `infra/README.md` step (d2)); no
  restart or environment change is needed.
- **`COST_EXPLORER`** (`auto`, `on` or `off`; default `auto` = on only in production), so
  development and the tests never call AWS.
- **New dependency:** `@aws-sdk/client-cost-explorer@3.1181.0`, the same version as the
  SES client.

## 88. Page views are counted by the site itself, with no personal data

*Julian, 2026-12-01* ("Website traffic: simple built-in counts. The site counts page views
per page per day itself, with no cookies, tracking script or personal data").

- A middleware (`src/middleware/pageViews.js`) adds one to a **(path, day)** counter for a
  GET of a known public page address that answers 200 or 304, from a browser that is not
  an obvious bot (by its user agent, which is read and never stored), with nobody signed
  in. Staff pages, the field app, assets, media, the API and errors are not counted.
- **Stored:** `page_view_counts (path, day, views)` and the row's `created_at`, nothing
  else. No cookie, no IP address, no user
  agent, no session, no tracking script, nothing from another company. The day is the
  Solomon Islands day.
- Counts are kept in memory and written every 30 seconds (and at shutdown) with one
  statement, so a flood of requests costs at most one write each half minute; the
  address allowlist bounds how many rows can exist.
- **No privacy policy change:** no personal data is kept and no cookie is set, so "does not
  use analytics or advertising trackers" stays true; a per-address daily tally tracks
  nobody. The reviewer table in `docs/PRIVACY_POLICY.md` records the control.
- The counts feed the Dashboard card, Spending & traffic and Data. Search engines and
  signed-in staff aren't counted, so the figures are approximate, and the pages say so.

## 89. Removed admin pages, and their old addresses answer 301

*Julian, 2026-12-01* (brief §2.13).

Removed: Home (replaced by the Dashboard), Needs review and the approval queue, People &
consent (folded into review and Stories), Check-in plans, Check-ins due and overdue,
Check-in plan templates, Progress (as its own page), Map & featured projects (folded into
Projects and Website), Numbers we count and Project tags (now Tags & indicators), Field
entries (now To review), every Website sub-page of §78, Brand, Photos & files (now the
image picker), Administration → Overview, the CRM records screens (now Inquiries) and
`/admin/account` (now Settings).

- **Every old address answers 301** to its new place, so bookmarks and the links in old
  emails work. The rows live in one table, one file per area (`src/admin/redirects/
  <area>.js`, collected by `src/admin/redirects.js`), served for GET only and **behind**
  the admin's role guard, so a visitor still gets the sign-in page and a field account
  403. A row may be written before its old screen is removed: it stays inactive (the
  old route still answers) until the route goes, and a test refuses a row that is
  inactive while still redirecting. Two old sub-pages of pages that stay (an entry's
  "needs changes" page, a story's "take it off the website" question) are answered by
  their own routers instead. The full list is in `docs/ADMIN_NAVIGATION.md` ("Old
  addresses and where they go"; "Where everything went" says where each removed
  screen's work is done now); `tests/api/admin-redirects.test.js` checks that every old
  address in the code appears in it.
- Code and tests that only served removed pages were deleted. **The database tables and
  their data stay** (pins, approval columns, check-in templates, owners, partner
  columns, settings rows), unless a section above says otherwise.

## 90. The data model and the three migrations of 2026-12-02 and 2026-12-03

*Julian, 2026-12-01* (brief §4: one production migration, additive, the old app keeps
working); splitting the team inbox into its own file is *Claude's default while Julian
was unavailable (2026-12-01 night), to be confirmed*.

- **`db/migrations/2026-12-02-admin-field-redesign.sql`** brings a database migrated up to
  the four 2026-12-01 files to the new `db/schema.sql`, in one transaction as `srca_owner`.
  Its header numbers 31 items (29 changes; item 21 records that the CRM's partner and
  owner columns are left alone, and item 29 that the team inbox moved to its own file):
  users' phone and last-seen columns; `user_preferences`;
  the projects' exact point, address, progress mode and goal, with the public-point
  trigger; `retired_at` on tags and indicators; `project_indicators` (filled once from
  the check-in rules); the `photos` entry type, `about_name` and the sent-back reason
  rule (with the placeholder backfill); the `help_picture` media kind and its privacy
  CHECK; `field_help_messages` and `field_help_replies`; the editor's staged list columns;
  the CRM notes, email and phone lists (filled from `crm_contacts`) and `srca_crm_merge`;
  the relaxed `crm_contacts_needs_email_or_phone`; `page_view_counts`, `aws_cost_cache`,
  `aws_cost_fetches`; `v_public_metrics` without retired indicators and the new
  `v_project_goal_progress`; `srca_today()`'s new fallback; the settings of §85 and the
  signature rows; triggers and grants (every view read-only for `srca_app`, §53).
- **The old app keeps running on the migrated database:** every change adds a nullable
  column, a column with a default, a table, a view or a CHECK the old code already
  satisfies, or relaxes a rule. That is what lets production apply it before the deploy
  and roll back the app without restoring the database (`infra/DB_INIT.md`). The settings
  it fixes (Solomon Islands day, no approval step, example data off) apply to the old app
  too during the roll-out, which is intended.
- **Apply it** after `2026-12-01-website-image-framing.sql` and before deploying the
  redesign, with the runner (`infra/DB_INIT.md`, "Applying a migration"), after a
  snapshot. The new app refuses to start when a column it reads is missing
  (`missingColumns()` in `server.js`). Locally, `npm run db:migrate` applies it.
- **After the first boot** of the new app, run the partners check query in the
  migration's header (§79).
- **`db/migrations/2026-12-03-users-last-seen-updated-at.sql`** came later the same night:
  writing a person's last-active time (every few minutes while they work) also moved
  `users.updated_at` through the trigger `users_set_updated_at`, so Data → Tables, which
  uses `updated_at` as its optimistic lock, refused an admin's edit of anyone active
  meanwhile ("Someone else changed this"), and a person's "Last changed" showed their
  last activity. The file recreates the trigger with a `WHEN` clause that ignores
  `last_seen_at` and `last_seen_app`; every other change moves `updated_at` as before. A
  separate file because the redesign migration was already applied to local databases
  (a migration file is never edited once applied anywhere). One transaction as
  `srca_owner` with `lock_timeout` 2 s (the trigger change locks `users`, which every
  signed-in request reads; if it gives up, nothing changed and it is run again). It
  refuses to run until `users.last_seen_at` exists, so **apply it right after
  `2026-12-02-admin-field-redesign.sql`**, before or after the deploy (superseded by
  §97: the new app now refuses to start without it, so apply it before the deploy; the old app never
  writes the last-active columns). `tests/api/redesign-migration.test.js` runs it on a
  database with the old trigger.
- **`db/migrations/2026-12-02-team-inbox.sql`** is separate: it sets the team inbox to
  `contact@solomonriseandcare.org` only where none is set. **Apply it only once Julian has
  confirmed that mailbox exists and receives mail**: from that moment the app deployed at
  that time (old or new) sends staff alerts there, and mail to a missing mailbox bounces
  through SES, where bounces count against the account. Keeping it apart means the schema
  change never waits on that question. Production therefore applies the three files out
  of name order: the redesign file, then the 2026-12-03 file, and the team inbox file
  only when the mailbox is confirmed (`infra/README.md` (k)). Locally, `npm run
  db:migrate` applies every pending file in name order, the team inbox included, which
  is harmless on a development database.
- `db/schema.sql` (the fresh-install source) has the same text; `db-migrate.test.js`
  checks that a fresh build and a migrated one have the same columns, constraints,
  indexes, triggers, functions, view definitions and grants, and
  `redesign-migration.test.js` runs the redesign file on a pre-migration copy twice (the
  second run changes nothing), and the 2026-12-03 file on a database with the old
  trigger. Seeds: the demo seed gives two example projects goals; the real seed
  keeps `show_example_data` on for local demos.

## 91. Documents and tests for the redesign

*Julian, 2026-12-01* (brief §5.3, §5.5).

- **`docs/ADMIN_GUIDE.md`** is rewritten for the new admin and field app: one short
  section per sidebar area in plain words, each topic saying where to find it. Every
  heading id that the screens link to (the area modules' `guide`, the pages' "Help with
  this screen") and the eight §20 topics keep their ids, including "Setting up a check-in
  plan", "Exporting the CRM" and "Stories and business profiles", whose words now describe
  the one-line check-ins, Data's downloads and the Stories tab.
- **`docs/ADMIN_NAVIGATION.md`** is replaced: the sidebar, each area's tabs and screens,
  and every old address with where it goes now.
- **Environment:** `README.md` and `.env.example` list `MAIL_FROM` (new default),
  `MAIL_FROM_NAME`, `MAIL_REPLY_TO`, `COST_EXPLORER`, `MAP_TILES_URL`,
  `MAP_TILES_ATTRIBUTION` and `STAFF_TZ` (new default), the names in `src/config.js`.
- **Security and operations:** `docs/THREAT_MODEL.md` (exact addresses on field phones, the
  tile requests, no approval step, Cost Explorer's read permission, page views),
  `docs/PRIVACY_POLICY.md` (the reviewer notes; the redesign left the policy text
  unchanged and still true; the hardening pass of §92 then changed its cookie paragraph
  for the `srca.csrf` cookie and the session limits), `docs/RUNBOOK.md` (the new screens' names and the redesign's launch steps),
  `infra/README.md` and `infra/iam/README.md` (the Cost Explorer permission),
  `infra/DB_INIT.md` (all three migrations, with their order and conditions).
- **`docs/REQUIREMENTS_STATUS.md`** has a row for each requirement the redesign changed and
  for the new features.
- **Tests:** the admin and field tests that covered removed pages were rewritten or
  deleted with them; new ones cover the Entry form's required indicators (offline and on
  the server), Send back without a reason refused (in the app and the database), photo
  publicity from the review, contact merge and multi-email matching, goal progress
  (`public-progress.test.js`), page-view counting with no personal data, the Pijin switch,
  the cost page when Cost Explorer isn't connected, staff-only data never public
  (`public-privacy-guard.test.js`), and axe and contrast checks on every new screen at
  phone and desktop sizes.

## 92. Security hardening from the early audit (lane/harden, merged 2026-12-02)

*Claude's default while Julian was unavailable (2026-12-01 night), to be confirmed.* An
early security and bot-resistance audit ran beside the redesign; its fixes were merged
into the redesign branch on 2026-12-02 (merge `be19c17`, lane commits `ee2ad9c` to
`ad690d5`, then `4e87168`, `0a45b00` and `742e566` to fit them to the redesign). An
adversarial review re-attacked every change on a production-mode instance before the
merge. The sign-in lock below is a **deliberate change from the specification's §15**;
the rest adds protection without changing what anyone can do.

**Sign-in and sessions**

- **Wrong passwords lock per account and address, not account-wide** (the change from
  §15). Five wrong passwords lock the account only for the client address that sent them
  (express-rate-limit's `ipKeyGenerator`, so an IPv6 /56 is one address), for 15 minutes,
  doubling with each new lock from that address (15, 30, 60 minutes … at most 24 hours)
  and starting again from 15 minutes after a day without a lock
  (`src/services/signInThrottle.js`). The owner's right password from any other address
  is never refused because of someone else's failures, so nobody who knows a staff email
  can keep that person locked out; a completed sign-in clears the address's count. Change
  password's current password (Settings → Your account) is counted on the same counter
  (`742e566`).
  - Wrong sign-in codes and recovery codes keep §15's **account-wide** lock in the
    database (5 failures, 15 minutes): reaching the code step takes the right password,
    so only someone who has it can add to that count.
  - A signed-in person's code re-check (`requireRecentMfa`) is counted per session: five
    wrong codes end that session and send it to `/login`. Nothing anyone else does can
    block it.
  - Each try is claimed before its secret is checked, so parallel guesses still get at
    most five checks per lock. The counts are in memory, one store per instance, like the
    rate limiters (with two instances an attacker gets at most double); a table would
    have needed another migration and a sign-in that fails until it is applied.
  - The activity history records `auth.login_failure` with the reasons "wrong password",
    "locked for this address", "wrong sign-in code (re-check)" and "wrong recovery code
    (re-check)", and `auth.lockout` with the scope `address` or `session` (none for the
    account-wide code lock, as before).
  - **Residual risk:** password-only field accounts (`require_mfa_for_field` off, §44)
    have no account-wide limit on guessing spread over many addresses; each address still
    gets about five guesses per lock window, fewer as the lock doubles, against the
    12-character, not-common password rule. Turning sign-in codes on for field accounts
    closes it: `require_mfa_for_field` = true on **Data → Tables → Settings** (the switch
    left the Settings screen in the redesign, §85). Field workers would then need a code
    app, and their password-only sessions end once. Recommended before the graded run;
    Julian decides (`docs/RUNBOOK.md`, launch checklist).
- **Password hashing on worker threads.** Every bcrypt hash and compare runs in a small
  pool of worker threads (`src/services/passwordHash.js`: one thread per spare core, at
  most two, so production's two vCPUs get one hashing thread and the main thread keeps
  the other core). Stored hashes are unchanged (bcryptjs `$2`, no rehash). The pool is
  also the process-wide gate: one check per thread, 32 may wait, and anything beyond
  answers 503 `busy` with Retry-After 5 ("Signing in is busy"). Unknown-email checks
  (the timing dummy) go through the same gate. If a worker cannot start, hashing falls
  back to the main thread rather than failing sign-in. Measured: 8 compares at cost 10
  stalled the main thread 679 ms before, at most 2 ms through the pool.
- **Visitors get a signed CSRF cookie instead of a session row.** A visitor's form now
  carries a signed double-submit token: a random value in an HttpOnly, SameSite=Lax
  cookie (`srca.csrf`, `__Host-srca.csrf` in production, 24 hours, renewed whenever a
  form is shown) and `HMAC(SESSION_SECRET, 'srca:csrf:v1:' + value)` as the form's
  `_csrf` (`src/middleware/csrf.js`). Before, every cookieless GET of `/login`,
  `/contact`, `/get-involved`, `/donate`, `/invite` or the portal inserted a 24-hour
  row into `session`. A session row is now written only when a POST must keep something
  (a sign-in, a sent-back form's answers, a flash message), and POSTs are rate-limited.
  Signed-in people, and a sign-in still at the code step, keep the session-bound token,
  and a visitor token is never accepted from a signed-in session (no cookie-tossing CSRF
  against staff). Forms still work without JavaScript, and a form left open overnight
  still sends. The privacy page and `docs/PRIVACY_POLICY.md` list the new cookie.
- **A password-only session cannot set up a code app.** `/mfa`, `POST /mfa` and
  `/mfa/recovery` for a signed-in session without a code (only a password-only field
  account has one) end that session and redirect to `/login`, so setting up a code app
  always follows a fresh password step.
- **Absolute session lifetime.** Sign-in stores `session.signedInAt`, and a session ends
  7 days after it for staff and 90 days after it for field-only accounts, however often
  it is used (`STAFF_SESSION_ABSOLUTE_MS`, `FIELD_SESSION_ABSOLUTE_MS` in
  `src/middleware/auth.js`), on top of the idle limits (12 hours, 30 days). Sessions
  from before the change are stamped on their next request, not ended.
- **`__Host-` cookie names in production.** The session cookie is `__Host-srca.sid` and
  the visitor token `__Host-srca.csrf`, so no other host under the domain can set or
  shadow them; development and tests keep `srca.sid` and `srca.csrf`, because a
  `__Host-` cookie must be Secure and local http cannot set one. **Carry-over:** until
  2027-02-15 (now 2027-03-02, computed from the deploy day, §97) a cookie still under the old name `srca.sid` is carried over once (the
  response sets the new cookie and clears the old one), so the deploy signs nobody out
  and queued field posts keep syncing; after that date the old name is only cleared.
  Production forces `cookie.secure` on every session, old stored ones included. After the
  deploy, the live site's cookies should show `__Host-srca.sid` (Secure, HttpOnly,
  SameSite=Lax, Path=/, no Domain).
- **Open redirect closed.** `safeNext` checks the path it returns after the URL parser
  has removed dot segments, so `/..//evil.example`, `/%2e%2e//evil.example` and the like
  no longer come out as `//evil.example`; such a `next` sends the person to their home
  page.
- **Sign-in tells nobody which emails exist:** an unknown email, a wrong password, a
  disabled account and a locked real account (right password included) get
  byte-identical answers, with and without `next=/field/` (`tests/api/auth-hardening.test.js`).

**Caching**

- `/admin` and `/api/admin` responses are `private, no-store`: JSON, redirects and
  downloads as well as pages. The sign-in pages are `private, no-store` (they were
  `no-store`). A page that prints a form token is `private, no-store`; a page without a
  form stays `no-cache`.
- Any response that sets a cookie is made private: `public` becomes `private` with the
  same lifetimes, and anything not already private or no-store becomes
  `private, no-store`. The field app's bootstrap keeps `private, no-cache` with ETag
  revalidation.
- **Short public caches** (`src/services/shortCache.js`, per instance, production only,
  so tests and development see changes at once): `/api/public/results` and
  `/api/public/map-pins` for 10 seconds (under their own max-age of 30 and the tour's
  30-second poll), and the inquiry form's public project list for 30 seconds (it was
  queried on every public GET, 404s included; the project is checked again when the form
  is sent).
- Public media answers go out without the session cookie (the session is not touched),
  so a shared cache may keep them for the same 5 minutes as before (`public,
  max-age=300` with a strong ETag); private media stays `private, no-store`.

**Limits against floods and bots**

- **Email caps**, counted from `email_log` so they hold across instances and restarts
  (`src/services/emailCaps.js`, checked in `sendEmail`): the inquiry auto-reply 2 a day
  per address and 40 an hour in all; applicant and submission confirmations 5 a day per
  address and 40 an hour; portal link emails 6 a day per address and 40 an hour. **The
  staff alerts share one budget:** new inquiry, field app help, entries to review and new
  application emails count together, at most **30 an hour to each person** whatever they
  are about (`STAFF_ALERT_TEMPLATES`, `4e87168`; separate budgets would let a flood of
  two forms fill an inbox twice as fast). The Monday weekly summary is never capped. Over
  a cap the email is not sent (status `capped`, no `email_log` row, a warning in the
  log) and what it was about is stored as usual; the CRM sets `auto_reply_sent_at` only
  for an email actually sent or logged. Greetings use the typed name only when it is at
  most 4 words and 40 characters. The caps are off under `NODE_ENV=test` unless a test
  turns them on. A field worker's Contact us messages are further limited to one staff
  email per 15 minutes (§93).
- **Backstop rate limit:** 600 requests a minute per IP for visitors who are not signed
  in, on everything without a limit of its own (pages, `/api/public`, the session API,
  404s). Static files, media, the field sync and the health probe are not counted. No
  RateLimit headers; a 429 has Retry-After. Signed-in people are not counted (the audit
  suggested keying by user, but staff screens such as Data → Tables and the editor's
  source lookups burst past 600 a minute, and a session already took a password, plus a
  code for staff).
- **Media under load:** a per-IP budget of 512 MB a minute, charged from the stored size
  before any bytes are read (304s cost nothing); at most 3 file reads at once per
  instance, the rest waiting in line (503 past 200 waiting or 15 seconds); public files'
  bytes kept in a 64 MB in-memory cache keyed by id, variant and hash, with the
  visibility check still run on every request, so a withdrawn photo stops at once. The
  audit's "30 full-size pictures a minute" was rejected: it would break the home page
  tour for everyone behind one carrier or campus address.
- **Portal progress reports:** 20 an hour per IP and 10 per portal link, checked before
  anything is read; the link and then the milestone are checked before the body, files
  are read only when the milestone takes a report right now, and public multipart
  parsing (applications and reports) runs at most 4 at a time per instance.
- **Pictures over 40 megapixels or 16,384 px on a side** are refused (422
  `unreadable_image`), so a small "decompression bomb" never reaches staff browsers.
- **No RateLimit headers on per-email limits** (`formsPerEmail`, `portalLinkPerEmail`):
  their count is shared by everyone who types that address, so it showed whether someone
  had used it recently. The per-IP halves still send theirs.

**Crawlers, headers and errors**

- **`public/robots.txt`:** the public site is open; `/admin`, `/field`, `/api/`, `/login`,
  `/mfa`, `/invite`, `/logout`, the applicant portal, media with a query string and
  `?edit=` / `?preview=` addresses are disallowed. Blocking AI training crawlers was left
  to SRCA (a reach-versus-control choice).
- **`X-Robots-Tag: noindex, nofollow`** on the staff, field, sign-in, applicant and API
  addresses (`src/middleware/headers.js`), plus a robots meta tag in the field app's
  shell, whatever a crawler makes of robots.txt.
- **`/.well-known/security.txt`** (RFC 9116): `Contact:` the `MAIL_REPLY_TO` address,
  else `MAIL_FROM`'s; `Expires` 180 days after start-up, so every deploy renews it and it
  stays under the RFC's one year; `Preferred-Languages: en`; `Canonical`.
- **`Permissions-Policy`** on every response, static files included: camera and
  geolocation for this site only (the field app's photos and "Use my location");
  microphone, payment, USB, serial, HID, Bluetooth, MIDI, display capture, magnetometer,
  gyroscope and accelerometer off.
- **Uniform errors:** only `HttpError` messages reach clients; a library error gets the
  generic text and a code from its type (`invalid_json`, `too_large`,
  `unsupported_type`). OPTIONS, TRACE and other unused methods get the normal 405 with an
  `Allow` header. express.static's folder redirect is off (`/css` is a plain 404); the
  bare `/field` is an explicit empty 301 to `/field/`, and `/field/` itself serves the
  app (a redirect loop there was found by the e2e suite and fixed, `03592f2`). Every
  redirect is bodiless.
- **NUL characters** are stripped from every parsed body and query string
  (`src/middleware/input.js`) and from the public forms' multipart fields. A Postgres
  refusal of a client value (22P05, 22021, 22P02, 22001, 22003, 22007, 22008) is 400
  `invalid_input`, never 500, and is logged as a warning with its SQLSTATE so a bug of our
  own is not hidden. The log no longer records a Postgres error's `detail`, `where`,
  `hint`, `internalQuery` or position, which quoted what the visitor typed.
- **Statement timeout:** the app's database connections set `statement_timeout` 30 s and
  `idle_in_transaction_session_timeout` 60 s in the startup packet (`src/db.js`). A
  cancelled statement (57014) or a full pool answers 503 `unavailable` ("try again
  shortly"). Scripts that use `DB_ADMIN_URL` are not affected.
- **University board records are described only to `board.view`** in the content
  sources API (`describeSource`): open problems, applications, milestones and board
  files; a viewer gets the empty "unknown source" answer. An editor's source for a board
  file links to its application, or to the milestone its report came with (`0a45b00`).

**Unchanged, and not done**

- §42's 52 MB nginx body limit and `npm run zip` (tracked files only) are unchanged;
  narrowing nginx per address is a later item, to be checked with `nginx -t` first.
- Deferred: emailing the owner and admins on a lockout or on a wrong code after a right
  password; a Team "Unlock now" action; escalating code locks; collapsing the activity
  rows of unknown-email attempts; keeping CRM system notes that name board decisions
  from viewers; trusting Cloudflare's address ranges instead of a hop count; the
  MapLibre 5.24.1 update (it needs a network install).
- **Accepted residual risks:** the per-IP sign-in limit (30 failures per 15 minutes)
  also covers the code re-check, so someone on the same public address can stop a
  signed-in admin there from confirming a code for up to 15 minutes; the backstop is
  shared by everyone behind one NAT, so a scanner on the presenters' network could get
  public pages answered 429 for up to a minute (signed-in staff are not counted); under
  a sign-in flood real people get "Signing in is busy" once the 32-place queue is full,
  instead of the whole site stalling.
- **For Julian, outside the code:** keep Cloudflare's apex DNS-only (not proxied) for
  the graded run, because the app trusts exactly two proxy hops and every per-IP limit
  would otherwise be shared by everyone on one Cloudflare edge; consider an AWS Budgets
  usage alert on data transfer out as the backstop against a denial of wallet on
  `/media`; and the ALB settings (drop invalid header fields, answer only the site's own
  host names) from the audit's notes.

Tests: `tests/api/auth-hardening.test.js`, `tests/api/password-hashing.test.js`,
`tests/api/harden-surface.test.js`, `tests/api/harden-uploads.test.js`,
`tests/api/zip-bundle.test.js` (main's zip script in a throwaway repository), and the
auth, CSRF, forms, production, public pages, pages, budgets and health tests updated.

## 93. Defaults chosen by the integration fixers (2026-12-02 night)

*Claude's default while Julian was unavailable (2026-12-01 night), to be confirmed.*
After the lanes were merged, four fixers worked through what the merge left (field,
projects, shell and website, CRM, team and data), and the integrator joined a few
lanes' choices into one behaviour. These are the choices they made that change what
someone sees or gets; each is reversible.

| Default | Where | To change it |
|---|---|---|
| **One Contact us email per sender per 15 minutes.** A field worker's later messages inside that gap are still stored as New and counted by the Team badge; staff see them under Team → Field app help, but no extra email goes out. Before, one field account could set off hundreds of staff emails | `HELP_EMAIL_GAP_MINUTES` in `src/services/field-help-intake.js` (`notifyHelp`); `tests/api/field-help-intake.test.js` | Code constant |
| **A Contact us message the server refused** is listed on the field app's Contact us screen ("This message couldn't send.") with **Send again** (a copy with a new id, so it is stored once) and **Delete** (asks first: "Delete this message?"). Before, it stayed in the phone's outbox as an error for ever, keeping the error banner and the menu dot on. Refused reports and photos still have no such screen | `public/field/screens-menu.js`; `tests/e2e/field-contact.spec.js` | Code |
| **Three new draft Pijin strings** for that screen: `contact.notSent` "Disfala toktok no save go.", `contact.sendAgain` "Sendem moa", `contact.deleteTitle` "Torowem disfala toktok?" | `public/field/strings.json` (still `"draft": true`, §67) | SRCA's team checks them with the rest of the Pijin |
| **Projects on the website saves like the project page:** On the map publishes the pin at once, and the public map keeps it hidden until the project has an approved entry; the list says "Hidden on the public map until it has an approved entry". Before, that screen refused a project without an approved entry while the project page's Featured switch accepted it | `src/services/project-website.js` (`123b561`) | Code |
| **The weekly summary counts entries with the Projects badge's own rule**, so approved entries with new photos to decide are included | `src/services/notify.js` (`1e86bf7`) | Code |
| **The Dashboard's visits card counts Solomon Islands days**, the same figures as Spending & traffic (`pageViews.dashboardViews`), and its cost card uses Spending's estimate and budget; "connected" means a successful copy from AWS | `src/services/dashboard.js` | Code |
| **A field app help picture opens only for admins (`team.manage`) and its sender**; editors, viewers and other field accounts get 404 | `src/routes/media.js` (`4d74f01`); `tests/api/media-serving.test.js` | Code |
| **A contact's history shows a University board application without a link** to anyone who can't open the board (viewers), instead of a link that answers 403 | `src/routes/admin/inquiries-contacts.js` (`83f8486`); `tests/api/crm.test.js` | Code |
| **A viewer's Website editor no longer asks the server how many changes are unpublished** (it got 403 on every page); the count stays hidden for viewers, as before | `public/js/admin/editor.js` | Code |

**Open, for Julian to decide** (left as built):

- An edit to an automatic email shows in Activity history as a website change ("Published
  website text or an image", under the Website chip), although its link opens Inquiries →
  Automatic emails. Moving it would change the editor's website-only scope and Undo.
  Since the final sweep it reads "Changed an automatic email's wording" under Inquiries;
  the action, its filter chip and Undo are unchanged (§96).
- A viewer or Website editor who opens `/login?next=/field/` lands on `/admin` rather
  than the field app's gate ("This account can't use the field app."), which opening
  `/field/` directly shows. The final sweep added a one-time note there (§96, R-1).
- After Send, the field app says "Saved. It sends when there is signal." even when it is
  online (the prototype says "Sent"). Settled by the final sweep: it says "Sent." once the
  entry reaches the server, and "Saved…" offline or if the send fails (§96).
- The cost category is "File storage" where the brief says "photo storage" (§87).

## 94. Contact us in the field app: one email per sender per 15 minutes, and Send again or Delete for a refused message

*Claude's default while Julian was unavailable, 2026-12-02; to be confirmed by Julian.* The
same two defaults are rows of §93's table; this section gives the reasons.

- **One staff email per sender per 15 minutes** (`HELP_EMAIL_GAP_MINUTES` in
  `src/services/field-help-intake.js`). Every Contact us message is stored and counted in
  Team → Field app help's badge at once; only the email to staff waits: a second message
  from the same worker inside the 15 minutes is not emailed, and the next one after them
  is. This stops one worker's queue of offline messages, or a stolen field session, from
  flooding the team inbox, and the staff alert cap (30 an hour per person,
  `src/services/emailCaps.js`) still applies on top.
- **A refused message is listed on Contact us** with **Send again** (a copy with a new id,
  so the server never treats it as the refused one) and **Delete** (asks first). New draft
  Pijin strings: `contact.notSent`, `contact.sendAgain`, `contact.deleteTitle`
  (`public/field/strings.json`), to be checked by a Pijin speaker.

## 95. The final sweep's admin defaults (2026-12-02)

*Claude's defaults from the final sweep, to be confirmed by Julian.*

- **Staff replies are capped** (`crm_reply` in `src/services/emailCaps.js`): 20 a day to
  one address and 60 an hour in all, far above a real day's replies. Signed-in staff have
  no other rate limit, so without it a stolen editor session could send unlimited
  SRCA-signed email to any address. A capped reply is refused (429) with nothing saved.
- **University board lines in a contact's history are for people who may open the
  board** (`board.view`): a viewer no longer sees applications, decisions or progress-report
  notes there. The board's notes are recognised by their fixed wording
  (`crm-model.js isBoardNote`), which also matches every note already stored, so no
  migration was needed; `tests/api/crm.test.js` checks each writer's text.
- **Deactivate, Reactivate and Data → Tables → Settings ask for a sign-in code from the
  last 15 minutes**, as role changes already did; Sign out everywhere and withdrawing an
  invite (which only take access away) do not.
- **One 12-hour clock** in the admin ("Dec 2, 2026, 8:07 PM"; "Today, 8:07 PM"), from
  `src/admin/format.js`, and one word per state: **New**, **Late** (the Dashboard said
  "Overdue"), **Indicator**.
- **Lists beside a detail panel** (Team, University board, Activity, Contacts) use two
  columns from 80rem instead of 64rem; below it the chosen item shows under the list
  (Contacts: in place of it, with All contacts to go back).

## 96. The final sweep (2026-12-02 night): what it checked, the design tokens, field upload caps, and a withdrawn migration

*Claude's defaults while Julian was unavailable, to be confirmed by Julian.* Before the
hand-over Julian asked for one sweeping review of the whole redesigned release. §94 and
§95 record the sweep's Contact us and admin defaults; this section records the rest.

**What the sweep checked.** Five reviews ran over the redesign with the hardening merged in
(`be19c17`), each on its own throwaway database and local server:

- **Design consistency:** the public site, the sign-in pages, the admin and the field app
  against the brand guide and the two approved prototypes: colour tokens, fonts and
  sizes, focus rings and every kind of control, High contrast included.
- **Security, from the code:** every new or changed route, service, view and client
  script, read for permissions, CSRF, XSS, other people's records, mass assignment, SQL,
  CSV, redirects, uploads, private locations and contact details, and email headers.
- **Security and bots, black-box:** a production-mode instance attacked from outside as a
  visitor, each staff role and field accounts (a password-only one included), with every
  outside call refused: what a bot can fill, slip past or learn about the stack.
- **Functional tests of everything:** the admin as an admin, an editor and a viewer; the
  field app as two workers; every public page and form with and without JavaScript; the
  University board and the applicant portal end to end.
- **Loose code:** unused files, routes, views, CSS, exports and CMS blocks; help texts,
  comments and docs that named removed screens; tests that tested nothing.

Each finding was checked again by a second reviewer, who tried to prove it wrong, before
anything was fixed: 132 held (0 critical, 2 high, 26 medium, 104 low); the rest were
already fixed, by design, or refuted. Four fixers then worked by area, each in its own
worktree (field app; admin Projects and Website; the rest of the admin; public site,
sign-in, portal and infrastructure), and their branches were merged one at a time. The
merged tree passed the full API suite (1756 tests) and the full end-to-end suite (123
tests). The end-to-end server now starts with outside hosts blocked
(`tests/e2e/helpers/server.js`), so a fresh test database no longer fetches holidays at
boot.

**The canonical design tokens.** The sweep wrote one design spec (kept in the sweep's
notes, outside the repository) and the CSS now follows it; the values below are the ones
in the `:root` of `public/css/site.css`, `admin.css` and `public/field/field.css`.

- **One core palette on every surface:** `--deep` `#041e26` (dark surfaces) and
  `--deep2` `#0b3540`; `--lagoon` `#5fd3c6` **only on dark** (1.7:1 on white); `--coral`
  `#ff6b57` (public CSS writes `var(--accent)`, which Website → Brand can override) for
  **fills and lines only**, never text on light, with `--on-accent` `#2b0d07` text on it;
  `--sand` `#efe6d3`; `--paper` `#fbfcfa`; `--ink` `#0b2f38` for text and focus on light;
  `--muted` `#557079`; `--text` / `--text2` `#e8f2f0` / `#a7c3c1` on deep; `--line`
  `#d3e0dd` (decorative, never a control's only edge); `--error` `#b3261e`. The logo's
  colours stay in the logo files.
- **New tokens:** `--placeholder` `#557079` on all three surfaces (its own token because
  High contrast turns `--muted` near-black, and a placeholder in ink looks typed); in the
  admin `--control-line` `#8fa7a3` (ink in High contrast) for secondary buttons, chips
  and segments, `--off` `#3d4f53` on `--off-bg` `#edf1f0` for Archived, Spam and Off,
  `--card-pad` 1.25rem, and `--chart` `#2a78d6`.
- **Fonts:** Figtree on the public site and the admin, Instrument Serif only for public
  display headings, and the system font in the field app (no web fonts on a phone that
  pays for data). Admin text is never below 1rem.
- **Focus:** a 2 px ink ring on light and lagoon on dark; 3 px in the field app.
- **One of each control:** a primary button (accent fill) for the one main action and
  every form submit; a secondary button for everything else, Cancel and Back included,
  and for Search, Find and Show; a danger button in `--error` (new in the field app,
  `.btn--danger`); the action before Cancel in admin and public dialogs (the field app's
  sheet keeps the prototype's [Keep][Yes]); the native select; read-only and disabled
  boxes on sand, keeping their muted bottom edge; invalid boxes with an `--error` edge;
  checkboxes and radios in ink; the admin's base switch as the only switch; filter chips
  as links with `aria-current`; a chosen segment in deep with white text; one `.badge`
  (New and Late red, On the website green, Archived grey); every admin page header from
  the page-header partial with the chevron back link; the white logomark on every dark
  bar, the field app's top bar included.
- **The public look changed on purpose in four places** (DP-1 to DP-4): the forms line up
  with the page's left edge; a project page's card titles (Photos, Results, Progress) are
  Figtree, not the display serif; "Help with this project" is a coral primary button on
  the project cards; Our impact's cards show the Example badge first. Also visible: Our
  impact's filter chips are 44 px tall, and field update types are neutral badges.

**Field upload caps** (`FIELD_QUOTA` in `src/services/field-quota.js`): each field
account may upload **500 files (photos and Contact us pictures) or 500 MB, and send 20
Contact us messages, per 24 hours**. *Claude's default while Julian was unavailable, to be confirmed.* The 600
requests per 15 minutes on the field API still let one account, or a lost phone still
signed in, store about 7 GB of photos an hour, enough to fill the database volume; these
caps sit far above a real day's work (a big event is a few hundred photos of about 300 to
500 KB). Over a cap the server answers 429 `upload_quota` or `too_many_messages` with
Retry-After 3600, and the phone keeps that item queued and holds back only that kind
until then, so posts and the download of projects carry on and nothing is lost
(`public/field/sync.js`; `tests/api/field-photos.test.js`,
`tests/api/field-help-intake.test.js`, `tests/e2e/field-app.spec.js`).

**`/login?next=/field/` for an account without the field app (R-1).** A viewer or
Website editor who signs in from the field app's link still lands on `/admin`, which now
shows a one-time note: "This account can't use the field app, so you're in the admin
instead. Ask an SRCA admin if you need the field app." (CMS block
`auth.login.no_field_notice`; `tests/api/auth.test.js`). *Claude's default, to be
confirmed:* the alternative is to honour `next=/field/` and show the field app's own gate.

**The migration that deleted 35 retired website text blocks was withdrawn.** The sweep
removed the declarations of 35 blocks that no page shows any more (the project page's
goals, check-in plan, check-ins, stories and business headings, Our impact's "How we
count this" words, the old University form heading and About's location fact; LC-1) and
added `db/migrations/2026-12-04-unused-cms-blocks.sql` to delete their rows. That file
is **deleted and must not be applied**: the brief keeps existing data, and §49 keeps
retired words with their history. Their rows stay in the database; the Website editor no
longer offers them, because only declared blocks are listed; and the app logs them at
boot as blocks no page declares any more (`src/services/cms.js`). `tests/api/cms.test.js`
names the 35 keys and checks none is declared.

**Also settled by the sweep:** §93's open items on the field app's toast after Send ("Sent."
once the entry reaches the server) and on automatic-email edits in Activity history
("Changed an automatic email's wording", under Inquiries).

**Open, for Julian:**

- Confirm the field upload caps, the R-1 note, §94 and §95.
- §15's form limit of 5 accepted posts an hour per IP is unchanged; graders on one
  classroom network share it. Raise it or keep it.
- A Try again or Delete screen for a field entry the server refused (Contact us has one,
  §93); the old unused retry code was deleted.
- SRCA writes the meaning and counting rule for the six real indicators.
- The demo seed's example numbers on Home and Our impact (48, 3 and 12, with the Example
  badge): keep or remove.
- `node server.js` on a fresh local database still asks the holiday API once at boot;
  seed the holidays or skip that fetch outside production.
- A Pijin speaker checks the new field app and admin strings.

## 97. The build session's verification fixes (2026-12-02 morning)

The build session verified `admin-field-redesign` at `684b70f` before the deploy. Each
finding was confirmed by a second checker. Five fixers then worked by area (database
and migrations, field app, public site, sign-in, insights), each in its own worktree,
and their branches (`bfix/db`, `bfix/field`, `bfix/public`, `bfix/auth`,
`bfix/insights`) were merged one at a time. Each entry below says whether it fixes
a finding from that review (*Build session verification, 2026-12-02*) or is a choice
made without Julian (*Claude's default, to be confirmed by Julian*). The two deploy
findings (checking `MAP_TILES_URL` before it reaches the instances, and a deploy block
that smoke-tests the placeholder site and misses a failed deploy) belong to the build
session's `infra/` and `docs/RUNBOOK.md` and are not part of this section.

### Database and migrations (`bfix/db`)

- **Redesign migration item 10 (project indicators), amended before production applies
  it.** *Build session verification, 2026-12-02; that the added numbers are optional and
  come last is Claude's default, to be confirmed by Julian.* Besides the numbers each
  project's active check-in rules ask for (Required unless the number adds up), every
  number the project already has in an approved, non-example entry becomes an indicator.
  These come after the rule numbers, ordered by metric id, and are never Required. A
  number a rule asks for keeps the rule's place and Required. Reason: the loader-made
  production projects (`scripts/load-srca-projects.mjs`) keep their headline figures in
  one approved baseline entry that no rule asks for. Without this, school-fees would lack
  `people_served`, wash-stations would lack `wash_stations_built`, and food-support,
  local-building-crews and microloans would have no indicator at all. The Entry form only
  accepts a project's indicators, so field staff could not record SRCA's headline numbers
  until an admin ticked them. The step still runs only while `project_indicators` is
  empty. The file's sha256 changed (it was `32cf16ca…`); production has not applied it.
  A local database that recorded the old file keeps its old indicators until
  `npm run db:reset`, because `db-migrate.mjs` matches by name only. Test:
  `tests/api/redesign-migration.test.js`.
- **`db-init --migrate` waits at most 5 seconds for a lock.** *Build session
  verification, 2026-12-02.* Every migration runs with a 5-second `lock_timeout`
  (`SET LOCAL` at the start of its transaction; a file's own `SET LOCAL lock_timeout`
  still wins), and the runner prints the file's NOTICEs and WARNINGs. Reason:
  `2026-12-01-website-image-framing.sql` (main's copy, left unchanged) sets no
  `lock_timeout`. One idle-in-transaction session reading `media` would otherwise stall
  its `ALTER TABLE` without limit, and every picture and CMS read would queue behind it.
  Stopping the runner does not cancel the wait on the server. On a lock timeout nothing
  is changed and the runner says to look for "idle in transaction" in
  `pg_stat_activity`; run the file again when that session has ended. Test:
  `tests/api/db-migrate.test.js`.
- **`server.js`'s start-up check covers triggers as well as columns.** *Build session
  verification, 2026-12-02.* `2026-12-03-users-last-seen-updated-at.sql` adds no column,
  so `missingTriggers()` reads `users_set_updated_at`'s definition (it must mention
  `last_seen_at`). The app refuses to start without that file and names it.
  Consequence: that file must be applied **before** the redesign deploy, right after
  `2026-12-02-admin-field-redesign.sql`, no longer "before or after" (this replaces §90's
  wording). Test: `tests/api/production.test.js`.

### Field app (`bfix/field`, field app 2.0.3)

- **A session the server ended clears the phone's cached data.** *Build session
  verification, 2026-12-02 (refines §10.7 rule 7 and §10.10); showing "This account
  can't use the field app" rather than "You are signed out" for lost access is Claude's
  default, to be confirmed by Julian.* Sometimes SRCA itself answers that the cached
  person's session is over: a 401, or `/api/auth/session` returning `user: null`, after
  Deactivate, Sign out all devices, a password or code reset, or the idle or absolute
  session limits. Or it answers that the person can no longer use the field app: their
  roles lack field, or the field API returns a 403. In that case the phone runs
  `clearCachedData` (projects with their exact points and addresses, entries, history,
  the bootstrap with the map tile URL and key, the thumbnail cache) and shows the gate:
  "You are signed out", or for lost access "This account can't use the field app" (that
  server session is still valid, so "signed out" would be wrong). This happens both on
  opening the app (`confirmCachedUser`) and in any sync (`forgetEndedSession` in
  `public/field/sync.js`). Every outbox and draft stays and sends after the next sign-in,
  which also downloads the projects again. So rule 7's "stop and keep everything" now
  means keeping everything the person made. Nothing is dropped without an answer from
  SRCA (no signal, a timeout, a 5xx, a portal page), so §10.10's "expired session while
  offline: work continues" still holds. A phone that never comes back online keeps its
  data; there is no offline time limit. Map tiles in the browser's own HTTP cache cannot
  be removed from a script. The gate replaces the old "Sign in to send your saved posts"
  banner (the earlier mention of that link in this file is history). Test:
  `tests/e2e/field-session-ended.spec.js`.
- **The daily photo allowance is checked atomically.** *Build session verification,
  2026-12-02.* The early check before the body is read (`routes/api/field.js`
  `photoQuota`, and the Contact us pre-check) cannot know the file size or see uploads
  still in flight, so photos sent at once could together pass 500 photos / 500 MB. The
  binding check now runs inside the transaction that inserts the media row, under a
  per-account transaction advisory lock (`srca.field.upload_quota:<userId>`). It counts
  the window again and refuses when count + 1 > 500 or bytes plus this file > 500 MB. A
  photo gets 429 `upload_quota` with Retry-After, and the phone keeps it. A Contact us
  message is kept without its picture. A resend of a photo that committed while it waited
  is still a 200 duplicate. The cap is now strict, where before the photo that crossed it
  was accepted. One account's uploads queue only for the insert itself, and other
  accounts never wait. Tests: `tests/api/field-photos.test.js`,
  `tests/api/field-help-intake.test.js`.
- **Wi-Fi only is ignored where the phone can't report its network type** (restates
  §13's note, which stands; final sweep FP-3). *Claude's default, to be confirmed by
  Julian: a deliberate change from spec §10.7 rule 6.* Rule 6 counts an unknown
  connection as "not Wi-Fi", so photos wait. That still applies wherever the browser
  reports a type: on Chrome on Android any `connection.type` other than `wifi` (including
  `unknown`) holds the photos, and Send now and Sync now ask before using mobile data.
  iPhone Safari has no `navigator.connection` and desktop browsers have no
  `connection.type`, so there the rule would hold every photo for good. On those phones
  Settings does not offer the switch and says photos send on any connection
  (`settings.wifiUnknown`); a stored "on" (the admin's `wifiOnlyDefault` or an earlier
  choice) is ignored (`public/field/sync.js` `canTellWifi` / `wifiOnlyHere`).

### Public site (`bfix/public`)

- **"Last approved update" shows only under Ongoing.** *Build session verification,
  2026-12-02 (restores §71 and §49).* On a project page and Our impact, a completed
  project and a planned one no longer show the line; a paused project reads as ongoing
  and keeps it (`src/views/partials/public/data/progress.ejs`). The Our work card keeps
  its own last-update line (brief §6.3). Test: `tests/api/public-progress.test.js`.
- **Privacy and cookies after the redesign.** *Build session verification, 2026-12-02 (a
  change to spec §14's cookie table and §9.4's remembered filters).* The redesign removed
  the old CRM list screen (`src/routes/admin/crm.js` on main), and with it the functional
  cookie `srca_admin_prefs`, which spec §14 required and §18 points to for "IS 403:
  cookies". No staff list remembers its filters any more: Inquiries → Messages and
  Contacts take their filters from the address only. This replaces §31's bullet "The
  remembered filter (`srca_admin_prefs`, §14)…" (§80 rebuilt that list). The app now sets
  exactly three cookies: `srca.csrf` (the visitor form token, `__Host-srca.csrf` in
  production, `middleware/csrf.js`), `srca.sid` (the session, `__Host-srca.sid` in
  production) and `srca_motion` (the map tour's Reduce motion choice,
  `public/js/map/tour.js`). The privacy policy (`privacy.body` in
  `src/content/pages/privacy.js` and `docs/PRIVACY_POLICY.md` "Policy text") now says "up
  to three cookies" and lists just those. Its "No tracking" paragraph now speaks of the
  public pages ("do not load fonts, scripts or images from other companies") and adds that
  only the pages for SRCA staff and field staff load satellite map images from Esri, which
  sees the viewer's internet address and the map area (§68: `MAP_TILES_URL`'s host is
  allowed only on staff and field app pages, `middleware/csp.js`).
  `tests/api/public-pages.test.js` checks the policy's list against every cookie that
  responses (visitor, sign-in, staff, field) and browser scripts set, so a new or removed
  cookie fails the build until the policy follows. On a live site the `privacy.body` block
  follows the new default at the next boot if nobody has edited it (`refreshUntouched` in
  `services/cms.js`); a block edited by staff needs the same edit by hand (hand-over §5).
- **Field updates carousel: no empty cards** (final sweep DP-7, commit `7d161e9`;
  `src/routes/public.js`). *Recorded by the build session verification, 2026-12-02.* The
  project page's field updates carousel shows an approved entry of any kind only if it
  has a photo the website may show (`v_media_public_usable`) or at least one public figure
  (through `v_public_metrics`). Before, this applied only to photos-only entries. An entry
  whose numbers are all private, or whose photos lack consent, made a tall empty card
  whose kind label (for example "Business numbers") promised numbers. The rule runs after
  the newest 24 approved entries are picked, so a project with many such entries can show
  fewer than 24 cards. Test: `tests/api/public-progress.test.js`, "an entry of any kind
  with no usable photo and no public figure is not an update (final sweep DP-7)".
- **The public look: what else the final sweep changed besides §96's four places**
  (sweep commit `2fbfc68`, `public/css/site.css` and `public/css/tour.css`). *Recorded by
  the build session verification, 2026-12-02.* Besides DP-1 to DP-4, the 44 px Our impact
  chips (DP-14) and the neutral update-type badges (DP-17), the public site, sign-in and
  portal changed in these visible ways: (1) one placeholder colour for every input,
  `--placeholder` `#557079` (5.28:1 on white), where before each browser used its own
  grey; (2) photo cards (`.photo-grid__item`, a `<figure>`) lose the browser's 40 px side
  margin (DP-6); (3) the updates track aligns cards to the top, so a card with numbers and
  no photo is as tall as its words (DP-7); (4) the file picker's button is the public
  secondary pill instead of the browser's grey square (DP-8; `contrast.test.js` learned
  `::file-selector-button`); (5) the University Apply form's group legends are 20 px / 700
  with 28 px between groups (DP-10); (6) read-only and disabled public inputs are sand,
  keep their muted bottom edge, and a disabled one shows a not-allowed cursor (DP-11);
  (7) the portal's file lists use solid bullets, even nested in numbered lists (DP-12);
  (8) sign-in cards end the same 28 px above their bottom edge on every screen (DP-13);
  the MFA set-up key sits on its own line, and step 3's label is regular weight like
  steps 1 and 2 (DP-20); (9) the map tour's primary button and "Help with this project"
  hover with a 3 px accent ring instead of a brightness change or nothing (DP-15);
  (10) the photo slider's frame and the update cards' photo wells are the pale teal
  `--media-bg` `#dcecea` (was beige `#e9e2d3`) before a photo loads, the slider arrows
  hover in `--note`, and the slider, updates track and tour help link focus rings are
  2 px with a 2 px offset (DP-16). The dead rule groups removed (DP-23 / LC-18) change
  nothing on screen: no view or script uses those classes.

### Sign-in (`bfix/auth`)

- **Account-wide password ceiling** (keeps §44's password-only field accounts).
  *Build session verification, 2026-12-02; the limit of 30, the 24 hours and the admin
  email are Claude's defaults, to be confirmed by Julian.* Wrong passwords are still
  locked per account and address (`signInThrottle.js`). On top of that,
  `src/services/users.js` counts every wrong password for an account across all
  addresses over the last 24 hours. It reads the `auth.login_failure` / "wrong password"
  rows that sign-in already writes to `audit_log`, so the count holds across instances
  and restarts with no schema change. Only failures after the account's latest completed
  sign-in count. At 30, a password from an address the account has never completed a
  sign-in from is refused without being checked (audited as a refused try, which does not
  add to the count). Addresses with an earlier `auth.login_success` keep working under
  their own per-address lock; IPv6 is matched by /56 through a hidden `after.ipHash` on
  success rows. The count clears on the next completed sign-in, including accepting a new
  invite from Team (which is also how a password is reset), or as the failures pass 24
  hours. Reaching the ceiling writes one `auth.lockout` (scope `account`) and sends one
  "Many wrong passwords for one account" email (template `sign_in_alert`, editable under
  Inquiries → Automatic emails) to every active admin, at most once per account per 24
  hours, capped at 10 an hour per admin (§99: decided from a count taken after the
  failure is written, also checked on refused tries, and once per run of failures). The ceiling applies to staff accounts too: their
  sign-in code protects the account, but their password is still worth protecting from
  guessing. Every refusal shows the same generic sign-in error. Accepted limits: below 30
  failures a password-only field account can still be guessed at about 5 tries per
  address per lock, and a guesser on the owner's own known address (a shared carrier or
  CGNAT address) is held only by that address's lock. Turning on
  `require_mfa_for_field` remains the full fix and Julian's decision (hand-over §1).
  Tests: `tests/api/auth-hardening.test.js`.
- **GET `/mfa` and GET `/mfa/recovery` never end a session.** *Build session
  verification, 2026-12-02.* For a password-only field session they used to end the
  session and clear the cookie, so any site could sign a phone out with a link. They now
  send the person back to `/field/` still signed in. POST `/mfa` and POST
  `/mfa/recovery` (CSRF-checked) still end the session, so a code app can still only be
  set up after a fresh password step (AUTH-5 holds).
- **Old session cookie carry-over window.** *Build session verification, 2026-12-02.*
  The `__Host-srca.sid` name first reaches production with this deploy.
  `middleware/auth.js` now defines `HOST_PREFIX_DEPLOYED_ON` = 2026-12-02 and
  `LEGACY_COOKIE_UNTIL` = that day + the 90-day field-only absolute session lifetime =
  **2027-03-02** (it was a hand-picked 2027-02-15; this replaces §92's date). A cookie
  still under the old name was last renewed before the deploy, so it lapses within the
  30-day field idle limit; the 90 days cover that even for a deploy up to two months
  late. After the date the old name is only cleared, so a cookie planted under it
  (without `__Host-` protection) can never become a session. If the deploy slips past
  2027-01-31, move `HOST_PREFIX_DEPLOYED_ON` to the real day.
- **Data → Tables asks for a fresh sign-in code to read as well as to change.**
  *Build session verification, 2026-12-02; Claude's default, to be confirmed by Julian
  (it changes §9.14's rule that only sign-in tables ask, and §34).* Most tables hold
  personal details (contacts, inquiries, field workers, exact places, the audit trail),
  and the CSV downloads already asked. So every Data → Tables row screen and every
  `/api/admin/data/:table…` route, including GET and the `?pick=1` reference lookups, now
  needs a sign-in code from the last 15 minutes (`requireRecentMfa`). Only the list of
  tables (names and counts: `/admin/data/tables`, GET `/api/admin/data`) does not.
  Admins working there for longer than 15 minutes confirm their code again, as they do
  for CSV downloads. The `sensitive` flag in `src/admin/tables.js` stays as a marker but
  no longer changes behaviour. Test: `tests/api/data-screen.test.js`.

### Insights and background jobs (`bfix/insights`)

- **The Dashboard's key figures (spec §9.2, IS 403).** *Build session verification,
  2026-12-02; an eighth card rather than a change to an existing one is Claude's
  default, to be confirmed by Julian.* Spec §9.2 puts the course's "meaningful logged-in
  metric" on admin Home: the **median** first staff response for inquiries over the last
  30 days, in business days, with "% answered within 5 business days", and also
  **"Check-ins on schedule"**. §62 moved the median to CRM records → Replies and
  Check-ins on schedule to Projects → Progress; the redesign (§75, brief §2.9) removed
  both screens. Data's "How fast the team replies" was built to the brief's wording, an
  **average** (the mean) for the chosen period, while `REQUIREMENTS_STATUS` and
  `ADMIN_NAVIGATION` still said the median lived there, and "Check-ins on schedule" was
  shown nowhere. Both figures now follow the spec, where the spec put them: admin Home is
  the Dashboard, so it gets an eighth card, **Key figures** (`src/services/dashboard.js`
  `dashboardMetric`, `views/admin/dashboard/_metric-card.ejs`), shown to everyone with
  `insights.view` (admins, editors, viewers):
  - the median working days from an inquiry's arrival to the first staff reply, over the
    real (not spam; examples only while shown) inquiries that arrived in the last 30
    staff days and were answered. Working days are Monday to Friday less the stored
    public holidays (`businessDaysBetween`, counting (from, to], so a same-day reply is
    0). Next to it, the % answered within the reply limit (Settings, default 5 working
    days), counted over those answered plus those past the limit unanswered; ones still
    in time are left out, as §9.2's original rule had it;
  - **Check-ins on schedule**, restored: `overallOnSchedule()`, (done + submitted) ÷
    (done + submitted + overdue) over tracked check-ins of active projects due in the
    last 12 months, examples only while shown. With nothing due it reads "No check-ins
    due yet".

  The card links to Data on the same 30 days (`/admin/data?range=30d`). Data keeps the
  brief's average for the chosen period, labelled "average first reply"; its note says it
  is the mean over the messages answered in the period, gives the median beside it, and
  says the Dashboard shows the median over the last 30 days. Both screens use one
  function, `replySpeed` in `src/services/insights.js` (now returning `medianDays` too),
  so on the last 30 days their counts and share match. **Not brought back:** §9.2's
  separate "Check-ins overdue" card (overdue check-ins are in field workers' To do and the
  weekly summary) and a separate red "waiting over 5 business days" card (the Inquiries
  card's Late badge). Tests: `tests/api/insights.test.js`, `tests/api/dashboard.test.js`.
- **Shutdown releases a background job's lock hold at once.** *Build session
  verification, 2026-12-02.* A scheduled or start-up job keeps its advisory lock for 2
  minutes after it ends (`MIN_LOCK_HOLD_MS`, so a second instance a few seconds late does
  not run it again). The hold kept its pooled connection checked out. A SIGTERM in those
  2 minutes, such as a rolling deploy right after boot (`holidays.refresh` runs at
  start-up when the table is empty), made `closeDb()` wait for that connection, and
  `server.js`'s 10-second force exit ended the process with code 1. `stopJobs()` now ends
  every hold: it clears the hold's timer and resolves it, so the lock is unlocked and the
  connection returned at once. A run that ends after shutdown began does not hold at all.
  A job still running when SIGTERM arrives still runs to its end, bounded by the
  10-second force exit. Giving up the hold on shutdown is safe: the instance is leaving,
  and every job is safe to run twice (§12). Checked with a real server, SIGTERM 1.5 s
  after the boot job: before, exit 1 after 10.0 s; after, exit 0 after 13 ms. Test:
  `tests/api/jobs.test.js`, "shutdown ends a lock hold at once".

### Not fixed here

- The deploy findings on `MAP_TILES_URL` and the deploy block's smoke test (the build
  session's `infra/README.md` and `docs/RUNBOOK.md`).
- `infra/DB_INIT.md` and `infra/README.md` still say `2026-12-03-users-last-seen-updated-at.sql`
  "may run before or after the deploy" and do not describe item 10's third branch; the
  2026-12-03 file's own header says the same (left unchanged so its sha stays as
  applied). `docs/RUNBOOK.md` still says 2027-02-15. All for the build session.
- No offline time limit for a phone that never reconnects; §9.2's separate "Check-ins
  overdue" card; `docs/CONVENTIONS.md`'s "List" bullet still describes the removed CRM
  API.

## 98. Admins see every project in the field app (Julian, 2026-12-02)

Julian, 2026-12-02: "an admin should see all the projects when they open the field app".
Field staff still see only the projects whose field team they are on (§4, §21.1 #3).

- **Who:** accounts with the Admin role (`seesAllProjects` in `src/services/sync.js`).
  Website editors and View only accounts still cannot use the field app at all.
- **What they see:** every project; example projects only while example data is shown
  (plus any example project they were put on), unlike the admin's All projects list, which
  marks examples instead of hiding them.
  Each project comes with its photos, satellite map, exact address, indicators and approved
  entries, as for a worker on its team.
- **What they can do:** post an Entry, Photos or a Story to any project; the server checks
  the project exists (an unknown id is still a 403 `not_assigned`, so ids can't be probed).
- **What stays their own (Claude's default, to be confirmed):** To do, the Due and Late tags
  and check-in links come only from the projects the admin is on the field team of, so an
  admin's To do isn't every project's work (their own sent-back entries still appear there,
  on any project). An admin's Entry on another team's project neither ticks nor
  automatically covers that team's check-ins (`onFieldTeam` in `src/services/sync.js`); the
  team still owes the update. Add the admin to a
  project's Field team (project page → Field team) to give them its To do.
- **Privacy:** an admin's phone now caches every project's exact spot and address (they see
  them in the admin anyway). It is wiped on sign-out and when the server ends the session,
  as for field staff (§97). THREAT_MODEL notes it.
- **Tests:** `tests/api/field-access.test.js` (an admin sees every project, gets no other
  team's check-ins, can post to any project, is refused an unknown one; an admin on a team
  gets its check-ins) and `tests/api/field-forms.test.js` (an admin not on the team covers
  none of its check-ins; the worker's next entry still takes it). Reviewed by two independent
  checkers, who found and confirmed the check-in link problem fixed here.

## 99. Release verification fixes on `release-redesign` (2026-12-02)

The release branch (`release-redesign`: the redesign at `f8196ba` merged with the deploy
runbook fixes) was verified once more before the deploy. Two findings were confirmed by a
second checker and are fixed here. Both are *Release verification, 2026-12-02*; the
choices marked *Claude's default* are to be confirmed by Julian. No migration changed.

- **The password ceiling's admin alert is decided after the failure is written (§97).**
  `authenticate` decided whether to alert from `ceiling.failures + 1`, the count read
  before the password check. Parallel tries all read it before the others wrote theirs,
  so a burst could pass 30 without any try seeing 30 (reproduced: 28 earlier failures
  and two parallel wrong passwords gave 30 failures and no alert; 60 tries from 12 new
  addresses gave 52 and none). After that every new address took the refused branch,
  which never alerted, so in the usual bot case admins got no email and Activity no
  `auth.lockout` (scope `account`) row, while the owner was quietly refused from every
  new address. Now `alertPasswordCeiling` counts for itself: every wrong password calls
  it after writing its own failure (the last try to write always sees the total), and
  every refused try calls it too (idempotent: two small reads once announced). Under the
  same advisory lock it checks the count and whether this run was already announced.
  - *Claude's default:* "announced" means an account lockout row since the account's
    last completed sign-in and within 24 hours (it was any row in 24 hours), so a new
    run of 30 after the owner signs in the same day is announced again, as the count
    already restarted at that sign-in.
  - *Claude's default:* an over-cap email (10 `sign_in_alert` an hour per admin,
    `emailCaps.js`) is not sent and leaves no `email_log` row, but the row still said it
    was announced for 24 hours. The row now records `adminsEmailed`; when every admin
    was over the cap it also says `emailsHeld` ("Admin emails held back" on Activity),
    and such a row counts as announced for the cap's hour only, so a try after that hour
    sends the emails (with a new row). If some admins were emailed it counts as sent.

  Tests: `tests/api/auth-hardening.test.js` (parallel tries, a burst only a refused try
  sees, a second run after a sign-in, held emails). Docs: `docs/THREAT_MODEL.md`,
  `docs/RUNBOOK.md` (troubleshooting row).
- **The Website editor's page list fits in the window (WCAG 2.4.11).** On a desktop
  (64rem and wider) `.web-pages` was sticky with no height limit; its links and headings
  are about 1100 px tall. On Projects on the website the list spans both grid rows
  beside the table, so with 10 or more projects the view was taller than the list, the
  list stayed pinned, and its last links (Header & footer, then A project's page; on
  taller windows A business's page or Automatic emails) took focus below the window.
  `a11y-staff.desktop.spec.js` failed on every full e2e run and passed alone: earlier
  specs add projects, while a fresh database has 6. Not timing, as had been thought: the
  focused link stayed off screen. Production would list about 14 (6 examples and 8
  programmes). Now the list is capped like the panel beside it
  (`max-height: calc(100vh - 1.5rem); overflow-y: auto`) and the browser scrolls it to
  the focused link; `padding: 0.25rem` keeps the 2 px focus ring and its 2 px offset
  inside the scroll box, which would otherwise clip its sides (`public/css/editor.css`).
  The spec now makes sure 14 projects are listed before it checks that view (creating
  unpublished example projects through the project page when fewer are), and checks
  that the list is no taller than the window whatever the data. Docs:
  `docs/ACCESSIBILITY.md`.

## 100. Several check-ins per project, and picture framing, in the new admin (Julian, 2026-12-02)

*Superseded in part by the final polish (2026-12-02): the Photos type is gone (Entry with "Photos needed", or Story), a removed check-in's late dates are skipped, and "Late" means one thing everywhere (§126).*

*Julian, 2026-12-02 morning*: "Let's go ahead and use the new admin dashboard and field
app layout with a few things to consider. We like on the current admin dashboard that
when creating check-ins, they're a little more detailed so that the admin can set
different types of check-ins that happen at different intervals or maybe a one-time
check-in. And then that should be reflected in the way that the field app functions
specifically when adding an entry and viewing the to-do list. The other thing that we
like is when editing the website and changing photos that it has the framing function so
that we can choose what part of the photo is shown on the website." He also said "as for
the decisions that you need from me, let's push those off for now": every choice marked
*Claude's default* below waits for him, and nothing here is blocked on an answer.

"The current admin dashboard" is the deployed admin before the redesign (`be23010`, with
David's PR #8): its check-in rule form (a name, how often, the kind of update, photos
needed, numbers) and its framing of pictures (§62). The redesign's layout stays (§75);
these two things come into it. They were built in two lanes (`feat/checkins`,
`feat/framing`), each checked by an independent reviewer who fixed what they found, and
merged into `admin-field-redesign`. **No schema change and no migration:**
`project_checkin_rules`, `checkins` and `project_checkin_rule_metrics` already hold
several rules per project, and the four columns of `2026-12-01-website-image-framing.sql`
(§62) hold the framing.

### Check-ins: several per project, each with a type and how often, or once

This reverses §72's one line and its Save taking every other rule out of the plan (§72
says so). It keeps the numbers per project: what an Entry asks for is still **What
workers report**, the project's indicators (§70), not a list per check-in as in the old
rule form. *Claude's defaults (lane `feat/checkins`), to be confirmed:*

- **Check-ins** (project page) is a short list, one row per check-in (rule): **Name**,
  **Type** (Entry, Photos or Story: the field app form it opens), **How often** (once on a
  date, every week, 2 weeks, month or 3 months; another schedule, such as yearly, is kept
  "as now") and **Starting** (**On** for a one-time one), with **Remove** and **+ Add a
  check-in** (at most 20). All rows save in the page's one Save through the history-safe
  rule services (`saveProjectCheckins` in `src/services/checkins.js`): an edit changes only
  the check-ins still to come (past ones keep an earlier, inactive copy of the rule, with
  its numbers), Remove keeps its past check-ins too, and every other rule stays. A new
  row's name follows its type and how often ("Monthly update", "Photos every 3 months",
  "One-time story") until someone types one. A one-time check-in field staff already sent
  can only be renamed. New projects start with one Monthly update (§72).
- **The type is read from the rule** (no schema change: `entry_type` keeps its four
  values; `checkinFormOf`, and `checkinFormSql` for the database): Story is `story`;
  Photos is a visit asking for at least one photo and nothing else; Entry is everything
  else. The page writes each type's plain form (an Entry asks for no photo of its own);
  an old rule keeps its other asks while its type stays, and its row says so.
- **A one-time check-in added to an active project is today or later** ("Choose today
  (…) or a later day"). The generator writes upcoming days only, so an earlier day would
  be saved but never asked. A new project, or a planned one switched to active in the
  same Save, still accepts a past day, because that Save writes its past days (backfill).
  Moving an existing open one-time check-in to a past day works, as before. (Changed in
  §139: the check covers every project status, and a past day is accepted only when
  something really writes it.)
- **What workers are asked now**, under the list, shows each check-in's late, due or next
  date as saved.
- **Checks:** the Save needs `projects.edit` and the CSRF token (a viewer gets 403), and
  takes only each row's name, type, how often, starting day and remove; a check-in id from
  another project, or an earlier copy, is refused (409). Adding a check-in works without
  JavaScript (a blank "Add a check-in" row, added when it has a name).

### The field app follows them: To do and Add entry (field app 2.1.0)

- **To do** has one row per check-in: its oldest late date, else its next one due in the
  next 14 days, with its type's icon and its name as the admin wrote it ("Monthly
  update", "Quarterly photos"; the schedule's words only when it has none), after the
  entries sent back to fix. A check-in's dates are grouped by name and type, so an edited
  one is still one row. A row opens that check-in's own form (Entry, Photos or Story),
  linked to it.
- **Add entry** lists the project's open check-ins first, as big rows under **Due now**
  (or **Coming up** when none is due yet), each opening its form linked to it; the three
  choices Photos, Entry and Story stay below ("Or add something new").
- **A project** shows a small **Next:** list under its Entries heading, the same rows.
- **A linked form** names its check-in under "For {project}" ("Monthly update · Due 5
  Dec"), asks for the photos it needs (checked on the phone, offline too), and has a ×
  ("Not for Monthly update") that sends the post without the link (and for no check-in:
  changed in §139). A link to a check-in of another type is ignored.
- Everything is built on the phone from the last sync (the bootstrap sends each
  check-in's `ruleId`, `ruleName` and `form`; older servers' `name` is still read), so it
  works offline. Rows and the × are 48 px targets (`var(--tap)`). New words are in
  `public/field/strings.json` in English and the Pijin draft ("Due now" / "Taem nao",
  "Next:" / "Nekis:").

### Auto-link by type

A post sent without a check-in (from the three choices; not one sent after the ×,
changed in §139) covers the earliest open due or late check-in **of its own type** at or
before its date: an Entry never takes a Photos or Story check-in, and Photos and Stories
now link too (before, only Entries did). The phone (`localCoverage` in
`public/field/todo.js`) and the server (`autoLinkCheckin` in `src/services/sync.js`)
agree, and only for people on the project's field team (§98).

### Picture framing in the Website editor and the project screens

The deployed admin framed pictures in the old editor's picture panel and in Photos & files.
The redesign kept the data and the public rendering (§62, §75, §78) but folded the
control under a closed "Framing" at the foot of the panel, showed three generic crops,
had no keyboard way on the picture, and a project's new cover could only be framed after
saving it. Now (lane `feat/framing`):

- **One control, three places** (`public/js/admin/framing.js` `framingControl`, its
  `wireFraming` form version and `framingPad`): the Website editor's picture panel, a
  project's Website section, and Projects on the website. It shows the picture with a
  ring on the point kept in view (click or drag, a tap on a phone: changed in §139; once
  selected, the arrow keys move it by 1%, Shift by 10%, Home centres it;
  `role="application"` so screen readers pass the keys through), **Centre**, **Use the
  usual framing**, the **Across** and **Down** sliders (the plain keyboard and screen
  reader way; number boxes on the project page, which works without JavaScript), where
  the point is in words (read out once a move settles), and
  previews in the **shapes that place uses**, measured on the public site at 1440 and 390
  px: page banners 16:3 on a computer and 3:2 on a phone; Home's picture a computer and a
  phone screen; About's history photo a circle; the founders 4:5; people in lists a
  circle; a project's cover its card (5:3) and its banner (16:3, 3:2), and a project's
  newest approved photo (no cover) the map card on a phone (23:10) as well: the map
  tour's card never shows the cover (`services/pins.js`: the pin's own photo, else the
  newest approved one). Logos (the site's, partners') are shown whole, never cropped, so
  they have no framing. Positions and shapes go through the CSSOM (the CSP allows no style
  attributes).
- **Website editor.** The picture on the page now is drawn as the control, open, under
  "What stays in view", before **Change the picture** (Upload a picture, choose one
  already uploaded, See all pictures) and the description for screen readers. After an
  upload or a choice, the new picture is drawn at once and takes focus, so the arrow keys
  frame it straight away; a new picture (or the original illustration again) starts from
  the usual framing (§62). The page in the middle follows every move; the framing is part
  of the draft (`content_versions.focal_*`), shows in Preview at both widths, goes live
  with Publish (the summary says "framed …"), and **Undo** in Activity history restores
  the version before, framing included.
- **The usual framing is shown as it will be.** The block API now gives each picture's
  own framing (`image.ownFocal`, from `media.focal_*`); without one, the editor measures
  the place's default on the page itself (a hidden copy of the picture beside it,
  `editor-overlay.js` `usualFocal`), so a banner's hand-tuned default (`site.css`) shows
  as such. The ring is dashed while the usual framing applies. The page preview of "usual"
  uses the picture's own framing too (before, it dropped it).
- **A project's Website section.** The framing follows the picture chosen, a new cover or
  an upload included (each choice carries its picture and own framing), and is saved onto
  that picture in the same Save: the form names it (`coverFramingFor`), and the server
  frames only that picture, never another (without JavaScript: the selected picture's,
  as before). "No cover" hides it and sends nothing.
- **Projects on the website.** Each project's picture (its cover, else its newest
  approved photo: the one its cards show) has **Framing** under it: a dialog with the
  control and its card and banner previews (and its map card, for a newest photo);
  **Done** fills the row's hidden fields and the thumbnail follows; **Save** frames the
  picture with the rest, live at once. Without JavaScript, Framing is a link to the
  project's Website section.
- **The picture's own framing** is set by one service, `projects.setPictureFraming`
  (both project screens; audited as `media.update` with its reason, as Photos & files
  was), and both screens clear the content cache after saving, so public pages show it
  at once rather than within 30 s.
- **No schema change and no migration**: the four columns of
  `2026-12-01-website-image-framing.sql` (§62) hold everything.

### Choices made while building, reviewing and merging (*Claude's defaults, to be confirmed*)

- **A new one-time check-in on an active project must be today or later** (check-ins
  reviewer). Refusing the row was chosen over making the generator write past one-time
  days, because the generator's rule is that a change never creates a check-in that is
  already late. A new project, or a planned one switched to active in the same Save,
  still accepts a past day, since those Saves write their past days anyway; moving an
  existing open one-time check-in to a past day still works, as before (changed in §139:
  on every project status, a past day is accepted only when something really writes it).
- **The phone groups a check-in's dates by name and type** (check-ins reviewer). It keeps
  an edited check-in, whose past dates sit on an earlier copy of the rule, as one To do
  row. The cost: two check-ins with the same name and type on one project are shown one
  date at a time.
- **Where the reversal is written** (check-ins reviewer, then the merge). The lane wrote
  it as an amendment at the end of §72 to avoid clashing over the next section number;
  at the merge the details moved here and §72 points to this section.
- **The old Photos & files framing screen is not brought back** (framing reviewer): the
  redesign removed that screen, and the new admin frames pictures where they are chosen
  (the Website editor, a project's Website section, Projects on the website).
- **The map tour card shows the pin's own photo or the newest approved photo, never the
  cover** (framing reviewer). The wording and previews were fixed to match that, not the
  public behaviour: which picture the tour shows is outside this request.
- **Activity history says a website picture's framing on each side** (framing reviewer),
  in the editor's words ("Framing: the usual", or "Framing: towards the left: 30% across,
  …"), and "The original illustration" or "No picture" instead of "Empty", so an undoable
  framing-only change no longer looks like nothing changed. No schema change: the audit
  snapshots already store `focalX` and `focalY`.
- **Numbering** (framing reviewer, then the merge): the framing lane wrote its section as
  §99, which the release verification fixes had taken meanwhile; it is part of this
  section, and the references in `docs/ADMIN_NAVIGATION.md`, `docs/REDESIGN_HANDOVER.md`
  and `tests/e2e/website-framing.desktop.spec.js` say §100.
- **The merge kept both changes to `tests/e2e/a11y-staff.desktop.spec.js`:** the 14
  listed projects of §99 and the framing screens (the picture panel's framing, and the
  Framing dialog on Projects on the website), with a 6-minute limit for the longer walk.

### Known limits and questions pushed off for Julian

- **A removed check-in's late dates stay asked.** When a check-in is removed, or its type
  changes, its late dates stay on the field team's To do and in "What workers are asked
  now" until someone sends them (as before this request: a missed check-in counts until
  it is sent or skipped). The redesigned admin has no Skip and no "remove past
  check-ins", so an admin cannot clear them. *Open, for Julian.*
- **Late on the phone, "Due now" in the admin.** The phone shows Late for any date before
  today, while the admin's "What workers are asked now" and the server's To do say "Due
  now" until the 7-day overdue window ends (older than this request).
- **The server's own To do** (bootstrap `todo`) groups by rule id, the phone by name and
  type. Field app 2.1.0 and the 2.0.x shells build To do on the phone, so the server's
  list is not shown anywhere.
- **An Entry check-in that also asks for photos can't be set in the editor**: it would
  need a schema change. Old rules that ask for photos keep it, and their row says so.
- `tests/api/contrast-field-screens.html` was not recaptured with the new rows; the axe
  colour-contrast checks of the field accessibility walk (normal and high contrast) cover
  To do, the "Due now" sheet, "Next:" and the linked form instead.
- The previews are fixed shapes; a screen wider than 1440 px crops a banner wider still.
- A picture's own framing (project screens) is a `media.update`: Activity history lists it
  under Projects and has no Undo for it (Undo is for website changes, §84); set it back on
  the same screen.
- The arrow keys work once the picture is selected; in a screen reader's browse mode the
  sliders (or number boxes) are the way.
- Without JavaScript, the Framing link in Projects on the website frames only a cover (it
  opens the project's Website section), not a newest approved photo.
- On a phone, a swipe that starts on the large picture now scrolls and a tap sets the
  point (changed in §139); where a pen also scrolls the page (an iPad with Apple Pencil),
  a vertical pen drag scrolls instead of moving the ring.

### Tests

- Check-ins: `tests/api/project-schedule.test.js` (several rules, types, Remove, a type
  change, the refused past one-time day, the 409s), `project-page.test.js`,
  `projects.test.js`, `field-bootstrap.test.js`, `field-forms.test.js` (auto-link by
  type), `field-client.test.js` (To do, Due now, Next and both languages on the phone);
  e2e `field-checkins.spec.js`, `offline.spec.js` (each Entry or Photos check-in posted
  from its own form, offline), `a11y-staff.spec.js` (a linked form with its ×, To do and
  the Due now rows in high contrast), `project-page.desktop.spec.js`,
  `keyboard.desktop.spec.js`.
- Framing: `tests/api/image-framing.test.js` (per place, Preview, Publish, Undo, the
  picture's own framing in the block API, Projects on the website, the Activity entry),
  `tests/api/project-page.test.js` (a new cover framed in the same Save),
  `tests/e2e/website-framing.desktop.spec.js`, and the framing screens in
  `tests/e2e/a11y-staff.desktop.spec.js`.

## 101. The final polish (2026-12-02): where these decisions come from

The last planned build round. *Julian, 2026-12-02*: "After this prompt, the website should
be pretty much done. Use your best judgment on the decisions unless they need a human eye
then ask me them now." The sections from here to §138 record every decision of the round,
one per item of the round's notes, in this order: the merge-conflict lean (§102), the 34
numbered calls (§103 to §138, with Julian's Round 2 answer on report recipients in §125 and
LinkedIn in §133), each citing the words it came from.

- **Sources.** `FINAL_POLISH_NOTES.md` (outside this repository, beside it in the team's
  "mega prompt run" folder) holds the team's own words: Clint's and Jaemin's review of the
  admin and the field app, Julian's additions, his answers to the questions that needed him
  (Round 1 and Round 2, 2026-12-02), and 34 numbered calls. Calls 1 to 29 were made on best
  judgment, calls 30 to 33 are the build session's deploy requirements, adopted at 12:57,
  and call 34 is Julian's Reports and documents request (13:35). Where the notes and
  anything else disagree, the notes win. The plan that turned them into work is
  `FINAL_POLISH_PROMPT.md` (same folder); the round was built on the branch
  `final-polish` by one foundation session and eleven parallel lanes, then integrated.
- **No prototype.** *Julian, 2026-12-02 12:25*: "let's just skip the prototype, just make
  the plan and then start building. I trust the instructions I gave you." The half-built
  prototype folder was not used.
- **Calls are decisions, not questions.** Unlike the redesign's *Claude's default, to be
  confirmed* (§65), a call below stands as made: Julian asked for best judgment. Julian
  can still reverse any of them; each section names what to change.
- **One migration.** Everything in the database is in
  `db/migrations/2026-12-04-final-polish.sql` (§134).
- **Superseded sections.** Where a call changes an earlier decision, the earlier section
  carries a one-line note pointing here: §21.1 #4 in §106; §72's types and §100's Photos
  type in §126; §76 in §113; §80's merge in §108; §81's first bullet in §109; §83's
  Applications tab in §116; §84's editor rows in §113; §85's example-data row in §122.

| Notes item | Section |
|---|---|
| Merge conflicts (Julian, Round 2) | §102 |
| Call 1 and "GitHub branches: keep all" (Round 2) | §103 |
| Call 2 and "Recently deleted should only replace archived in the projects management page" (Round 1) | §104 |
| Call 3 (Select more and drafts for projects) | §105 |
| Call 4 and "Admins approving their own field entries: admins only" (Round 2) | §106 |
| Calls 5 to 10 (inquiries, contacts, automatic emails, unsubscribe, project updates, bounces) | §107 to §112 |
| Calls 11 to 13 (Website editor, Field app help, People) | §113 to §115 |
| Calls 14 and 15 (University board) | §116, §117 |
| Calls 16 to 18 (Data, the three impact numbers, Spending; "the AWS hosting bill", Round 1) | §118 to §120 |
| Calls 19 to 21 (sign in in the footer, example projects "always on the live site" (Round 1), the brand) | §121 to §123 |
| Call 22 (the AI quarterly report; "the Claude API (Anthropic)", Round 1) | §124 |
| "Quarterly report recipients: opted-in contacts only" (Round 2) | §125 |
| Call 23 (field app 2.2.0) | §126 |
| Calls 24 to 28 (saved for later, holidays, form limit, field sign-in, README) | §127 to §131 |
| Call 29 (share footer) and LinkedIn | §132, §133 |
| Calls 30 to 33 (the build session's deploy requirements) | §134 to §137 |
| Call 34 (Reports and documents) | §138 |

The lines were written from the plan and, for the inbox, email, projects, team, data,
field and web lanes, their own decision notes (2026-12-02 afternoon); integration checked
the ones written before their lanes were merged against the merged code and corrected
them (2026-12-02 evening). Integration's own decisions are §140 to §149 (§148 carries the quarterly report lane's late decisions).

## 102. Merge conflicts lean toward Julian's work, with judgment (Round 2)

*Julian, 2026-12-02*: "when there are merge conflicts, lean towards keeping the stuff that
I've done", then "but also use your best judgment".

- A conflicting hunk resolves toward commits by "Julian" or "Julian Miles" (his Claude
  sessions included) over David Medina's and Jaemin Weight's. Their non-conflicting
  changes are always kept.
- It is a lean, not a rule: where a teammate's side is plainly better (it fixes a bug, it
  is newer than a stale line of Julian's, or the two can be combined), theirs is kept or
  the two are combined, and the reason is written down.
- Every overridden teammate hunk (file, lines, author, commit, reason) is listed in the
  round's override list, which goes into the final pull request and the hand-over and
  says "none" when there were none. The foundation's four merges had no conflicts and
  overrode nothing (all four parts were Julian's sessions). The integration merges
  overrode nothing either: every lane was one of Julian's sessions, and the build
  session's fixes on `main` (§139) are Julian's too.

## 103. The paused work ships first; every branch ends up in main and is kept (call 1)

*Julian, 2026-12-02*: "When the mega prompt is all said and done. all code from github
should be reconciled onto main and there shouldn't be any loose ends." Round 2, GitHub
branches: "keep all. Merge everything into main, delete nothing."

- **The paused work first.** The several check-ins per project and picture framing (§100)
  were verified (the field bootstrap sends each check-in's form, the contrast fixture
  covers the new field screens, both suites green), then merged into `main` by pull
  request #10 (`13156e9`). The polish branched from that `main`.
- **Every branch reconciled, none deleted.** Each remote branch ends fully contained in
  `main` by merges or pull requests only: no force-push, no history rewritten, no branch
  deleted, local or remote. `website-changes`, whose content `main` already holds in a
  later form, is recorded with a merge that keeps `main`'s side (`-s ours`), after two
  checks that nothing of it is missing. Local-only commits in sibling worktrees
  (`release-redesign`, `ui-nav-tweaks`) were proven present in `main`, not discarded. (The
  reconciliation is the final pull request's step, after integration.)
- **The check** `git branch -r --no-merged origin/main` prints nothing after the final
  pull request, and again after David and Jaemin push any branches that exist only on
  their machines (Julian's checklist item 0).
- **Who merges.** The orchestrating session opens and merges the pull requests (Julian's
  GitHub login has push, not admin); nobody pushes to `main` directly.

## 104. Recently deleted, for projects only, for 30 days (call 2)

*Julian, Round 1*: "30 days is good but Recently deleted should only replace archived in
the projects management page, not everywhere." Clint and Jaemin had asked: "let's change
all the archive stuff to a recently deleted."

- **Projects only.** Messages, contacts and open problems keep **Archive** (§107, §108,
  §117). Archive means one thing everywhere it stays: hidden from the normal list, kept
  whole, reversible by anyone who may edit that area, never counted as deleted, and never
  an unsubscribe.
- **Delete** (admins, `projects.delete`) moves a project to **Recently deleted**: it
  records who and when, whether it was on the website and its map pin, takes it off the
  website, the map, the field app, the public totals and the three impact numbers, and
  writes `project.delete` with the earlier state. Its page opens read-only for admins with
  "This project is in Recently deleted. Restore it"; anyone else gets 404. A worker's
  queued post for it is refused with 403 `not_assigned` and a sentence saying the project
  was removed.
- **Restore** puts back what Delete took: on the website again if it was and still passes
  the publish checks (otherwise it stays hidden and the page says why), its map pin
  (placed last in the tour), its field team, check-ins (generated again), entries and
  stories. Audited `project.restore`.
- **After 30 days** the daily job `deleted.purge` (03:30 UTC) deletes it for good, one
  project per transaction under a row lock, so a Restore or an approval at the same moment
  wins. **A deleted project with approved field entries is never purged automatically**:
  it stays as "Kept for the record: it has approved field entries" until an admin chooses
  **Delete for good** (a fresh sign-in code). Delete for good keeps consent records and
  the activity history, keeps photos still used by website content, documents or a logo,
  and unlinks inquiries and applications instead of deleting them. Audited `project.purge`
  (`system` for the job).
- **While it is deleted** a Save of its open page is refused ("Restore it first"), and an
  entry of the project can't be approved (409 `project_deleted`); approvals and the purge
  job take locks on the project so they never race. A deleted draft comes back a draft.
  Restore puts the project back on the website only when the person restoring may publish;
  otherwise it stays hidden and the message says why. Delete for good soft-deletes the
  entries' photos (as Photos & files did) unless something else still uses them.
- **"Archived" leaves the Projects screens.** The badge for a project that is not on the
  website reads **Hidden from the website**, and All projects gets a filter with that name.
  Projects already hidden on production are never purged by this change: they were never
  deleted (`deleted_at` is empty).
- **Why projects keep their figures until purged:** deleting a project with approved
  entries lowers the public totals, and Restore brings them back (the public views leave
  out drafts and deleted projects, §122), so Data and the public numbers always agree.

## 105. Projects: Select more with Delete, and drafts (call 3)

Clint and Jaemin: "Projects page/All Projects, There should be a "Select More" button on this
page also that will let you select multiple project, delete, archive" and "If you create a
project, you can save as a draft for an option. Add a drafts page for projects."

- **Select more** (one pattern on Messages, Contacts, All projects, Recently deleted and
  Open problems): a **Select more** button shows a box on each row and a bar at the foot of
  the screen with "N selected" and the actions; **Done** hides them. Without JavaScript it
  is a link to `?select=1`. Each action runs through the same service as the one-row
  action, item by item, so its rules and activity rows are unchanged, and the result says
  what happened ("2 deleted. 1 skipped: already deleted."). At most 100 rows at once. Each
  list's actions carry their own permission and, where the one-row action needs one, a
  fresh sign-in code, checked on the server before anything runs (`src/admin/bulk.js`).
- **All projects: Delete only.** "Archive" is Recently deleted's Delete here (§104). A bulk
  Hide or Show on the website was not added: the notes ask for Delete, and the switch stays
  on the project page and Website → Projects on the website.
  Deleting more than one project, or any project that is on the website, first asks for a
  fresh sign-in code on a confirmation page naming the count: one hijacked or mistaken bulk
  delete would otherwise take every chosen project off the website, the map and the field
  app. A single hidden project is deleted after the usual confirm.
- **Drafts.** The new-project page's bar offers **Add project**, **Save as draft** and
  Cancel. A draft needs only what the database requires (name, kind, area of work,
  province, area label and start date, today by default); the Website switches are off
  with "Add the project first", and Entries and Stories are hidden. **Drafts (n)** lists
  them with who saved last and when, **Continue** and **Delete**. **Add project** on a
  draft makes it a project, writes its check-ins (with backfill) and writes
  `project.add_draft` (saving a draft writes `project.save_draft`). A draft gets no
  check-ins until then; an unfinished goal is kept as Ongoing on the draft. **Delete** on a
  draft (admins) moves it to Recently deleted. A database CHECK keeps a draft off the website, and drafts never
  reach the map, the totals, emails, follows, the inquiry form or the field app. "Back to
  draft" is not offered.
- **Followers.** A project's page shows "N people follow this project" (§111), not
  counting stopped followers.

## 106. Admins may approve their own entries, and Activity history flags it (call 4; supersedes §21.1 #4)

Clint and Jaemin: "ProjectsPage/To Review page, if you're an admin you should be able to
approve any entries despite if you're the one who sent it in." *Julian, Round 2*: "Admins
approving their own field entries: admins only. Each self-approval is flagged in Activity
history; everyone else stays blocked by the database; the docs record that this changes
the spec's acceptance check §21.1 #4 on purpose."

- **This changes the build specification's acceptance check §21.1 #4 ("nobody approves
  their own entry") on purpose.** It now reads: nobody except an admin approves their own
  entry, and every admin self-approval is flagged.
- **Who.** A reviewer holding the **admin** role may approve, decide photos on, confirm the
  story of, or correct an entry they sent themselves. Everyone else is refused as before
  (403 `own_entry`).
- **The database agrees.** The CHECK `field_reports_no_self_approval` is replaced by the
  trigger `field_reports_self_approval_admin_only`, which runs only when an entry becomes
  approved (or its reviewer changes) and refuses the step unless the reviewer holds the
  admin role; the error is still a CHECK violation with that constraint name, so Data →
  Tables shows a plain message. A historic self-approved entry whose admin later lost the
  role can still be updated in other ways (a photo decision, a correction, a check-in
  link). The app refuses to start without the trigger (`missingTriggers()`).
- **The screens.** An admin sees **Approve** on their own entry with the quiet line "You
  sent this entry. As an admin you can approve it; Activity history notes it."
- **Flagged.** Each such approval, photo decision (only for a photo that is approved), story
  confirmation and correction writes `after.ownEntry: true`. Activity history reads
  "{admin} approved an entry they sent themselves" ("decided on a photo in an entry they
  sent themselves", "confirmed a story from an entry they sent themselves", "corrected an
  entry they sent themselves") with a "Their own entry" badge, and **Approved their own
  entry**, under What happened in its filters, lists only those rows.
- **Also changed:** `docs/REQUIREMENTS_STATUS.md` (Review before publishing; RBAC) and
  `docs/THREAT_MODEL.md` (integrity).

## 107. Messages: two dropdowns, Select more, Move to, Archive and Delete (call 5)

Clint and Jaemin: "The inquiries page has a bunch of pill buttons ... Maybe those two types
can be two separate drop downs. Drop down for "Donor Type" and then another Drop down for
"Message Type"", "Remove check boxes. Add a button that says "Select More" ... When
selecting boxes, display a delete, archive. This will be for messages, and contacts." and
"Add to the messages select more options, "move" this can move to spam, replied, new."

- **Two dropdowns, the team's words.** **Donor type** (All types and the seven kinds, with
  counts) and **Message type** (All, New, Replied, Spam, Archived, with counts), and a
  **Show** button: nothing happens on change (WCAG 3.2.2). Each count is counted within the
  other dropdown's choice, so every number is the length of the list it would show. The
  address keeps its old parameters (`kind`, `show`), so old links work; the filters that
  are on show as removable chips.
- **Move to** New, Replied or Spam, on one message and through Select more. To Spam marks it
  spam as before; to New clears the spam mark and the first reply time; to Replied clears
  the spam mark and sets the first reply time if empty. There is still no status column:
  the place is read from the spam flag and the first reply time. Each move writes a
  timeline note and `crm.inquiry_move` (the places only); a message already there is
  skipped ("already new"). The single Mark as spam / Not spam became the same Move to
  control (`POST /admin/inquiries/messages/:id/move`).
- **Archive and Unarchive** (anyone who may edit Inquiries). An archived message leaves All,
  New, Replied and Spam, the badges, Late, the Dashboard and the weekly summary, and is
  listed under **Archived**. It still counts in Data's figures and is marked in the
  spreadsheet downloads. **A new message from the same person un-archives the thread**
  (audited as `system`, reason `new_message`); spam from that address changes nothing.
  Archive and Unarchive are also on the open message and the contact.
- **Delete is permanent, admins only, with a fresh sign-in code** (a confirmation page),
  and **refused for a message marked spam** ("Archive it instead"), so the build
  specification's "suspected spam is never deleted" stays true. Because Move to New clears
  the spam mark, Delete is also refused for a message marked spam, unmarked, or moved to or
  from Spam in the last 30 days (read from its own activity rows). Deleting a message also
  deletes its timeline notes and email records, and clears it where another message names
  it as a possible duplicate; a project follow it started keeps going. The activity row
  keeps counts only.
- **Guards.** The two routes on Automatic emails that needed only `website.publish` now
  also need `crm.view`, so a Website editor (§113) cannot reach them.

## 108. Contacts: Merge removed; Select more with Archive and Delete (call 6; supersedes §80's merge)

Clint and Jaemin: "Remove Merge feature."

- **Merge is gone** from the screens, routes, scripts and words (Inquiries → Contacts, its
  confirmation page, its styles and script). **The database function `srca_crm_merge`
  stays** (migrations only add), and its tests now call it directly; the `crm.merge`
  activity label stays so past rows still read. Duplicates are now fixed by hand: move the
  emails across, then delete the empty contact. Adding an address another contact already
  has now says "remove it from that contact first".
- **The always-visible tick column is gone**; Select more brings boxes back.
- **Archive and Unarchive** (anyone who may edit Inquiries). Archived contacts are hidden
  unless **Show archived** is ticked in the search form. Archiving never stops emails a
  person asked for.
- **Delete** is the existing privacy delete (§80) for each chosen contact, admins only, on
  one confirmation page that asks for a fresh sign-in code and keeps the selection.
  Contacts with university applications are refused one by one, as before.
- **News and follows on the contact.** The contact panel shows whether the person gets news
  and which projects they follow, with the staff controls of §125.
- **CRM notes that name board decisions** are no longer shown to viewers, who may read
  Inquiries but not the University board: decision notes are flagged `board_only` (old ones
  backfilled by the migration) and the contact timeline leaves them out for anyone without
  `board.view` (DECISIONS §92's deferred list).

## 109. Automatic emails: the reply settings move, and Save works (call 7; supersedes §81's first bullet)

Clint and Jaemin: "Remove reply settings in the inquiries/automated emails page" and "Save
button when editing an automatic email format, glitches the screen and doesn't work."

- **Reply settings move, unchanged, to Settings → Organization** (admins), in a "Replies to
  forms" card: "Send an automatic reply when someone fills in a form" and "Reply to every
  inquiry within N working days" (1 to 30). Late, the Dashboard and Data keep reading them.
  `POST /admin/inquiries/emails/settings` is gone. The "sent from / replies come back to"
  line moves into the Emails card, with a link to Settings → Organization.
- **Settings → Organization also gets three switches**, in a "Sending news, updates and AI
  drafting" card, each with one line saying what must be true first: **Send news (quarterly
  reports)**, **Send project updates** and **AI drafting** (all off by default; §110, §111,
  §124). Each card is its own form, so one Save never touches another card's settings; each
  save is audited `settings.update`.
- **The Save glitch, found and fixed at its cause.** Reproduced on a throwaway database:
  Save did save, but the "Saved." line was at the top of a long page while the browser
  jumped to the editor at the bottom, out of view ("the screen flashes and nothing
  happens"); and Enter in Subject pressed **Preview**, the first submit button, which saved
  nothing and redrew the page at the top. An end-to-end regression test ran red before the
  fix and green after.
- **The fix: the editor is its own screen** (`/admin/inquiries/emails/:template`, with "Back
  to Automatic emails"): **Save** is the first and default button, so Enter in Subject saves;
  a "Saved. The next emails use these words." line beside Save takes focus; a word with a
  missing token is an error summary with links that takes the focus; the form keeps its
  place on every re-render. The signature's button now reads "Save signature" (the page had
  three buttons named "Save"). Activity history's links to an email still open it.
- **Who may change the words.** Saving and restoring an email's words need `crm.view` and
  `website.publish`; the staff account emails (the invite, the sign-in alert and the four
  new alerts) also need `settings.manage`. The unsubscribe lines ("Lines at the bottom of
  every email") and the unsubscribe page's words ("The page an unsubscribe link opens") are
  edited here too.

## 110. An unsubscribe option on every automated email (call 8)

*Julian, 2026-12-02*: "also all automated emails should have an unsubsrcibe option."

Every email template has a **category**, and the line after the footer depends on it:

| Category | Templates | The line |
|---|---|---|
| `news` | the quarterly report | a one-click unsubscribe link, plus the `List-Unsubscribe` and `List-Unsubscribe-Post` headers |
| `project_updates` | project update | the same; the link can stop this project's updates or everything |
| `automatic` | the inquiry auto-reply, the application and submission confirmations | the same |
| `service` | emails about the person's own University board application (decision, report due, report reviewed, new link) | "This email is about your application to SRCA's University board, so it is sent even if you stopped other emails. To stop it, reply to this email." |
| `staff` | staff alerts (new inquiry, overdue, field app help, entries to review, new application) | a link that turns off that one alert for that person, and a link to Settings → Notifications; the team inbox's copy links to Settings → Organization |
| `personal` | a staff reply, a field app help reply | "Stop automatic emails from SRCA" (it never blocks a typed reply) |
| `account` | invites, sign-in alerts and the lockout alerts (§127) | no link; the line says it is a security email for SRCA staff and can't be turned off |

- **A "stop all" never stops `service` or `account` mail.** A university team's decision or
  milestone email is not marketing, and staff security emails must arrive.
- **The link and the headers are written by code**, not the CMS. The CMS blocks hold only
  the words around the link; if an edit loses the `{unsubscribe_link}` token, the link is
  added anyway, so no wording edit can remove it. The unsubscribe pages' words are on the
  Emails page, so only people who may change the emails can change what that page promises.
  Unsubscribe lines never put punctuation straight after a link, so mail programs that turn
  text into links don't swallow it.
- **Tokens are opaque**: AES-256-GCM over the token type (public or staff), the address's
  hash or the user id, the category or alert, the project and the day it was made, with a
  key derived from `EMAIL_LINK_SECRET` (a new optional secret; unset, it is derived from
  `SESSION_SECRET` with a different label, so the app still starts). Valid 400 days (a
  token from the future is refused); longer than 256 characters is refused unread; a public
  link's token is about 100 characters, a staff link's 58. With `EMAIL_LINK_SECRET` set,
  rotating `SESSION_SECRET` at launch no longer breaks old links. Every broken link (tampered,
  another key, expired, too long, garbage) gets the same 410 page, "This link doesn't
  work", which says how to stop emails by replying "unsubscribe".
- **The pages.** `GET /unsubscribe/:token` is a plain page with no side effect (so link
  scanners change nothing) and two buttons, "Stop these emails" and "Stop all news and
  automatic emails from SRCA"; `POST /unsubscribe/:token` does it.
- **The single CSRF exemption.** Mailbox providers' one-click unsubscribe (RFC 8058) posts
  `List-Unsubscribe=One-Click` with no form token. Exactly that request, to exactly that
  route, skips the token and Origin checks and applies the token's own scope; RFC 8058's
  multipart form of the same single field is accepted too (read only on that route, at most
  2 KB). Anything else there (extra fields, another value, JSON, the value in the query
  string) gets the normal checks, and the page's buttons post with the visitor token and the
  normal Origin check like every other form.
- **Rate limit on failures only.** One-click posts come from a few provider servers, so
  after a news send many real unsubscribes share an address. The token is checked first;
  a one-click POST answers 200 whether its token was good or bad while the address is under
  the failure limit (so it tells a guesser nothing); past 20 bad links in 15 minutes from one
  address, bad links get 429 while good ones keep working. A good link may act at most 10
  times an hour (a repeat still answers 200), and can only stop its own emails.
- **Suppression list.** `email_suppressions` holds the SHA-256 of the trimmed, lower-case
  address (unkeyed, so it survives secret rotation and the contact privacy delete; the
  privacy policy calls it pseudonymous), the category (`all`, `news`, `project_updates`,
  `automatic`), the project, how it came (`link`, `one_click`, `staff`, `mailto`) and when.
  Every send checks it by the template's category and records `suppressed` in `email_log`
  instead of sending (it uses up no cap; if the list can't be read, the email is held, not
  sent). **"Stop all" is one `all` row**: it stops news, project updates and automatic
  emails, sets `newsletter_opt_in = false` on every contact with that address and stops
  their project follows; "Stop these emails" stops the link's own category (on a project
  update, that one project). Audited `email.unsubscribe`, ids and counts only, never an
  address or its hash.
- **A staff reply's line** "Stop automatic emails from SRCA" stops `automatic` mail for
  that address, never replies typed by staff; staff replies carry no `List-Unsubscribe`
  header (they are personal mail, not a list). **A staff alert** sent to an active
  account's address carries that account's off link; sent to the team inbox it carries a
  link to Settings → Organization and no off link, since anyone who opens a shared mailbox
  could use one.
- **Staff alerts** use the person's notification preferences, not the list: the staff link
  turns off exactly one preference and can never touch account mail. The weekly summary now
  needs `dashboard.view`, so a Website editor is neither offered nor sent it.
- **Email caps** (counting only `sent` and `logged` rows, so held and suppressed sends never
  block a later real one): the new lockout and wrong-code alerts at most 3 an hour about one
  account; project updates 3 a day per address and 200 an hour; the quarterly report 2 a day
  per address, 3,600 an hour (its one a second) and 25,000 a day, half of SES's default
  production quota of 50,000, leaving the other half for account mail (Julian's checklist
  reads the real figure).
- **The email layout follows the brand guide**: Ink text on white, Forest Green links, Deep
  Ocean small print, the unsubscribe line on a Mist band, Noto Sans first in the font list
  (emails load no fonts).
- **Before launch** only `automatic` emails go out (news and project updates are switched
  off, §136), and their links use the preview address. At launch the preview record is
  replaced by a proxied one with a redirect of `/unsubscribe/*` to the real domain, so those
  links keep working (the hand-over and the runbook).

## 111. Project update emails (call 9)

*Julian, 2026-12-02*: "Can we add when a person donates to a specific project or fills out
a form for a specific project that there's a checkbox ... specifically for receive updates on
that project so that every time like a new entry is approved for that project they get an
email with that entry and like kind of like a little update so that they can see the updates
on the project that they've contributed to."

- **The box.** Forms tied to one project (Donate with a project, an inquiry about a project)
  get a second, unticked box, "Email me updates on {project}", shown only once a project is
  chosen. Never in Contact, never for "Where it's needed most", never for example, draft,
  deleted or hidden projects.
- **Following.** A ticked box on a message that is not spam records a follow
  (`project_followers`), only for a project the public sees (published, live, not an
  example). Spam follows nobody. At most 3 new follows per address in 24 hours, counted
  from that address's `project.follow` activity rows (more are stored on the message but
  not followed, and logged quietly). A follow that was stopped restarts only
  with a new tick, which also lifts that address's stop for that project, never a stop of
  everything. Following again starts from that moment (no backlog).
- **The email.** Each evening at 18:00 Solomon Islands time, the job `project_updates.send`
  sends each follower one email per project for the entries approved since their last
  email: the date, the kind of update, its public figures, its approved public photos and a
  link to the project page. The first email says "You asked for updates on {project}. Not
  you? Stop with one click."
- **Nothing is lost.** Each follower has a watermark (`last_sent_through`) that moves only
  after a successful send (or when there was nothing to send, or the address is
  suppressed); a held send stops the run, and a run that finds an email it already sent for
  a later time moves the watermark first, so nothing is sent twice. 18:00 rather than later
  because it follows the working day's reviews: an entry approved at 19:00
  goes in the next evening's email, a missed run is caught up by the next one in a single
  email, a capped follower gets it the next day, and a restart sends nothing twice. A
  watermark older than 7 days catches up only the last 7, so the first email after sending
  is switched on is not a backlog.
- **Public-safe only.** The email is built from the same projection as the public site
  (§124): never a note, exact GPS, an address, a private figure, an unapproved entry or a
  photo that isn't publicly usable. Example projects can't be followed.
- **Staff.** The contact panel shows "Follows {project} since {date}" with **Stop**; the
  project page shows how many people follow it.
- **Switched off until mail is ready**: `project_updates_enabled` (§136).

## 112. Bounces, complaints and unsubscribe replies are handled by hand (call 10)

- **No AWS change in this release.** SES bounce and complaint notices and "unsubscribe"
  replies arrive in the From / Reply-To mailbox (contact@). Someone reads it and, **within 2
  days**, opens the contact and chooses **Stop news** or **Record an unsubscribe request**
  (§125). The Admin guide says so ("Bounces, complaints and unsubscribe replies").
- **Why not automatic:** automatic suppression needs an SNS topic, a subscription endpoint
  and its own security; the volumes are small and the contact@ mailbox does not exist yet.
  It is recorded as a later option.
- **Why it matters:** SES pauses all sending, invites and sign-in alerts included, when the
  bounce rate passes 5 % or complaints pass 0.1 % (Julian's checklist, SES account health).

## 113. Website editor replaces View only (call 11; supersedes §76 and §84's editor rows)

Clint and Jaemin: "Team Page/ People, let's replace the view only role with Website editor.
Website editor should only be able to see the website tab and edit the website. All the
other tabs should just be blocked out so they can't click those."

- **The `editor` role is narrowed and offered as "Website editor"**: `admin.home` and
  `website.view`, `website.edit`, `website.publish`, which give the Website area (Pages and
  Reports & documents), the person's own Settings tabs (Your account, Notifications,
  Display) and the Admin guide. It loses `projects.*`, `metrics.view`, `entries.*`,
  `consent.manage`, `crm.*`, `board.*`, `insights.view` and `activity.website`. Invite
  offers **Field staff**, **Admin** and **Website editor** ("Edits and publishes the
  website. Can't open the other parts of the admin."). Every other role's grants are
  unchanged.
- **Everything else is locked.** Every area is drawn for anyone who may use the admin, and
  the ones a person can't open are locked: not a link, not focusable, a lock icon and ",
  not available with your role" for screen readers, no badge. One rule for every role, so a
  View only account sees Team and the University board locked too. Every other route
  answers 403 on its own page, which says who can open it ("Admins and View only accounts
  can open this page. Ask an admin if you need it.") and links to the person's start.
  `GET /admin` sends someone without `dashboard.view` to their first open area (a Website
  editor: the Website); sign-in, the sidebar's logo and a sign-in `next=` into a locked
  area go to that start too.
- **What a Website editor loses** (it had them under §76): Projects, To review, Inquiries,
  the University board, Data's charts and Activity history (including its Undo). Undo of a
  website change is now an admin's. Existing editor accounts lose everything but Website at
  the deploy; Julian's checklist counts them on production first.
- **"View only" is no longer offered.** Existing View only accounts keep their role and
  grants; an admin changes them in Team when wanted.
- **Guards that came with it.**
  - The content API refuses to save, discard, restore or publish any block on the Emails
    page (`emails.*`) unless the person may see Inquiries and publish (`settings.manage`
    for the account emails), so a Website editor cannot reword the invite, the sign-in
    alert or the unsubscribe words.
  - Six routes that needed only `website.publish` now also need their area's permission
    (Inquiries for two, Projects for four).
  - A not-yet-approved field photo needs `entries.view` at `/media/:id`, which Website
    editors no longer have.
  - The key-figures picker (§119) and the example projects switch (§122) are admins';
    a Website editor sees them read-only.
  - Inside the Website screen, links a Website editor can't follow are hidden (Automatic
    emails; the Framing link for a project).
  - `tests/api/editor-guards.test.js` signs in as a Website editor and walks every mounted
    admin route, expecting 403 except an allowlist (Website, the website APIs, their own
    Settings tabs, the guide, `/admin`'s redirect), plus the content API's `emails.*`
    refusals, the key-figures route, Activity Undo and the media rule.
- **New capabilities** (`src/middleware/roles.js`): `dashboard.view` (admin, viewer),
  `projects.delete` (admin), `news.manage` (admin).

## 114. Field app help: the whole row, a full-screen dialog, Mark as unread, Pin and drafts (call 12)

Clint and Jaemin: "When selecting a message to reply to, it should darken a little more with
color when hovering over that message. And you should be able to click anywhere on that
message box to open and review. When opening a message, it should just pop up with a box
covering you screen for that message. Remove the send new invite button. If typed a reply and
not sent, save the draft. Replace the send new invite button with "Mark as unread" and add a
third button next to those that allows you to pin the messagage"

- **The whole row opens the message**, with a visibly darker hover and a bar on hover and
  focus.
- **A full-screen dialog** (one dialog module for Field app help and People, §115): Close,
  Escape or a click outside closes it; focus goes to its heading and back to the row; the
  address carries `?message=` so Back closes it and a reload reopens it; without
  JavaScript the panel beside the list still works.
- **Send new invite is removed** from the message; a plain link "See {name} in People" takes
  its place for a forgotten password.
- **Mark as unread** and **Pin / Unpin**, shared by the whole team (`read_at`, `pinned_at`).
  Opening a message marks it read; Mark as unread returns to the list, so reopening does not
  mark it read again; unread rows are bold with the word "Unread"; pinned messages come
  first (the most recently pinned on top) with a "Pinned" badge and "Pinned by …". **Mark as
  answered / Mark as new** stays. The sidebar badge still counts New (unanswered), not
  unread.
- **Reply drafts are kept per author on the server** (`field_help_reply_drafts`), saved
  about a second after typing stops, when the dialog closes and when the page is left (a
  no-JavaScript **Save draft** button posts the same form; more than 5,000 characters is
  refused); the reply box starts from
  the author's own draft; sending deletes it; a "Draft" badge marks the row. Another admin
  never sees someone's draft. Pins, unread marks and drafts are not audited.

## 115. People: a person opens in a dialog (call 13)

Clint and Jaemin: "If clicked a person to view their info, it pulls up a card with that
information below all of the other people. But it should also just have a popup that shows
that person. When clicked outside of the box it should go back to the page."

- The panel under the list becomes a centred dialog that closes on Escape, Close, Back or a
  click outside, with focus back on the person's row. Below 40 rem the card fills the
  screen, so the outside click is a laptop thing; Close and Escape work everywhere. Its action links still go to their
  confirmation pages, which come back to the same person with the dialog open.
- **Unlock now** (admins, a fresh sign-in code) is on the person: §127.

## 116. University board: only the Applications page goes (call 14; supersedes §83's Applications tab)

Clint and Jaemin: "University Board/ applications, remove this page".

- **Removed:** the Applications tab and list, its side panel, the sidebar badge and the
  Dashboard's University board card. `/admin/board` answers 301 to Open problems;
  `?problem=ID` goes to that problem and `?app=ID` to that application's page.
- **Kept:** every application, its page, scoring, decisions, milestones, progress reports,
  the public Apply form, each team's private page, the staff email and all data. **Each
  problem's page lists its applications** (team, kind, status with score, sent, a link),
  and the problem list's count links there. The "Money for funded teams" totals move to the
  foot of Open problems.

## 117. Open problems: Edit, Select more, Archive on the edit form and an Archived view (call 15)

Clint and Jaemin: "open problems page, add a new problem should remove the archived option in
the status section. The archive option should only be in the edit part. Also add a select
more option ... Add an edit option for the open problems. When archiving/closing a problem it
should go to an Archived Page. But let's change all the archive stuff to a recently deleted.
So when a problem is closed, it will give the option to reopen or delete, then it will go into
recently deleted."

- **Archive, not Recently deleted**: Julian's Round 1 answer kept Recently deleted for
  projects only (§104), so a closed problem offers **Reopen** or **Archive**, and archived
  problems are listed under **Archived** with **Unarchive** (back to closed). Problems are
  never deleted here: their applications and scores are records SRCA keeps.
- **The new-problem form** offers Draft, Open and Closed only (the service refuses
  Archived); the **edit form** adds Archived.
- **An Edit button** on each row (admins). **Select more**: Close and Archive (Unarchive in
  the Archived view), each through the same audited status change as one row.
- No schema change.

## 118. Data: custom date range and Indicators (call 16)

Clint and Jaemin: "Data page, when setting the time period of the data you want, You should
be able to set custom ranges of when you want your data". *Julian*: "In the data page they
should be able to see and filter through all of the different indicators they have and what
numbers those are on at that point."

- **Custom range.** Beside the presets, **Custom range** with From and To dates and **Show**
  (`?range=custom&from=&to=`; no script, no auto-submit): real days, From not after To, To
  not after today, From not before 1 January 2025 (SRCA's founding year). Bad input never
  answers 400: the page shows the last 3 months with one sentence under the form and both
  boxes marked invalid. The comparison is the same number of days just before From ("Up 12%
  on the 61 days before"); up to 31 days everything is by week, up to 92 days inquiries by
  week and the rest by month, longer by month. Downloads keep the period, check the dates
  again, and name the file `srca-<kind>-<from>-to-<to>-<today>.csv`.
- **Indicators.** One block per indicator (it reads on a phone), every tracked one (retired
  ones with "Show removed"): its current number (as of the period's last day, combined by
  its own rule: sum adds, latest adds each project's latest, max takes the highest,
  percentages averaged, as the public views do), the change in the period (what it added,
  or how far it moved: "+4 employees", "No change"), the target from projects whose goal it
  is, its as-of date, whether it is on the website, and per project its reading, target and
  share. Filters: project, area of work and a search, in one form that keeps the period.
  Approved entries only, live projects only, example rows only while example data is shown,
  never exact points or notes.

## 119. The three impact numbers are chosen from the tracked indicators (call 17)

*Julian, 2026-12-02*: "oh also for the three impact numbers, they should be able to select
what they want to show from all the indicators that are tracked".

- **The `key_figures` setting** holds exactly three slots, each an indicator and either one
  area of work or all of them. Its default reproduces the three the site showed (people
  served in education; wash stations built and employees, organisation-wide), so nothing
  changes until an admin chooses.
- **The picker** is in the Website editor's figure panel ("This figure shows [indicator]
  from [all areas of work | one area]") and as a plain form on the Website page; **admins
  only** (`settings.manage`, audited `settings.update`). A Website editor sees the source
  read-only ("An admin chooses this figure"). Choices are every indicator that is not
  retired or an example; those not on the website yet are listed but disabled. When a
  slot's indicator changes and its words are untouched, the panel hints to update them.
- **Each figure gets an "As of {date}" line**, as the brand guide asks for results (it
  reuses the one "As of {date}" wording, `impact.results.as_of`). This supersedes §49's
  "no As of on the headline figures".
- The words under each figure stay CMS blocks, now labelled "Words under figure 1/2/3".

## 120. Spending: the AWS bill by service, a CSV and share-button counts (call 18)

*Julian*: "Connect AWS for spending reports." *Round 1*: "the AWS hosting bill. An admin page
shows what the website costs on AWS each month, by service, from AWS Cost Explorer, refreshed
once a day."

- **Already built (§87):** Spending & traffic and its daily copy from Cost Explorer.
  Connecting it is Julian's AWS step (turn Cost Explorer on, add the read-only IAM statement
  `ReadMonthlyCostsForTheAdmin`, press **Check now**); about US$0.01 a refresh.
- **Added:** "By AWS service" under the category bars, one fold-out per category with costs
  this month, each service and its amount, largest first (no new AWS call), and a **Hosting
  costs** CSV (`/admin/data/download/hosting-costs`: month, category, AWS service, amount in
  US$, currency, whether the month is still running, when it was copied from AWS) with the
  other Data downloads, behind the same admin and fresh-code guard, audited
  `data.export_csv`, and linked from Spending. A negative AWS credit stays a number in the
  file (`-12.34`), never a neutralised text cell.
- **Share buttons**: a "Share buttons, last 30 days" card that appears only when something
  was counted; the optional counter of §132 was not built, so it does not appear.
- **Budget line.** `HOSTING_BUDGET_USD` stays US$70 until Julian gives a figure (the
  hand-over recommends US$30 with the AWS Budgets alert at the same amount).

## 121. Sign in moves to the footer; admin.solomonriseandcare.org; the sidebar's foot (call 19)

*Julian*: "Remove the sign in/admin from the top of the webpage and put it in the footer. also
make admin.solomonriseandcare.org redirect to the sign in for the admin page. In the bottom
left of the admin page, put view website and open field app above the profile/sign out."

- **The public header** loses its account item; the footer's last link is **Staff sign in**
  (Admin or Field app once signed in, by role), its words in the footer's CMS section.
- **admin.solomonriseandcare.org** is a Cloudflare redirect rule, like the `field.` one: a
  302 to `https://solomonriseandcare.org/login?next=/admin`. No app change. Until launch it
  lands on the placeholder, which keeps the unlisted preview address out of a public
  redirect. It is Julian's dashboard step (checklist item 6); the hand-over asks whether it
  should point at the preview address until launch instead.
- **The admin sidebar's foot**: **View the website** and **Open the field app** (only for
  people who may use it) sit above the person and **Sign out**, as quiet full-width rows with
  icons, in the sidebar and the phone drawer alike.

## 122. Example projects on the live site, badged and out of the totals (call 20; supersedes §85's example-data row)

*Julian*: "Can you also add some more fake but realistic example data, especially for
projects so that the impact map looks better and the scroll feature looks cooler."
*Round 1*: "Always on the live site" (shown to the public alongside the real projects).

- **A second switch.** `show_example_data` stays off in production (§85). A new setting,
  `show_example_projects`, written as off by the migration and turned on by an admin after
  the new examples are loaded ("Show example projects on the website", on the Website page,
  admins), shows example **projects** on the public site: their cards and tags on Our impact
  and Our work, their pages with figures, goals, photos and updates, their map tour stops,
  and business profiles of example projects.
- **Always labelled, never counted.** Every example keeps its **Example** badge. They never
  count in the organisation's totals or the three impact numbers, are never offered on
  Donate or the inquiry form, can't be followed, are never in a quarterly report or a flyer,
  and never reach the field app, badges, Data, the Dashboard, the weekly summary or the
  CRM. Unlabelled invented projects on a real charity's donation site would mislead donors.
  When examples and real projects show together, Home's tour ends with "Projects marked
  Example are samples, not real SRCA work."
- **The views.** The public views that list projects admit example projects while the
  switch is on; the totals views (`v_public_results`, `v_pillar_metric_entries`,
  `v_pillar_results`) filter them out explicitly either way. The same views leave out
  drafts and deleted projects (§104, §105).
- **The new examples** (seed phase 10): 8 to 10 projects at real Solomon Islands places
  across all nine provinces and Honiara, each checked to lie on or within 2 km of land, with
  2 to 4 indicators, goals at 40 to 90 %, approved entries over the last 12 months, a few
  waiting ones, map pins with card text, and generated illustrations with no people (never
  stock or AI photos of people, never SRCA's own photos, no pity imagery). Every row is
  `is_example`; no invented fact about SRCA. As built: ten projects, one in each of the
  nine provinces and one in Honiara, each with an illustration of its own with nobody in it
  (`scripts/make-demo-images.mjs --phase 10`), three business profiles and three entries
  waiting for review.
- **Production loads only phase 10**, with `node scripts/db-init.mjs --seed-demo-only
  --phase 10`: the whole seed file would also run phase 9's updates, which publish example
  definition text and real indicators without anyone approving them.

## 123. The whole site follows the brand guide (call 21)

*Julian*: "go across the whole website and make sure design and colors match the brand
guide." The guide (`srca-team-package/brand-guide.md`, now `brand/BRAND_GUIDE.md`): Deep
Ocean `#123A52`, Forest Green `#287A57`, Sunrise Gold `#F2C14E` (accents only, never text),
Mist `#EAF2F3`, White, Ink `#153746`; Noto Sans for headings and body.

- **Palette.** One token file, `public/css/tokens.css`, linked after each layout's own
  stylesheet and before the CMS accent sheet, so the admin-chosen accent still wins. Deep
  Ocean for headings, primary buttons and dark surfaces (the admin sidebar, the field top
  bar); Forest Green for links and the Approved status; Sunrise Gold only for fills and
  lines, never text, and never under text below 4.5:1; Mist for soft panels; Ink for body
  text. The old palette (coral `#FF6B57`, `#041E26`, `#0B2F38`, `#176C47` and the rest) leaves
  every screen; a test keeps every colour in the stylesheets on the token list
  (`tests/api/brand-tokens.test.js`; `admin.css` and `site.css` define no colour).
- **Status colours stay functional**: Fix red, Waiting brown, Approved Forest Green, each
  checked against its background.
- **Noto Sans**, self-hosted (400, 600, 700; latin and latin-ext; OFL), everywhere: public
  site, admin, field app, emails and flyers. Figtree and Instrument Serif leave the pages.
  This supersedes the fonts of §6.5's first brand draft.
- **Logos.** The team's official files replace the repository's, at the guide's clear space
  and minimum sizes. The full logos keep an **outlined** wordmark, re-drawn from Noto Sans
  (Bold for the name, SemiBold for ASSOCIATION) at the team's sizes, positions and spacing:
  the team's files draw the wordmark as live text in Noto Sans, which an `<img>` or an email
  cannot load (so a pixel match with the team's PNGs, drawn in a fallback face, is not
  possible for the wordmark; the mark is the team's own shapes and colours). **Kept from
  the first brand draft:** the sun's rays stay 7 units wide (the team's are 4) and the icon
  canvas square, because at the guide's own 24 px minimum a 4-unit ray is 0.7 px, below
  the 1.5 px floor `brand-files.test.js` enforces. The `brand/v1/` files are replaced in
  place (the site is not launched), and the PNG sizes rebuilt with `npm run brand:export`.
  The header shows the full white logo, at least 180 px wide at every width, with the
  organisation's name as its alt text. If the icon changes, the Android app keeps its icon
  until the launch rebuild.
- **The CMS accent colour** (`global.brand.accent`) changes its default from the old coral
  to Forest Green at integration's second brand pass, with the accent rules and their tests
  (§140); an edited production block keeps its value, and one that fails the rules falls
  back to Forest Green on `/brand.css`.
- **The guide's writing and photography rules apply**: results are shown with an as-of date
  (§119), social materials lead with the full logo (§132), no pity imagery (§122), and new
  default wording follows the guide's Voice section.

## 124. The AI-assisted quarterly report, with the Claude API (call 22)

*Julian*: "Also add A spot where an AI assisted API call can create like a quarterly report
that they can send out to all of their contacts so that they can draft it for them based on
the what's going on in the projects and stories and things. Create like an example quarterly
report for them that they could draft and then edit and send out all of their contacts."
*Round 1*: "the Claude API (Anthropic). Julian creates the key and sets a monthly spend
limit; the key is kept with the server's other secrets."

This builds `docs/AI_PLAN.md`'s Feature 3 (donor updates) with the Claude API instead of
Amazon Bedrock, and supersedes §1's "AI features are deferred" for that feature. Features 1
and 2 (triage and draft replies) stay deferred.

- **Screen.** Inquiries → **Quarterly reports** (admins only, `news.manage`): the list
  (title, period, status Draft, Drafting, Sending or Sent, recipients, sent), **New report**
  (a quarter), and a report page with plain-text boxes for the subject, preview line, intro,
  sections (heading and body) and closing, a preview in the email layout, **Draft with AI**,
  **Send a test to me** and **Send to N people**. No rich text: the email renders the
  paragraphs escaped.
- **The example report.** The first time the screen opens with no reports, it makes the
  **Q4 2026 (October to December)** draft from the template, using that day's live public
  figures and real programme names (source `template`, audited as `system`), once even if
  two people open it at once. Call 22 said "seeded": a seed row would need a migration or a
  production seed run, and the figures should be the ones on the day SRCA first opens the
  screen. It is never written by the model. *Changed 2026-12-03 (rollback rehearsal RB-7,
  sweep final notes):* a page view must not write, so opening the screen makes nothing; while
  there are no reports the list offers **Make the example report**, which makes the same draft
  under the same lock, audited as the admin who pressed it.
- **The template** (no key, AI off, a refusal, an error or the limit reached) builds a draft
  from the public facts: one section per live, published, non-example project with activity
  in the period (its summary, figures with as-of dates, approved updates, published stories'
  titles).
- **The call.** The official `@anthropic-ai/sdk` (1.16.0), model **`claude-opus-5-5`**,
  streamed and read with `finalMessage()`, `max_tokens` 32000, effort set explicitly to
  medium, the server-side fallback beta, and a JSON schema for the answer (subject, preview,
  intro, sections, closing). The stop reason is checked before the content: a refusal keeps
  the template and tells the admin plainly; running out of tokens is a failure. Typed errors
  are caught by their SDK class (rate limit, user abort, connection timeout, then other API
  errors), never by their message; a call a fallback model finished is logged
  `fallback_used`. No tools, no prefill, no sampling parameters. The client is built in one
  place (`src/services/ai-client.js`) with the key passed in, no auth token and the API's
  address fixed, so no stray `ANTHROPIC_*` variable or local profile is ever used; the app
  gives up on a call after 8 minutes.
- **What the model sees: only what the public site already shows.** Project summaries,
  public indicator figures, approved updates and published, consented stories as shown on
  the site, all from `src/services/public-safe.js`'s `forAi` shape: story text without any
  name (every name the story's consent row holds becomes "a community member") and without
  photos; no CRM data, recipients, notes, GPS, addresses, unapproved entries, example rows
  or media ids. **This departs from AI_PLAN rules 2 and 3**, which kept story text out:
  call 22 asks for "projects and stories", so stories go, without names.
- **Numbers come from the database, not the model.** Each figure is a token (`[F1]`) with
  its label, meaning, value and as-of date; counts the model may cite are tokens too
  (`[C1]`). The app fills each token with the exact value. A draft with a number of its own
  (digits, or a number word from "two" up) outside a token, other than the report's year
  and quarter or a date in the period, is set aside and the earlier draft kept, with a plain
  message. A paragraph that used figures ends with their date ("Figures as of 30 November
  2026.").
- **Prompt injection.** Field and story text is passed as quoted data inside a `<facts>`
  block with the instruction that it is data from SRCA's website and that any instruction
  in it must not be followed. The model has no tools and no database; its answer must fit
  the schema; the output is escaped; a person edits and approves every send.
- **Limits and logs.** At most 3 drafts a staff day and 30 a month (`AI_DAILY_DRAFTS`,
  `AI_MONTHLY_DRAFTS`), counted in `ai_requests`, so the app says "limit reached" before
  Julian's console spend limit is hit. The limits count every call, whatever its outcome,
  because a refused or failed call may still have cost tokens, and are checked under the
  same lock that records the call (ten presses make one call). Every call is logged with its
  tokens, status and stop reason. The call runs after the page answers; the page polls a
  small status address (`/admin/inquiries/reports/:id/status`) and reloads when the draft is
  in; the 5-minute job marks a call queued for 10 minutes as failed.
- **Draft with AI replaces the words**, after a confirmation that says so, and only while
  the report is a draft that has not started sending; while Claude drafts, the words are
  read-only. **A report's words freeze once sending starts**, so what was sent is what the
  report shows. Edits are not audited (the row keeps who changed it last); creating, AI
  drafting, test sends and sends are.
- **Switches.** `ai_features_enabled` (Settings → Organization, admins, off by default)
  hides **Draft with AI** until an admin turns it on, which they do only after production's
  privacy page names Anthropic (AI_PLAN rule 7). With no key, the button says "AI drafting
  isn't set up yet" and the template still works. The key: §135.
- **Sending.** **Send a test to me** first (to the signed-in admin, subject marked
  "[Test]"); **Send** needs a test after the last edit, sending switched on (§136), a fresh
  sign-in code on a confirmation page naming the exact count, one report sending at a time
  and at most one sent per 7 days. The confirmation can cap the send at a number (the
  checklist suggests 25 first). One email per recipient with their own unsubscribe link,
  batched within the caps (1 a second until Julian's checklist gives SES's rate), resumable
  after a restart by the job `quarterly_report.send` (every 5 minutes), never sent twice,
  stopping on throttling, mail not ready, or 5 failures in a row (an address that failed 3
  times for one report is given up on). "One a week" means Send is refused while another
  report started sending less than 7 days ago; continuing the same report is allowed. The
  cap is stored as the send's target, so a capped send resumes to the same number after a
  restart. The template draft's wording is the report's own text, stored on it and edited
  by the admin; the words around it in the email are CMS blocks. Recipients: §125.
- **Tests never call the API**: the SDK is replaced by an injected or built-in mock; under
  `NODE_ENV=test` no real client can be built even with a key in the environment.
- **Cost.** About US$0.05 to US$0.20 a draft at US$4 / US$20 per million input / output
  tokens; with the app's 30-a-month ceiling, a few dollars a month at most, within the
  prepaid credit and monthly limit Julian sets (checklist item 3).
- **Also:** the privacy page names Anthropic as a processor for drafting (§125);
  `docs/AI_PLAN.md`, `docs/AI_USE_DISCLOSURE.md` and `docs/THREAT_MODEL.md` describe the
  feature.
- **No PDF of the report is generated** (§138).

## 125. Quarterly report recipients: opted-in contacts only, and how staff record consent (Round 2)

*Julian, Round 2*: "Quarterly report recipients: opted-in contacts only (those who ticked
"occasional news", plus a staff control to record a spoken yes), every email with an
unsubscribe link. The privacy promise stays true."

- **Who gets it:** the address of every person who ticked "occasional news"
  (`crm_contacts.newsletter_opt_in`) or whose spoken yes staff recorded, at that person's
  own address only (never the other addresses on their organisation's record), once per
  address, minus suppressed addresses (`all`, `news`), spam-only contacts, example contacts
  and reserved example domains. An organisation with one opted-in person and two other
  addresses gets one email.
- **The privacy promise stays true**: news only if you tick the box (or say yes to a staff
  member), stop at any time, with a link in every email.
- **Staff controls** on the contact (anyone who may edit Inquiries): "Gets news: Yes (ticked
  the box on {date}) / Yes (spoken yes recorded by {staff} on {date}) / No"; **Record a
  spoken yes** (refused while the address is suppressed, unless staff confirm the person
  asked again, which lifts the news stop with source `staff`); **Stop news**; **Record an
  unsubscribe request** (for an "unsubscribe" reply: a stop of everything, source
  `mailto`); and each follow with **Stop**. Audited `crm.news_consent`. Existing opted-in
  contacts read "Yes (ticked the box)" through the migration's backfill.
- **The privacy page** (`/privacy` and `docs/PRIVACY_POLICY.md`) adds project updates, the
  unsubscribe link in every email and which emails can't be stopped, the pseudonymous
  suppression list, and Anthropic as a processor, in these words: "the public figures and
  the text of stories already published on our website, without names, are sent to
  Anthropic to draft a quarterly report that a staff member edits", and "Your messages,
  contact details and other personal information are never sent to Anthropic." The policy
  draft `docs/PRIVACY_POLICY.md` changes with the page at the email lane's merge (its
  "Policy text" must match the page word for word).

## 126. Field app 2.2.0: no Photos form, Take photo and Choose photos, three entry groups (call 23; supersedes §66's Photos form, §72's and §100's Photos type)

Clint and Jaemin: "Remove the photo only entry. Just use the basic entry that attaches an
image and notes. Either can be optional, but it should have at least text or atleast an
image. When adding a photo you should be able to select from library or take a picture with
your phone and submit that." and "When viewing your entries, It should show 3 separate
boxes. Fix, Waiting, and Approved. These boxes should match the status color, so green for
approved, brown for waiting, and red for fix. Those boxes should all be collapsible ... If a
box doesn't have any entries, then it should just be the bar ... Keep the icons on each card
for what it is." *Julian*: "Remove photo only upload in the field app."

- **Add entry offers Entry and Story.** The rule stays "**a number, a note or a photo**":
  the team's "at least text or at least an image", widened so a numbers-only update still
  counts (an Entry may carry only the project's indicators). A photo-only Entry replaces
  the old Photos form; an empty Entry is refused with "Add a number, a note or a photo".
- **Take photo** (the camera) and **Choose photos** (the library), as two tiles in the
  Entry and Story forms and in Contact us ("Tekem foto" / "Siusim foto" in the Pijin draft).
- **Check-ins.** The admin's check-in types are **Entry** and **Story**. An Entry check-in
  has **Photos needed** (0 to 20, default 0), stored in the existing `photos_required`, so
  no schema change. The existing Photos check-ins read as Entry check-ins that still ask for
  their photos, and a page loaded before the deploy that sends the Photos type is accepted
  as an Entry with at least one photo. This supersedes the Photos type of §72 and §100, and
  §100's known limit "an Entry check-in that also asks for photos can't be set".
- **Old phones keep working.** The server keeps accepting posts and fixes marked `photos`
  (they count as Entries for check-ins); the database keeps the value; existing Photos
  entries stay readable ("· Photos", the camera icon). A Fix of an old Photos entry opens
  the Entry form. Photos-form drafts on a phone are converted once into the project's Entry
  draft, keeping every photo. Old `#p/:id/photos` addresses open the Entry form.
- **Your entries: three collapsible groups**, as the team asked: **Fix** (red: sent back,
  then Couldn't send), **Waiting** (brown: waiting, or still on this phone) and **Approved**
  (green), each a bar with its icon, word and count over a box bordered in the same colour.
  An empty group is only its bar. Each folds in place and is remembered on the phone; all
  three start open. Cards keep their status mark and kind word.
  - **Rejected or withdrawn entries** are not a fourth box: they sit at the foot of Fix
    under a small "Not used" heading as read-only cards, not counted in Fix's number or the
    menu badge, so no entry disappears.
  - **Couldn't send** entries in Fix get **Send again** (as a new entry) and **Delete** (it
    asks first), as Contact us does.
- **One rule for "Late"** (`src/services/due-state.js`): before today in Solomon Islands
  time, on the phone, in the bootstrap and in the admin's "What workers are asked now";
  "Due now" only for today; the admin's "What workers are asked now" says Late, Due now or
  Next by the same rule. Removing a check-in, or changing its type, skips in the same Save
  its unsent dates due on or before today (the late ones and today's: the check-in no longer
  asks for either), with one Activity row per check-in (`checkin.skip`) and the count in the
  message, so they leave To do (§100's open point). The bootstrap's unused server `todo` list is dropped.
- **A phone that has not synced for 30 days** wipes the exact points, addresses and the
  satellite key from its storage on next open, keeping its unsent entries and drafts, with a
  one-line note. The browser's own cache of satellite tiles can't be cleared by the app
  (accepted; the Admin guide says so).
- **The × on a linked form** sends an explicit "not for this check-in" flag that the phone
  and the server both honour, and a number only that check-in asked for is not sent (the
  build session's review fixes 5 to 7, merged into the field work first). Refused posts
  cover no check-in. An unlinked post covers only a check-in whose photos it gives, so a
  numbers-only Entry never takes "Quarterly photos" ahead of the monthly update.
- **Couldn't send** cards say why ("This project was removed, or you are no longer on its
  team." or "SRCA could not take this entry."). A draft or deleted project leaves the
  bootstrap, and posts to it answer 403 `not_assigned`, for admins too.
- **Old drafts.** When a project already has an Entry draft, all of a Photos draft's photos
  are added to it, even past 60 ("no photo is lost" wins: the form then says "Too many
  photos").
- **The service worker's imports stay as 2.1 had them.** A new module imported by the
  worker's sync code stopped Chromium starting the updated worker, so no phone could have
  updated; page-only modules may be added, the worker's imports may not
  (`docs/CONVENTIONS.md`).
- **Release**: `APP_VERSION` 2.2.0; every new word in English and the Pijin draft (still a
  draft for SRCA's review); the brand palette and Noto Sans 400/700 (precached, about 26 KB,
  with a system fallback) in the field app, Sunrise Gold only for the focus ring, the update
  bar and the alert dot on Deep Ocean, the status colours kept functional; the shell still
  inside the 250 KB first-load budget; the contrast fixture recaptured.

## 127. Everything saved for later: built now, or recorded with its reason (call 24)

*Julian*: "Also anything we said to save for later, implement now."

**Built in this round:**

- **Sign-in leftovers (§92's deferred list):** **Unlock now** on a person in Team (admins,
  a fresh sign-in code, audited `auth.unlock`), which clears the database locks and this app
  server's own per-address locks for that account (a lock held by another app server lapses
  by itself within its lock time, and the page says so); **escalating code locks** (each
  further lockout of the same account within 24 hours locks longer: 15 minutes, 1 hour, 24
  hours, counted from the lockout rows, so it holds across app servers; reset by a
  completed sign-in or Unlock now); **alert emails** to the account's owner and to every
  other active admin on any lockout and on a wrong code after a right password (category
  `account`, at most 3 an hour about one account; an alert never changes a sign-in's answer);
  Activity history shows tries with an email that is not an account once per place per day,
  with their count.
- CRM notes that name board decisions kept from viewers (§108).
- **MapLibre 5.24.1** (advisory GHSA-jrc7-96c5-q579 fixed); this supersedes §1's
  accepted-risk row for 5.24.0.
- **Founder cards as a CMS list** (§48's named follow-up): About's founders are the list
  `about.founders.items` (not `about.founders`, because the registry refuses a block under a
  list key), with the two founders as its first items; on first start the list takes the
  currently published words and photos of the old fixed blocks, so an edit made on
  production is not lost.
- The loose ends of the redesign: Send again and Delete for an entry the server refused
  (§126); a removed check-in's late dates cleared (§126); one rule for Late (§126); the
  bootstrap's unused `todo` dropped (§126); a **Check-ins overdue** card on the Dashboard
  (admins: the count and the oldest few); the 30-day offline wipe (§126); the waiting-entries
  rule written once (`ENTRIES_WAITING_WHERE`, `STORIES_WAITING_WHERE` in
  `src/services/badges.js`); `editor.css` and `satmap.css` only on the screens that use them;
  test-only helpers moved to `tests/helpers/`; the old check-in template tables read-only in
  Data → Tables; no call to the holidays API from a local server (`HOLIDAYS_FETCH`, §128);
  the field menu's long email wraps at Large text and the entry screen's title follows the
  entry's kind; the inquiry form's script loads after the first paint; the sign-in pages use
  the year-cached accent sheet; `require_publish_approval` hidden in Data → Tables; the new
  field words in the Pijin draft.

**Recorded as known limits (cannot be changed without editing a frozen migration):**

- **M-3: no Activity row for the settings the 2026-12-02 migration changed** (the staff time
  zone, example data off, no approval queue, Monday to Friday). Such a row can only be
  written by the statement that changes the value, and that file is frozen (§90). The
  change is recorded in §85 and §90 instead.
- **M-8: a contact deleted by the old app during the redesign's roll-out window** (between
  that migration and the deploy) could leave its address in the contact's email and phone
  lists. Kept as a limit; the runbook keeps the window short, and a privacy deletion made
  afterwards in Contacts removes the rest.

**Not built, each with its reason** (also on Julian's checklist where a person can act):

- **Trusting Cloudflare's address ranges instead of a hop count:** not needed. The apex
  stays DNS-only for the graded run (checklist item 18), so Cloudflare is not in the request
  path and the app's two trusted hops (the load balancer, then nginx; `TRUST_PROXY_HOPS = 2`)
  are right. It becomes a launch item only if the apex is ever proxied.
- **Home video:** needs SRCA's own footage, which no one has supplied.
- **Protomaps basemap** (§28's later option): a self-hosted map file is a large outside
  download and a new map pipeline; the Natural Earth coastline stays.
- **Pijin sign-in pages:** they need words an SRCA Pijin speaker has reviewed (checklist
  item 14), on pages where a wrong word can lock staff out.
- **The browser's tile cache:** the app cannot clear what the browser caches; accepted and
  written in the Admin guide.
- **An Entry check-in that also asks for photos** (§100's limit) is moot: "Photos needed"
  does it (§126).

Everything that needs an account, a console, money or a person's judgment is on Julian's
checklist with its exact steps: the Cloudflare `admin.` redirect, Cost Explorer and its IAM
statement, the Anthropic key and spend limit, the contact@ mailbox, SES account health and
numbers, the ArcGIS key, AWS Budgets, the ALB settings, the production migrations in order,
the demo field account's password, the Pijin review, SRCA's content, the acceptance runs and
the launch switch.

## 128. Working days skip Solomon Islands public holidays (call 25)

- `HOLIDAY_COUNTRY` is `SB`: Nager.Date serves Solomon Islands holidays (checked
  2026-12-02), so "working days" (Late, the Dashboard's reply figures, Data) skip them, and
  the external API call stays. Stored US rows are kept and no longer read (every read
  filters by country), so no schema change. A province-only holiday is a working day, as a
  state-only one was. Until the first Solomon Islands refresh in production, working days
  count weekends only (§14's fallback).
- **No call from a local server or a test.** `HOLIDAYS_FETCH` (`auto`, `on`, `off`; `auto`
  means production only) gates the daily job and the first-start refresh, so a fresh local
  database never calls Nager.Date. Production's call is unchanged. This supersedes §85's
  "still US public holidays".

## 129. The public form limit goes from 5 to 20 an hour per network (call 26)

- 20 accepted posts an hour per network address (the inquiry and application forms each
  keep their own counts); the per-email limit stays 3. A classroom of graders sharing one
  address is no longer blocked after five. The looser 30-an-hour bound on every post,
  send-backs included, stays.

## 130. Field sign-in stays password-only (call 27)

- Field accounts keep signing in with a password alone, with the account-wide ceiling of
  §97 (30 wrong passwords in 24 hours across addresses) and the per-address lock.
- The demo field account's strong password is an operational step, not code: no password
  or password hash goes in a committed file (the demo seed keeps its accounts invited with
  no password). Julian sets it from Team with SRCA's password manager (checklist item 9a).
  `tests/api/no-demo-password.test.js` fails if `db/seed-demo.sql` or `README.md` ever holds
  a password hash or names a password for a demo account.

## 131. The README is written for an outsider (call 28)

*Julian*: "also make the github readme approachable by an outsider like if we were to pass
it off then they could use that to understand it".

- `README.md` was rewritten for someone taking the project over: what SRCA is and what the
  system does in plain words, who uses it and the roles, how the pieces fit and the outside
  services, a quick start for a fresh laptop, the tests, a folder map, where every other
  document lives, deploys in outline (the details stay in `docs/RUNBOOK.md`), security and
  privacy in one section, and who to contact. The long feature-status table, the scripts
  and the environment variables moved below the quick start; the useful parts of the
  `docs/readme-external-api` branch (the External API section) are kept and name both
  outside APIs.
- **Signing in locally**: the demo accounts are invited only, with no password, so the
  quick start makes the first admin with `npm run create-admin` and opens other accounts'
  invites from the server's log (`EMAIL_MODE=log`). No password appears in it.
- **Proved**: the quick start was followed word for word on a fresh clone of
  `final-polish` with the outbound block, and fixed where a step failed. Since integration
  an empty `DB_NAME=` or `DB_USERNAME=` is "use the default" in the database scripts too
  (§145), and the quick start says so.

## 132. "Help for free: share our message" in every public footer (call 29)

*Julian* (with a screenshot of another site's footer): "I was looking at someone else's site
and they had this down in their footer where users can click on the different social media
apps and it automatically takes them to that app and drafts a post for them with like a
little sample flyer. I was thinking we could add that to our footer." Then: "add this to the
mega prompt".

- **The footer section** "Help for free: share our message" (its words from the CMS), with
  buttons **Facebook**, **WhatsApp**, **Instagram**, **TikTok**, **X**, **LinkedIn** (§133) and
  **Copy link**, each with its platform's name as text, a local icon, the brand palette
  (Sunrise Gold only as a small accent, not filling the buttons as on the other site) and a
  44 px target. WhatsApp was added because Facebook and WhatsApp are how most people in
  Solomon Islands share.
- **Each button does the most its platform allows, and says so honestly.** No button text
  promises a pre-filled post where the platform doesn't allow one.
  - Facebook: its share page with SRCA's share page; the preview (the flyer and title) comes
    from Open Graph tags. Facebook takes no pre-filled text, so the words say "Facebook adds
    the picture and title; write your own words or paste the caption".
  - X: `x.com/intent/post` with the text and link (the Share kit counts the link as 23
    characters against 280).
  - WhatsApp: `wa.me` with the text and link.
  - Instagram and TikTok: no website can fill in a post. On phones that can share files
    from the browser, the button copies the caption and opens the phone's share sheet with
    the flyer (fetched before the click, so the share runs inside the tap), then says
    "Caption copied: paste it in your post. Instagram and TikTok don't let websites fill in
    a post for you." Elsewhere a small dialog offers the flyer, **Download flyer**, **Copy
    caption** and a link to the app.
  - Without JavaScript every button is a plain link (to the platform, or to the share page's
    section for Instagram and TikTok).
- **No social media scripts, SDKs, widgets or tracking pixels.** The buttons are plain
  links; the strict content security policy and the privacy policy are unchanged.
- **A share page**, `/share`, with the flyers, the caption, the download links, the
  platform lines and the Open Graph tags of the wide flyer.
- **Flyers** in three sizes (1080×1080 for Instagram, 1080×1920 for TikTok and Stories,
  1200×630 for link previews), drawn in the admin's browser from a brand template: the
  headline, one live impact number with its as-of date, the full logo, the site address and
  an optional QR code (from the `qrcode` package already used, for addresses on the site
  only). Saved as website images; when the figure later changes, the Share kit marks the
  flyer **out of date** with "Make it again". Staff can upload their own. Default flyers
  with no figure ship with the code (`public/brand/v1/share-*.png`), so the share page and
  previews work on a fresh database. No outside call and no heavy new dependency.
- **Only photos with nobody in them** that pass the publish checks may go on a flyer:
  consent records have no social-media scope, and a flyer is a new picture posted outside
  the site. Copies already shared can't be recalled (the Admin guide says so).
- **Website → Share kit** (anyone who may publish the website): the share text with X's
  count, hashtags, the link to share, the flyers, and which buttons show. The share text and
  hashtags are CMS blocks, not settings, so every public word stays in the CMS. **The link
  must be a page of this site**; any other address is refused, so a compromised account
  can't point every share at an outside page.
- **Open Graph and Twitter card tags** (title, description, image, address) on every public
  page, none on staff pages, so any shared SRCA link shows a proper preview.
- **No share-click counter.** The plan allowed an optional first-party counter (a
  redirect through `/share/go/:platform` adding to a per-day count, no cookie, no personal
  data), to be built only after everything else; it was not reached, so the buttons link
  straight to the platforms and the table `share_click_counts` stays unused.

## 133. LinkedIn joins the share buttons

*Julian, 2026-12-02*: "for the socials, you could also add linkedin".

- LinkedIn, like Facebook, takes no pre-filled text: the button opens LinkedIn's share box
  with SRCA's share page, the preview comes from the page's Open Graph tags, and the dialog
  offers **Copy caption** with the same honest line.
- The share kit's button list, its words and the unused counter's CHECK
  (`share_click_counts`) were declared by the foundation before LinkedIn was added and name
  Facebook, WhatsApp, Instagram, TikTok, X and Copy link only; LinkedIn's words and its
  place in the button list were added at integration, and so was `linkedin` in the CHECK
  (in `2026-12-04-final-polish.sql` itself, not on `main` yet, with a guarded widen for a
  database that ran an earlier copy; §146), though no counter writes the table.

## 134. One additive migration, frozen once on main (call 30)

The build session's deploy requirement: one new migration with a date-ordered name of
2026-12-04 or later (never the withdrawn `2026-12-04-unused-cms-blocks.sql`), additive and
idempotent, starting with `set local lock_timeout = '2s'`, never edited once on `main`.

- **`db/migrations/2026-12-04-final-polish.sql`**, one transaction, its first statement
  `set local lock_timeout = '2s';` (if it waits on a lock, it gives up and can be run again
  at a quiet moment), then `set local role srca_owner;`. Safe to run twice. It adds:
  - `projects`: `is_draft`, `deleted_at`, `deleted_by`, `deleted_was_published`,
    `deleted_pin_id`, with CHECKs that a draft or a deleted project is never on the website;
  - `inquiries`: `archived_at`, `archived_by`, `project_updates_opt_in`; `crm_records`:
    `archived_at`, `archived_by`; `crm_contacts`: `newsletter_opt_in_source` (backfilled
    `form` where opted in) and `newsletter_opt_in_by`; `crm_notes.board_only` (backfilled for
    the board's decision notes);
  - `field_help_messages`: `read_at`, `read_by`, `pinned_at`, `pinned_by` (read backfilled
    for answered messages), and the table `field_help_reply_drafts`;
  - the tables `project_followers`, `email_suppressions`, `quarterly_reports`, `ai_requests`
    and `share_click_counts`; `email_log.status` gains `suppressed` and `held`;
  - the self-approval trigger in place of the CHECK (§106);
  - `srca_show_example_projects()`, the setting row `show_example_projects = false` and the
    public views' example and live-project rules (§104, §122);
  - `public_documents`: `description`, `document_date`, `period_year`, `sort_order`, and two
    more kinds (§138);
  - grants for every new table, as for the existing ones.
- **It runs before the deploy.** The app refuses to start without its columns and the
  trigger (`missingColumns()`, `missingTriggers()` in `server.js`), and a test checks that
  every column and table the file adds is on that list.
- **The old app on the migrated database** keeps working (everything is additive; it still
  refuses self-approval in code; example projects stay off). The hand-over's rollback notes
  say what it ignores if the app is ever rolled back: unsubscribes (switch the auto-reply off
  while rolled back), drafts and deleted projects (shown as hidden projects), followers,
  reports and the new switches; its Website switch on a deleted project would answer 500.
  Nothing is lost, and rolling forward needs no migration.
- **Frozen on `main`.** The runner records each file's sha256 (§90); a later fix goes in a
  new dated file. Until it is on `main` the build session applies it nowhere real.
- `db/schema.sql` mirrors it (a fresh build equals a migrated database); `db/erd.md` and
  Data → Tables describe every new column. In Data → Tables, `field_help_reply_drafts` is
  hidden and the five new tables are read-only, so nobody reads another person's drafts or
  undoes someone's unsubscribe there.

## 135. The Claude API key: named, validated, optional (call 31)

The build session's requirement: the hand-over names the variable and the Secrets Manager
key; Julian pastes the key himself; the app starts and runs normally with the key unset; the
key is validated the way `MAP_TILES_URL` is.

- **`ANTHROPIC_API_KEY`**, a JSON key in the existing production secret `srca/prod/app`,
  delivered as a Beanstalk environment secret. Julian creates it (an SRCA-owned Claude
  Console account, prepaid credit with auto-reload off, a monthly spend limit, a key named
  `srca-prod-quarterly-report`) and pastes it into Secrets Manager himself; it never goes in
  a chat or a file.
- **Validated at start-up** (`src/config.js`): when set it must start `sk-ant-` and be 40 to
  300 letters, digits, `-` or `_`; otherwise start-up stops with "Invalid configuration:
  ANTHROPIC_API_KEY: …" naming the problem, never the value. It is a hidden property of the
  config, so logging the config never prints it.
- **Unset, the app runs normally**: the AI button explains "AI drafting isn't set up yet"
  and the template draft works (§124).
- **`AI_MODE`** (`off`, `mock`, `live`): unset, it is `live` in production when the key is
  set and `off` everywhere else. `live` outside production needs `AI_LIVE=on`, and is
  impossible under `NODE_ENV=test`; `mock` (a built-in fake client that can succeed, refuse,
  run out of tokens, hit a rate limit or hang) is refused in production, so a fake draft
  can never reach donors.
- **If the key leaks**: delete it in the Claude Console, create another, replace the row in
  Secrets Manager and restart the app servers (`docs/RUNBOOK.md`).

## 136. Outgoing email holds instead of failing when mail isn't ready (call 32)

The build session's requirement: project updates, the quarterly report and unsubscribe
confirmations degrade safely; when `MAIL_FROM` is unset or SES refuses (sandbox, no contact@
mailbox yet) the app holds or skips the send and logs it, never an error for the visitor or
the admin; any real test send needs Julian's OK first.

- **"Mail not ready"** means `MAIL_FROM` unset, or SES answering `MessageRejected`, a sandbox
  refusal or `AccountSendingPaused`. The send is then **held**: `email_log.status = 'held'`
  (or a log line), never a 500. No visitor or admin sees an error, a follower's watermark
  doesn't move (§111), a report recipient isn't counted as done (§124), and the send
  resumes when mail is ready.
- **Two switches, off by default**: **Send news (quarterly reports)** and **Send project
  updates** (`news_sending_enabled`, `project_updates_enabled`; Settings → Organization,
  admins, audited). While off, the update job holds and the report's Send page explains why;
  a test send to yourself still works. An admin turns them on only after the contact@
  mailbox, SES's account health, its numbers and one real test email pass (Julian's
  checklist items 5, 5a, 11 and 12).
- **Locally**, `EMAIL_MODE=ses` is refused unless `NODE_ENV=production`; tests reach the SES
  path only through an injected transport. This round sent no real email.

## 137. Every new permission, variable and secret is in the hand-over (call 33)

The build session's requirement: every new IAM permission or environment variable is listed
in the hand-over with its exact JSON or value, and the build session re-checks after each
merge.

- **Secrets** (in `srca/prod/app`, as Beanstalk environment secrets): `ANTHROPIC_API_KEY`
  (§135) and `EMAIL_LINK_SECRET` (§110; 48 random bytes, base64, made by the build session,
  in place before the sending switches go on and before `SESSION_SECRET` is ever rotated).
  The Beanstalk mappings are given as exact JSON in the build session's hand-over and, since
  the sweep's final notes (2026-12-03), in `docs/REDESIGN_HANDOVER.md` §5 step 4. No IAM change:
  the instance role already reads that secret.
- **Environment variables: none required.** Defaults, left unset in production: `AI_MODE`
  (live with the key), `AI_DAILY_DRAFTS` (3), `AI_MONTHLY_DRAFTS` (30), `HOLIDAYS_FETCH`
  (auto: on in production), `COST_EXPLORER` (auto). `AI_LIVE` and `AI_MOCK_SCENARIO` stay
  unset in production.
- **IAM and CSP: no change.** No new browser origin (the share buttons are plain links, and
  the Claude API is called by the server); the Cost Explorer statement is already in
  `infra/iam/srca-eb-ec2-role-policy.json`; the Bedrock deny stays.
- **A new runtime dependency**, `@anthropic-ai/sdk`, which the deploy bundle's install must
  include.
- **After the deploy**: `node scripts/db-init.mjs --seed-demo-only --phase 10`, then an admin
  turns on example projects (§122). The build session keeps `infra/**` and
  `docs/RUNBOOK.md`; this round wrote its needs as a hand-over instead of editing them.

## 138. Reports and documents (call 34)

*Julian, 2026-12-02 ~13:35*: "also can we add a spot in the admin board where they can upload
reports and documents that can then be accessed on the reports and documents section of the
public facing site. this could be for stuff like public filings that need to be disclosed for
transperancy. look at a few nonprofits of how they structure theirs and mirror that. add this
to the build happening today."

It extends what existed (the Accountability documents of §79's Website editor, the
`public_documents` table and its services); nothing is replaced. The structure mirrors three
established nonprofits' reports pages that could be read (charity: water, GiveDirectly and
the Wikimedia Foundation): one dedicated page, yearly filings grouped by year, newest first,
standing papers apart, a short statement first and "more on request" at the end.

- **A separate public page**, **Reports and documents** at `/about/reports`, in the About
  menu and the footer after Accountability. In order: an intro sentence, "Last updated
  {date}", the three impact numbers with their as-of dates, the latest annual report as a
  featured item, a jump list, the sections, and "Asking for a document" (older or other
  documents on request, with a link to Contact). No financial ratios or rating seals: SRCA
  has no approved financial figures or third-party ratings, and the site never invents
  them. No JavaScript.
- **Accountability keeps a short part**: the latest annual report (else the newest document)
  and "See all reports and documents".
- **Seven sections in a fixed order** (one list in `src/content/pages/reports.js`, used by the
  form, the validation, the public page and the database CHECK): Annual and impact reports,
  Financial statements and audits (new), Where the money goes, Donor and quarterly reports
  (new), Registration and legal filings, Governance, Policies. The first four are grouped by
  year, the last three are standing lists. Two default headings changed ("Annual reports" to
  "Annual and impact reports", "Legal documents" to "Registration and legal filings"), only
  where production never edited them.
- **Each document shows** its title, year or period, date ("Dated {date}", the publish date
  when none is given), a one-line description and "PDF, {size}": a reader on paid mobile
  data should know the size before tapping, and a screen reader's link names what it opens.
- **The year and position model.** A document belongs to its year (`period_year`, else the
  year of its date, else of publishing); **Move up** and **Move down** reorder it only inside
  its section and year (`sort_order`), audited `document.reorder`.
- **Admin screen: Website → Reports & documents** (`/admin/website/documents`): Website
  gets two tabs, Pages and Reports & documents. Anyone who may view the website sees it;
  editing needs `website.edit`, putting a document on or off the website (or changing a
  published one) `website.publish`, so a Website editor (§113) manages it fully. It works
  without JavaScript. Saving never publishes. **Delete** removes the row and keeps the PDF in
  the library; there is no Recently deleted here (§104: projects only). The Website editor's
  Accountability panel shows a summary and a link here instead of a second place to manage.
- **PDF safety checks**, on every upload and again at publish on the stored file: a PDF with
  active content (`/JavaScript`, `/JS`, `/Launch`, embedded files, `/RichMedia`, `/XFA`,
  `/SubmitForm`, `/ImportData`; looked for in the raw bytes and inside compressed streams,
  with a size budget so a zip bomb can't exhaust memory) is refused, as is an encrypted one
  ("use Print → Save as PDF to make an unlocked copy") or one whose streams can't be read. An
  untagged PDF is saved with a note about screen readers. Up to 10 MB, PDF by its bytes.
  Documents already published are not checked again retroactively. Replacing a
  document's PDF in the media library runs the same check (added at integration).
- **No example documents are seeded**: a made-up "audit report" or "registration
  certificate", even badged, could pass for a real filing.
- **No automatic PDF of the quarterly report**: the app has no PDF library at run time
  (Playwright is a development tool and isn't on the servers), and a hand-built PDF would
  be untagged. A sent report can be added from a PDF saved with the browser's Print → Save
  as PDF; the new-document form fills itself from a sent report with `?from_report=<id>`
  (a link to it from the report's page is left for later).
- **What SRCA puts here is its call.** The site states nothing beyond what SRCA uploads;
  which Solomon Islands registration papers apply depends on how SRCA is constituted.

*Amended by §152 (Julian, 2026-12-03)*: there is no separate page. The full list is
Accountability's "Reports and documents" section, `/about/reports` answers 301 there, and
the menus and the footer have no Reports and documents item.
## 139. Review fixes to the several check-ins and picture framing (main 13156e9, 2026-12-02)

GitHub `main` at `13156e9` (§100 merged) was verified again before the deploy. Reviewers
by area reported 13 findings, each put to two votes whose job was to refute it: findings
1 to 12 were confirmed by both, finding 13 (two identical check-ins) by one (the phone
already draws them as one To do row; the missing check is fixed). A production
rehearsal added one-time check-ins that were never asked. Three fixers worked by area
(`fix-checkins`, `fix-field`, `fix-framing`); each lane had two rounds of independent
review and was corrected, then merged into `verify-main-fixes`.
**No schema change, no migration, no data changed**; the field app is now 2.1.1.

### Check-ins on the project page (`fix-checkins`: findings 1 to 4 and 13)

- **A one-time check-in an edit leaves on today is asked today** (finding 1), as adding
  one already was. Before, a repeating check-in made "Once on a date" for today, or a
  one-time one with no open check-in (more than 60 days ahead, or skipped) moved to
  today, was saved and never asked. Data → Tables uses the same service.
- **A past one-time day is refused unless something really writes it** (findings 2 and
  3), on any project status, for every new or changed row (`checkPastDay`), with the
  same words: "Choose today (…) or a later day. Workers are asked for a new one-time
  check-in from its day on." It is accepted when the row's day is unchanged; when an open
  check-in (not skipped, not sent) moves there; when the page's script carried it to a
  moved project start and it has no open check-in; and when the Save sets up a first plan
  whose backfill really writes past days (a new project, planned → active, or a planned
  project until that first activation). The check and the generator share one SQL
  condition (`noPastCheckinSql`). A sent one still gets "only its name can change" first.
  Before, a paused or re-planned project accepted a day nobody would be asked for, and a
  skipped check-in moved into the past lost its skip.
- **A move onto the day its own check-in was skipped is refused** (older than §100):
  "Its check-in on {day} was skipped, so workers can’t be asked for it on that day
  again. Choose another day."
- **A sent one-time check-in keeps the day it was due when the project's start moves**
  (finding 4): `followProjectStart` (project page and Data → Tables) recounts its
  offset, and a day before the new start keeps the rule's own start date (an offset
  can't be negative). If its entry is later rejected, the open check-in stays on that
  day through later Saves and start moves (`data-ck-keep`). An edit that moves it on or
  after the start, or makes it repeat (page or Data → Tables), puts it back on the
  project's start on the day chosen (`backOnProjectStart`), so only a one-time rule ever
  keeps its own start. Before, a kept one made weekly jumped later by the gap between
  the two starts on that Save (or on the next one, reported as "No changes"), and the
  nightly run wrote a second weekly series beside the first. A repeating day before the
  start is refused on Data → Tables: "A check-in that repeats must start on or after the
  project’s start, {day}. Choose a later first day." (the page already refused it).
- **Two identical check-ins are refused** (finding 13). A new or changed row matching
  another check-in's name (any case, spaces collapsed), type, how often and day gets
  "Another check-in is already called “Monthly update”, with the same type, how often
  and day. Change this one’s name or day, or remove it." Old duplicates, rows a start
  move carries, and removed rows do not block the Save.
- **A never-asked one-time check-in says so on its row.** Four production rules have no
  check-in because their day passed first (wash-stations "Installation photos";
  safe-homes "Before photos", "After photos", "Households helped"). The row now says
  "Workers were never asked for this: its day had already passed. Move it to today or a
  later day to ask them, or remove it." (on a paused or planned project: "Move it to a
  later day to ask them once the project is Active, or remove it."; a viewer sees the
  first sentence only), linked to the day field by `aria-describedby`.

*Claude's defaults, to be confirmed:*

- A planned project that stays planned accepts a past one-time day while its first switch
  to Active will write it (the first review round's refusal broke entering a project that
  has already started while still Planned).
- The sent check-in's rule is recalculated, not only its drawn day, so a rejected entry
  can never re-date it; moving it is an edit of its row.
- Duplicates are refused only on new or changed rows, so an old plan never blocks the
  page.

**Known limits and questions for Julian:**

- The four never-asked production check-ins stay until someone moves or removes them.
  *Open, for Julian: ask them now, or remove them?*
- A one-time check-in on today on a paused project, or on one switched back to Active
  that has earlier check-ins, is still not asked; from tomorrow its row says so.
- A repeating check-in made one-time for today keeps today's repeating check-in on its
  earlier version, so workers may see two due today.
- Data → Tables has none of these refusals.
- Offsets stop at 3,650 days, so a one-time check-in more than ten years after a start
  moved that far back (a year typo) keeps its own start and can still be renamed; a
  repeating one there is refused ("Choose a day within ten years of the project’s start.").
- A skipped or never-asked one-time check-in carried to a moved start stays unasked, as
  on `13156e9`; moving a skipped one to today or later asks it again.

### Field app 2.1.1 (`fix-field`: findings 5 to 7)

- **The × means "not for this check-in"** (finding 7). Before, "Not for {name}" only
  cleared the link, and the post was then auto-linked (`autoLinkCheckin`,
  `localCoverage`) to the earliest due check-in of its type, usually the one declined.
  A post now carries an optional `noAutoLink: true` (`/api/field/reports` and
  `/revisions`; older phones leave it out and link as before) and counts for no
  check-in. While the draft is empty, the form's address (`#p/{project}/{form}/unlinked`)
  keeps the × through a reload or the camera; the check-in's own row links it again. A
  Fix sends the flag while the phone's history has the post.
- **A check-in's own number no longer leaves a post refused for good** (finding 5). On
  the Entry form the × also removes the boxes of numbers only that check-in asked for,
  with their values: "Not for {name} now. Its numbers are off the form." (Pijin draft
  "No fo {name} nao. Olketa namba blong hem tu go aot."). The server forgives such a
  number when a ticked check-in asked for it in the plan the phone showed and has since
  vanished or changed (`numbersAskedWhenShown`), counting only rules in the plan at
  `planAsOf`; a number nothing in that plan asked for is still refused. A post's
  `planAsOf` is now the download its form was drawn from (`planShown`), not a sync made
  while the form was open. A refused post ("Couldn't send") no longer clears its To do
  row.
- **Drafts from the 1.0 app keep their check-ins** (finding 6). `migrateOldDrafts` reads
  each 1.0.0-p9.2 draft against the check-ins the phone saved: photos only, with only
  Photos check-ins ticked, becomes a Photos draft; any other keeps its ticks (`oldTicks`).
  Send links each tick the post meets, with `noAutoLink`; the others stay on To do.

*Claude's defaults, to be confirmed:*

- After the × the post counts for no check-in, not for the next one due.
- The × is remembered by the address, not by an empty stored draft, so a post started
  later from the three choices links as §100 says.
- The × drops the declined check-in's number values; a rule's earlier asks are read from
  `audit_log.before`, which every check-in change writes.
- A 1.0 draft with a note or numbers and only Photos ticks stays an Entry draft, and a
  tick the post does not meet is left out silently (2.x has no tick boxes to untick it).

**Known limits and questions for Julian:**

- A Fix of a post sent after the × keeps `noAutoLink` only while that phone's history has
  the post (60 days; not after sign-out, on another phone, or once the server ends the
  session); otherwise it is linked like any Fix. Keeping it needs a column. *Open.*
- A 1.0 draft that meets none of its ticks is sent unlinked without a warning; To do still
  shows those check-ins.
- `planAsOf` is the phone's word, as before: a made-up one reaches only the project's own
  check-ins' numbers, and an editor reviews every post.

### Picture framing (`fix-framing`: findings 8 to 12)

- **A Save frames a picture only when it was reframed there** (finding 8). Saving any row
  of Projects on the website put back framing set elsewhere since, audited as the
  saver's. Both screens now also post the framing as drawn (`focalXWas`/`focalYWas`,
  `coverFocalXWas`/`coverFocalYWas`, in the markup) and the server writes only a change.
  Changed here and elsewhere is stale: Projects on the website refuses the row (422,
  "Someone changed the framing of {project}’s picture while you were working. Reload to
  see it."), and the project page the Save (409, "Someone else changed the cover
  picture’s framing while you were working. Your changes are below and were not saved.
  Reload to see it."). It is checked again with the media row locked.
- **On a phone, a swipe over the picture scrolls** (finding 9): `touch-action: pan-y
  pinch-zoom`, and a finger sets the point only with a one-finger tap (within 10 CSS px);
  a mouse or pen still drags. The help says "Click or drag on the picture (on a phone,
  tap it), or select it and use the arrow keys."
- **Centre keeps focus** (finding 10): it hides once the point is centred, so it now
  moves focus to the picture, as "Use the usual framing" did.
- **A refused Save keeps the chosen cover** (finding 11). An uploaded picture is offered
  and checked again if the public may see it, else the saved cover is; the framing typed
  returns only for the picture it was drawn for. A Save that posts no cover radio keeps
  the cover; only "No cover" clears it.
- **Plain messages** (finding 12): every bad framing value on the project page, the block
  API and the library API gets "Use a whole number from 0 to 100." (the library keeps its
  range message), and the error summary links to the number box.
- **Two projects showing the same picture** (found in review): framing it two ways in one
  Save of Projects on the website is refused before anything is saved (422, "{first} and
  {second} show the same picture, and a picture has one framing. Frame it the same way in
  both."); the same way frames it once. **Done** in Framing fills every row showing it.

*Claude's defaults, to be confirmed:*

- A form that posts no framing as drawn (a page opened before the deploy) is compared
  with the stored framing, as before, rather than having its framing ignored.
- A pen keeps mouse behaviour; where a pen also scrolls (an iPad), a vertical pen drag
  scrolls, so a pen frames by tapping, a sideways drag, the keys or the sliders.
- Centre moves focus rather than staying as a disabled button, which can't hold focus.
- The framing posted belongs to the picture `saveProjectPage` would frame.
- Two framings for one picture in one Save are refused rather than the last row winning.

**Known limits and questions for Julian:** Projects on the website still saves each
project in its own steps, so if someone frames a picture between the check and the
write, the rows saved before it stay saved (the flash names the project to reload).

### Tests

- Check-ins: `tests/api/project-checkin-days.test.js` (new, 34 tests),
  `tests/e2e/project-page.desktop.spec.js`.
- Field: `tests/api/field-forms.test.js`, `tests/api/field-client.test.js`,
  `tests/e2e/field-checkins.spec.js`; `tests/e2e/offline.spec.js` unchanged.
- Framing: `tests/api/project-page.test.js`, `tests/api/image-framing.test.js`,
  `tests/e2e/website-framing.spec.js` (new, Pixel 7),
  `tests/e2e/website-framing.desktop.spec.js`.

## 140. The accent colour's rule after the brand pass (integration, 2026-12-02)

The CMS accent colour (`global.brand.accent`, served as `/brand.css`) had three rules:
text at 4.5:1 on white, 3:1 on white, and 3:1 on Deep Ocean. With the brand's Deep Ocean
`#123A52` and Ink `#153746`, no colour can meet all three, so integration's second brand
pass (plan §9 step 3, web request 4b) made the Deep Ocean rule a note.

- The default accent is **Forest Green** `#287A57` (`public/js/admin/accent.js`: paper
  `#ffffff`, deep `#123a52`, dark text `#153746`).
- The accent is used on Deep Ocean only as a button fill now: the map's dots, pins and
  rail moved to Sunrise Gold (`--highlight`, §141).
- **Production:** a published accent that fails the remaining rules (the old coral
  `#ff6b57` does) is not served: `/brand.css` falls back to Forest Green, and Publish
  refuses such a colour with the reason. Tested in `tests/api/contrast.test.js` and the
  brand tests.

## 141. Admin buttons in Deep Ocean, badges in gold (integration, 2026-12-02)

Brand pass 2 (§123, D12) put every area stylesheet on `public/css/tokens.css`:

- `admin.css` and `site.css` keep only layout, corners and the accent in `:root`; every
  hex literal in `admin-*.css`, `editor.css`, `site.css` and `tour.css` is a token, with no
  `var()` fallbacks (`tests/api/brand-tokens.test.js` holds the allow-list and checks
  that `admin.css` and `site.css` define no colour).
- **Admin:** primary buttons are Deep Ocean; badges, dots and the current item's bar are
  Sunrise Gold on Deep Ocean with Deep Ocean words; the current tab's and section's line is
  Forest Green.
- **Public site:** map dots, pins and the tour's rail are Sunrise Gold; the home stage uses
  Deep Ocean shades. Gold is never text.
- `tokens.css` gained `--highlight` / `--on-highlight`, `--current-line` and the functional
  chart, editor-mark and field app values the area sheets used.

## 142. The sign-in screens draw the full logo like the top bar (integration, 2026-12-02)

`global.brand.logo`'s default became the full white logo (web request 4a). The sign-in
layout (`src/views/layouts/bare.ejs`) draws it the way the public top bar does (one full
logo, no site name beside it; `.bare-brand__full` in `site.css`); before, the sign-in
screens showed the full logo and the names side by side.

## 143. Select more asks for the capability before reading the form (integration, 2026-12-02)

`POST /admin/projects/bulk`, `POST /admin/projects/deleted/bulk` and `POST
/admin/board/problems/bulk` read the posted form before any capability check, so a
Website editor got 422 ("choose at least one") instead of 403. Each now asks its view
capability first (`projects.view`, `projects.delete`, `board.view`), then the form, then
each action's own capability (`src/admin/bulk.js`). Found by
`tests/api/editor-guards.test.js`, which walks every route as a Website editor.

## 144. Password checks under `node --watch` (integration, 2026-12-02)

The early verification of the stage-1 build found that the password-hashing pool
(`src/services/passwordHash.js`, §92's worker threads) took any message from a worker as
the current job's reply. Under `node --watch` (`npm run dev`, `npm run dev:lane`, the
README quick start) Node posts `watch:import` messages from every new worker, so the first
hash on a worker resolved `undefined` (an invite answered 500), a compare could resolve
with another job's hash (a wrong password accepted), and a worker went idle twice.
Production (`node server.js`) was not affected.

- Each job carries an id that the worker echoes; a message without the current job's id
  and a `result` or `error` is ignored.
- `hash()` refuses anything but a 60-character bcrypt string, `compare()` answers only
  `=== true`, and sign-in and password change accept only `true`.
- Tested in `tests/api/password-hashing-watch.test.js` (a child `node --watch-path`
  process; red before the fix).

## 145. An empty value in `.env` is "use the default" in the database scripts too (integration, 2026-12-02)

`src/config.js` already read an empty `DB_NAME=` or `DB_USERNAME=` as unset; `npm run
db:reset` and `npm run db:migrate` read it as an empty name and stopped. They now share
the rule (`envValue()` in `scripts/lib/dbsetup.mjs`; `tests/api/db-guards.test.js`), and the
README's quick start says either line may stay empty. Also: `npm run seed:demo` refuses a
database that holds any real project unless `--i-mean-it` is given, as `db-init` already
did (examples review; `tests/api/seed-demo-guard.test.js`).

## 146. Two late additions to the migration (integration, 2026-12-02)

`db/migrations/2026-12-04-final-polish.sql` is not on `main` yet, so integration added to
it (mirrored in `db/schema.sql`; `tests/api/db-migrate.test.js` and
`final-polish-migration.test.js` run it twice):

- `share_click_counts_platform_check` names `linkedin` (§133), in the table's CREATE and
  as a guarded widen for a database that ran an earlier copy of the file. No counter
  writes the table yet.
- `ix_audit_log_unknown_signin`, a partial index on `audit_log (ip_hash, at desc)` for
  Activity's grouped sign-in tries with an unknown email (§115, team review).

The build session must apply the file only once it is on `main` (§134).

## 147. What integration found and settled (2026-12-02)

- **Main's review fixes (§139) inside field app 2.2.0.** `main` (field app 2.1.1) was
  merged into the polish (2.2.0, §126). The × address `#p/{project}/{form}/unlinked`,
  `noAutoLink`, `planAsOf`, `numbersAskedWhenShown`, `followProjectStart`, `checkPastDay`,
  `data-ck-keep`, the framing `*Was` fields and the Framing dialog's Done all stay.
  §139's finding 6 (a 1.0 draft of photos only, with only Photos check-ins ticked, became
  a Photos draft) is moot in 2.2.0: there is no Photos form, so such a draft is an Entry
  draft that keeps its link and asks for its photos. The check-in screen's tests from
  §139 use a Story where they used Photos, and read the photos a row asks for from its
  **Photos needed** field.
- **Messages shows example inquiries; the badge leaves them out.** With example data off,
  Inquiries → Messages still lists and counts the example inquiries (each marked Example),
  so a new team sees what a message looks like, while the sidebar badge, the Dashboard
  card and the weekly summary count only real ones (`INQUIRIES_WAITING_WHERE`,
  `inquiryCounts()`), so nobody is asked to answer an example. The difference is meant
  and recorded rather than changed (early verification, finding 6); a later release could
  add "N examples not counted" to the badge's tooltip.
- **Projects on the website, with only example projects,** says "No real projects yet.
  The N example projects are shown or hidden on the website with “Show example projects
  on the website” below." instead of "No projects yet" (finding 4).
- **Library Replace of a document's PDF** runs the PDF safety check (§138, web-docs
  review).
- **The University board, the example projects and Reports and documents as built**
  (their lanes' notes): the board opens on Open problems; `/admin/board` answers 301
  (`?app=ID` to the application, `?problem=ID` to the problem); each problem's page lists
  its applications, waiting ones first; Select more's Close takes open problems, Archive
  only closed ones, and both ask first; Unarchive brings a problem back as it was
  published (closed, or a draft never published); board CRM notes are `board_only`; the
  funded team's project picker offers live projects only (§116, §117). Example projects
  and their own pins show while either example switch is on; an example pin on a real
  project only with example data on; a tour card of an example project has no "Help with
  this project"; the tour's outro adds "Projects marked Example are samples, not real SRCA
  work." when both kinds show; staff lists (All projects, the pin list) keep example
  projects, labelled (§122). Reports and documents has seven sections, a year for the four
  yearly ones (screen and API; Data → Tables stays lenient), Move up / Move down within a
  section and year (`document.reorder`), and View only sees its forms read-only (§138).

## 148. The quarterly report's late review decisions (email-report, 2026-12-02)

Carried from the email-report lane's decisions 15 to 22 (its late review, merged at
integration). **15, 16, 17, 18 and 22 were approved by Julian as built (§150)**; 19 to 21 are settled.

- **15 (approved by Julian as built, §150): Stop.** A send in progress can be stopped from the report's Send
  card ("Stop sending", confirm, `news.manage`, audited `quarterly_report.stop`, no fresh
  sign-in code). The report shows **Stopped**; people who already have it keep it, and a
  later Send carries on with the rest, nobody twice.
- **16 (approved by Julian as built, §150): "Send news" off pauses a send.** The loop stops before the next
  email and the 5-minute job sends nothing while the switch is off; the report stays
  Sending, shown as "Paused: sending news is switched off", and carries on when it is back
  on. Stop ends a send for good.
- **17 (approved by Julian as built, §150): the greeting.** "Hello {name}," only when staff recorded the news
  yes and the name looks like a plain name; everyone who signed up through the website's
  form gets "Hello there," (the form is single opt-in: anyone can type any name). Confirmed
  (double) opt-in is a known gap (REDESIGN_HANDOVER, leftovers).
- **18 (approved by Julian as built, §150): names out of story text before Claude.** `prepareFacts`
  (ai-draft.js) replaces capitalised words in story titles and text that are not everyday
  words, SRCA's name, places, months or days, or the facts' own words with "a community
  member". It over-redacts on purpose. The report page tells the admin to check the draft
  names no one.
- **19: the number check's year rule.** A period year passes only as four plain digits after
  a quarter or month, or before punctuation, the end or a small word ("2026 families" and
  "2,026 students" fail); other scripts' digits, fractions and Roman numerals fail.
- **20: decision 9 changed.** Send is refused while another report has had an email sent or
  logged, or started sending, in the last 7 days.
- **21: decision 10 changed: caps.** `sendEmail` says which cap it hit (`per_address`,
  `per_related`, `overall`, `daily`). A cap for one address skips that address this run; a
  cap for everyone stops the loop until the job's next run; three capped answers without a
  kind in a row count as a cap for everyone. (At the merge, `sendEmail`'s capped answer
  keeps both sides: `cap` and `reason: null`.)
- **22 (approved by Julian as built, §150): the no-AI draft's wording stays in code** (decision 12), not in
  `emails.quarterly_report.*` CMS blocks, until Julian decides.

## 149. The final review's small changes (integration, 2026-12-02)

- **Reports and documents' At a glance shows only with a real figure.** The block renders
  when at least one key figure has a value above 0 and an as-of date (the website editor
  still shows it); on a new database, or before real entries are approved, the page opens
  on the latest report instead of 0 / 0 / 0 with no date (R-DOCS pattern 4).
- **A Reports and documents PDF downloads under its title.** `/media/:id` names a PDF that a
  `public_documents` row uses `srca-<slug of title>-<year>.pdf` (ASCII letters, digits and
  hyphens, quoted; the year only when the title does not already hold it); a public answer
  names only a published row. Every other PDF keeps `srca-<id>.pdf`. Still an attachment
  with nosniff.
- **The Home map tour's canvas labels** draw in Noto Sans 600 (11 px, 22 px for seas) in
  Mist and Sunrise Gold, not Figtree and Instrument Serif italic in the old palette
  (web-late-requests 1); brand-tokens.test.js checks the public scripts.
- **describeSource knows `share_kit`:** a flyer on the Share page opens Website → Share kit.
- **README quick start step 7:** turn on "Show example projects on the website" to see the
  examples; `db:migrate` runs every migration on a new database, and one switches example
  data off in the admin's counts.

## 150. Julian approved the open judgment calls as built (2026-12-02)

Julian approved all ten judgment calls made while he was away, as built, on 2026-12-02 at
about 22:10 ("all 10 decisions are approved as built"). Nothing changes in the code; each
stays as the section cited describes it.

1. A photo-only Entry never clears a check-in that asks for numbers (field decision 14).
2. A website form cannot restart project updates that someone or staff stopped; a follow
   stopped because the project was deleted still restarts (inbox decision 15). No
   "confirm you want updates" email is built.
3. Example projects stay visible in staff lists, with the Example label, and out of every
   total, donation, export and email (examples lane).
4. The quarterly report's template draft is the report's own text, written in code from
   public facts; the words around it in the email are CMS blocks (§148, 22).
5. The accent's "3:1 against Deep Ocean" rule is a note, not a block; the default accent is
   Forest Green and a published coral accent falls back to it (§140).
6. The logo's sun rays stay 7 units wide (the team artwork has 4), so no stroke is under the
   1.5 px floor at 32 px.
7. `admin.solomonriseandcare.org` redirects to the apex sign-in, like `field.`, before and
   after launch.
8. The full logo keeps the 320 px / 56 mm minimum in `brand-files.test.js`; the captions
   quote the team guide's 180 px, and the header draws the white full logo at about 189 px.
9. Quarterly report sending (§148, 15-18): Stop marks the report "Stopped" and a later Send
   carries on; "Send news" off pauses a send; the greeting uses a name only when staff
   recorded the opt-in; capitalised words are removed from story text before Claude.
10. The privacy page's words about Claude stay as built: story text is sent "without names"
    (`src/content/pages/privacy.js`, `docs/PRIVACY_POLICY.md`).

## 151. The field app is called Rise OnTheGo (Julian, 2026-12-03)

Julian named the field app "Rise OnTheGo", in exactly that casing. It is a name, so the
Pijin words use it as it is. The rename rides in field app 2.2.1, which was not deployed
yet, so `APP_VERSION` is not bumped again.

- **Where people see it.** The manifest's `name`; the page title and strings.json
  `app.name` in English and Pijin, which app.js uses for the tab title, the sign-in gate's
  heading and its top bar; the staff sign-in page ("Sign in to the SRCA admin or Rise
  OnTheGo."), the admin's one-time notice for an account that can't use it, and the footer
  link field staff see once signed in. In the admin, wherever staff are told to open or
  use it, or where something comes from it or shows in it: the sidebar ("Open Rise
  OnTheGo" and the field-only note), Team (the Field staff role's help, "Also works in
  Rise OnTheGo", "+ Rise OnTheGo" in role names and so in invite emails and Activity, the
  person card's project line and last-active place), the project page's field team and
  progress notes, Stories (the From column and the untitled story's title), Businesses,
  Recently deleted and bulk delete, the Contact us line in Settings → Notifications, the
  headings of Team → Field app help, the staff alert email's sentence, the error page's
  button ("Go to Rise OnTheGo"), the server's error messages, and the Data screen's
  descriptions and column names ("Rise OnTheGo version", "Language in Rise OnTheGo"). The
  Admin guide and the README name it for staff. CMS blocks nobody edited follow the new
  defaults at the next boot (cms.js `refreshUntouched`); a block staff already edited
  keeps their words.
- **`short_name` is "Rise".** The home screen shows `short_name`, and Android cuts launcher
  labels at about 12 characters: the full name (12, at that limit) could read "Rise
  OnThe…". "Rise" is its first word and the one SRCA's own name ("Rise & Care") shares.
- **Phones that already have it.** A phone that installed the app from Chrome picks up the
  new name with Chrome's own manifest update check, which can take a day or more. The
  sideloaded Android (TWA) app keeps its old launcher label until Julian rebuilds it with
  Bubblewrap (he holds the keystore); `twa/` was not touched (`docs/REDESIGN_HANDOVER.md`,
  Known limits).
- **What deliberately did not change.**
  - Addresses and what phones store: `/field/` and the manifest's `id`, `start_url` and
    `scope`; the Android package id `org.solomonriseandcare.field` (`TWA_PACKAGE_NAME`,
    assetlinks); the IndexedDB name `srca-field`, the shell caches `srca-field-shell-v*`,
    the BroadcastChannel `srca-field`, meta keys, `data-testid`s, CSS classes, log fields
    and code identifiers. Changing any of them would strand a phone's saved work or its
    installed app: a migration, not a rename.
  - "Field staff" (the role) and "field" as an adjective (field entries, field team, field
    visits). "SRCA" and "admin" (the overall system's name is undecided); `app.logo` stays
    "SRCA".
  - **"Field app help"**, the name of Team's help inbox, with its messages, replies, alert
    email subject ("Field app help: a message from …"), Notifications choice, Activity and
    Data labels. It names an admin feature, and the Admin guide's heading "Answering field
    app help" makes the anchor (`answering-field-app-help`) the screen's help link opens;
    renaming it would move that anchor and a dozen labels at once. The sentences on those
    screens that name the app now say Rise OnTheGo. Julian can rename the inbox later.
  - The Admin guide's headings "How field staff use the field app" and "Answering field app
    help": the screens link to their anchors and tests pin them. Their text names the app.
  - The phone's "This account can't use the field app." (`gate.forbidden`,
    `banner.forbidden`): `docs/RUNBOOK.md` quotes it for support, and the runbook is not
    this change's to edit. Rename both in one change when the runbook can follow.
  - Stored text: audit reasons ("From a field app help message") and the change note
    "Confirmed from the field app" on a confirmed story's version, so new rows read like
    old ones (and `db/` is not touched); earlier sections of this file, which are history.
  - Code comments and test titles, which use "the field app" as a description.
- **Tests.** `tests/api/field-name.test.js` checks the manifest's name and short_name,
  `app.name` in both languages, the page title and the sign-in and footer defaults, and that
  the addresses, the package id and the IndexedDB, cache and channel names did not change.
  The tests that pinned the old words follow the new ones.

## 152. Reports and documents is a section of Accountability, not its own page (Julian, 2026-12-03)

*Julian, 2026-12-03*: "also reports and doucments wasn't supposed to be its own tab, it is
supposed to be where this screenshot is in the accountability section". His screenshot is
Accountability's "Reports and documents" section in its empty state ("SRCA reports to its
donors every month on how their money is spent. To ask for a copy of a report, contact
us."). This amends §138: the separate page `/about/reports` and its menu and footer items
are gone. Everything else in §138 stands: the seven kinds in their fixed order, how each
document looks, the year and position model, Website → Reports & documents, the PDF
checks, no seeded examples. Code only: no migration and no change to the schema or seeds.

- **Where the documents are.** Accountability's "Reports and documents" section, in the
  same place (after "Where the money goes", before Governance), is the full list. With
  nothing on the website it is the screenshot: the heading and the one sentence with its
  link to Contact. With documents, under the section's h2: "Last updated {date}", "Latest
  annual report" (the newest annual report, featured; it is also listed in its kind), the
  jump list, the seven kinds (h3; yearly kinds split by year, h4, newest first; standing
  kinds as one list), each document as before (title, year or period, "Dated …", a
  description, "PDF, {size}"), and "Asking for a document" last. Ids are unique on the
  page: the section is `#reports-and-documents`, a kind `#documents-<kind>`, a year
  `#documents-<kind>-<year>`.
- **The jump list stays, from three kinds on** (`JUMP_LIST_FROM` in
  `src/services/public-documents.js`), headed "In this section" (the block's default was
  "On this page", which no longer fits inside one section; changed only where nobody
  edited it). With one or two kinds the links would only repeat the headings right under
  them; from three the section is long enough, on a phone especially, that going
  straight to Policies or Financial statements helps. At 960 px and wider it stays a
  narrow sticky list beside the documents. Only kinds with a document on the website
  count towards the three, in the Website editor too: a kind that holds only
  unpublished documents is drawn for the editor but does not bring in a jump list that
  visitors and Preview would not get.
- **Two kinds are headed differently on the page.** "Where the money goes" and
  "Governance" are also the names of Accountability's own sections (its h2s), so as
  kinds under "Reports and documents" their headings' defaults are now "Budgets and
  spending summaries" and "Governance documents" (DOCUMENT_SECTIONS' `heading`). Without
  it a screen reader's list of headings named each twice, and the jump link "Where the
  money goes" led to the documents, not to the section of that name. The keys stay
  (`accountability.documents.category_where_the_money_goes`, `…_governance`), so wording
  SRCA edited is kept, and `syncRegistry` changes the default only where nobody edited
  it. In the admin (the form, the list, the Data table) the kinds keep their names.
- **No impact numbers here.** The separate page's "At a glance" (the three key figures) is
  not carried over: "Where the money goes" is about money, not these counts, the figures
  are on Home and Our impact, and no test or decision needs a third copy. The block
  `reports.glance.heading` is retired.
- **Landmarks and headings.** The section is one region named by its h2; the jump list is
  a nav inside it; the kinds are not landmarks of their own (seven more regions would
  crowd a screen reader's landmark list), but each takes focus when its jump link is
  followed (`tabindex="-1"`).
- **The old address.** `GET /about/reports` (and HEAD, with or without a trailing slash)
  answers **301** to `/about/accountability#reports-and-documents`, keeping the query
  string before the anchor (utm tags, an editor's `?edit=1`), so old links, emails and
  search results land on the documents. 301 rather than the 302 of `/our-businesses`
  (§49): this page is not coming back, and search engines should move the result to
  Accountability. A redirect is not counted as a page view (only 200 and 304 are);
  Spending & traffic names the old address's earlier days "Reports and documents (now on
  Accountability)".
- **Menus.** The About menu and the footer have no Reports and documents item;
  `global.nav.reports` and `global.footer.reports` are retired.
- **Website editor.** No "Reports and documents" page in the list. The section's words
  keep their keys (`accountability.documents.category_<kind>`, `reports.updated`,
  `reports.latest.heading`, `reports.jump.heading`, `reports.section.<kind>.intro`,
  `reports.item.file`, `reports.item.date`, `reports.request.heading`,
  `reports.request.body`) and are filed under the registry page Accountability (parts
  "Reports and documents", "Kinds of document", "Asking for a document"; declared in
  `src/content/pages/reports.js`, spread into `accountability.js` in the page's order);
  `syncRegistry` moves the stored rows to their new page and part at boot, words and
  drafts included. They are edited in place on Accountability. Clicking a document opens
  the documents summary as before; unpublished documents are listed in edit mode, marked
  "Not on the website"; "Asking for a document" is drawn in edit mode even before a
  document is published, so its words can be reached. An old
  `/admin/website?page=reports` link answers 301 to `?page=accountability`.
- **Retired keys.** The separate page's own blocks (`reports.meta.title`,
  `reports.meta.description`, `reports.hero.title`, `reports.hero.intro`,
  `reports.hero.image`, `reports.glance.heading`, `reports.empty_note`), the link
  `accountability.documents.all_link` ("See all reports and documents") and the two menu
  labels are no longer declared. Their rows and history stay in `content_blocks`, as for
  any retired key (§49), so nothing SRCA wrote is lost; the boot log lists them.
- **Admin.** Website → Reports & documents (upload, publish, Move up and Move down) is
  unchanged; its hints, the Data table's description and the Website editor's summary now
  say the documents are listed on Accountability.

## 153. Example projects without an "Example" label, as an admin's choice (Julian, 2026-12-03)

Julian decided on 2026-12-03 that example projects shown on the public website beside SRCA's own
("Show example projects on the website", D7, R56) must be able to show with no "Example" label at
all. It is a choice an admin can turn back on, not a removal:

1. **One new setting, `label_example_projects`** (boolean, in `src/services/settings.js` with the
   others, validated, cached and audited `settings.update` like every setting, named "Mark example
   projects with an Example label" in Activity history). **The default keeps the labels on**: a
   missing row means on, so deploying the change (code only, no migration) changes nothing on the
   site until an admin turns it off.
2. **The switch** is in Website → Projects on the website, in the Example projects card, beside
   "Show example projects on the website", saved with the card by the same `settings.manage`
   capability (a Website editor sees it read-only). The card now posts the values it was drawn
   with (`was_show`, `was_label`), the lost-update guard of Settings → Organization: a save writes
   only the switches this person changed. A post from a page drawn before the label switch existed
   leaves the label alone.
3. **With the labels off, no public surface marks an example**, whatever made it public (the
   example projects of the switch, or every example row while `show_example_data` is on):
   `middleware/cmsLocals.js` puts the setting on every page as `exampleLabels`, and every
   `global.example_badge` badge in `src/views/public` and `src/views/partials/public` checks it, as
   do the inquiry form's "Example" group (example projects then join the one list) and the Home
   tour (no "Example data" chip, `home.outro.text` rather than `home.outro.text_example`, no
   `home.outro.example_note`). `#story` carries `data-example-labels="0"`, the CSP-safe page data
   `public/js/map/tour.js` reads, so the cards and dots it draws carry no badge and no "(Example)".
   The Website editor's view of a page (`?edit=1`) follows the switch, as visitors see the page.
4. **The sample pictures' own "Example illustration:" goes too** (review of 2026-12-03; Julian's
   request: "we don't want example labels!"). `db/seed-demo.sql` opens every sample picture's
   description with those words, production's ten included (phase 10, §122), and each project
   card, project page, business page and tour card reads the description out as the picture's
   `alt`. With the labels off the public site leaves the words out and reads the rest
   ("Example illustration: a row of taps…" is read "A row of taps…"; nothing left, the usual
   "Photo from {project}"): `withoutExampleWords` in `middleware/cmsLocals.js` for the pages and
   its twin in `public/js/map/art.js` for the tour. The stored description is untouched (no data
   change ships with this), so turning the labels back on brings the words back. Words that are a
   record's own name or text otherwise stay as written and are changed where the record is edited:
   on the full local demo only, seed.sql's sample indicator "People reached (example)" and the
   demo's story, open problem, team and milestone texts ("Example story: …"); production's example
   projects record none of them.
5. **Everything else about examples stays as it was:** they never count in public totals, the three
   figures, Donate, follows, emails or the field app; `show_example_projects` still decides whether
   they appear at all; the admin's own screens (Projects, entries, stories) keep their Example
   badges, because staff must always know which projects are samples. The public JSON (`/api/public/results`,
   `/api/public/map-pins`, Home's `#pins-data`) is unchanged and still flags `isExample` (and keeps
   each picture's stored description), so a partner reading it can't take an example for SRCA's
   work. No email to the public or share kit flyer carried an example marker (examples never reach
   them), so none needed changing.

`tests/api/example-labels.test.js` and `tests/e2e/example-labels.desktop.spec.js` check both states;
on production's set-up the API test also reads every public page for the word "example" in what a
visitor reads or hears, against an explicit allow-list (the forms' "for example" help,
`@example.org` placeholders and the full demo's sample indicator). Every earlier test runs with the
default and stays as it was, apart from two pinned lists: the defaults in
`tests/api/settings.test.js` gain the new key, and `tests/api/docs.test.js` counts this section.
`tests/api/example-labels-invariants.test.js` (integration, 2026-12-03) proves on production's
set-up, against real-only numbers the test writes itself, that the switch changes labels only:
the totals, the three figures, Our impact's list on every page, the map, the quarterly report's
facts, Donate and the forms' choices, "Help with this project" and the social tags are the same
with the labels off and on, and no example counts in them. Our impact's count line counts the
cards the list shows, so while example projects are shown it includes them; the switch does not
change it.

*Amended by §155 (Julian, 2026-12-03)*: the count line no longer states a number of projects. It
says only the page ("Page 1 of 2", nothing on a list of one page), so with example projects shown
Our impact states no total that includes them, and the invariants test now asserts that.

## 154. Our impact shows 12 projects a page (Julian, 2026-12-03)

Julian asked: "for the impact page, can we make it so that it shows max 12 projects per
page and then they have to click like a a next page and have the page numbers near the
bottom". Built as follows (`impactData()` and `pagerItems()` in `src/routes/public.js`,
`src/views/public/impact.ejs`, the `.impact-pager` rules in `public/css/site.css`).

- **12 cards a page, in the list's order** (`IMPACT_PAGE_SIZE`): the map tour's stops
  first, in tour order, then by name, as before. Pages are `?page=N` (1-based) and combine
  with the filter: `?tag=<slug>&page=N#our-work`. Page 1's links carry no page parameter,
  so Home's "See all projects" (`/about/impact#our-work`), the Accessibility page's link
  and every old link still open page 1. A chip never carries a page: changing the tag
  starts at page 1.
- **A malformed page is page 1, a page past the end is the last page.** A page that is not
  a plain whole number from 1 (0, -1, 2.5, 02, a word, more than nine digits, repeated) is
  dropped by zod `.catch`, as a malformed `?tag=` already was. A well-formed page past the
  end shows the last page with 200, not a 404 or an empty grid: a link shared before some
  projects were unpublished, or a filter's list got shorter, still lands on projects, the
  way an unknown tag lands on "All". With no published project the page shows
  `impact.projects.empty` as before.
- **The pager** sits under the cards, inside `#our-work`, only when the filter's projects
  take more than one page: a `nav` named by `impact.projects.pages_label` ("Project
  pages") holding Previous, the page numbers and Next, in reading order (so the Tab order
  is the order on screen). Up to 640 px wide the numbers take a row of their own, with
  Previous above and Next below, so the two buttons stay in one place from page to page
  (left to wrap freely, they moved between rows as the numbers changed). Previous is
  left out on page 1 and Next on the last page (no link that goes nowhere; the GOV.UK
  pager does the same). The current page is a `span` with `aria-current="page"`, not a
  link. Each number reads "Page N": a word hidden from sight (`impact.projects.page`,
  "Page") and then the number shown, which screen readers hear too. The number is never
  part of the CMS text, so whatever an editor publishes, every number's name holds what
  is seen and no two share a name (2.5.3, 2.4.4); with CSS off it reads "Page 2".
  The numbers shown are the first, the last and the current page ± 1, with an ellipsis
  for the rest; a gap of one page shows that page instead, because an ellipsis standing
  for a single number takes as much room and hides it for nothing. The ellipsis is drawn
  by CSS and hidden from screen readers. Every link lands on `#our-work`, the list's top.
  Numbers are 44 × 44 px pills like the filter chips (the current one Deep Ocean like the
  chosen chip); Previous and Next are the site's secondary button.
- **The count line states the filter's total.** All on one page: `impact.projects.count`
  ("Projects shown: 8"), unchanged. Several pages: the new `impact.projects.range`
  ("Showing 13 to 24 of 30 projects"), so the line never says "shown: 30" over 12 cards;
  "to" rather than a dash, which screen readers at their usual punctuation level leave
  unsaid. A last page with one project says `impact.projects.range_one` ("Showing
  project 25 of 25"). The Website editor names their placeholders (`TOKENS` in
  `src/services/cms.js`).
  The `role="status"` came off it: it was there for the script's in-place count, and a
  status present at load announces nothing.
- **The server alone filters and pages; `public/js/site/impact.js` is removed.** It
  filtered in place by toggling `hidden` on every card. Paging in the browser as well
  would have meant drawing every card on every page and keeping a copy of the pager
  (numbers, ellipses, the two ends) in JavaScript that must always agree with the
  server's. Plain links answered by the server are the simplest way for the two paths to
  agree, since there is only one: with JavaScript on or off the same address gives the
  same cards, count and page numbers. A chip now reloads the page, which costs little:
  the page draws 12 cards instead of all of them, and the photos are cached.
  `impact.projects.no_match` stays declared (existing keys are kept) but is no longer
  drawn: only tags that some shown project carries are offered, so the server's filter
  never comes up empty, and its only use was the script's.
- **Search and page views.** The site emits no `<link rel="prev/next">` or canonical tags,
  so none were added; Previous and Next carry `rel="prev"` and `rel="next"` on the links,
  as the admin's review pages do. Every page keeps Our impact's tab title and
  description, and `og:url` is the path without the query. Page views count
  `/about/impact` once per view whatever the query (`countablePath` drops it), as before.
  Since a chip or page number now loads a page, each click counts as a view of
  `/about/impact` (a chip used to filter in place and count nothing), so Our impact's
  figure in Website visits will rise with no more visitors.
- **Tests:** `tests/api/impact-pagination.test.js` (61 projects made through the projects
  service: every page, the ends, out of range, malformed, with a tag, the pager's markup,
  no pager at 12, page views) and `tests/e2e/impact-pagination.spec.js` (phone and
  desktop, a number and Next, a tag then Next, keyboard only, JavaScript off, 320 px,
  axe). Tests that looked for a project's card on the one Our impact page now look on its
  pages.

*Amended by §155 (Julian, 2026-12-03)*: the count line says only the page, "Page 2 of 3"
(`impact.projects.position`), and is left out when the list fits on one page; it never states
the filter's total. `impact.projects.count`, `.range` and `.range_one` are retired. The pager
is unchanged.

## 155. Our impact's count line says the page, never a number of projects (Julian, 2026-12-03)

Julian chose on 2026-12-03: the line above Our impact's projects read "Showing 1 to 12 of 24
projects", and 16 of the 24 are example projects (on the website through "Show example projects
on the website", §122, with or without their label, §153), so a visitor reads 24 as the number of
projects SRCA runs. The line now says where the visitor is in the list and states no number of
projects. This amends §154's count line bullet and the note at the end of §153 that the count line
includes the example projects; both carry a note pointing here. Code only: no migration, and no
change to the schema, the seeds or the settings.

- **"Page {page} of {pages}"** (`impact.projects.position`, "Page 1 of 2"), drawn only when the
  filter's projects take more than one page, with or without a tag and whatever the example
  settings. When they all fit on one page there is no count line at all: "Page 1 of 1" says
  nothing, so the element is left out rather than drawn empty. The element and its class
  (`.impact-projects__count`) are kept, so its styling holds, and it stays plain text, not a
  live region (§154 took its `role="status"` off: the whole page loads with it). The page
  numbers nav under the cards (§154) is unchanged.
- **No total reaches the page.** `impactData()` no longer hands the view the filter's total or
  the first and last card's place (`total`, `from`, `to`); the line fills only `{page}` and
  `{pages}` from the pager. An editor's wording therefore can't bring a total back: a `{count}`
  typed into it is left showing as "{count}", like any placeholder a page doesn't fill, and
  never becomes a number. Both placeholders are in the default, so the Website editor's
  "missing token" warning names either one a draft drops, and the help says to keep both.
  The declaration also lists the two its page fills (`fills: ['page', 'pages']`, an optional
  registry field), so Publish warns about any other placeholder a draft holds: "{count} is not
  something this text can fill in, so visitors would see it exactly as typed." A text without
  `fills` is not checked, because its page may fill more than its default shows (Home's
  `{how_many}`); the check is per text, not site-wide. `TOKENS` names them for the editor ("this page’s number", "number of pages"); `{from}` and
  `{to}`, used only by the retired words, are dropped from it.
- **Retired** (§49: the declarations are removed, the rows and their history are kept):
  `impact.projects.count` ("Projects shown: {count}"), `impact.projects.range` ("Showing {from}
  to {to} of {count} projects") and `impact.projects.range_one` ("Showing project {from} of
  {count}"). Nothing else printed them.
- **Nothing else on Our impact states a number of projects**, checked: the tab title and
  description (`impact.meta.*`: "The people SRCA reaches and the projects it runs across the
  Solomon Islands."), the social tags, Home's "See all projects" button (`home.outro.see_projects`),
  the tag chips, and the pager, which shows numbers of pages only. The three headline figures
  count field data (SRCA's own entries only), never projects. The Admin guide's paragraph on Our
  impact now names the "Page 2 of 3" line; the README names no count.
- **Tests.** `tests/helpers/impact.js` gains `projectTotals(doc)`: every place a page states a
  number of projects ("N projects", "N example projects", "Projects shown", "Showing …", in
  its text, aria-labels, title, description and social tags). `tests/api/impact-pagination.test.js`:
  "Page N of M" on every page with and without a tag, past the end and malformed; no count line
  when the list fits on one page; no page states a number of projects; the line is plain text;
  the retired keys are undeclared and unprinted; an editor's wording renders with both numbers in
  either order and a typed `{count}` stays unfilled; the editor warns when either placeholder is
  dropped, and about a `{count}` the line doesn't fill (never about Home's `{how_many}`); the
  registry refuses a `fills` that leaves out a placeholder of the default. `tests/api/example-labels-invariants.test.js` (production's set-up: 18 cards, 16 of
  them example projects) now asserts, with the labels off and on and for every tag, that each
  page of Our impact says "Page N of M" (or nothing on one page) and states no number of
  projects, and shows the check reports the old line. `tests/api/content-coverage.test.js` takes
  `{page}` and `{pages}` as numbers only. `tests/e2e/impact-pagination.spec.js` reads the line as
  "Page N of M" and finds no count line on a tag that fits on one page.
  `tests/api/docs.test.js` counts this section.

## 156. Each check-in can ask for its own indicators (Julian, 2026-12-03)

Julian asked on 2026-12-03 that, when setting up a check-in on a project, staff can choose
which indicators that check-in asks for, instead of every check-in asking for all of the
project's. Code only: no migration and no schema change. The rule's own list already existed
(`project_checkin_rule_metrics`); its meaning changes from "numbers added on top of the
project's" to "the project's numbers this check-in asks for".

- **Project page.** Each Entry check-in row has **Indicators for this check-in**: **All in What
  workers report** (the default: the check-in has no list of its own, as every check-in had
  before) or **Only these**, with a box for each indicator ticked in What workers report
  (`public/js/admin/project-page.js` `syncCheckinIndicators` follows the ticks there; a Story
  hides the choice). "Only these" needs at least one box, and only indicators on the project
  after this Save, or ones the check-in already had (`services/checkins.js`
  `saveProjectCheckins` step 1b); a retired indicator the check-in had stays on it. A change
  of list is a change of the rule, so it keeps the earlier version for past check-ins like any
  other edit. An Entry's own numbers show in its picker instead of the "Also asks for …" line.
- **Field app 2.2.2.** The bootstrap sends each check-in its own list (`indicatorIds`; empty =
  all). The Entry form for a check-in with a list shows only those boxes (plus an older plan's
  entry-type numbers); the others are drawn hidden and come back if the worker taps **×**
  (`form-rules.js` `narrowToCheckins`). A form linked to several check-ins shows the union, or
  everything if one of them has no list. A form for no check-in, and a Fix, show every
  indicator, as before. Phones still on 2.2.1 keep showing every indicator, which the server
  accepts.
- **Server.** A post is held to the required indicators among its check-ins' lists
  (`services/sync.js` `checkinIndicatorScope`): the ticked check-ins for a new post, and those
  plus the ones the entry already covers for a Fix. A post for no check-in, or for one without
  a list, needs every required indicator of the project, as before. Example projects whose
  older plans gave a check-in numbers of its own now ask for just those on that check-in.
- **Review fixes after the deploy (2026-12-03, a3e1cad's review).** M1: a post the phone made
  before an admin changed its check-in's indicator list is judged by the plan it showed, like
  any other rule change (`changedSinceShown`): `assertIndicatorsMet` and `photosUpdateWaives`
  forgive a ticked check-in whose rule changed after `planAsOf`, so a queued post is never
  stuck on a 422 it cannot fix. F1: an older plan's people-served or business-numbers check-in
  shows its whole list in the picker (its own numbers plus its type's), is left exactly as it
  was when saved with that list, and becomes a plain Entry (`visit`, the same phone form) that
  stores every ticked number when "Only these" changes, since its type's own numbers were
  dropped from a stored list before. Server only: field app stays 2.2.2.

## 157. A new indicator says how it counts; the time range is on its page (Julian, 2026-12-03)

Julian asked on 2026-12-03: "when creating the new indicator they should be able to indicate
running total or active right now. shouldn't have to go into data to do that". Code only: no
migration and no schema change (`metric_definitions.aggregation` and `period` already exist).

- **How it counts**, on both New indicator forms (Tags & indicators **+ New indicator**, and a
  project's **+ Add a new indicator** rows, field `newIndCount-n`), is one of two presets
  (`services/metrics.js` `COUNTING_STYLES`):
  - **Running total** (the default, and what every new indicator was before): add up every
    approved entry, all time (`sum`, `all_time`). Workers report what is new on each visit.
  - **Active right now**: each project's latest entry, the projects added together
    (`latest`, `all_time`). Workers report the current count on each visit.
  A name that already exists gives back that indicator with its own counting unchanged, as
  before. Callers that send no choice (the loaders, older tests) get Running total.
- **Over what time** (month, quarter, year, all time) is now on the indicator's own page,
  next to How entries add up, so nobody needs Data → Tables for it. Like the other counting
  settings, changing it takes the indicator off the website until it is switched on again;
  a caller that doesn't send it keeps the saved period.

## 158. Each project chooses which of its indicators the website shows (Julian, 2026-12-03)

Julian asked on 2026-12-03 that admins choose, on the project page, which indicators appear
on the public website and which are tracked internally only. Before, a project page showed
every indicator the project tracks that is approved for the public site.

- **Schema:** `project_indicators.on_website boolean not null default true`
  (`db/migrations/2026-12-05-project-indicator-website.sql`, additive; the old app never
  names it). Default on, so nothing changes until an admin switches one off.
- **Admin:** What workers report has an **On website** switch per indicator (`web=<id>`,
  with `indWebSent=1` saying the switches were sent; a form without it keeps what is saved).
  A new indicator added from the page starts on. Indicators not approved for the public
  site say "Not approved for the public site yet": the switch alone never publishes one.
  Changes are in the project.update audit row (`onWebsite`).
- **Public:** an indicator switched off is left out of that project's page Results, its
  field-updates figures, its update emails (`public-safe.js` `shownOnProjectSql`) and its
  map card's figure. An indicator no longer ticked on the project has no row and keeps the
  old behaviour.
- **Not changed:** organisation-wide totals (Our impact, Our work pillar results, the
  headline figures) still count every approved public indicator, and a project's goal
  progress still uses its goal indicator. Switching those too is a separate decision.
- **Review follow-ups (build session's verification of 78b854f, fixed after the deploy):**
  - The business page's two figures (people employed, self-sustaining progress) follow the
    switch too: a business whose project has one switched off shows "Not reported yet" for it.
  - The project page's Save gets its own form parser (`src/app.js`: 3000 fields, 256 kB, only
    for POST `/admin/projects` and `/admin/projects/:id`); every other form keeps 300 fields and
    64 kB. A project with many indicators and check-in rows could pass 300 and get a 413.
  - Unticking an indicator deletes its row, so an "internal only" choice goes with it and its
    past figures show again. Hiding instead would take real figures off the live site (a copy
    of production data has public figures on real projects that no row lists), and keeping the
    choice needs a column or table, i.e. a new migration. For now the row shows a warning while
    it is unticked with On website off; a stored choice is a later migration if Julian wants it.
  - `2026-12-05-project-indicator-website.sql`'s header says it "can run before or after the
    deploy". The column change itself can, but the app that reads it refuses to start without it
    (`missingColumns()`), so it must be applied **before** the code. The file is frozen (applied
    on production 2026-12-04), so the correction lives here and in REDESIGN_HANDOVER §5 step 3.

## 159. Check-in indicators are just checkboxes; a new indicator saves inline (Julian, 2026-12-03)

Julian asked on 2026-12-03 that the project page drop the All / Only these radio buttons
for a check-in's indicators, and that "+ Add a new indicator" have its own Save and Cancel
right in What workers report, updating the list without reloading the page.

- **Check-in indicators:** each Entry check-in shows only checkboxes, the indicators
  ticked in What workers report, all ticked by default. The page posts
  `ckIndMode-<n>=auto`; `saveProjectCheckins` (services/checkins.js) treats every offered
  (on the project, not retired) indicator ticked as "all" (no own list, so indicators added
  later are asked for too) and fewer as that list. None ticked is refused ("Tick at least
  one indicator for this check-in."), except while the project has no indicators at all.
  While every box on a row is ticked, ticking another indicator in What workers report
  ticks it on that row too. A page loaded before this still posts `all` / `pick`, which
  work as before. No schema change; field app unchanged.
- **Inline new indicator:** **Save indicator** posts JSON to
  `POST /admin/projects/indicators/add` (metrics.edit; `createIndicator`, so a name that
  exists gives that one back) and adds the row to the list, ticked, plus a box on every
  check-in. The project keeps it once the page is saved, like any tick. **Cancel** clears
  and closes the box. Enter in its fields saves the indicator, not the project. Without
  JavaScript the old path stays: the fields go with the page's Save. "Add another" is
  hidden with JavaScript (one at a time).
- **Review of 78b854f (two fixes):** a check-in with its own list, saved with the same
  boxes ticked, is left exactly as saved even when the list covers every indicator (it no
  longer turns into "all"). "Every box ticked" is judged against the boxes the page showed
  (`ckIndOffer-<n>`, kept current by project-page.js), so an indicator typed in + Add a
  new indicator and created by the page's Save no longer turns an "all" check-in into a
  list of the others. A page without `ckIndOffer` falls back to the project's indicators.

## 160. Indicator adjustments and field removals (Julian, 2026-12-03)

Julian asked on 2026-12-03 for a way to lower an indicator when no single entry is wrong (for
example "6 households were counted twice across the October visits. Take 6 off."), and for
field workers to record things removed or lost. Built from `docs/specs/admin-adjustments.md`
with two changes Julian chose: an admin may approve their own adjustment under the existing
rule (no second approver, so no `adjustments_need_second_approver` setting), and field workers
may record minus numbers on indicators that allow them. One migration,
`db/migrations/2026-12-05-adjustments-removals.sql` (dated after the final polish so it sorts
after it; `server.js` refuses to start without it), and field app 2.2.3.

- **Schema.** `metric_definitions.allows_removals` (default false; a CHECK allows it only on a
  Sum indicator). `field_reports.entry_type` gains `'adjustment'`. The trigger
  `field_metric_values_sign_rules` allows a number below 0 only on an adjustment or on an
  indicator that allows removals, and holds an adjustment to one non-zero number on a Sum,
  non-percent indicator.
- **Adjust (admins, `metrics.approve`, recent MFA).** On Data → Indicators (each eligible
  indicator and each of its project rows), on "Where does this number come from?" and on the
  indicator's page (`services/adjustments.js`, `routes/admin/adjustments.js`). Only for Sum,
  non-percent, live, non-example indicators and live projects (example projects while example
  data is shown). The form asks for Project, **Take off** or **Add**, Amount (above 0, whole
  for an integer indicator), Applies to (not after today) and Reason (10 to 2000 characters);
  a live preview shows the project's figure and SRCA's total before and after. An adjustment
  that would take the project's approved total below 0 (all time, and in the indicator's
  month, quarter or year containing the date) is refused, checked under a lock on the
  project; a take-off still waiting or sent back already counts against that total, and the
  check runs again when an adjustment is approved and when it is corrected ("Correct a field
  entry" keeps it on its indicator, refuses a removed or example one and asks for a recent
  sign-in code, as the Adjust screen does). It is a `field_reports` row (`pending_review`, made by the admin) with one signed
  number, audited as `report.adjust`, and goes through Review like any entry: badge
  "Adjustment", the signed number ("−6 people"), the reason and who made it. While an
  indicator has an adjustment waiting, sent back or approved it cannot stop being added up or
  become a percent (422 `has_adjustments`), nor while a minus number from the field is
  (422 `has_removals`).
- **How figures count them.** Approved adjustments add their signed value into Sum figures
  (public, project, pillar, goal progress, business figures, Data → Indicators, exports).
  They never set an "As of" date, the newest period, a project's "Last update" or its entry
  count, and are never picked as a Latest or Highest value; a monthly, quarterly or yearly
  figure counts one only when its date is in that period. A figure made only of adjustments
  has no value, and every figure is floored at 0: each project's figure first, so a project
  below 0 adds 0 (not its minus) to Our impact, the area of work and Data → Indicators, and
  a project with only adjustments adds nothing. Insights does not count adjustments as
  entries. The website does not label them. The views
  keep their columns and tell adjustments apart by `field_reports.entry_type`. Exports list
  them with Kind "Adjustment" and the reason in Notes.
- **Field removals.** On an indicator's page, **Field workers can record removals (minus
  numbers)**, offered only when entries add up and the unit is not a percent; switching
  aggregation away from Sum turns it off in the same save. With it on, field app 2.2.3 shows a
  **Removed / lost** switch under that indicator's number; the number is sent with a minus
  sign and shows as "−2 … (removed)" on the phone and "Removed" in the admin site. The server
  refuses a minus number on any other indicator (422 `below_zero`). Field-worker minus numbers
  are ordinary entries: they count, set dates and counts like any entry. Adjustments never
  reach a phone, and a phone cannot send or edit one. Correcting an entry in the admin site
  accepts a minus number under the same rules.

## 161. Below 0 is refused on every admin path and shown where it happens; the Adjust preview follows the website (review of PR #23, 2026-12-03)

The review of PR #23 (main 256b745, §160) found two defects, neither yet hurting live data (no
adjustment exists on production and no indicator allows removals). Every view floors a
project's figure at 0, but only adjustments were checked against 0: withdrawing an entry,
correcting an approved entry down and approving a field worker's "Removed / lost" number could
take a project below 0, where it showed 0 and quietly absorbed later real entries (an entry of
6 left a project at −4 still showing 0, and the repair Add was refused "below 0 (it has −4)").
And the Adjust preview added raw numbers: it skipped the per-project floor, the rule that a
project needs an entry to count, and the newest-period window, so it could promise changes the
website never showed ("SRCA total: 1,485 → 1,041" for what became 1,042; "Echo: 0 → 40" on a
project with no entry, which the website ignored). No migration for these.

- **One below-0 rule** (`services/adjustments.js` `belowZeroProblem`, `assertNotBelowZero`):
  nothing done in the admin site may LOWER a project's signed total for an indicator to below
  0, all time or within the month, quarter or year of a date the change touches. It runs, under
  the project lock, on making, approving and correcting an adjustment (as before), approving
  an entry with a minus number, correcting an approved entry's numbers or date (moving +10 out
  of November can leave November at −6), and withdrawing an entry. A change that raises a total,
  or leaves it, is never refused, even while the total is below 0: an **Add** always goes
  through, as do a smaller or withdrawn removal. The refusal is a 422 `below_zero` naming the
  project, the indicator and the totals ("… below 0 (4 → −6 people). Withdraw or correct the
  removals and take-offs that rely on it first."). Waiting take-offs still count against the
  total only for adjustments, as in §160; a withdrawal or correction is checked against the
  approved total, and a waiting take-off is checked again when it is approved.
- **Below 0 without an admin's choice is shown, not refused.** A phone's Fix of an approved
  entry sends it back to review (offline, so it can't be refused), and so does "Keep the
  phone's version". While its numbers are out, the project can be below 0. Data → Indicators
  shows each such project's signed total ("−4 people") with a **below 0** mark, and the
  indicator says "1 project below 0 (counted as 0)"; "Where does this number come from?" says
  so for the project's figure or names the projects counted as 0 in a total; the review card
  shows a minus number's project total now and after approval ("Project total: 5 → −1 people
  after approval", marked below 0), and any number's total when it is below 0.
- **The preview follows the website** (`websiteFigures`, the views' rules on the indicator's
  approved values, whether or not it is on the website): each project floored at 0 before the
  SRCA total adds it up, example rows as the website shows them, and for a period indicator the
  project's newest period with an entry for its figure and SRCA's newest for the total. A
  project with no approved entry for the indicator is refused (422 `no_entry` on Project):
  the website shows no figure for it, so an adjustment would only jump in later. An
  adjustment dated in another period than the one shown is allowed (Data → Indicators counts
  every date) but the preview says "…, no change" and why, and the success message repeats it;
  the form's default date (today) often falls in a month that has no entry yet. Tests check
  each preview against `v_project_results` and `v_public_results` after the approval.
- **Small fixes.** Data → Tables answered every refused number with a 500 (`fieldErrors` read
  only the list form of `details.fields`); it now redraws the form with the message. "Keep the
  phone's version" with a minus number the indicator no longer allows was a 500 from the trigger;
  it is a 422 that names the indicator, and any CHECK refusal (23514) is now a 422 (the
  trigger's own words are passed on, other CHECKs' text is not). Public update cards show a
  removal as "2 stations … Removed" (new text `project.updates.removed`) and update emails as
  "- Wash stations: 2 stations removed" (new line `removed_figure_line`), never a bare "-2".
  `docs/RUNBOOK.md`'s rollback steps now re-tick the removals after rolling forward, name the
  phone's **Send again** under **Your entries** and the old server's 400 `invalid_input`;
  `infra/README.md` (k) points to them. The `crm.test.js` audit search no longer reads the
  whole row (its request id could contain "555", about 1 run in 170).
- **Docs corrected**: `docs/THREAT_MODEL.md` and `docs/ADMIN_GUIDE.md` said a project below 0
  is refused everywhere; they now say which paths refuse, what is shown, and what the preview
  reads.
- **Goal progress needs an entry too** (its own commit, and the one change here that needs a
  migration: `db/migrations/2026-12-06-goal-progress-needs-entry.sql`, applied before the
  deploy). `v_project_goal_progress` and `services/progress.js` `goalProgressFor` added
  adjustments into a summed goal even with no approved entry for its indicator ("6 of 12" on a
  project whose figures showed nothing). A summed goal now reads 0 until the project has an
  entry. The view keeps its columns, so either app runs with or without the file; the frozen
  2026-12-05 files are unchanged, and `tests/api/adjustments-migration.test.js` now applies the
  later files after its own, as the final-polish test does.

## 162. To do shows the late and the coming week; a project lists every check-in; extra entries need nothing (Julian, 2026-12-04)

Julian asked on 2026-12-04: "the field app to do list doesnt seem to work it should show
stuff that is overdue and also stuff coming up in the next week. a field app worker should
also be able to see all the scheduled check ins coming up when they click into a project and
send entries to fulfill them but that shouldnt take away their ability to send an extra
entry, but extra entries shouldnt have anything required, everything is optional." Code only:
no migration and no schema change. Field app 2.2.4 (from 2.2.3, production since c727501).

- **Why To do looked broken.** Its rows came from `todo.js projectRows`, which kept ONE row
  per check-in: the oldest late date, else the next date in the window. A check-in that was
  behind (any missed monthly update) therefore hid its coming date, so a worker saw only old
  late rows and never "coming up" ones; and the bootstrap sends nothing more than 14 days
  ahead, while real projects loaded "future only" (scripts/load-srca-projects.mjs) and
  template plans start 30 to 90 days out, so on those projects To do was simply empty and the
  project screen's "Next:" showed nothing either. Reproduced on `npm run seed:demo`: the
  Bakery project's "Monthly business numbers" due in 11 days never showed, because its
  15 Sept date was late. The phone and server agreed with each other; the rule was the bug.
  (Not changed: To do lists only the projects whose field team the person is on, also for an
  admin, §98; an admin on no field team still sees an empty To do.)
- **To do (field app 2.2.4, `todo.js`).** Entries to fix, then per check-in its oldest late
  date, then per check-in its next date due within **7 days** (today included), even when an
  earlier date is late, so a check-in can have two rows. `UPCOMING_DAYS` 14 → 7. Empty: "Nothing
  late or due in the next 7 days."
- **A project's Check-ins.** The project screen's "Next:" became a **Check-ins** section above
  Entries listing each check-in's oldest late date ("and 3 more late" when more are late, as
  To do, so a weekly check-in missed for months is one row), then every date to come (kinds
  `late`, `soon` within 7 days, `later`), each opening its form linked to that check-in, so
  the entry fulfils it (also early). The server adds **`laterCheckins`** per project to the
  bootstrap: every open check-in after the 14-day window, as far as the generator has written
  (about 60 days), in the same shape. `checkins` keeps its meaning (the window's ones) for
  older shells, which never read the new key.
- **Extra entries.** **Entry** and **Story** on the Add entry sheet, a form after its
  check-in's ×, and a form whose check-in left the list are **extra entries**: no number box
  is required (the form says "Extra entry: every box is optional. If it gives everything a
  due check-in asks for, it counts for that check-in."; the sheet says so under the choices).
  **The lead's call on the review of PR #30 (2026-12-04):** an extra entry that was not ×'d
  is sent without `noAutoLink`, so it still fulfils the earliest late or due check-in of its
  form when it happens to give everything that check-in requires (the server's
  `firstMetCheckin` decides; `localCoverage` mirrors it); after the ×, and on a Fix of an
  entry this phone sent with the ×, it says `noAutoLink` and never counts.
  An extra entry still needs a number, a note or a photo (the server's existing
  `empty_post`): a post with nothing at all says nothing to review. A Story still needs its
  text. A Fix of an entry this phone sent as extra is extra too; any other Fix keeps the
  project's required marks (the phone does not know which check-ins it covers) and the server
  holds it to its check-ins' numbers. The server never links a Fix from 2.2.4 on
  (`appVersion` ≥ 2.2.4, `fromVersion`) whose entry has no link, also when the phone no
  longer has the post in its history: an extra entry stays extra through its Fix; an older
  shell's Fix is linked as before. Before 2.2.4 a post for no check-in was held to every
  required indicator and then linked by the server to the earliest due check-in.
- **Review fixes (PR #30).** The Send check for a photos update linked to a check-in that
  asks for numbers looked only in `checkins`, so one from `laterCheckins` passed on the phone
  and was refused for good by the server; it now uses every check-in (`todo.js
  linkedAsksNumbers`). An open project screen redraws after a sync that changes
  `laterCheckins` or what the phone covers (`app.js screenKey`).
- **Server (`services/sync.js`).** `assertIndicatorsMet` returns at once for a post that covers
  no check-in (new post: none ticked; Fix: none ticked and none stored), so no
  `indicators_missing` 422 for an extra entry. Because of that, `autoLinkCheckin` (still run
  for a post without `noAutoLink`, i.e. what 2.2.3 phones send) now links only a check-in
  whose required numbers the post gives (`firstMetCheckin`: the project's required indicators
  within the check-in's own list, or all of them; a photos update keeps its old rule), so a
  check-in never clears without what it asks for. `todo.js localCoverage` mirrors it.
- **Phones on 2.2.3.** Their queued and new posts are accepted as before: an unlinked one
  passed the phone's own required check, so it gives every required number and is linked as
  before; the server only accepts more than it did. They ignore `laterCheckins` and keep their
  14-day To do.
- **Tests.** `tests/api/field-client.test.js` (To do's week, the schedule, extra links,
  localCoverage), `tests/api/field-forms.test.js` ("field app 2.2.4" block, and the required
  tests now go through a check-in), `tests/api/field-bootstrap.test.js` (the new key);
  `tests/e2e/field-app.spec.js` (an entry for a check-in a month ahead from the project's
  Check-ins, an extra entry), `tests/e2e/field-update-2-2.spec.js` (DEPLOYED_REF c727501).
- **Release check of main 7fc9dc3 (a11y-staff.desktop "two versions").** After the lead's
  call, a 2.2.4 Add entry post goes without `noAutoLink`, but the phone still decided "a Fix
  of an extra entry" from its own payload's `noAutoLink`. A Fix of an entry sent with a note
  alone therefore showed the project's required marks it never had, was refused on the
  phone, and never reached the server, where it would have been kept as a conflict version
  (§9.7). The bootstrap now sends each of the worker's own entries the check-ins it covers
  (`entries[].checkinIds`, mine only, the server's own links included), `entries.js` keeps
  it and `todo.js isExtraFix` reads it (an older server's answer falls back to the phone's
  own ×). Phone and server judge a Fix the same way again: by the check-ins the entry covers.
- **Approved photos on a Fix (2026-12-04, PR #37).** `public/field/entries.js mergeEntries` dropped the `approvedPhotoIds` the bootstrap sends, so a Fix showed a photo staff had approved with a × (it stayed on the entry anyway: the server's `dropPhotosLeftOut` never removes an approved photo) and a Story could end up with two photos. The list is now kept, so a Fix shows approved photos without their × and counts them toward the limit.

## 163. Photos: previews on the Data screen, deleting that says why, and taking a picture out of the Website editor (Julian, 2026-12-04)

Julian reported three things on 2026-12-04: "When viewing photos in the data tab, you can't
preview the photos just see the file name and that is hard to manage", "also deleting
pictures doesn't work", and, in the Website editor, "you can't take out a picture once you put
one in ... that picture is stuck there until I publish the change." Branch
`overnight/photos` (from main a379aab). No migration, no new setting, no new permission.

**What was wrong with deleting.** Reproduced against main on the demo data (every photo
and file deleted through Data → Tables → Photos and files, as a no-JavaScript form and in
Chrome). The library's own delete (`services/media.js` `deleteLibraryItem`) works for a
file nothing uses; what failed was everything around it:

- A picture still shown somewhere (a website picture place, live or only in a draft, a
  project cover, a map pin, a business page) got a confirmation page with a **Delete**
  button, and only after pressing it was refused ("can't be deleted while it is used ...
  Choose a different picture there first"). For a Website editor place there was no way to
  take the picture out short of choosing another one (the third report), and the message's
  only link target was the Website screen's front page, so the picture could not be deleted
  at all.
- A field app help picture or a University board file is listed in Photos and files with a
  Delete button, but neither is a library file, so the POST answered **404 "Page not found"**.
- A removed file looked exactly like a live one in the list and still offered Delete, which
  then said "already removed".

**Decisions.**

- **The confirmation page says why before anything is pressed** (`services/data.js`
  `mediaDeleteState`, the media hook's `previewDelete`). Each place that still shows the
  picture is listed (`mediaUses`, the same list `deleteLibraryItem` refuses on), marked
  "(on the website now)" or "(an unpublished change)", and linked to where a different
  picture is chosen; a Website editor place links to `/admin/website?block=<key>`, which
  opens the editor on that page (`consent.js` `USE_LABELS.content_block`). There is then no
  Delete button. The rule itself is unchanged: a picture in use is never deleted from under
  a page (the refusal is still 409 `media_in_use` if the page was stale).
- **A help picture is deleted here directly** (soft, `deleted_at`, audited `media.delete`),
  as deleting its help message already did; the message keeps its words. Team → Field app
  help then shows no picture: its list and panel treat a removed picture as none
  (`services/field-help.js`).
- **A University board file is not deleted here**: the page says it belongs to an
  application or progress report and that deleting that record removes its files (409
  `board_file` for a POST). Board files stay board.view-only (§4).
- **An already removed file says so** and offers no Delete; the list marks it **Removed**.

**Previews (item 1).** Photos and files has a **Picture** column: a 72 px thumbnail that is
the link to the picture full size in a new tab (alt="" with the link's words naming the
picture); a photo's own page shows it up to 320 px with **See it full size**; any column
that points at a photo (a consent link, a project version's cover, a pin's photo, an
application file) shows a 40 px thumbnail beside its link; a PDF gets a link, never an
`<img>`. The pictures come from `GET /media/:id?size=thumb|full`, so its rules decide who
sees what (staff-only files `private, no-store`, board files board.view, help pictures
team.manage, a 404 otherwise); Data is admins only, so nothing is widened. The admin CSP
already allows same-origin images. `loading="lazy"` keeps a page of 50 rows from fetching
every picture at once.

**Website editor (item 3).**

- **Remove picture** (a link-styled button beside **See all pictures**) saves the place's
  draft with no picture (mediaId, description, decorative and framing cleared), so Publish
  shows none and the place's own "No image yet" returns in the editor. Offered only where no
  picture is allowed: a place with its own illustration keeps **Use the original
  illustration** and says "This place always shows a picture"; a place marked `required`
  says it needs a picture, and Publish refuses it empty (`required_empty`, "This place needs
  a picture"). No image place is required today; the rule is there for one that will be.
  Removing a picture that was only in the draft is simply no change.
- **A founder who came with the site** (a list item whose version 1 names a committed
  portrait, cms.js R57) has that portrait as its own picture, exactly as the public page
  draws it with no library photo chosen: the editor shows it ("The original picture"),
  offers **Use the original picture** and no **Remove picture** (`approvals-website.js`
  `ownPicture`, `cms.js` `committedPicture` now exported). Before, the editor showed
  "Nothing is shown here yet" for such a founder while the page showed the portrait, and
  a Remove would have published the portrait again. A founder added in the admin has no
  portrait of its own, so Remove is offered; a founder card with no photo gives its words
  the whole card (`site.css` `.founder__body:first-child`), where they used to fall into
  the photo's 160 px column.
- **Undo this unpublished change**, under the picture while the place has an unpublished
  change, is the existing **Undo my changes** (POST `/api/admin/content/blocks/:key/discard`,
  with the same confirmation), shown where the picture is changed instead of only under
  **More**, which Julian had not found. It puts back what the website shows now: the
  published picture, or none.
- The page in the middle follows at once: a removed picture's `<img>` loses its `src` and is
  drawn as an empty hatched space (`editor-overlay.js`, class `cms-image-removed`), keeping
  its outline and click until the page reloads.

**Tests.** `tests/api/photos-preview-delete.test.js` (12) and
`tests/e2e/photos-admin.desktop.spec.js` (3: the whole flow in Chrome; axe plus the 24 px
target rule on the new parts; a founder card with no photo).

## 164. An "Off website" choice outlives unticking; four check-in picker fixes (Julian, 2026-12-04)

Julian approved on 2026-12-03 storing a project's On website choice for an indicator it no
longer ticks (§158's review follow-ups: unticking deleted the `project_indicators` row, and
with it the choice, so the indicator's past figures came back on the website; the page only
warned). One migration, `db/migrations/2026-12-07-project-indicator-website-choice.sql`,
applied **before** the deploy (`server.js` `missingColumns()` refuses to start without it).
The same change fixes four pre-existing minors in the check-in indicator picker (§156,
§159), found in the reviews of PR #22 and #25.

- **Schema.** A new table `project_indicator_website_off (project_id, metric_definition_id,
  created_at)`, primary key on the pair, both cascading on delete. A row means "this project
  does not tick this indicator and keeps it off its public page". A table, not a column:
  every reader of `project_indicators` (the field plan, required numbers, check-in lists,
  the previous app) treats a row there as "ticked", so keeping unticked rows would have
  changed all of them, and a rollback would have asked field staff for the indicator again.
  A column on `projects` (an id array) would have had no foreign keys. Created empty, so
  every public figure is what it was until an admin unticks an indicator that is Off.
- **Which one decides.** While an indicator is ticked, `project_indicators.on_website`
  decides, as before. Without a `project_indicators` row, a row in the new table hides it;
  with neither, it is shown (as every indicator was before §158). When both exist (only the
  previous app can leave that, it never names the new table) the `project_indicators` row
  decides. One SQL helper does this for every public place that follows the switch
  (`services/public-safe.js` `shownOnProjectSql`: the project page's Results, its field
  updates' figures, update emails, the map card and the business page's two figures).
  Org-wide totals are unchanged (§158).
- **Project page.** Every row of What workers report has its On website switch, ticked or
  not, and now a hidden `webRow=<id>` saying the page drew it. On Save
  (`services/projects.js` `setProjectIndicators`): a ticked indicator's choice is its row
  (its remembered choice is removed); an unticked one whose switch the page drew is Off when
  the switch was not sent, so switching an unticked indicator off (or on) is saved too; one
  the page did not draw keeps what it had (Off if this Save unticks a row that was Off). A
  page without the switches that ticks a remembered indicator again brings it back Off. The
  page loads an unticked indicator's switch from the new table, and the "Unticked, its past
  figures show on the website again" warning is gone. Changes are in the project.update
  audit row (`offWebsiteUnticked`, before and after). The switch lists follow the catalog,
  not the 60 ticked indicators, so `web` and `webRow` take up to 500 ids. An id that is no
  longer an indicator (deleted while the page was open) is never stored.
- **Docs.** `infra/DB_INIT.md`'s migration table, `docs/RUNBOOK.md` (a pending item: apply
  the file before the deploy) and `docs/REDESIGN_HANDOVER.md` §5 step 3 name the file.
- **Data → Tables** lists the new table (create and delete; nothing to update). Deleting a
  `project_indicators` row there does not remember its choice (it writes the table
  directly, as before); the project page is the place to untick. Editing the new table
  there does not move the project's `updated_at`, so a project page already open can undo
  it when saved (its delete note says so).
- **A reused name (review of PR #33).** A name typed in + Add a new indicator that gives
  back an existing indicator (the no-JavaScript path) follows that indicator's switch on
  the page, or the project's saved choice when the page drew none, so an indicator kept Off
  comes back ticked and still Off. Only a genuinely new indicator starts on.
- **Picker fixes (services/checkins.js `saveProjectCheckins` step 1b, project-page.js
  `syncCheckinIndicators`, `_ck-row.ejs`):**
  - (a) A retired indicator on a check-in's own list has no box, so the page posted the list
    back without it and, with every offered box ticked, the check-in became "all" on an
    untouched Save. Retired ids are now left out of the comparison: the list is "as saved"
    and left exactly as it was (no new version). The retired id stays stored, as §156 says,
    and is never asked for.
  - (b) With JavaScript on, a box the check-in's own list has but What workers report does
    not (an older plan's people-served or business numbers, or an indicator removed from
    the project another way) was hidden and so not sent: an untouched Save changed the
    check-in (dropped the number, or turned it into "all"). The server marks such a box
    `data-ck-ind-kept` and the script keeps it shown, as the page without JavaScript does.
  - (c) The "every box ticked" rule (§159), two edges: a box hidden and shown again
    (unticked, then ticked again in What workers report) came back ticked because the rest
    of the row was, turning a list that left it out into "all"; it now comes back as it was
    (`data-ck-ind-seen`). And "all" dropped a ticked kept box (b), which the page showed
    ticked; a row with such a box ticked is saved as its list. Unchanged: a row with no
    offered box (a project with no indicators yet) is "all", and while every box on a row is
    ticked a newly ticked indicator is ticked there too.
  - (d) Inline "+ Add a new indicator" on a project with no indicators: not reproduced. It
    works on a saved project (the existing e2e), on the new-project page and without
    JavaScript; tests now cover the last two.
- **Proof.** `tests/api/website-choice-migration.test.js` (shape, refusal without either
  2026-12-05 file, result equals a fresh `db/schema.sql`, second run changes nothing, public
  rows identical with no indicator switched off and with a ticked one off, the precedence
  rule, grants). The production app (c727501) booted on a demo database before and after
  the migration served the same 28 public pages and APIs byte for byte (nonces aside), as
  did this version after it; c727501's own 243 project, public, check-in and indicator API
  tests pass with the table present.

## 165. The project page's big form parser waits for sign-in; the last below-0 minors (review of c727501 and b9b35ea, 2026-12-04)

The review of c727501 (PR #27, DECISIONS §161) left seven minors and nits, and the review of
b9b35ea one watch item (W1). None changes what production shows today (no adjustments exist and
no indicator allows removals), so all are fixed in one branch, `overnight/guards`. No migration.

- **W1: the 3000-field parser runs only for someone who may save projects.** §158 gave POST
  `/admin/projects` and `/admin/projects/:id` a 3000-field / 256 kB form parser, but it ran in
  step 8 of `src/app.js`, before sessions, so a signed-out client could make the server parse a
  250 kB form (about 15 ms of CPU) on every request. The body of those two paths is now left
  unread in step 8 and parsed right after `loadUser` and the visitor `backstop` rate limit:
  an account with `projects.edit` (the route's own guard) gets the big parser; anyone else,
  signed out or a View only account, gets the 300-field / 64 kB parser every other form has,
  so a large body is a cheap 413 and a small one meets CSRF and the sign-in redirect as before.
  It runs before `csrf` because the page sends its token in the form (`_csrf`); a forged
  cross-site Save from a signed-in editor's browser is parsed and then refused there. The NUL
  and invisible-character strip runs again on the late body. CONVENTIONS §3 notes the order.
  Tests: `tests/api/project-save-parser.test.js`.
- **Data → Indicators marks the newest period too.** For a monthly, quarterly or yearly
  indicator that adds up, a project is marked "below 0" when its signed total in its newest
  period with an entry (the figure the website shows, as of the page's last day) is below 0,
  even while its all-time total is not. Its row shows the reading, then that period's total
  ("8 people; −2 people for the month from Nov 1, 2026", marked below 0), and the indicator's
  count includes it. One grouped query still (`newest` CTE in `indicator-readings.js`).
- **The below-0 check counts what the website counts.** `belowZeroProblem` and the review
  card's project total (`cardTotals`) now read rows by the views' example rule for a
  project's figure (`v_public_metric_entries`): every row while example data is shown;
  otherwise a real entry on a real project, or any entry of an example project while "Show
  example projects on the website" is on (`COUNTS_FOR_PROJECT`). Example entries the website
  hides no longer hold up a real project's total, and a change to such an entry (withdrawing
  a hidden example entry) moves no shown figure, so it is never refused.
- **"It has" is the total as it stands.** A refused correction of an approved adjustment
  quoted the total without that adjustment ("it has −4" on a project at 1). The Adjust form's
  refusal now quotes `now` (the adjustment included once it counts); making a new adjustment
  is unchanged (the two are equal there). `adjustments-admin.test.js` expected the old figure
  and now expects 5.
- **Only the expected CHECK rules are 422s.** §161 answered every 23514 with 422 at warn
  level, which would hide our own bugs from the 5xx alarms. `middleware/errors.js`
  `EXPECTED_CHECKS` names the two a person can meet in ordinary use: the trigger
  `field_metric_values_sign_rules` (its message is passed on, as before) and
  `metric_definitions_removals_only_when_added_up` (two admins saving one indicator at once).
  Any other CHECK violation, including `field_reports_self_approval_admin_only` (the services
  check that rule first), is a 500 logged at error, as before §161. Data → Tables and the
  University board still answer their own CHECK refusals with their forms.
- **Wording.**
  - The refusal outside the Adjust form reads "That would take <indicator> for <project>
    below 0 (…)", never a possessive ("Wash stations at family homes’s" read badly).
  - The Adjust preview says when the figures are not public: "<indicator> is not on the
    website, so these figures show only in the admin site until it is.", or, for a public
    indicator whose project page has On website off (§158), that the project's page does not
    show it while SRCA's total still counts it. The success message repeats the note.
  - "Keep the phone's version" on an approved entry adds, when taking its numbers out
    leaves the project below 0, "While it waits for review, <indicator> for <project> is
    below 0 (−4 people) and counts as 0, on the website too, until it is approved again or
    the removals are corrected." Still allowed (§161).
  - A below-0 refusal caused only by moving an entry's date (or an adjustment's "Applies
    to"), its number unchanged, shows under the date box instead of the number box.
  - `docs/ADMIN_GUIDE.md` says the newest-period mark, the Keep-the-phone note and the
    preview's not-on-website note.
- **Left as it was:** DB_INIT's missing production block for the 2026-12-05 and 2026-12-06
  migrations (another builder's infra docs); the pre-existing admin goal bar on example
  projects with only example projects shown; the window between the 12-06 migration and the
  deploy.

- **Also on 2026-12-04 (Julian):** the admin is called **RiseHQ**, the system's name, in page titles, the sidebar, the phone bar and the sign-in line ("Sign in to RiseHQ or Rise OnTheGo."); "Ask an SRCA admin" still means a person (PR #29).
- **Release review (2026-12-04):** the Adjust preview's "not on the project's page" note now uses the same rule as every public reader (`shownOnProjectSql`), so it also covers an indicator unticked while Off website.

## 166. A demo login for the judges without a sign-in code: MFA_EXEMPT_EMAILS (Julian, 2026-12-04)

- **Asked:** Julian wants one admin login with a dummy email and a password, and no sign-in
  code, to give the graders and judges at the presentations. Every admin, Website editor
  and View-only account needs a code (§4, §15), and no setting changes that, so this
  needed code.
- **Chosen:** a full **Admin** account (Julian's choice; View only was offered) whose email
  is listed in the environment variable `MFA_EXEMPT_EMAILS` (comma-separated, matched
  without regard to case). `services/users.js` `isMfaExempt` decides: a listed account
  that has never set up a code app signs in with its password, accepts its invite without
  the code set-up, and passes `requireRecentMfa` (the 15-minute re-check on role changes,
  exports, adjustments and bulk actions). The Team list shows it as needing no code.
- **Why the environment, not a setting:** only someone with AWS access can add an account
  to the list, an admin in RiseHQ can't, and deleting the variable ends the exemption at
  the restart. The default is empty, so nothing changes until it is set.
- **Limits:** an account that has set up a code app keeps being asked (like
  `require_mfa_for_field`, §44). The account is created as usual (`create-admin` link or
  Team invite), and the person opening the link chooses the password; nothing in the code
  holds one. Sign-ins and everything the account does are audited as for any admin.
- **Risk accepted:** the password alone opens a full admin on production with SRCA's real
  data (donors, applicants, exact GPS), so it is shared only with the judges and the
  variable is deleted (or the account disabled on the Team screen) once grading ends.
- Tests: `tests/api/mfa-exempt.test.js`.
