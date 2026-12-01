# Infrastructure

Setup decisions and reference details for Solomon Rise and Care. Anything marked
**Planned** has not been built yet.

> Never put passwords, API keys, MFA codes, or other secret values in this file.
> Account IDs and resource ARNs are fine here.

## Account inventory

Fill this in as accounts are created. Do not put passwords here.

| Service | Login email | Owner | Monthly cost | Where MFA lives |
|---|---|---|---|---|
| Google Workspace | admin@solomonriseandcare.org | SRCA | ~$7 ($0 with Nonprofits) | |
| AWS (management account) | admin+aws@solomonriseandcare.org | SRCA | | |
| GitHub | admin+github@solomonriseandcare.org | SRCA | | |
| Cloudflare | | SRCA | | |
| Domain registrar | | SRCA | | |
| Google Play Console | admin+play@solomonriseandcare.org | SRCA | $25 one-time | |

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

- Only **one** SPF record per domain is allowed. To add a sender, edit the
  existing record rather than creating a second one.
- DMARC is in monitor-only mode (`p=none`). Reports go to `admin@`.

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

## AWS: Planned

None of the following has been built yet.

| Component | Decision |
|---|---|
| VPC | `10.20.0.0/16` (must not overlap `10.10.0.0/16`), 2 Availability Zones |
| Subnets | Public and private subnets in each AZ |
| NAT gateway | None, to keep costs down |
| Database | RDS PostgreSQL in private subnets, public access **off** |
| Backups | Automated, 7-day retention |
| DB credentials | Master credentials managed in Secrets Manager |
| App hosting | Elastic Beanstalk (Node.js), load-balanced across 2 AZs, min 1 / max 2 instances |
| Secrets to app | DB credentials injected from Secrets Manager via Beanstalk environment secrets |
| Security groups | RDS allows port 5432 **only** from the Beanstalk instance security group |
| HTTPS | ALB HTTPS listener using the ACM certificate, plus an HTTP→HTTPS redirect |
| Cost guard | AWS Budgets alert at $25/month |

> **Note:** Beanstalk reads secrets when the environment starts. After a secret
> is rotated, refresh or restart the environment so it picks up the new value.

## Android / Google Play (Planned)

### Build

- **Type:** Trusted Web Activity built from the field PWA with Bubblewrap. Lives
  in `android/`.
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
