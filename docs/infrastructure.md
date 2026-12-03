# Infrastructure

Setup decisions and reference details for Solomon Rise and Care. Anything marked
**Planned** has not been built yet.

> Never put passwords, API keys, MFA codes, or other secret values in this file.
> Account IDs and resource ARNs are fine here.

## Account inventory

Fill this in as accounts are created. Do not put passwords here. Every cell marked
**[TEAM TO FILL]** is not recorded anywhere in this repository; the team fills it in
before hand-over (`docs/RUNBOOK.md`, "Handing the accounts and the domain over to
SRCA"). Costs and SRCA's unknown budget: `docs/COSTS.md`.

| Service | Login email | Owner | Monthly cost | Where MFA lives |
|---|---|---|---|---|
| Google Workspace | admin@solomonriseandcare.org | SRCA | ~$7 ($0 with Nonprofits) | 2-Step Verification on; backup codes in the shared password manager |
| AWS (management account 0551-4766-8876: organization root, billing) | admin@solomonriseandcare.org | SRCA | Pays for the project account below | [TEAM TO FILL] |
| AWS (project account 3666-2268-0836: every app resource) | [TEAM TO FILL: how people sign in, e.g. IAM users or roles from the management account] | SRCA | About US$70 (`docs/COSTS.md`) | [TEAM TO FILL] |
| GitHub (`github.com/solomonriseandcare`, the repository's owner) | admin@solomonriseandcare.org | SRCA | [TEAM TO FILL] | [TEAM TO FILL] |
| Cloudflare (DNS for both domains) | [TEAM TO FILL] | SRCA | [TEAM TO FILL: the plan; `docs/COSTS.md` assumes the free plan] | [TEAM TO FILL] |
| Domain registrar (both domains) | [TEAM TO FILL] | SRCA | [TEAM TO FILL: yearly renewal of each domain] | [TEAM TO FILL] |
| Google Play Console | admin@solomonriseandcare.org | SRCA (plan: a personal account first, then an organization account; see "Ownership" below) | $25 one-time | [TEAM TO FILL]. Not used for the demo (sideloaded APK) |
| Password manager (the team's shared vault: Workspace backup codes, the Android signing key) | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] | [TEAM TO FILL] |

## Google Workspace

- **Plan:** Business Starter, about $7/month. This drops to $0 if SRCA is
  approved for Google for Nonprofits.
- **Mailbox:** `admin@solomonriseandcare.org` is the central admin account.
- **Group:** `contact@` is a Google Group that delivers to the team.
- **Alias:** `no-reply@` is an alias on `admin@`, for app-sent email.
- **Security:** 2-Step Verification is on. Backup codes are in the shared password
  manager.
- **Convention:** every service account is created with plus-addressing
  (`admin+<service>@`), so all mail lands in one inbox but stays filterable.

## Domains & DNS (Cloudflare)

| Domain | Role |
|---|---|
| solomonriseandcare.org | Primary |
| solomonriseandcareassociation.org | Secondary. Redirect to primary (Planned) |

### Email records

| Type | Name | Value |
|---|---|---|
| MX | `@` | `smtp.google.com` |
| TXT (SPF) | `@` | `v=spf1 include:_spf.google.com ~all` |
| TXT (DKIM) | `google._domainkey` | Google-generated public key |
| TXT (DMARC) | `_dmarc` | `v=DMARC1; p=none; rua=mailto:admin@solomonriseandcare.org` |
| MX (SES MAIL FROM) | `mail` | `10 feedback-smtp.ap-southeast-2.amazonses.com` |
| TXT (SPF, SES MAIL FROM) | `mail` | `v=spf1 include:amazonses.com ~all` |
| CNAME (SES Easy DKIM) ×3 | `<token>._domainkey` | `<token>.dkim.amazonses.com`; the three tokens are shown in SES, not recorded here |

- Only **one** SPF record per domain is allowed. To add a sender, edit the
  existing record rather than creating a second one.
- DMARC is in monitor-only mode (`p=none`). Reports go to `admin@`.
- **Checked 2026-12-01 with `dig`:** every record above except the three SES DKIM
  CNAMEs, whose names need the tokens from SES. The results, how the app's mail passes
  DMARC, and the steps to tighten DMARC later are in `docs/RUNBOOK.md`, "Email
  authentication (SPF, DKIM and DMARC)".
- `solomonriseandcareassociation.org` has no mail records (checked the same day). It
  sends no mail; the runbook gives the two records that stop others spoofing it.

### ACM validation records: do not delete

The `_xxxx` CNAME records that point to `*.acm-validations.aws` must:

- stay **DNS-only** (grey cloud, not proxied), and
- **never be deleted**.

AWS needs them to auto-renew the TLS certificate. If they are removed, the
certificate will expire and HTTPS will break.

## AWS: built

### Organization

| Account | ID | Purpose |
|---|---|---|
| Management | 0551-4766-8876 | Organization root, billing |
| Project | 3666-2268-0836 | All app resources |

The account has been upgraded from the Free plan to the Paid plan.

### Region

All resources go in **`ap-southeast-2` (Sydney)**. The Coral Sea Cable connects
Honiara to Sydney, so this gives field staff in Solomon Islands the lowest
latency.

### Service control policy (SCP) change

In `AdvancedModeRegionRestrictionSecurityControlPolicy`, the **RegionFloor**
statement now allows `ap-southeast-2` alongside the defaults: unspecified,
`us-east-1`, `us-east-2`, and `us-west-2`.

> **Runbook:** if Sydney resources suddenly show "access denied", check whether
> AWS has reset this policy. If it has, add `ap-southeast-2` back to the
> RegionFloor statement.

### TLS certificate (ACM, Sydney)

- **ARN:** `arn:aws:acm:ap-southeast-2:366622680836:certificate/5dc4e16d-667c-4387-8c50-080ea7aa2cc4`
- **Covers:**
  - `solomonriseandcare.org`
  - `*.solomonriseandcare.org`
  - `solomonriseandcareassociation.org`
  - `*.solomonriseandcareassociation.org`
- **Validation:** DNS, via the Cloudflare CNAMEs described above.

### SES (email)

- Domain identity `solomonriseandcare.org` in ap-southeast-2, Easy DKIM (RSA 2048, three
  CNAMEs in Cloudflare), MAIL FROM `mail.solomonriseandcare.org` (MX + SPF in Cloudflare).
- Production access **granted** (checked 2026-12-01), so mail can go to any address.
- The app sends from the address in the `MAIL_FROM` property. The code's default is
  `contact@solomonriseandcare.org` (`src/config.js`); production's property still holds
  `hello@solomonriseandcare.org` (the bare address, DECISIONS §42) until the contact@
  mailbox exists, when it changes to contact@ (`docs/REDESIGN_HANDOVER.md` §5 step 4).

### Production environment (built 2026-12-01)

Built from `infra/README.md` and `infra/DB_INIT.md` in AWS CloudShell. IDs and ARNs only;
no secret values are recorded anywhere.

| Part | What exists |
|---|---|
| Network | CloudFormation stack `srca-prod-network` (`infra/vpc.yaml`): VPC `vpc-02100044d1ae66a2b`, `10.42.0.0/16` (the build spec's range; the earlier plan said `10.20.0.0/16`), 2 public + 2 private subnets, internet gateway, **no NAT gateway** |
| Security groups | alb-sg `sg-0c2741997cef19727`, app-sg `sg-04702a24154675a6c`, db-sg `sg-07c0eafdf91b0dbf6` (5432 from app-sg and cloudshell-sg only), cloudshell-sg `sg-0dc7e3e305db3556a` |
| Database | RDS `srca-prod-db`: PostgreSQL 17.12, db.t4g.micro, 20 GB gp3, encrypted, not public, deletion protection on, 7-day backups, CA `rds-ca-rsa2048-g1`. Master user `srca_master`, password managed by RDS in Secrets Manager. Database `srca` initialised with `scripts/db-init.mjs --seed-demo` (example data, labelled as such) |
| Secrets | `srca/prod/db-app` (`srca_app` login), `srca/prod/app` (session secret, MFA encryption key, IP-hash salt, and since 2026-12-03 `EMAIL_LINK_SECRET`, the key that signs unsubscribe links: never replace it), plus the RDS-managed master secret. Values were generated inside AWS and never displayed |
| IAM | Instance role/profile `srca-eb-ec2-role` (reads only the two app secrets; SES send from `@solomonriseandcare.org`; AWSElasticBeanstalkWebTier with an explicit deny on its unused Marketplace/Bedrock actions). Service role `aws-elasticbeanstalk-service-role` |
| App hosting | Elastic Beanstalk application `srca-web`, environment `srca-prod` (`e-vbuhpcsnsj`), Node.js 24 on Amazon Linux 2023, ALB with HTTPS (the ACM certificate above), t4g.small, Auto Scaling 1 to 2. Environment secrets map the Secrets Manager keys to `DB_USERNAME`, `DB_PASSWORD`, `SESSION_SECRET`, `MFA_ENC_KEY`, `IP_HASH_SALT`, `EMAIL_LINK_SECRET` |
| Cost | About US$70 a month at this size (`docs/COSTS.md`). The existing AWS Budgets alert "Solomon Rise and Care Budget" is $25/month, so it fires; the team chose to leave it |

**Live since 2026-12-03** (the switch at 17:36 UTC, `PUBLIC_BASE_URL` at 17:42 UTC):

- `solomonriseandcare.org`: a Cloudflare CNAME, **DNS only** (flattened at the apex), to the
  Beanstalk name `srca-vo1wmmqf.ap-southeast-2.elasticbeanstalk.com`. The ALB's ACM
  certificate covers the apex and `*.solomonriseandcare.org`.
- `www.solomonriseandcare.org`: A `192.0.2.1`, **proxied** (nothing answers there), plus the
  Redirect Rule "Redirect from WWW to root": `https://www.*` → `https://${1}`, 301, query
  string kept. The rule answers at Cloudflare's edge, so the record's address is never used.
- `admin.solomonriseandcare.org`: A `192.0.2.1`, proxied, plus the Redirect Rule "admin
  subdomain to staff sign-in": `*://admin.solomonriseandcare.org/*` → a 302 to
  `https://solomonriseandcare.org/login?next=/admin`.
- The environment's `PUBLIC_BASE_URL` is `https://solomonriseandcare.org`; emailed links,
  `og:url` and `security.txt` name it.
- The Worker `srca-placeholder` is detached from the apex (its Custom Domain was removed)
  but kept, so the switch can be undone: delete the apex CNAME, then add the Custom Domain
  `solomonriseandcare.org` back to the Worker.
- `preview-rl9vjv.solomonriseandcare.org` is still a DNS-only CNAME to the same Beanstalk
  name and still serves the app: field phones and the preview Android build use it. Once
  staff and phones use the real domain, **replace** the preview record, do not just delete it: every email
  sent before launch carries an unsubscribe link on the preview host. Replace the CNAME with a
  proxied record (an AAAA to `100::`, as `field` has) plus a Redirect Rule that sends
  `https://preview-rl9vjv.solomonriseandcare.org/unsubscribe/*` with a **308** to the same path
  on `https://solomonriseandcare.org` (a 308 keeps the one-click POST of mail programs'
  unsubscribe buttons), so those links keep working (`docs/RUNBOOK.md`, launch checklist).

**Short field address.** `field.solomonriseandcare.org` is a Cloudflare AAAA record to
`100::` (proxied; nothing answers there) plus the Redirect Rule "field subdomain to
/field/": `http*://field.solomonriseandcare.org/*` is sent with a 302 to
`https://solomonriseandcare.org/field/`, which opens the field app since the launch. It is a 302 so the target can still change without old browsers holding a
cached redirect; switch it to 301 after launch if wanted. The Android app opens its own host
(`twa/README.md`), not this address.

**Temporary database-setup resources:** stack `srca-prod-dbinit-endpoints` (a Secrets
Manager interface endpoint, a few cents an hour, and an S3 gateway endpoint) and the bucket
`srca-prod-dbinit-366622680836` were deleted on 2026-12-03 after the last migration
(`infra/DB_INIT.md` step 7). Re-create them with `infra/DB_INIT.md` steps 2 and 3 for the
next migration (for example `2026-12-02-team-inbox.sql`, launch checklist), and delete them
again afterwards.

**Console sessions** in this account end after about an hour; sign in again from the
account list.

## Android app

### Build

- **Demo build, 2026-12-01:** the team skipped Google Play for the Friday demo. A signed APK
  (`SRCA-Field-preview-v2.apk`, package `org.solomonriseandcare.field`, opening the preview
  host) is installed directly on demo phones. Details, the certificate fingerprint and the
  rebuild for the real domain are in `twa/README.md`. The signing key and its passwords are
  in the team password manager.

- **Type:** Trusted Web Activity built from the field PWA with Bubblewrap. The
  Android project lives outside this repository, because its folder holds the signing
  key (`twa/README.md`).
- **Package name:** `org.solomonriseandcare.field`
- **Digital Asset Links:** serve `/.well-known/assetlinks.json` from an explicit
  Express route (`routes/wellknown`). `express.static` skips dot-folders by
  default, so a static file alone will not be served.
- **Signing:** Play App Signing on. The upload keystore is kept in the shared
  password manager and **never** committed to git.

### Rollout

1. **Internal testing**
2. **Closed test:** 12+ testers for 14 consecutive days. This is required for
   new personal Play Console accounts.
3. **Production**

### Ownership

- Starts on a personal Play Console account, with `admin@` invited as an admin.
- Once SRCA provides its D-U-N-S number, we create an organization Play Console
  account for SRCA and transfer the app to it.
- Keep **both** $25 registration transaction IDs (personal and organization).
  Google asks for them in the transfer request.
