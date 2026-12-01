# Threat model

**Status: started in phase 1 (Foundation); phase 9 completes it.** For each threat:
the controls in place and the risk that remains. §15 lists ten threats; the ones whose
controls exist after phase 1 are written up below, and the rest are listed at the end
with the phase that builds their controls. AI threats (data leakage, prompt injection)
do not apply while AI features are deferred.

## Account takeover

Controls:

- Two-step sign-in: password, then a TOTP code (or a single-use recovery code). The
  session ID is regenerated after each step, so a planted session ID is useless.
- Passwords: bcrypt cost 12, at least 12 characters, the 1,000 most common passwords and
  padded variants refused, generic error messages.
- **Each sign-in code works once** (RFC 6238 §5.2): the account's last used 30 s step is
  stored in `users.mfa_last_step` and claimed with a conditional UPDATE, so a code seen
  over someone's shoulder or phished together with the password can't be replayed,
  even from a second sign-in sent at the same moment. Tested in `tests/api/auth.test.js`.
- **Lockout counts each try before checking it**: every password, code or
  recovery-code try is claimed in the database first, so parallel guessing gets at most
  5 tries per 15 minutes per account, across every app instance.
- **Rate limits:** 10 failures per 15 minutes per IP and email (§15), plus 30 wrong
  credentials per 15 minutes per IP. The per-IP cap is deliberately loose: field staff
  in one office share a public IP, and phones on carrier networks share addresses
  through carrier NAT, so a tight per-IP cap would lock out colleagues. Per-account
  lockout is the real limit on guessing.
- Sensitive actions (invites, role changes, MFA reset, CSV export) ask for a fresh code
  when the last check is over 15 minutes old.
- MFA secrets are encrypted (AES-256-GCM, bound to the user id); recovery codes are
  stored only as hashes; all of it is hidden from the read-only reporting role.
- Every sign-in success and failure, lockout, MFA change, invite and role change is in
  the append-only audit log, with IPs stored only as salted hashes.

Residual risk:

- A real-time phishing page that relays the password and a fresh code before the owner
  uses it still works; only phishing-resistant keys (passkeys) would stop that.
- **Field accounts sign in with a password only (team decision, DECISIONS §44).**
  `require_mfa_for_field` now defaults to off (the spec's default was on), so field-only
  accounts without a code app sign in with a password alone. What limits the damage of a
  stolen field password: field accounts can only post entries to their assigned projects,
  every entry waits for staff review before anything is public, and an admin can sign the
  person out everywhere from Team. An admin can switch codes back on in Settings at any time. Such a session ends on its
  next request (within the 10 s settings cache) once the setting is switched back on or
  the person is given an admin-site role. Accounts that already set up a code app are
  always asked for it.
- Rate limits live in each instance's memory, so two instances allow up to twice the
  per-IP limit; the database lockout is unaffected.

## Lost or shared field phones

Controls: an admin's **Sign out all devices** ends every session of that person,
including half-finished sign-ins, at once; **Reset sign-in codes** forgets the code app
and recovery codes; **Disable account** blocks sign-in and withdraws any open sign-up
link. Field-only sessions idle out after 30 days, staff sessions after 12 hours.

Residual risk: entries saved on a lost phone but not yet sent stay on that phone (the
field app's own protections arrive in phase 2).

## Exposed secrets

Controls: secrets come only from the environment (Secrets Manager in production, a
gitignored `.env` locally); `.env.example` has names only; production refuses to start
without them. Request logs strip query strings and token-like path segments; invite
links from `create-admin` go to the terminal, never the log; email bodies (which carry
single-use links) are not logged in production. The database connection always
verifies TLS on RDS.

Residual risk: anyone with Beanstalk or Secrets Manager access can read the secrets;
rotating them is a runbook step (phase 8).

## Infrastructure notes that affect these controls

- **Proxy hops:** the app trusts two proxies (the load balancer, then Beanstalk's
  nginx) to find the visitor's IP for rate limits and the IP hash. Beanstalk's nginx
  must keep its default `X-Forwarded-For` handling; if it is ever changed to pass the
  header through unchanged, `TRUST_PROXY_HOPS` in `src/app.js` must drop to 1 in the
  same change, or visitors could choose their own IP.
- **MapLibre 5.24.0** (pinned) has advisory GHSA-jrc7-96c5-q579 in its popup HTML path.
  The code never passes untrusted text to `Popup.setHTML` (rule in `docs/CONVENTIONS.md`).

## Still to write (phase 9)

| Threat | Controls built in |
|---|---|
| Unauthorized CSV export | Phase 6 (admin-only, MFA re-check, audited) |
| Spam and abuse | Phases 4 and 6 (honeypot, signed timestamp, link limit, rate limits) |
| Malicious uploads | Phases 2 and 4 (size limits, magic bytes, no EXIF, no SVG uploads) |
| Accidental publication | Phases 3 and 4 (drafts, approval, version history, restore) |
| Consent-withdrawal failure | Phase 3 (one-transaction cascade) |
| Sync corruption or duplicates | Phase 2 (idempotent field APIs) |
| Outages | Phase 8 (two instances, health checks, backups, restore test) |
