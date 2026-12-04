# Runbook

How to run SRCA's production system day to day. Production is the Elastic Beanstalk
environment `srca-prod` (application `srca-web`) and the RDS instance `srca-prod-db`, in
AWS account `366622680836`, Region `ap-southeast-2` (Sydney). DNS for
`solomonriseandcare.org` is on Cloudflare.

**Until launch the app answers only at the hidden preview address
`https://preview-rl9vjv.solomonriseandcare.org`**; `solomonriseandcare.org` and `www`
still show the placeholder (`docs/infrastructure.md`, "Production environment"). Until
the launch checklist below is done, use the preview address wherever this runbook says
`https://solomonriseandcare.org`.

The full, ordered commands live in [`infra/README.md`](../infra/README.md); its steps are
named (a) to (n) and are referred to here by letter. Every command runs in AWS
CloudShell (in the console, signed in with an administrator role), after
`source ~/srca-vars.sh` from step 0.4. Commands never print secret values.

| Task | Where |
|---|---|
| How the parts fit together (diagram and traffic flow) | [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) |
| Build production from an empty account | `infra/README.md` steps 0 and (a) to (j) |
| Accounts, IDs and DNS records | [`docs/infrastructure.md`](infrastructure.md) |
| Initialise the database | [`infra/DB_INIT.md`](../infra/DB_INIT.md) |
| Instance role and its permissions | [`infra/iam/README.md`](../infra/iam/README.md) |
| Google Play wrapper and `assetlinks.json` | [`twa/README.md`](../twa/README.md) |
| Monthly costs | [`docs/COSTS.md`](COSTS.md) |
| Why things are set up this way | [`docs/DECISIONS.md`](DECISIONS.md) §42 |

## Health checks

| Check | What it tells you | How |
|---|---|---|
| `GET /api/health` | The app process answers. It does not touch the database, so a slow database cannot take every instance out of service. The load balancer calls it regularly on each instance; Beanstalk's own health check uses it too. | `curl -sS https://solomonriseandcare.org/api/health` → `{"ok":true,"time":"…"}` |
| `GET /api/health/deep` | Signed-in admins only. The database answers, and the client address and protocol the app sees (the proxy setting is right when `client.ip` is your own public address and `client.protocol` is `https`). | Open it in the browser while signed in as an admin. Checked on the preview 2026-12-01: `client.ip` was the admin's own public address and `client.protocol` was `https`, so `TRUST_PROXY_HOPS` = 2 (load balancer, then nginx) is right. |
| Beanstalk environment health | `Green` / `Ok` when every instance passes. | `infra/README.md` step (g), first block. |
| Instances | Health, Availability Zone and causes per instance. | Step (g), second block, item 5. |
| Whole site, read-only | 11 GETs: health, the main public pages, sign-in, the public APIs, the field app, and the admin redirect. | `BASE_URL="$SITE_URL" node ~/srca/scripts/smoke.mjs` → `All 11 checks passed.` (`SITE_URL` is the environment's `PUBLIC_BASE_URL`, read by `~/srca-vars.sh`: the preview address until launch) |
| Security groups and network drift | The load balancer and instances carry only `alb-sg` and `app-sg`; the network stack is `IN_SYNC`. | Step (g), block 3. |
| Email | SES account status, the domain identity, and the sandbox. | Step (g2), block 1. |

Run the smoke test after every deploy (step (k) does) and after any change in AWS.

### Post-deploy check

After every deploy, every environment update and every DNS change, on the address the
public uses (`https://solomonriseandcare.org` since the launch on 2026-12-03; also smoke-test
`https://preview-rl9vjv.solomonriseandcare.org` until its record is replaced):

1. **Smoke test.** In CloudShell, `source ~/srca-vars.sh && BASE_URL="$SITE_URL" node
   ~/srca/scripts/smoke.mjs` must print `All 11 checks passed.` `SITE_URL` is the
   environment's `PUBLIC_BASE_URL`: the preview address until launch, the real domain
   after it. The deploy block in step (k) runs the same test on the same address, after
   checking that the environment is `Ready`, `Green` and on the new version label.
2. **Deep health check.** Sign in as an admin and open `/api/health/deep` on the same
   address. The answer looks like
   `{"ok":true,"time":"…","db":{"ok":true,"ms":4},"client":{"ip":"203.0.113.7","protocol":"https"}}`.
   All three must hold:

   | Field | Must be | If not |
   |---|---|---|
   | `db.ok` | `true` | A `503` with `"db":{"ok":false}` means the app cannot reach the database: the troubleshooting row "Pages return 500 but `/api/health` is fine". |
   | `client.protocol` | `"https"` | The app is not seeing the load balancer's `X-Forwarded-Proto: https`, which its secure session cookie and HTTPS redirect rely on. Check that the request went through the load balancer's 443 listener and that `TRUST_PROXY_HOPS` is right (next row). |
   | `client.ip` | Your own public IP address. Find it from the same computer and network with `curl -s https://checkip.amazonaws.com`. | A `10.42.x.x` address is the load balancer's private address: the app is trusting too few proxy hops, so every visitor would share one rate limit and one IP hash. `TRUST_PROXY_HOPS` in `src/app.js` must match the hops (load balancer and nginx, so 2). A Cloudflare address means the DNS record is proxied; set it to **DNS only** (`infra/README.md` step (h)). |

3. Record the result below.

| Date (UTC) | Address | Version label | Smoke | `db.ok` | `client.protocol` | `client.ip` is your own | Done by |
|---|---|---|---|---|---|---|---|
| 2026-12-03 17:42 | `https://solomonriseandcare.org` and the preview | `v1.0.0-20261203-1703` (main 713445b; launch) | 11/11 on both | `true` | `"https"` | not recorded | Build session with Julian |
| 2026-12-03 19:09 | `https://solomonriseandcare.org` and the preview | `v1.0.0-20261203-1903` (main adae1f7, field app 2.2.1) | 11/11 on both | `true` | `"https"` | not recorded | Build session with Julian |
| 2026-12-03 22:27 | `https://solomonriseandcare.org` and the preview | `v1.0.0-20261203-2222` (main 0c4983a, How it counts on new indicators, DECISIONS §157; code only) | 11/11 on both | not checked | not checked | not recorded | Build session for Julian (AWS connector) |
| 2026-12-04 00:30 | `https://solomonriseandcare.org` and the preview | `v1.0.0-20261204-0023` (main 256b745, adjustments and field removals, field app 2.2.3; migrations 2026-12-05-adjustments-removals.sql and 2026-12-05-project-indicator-website.sql applied first, snapshot `srca-prod-before-adjustments-20261203-2335`) | 11/11 on both | not checked | not checked | not recorded | Build session for Julian (AWS connector + console) |
| 2026-12-04 01:59 | `https://solomonriseandcare.org` and the preview | `v1.0.0-20261204-0109` (main b9b35ea, check-in indicator picker fixes PR #25 and On website follow-ups PR #26; code only; field app 2.2.3) | 11/11 on both | not checked | not checked | not recorded | Build session for Julian (AWS connector) |
| 2026-12-04 03:20 | `https://solomonriseandcare.org` and the preview | `v1.0.0-20261204-0232` (main c727501, below-0 guards and Adjust preview, PR #27, DECISIONS §161; code only, `2026-12-06-goal-progress-needs-entry.sql` not yet applied; field app 2.2.3; rollback label `v1.0.0-20261204-0109`) | 11/11 on both | not checked | not checked | not recorded | Takeover session for Julian (CloudShell) |
| 2026-12-04 11:10 | `https://solomonriseandcare.org` and the preview | `v1.0.0-20261204-0753` (main 8c0704b, the overnight release: PRs #29 to #37, DECISIONS §162 to §165, field app 2.2.4; migrations `2026-12-06-goal-progress-needs-entry.sql` and `2026-12-07-project-indicator-website-choice.sql` applied first at 11:05 UTC, snapshot `srca-prod-before-overnight-20261204-0400`; public results and map pins unchanged; rollback label `v1.0.0-20261204-0232`) | 11/11 on both | `true` | not checked | not recorded | Takeover session for Julian (CloudShell) |

Production's field app is **2.2.3** (main 256b745, indicator adjustments and field removals,
DECISIONS §160, deployed 2026-12-04 00:30 UTC). The next release that changes the field app first
sets `DEPLOYED_REF` in `tests/e2e/field-update-2-2.spec.js` to `256b745`, so the update and
rollback tests start from the shell phones run.

## Troubleshooting

Logs stream to CloudWatch Logs and are kept 14 days:

```bash
source ~/srca-vars.sh
aws logs tail "/aws/elasticbeanstalk/$EB_ENV/var/log/web.stdout.log" --since 30m
aws logs tail "/aws/elasticbeanstalk/$EB_ENV/var/log/eb-engine.log" --since 30m
aws elasticbeanstalk describe-events --environment-name "$EB_ENV" --max-items 15 \
  --query 'Events[].[EventDate,Severity,Message]' --output text
```

`web.stdout.log` holds the app's JSON log lines; `eb-engine.log` holds Beanstalk's
deployment steps.

| Symptom | First thing to check |
|---|---|
| The site is down right after a deploy | Roll back (below), then read both logs. |
| Environment not green; `Missing required secrets` or `Invalid configuration` in `web.stdout.log` | The symptom table in `infra/README.md` step (g). |
| A warning `CMS blocks in the database that no page declares any more` (count about 41 since the final polish; about 172 for the admin and field app redesign alone, and for 5bd0a58 rolled back; about 131 before the redesign) at every start | Expected: website blocks of the pages and screens earlier releases removed or replaced, kept for their version history. Nothing to do (`infra/DB_INIT.md`, "Applying a migration", step 7). |
| The deploy block in step (k) stops with `NOT Ready, Green and on …` | The new version did not take over. Read the events it printed and both logs: usually the new instance could not start (`Invalid configuration`, or `The database is missing …` when a migration was not applied) and the old version is still serving. Fix the cause and deploy again; roll back (below) only if the environment is left red or on a mix of versions. |
| A `db-init --migrate` run waits and prints nothing | A session holds a lock it needs. Do not rely on Ctrl-C (the wait goes on in the database): find and cancel it from a second shell (`infra/DB_INIT.md`, "Before each file, and if one hangs"). Running the file again afterwards is safe. |
| Pages return 500 but `/api/health` is fine | The database: `/api/health/deep`, then the step (g) table ("Green, but pages return 500"). |
| Staff or applicants say an email never arrived | `aws logs tail … web.stdout.log --since 1d --filter-pattern '"SES send failed"'`; each attempt is also in the database's `email_log`. Then the SES account status (step (g2), block 1, below) and the recipient's spam folder. |
| Everyone signed out at once | Expected after `SESSION_SECRET` changes (rotating secrets, below). |
| The Play app shows an address bar | `twa/README.md`, "If the address bar still shows". |
| Security group errors when creating or changing the environment | The security group rows of the step (g) table, and "Repairing `app-sg`". |
| The new version will not start and the log says `The database is missing …` (columns, or `the trigger users.users_set_updated_at of 2026-12-03-users-last-seen-updated-at.sql`, or `the trigger field_reports.field_reports_self_approval_admin_only of 2026-12-04-final-polish.sql`, or `metric_definitions.allows_removals` and `the trigger field_metric_values.field_metric_values_sign_rules of 2026-12-05-adjustments-removals.sql`) | A migration was not applied before the deploy (`missingColumns()` and `missingTriggers()` in `server.js`; the line names the file for a trigger). Without the final-polish file the line names 27 columns (`projects.is_draft` … `public_documents.sort_order`) and its trigger. The old version usually keeps serving (the deploy block says `NOT Ready, Green and on …`); if not, roll back. Apply the file (`infra/README.md` step (k)0; for the final-polish file, with nobody on the site: `infra/DB_INIT.md`, "Applying a migration", "When") and deploy again. |
| Every instance stops at boot with `Invalid configuration:` naming `EMAIL_LINK_SECRET`, `ANTHROPIC_API_KEY` or `AI_MODE` | `EMAIL_LINK_SECRET` is under 32 characters; the Claude API key does not look like one (it must start `sk-ant-`; the message never shows the key); or `AI_MODE` is set (`mock` is refused in production, and `live` needs the key). Never set `AI_MODE`, `AI_LIVE` or `AI_MOCK_SCENARIO` in production. Remove the faulty option (`--options-to-remove Namespace=aws:elasticbeanstalk:application:environment,OptionName=AI_MODE`, or the `environmentsecrets` namespace for the two secrets); for `AI_MODE` that is all. For `ANTHROPIC_API_KEY`, set the key again with its checking block, which overwrites it (`infra/README.md` (k), the redesign release, item 11). For `EMAIL_LINK_SECRET`, item 3's first block would keep the bad value ("already there: nothing written") and its second block would wire it again: first take the bad key out of `srca/prod/app` with the block under "If `EMAIL_LINK_SECRET` is malformed" in item 3 (it prints no value), then run both blocks of item 3 and deploy again. No link was ever signed with the bad key, because the version that signs links could not start with it. Never replace a working `EMAIL_LINK_SECRET`. |
| Someone says an unsubscribe or "stop these alerts" link shows "This link doesn't work" | The same page answers every bad link (`src/routes/site/unsubscribe.js`). Check the usual causes first: the link is more than 400 days old (`TOKEN_VALID_DAYS` in `src/services/email-links.js`), or the mail program cut it off or changed it. Suspect a key change only when many links fail at once: `EMAIL_LINK_SECRET` was added, replaced or lost after the email went out, or `SESSION_SECRET` was rotated while `EMAIL_LINK_SECRET` was not set; those links cannot be repaired. Either way, record it by hand (Inquiries → Contacts → the contact → News, project updates and unsubscribe requests → Record an unsubscribe request; a staff member switches the alert off in their own notification settings). After a key change, make sure `EMAIL_LINK_SECRET` is in place ("Rotating secrets" below). |
| Someone can't sign in from a new place (another phone, network or Wi-Fi) though they are sure of the password, and admins got the email "Sign-in alert: many wrong passwords for …" | The account-wide password ceiling (DECISIONS §97): after 30 wrong passwords for one account within 24 hours, counted from the failed sign-ins in Activity history since its last completed sign-in, a password from an address the account has never signed in from is refused without being checked, with the usual sign-in error. Addresses it signed in from before still work. It clears by itself as the failures pass 24 hours, or at the next completed sign-in. An admin cannot reset the count (it is read from the audit log), but can send them a new invite (Team → People → the person → **Send new invite**, which also sets a new password): accepting it is a completed sign-in and clears it. Activity history shows the tries ("Sign-in refused") and one "Account locked after too many wrong tries" row with scope `account` and "Admins emailed" (a second one only if the account signed in and the guessing started again). If that row says "Admin emails held back", every admin had already had 10 of these alerts that hour: the email goes out on a try after the hour (DECISIONS §99). If the person did not make those tries, someone is guessing that password: consider turning on `require_mfa_for_field` (launch checklist). |
| A field worker says the app shows "You are signed out" (or "This account can't use the field app") and their projects and map are gone | Expected since field app 2.0.3 (DECISIONS §97): when SRCA itself answers that the session has ended (Deactivate, Sign out all devices, a new invite accepted, a password change on another device, the 30-day idle or 90-day limit, or a rollback past the redesign) or that the account lost the field role, the phone clears the downloaded projects, exact points, addresses, history and map key. Posts and drafts waiting to send stay. They sign in again with a signal, and their projects download again and the waiting posts send. Never happens without a signal. For "can't use the field app", check their role in Team → People. |
| Spending & traffic says "Not connected yet" | Expected until the instance role may call `ce:GetCostAndUsage` and Cost Explorer is on in the account (`infra/README.md` (d2)). Then an admin chooses **Check now**. Nothing else depends on it. |
| The field app and the admin show only the simple island map, no satellite | `MAP_TILES_URL` is not set (an environment secret, `infra/README.md` (k), the redesign release, item 3's second block, the settings block), or Esri refuses the key (its allowed referrers must include the site's address; check the ArcGIS account's usage page). Field phones pick up a map set after their version's deploy only with the next field app version (`APP_VERSION`). |
| Every instance stops at boot with `Invalid configuration: MAP_TILES_URL: …` | The tile URL in `srca/prod/app` is a template `src/config.js` refuses (for example Esri's `{level}/{row}/{col}` form). Remove the option (`aws elasticbeanstalk update-environment --environment-name srca-prod --options-to-remove Namespace=aws:elasticbeanstalk:application:environmentsecrets,OptionName=MAP_TILES_URL`), then set a checked URL with item 3's second block (the settings block) in `infra/README.md` (k), the redesign release. |

## Deploy and roll back

Step (k) of `infra/README.md`:

0. If the release adds a file to `db/migrations/`, apply it first with the db-init
   bundle of the same commit (`infra/DB_INIT.md`, "Applying a migration").
1. On a developer machine, on the commit being released: `npm run zip`.
2. In CloudShell, **Actions → Upload file** → `dist/srca-web.zip`, unpack it, paste
   block 0.4 again (it rewrites `~/srca-vars.sh`), and paste block f.1 to register a new
   application version.
3. Paste the deploy block. It saves the version label that is live now in
   `~/srca-rollback-version`, deploys, waits, stops unless the environment is `Ready`,
   `Green` and on the new label (the wait alone also returns after a failed deploy,
   with the old version still serving), and runs the smoke test on `$SITE_URL`, the
   preview address until launch.

Deployments are rolling with an additional batch: a new instance starts first, so the
site stays up. For a few minutes the old and the new instance then serve side by side,
and one person's requests can reach either version (during the admin and field app
redesign's deploy, a request that reaches the old instance after the new one has
renamed the session cookie looks signed out, and a form can be refused). Deploy at a quiet hour,
tell staff not to work during it, and have field staff sync their phones before it.

**Emails the final polish sends by itself** (DECISIONS §101 to §149). Production sends
through SES (`EMAIL_MODE=ses`). Nothing is emailed by the migrations, phase 10, the
deploy or the first start; from then on these go out without anyone pressing a button,
so Julian OKs them before the deploy (`infra/README.md` (k), the redesign release):

- **Field entries to review**: every 15 minutes, one email to every admin when field
  entries have arrived (new; a test post, or an old phone sending its queued posts,
  triggers it).
- **Security alerts, which cannot be switched off**: on a lockout or a single wrong
  sign-in code, one to the account's owner and one to every other active admin (at
  most 3 an hour per account); after 30 wrong passwords for one account in 24 hours,
  one to every active admin.
- **Field-app help alerts** to admins when a field worker asks for help, and staff
  replies to those messages, emailed to the field worker.
- **University board application alerts**: off by default, but with nobody opted in
  and no team inbox they go to every active admin.
- **The weekly summary**, Mondays at 08:00 staff time, in place of the daily digest.
- The inquiry alert and the inquiry auto-reply, as before, now with an unsubscribe
  link.

Each person can switch off the entries, help, inquiry, application and weekly-summary
emails in their own notification settings; if everyone switches off a help, inquiry or
application alert and no team inbox is set, every admin still gets it. Send news and
Send project updates stay off until the email go-live (`infra/README.md` (k), the
redesign release, item 10), and AI drafting until item 11. **`EMAIL_MODE=log` is not a
pause**: a logged email
counts as sent, so the weekly summary is not sent again, followers' updates move on,
and an inquiry counts as auto-replied. To stop automatic emails, switch them off in
the app; do not change `EMAIL_MODE`.

**Roll back** with the rollback block in step (k): it lists the last 10 versions and
deploys the one you choose (Enter takes the label the deploy block saved), then checks
the environment and runs the smoke test. Because migrations follow the
backward-compatibility rule in `infra/DB_INIT.md` ("Writing the next migration"), they
only add what newer code uses, so the older version runs on the migrated database and
a rollback never needs a database change. A migration that breaks the rule says so in
its header, and rolling back past it needs the snapshot taken before it.

Rolling back past the admin and field app redesign release (DECISIONS §64 to §91) has
two costs to tell staff about:

- **Everyone is signed out once.** That release renamed the session cookie to
  `__Host-srca.sid` (and the form cookie to `__Host-srca.csrf`) and clears the old
  `srca.sid`; older versions read only `srca.sid`. Staff sign in again; field phones
  need the password again and keep unsent posts until then. A phone still on field app
  2.0.3 also clears its downloaded projects, exact points and map key when it hears it
  is signed out (troubleshooting row "A field worker says the app shows 'You are signed
  out'"); signing in brings them back. Deploying the redesign again later signs nobody
  out, until 2027-03-02 (the old cookie's carry-over; launch checklist, "Check the new
  cookie names").
- **Data only the newer version shows stays in the database, unused**: field help
  messages and pictures, Photos entries, contacts' email and phone lists, page views,
  project goals and indicators. Nothing is lost, only what staff see differs, and it
  all comes back with the next deploy of the newer version. The settings the migration fixed stay
  (approval off, `Pacific/Guadalcanal`).

Rolling back past the final polish (to 5bd0a58, the version before it; rehearsed on the
database after all four migrations and phase 10) needs no database change, but has
steps of its own:

- **Before rolling back**, in the new version's admin (if it is up): (a) Settings →
  Organization → Replies to forms: untick **Send an automatic reply when someone fills
  in a form** and save, whether or not anyone has unsubscribed: the old version ignores
  the unsubscribe list (Data → Tables → Unsubscribes shows who is on it) and has no
  unsubscribe page. Turn it back on after rolling forward. (b) Website → Projects →
  Example projects: untick **Show example projects on the website** and save: the
  replaced views read that switch, so the old version would show the examples. If the
  new admin is down, roll back anyway and switch the auto-reply off in the old admin
  as soon as possible.
- **Field phones.** A phone that has opened field app 2.2.0 keeps its on-phone storage
  at version 2; the old field app (1.0.0-p9.2) asks for version 1 and cannot start
  there (an IndexedDB VersionError) until the roll-forward. Nothing on the phone is
  lost, but those phones cannot work while rolled back. Before the rollback, tell field
  staff to wait, and **never to clear the app's site data, uninstall it or reinstall
  it**: that deletes their unsent posts and drafts. Phones still on 1.0.0-p9.2 only sign
  in again. So roll back only when the new version cannot serve staff at all; for a
  field-app problem, fix forward.
- **Drafts and Recently deleted projects** show in the old admin as ordinary unpublished
  projects. **Do not publish them there**: the database refuses it and the old admin
  shows an error page. Those still assigned to field users reappear on older phones.
- The old version's daily digest comes back in place of the weekly summary. The old
  version does not list documents of the two new kinds (financial statement, donor
  report), and it still refuses self-approval in its own code. Followers, quarterly
  reports, unsubscribes and the new switches stay in the database, unused, until the
  roll-forward.
- **Environment:** `EMAIL_LINK_SECRET` and `ANTHROPIC_API_KEY` need no change (the old
  version ignores them), nor `STAFF_TZ` and `MAP_TILES_URL`. **Never remove
  `EMAIL_LINK_SECRET` for a rollback**: every link emailed with it would stop working
  after the roll-forward.
- **After rolling forward**, list the entries sent to a project the new version had
  deleted (they are hidden from To review and purged with the project 30 days after its
  delete). From the VPC tab with `srca_ro` (`infra/DB_INIT.md`, "Applying a migration",
  step 4):

  ```bash
  srca_ro -c "select fr.id, fr.project_id, fr.status, fr.received_at from field_reports fr
                join projects p on p.id = fr.project_id
               where p.deleted_at is not null and fr.status <> 'approved' order by fr.received_at"
  ```

  Then open Projects → Recently deleted and restore or review any project that
  received entries during the rollback before its 30 days run out.

Rolling back past **indicator adjustments and field removals** (DECISIONS §160, the
2026-12-05 migration) is safe only while no adjustment and no minus number exists. The
older server knows neither: its field bootstrap sends adjustments to every field worker
assigned to the project (with the staff-only reason in the note and the signed number),
and its number rule (`min(0)`) refuses a 2.2.3 phone's queued "Removed / lost" post or a
Fix with a minus number (400 `invalid_input`), which the phone then parks as "SRCA could
not take this entry".
The migrated database itself needs no change. **Before rolling back**, in the new
version's admin (if it is up):

- Withdraw or reject every adjustment that is not already withdrawn or rejected. List
  them from the VPC tab with `srca_ro`:

  ```bash
  srca_ro -c "select id, project_id, status, visit_date from field_reports
               where entry_type = 'adjustment' and status not in ('withdrawn', 'rejected')"
  ```

  The figures they corrected go back to the uncorrected totals until the roll-forward;
  make them again afterwards.
- Write down, then untick, **Field workers can record removals** on every indicator that
  has it (`select id, key from metric_definitions where allows_removals`), so the older
  admin can still change how those indicators add up. Approved minus numbers stay and
  still count; the old views add them like any number.
- Tell field staff: a "Removed / lost" number waiting on a phone will be refused and
  shown as "SRCA could not take this entry" until the new version is back. They should
  not delete it.

**After rolling forward**, tick **Field workers can record removals** again on each
indicator written down above, **before** telling field staff to resend: until it is back
on, the new server refuses those minus numbers too (422 `below_zero`), and a correction of
an entry that holds one is refused. Then field staff open **Your entries** in Rise
OnTheGo and press **Send again** under each entry marked "SRCA could not take this
entry" (a refused Fix is sent again the same way, still as a fix of its entry).

If the new admin is down, roll back anyway and do the first two steps in the database
with an admin, or accept that phones see the adjustments until the roll-forward. Either
way, re-tick the removals after rolling forward, as above.

**Restoring the database from the snapshot** is the last resort, only if a migration
damaged data: `infra/README.md` step (k), "Database restore". It restores the snapshot
taken before the migration to a new instance and points the app at it, after rolling
the app back. **Everything written after the snapshot is lost**: inquiries, consents,
staff edits, and field posts the server had already acknowledged (the phones will not
send them again). It takes 45 to 60 minutes.

## Rotating secrets (then restart the app servers)

Step (l) of `infra/README.md`. Beanstalk reads the secrets in Secrets Manager only when
an instance starts, on `update-environment` and on `restart-app-server`. **After any
change to `srca/prod/app` or `srca/prod/db-app`, restart the app servers**, or a new
instance would run with the new value while the old one keeps the old:

```bash
aws elasticbeanstalk restart-app-server --environment-name srca-prod
aws elasticbeanstalk wait environment-updated --environment-names srca-prod
```

| Secret | Effect of a new value |
|---|---|
| `SESSION_SECRET` | Everyone is signed out. **Rotate it only once `EMAIL_LINK_SECRET` is in place** (in `srca/prod/app` and wired, `infra/README.md` (k), the redesign release, item 3): without it, the key of every unsubscribe and "stop these alerts" link is derived from `SESSION_SECRET`, and every such link already emailed stops working. Step (l)'s block refuses while it is not wired. |
| `MFA_ENC_KEY` | Do not rotate unless it leaked: nobody can finish signing in until an admin resets their sign-in codes, and the last admin needs `create-admin` (step (j)). |
| `IP_HASH_SALT` | Repeat-submitter and spam checks start over. |
| `EMAIL_LINK_SECRET` | Never rotate or replace it: every unsubscribe and "stop these alerts" link already emailed stops working. Set once, before the first deploy that sends those links. |
| `ANTHROPIC_API_KEY` | Only the AI drafting of the quarterly report. Julian sets or replaces it himself, with the checking block (`infra/README.md` (k), the redesign release, item 11). |
| `srca_app` password | Must change in Postgres too (step (l) gives the three steps). |
| RDS master password | RDS rotates it every 7 days by itself; the app does not use it. |

## The restore test

Spec 15: restore to a new instance, point a copy of the app at it, run the smoke test,
and record the result here. The commands are step (n) of `infra/README.md`. The copy of
the app runs in a CloudShell VPC environment, because the restored instance is private.
It takes about an hour, most of it waiting for RDS.

| Date (UTC) | Restored as of | Restore took | Smoke result | Done by | Notes |
|---|---|---|---|---|---|
| 2026-12-01 20:41 | 2026-12-01 20:24:21 (latest restorable time of `srca-prod-db`) | About 14 minutes (available 20:38) | All 11 checks passed (`npm run smoke` against the app on `localhost:8080` in the `srca-dbinit` VPC environment, Node 20) | The team, with Claude Code | Restored into the private subnets with `db-sg` as `srca-restore-test`, then deleted (no final snapshot). Production was not touched. The data was the demo seed plus the admin and field demo accounts |

## The SES sandbox

**Production access was granted** for account `366622680836` in `ap-southeast-2`
(checked 2026-12-01, `docs/infrastructure.md`), so SES delivers to any address. Confirm
it at any time with step (g2), block 1: expect `Production: True`, `Sending: True`,
`Enforcement: HEALTHY`. This section applies again only in a new account or Region, or
if AWS ever pauses sending.

In the sandbox, SES delivers only to verified addresses, at most 200 messages a day.
Mail to anyone else fails quietly: the invite or inquiry is saved, and `email_log` and
the log record the failure.

- `Production: False` means the sandbox; `Review` shows the production access request
  (`PENDING`, `GRANTED`, `DENIED`).
- Meanwhile, verify every address that must receive mail (staff who are invited or get
  inquiry notifications, and anyone testing the contact form): step (g2), block 2. The
  person must open AWS's link within 24 hours.
- The production access request is made in the SES console (**Request production
  access**). If AWS asks for more detail, describe the mail: staff
  invites, inquiry auto-replies and notifications, and applicant emails, all
  transactional, sent from `hello@solomonriseandcare.org` with DKIM, SPF (MAIL FROM
  `mail.solomonriseandcare.org`) and DMARC.
- When it is granted, nothing in the app or the environment changes. The instance
  role's SES permission can then be narrowed (`infra/iam/README.md`); with production
  access granted, that can be done now.

## Email authentication (SPF, DKIM and DMARC)

**Checked 2026-12-01** from a developer machine with `dig +short @1.1.1.1 <name> <type>`
(read-only DNS lookups). No test message was sent; a real delivery test is step (g2),
block 4, and is not yet recorded.

| Check | Name | Found | Result |
|---|---|---|---|
| SPF for staff mailboxes | `solomonriseandcare.org` TXT | `v=spf1 include:_spf.google.com ~all` | Present (Google Workspace). One SPF record, as required |
| Staff mail | `solomonriseandcare.org` MX | `10 smtp.google.com.` | Present |
| DKIM for staff mailboxes | `google._domainkey.solomonriseandcare.org` TXT | `v=DKIM1;k=rsa;p=…` | Present (Google Workspace) |
| SPF for the app's mail | `mail.solomonriseandcare.org` TXT | `v=spf1 include:amazonses.com ~all` | Present (SES custom MAIL FROM domain) |
| Bounces for the app's mail | `mail.solomonriseandcare.org` MX | `10 feedback-smtp.ap-southeast-2.amazonses.com.` | Present |
| DKIM for the app's mail | three `<token>._domainkey.solomonriseandcare.org` CNAMEs to `<token>.dkim.amazonses.com` | Not looked up | The three tokens are kept in SES, not in this repository, so they could not be looked up from here. `infra/README.md` records the domain identity and its DKIM as verified by SES (set up with three CNAMEs in Cloudflare, `docs/infrastructure.md`); SES reports DKIM as verified only after it has found its CNAMEs in DNS. To check them by DNS, run the last block of `infra/README.md` step (h) in CloudShell: it reads the tokens from SES and looks up each CNAME |
| DMARC | `_dmarc.solomonriseandcare.org` TXT | `v=DMARC1; p=none; rua=mailto:admin@solomonriseandcare.org` | Present, **monitoring only** (`p=none`): receivers report to `admin@` and never reject or quarantine |

**Why the app's mail passes DMARC.** It is sent from `hello@solomonriseandcare.org`.
Easy DKIM signs it for `solomonriseandcare.org`, the From domain itself, and SPF is
checked on `mail.solomonriseandcare.org`, a subdomain of it, which DMARC's default
relaxed alignment accepts (the record sets neither `adkim` nor `aspf`). Staff mail
passes through Google's DKIM and SPF.

**Tightening DMARC later.**

1. For two to four weeks after launch, read the aggregate reports that arrive at
   `admin@`. Every legitimate source (Google Workspace and SES) must pass DKIM or SPF
   in alignment.
2. Before any new service sends as `@solomonriseandcare.org` (for example a newsletter
   service), add it to the root SPF record (edit the one record, never add a second)
   and set up its DKIM, then wait for clean reports again.
3. Change the record in Cloudflare to `v=DMARC1; p=quarantine; rua=mailto:admin@solomonriseandcare.org`.
   After a few more weeks of clean reports, change `p=quarantine` to `p=reject`.

**The secondary domain** `solomonriseandcareassociation.org` had no MX, SPF or DMARC
record on 2026-12-01. It sends no mail, so it can be protected from spoofing with a TXT
`v=spf1 -all` at the apex and a TXT `v=DMARC1; p=reject;` at `_dmarc`. Not done yet.

| Date | Checked by | Result |
|---|---|---|
| 2026-12-01 | DNS lookups (this section) | SPF, Google DKIM, MAIL FROM and DMARC (`p=none`) present; SES DKIM CNAMEs not looked up (tokens not in the repository) |
| Not yet run | `infra/README.md` step (g2), block 4: a test message, read with **Show original** | Expect SPF, DKIM and DMARC: PASS |

## A lost phone

An admin signs the person out everywhere from **Team → People → the person → Sign out
all devices**, and, if
the phone had their sign-in code app, chooses **Reset sign-in codes**
([`docs/ADMIN_GUIDE.md`](ADMIN_GUIDE.md), "Signing out a lost phone"). Posts saved on
the phone but not yet sent stay on that phone. Nothing in AWS needs to change. If the
person was the only admin and cannot sign in, run `create-admin` for them
(`infra/README.md` step (j)).

## A consent withdrawal

Staff open the person's consent record (choose their name where the consent is shown: a
review card's **Covered by**, a story's consent, or an entry's page) and choose **Record
a withdrawal**
([`docs/ADMIN_GUIDE.md`](ADMIN_GUIDE.md), "Recording a consent withdrawal"). One
transaction hides the person's photos from the website at once, withdraws their
stories, and moves map pins and website images to another picture; it is audited.
Nothing in AWS needs to change. Copies in RDS backups age out after 7 days.

## Acceptance runs

Two checks only people can do, recorded here (spec §22 and Appendix B). Add a row for
each run, including runs that found problems.

**Live demo on a real phone** (§21.3, steps 1 to 9): a school's monthly check-in line
with photos and attendance required, entries saved in airplane mode on a real Android phone, then
sent over a slow connection and arriving exactly once, approved, and shown on the public
site; an inquiry reaching Inquiries with its auto-reply logged; a headline published and
the inquiries downloaded from Data.

| Date | Site and build | Phone (model, Android version, app or browser) | Steps passed | Problems found | Done by |
|---|---|---|---|---|---|
| Not yet run | | | | | |

**Usability acceptance** (§21.4): an SRCA staff member with an admin account, no
developer help and only `docs/ADMIN_GUIDE.md`.

| Date | Staff member | Publish an update | Approve a field entry | Export the CRM | Set up a check-in plan | Problems found |
|---|---|---|---|---|---|---|
| Not yet run | | | | | | |

Write each task's time in minutes, or "not finished" and why.

## Launch checklist

Moving from the hidden preview (`preview-rl9vjv.solomonriseandcare.org`) to
`solomonriseandcare.org`. Do the sections in order; the steps under "The switch" belong
together, at a quiet hour.

**Before the switch**

- [x] **SRCA approves the drafts.** (Julian, 2026-12-03: approved; both notices cleared.) The privacy policy and the accessibility statement
      are drafts for SRCA's review (`docs/PRIVACY_POLICY.md` lists the reviewer's
      questions; `docs/ACCESSIBILITY.md`). Publish the approved wording on `/privacy`
      and `/accessibility` in the Website editor (Privacy and Accessibility in its page
      list), and clear each page's "Draft for
      SRCA review" notice.
- [ ] **Confirm the headcount.** Once the client-content loader has run, About says
      "About 110 people work with SRCA." (SRCA's deck, team decision, DECISIONS §46;
      the registry default is the spec's "About 115 people work with SRCA."). SRCA
      confirms or corrects it (`docs/ADMIN_GUIDE.md`, "Team size").
- [ ] **Confirm SRCA's public numbers.** At the user's request,
      `scripts/load-srca-projects.mjs` approved four numbers from SRCA's deck for the
      site: people served, wash stations, local employees and microloans (DECISIONS
      §47). SRCA confirms each one's "What this number means" and counting rule in
      Projects → Tags & indicators. The loader also wrote a meaning for SRCA's other numbers (hours
      worked, monthly revenue, progress toward self-sustaining, attendance) but left
      them off the site: each stays off until SRCA confirms its meaning and an admin
      approves it (`docs/ADMIN_GUIDE.md`). Without the loader they are drafts marked
      "Needs SRCA definition".
- [ ] **Decide `require_mfa_for_field`.** Sign-in codes for field accounts are off by
      default (`docs/DECISIONS.md` §44), and since the redesign the switch is no longer
      on the Settings screen (DECISIONS §85). SRCA decides whether to keep it off;
      record the decision there. To turn codes on, an admin sets
      `require_mfa_for_field` to true on Data → Tables → Settings (Data → Tables asks
      for a sign-in code from the last 15 minutes before it shows any rows, DECISIONS
      §97). Wrong passwords lock per address (DECISIONS §92), and since §97 an
      account-wide ceiling sits on top: after 30 wrong passwords for one account in 24
      hours, only addresses it has signed in from before may try its password
      (troubleshooting row "Someone can't sign in from a new place" above). Below 30, a
      password-only field account can still be guessed at about 5 tries per address
      per lock, so turning codes on before the graded run is still recommended.
- [ ] **Check the new cookie names after the deploy** (DECISIONS §92). Signed in on the
      live site, the browser's cookies show `__Host-srca.sid` (Secure, HttpOnly,
      SameSite=Lax, Path=/, no Domain), and a page with a form shows `__Host-srca.csrf`.
      Old `srca.sid` cookies are carried over until 2027-03-02, so nobody should be
      signed out. That date is the deploy day plus 90 days, the longest a field session
      lasts: `LEGACY_COOKIE_UNTIL` in `src/middleware/auth.js` adds 90 days to
      `HOST_PREFIX_DEPLOYED_ON` (2026-12-02; DECISIONS §97). If the redesign's deploy
      slips past 2027-01-31, change that constant to the real day before deploying.
- [ ] **Saved email templates on the production database.** The four university
      applicant emails gained a paragraph in phase 7, but text an admin already saved
      in Inquiries → Automatic emails is never overwritten by a code change (`docs/DECISIONS.md`
      §40). Open **University application received**, **Decision on a university
      application**, **Progress report due** and **Progress report reviewed**. If one
      lacks it, add this paragraph by hand after the link and save:
      `Each email we send you has a new link, and the links in our earlier emails stop working. Keep this link private: anyone who has it can see your application.`
- [x] **Deploy the release build** (2026-12-03: 713445b, then adae1f7) (`infra/README.md` step (k)) and run the post-deploy
      check above on the preview address.
- [x] **Remove two leftover database grants** (done: production applied the migration on
      2026-12-01). The production database was built before the phase 9 fix to
      `db/schema.sql`, so `srca_app` held `INSERT, UPDATE, DELETE` on the views
      `v_pillar_metric_entries` and `v_pillar_results` (harmless, because neither view
      can be written through, but against the rule in `docs/DB_ROLES.md`). The migration
      `db/migrations/2026-12-01-p9-view-grants.sql` revoked them with `db-init --migrate`
      (`infra/README.md` step (k)0). To check it at any time, run the three queries in
      `docs/DB_ROLES.md`, "Checking a live database": the first two return no rows.
- [x] **Add the image framing columns.** The admin decluttering release (PR #8,
      DECISIONS §62) reads four new nullable columns. Apply
      `db/migrations/2026-12-01-website-image-framing.sql` with `db-init --migrate`
      (`infra/README.md` step (k)0) before deploying it or any later build.
- [x] **The admin and field app redesign release** (DECISIONS §64 to §91 and §97;
      `infra/README.md` step (k), "The admin and field app redesign release", which
      gives the order): record the state and snapshot; apply the image framing file
      (if not yet), `db/migrations/2026-12-02-admin-field-redesign.sql` and then
      `db/migrations/2026-12-03-users-last-seen-updated-at.sql` with `db-init --migrate`,
      all before deploying it (the new version refuses to start without any of them,
      the last included); check each real project's indicators (`infra/DB_INIT.md`,
      "Applying a migration", step 4); set `STAFF_TZ` to
      `Pacific/Guadalcanal`, and the satellite map key if it exists, before the deploy;
      deploy (keep the time between the migration and the deploy short, and ask staff
      not to edit CRM contacts in it: the new version adopts only additions the old one
      made, not deletions or changed emails; `infra/README.md` (k), rollback);
      after the first boot run the partners check query in the migration's
      header (About's partners and Donate's Give online link are copied into the
      website then). `MAIL_FROM` and `MAIL_REPLY_TO` wait for the contact@ mailbox (next
      item). Tell staff first: during the deploy someone may look signed out for a
      moment, and a rollback past it signs everyone out ("Deploy and roll back" above).
- [x] **The final polish** (DECISIONS §101 to §149, PR #12; deployed with the redesign,
      `infra/README.md` step (k), "The admin and field app redesign release"). Before the
      snapshot and the migrations: Julian's OK on the staff emails it sends by itself
      ("Deploy and roll back" above) and his choice on the preview address in typed
      staff email. Before the final-polish file: his decision for each Website editor
      and open `editor` invite (`infra/DB_INIT.md`, "Applying a migration", step 4,
      lists them). Then apply `db/migrations/2026-12-04-final-polish.sql` right
      after the 2026-12-03 file, with nobody on the site (the new version refuses to
      start without it); put `EMAIL_LINK_SECRET` in place and wire it (item 3). After
      the deploy: Send news, Send project updates and AI drafting are off; add the
      example projects with `node scripts/db-init.mjs --seed-demo-only --phase 10`
      (never the whole seed on production: `infra/DB_INIT.md`, "Applying a migration",
      step 7); Show example projects stays off until Julian wants the examples on the
      site.
- [x] **Indicator adjustments and field removals** (DECISIONS §160; field app 2.2.3; done
      2026-12-04 00:30 UTC, `v1.0.0-20261204-0023`). Record
      the state and snapshot, then apply `db/migrations/2026-12-05-adjustments-removals.sql`
      with `db-init --migrate` (`infra/README.md` step (k)0; `infra/DB_INIT.md`, "Applying a
      migration") **before** deploying: the new version refuses to start without
      `metric_definitions.allows_removals` and the trigger `field_metric_values_sign_rules`.
      It is one short transaction (2 s `lock_timeout`) and leaves every public view's rows as
      they were, so the running version keeps working on it (until the first adjustment or
      removal: rolling back after that needs the steps in "Deploy and roll back" above,
      "Rolling back past indicator adjustments"). Then deploy and run the
      post-deploy check above; phones move from field app 2.2.2 to 2.2.3 on their next open.
      No indicator allows removals until an admin ticks **Field workers can record removals**
      on its page. Afterwards set `DEPLOYED_REF` in `tests/e2e/field-update-2-2.spec.js` to
      the deployed commit.
- [x] **Below-0 guards and the Adjust preview** (DECISIONS §161, PR #27; code deployed
      2026-12-04 03:20 UTC, `v1.0.0-20261204-0232`, main c727501). No admin action can take a
      project's total below 0, and the Adjust preview follows the website's rules. The
      field app stays 2.2.3. Rollback label `v1.0.0-20261204-0109` (b9b35ea).
- [x] **Apply `db/migrations/2026-12-06-goal-progress-needs-entry.sql`** (DECISIONS §161;
      done 2026-12-04 11:05 UTC, after snapshot `srca-prod-before-overnight-20261204-0400`;
      `infra/DB_INIT.md`, "Production record"). The goal bars in the admin and on the
      website now follow the same rule.
- [x] **Off website kept when unticked** (DECISIONS §164): `db/migrations/2026-12-07-project-indicator-website-choice.sql`
      applied 2026-12-04 11:05 UTC, right after the 2026-12-06 file, then the version that
      needs it deployed (11:10 UTC, `v1.0.0-20261204-0753`). The table started empty, and the
      public results and map pins read the same before and after.
- [x] **The overnight release** (main 8c0704b, PRs #29 to #37, DECISIONS §162 to §165;
      deployed 2026-12-04 11:10 UTC, `v1.0.0-20261204-0753`): the RiseHQ name, field app
      2.2.4 (To do's week, a project's check-ins, optional extra entries), photo previews and
      deletes, Remove picture in the website editor, the stored Off website choice, and the
      guards. Phones move from 2.2.3 to 2.2.4 on their next open. Rollback label
      `v1.0.0-20261204-0232` (keep both migrations; before rolling back, read the run sheet's
      note on `project_indicator_website_off`, which the older version does not read).
      `DEPLOYED_REF` in `tests/e2e/field-update-2-2.spec.js` stays `c727501` (2.2.3) until
      the next field app change, which moves it to `8c0704b` (2.2.4): with both at 2.2.4 the
      update test has nothing to update to.
- [ ] **contact@ mailbox.** Julian confirms `contact@solomonriseandcare.org` exists in
      Google Workspace and receives mail; only then set `MAIL_FROM` and `MAIL_REPLY_TO`
      to it and apply `db/migrations/2026-12-02-team-inbox.sql` (it sets the team inbox
      only where none is set): `infra/README.md` step (k), the redesign release, item 9.
      Until then production keeps `MAIL_FROM=hello@solomonriseandcare.org` set
      explicitly: without the property the app would send from its own default,
      `SRCA <contact@solomonriseandcare.org>`.
- [ ] **Email go-live** (the final polish, DECISIONS §136; `infra/README.md` (k), the
      redesign release, item 10), in this order: the contact@ mailbox and the team
      inbox (item above); SES account health, and `Max24HourSend` and `MaxSendRate`
      read with `aws sesv2 get-account` and passed to the developers for the quarterly
      report's send rate; one staff reply and one quarterly-report test to Julian's own
      address, with his OK (SPF, DKIM, DMARC, `List-Unsubscribe` and
      `List-Unsubscribe-Post`); only then an admin turns on Send news and Send project
      updates. Bounces, complaints and unsubscribe replies are handled by hand. The
      first real report send is SRCA's decision, after the test.
- [ ] **Satellite map key.** Julian creates the ArcGIS Location Platform key (free tier,
      imagery only, referrers the production and test addresses, a usage alert) and the
      build session stores it as the `MAP_TILES_URL` environment secret, with item 3's
      second block (the settings block) in `infra/README.md` step (k), the redesign
      release (not its first block, which is for `EMAIL_LINK_SECRET`): it checks the URL
      with the app's own `src/config.js` first, because a URL the app refuses stops
      every instance at boot. Best before the redesign's deploy: field phones keep the
      field app's security policy from the version they cached, so a key added later
      reaches them only with the next field app version (`APP_VERSION`). Until then
      the field app and the admin show the simple island map.
- [ ] **Cost Explorer.** Julian adds `ce:GetCostAndUsage` to the instance role
      and turns Cost Explorer on (`infra/README.md` (d2); in the Organizations
      management account if the console says it is managed there); an admin
      then chooses **Check now** on Spending & traffic. Decide whether the AWS Budgets
      alert moves from US$25 to the page's US$70.
- [ ] **Project progress.** After the redesign every project reads "Ongoing since" its
      start year (best guesses, DECISIONS §47) until an admin sets a goal. Set each
      programme's goal or leave it ongoing, confirm the start years, and look over each
      project's indicators and Required switches. The migration set them from the old
      check-in rules and added, optional, the numbers already in approved real entries,
      such as the loader's headline figures (DECISIONS §70, §71, §97).
- [ ] **Pijin.** SRCA's team checks the field app's Pijin words
      (`public/field/strings.json`); then set `"draft"` to false and release (DECISIONS
      §67).
- [ ] **Run the acceptance checks** above on the release build and record them.
- [ ] **Field phones have sent everything.** On every phone that uses the field app or
      the demo Android app, the app shows nothing waiting to send. A phone keeps
      unsent posts in storage that belongs to the address the app was opened at, so
      posts still waiting under the preview address cannot follow to the new one.

**The switch**

- [x] **Check example data is off.** (2026-12-03; both `example.org` accounts unusable: `field.demo` deactivated, `editor.demo` an expired invite.) **Show example data on the website** is no longer
      on the Settings screen: `scripts/load-srca-projects.mjs --apply` turned it off
      (DECISIONS §47) and the redesign migration fixes it off (DECISIONS §85). Confirm
      on Data → Tables → Settings that `show_example_data` is false. Then disable the demo seed's accounts (addresses
      at `example.org`) in **Team**.
- [x] **Point the apex at the environment** (2026-12-03 17:36 UTC; `docs/infrastructure.md`) (`infra/README.md` step (h)). In
      Cloudflare, detach the placeholder Worker `srca-placeholder` from
      `solomonriseandcare.org` and `www`, then add the step (h) records: `@` a
      **DNS only** CNAME to the environment's name `$EB_CNAME`
      (`srca-vo1wmmqf.ap-southeast-2.elasticbeanstalk.com`, `docs/infrastructure.md`),
      and `www` as step (h) describes.
- [x] **Change `PUBLIC_BASE_URL`** (2026-12-03 17:42 UTC) to `https://solomonriseandcare.org`. The app builds
      every emailed link (invites, inquiry links, the weekly summary, applicants' portal links)
      from it, and sends HSTS for it. In CloudShell:

      ```bash
      (
      set -euo pipefail
      source ~/srca-vars.sh
      jq -n '[{Namespace: "aws:elasticbeanstalk:application:environment", OptionName: "PUBLIC_BASE_URL", Value: "https://solomonriseandcare.org"}]' \
        > ~/srca-url-options.json
      aws elasticbeanstalk update-environment --environment-name "$EB_ENV" \
        --option-settings "file://$HOME/srca-url-options.json" --query Status --output text
      for i in 1 2 3; do aws elasticbeanstalk wait environment-updated --environment-names "$EB_ENV" && break; done
      aws elasticbeanstalk describe-configuration-settings --application-name "$APP_NAME" --environment-name "$EB_ENV" \
        --query "ConfigurationSettings[0].OptionSettings[?OptionName=='PUBLIC_BASE_URL'].Value" --output text
      rm -f ~/srca-url-options.json
      )
      ```

      It must print `https://solomonriseandcare.org`. From then on `SITE_URL` in
      `~/srca-vars.sh` is the real domain too, so the smoke tests follow. (Block f.3 of
      `infra/README.md` already holds this value. Applying the whole f.3 file is still
      safe only once the contact@ mailbox is confirmed, and f.3 also empties
      `TWA_SHA256_FINGERPRINTS`, see `twa/README.md`; set single options instead.)
- [x] **Check the real domain:** (2026-12-03: smoke 11/11, HSTS, http to https 301, `www` 301, `admin.` 302, `field.` 302) the "Verify" block of `infra/README.md` step (h)
      (HTTP to HTTPS redirect, health, HSTS, `www`), then the post-deploy check above on
      `https://solomonriseandcare.org`. `https://field.solomonriseandcare.org` now
      lands on the field app (its Cloudflare redirect needs no change).
- [ ] **Send fresh links.** Sign-up links and applicants' portal links emailed before
      the switch name the preview address, which goes away. Send new sign-up links from
      **Team**. An applicant's link still works with `preview-rl9vjv.` removed from
      the address, and every later email to the applicant carries a link on the real
      domain. Unsubscribe links in emails sent before the switch keep working through
      the redirect below. Quarterly report drafts made before the switch keep
      preview-host links in their text: check every link before the first real send.
- [ ] **Rebuild the Android app for the real domain** (`twa/README.md`, "Rebuilding
      for the real domain at launch") and install it on the field phones. The package
      ID and key stay the same, so `TWA_SHA256_FINGERPRINTS` does not change. The
      preview build stops working when the preview record stops pointing at the
      environment.
- [ ] **Replace the preview record** `preview-rl9vjv` in Cloudflare, once staff and
      phones use the real domain: **do not just delete it**. Every email sent before
      the switch (auto-replies, staff replies, alerts) carries an unsubscribe link on
      `preview-rl9vjv.solomonriseandcare.org/unsubscribe/…`, and deleting the record
      would break them all. Replace the CNAME with a proxied record (as `field` has: an
      AAAA record to `100::`, proxied) plus a Redirect Rule that sends
      `https://preview-rl9vjv.solomonriseandcare.org/unsubscribe/*` with a **308** to
      the same path on `https://solomonriseandcare.org` (a 308 keeps the one-click POST
      of mail programs' unsubscribe buttons). The links' keys do not depend on the host,
      so they work there. Check one old link afterwards.
- [x] **The `admin.` redirect** (2026-12-03: A `192.0.2.1` proxied plus the rule, `docs/infrastructure.md`) (Julian's launch-day item, like `field.`): AAAA `admin`
      to `100::`, proxied, plus a Redirect Rule with a 302 to
      `https://solomonriseandcare.org/login?next=/admin`. Whether `admin.` should point
      at the preview until launch is Julian's open question (R38); the default is this
      redirect, at launch.

**After the switch**

- [ ] **Re-run the smoke and performance checks** on the real domain: the post-deploy
      check above, and the page-speed measurements in `docs/PERFORMANCE.md` (Home:
      `BASE=https://solomonriseandcare.org node scripts/perf-3g.mjs / 3`). Record the
      results there.
- [x] **Delete the temporary database-setup stack and bucket** (2026-12-03) (`infra/DB_INIT.md`
      step 7): `srca-prod-dbinit-endpoints` and `srca-prod-dbinit-366622680836`, once
      no more database changes are planned. The endpoint is billed by the hour.
- [ ] **Brand files in Cloudflare's cache.** Purging the cache for `/brand/v1/*` (the
      final polish's new logo files) has an effect only for hosts whose records are
      **proxied** and serve the app; the apex stays DNS only (step (h)) and `www` only
      redirects to it, so Cloudflare caches nothing of the app and there is nothing to
      purge. If the apex is ever proxied, purge `/brand/v1/*` then. Pages load the
      logo files with a version in the address, so they update anyway. Refreshing the
      old logo items in Photos & files does not depend on Cloudflare, and is needed only
      if Website → Brand uses a library logo.
- [ ] **Never turn on Cloudflare Bot Fight Mode or Under Attack Mode**, for this zone
      or any host of it: their challenges block the field app's sync and mail programs'
      one-click unsubscribes.
- [ ] **Update `docs/infrastructure.md`**: remove "Not public yet", record the preview
      record's replacement (the `/unsubscribe/*` redirect) and the `admin.` redirect,
      and note the launch date.

## Handing the accounts and the domain over to SRCA

Every account must end up owned by SRCA, with SRCA's own email addresses and
two-factor sign-in, and no team member left with access unless SRCA wants it.

- [ ] **AWS account `366622680836`.** The root user's email address is SRCA's, root has
      MFA, and the root password is stored by SRCA. SRCA's administrators sign in with
      their own users or roles; team members' access is removed. Billing contact and a
      budget alert go to SRCA.
- [ ] **Domain registration** for `solomonriseandcare.org` and
      `solomonriseandcareassociation.org`: the registrar account is SRCA's, auto-renew
      is on, and the contact email is SRCA's.
- [ ] **Cloudflare** (DNS for the domain): the account or zone belongs to SRCA, with
      the records from `infra/README.md` step (h) and the ACM and SES records left in
      place. If the zone sits in a team member's own Cloudflare account, move it to an
      account SRCA owns. The `field` and `admin` redirect rules, the preview host's
      `/unsubscribe/*` redirect (keep it while pre-launch emails may still be clicked)
      and the placeholder Worker (`docs/infrastructure.md`) go with it, or are removed
      once unused. Bot Fight Mode and Under Attack Mode stay off.
- [ ] **Google Workspace**: `admin@solomonriseandcare.org` is the central admin
      account; its password and 2-Step Verification are SRCA's, its backup codes are
      in SRCA's password manager, and at least one SRCA person is a second
      super admin. Team members' Workspace accounts are removed or handed over.
- [ ] **GitHub**: the `solomonriseandcare` account or organisation that owns the
      repository signs in with SRCA's email and two-factor sign-in, and team members
      are removed or kept as collaborators only if SRCA wants.
- [ ] **Password manager**: everything the team kept in its shared password manager
      (Workspace backup codes, the Android signing key `android.keystore` and its
      passwords, any account passwords) is moved into SRCA's own password manager,
      and the team's vault is deleted or SRCA becomes its owner. The signing key
      matters even without Google Play: installed phones take updates only from an
      APK signed with the same key (`twa/README.md`).
- [ ] **Accounts list**: the account inventory in `docs/infrastructure.md` is complete,
      with SRCA as the owner of every row.
- [ ] **ACM certificate**: renews by itself while its DNS validation record stays in
      Cloudflare. Nothing to transfer.
- [ ] **SES**: production access granted (or the request handed over), and the
      verified sandbox addresses reviewed.
- [ ] **Secrets**: after hand-over, rotate `SESSION_SECRET` and the `srca_app`
      password (step (l)) so no former team member holds a working value, then restart
      the app servers. `EMAIL_LINK_SECRET` must be in place before `SESSION_SECRET` is
      rotated ("Rotating secrets" above), and is itself never rotated.
- [ ] **The app**: at least two SRCA admins with MFA, and team members' accounts
      disabled in **Team**.
- [ ] **Google Play Console** (if the Play app was published): the developer account is
      SRCA's, and the upload keystore and its passwords are in SRCA's password manager
      (`twa/README.md`).
- [ ] **Source code**: the GitHub repository is owned by SRCA's organisation, and
      `README.md` explains how to deploy.
- [x] **This runbook**: the restore test has been run at least once and recorded above (2026-12-01).

## CloudShell commands for the IS 404 PDF

The VPC and subnet details, exactly as the course asks. Set `VPC_ID` first (step (a)
prints it, and `~/srca-vars.sh` exports it). Step (i) of `infra/README.md` runs these
and saves the output with the saved configuration.

```
VPC_ID="vpc-REPLACE_ME"

aws ec2 describe-subnets   --filters "Name=vpc-id,Values=$VPC_ID"   --query "Subnets[*].{Name:Tags[?Key=='Name']|[0].Value,SubnetId:SubnetId,AZ:AvailabilityZone,CIDR:CidrBlock,State:State}"   --output table

aws ec2 describe-vpcs \
  --vpc-ids "$VPC_ID" \
  --query 'Vpcs[0].{VpcId:VpcId,IsDefault:IsDefault,PrimaryIPv4:CidrBlock,AssociatedIPv4CIDRs:CidrBlockAssociationSet[?CidrBlockState.State==`associated`].CidrBlock}' \
  --output json
```
