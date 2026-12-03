# Why SRCA can trust this system

SRCA can trust the system because its protections are enforced in the code and the
database rather than left to people remembering rules, and each one is checked by the
automated tests (`npm test`). Admin, editor and viewer accounts need a password and a
sign-in code; field accounts use a password only unless an admin turns codes on in
Settings (`docs/DECISIONS.md` §44, `docs/THREAT_MODEL.md` "Accepted risks"). Every admin
page and API refuses anyone without the right role, and the database itself stops the
application from rewriting its audit trail. Nothing reaches the public website until a
staff member publishes or approves it, photos of people need consent, and a withdrawn
consent takes a photo down in the same transaction that records it. The limits are
written down too: `docs/THREAT_MODEL.md` lists the risk that remains for each threat,
including what has not yet been tested on AWS.

## Security

- **Sign-in:** password and a TOTP code for admin, editor and viewer accounts; field
  accounts use a password only unless an admin turns codes on in Settings
  (`docs/DECISIONS.md` §44). Each code is usable once, accounts lock after 5 tries,
  every sign-in step is rate limited, and sessions sit in a Secure, HttpOnly,
  SameSite=Lax cookie with idle limits. Evidence: `tests/api/auth.test.js`,
  `tests/api/production.test.js`; `docs/THREAT_MODEL.md` §1.
- **Deny by default:** every admin page and API is closed to visitors and field-only
  accounts, checked by a test that walks every route the app serves, so a new route is
  covered automatically. Evidence: `tests/api/route-guards.test.js`,
  `tests/api/roles.test.js`.
- **Forged requests refused:** a CSRF token and a same-site Origin check on every form
  and admin request. Evidence: `tests/api/csrf.test.js`, `tests/api/route-guards.test.js`.
- **Least privilege in the database:** the application connects as `srca_app`, which
  cannot change the schema and can only add to the audit log; the reporting role cannot
  read passwords, sign-in codes, sessions or file bytes. Evidence: `docs/DB_ROLES.md`,
  `tests/api/db-roles.test.js`.
- **Personal data:** IP addresses stored only as salted hashes, exact GPS for staff only,
  public locations rounded to about 1 km, photos of people public only with consent,
  uploads that still carry location data refused. Evidence: `docs/PRIVACY_POLICY.md`,
  `tests/api/field-photos.test.js`, `tests/api/upload-metadata.test.js`,
  `tests/api/consent-withdrawal.test.js`.
- **Exports:** the CRM download is admin-only, asks for a fresh sign-in code, is
  recorded in the activity history and neutralizes spreadsheet formulas. Evidence:
  `tests/api/csv.test.js`.
- **Encryption in transit and secrets:** HTTPS only (TLS 1.2 and 1.3) with HSTS, TLS to
  the database, secrets in AWS Secrets Manager and never in the code. Evidence:
  `tests/api/production.test.js`, `docs/THREAT_MODEL.md` §2 and "Accepted risks",
  `infra/README.md`.
- **Dependencies:** `npm audit --omit=dev` found no known vulnerabilities on 2026-12-01;
  the one browser-side advisory (MapLibre) is assessed in `docs/THREAT_MODEL.md`,
  "Dependency audit".

## Reliability

- **Health checks:** the load balancer checks each instance through `/api/health`,
  which does not depend on the database, and stops sending visitors to one that fails;
  Auto Scaling replaces an instance that stops or fails its EC2 status checks.
  Evidence: `.ebextensions/01-options.config`, `tests/api/health.test.js`,
  `docs/RUNBOOK.md` "Health checks".
- **Deploys without downtime:** rolling deployments start a new instance before an old
  one is taken out, and instances finish requests in progress before stopping.
  Evidence: `docs/DECISIONS.md` §42, `server.js`.
- **Backups:** RDS automated daily backups kept for 7 days. The restore test **ran on
  2026-12-01**: a point-in-time restore to a new private instance in about 14 minutes,
  and all 11 smoke checks passed against it (`docs/RUNBOOK.md`, "The restore test").
  Evidence: `infra/README.md` steps (b) and (n).
- **Field work survives bad connections:** posts and photos are saved on the phone and
  sent when a connection returns, exactly once, even when a connection drops mid-photo.
  Evidence: `tests/e2e/offline.spec.js`, `tests/api/field-reports.test.js`,
  `tests/api/field-photos.test.js`.
- **No silent data loss:** suspected spam is kept, not deleted; consent withdrawals and
  every publish are recorded in an activity history the application cannot alter.
  Evidence: `tests/api/forms.test.js`, `tests/api/db-roles.test.js`.
- **Known limit:** the database runs in one Availability Zone; if it fails, the website
  and admin are down until it recovers or a backup is restored (Multi-AZ is priced in
  `docs/COSTS.md`).

## Scalability

- **More instances when needed:** sessions are stored in PostgreSQL, so any instance can
  serve any person, and the environment scales from 1 to 2 instances across two
  Availability Zones; the maximum is one setting. Evidence: `src/app.js`,
  `infra/README.md` (`aws:autoscaling:asg`).
- **Cheap public pages:** static files are compressed and cached for a year with
  versioned URLs, the health check and static files never touch the database, and
  public media is cached for 5 minutes. Evidence: `tests/api/static-assets.test.js`,
  `tests/api/health.test.js`, `docs/PERFORMANCE.md`.
- **Database growth:** photos and PDFs are stored in PostgreSQL, whose storage grows
  automatically up to 100 GiB. Evidence: `infra/README.md` step (b), `docs/COSTS.md`.
- **Limits that protect capacity:** per-user and per-IP rate limits on sign-in, forms,
  the field API and media, and size limits on every upload. Evidence:
  `tests/api/rate-limits.test.js`, `tests/api/media-library.test.js`.
- **Known limit:** rate-limit counts are kept per instance, so with two instances a
  client can get up to twice each limit; the account lockout is shared through the
  database (`docs/THREAT_MODEL.md`, "Accepted risks").
