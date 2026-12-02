# Threat model

**Status: complete for version 1.0 (phase 9), updated for the admin and field app
redesign (DECISIONS §64 to §91).** One section for each of the ten threats
§15 lists: what could go wrong, the controls in place (with the code that implements
them and the tests that check them), and the risk that remains. After the ten: the AI
threats, the controls every threat relies on, the risks the team accepted, and the
dependency audit.

What the system protects:

- **Personal data:** CRM contacts and their messages, consent records (names of
  community members, children and their guardians), exact GPS on field entries, the
  first name a field story is about, field app help messages and pictures, staff
  accounts and their phone numbers.
- **Project locations:** each project's exact spot and street address (some projects are
  shelters or homes), seen only by staff and the project's field team; the public site
  shows a point rounded to about 1 km (DECISIONS §69).
- **The public website's integrity:** only approved, consented content is public, and
  every public number comes from approved entries (§2).
- **Field data:** posts and photos made offline on phones, which must arrive once and
  intact.

## 1. Account takeover

Someone signs in as a staff member or field worker: a guessed, reused or phished
password, a stolen session, or a code seen over someone's shoulder.

Controls:

- Two-step sign-in for staff: password, then a TOTP code (6 digits, 30 s, ±1 step) or a
  single-use recovery code. The session ID is regenerated after each step, so a planted
  session ID is useless (`src/routes/auth.js`; `tests/api/auth.test.js`, and in
  production mode `tests/api/production.test.js`).
- Passwords: bcrypt cost 12, at least 12 characters, the 1,000 most common passwords and
  padded variants refused, generic error messages, paste and password managers allowed
  (`src/services/users.js`; `tests/api/auth.test.js`).
- **Each sign-in code works once** (RFC 6238 §5.2): the account's last used 30 s step is
  stored in `users.mfa_last_step` and claimed with a conditional UPDATE, so a code seen
  over someone's shoulder or phished together with the password can't be replayed, even
  from a second sign-in sent at the same moment (`tests/api/auth.test.js`).
- **Locks that a stranger can't turn against the owner** (DECISIONS §92, a deliberate
  change from §15's account-wide lock): five wrong passwords lock the account **for the
  address that sent them** (an IPv6 /56 counts as one), for 15 minutes, doubling with
  each new lock from that address up to 24 hours; the owner from any other address is
  never refused (`src/services/signInThrottle.js`, in memory per instance). Wrong
  sign-in codes and recovery codes keep the **account-wide** lock in the database (5
  tries, 15 minutes): reaching that step takes the right password. A signed-in person's
  code re-check is counted per session (five wrong codes end that session). Every try is
  claimed before it is checked, so parallel guessing gets no more than five per lock
  (`tests/api/auth.test.js`, `tests/api/auth-hardening.test.js`).
- **Password hashing off the main thread:** bcrypt runs on worker threads
  (`src/services/passwordHash.js`), at most 32 checks waiting, so a flood of sign-ins
  answers 503 "busy" instead of stalling every page (`tests/api/password-hashing.test.js`).
- **Sign-in reveals nothing about which emails exist:** an unknown email, a wrong
  password, a disabled account and a locked one get byte-identical answers
  (`tests/api/auth-hardening.test.js`).
- **Rate limits:** 10 failures per 15 minutes per IP and email (§15), plus 30 wrong
  credentials per 15 minutes per IP (`src/middleware/rateLimits.js`;
  `tests/api/auth.test.js`). The per-IP cap is deliberately loose: field staff in one
  office share a public IP, and phones on carrier networks share addresses through
  carrier NAT. The per-address password lock and the account-wide code lock are the real
  limits on guessing.
- Sensitive actions (invites, role changes, MFA reset, CSV export) ask for a fresh code
  when the last check is over 15 minutes old (`requireRecentMfa` in
  `src/middleware/auth.js`).
- MFA secrets are encrypted (AES-256-GCM with `MFA_ENC_KEY`, bound to the user id);
  recovery codes are stored only as hashes; the read-only reporting role can read none
  of it (`docs/DB_ROLES.md`, `tests/api/db-roles.test.js`).
- Session cookie `__Host-srca.sid` in production (`srca.sid` in development and tests;
  an old `srca.sid` cookie is carried over once until 2027-03-02, the prefix's deploy
  day plus the 90-day longest session): HttpOnly, Secure,
  SameSite=Lax, Path=/, no Domain, never set over plain HTTP; sessions stored in
  Postgres; idle limits 12 hours for staff and 30 days for field-only accounts, and an
  absolute limit from sign-in of 7 days for staff and 90 days for field-only accounts
  however often the session is used (`src/app.js`, `src/middleware/auth.js`;
  `tests/api/production.test.js`, `tests/api/auth.test.js`,
  `tests/api/auth-hardening.test.js`).
- Visitors who are not signed in get no session row: their forms carry a signed
  double-submit token (cookie `__Host-srca.csrf` in production, 24 hours), and a session
  is written only when a POST must keep something (DECISIONS §92).
- Roles and status are read from the database on every request, so disabling a person
  or removing a role takes effect on their next click; **Sign out all devices**, **Reset
  sign-in codes** and **Disable account** are on Team (`tests/api/team.test.js`,
  `tests/api/auth.test.js`).
- Every sign-in success and failure, lockout, MFA change, invite and role change is in
  the append-only audit log, with IPs stored only as salted hashes.

Residual risk:

- A real-time phishing page that relays the password and a fresh code before the owner
  uses it still works; only phishing-resistant keys (passkeys) would stop that.
- Field accounts sign in with a password only by default (accepted risk, below).
- Rate-limit counts and the per-address password lock live in each instance's memory
  (accepted risk, below); the database lock on wrong codes is unaffected.
- **Guessing spread over many addresses** is capped account-wide: after 30 wrong
  passwords for one account within 24 hours (counted from the audit log, so across
  instances), a password from an address the account has never completed a sign-in
  from is refused unchecked, admins get one email per account per day (again if the
  account signs in and the guessing starts over; parallel tries and refused tries
  cannot pass 30 unannounced, DECISIONS §99), and the count clears on the next
  completed sign-in (`services/users.js` passwordCeiling). Below
  the ceiling a password-only field account can still be guessed at about five tries
  per address per lock, and a guesser behind the owner's own address (a shared mobile
  carrier address) is held only by that address's lock. Turning on
  `require_mfa_for_field` (Data → Tables → Settings) closes the rest; it is Julian's
  decision (DECISIONS §38, §92, `docs/RUNBOOK.md`).
- The per-IP sign-in limit (30 failures per 15 minutes) also covers the MFA re-check, so
  someone on the same public address (a classroom or office NAT) can still stop a
  signed-in admin there from confirming a code for up to 15 minutes.

## 2. Exposed secrets

A database password, the session secret, `MFA_ENC_KEY` or `IP_HASH_SALT` leaks through
the code, a log, an email or a backup.

Controls:

- Secrets come only from the environment: Secrets Manager values delivered as Beanstalk
  environment secrets in production, a gitignored `.env` locally; `.env.example` has
  names only (`src/config.js` is the only module that reads `process.env`). A search of
  every tracked file for AWS keys and private keys found none (phase 9).
- Production refuses to start without `DB_PASSWORD`, `SESSION_SECRET`, `MFA_ENC_KEY`,
  `IP_HASH_SALT` and `PUBLIC_BASE_URL` (`src/config.js`).
- Request logs strip query strings and token-like path segments (`scrubUrl` in
  `src/logger.js`); invite links from `create-admin` go to the terminal, never the log;
  email bodies (which carry single-use links) are not logged in production.
- Credentials at rest are hashed or encrypted: bcrypt passwords, SHA-256 hashes of
  invite, portal-link and recovery codes, AES-256-GCM MFA secrets. The audit service
  masks any key that names a credential before a snapshot is stored
  (`src/services/audit.js`; `tests/api/auth.test.js`, "credential keys are masked").
- The database connection always verifies TLS on RDS (`src/db.js`, CA bundle in
  `certs/`). The database is in private subnets and accepts connections only from the app
  servers' and CloudShell's security groups (`infra/vpc.yaml`). A leaked application
  database password gives no DDL and no way to rewrite the audit log
  (`docs/DB_ROLES.md`).
- Rotation is a runbook step, followed by restarting the app servers
  (`docs/RUNBOOK.md`, "Rotating secrets").

Residual risk:

- Anyone with read access to the secrets in Secrets Manager, or a shell on an instance,
  can read them. That access is limited by IAM (`infra/iam/`), which SRCA must keep to
  the people who run the system.
- Rotating `SESSION_SECRET` signs everyone out; rotating `MFA_ENC_KEY` without
  re-encrypting makes every enrolled code app unusable (each person then needs **Reset
  sign-in codes**). The runbook says so.

## 3. Unauthorized CSV export

Someone downloads the CRM (names, emails, messages) who should not, or a downloaded
file attacks the spreadsheet that opens it.

Controls:

- The only CSV downloads are Data's four (inquiries, contacts, field entries, projects;
  `/admin/data/download/:kind`, through `src/services/csv.js`; DECISIONS §86). Both
  steps, the confirmation page and the download, are **admin only** (`crm.export` for
  inquiries and contacts, `data.manage` for entries and projects): editors, viewers,
  field accounts and visitors are refused (`tests/api/csv.test.js`,
  `tests/api/route-guards.test.js`). The files never hold exact GPS, a project's exact
  point or address, a story's `about_name`, hashed IP addresses or suspected spam.
- **MFA re-check:** both steps require a code check within the last 15 minutes
  (`requireRecentMfa(15)`), and a stale check goes through `/mfa` and back
  (`tests/api/csv.test.js`).
- The download is a POST with the CSRF token, so another site cannot trigger it
  (`tests/api/csv.test.js`, "the download needs the CSRF token").
- **Audited:** `crm.export_csv` (inquiries, contacts) or `data.export_csv` (entries,
  projects) with the period and the row count is written before the first byte is sent, so an interrupted download is still on record
  (`tests/api/csv.test.js`).
- **Formula neutralizing:** a cell that starts with `=`, `+`, `-`, `@`, a tab or a
  carriage return gets a leading apostrophe, so a visitor's message cannot run as a
  formula in the spreadsheet (`tests/api/csv.test.js`, "no cell a visitor typed can start
  a formula"). The same apostrophe goes after every `;` and every line break that one of
  those characters follows: Excel on a computer whose list separator is `;` (most of
  Europe) splits a line at each `;`, so `Jane;=HYPERLINK(…)` would otherwise put a formula
  in a cell of its own, and quoting the field does not stop that. Files have no hashed-IP
  column, and their names are generated, never free text.
- The confirmation page states the row count and the filter before anything is
  downloaded.

Residual risk:

- A file, once downloaded, is outside the system: SRCA's handling of it (laptops, email,
  shared drives) is what protects it. The audit entry says who exported what and when.
- An attacker holding an admin's password and a live code can export; see account
  takeover.
- A person given the `srca_readonly` database role can read the same CRM tables with
  SQL (by design, `docs/DB_ROLES.md`).

## 4. Spam and abuse

Bots fill the inquiry and application forms, flood an applicant's inbox with portal
links, or use the forms to email third parties.

Controls (`src/services/spam.js`, `src/routes/site/inquiries.js`,
`src/routes/site/universities.js`, `src/middleware/rateLimits.js`):

- A visually hidden honeypot field named `website`.
- A signed (HMAC) time stamp from when the form was rendered: under 3 seconds or over
  24 hours, altered or missing, is spam. A form sent back for fixing keeps its first
  stamp.
- More than 3 links in a message, or a web address typed into the name, is spam.
- An identical message within 10 minutes is ignored from the same address and marked
  spam from another.
- Rate limits: inquiry and application forms 5 per hour per IP and 3 per hour per
  email, each form with its own counts; only posts the form accepted count, so a form
  sent back for fixing (which stores nothing) is handed back, and nobody can use up
  someone else's email allowance with invalid posts. Every post, send-backs included,
  counts toward a looser 30 an hour per IP per form, which bounds the session rows
  send-backs keep. Portal-link requests 3 per hour per IP and per email; the
  application form's per-IP limits are checked before the upload is read. The
  per-email halves send no RateLimit headers, so the count can't show whether someone
  else used an address.
- **Email caps** (DECISIONS §92, counted from `email_log`, so they hold across instances
  and restarts): the inquiry auto-reply 2 a day per address and 40 an hour in all;
  applicant and submission confirmations 5 a day per address and 40 an hour; portal
  link emails 6 a day per address and 40 an hour; staff alerts (new inquiry, field app
  help, entries to review, new application) 30 an hour per person, shared across the
  four. Over a cap the email is not sent and what it was about is stored as usual
  (`src/services/emailCaps.js`; `tests/api/harden-uploads.test.js`). Staff replies from
  Inquiries are capped at 20 a day to one address and 60 an hour in all; a capped reply
  is refused (429) with nothing saved (DECISIONS §95).
- **The Spam filter:** suspected spam is stored, flagged with a plain-language reason,
  shown under the CRM's Spam tab and never deleted. Nobody is emailed about it (no
  auto-reply, no staff notification), it subscribes nobody, and it never takes over a
  record staff made.
- A script sees the same "thank you" as a person, so it learns nothing from the answer.
- Tests: `tests/api/forms.test.js` (§21.1 #11: honeypot, time stamp, links, repeats, rate
  limits, consent and conditional fields), `tests/api/portal.test.js` (application form
  and portal links), `tests/api/crm.test.js` (the Spam filter).

Residual risk:

- A person, or a bot that runs the page's script and waits 3 seconds, gets through the
  rules; the rate limits and staff's "spam / not spam" are the remaining defence.
- Many IP addresses (a botnet) multiply the per-IP limit. IPv6 clients are grouped by
  /56.
- Counts are per instance (accepted risk, below).

## 5. Malicious uploads

A file that attacks the browser or the server, or a photo that gives away where it was
taken.

Controls (`validateUpload` and `checkLibraryUpload` in `src/services/media.js`, called by
every upload path: field photos in `src/services/sync.js`, field app help pictures in
`src/services/field-help-intake.js`, the Website editor's picture upload and the
Accountability documents in `src/services/media.js`, the university board in
`src/services/portal.js`):

- **Size limits:** field photo 3 MB, its thumbnail 200 KB; admin images 3 MB (and at most
  1600 px on the long edge); PDFs 10 MB. multer also caps the number of files, fields and
  parts per request, and JSON and form bodies are capped at 256 KB and 64 KB
  (`src/app.js`).
- **Magic bytes decide the type:** JPEG `FF D8 FF`, PNG (full 8-byte signature), WebP
  `RIFF…WEBP`, PDF `%PDF-`; the file name and declared type are ignored.
- **Hidden data refused:** EXIF anywhere in the file, XMP, IPTC (APP13), PNG raw-profile
  text chunks, and any data after the image's end marker (a second image with its own
  GPS) are refused with 422. Browser re-encoding (§10.4, §8.4) writes none of these, so
  only an unprocessed file is refused.
- **No SVG uploads**, whatever the file is called; the only SVGs are the seed's own logo
  and illustration files.
- The server never decodes an image (it reads headers only, and thumbnails are made in
  the browser), so a malformed image cannot attack an image library on the server.
- **Stored in the database** (`media_blobs`), never on disk, and **served only by
  `/media/:id`** with the stored Content-Type, `X-Content-Type-Options: nosniff`,
  `Content-Security-Policy: default-src 'none'; sandbox`, and PDFs always as attachments
  (`src/routes/media.js`).
- Tests: `tests/api/field-photos.test.js` (§21.1 #2: EXIF, trailers, IPTC, sizes, magic
  bytes), `tests/api/media-library.test.js` (SVG, magic bytes, sizes, EXIF),
  `tests/api/upload-metadata.test.js` (XMP in JPEG, PNG and WebP), `tests/api/portal.test.js`
  (board files), `tests/api/media-serving.test.js` and `tests/api/production.test.js`
  (headers).

Residual risk:

- Field app help pictures are JPEGs checked like field photos and stored as the media
  kind `help_picture`, which a database CHECK keeps internal and rejected for the
  website, so `v_media_public_usable` never matches one; staff open them in Team → Field
  app help only.
- PDFs are checked only by their first bytes and size. A PDF can carry script or an
  exploit aimed at a PDF reader; it reaches staff (board files) or visitors (published
  documents) as a download, and their PDF reader is what protects them.
- nginx accepts request bodies up to 52 MB before the app sees them (DECISIONS §42);
  unauthenticated uploads are then refused, but the bytes have been read.

## 6. Accidental publication

A draft, an unapproved change or someone's photo goes public before it should.

Controls:

- **Drafts:** website text, images and lists, map pins, stories, business profiles and
  project text are saved as drafts and are public only when published
  (`src/services/versions.js`). Publish shows a summary first.
- **No approval step, by Julian's decision** (DECISIONS §77): anyone allowed to publish
  publishes; the "Require approval before publishing" setting is gone and fixed off.
  What protects the website instead: edits are drafts until **Publish**; **Preview**
  shows the page exactly as it will look at laptop and phone widths; Publish shows a
  summary first and refuses known problems (a picture with no description); every
  publish is in Activity history with before and after; and **Undo** there puts the
  earlier version back and publishes it (admins and Website editors).
- **Versions and restore:** every published version is kept; Earlier versions lists who
  and when, and Restore copies one into a new draft.
- **Audit:** publishing and undoing are audited for every kind of content
  (`content.publish`, `content.undo`, `pin.publish`, `story.publish`, `business.publish`
  and the rest; the old approval actions stay labelled for past rows); website publishes
  keep the before and after values.
- Field entries and photos are public only after staff review, and photos of people
  only with consent (`v_media_public_usable`), decided per photo on the review card
  (DECISIONS §74). A field story reaches the site only after staff confirm the person's
  consent. Example data is labelled and fixed off in production (`show_example_data`,
  DECISIONS §85).
- Tests: `tests/api/content-api.test.js`, `tests/api/versions.test.js`,
  `tests/api/website-undo.test.js`, `tests/api/review-photos.test.js`, `tests/api/pins.test.js`, `tests/api/stories.test.js`,
  `tests/api/businesses.test.js`, `tests/api/review.test.js`,
  `tests/api/public-results.test.js`.

Residual risk:

- No second person sees a change before it is public (accepted by Julian). A mistake is
  public until someone notices it and uses Undo or publishes a fix.
- Something published by mistake can be seen, copied or cached (pages for no longer
  than a revalidation, public media for up to 5 minutes) before it is unpublished.

## 7. Consent-withdrawal failure

A person withdraws consent and their photo or story stays on the public site.

Controls:

- **One transaction** (`withdrawConsent` in `src/services/consent.js`): the photo's
  public `/media` answer becomes 404, the story is unpublished, the pin falls back to its
  next usable photo (or its illustration), the CMS image falls back to its previous
  picture (or the default), and an audit row is written. Withdrawing twice changes
  nothing the second time; a record that cannot be rewritten is reported and does not
  stop the withdrawal.
- What the public sees never depends on that tidy-up alone: `v_media_public_usable` is
  read on every `/media` request and every CMS image, so a withdrawn photo is gone the
  moment the transaction commits.
- Public media may be cached for at most 5 minutes (§9.9).
- Tests: `tests/api/consent-withdrawal.test.js` (§21.1 #8), `tests/e2e/core-loop.spec.js`
  (a withdrawn consent takes its photo off the site in a browser).

Residual risk:

- Copies made before the withdrawal (downloads, screenshots, search engine caches,
  browsers within the 5 minutes) are outside SRCA's control.
- Staff, and the field team assigned to the project, can still open the photo in the
  admin and the field app; it is hidden from the public only.

## 8. Lost or shared field phones

A phone with the field app is lost, stolen or handed to another person.

Controls:

- **Per-user outbox:** every saved post, photo and consent on the phone carries the id of
  the person who made it, and only the signed-in person's items are ever sent
  (`outboxFor` in `public/field/sync.js`).
- **Another user never sees the queue:** when a different person signs in, the previous
  person's cached projects and history are cleared, and their unsent items are neither
  shown nor sent (`adoptUser` and `clearCachedData` in `public/field/sync.js`). They stay
  on the phone until their owner signs in again.
- **Sign-out warning:** signing out with items still waiting says how many are waiting
  and asks first (`signOut` in `public/field/app.js`). A sign-out made offline ends the
  server session at the next connection.
- **Sign out all devices** (on Team; staff also have it on their own account page) ends
  every session of that person at once, including half-finished sign-ins. The phone's
  next sync gets 401 (or `user: null`); nothing more is accepted from it
  (`tests/api/auth.test.js`, "sign out everywhere ends every device; a phone then gets
  401"). On that answer from SRCA (also after Deactivate, a reset, the session limits,
  or the field role removed) the phone drops the cached projects with their exact points
  and addresses, the entries, the bootstrap with the map tile key and the thumbnail cache,
  and shows the "You are signed out" gate; the outboxes stay and send after the next
  sign-in. With no signal nothing is dropped (§10.10) (`forgetEndedSession` in
  `public/field/sync.js`; `tests/e2e/field-session-ended.spec.js`).
- **Reset sign-in codes** forgets the code app and recovery codes; **Deactivate** blocks
  sign-in and withdraws any open sign-up link. Switching `require_mfa_for_field` back
  on (Data → Tables → Settings since the redesign, DECISIONS §85) ends every
  password-only field session on its next request (`tests/api/auth.test.js`).
- **Sign-out and a new person clear the phone:** the cached projects (with their exact
  points and addresses), entries and help messages are deleted when the person signs
  out or another person signs in (`clearCachedData` in `public/field/sync.js`).
- A field account sees and posts only to its assigned projects
  (`tests/api/field-access.test.js`, §21.1 #3); an admin who opens the field app sees and
  may post to every project (DECISIONS §98), so an admin's phone holds every project's
  exact point and address; the bootstrap answer is private and
  revalidated on every request, and field-only sessions idle out after 30 days.

Residual risk:

- **What a field phone holds** (since the redesign; Claude's default while Julian was
  unavailable, to be confirmed, DECISIONS §65, §66, §69): the **exact point and street
  address of every project its worker is assigned to**, shelter and safe-home projects
  included; the project's approved entries by co-workers (numbers, notes and photo
  thumbnails, the newest 50, without their GPS, story names or staff reasons); the
  worker's own entries with the staff's reasons; unsent entries with their exact GPS
  and an optional first name for a story; unsent help messages. Consent records are no
  longer made on the phone. Anyone who can unlock the phone and open the browser's
  storage can read all of it; the phone's own lock and encryption are the protection,
  and an admin's Sign out all devices stops new downloads but cannot wipe what is
  already there.
- Signing out a lost phone remotely means its unsent posts never reach SRCA.
- With codes off for field accounts, a stolen field password works from any device until
  an admin signs the person out and disables or resets the account.

## 9. Sync corruption or duplicates

Retries over bad connections store a post twice, a half-sent photo is stored broken,
or two people's posts collide.

Controls (`src/services/sync.js`, `src/routes/api/field.js`):

- Phones make the ids (UUIDs). A post is inserted with `ON CONFLICT DO NOTHING`; the
  same id from the same person is a 200 "duplicate", from anyone else a 409.
- **10 parallel identical posts make 1 row** (`tests/api/field-reports.test.js`, §21.1
  #1).
- **Photos:** the same id and SHA-256 is one row and a 200; the same id with a different
  SHA-256 is a 409 and the first photo stays; the SHA-256 must match the bytes received;
  half a body stores nothing (`tests/api/field-photos.test.js`, §21.1 #2).
- Edits carry the version they were based on; a conflicting edit is kept as its own
  revision and both versions are shown to an editor, who chooses
  (`tests/api/field-reports.test.js`, `tests/api/review.test.js`).
- End to end: ten posts made in airplane mode arrive exactly once over a slow connection
  that drops mid-photo (`tests/e2e/offline.spec.js`).

Residual risk:

- A phone with a wrong clock records wrong device times; staff can correct an entry's
  date when reviewing it.
- If the browser's storage is cleared before sending (the app asks the browser to keep
  it, `navigator.storage.persist()`), unsent posts are lost.

## 10. Outages

The site, the admin or the field sync is unavailable.

Controls:

- **Load balancer health checks** on `/api/health`, which never touches the database, so
  a slow database cannot take every instance out of service
  (`.ebextensions/01-options.config`; `tests/api/health.test.js`). An instance that
  fails the check gets no traffic.
- **Auto Scaling 1–2 instances** in two Availability Zones; **rolling deployments**
  (`RollingWithAdditionalBatch`, batch size 1), so a deploy starts a new instance before
  taking one out (DECISIONS §42). Instances stop gracefully on SIGTERM, letting uploads
  in progress finish (`server.js`).
- Sessions are in Postgres, so any instance serves any person.
- **RDS automated backups** daily, kept 7 days, with storage autoscaling up to 100 GiB
  (`infra/README.md`). The restore test (point-in-time restore, then `npm run smoke`
  against it) is written as step (n) of `infra/README.md`; **it has not yet been run on
  AWS** (`docs/RUNBOOK.md`, "The restore test").
- **The field app works offline:** posts and photos queue on the phone and send when a
  connection returns, with retries and back-off (§10.7).
- Email and the holidays API fail softly: an inquiry is saved even if its email fails
  (recorded in `email_log`), and business days fall back to weekends only
  (`tests/api/holidays.test.js`).

Residual risk:

- The database is single-AZ (`infra/README.md` step (b); Multi-AZ is priced in
  `docs/COSTS.md`). If it or its zone fails, the website and admin are down until RDS
  recovers or a backup is restored; the field app keeps queueing.
- With one instance normally running, an instance failure means a few minutes of errors
  while Auto Scaling replaces it.
- Auto Scaling uses EC2 status checks (Beanstalk's default; the configuration does not
  set `HealthCheckType: ELB`). An instance whose app fails the load balancer's check
  while the machine itself is fine is taken out of service but not replaced; with one
  instance that is an outage until someone restarts the app server
  (`aws elasticbeanstalk restart-app-server`, `docs/RUNBOOK.md`) or the configuration is
  changed to replace such instances.
- Until the restore test has run, how long a restore takes, and that it works, is not
  known.
- The site is not behind a CDN or Cloudflare's proxy (DECISIONS §42); AWS Shield
  Standard is the only DDoS protection.

## AI threats

Data leakage to an AI service and prompt injection do not apply: AI features are
deferred (DECISIONS §1, `docs/AI_PLAN.md`), and the system sends nothing to any AI
service.

## Controls every threat relies on

- **Deny by default:** everything under `/admin` and `/api/admin` needs an admin-site
  role, then a capability (`requireRole` in `src/app.js` and
  `src/routes/api/admin.js`, `requireCan` on each route). `tests/api/route-guards.test.js`
  walks every route the app mounts and checks that a visitor is sent to sign in (or gets
  401) and a field-only account gets 403, so a route added later is covered without
  editing the test. `tests/api/roles.test.js` covers the capability map (§21.1 #4).
- **CSRF:** a synchronizer token on every form and admin `fetch`, and an Origin/Referer
  check on every non-GET request (`src/middleware/csrf.js`). The field sync API relies
  instead on the SameSite=Lax cookie, the `X-SRCA-Client: field` header (which forces a
  CORS preflight the app never answers), a JSON or multipart body, and the Origin check.
  `tests/api/csrf.test.js` (§21.1 #10) tests the rules; `tests/api/route-guards.test.js`
  checks every non-GET route outside `/api/field` refuses a missing token and a foreign
  Origin or Referer, and every field write refuses a request without the header or from
  another site.
- **Headers:** the §15 content security policy plus `frame-src 'self'` (for the visual
  editor's same-origin iframe), no inline scripts or styles, `nosniff`,
  `Referrer-Policy: same-origin`, no `X-Powered-By`, HSTS `max-age=31536000` once the
  custom domain is configured (`src/app.js`, `src/config.js`; `tests/api/health.test.js`,
  `tests/api/production.test.js`). HTTP is redirected to HTTPS by nginx and, as a
  fallback, by the app (`src/middleware/https.js`).
- **Input:** zod schemas with per-field length limits, EJS escaping, rich text through
  the sanitize-html allowlist, and length CHECKs in the database on stored text.
- **Least privilege in the database:** the app connects as `srca_app`, which has no DDL
  and only SELECT and INSERT on `audit_log` (`docs/DB_ROLES.md`,
  `tests/api/db-roles.test.js`).
- **Rate limits** for every §15 row (`src/middleware/rateLimits.js`): sign-in
  (`tests/api/auth.test.js`), forms (`tests/api/forms.test.js`, `tests/api/portal.test.js`),
  portal links (`tests/api/portal.test.js`), the field API (600 per 15 minutes per user)
  and media (1200 per minute per IP), with their RateLimit headers
  (`tests/api/rate-limits.test.js`). Added by the hardening pass (DECISIONS §92): a
  **backstop** of 600 requests a minute per IP for visitors who are not signed in, on
  everything without a limit of its own; a **media byte budget** of 512 MB a minute per
  IP, with at most 3 file reads at once per instance; **portal progress reports** 20 an
  hour per IP and 10 per portal link, checked before the upload is read
  (`tests/api/harden-surface.test.js`, `tests/api/harden-uploads.test.js`).

Checked on the deployed preview on 2026-12-01: the CSP above, HSTS
`max-age=31536000`, `nosniff`, no `X-Powered-By`, a 301 from `http://` to `https://`,
and a TLS 1.1 handshake refused.

## Accepted risks and infrastructure notes

- **Field accounts sign in with a password only (team decision, DECISIONS §44).**
  `require_mfa_for_field` defaults to off (the spec's default was on), so field-only
  accounts without a code app sign in with a password alone. What limits the damage of a
  stolen field password: field accounts can only post entries to their assigned
  projects, every entry waits for staff review before anything is public, and an admin
  can sign the person out everywhere from Team. An admin can switch codes back on in
  Data → Tables → Settings at any time (the switch left the Settings screen in the
  redesign); every password-only field session then ends on its next request
  (within the 10 s settings cache), as it does when the person is given an admin-site
  role. Accounts that already set up a code app are always asked for it.
- **Rate limits are per instance.** express-rate-limit's memory store keeps counts in
  each instance, so with two instances a client spread across both gets up to twice each
  limit (§15 allows this at SRCA's scale). The per-address password lock is kept the
  same way; the account-wide lock on wrong sign-in codes is in the database and holds
  across instances.
- **TLS listener policy** `ELBSecurityPolicy-TLS13-1-2-Res-PQ-2025-09` (DECISIONS §42):
  TLS 1.2 and 1.3 only, instead of the API default, which still accepts TLS 1.0. Its TLS
  1.2 ciphers work on Android 5 and later.
- **Proxy hops:** the app trusts two proxies (the load balancer, then Beanstalk's nginx)
  to find the visitor's IP for rate limits and the IP hash (`TRUST_PROXY_HOPS` in
  `src/app.js`; `tests/api/health.test.js`). Beanstalk's nginx must keep its default
  `X-Forwarded-For` handling; if it is ever changed to pass the header through
  unchanged, `TRUST_PROXY_HOPS` must drop to 1 in the same change, or visitors could
  choose their own IP. `/api/health/deep` shows an admin the address the app sees, for
  the post-deploy check in `docs/RUNBOOK.md`.
- **MapLibre 5.24.0** (pinned, DECISIONS §1 table) has advisory GHSA-jrc7-96c5-q579, an
  XSS sanitizer bypass in `DOM.sanitize()`, which MapLibre uses for popup and
  attribution HTML. The code never calls `Popup.setHTML` or any other MapLibre HTML
  method, and both maps turn the attribution control off (`MAP_OPTIONS` in
  `public/js/map/core.js`); the rule is in `docs/CONVENTIONS.md`. The fix is in 5.24.1;
  see the dependency audit.
- **Personal values in the activity history.** The audit log is append-only, so
  anything written there outlives a deletion. Deleting a CRM record, contact or inquiry
  records only which row went (`tests/api/data-screen.test.js`), and so does deleting
  an email record (`email_log`: no address, subject or error) or a university
  application (no team, advisor or proposal) on Data → Tables, and deleting a contact in
  Inquiries → Contacts (`crm.record_delete` keeps counts and the optional reason). The
  delete form's reason box says the reason is kept for good and should not name the person. Phase 9 also stops
  edits to those rows from keeping a person's details: the CRM screens and the Data
  screen record which columns changed and keep only the non-personal values
  (`auditableChange` in `src/services/crm.js`, DECISIONS §54; README, Known
  issues). Audit rows written before that change keep their values, and edits to other
  tables (for example a consent record's names on the Data screen) still keep before and
  after values. Since the redesign, Data → Tables never writes an address, exact point,
  story name, phone number, help message text or contact email or phone value into the
  activity history, and the project page records only that the exact point or address
  changed (DECISIONS §69, §84).
- **Exact addresses on field phones (Claude's default while Julian was unavailable,
  to be confirmed).** The brief shows the address and Directions in the field app, so
  every assigned worker's phone holds the exact spot and address of each of their
  projects (section 8). If SRCA wants shelter addresses kept off phones, the project
  needs a "don't send the address to phones" switch (not built).
- **Satellite tiles come from Esri** (DECISIONS §68) on staff and field app pages only.
  To draw the map, a staff or field browser asks Esri for the map squares (about 150 to
  600 m) around a project's exact spot; Esri sees the viewer's IP address, the site's
  origin as the referrer (`strict-origin`, never a page address) and which squares were
  asked for, never a name or a household. The key in `MAP_TILES_URL` is a browser key
  (visible to staff browsers): it is limited in the ArcGIS account to the site's
  referrers and to imagery, on the free tier with no payment method, and can be rotated
  there. The public pages' content security policy names no third-party host
  (`tests/api/public-privacy-guard.test.js`, `tests/api/map-tiles.test.js`).
- **Cost Explorer read permission** (DECISIONS §87): the instance role may call
  `ce:GetCostAndUsage` on `*`, and nothing else (Cost Explorer has no resource-level
  permissions; no forecast action, since the app estimates the month-end figure itself). It reads billing figures only; the worst case with
  stolen instance credentials is a run of US$0.01 calls, which the AWS Budgets alert
  would catch.
- **Page views** are counted per address and day with no cookie, IP address, user agent
  or session (DECISIONS §88), so they hold no personal data; the in-memory buffer bounds
  writes under a flood.
- **No approval step before publishing** (section 6, Julian's decision).
- **The reporting role can read personal data** (CRM, consent records, exact GPS,
  projects' exact spots and addresses, the audit log) by design; grant it only to people who could see the same as an admin
  (`docs/DB_ROLES.md`).

## Dependency audit

`npm audit`, run on 2026-12-01 with npm 11.19.0 (a registry query; nothing installed
or changed):

| Scope | Result | Decision |
|---|---|---|
| Production dependencies (`npm audit --omit=dev`, 227 packages) | 0 vulnerabilities | None needed. |
| All dependencies (`npm audit`) | 1 critical: `maplibre-gl` below 5.24.1, GHSA-jrc7-96c5-q579 (CWE-79), fixed in 5.24.1 | `maplibre-gl` is a devDependency, but its built file is committed in `public/vendor/` and runs in visitors' browsers, so the advisory applies. Kept at 5.24.0 for version 1.0 because no code path reaches the affected sanitizer (see the MapLibre note above). Recommended follow-up: move to 5.24.1 (same minor version), re-run `npm run vendor`, and re-run the tour's E2E and comparison checks (`docs/TOUR_COMPARISON.md`). |

Re-run `npm audit --omit=dev` and `npm audit` before each release. The redesign adds one
production dependency, `@aws-sdk/client-cost-explorer@3.1181.0` (the same version as the
SES client), so the production audit above is to be run again on the release.

## Where the §21.1 tests are evidence

| §21.1 test | File | Threat and control it shows |
|---|---|---|
| #1 entry idempotency | `tests/api/field-reports.test.js` | Sync duplicates: one row for repeated and 10 parallel posts |
| #2 photo idempotency, EXIF, consent | `tests/api/field-photos.test.js` | Sync corruption (SHA-256 duplicate and 409) and malicious uploads (EXIF 422, consent 422) |
| #3 field access | `tests/api/field-access.test.js` | Lost phones and account takeover: a field account reaches only its projects |
| #4 role limits | `tests/api/roles.test.js`, `tests/api/route-guards.test.js` | Every threat: deny by default |
| #8 consent withdrawal | `tests/api/consent-withdrawal.test.js` | Consent-withdrawal failure: the one-transaction cascade |
| #9 CRM, CSV | `tests/api/csv.test.js` | Unauthorized CSV export: admin only, MFA re-check, audit, formulas neutralized |
| #10 CSRF | `tests/api/csrf.test.js`, `tests/api/route-guards.test.js` | Account takeover and abuse: forged requests refused on every write |
| #11 forms | `tests/api/forms.test.js`, `tests/api/portal.test.js` | Spam and abuse: rate limits, honeypot, consent |
