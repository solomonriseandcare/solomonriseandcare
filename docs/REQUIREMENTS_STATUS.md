# Requirements status

Every client requirement, with its honest status and the evidence for it. Started from
Appendix B of the build specification and updated at the end of every build phase.

**As of:** end of phase 1 (Foundation), 30 November 2026.

Statuses: **Done** (built and checked by tests) · **Partial** (some parts done, the
rest scheduled) · **Not started** (scheduled for the phase named) · **Deferred** (not in
version 1.0, by decision) · **Optional**.

## Summary (Appendix B)

| Area | Client requirement | Plan | Status | Evidence |
|---|---|---|---|---|
| Logo and brand | Full and icon logos in colour, black and white; small-size legible; one-colour print; accessible palette; free web fonts; photo guidance; editable sources plus SVG, PNG and PDF; SRCA owns the rights | AI first draft (§6.5); the team refines it | Partial | Free web fonts done: Figtree and Instrument Serif self-hosted with their licences (`public/fonts/`). Logos, brand guide, `npm run brand:export`: not started (phase 4) |
| Public site | Home (mission, pillars, headline results, leading photos; video later); About (history, board, legal status, partners); Our work per pillar; impact map fed by approved entries; Our businesses; Accountability; Get involved paths ending at a pre-typed inquiry form; University project board; Contact with named people | Build. Facts not supplied → editable placeholders. Video deferred. | Partial | Every §6.3 page renders inside the top bar and footer with honest placeholder copy from the CMS registry; menu and footer labels are tested to come from the CMS (the full §8.1 content-coverage test is a phase 4 check): `tests/api/pages.test.js`, `tests/e2e/foundation.spec.js` (19 pages, axe scans). Menus with hover, click, keyboard and no JavaScript: E2E. Page content and the inquiry form: phase 4. Impact map: phase 5. Results: phase 3. Video: deferred |
| Admin: login and roles | MFA; admin, editor, viewer | Build: three roles plus field-staff accounts | Done | Two-step sign-in with TOTP (single-use codes), recovery codes, lockout, invites, MFA re-check: `tests/api/auth.test.js`, `tests/api/team.test.js`. Roles admin, editor, viewer, field and the §4 capability map: `tests/api/roles.test.js`. First owner sign-in from `create-admin`: E2E |
| Lite CRM | Partners, donors and submitters; notes and additional contacts; owner; statuses New, Contacted, In conversation, Partner/Donor, Closed; filters by type, status, pillar, owner; admin-only CSV; auto-reply and owner email; spam and rate limits; repeat-submitter matching; 5-business-day flag; CRUD on all tables | Build (§9.4, §9.14) | Not started (phase 6) | Tables exist in `db/schema.sql` (crm_records, crm_contacts, inquiries, crm_notes…); form rate limits exist in `src/middleware/rateLimits.js`; email templates for the auto-reply and notification exist in `src/content/pages/emails.js` |
| Site management | Edit pages, results, business profiles and stories; drafts published by an editor or admin; version history | Build (§5.1, §8) | Partial | Versions service (drafts, publish, restore, history, optimistic locking) for all six publishable tables: `tests/api/versions.test.js`. CMS registry, edit and preview modes, placeholders: `tests/api/cms.test.js`. Visual editor and Website screens: phase 4 |
| Consent | Who and when for each story and photo; withdrawal takes it off the public site; guardian consent for children | Build | Not started (phases 2–3) | Tables and the `v_media_public_usable` view exist in `db/schema.sql`; the publish guard refuses media that isn't publicly usable (`src/services/versions.js`) |
| Field app | Offline PWA; visits, people served, business metrics, photos with consent, GPS, note; auto sync; background resumable photos; conflicts shown with both versions; review before publishing; results from data with as-of dates; the 10-entry airplane-mode test | Build. GPS is automatic but non-blocking (recorded). Photos resume per photo. **Added: admin-defined check-in plans.** | Not started (phases 2–3) | Field-only accounts, 30-day sessions and the field CSRF exemption are done (`tests/api/csrf.test.js`, `auth.test.js`); `/field/` and `/api/field/*` are stubs |
| Low bandwidth | Android-first; under 1 MB; images resized on upload; 5 s on slow 3G; no video or large downloads | Build and measure | Partial | Server-rendered pages, no framework, gzip, year-long caching of versioned assets (`src/app.js`); E2E runs on "Pixel 7" emulation. Measurement: phase 9 |
| AI features | Triage, draft replies, donor updates; human approval; no beneficiary data; documented service, data, cost and outages; 30-inquiry test | **Deferred (team decision)**; plan in `docs/AI_PLAN.md` | Deferred | Recorded in `docs/DECISIONS.md` §1; `docs/AI_PLAN.md` is written in phase 9 |
| Technical, security, handoff | Build vs. buy; costs within SRCA's budget (budget unknown); SRCA owns accounts; HTTPS, RBAC, MFA, audit log, threat model; daily backups with a tested restore; privacy policy and consent on forms; WCAG 2.2 AA; SPF, DKIM and DMARC; admin guide, README, runbook; a staff member publishes, approves and exports unaided | Build and document | Partial | See the detail table below |
| Google Play | Optional | Internal testing track (§17.8) | Optional, not started (phase 8) | `TWA_PACKAGE_NAME` and `TWA_SHA256_FINGERPRINTS` are in config; `/.well-known/assetlinks.json` is a stub |

## Technical, security and handoff in detail

| Requirement | Status | Evidence |
|---|---|---|
| HTTPS | Partial | App fallback redirect from `X-Forwarded-Proto: http` and HSTS on the custom domain: `src/middleware/https.js`, `tests/api/health.test.js`. Load-balancer redirect and certificate: phase 8 |
| RBAC | Done | `requireRole` / `requireCan` on every admin route; a field account can't open `/admin`; a viewer can't edit or export; an editor can't export or see the audit log: `tests/api/roles.test.js`, `tests/api/admin-shell.test.js` |
| MFA | Done | TOTP (6 digits, 30 s, ±1 step, each code once), AES-256-GCM-encrypted secrets, 10 hashed single-use recovery codes, re-check after 15 minutes before sensitive actions: `tests/api/auth.test.js` |
| Passwords | Done | bcrypt cost 12, at least 12 characters, common-password list, 5-try lockout for 15 minutes, generic errors: `tests/api/auth.test.js` |
| CSRF | Done | Token on every form and admin `fetch`, Origin/Referer check, field-API exemption rules: `tests/api/csrf.test.js` |
| Content security policy and headers | Done | Helmet with the §15 CSP (plus `frame-src 'self'`), no inline scripts or styles; E2E fails on any CSP console error: `tests/api/health.test.js`, `tests/e2e/foundation.spec.js` |
| Rate limits | Done (sign-in); others wait for their routes | `src/middleware/rateLimits.js`; sign-in limits tested in `tests/api/auth.test.js` |
| Audit log | Done for phase 1 events | Append-only at the database level (`srca_app` has SELECT and INSERT only, `db/schema.sql`); sign-ins, MFA, user and role changes, publishes, settings: `tests/api/auth.test.js`, `team.test.js`, `versions.test.js`, `settings.test.js`. Activity screen: later phase |
| Sessions | Done | Postgres-backed, `srca.sid` HttpOnly and SameSite=Lax (Secure in production), ID regenerated at sign-in, 12 h staff and 30 days field-only: `tests/api/auth.test.js` |
| Database roles and least privilege | Done | `db/roles.sql`, grants in `db/schema.sql` (`srca_owner`, `srca_app`, `srca_readonly`). `docs/DB_ROLES.md`: phase 9 |
| ERD and normalization | Done | `db/erd.md`, `db/normalization.md` |
| Secrets outside code | Done locally | `.env` is gitignored; `.env.example` lists names only; production refuses to start without secrets (`src/config.js`). Secrets Manager: phase 8 |
| Threat model | Partial | `docs/THREAT_MODEL.md` started with the phase 1 sign-in risks; completed in phase 9 |
| Daily backups with a tested restore | Not started (phase 8) | `npm run smoke` exists for the restore test |
| Privacy policy and consent on forms | Not started (phase 4) | `/privacy` page exists with placeholder copy |
| WCAG 2.2 AA | Partial | axe scans (no serious or critical violations) on every public page and the admin home: `tests/e2e/foundation.spec.js`; menu keyboard behaviour and focus rings tested. Full audit: phase 9 |
| SPF, DKIM and DMARC | Not started (phase 8) | |
| Admin guide | Partial | `docs/ADMIN_GUIDE.md`: getting around, signing in, your account, adding a team member, signing out a lost phone; other sections are filled in as their screens arrive |
| README | Done for phase 1 | `README.md` |
| Runbook | Not started (phase 8) | |
| Build vs. buy, costs, SRCA owns accounts | Not started (phase 9) | |
| A staff member publishes, approves and exports unaided | Not started | Needs phases 3, 4 and 6; the usability test (§21.4) runs at the end |
