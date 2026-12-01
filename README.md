# Solomon Rise and Care

Web platform for the Solomon Rise and Care Association (SRCA). One Express app
serves three audiences:

- **Public site**: information for the community and supporters
- **Admin site**: staff management tools
- **Field PWA**: an offline-capable app for field staff, later wrapped for Android

Infrastructure details (account IDs, ARNs, DNS records, runbook notes) live in
[docs/infrastructure.md](docs/infrastructure.md).

## Status

| Area | Status |
|---|---|
| Admin mailbox, Google Workspace, account conventions | Done |
| Domains on Cloudflare + email DNS records | Done |
| AWS Organization, Sydney region enabled, ACM certificate | Done |
| VPC, RDS PostgreSQL, Elastic Beanstalk, HTTPS load balancer | Planned |
| App code (Express app, schema, PWA) | Planned |
| Android app (Trusted Web Activity) on Google Play | Planned |
| Secondary domain redirect | Planned |

## Tech stack

- **App:** Node.js, Express, EJS templates, Knex
- **Database:** PostgreSQL (Amazon RDS in production)
- **Hosting:** AWS Elastic Beanstalk in `ap-southeast-2` (Sydney), chosen for low
  latency to Honiara via the Coral Sea Cable (Planned)
- **DNS:** Cloudflare
- **Email:** Google Workspace

## Repo layout (Planned)

Only `.gitignore` and `.env.example` exist so far. The rest is the agreed
target structure.

```
app.js              Express entry point
routes/             public, admin, field, auth, wellknown
views/              public, admin, field, partials (EJS)
public/             css, js, img
public/field/       PWA manifest + service worker
db/                 schema.sql, seed.sql, knexfile.js
lib/                shared helpers
tests/              automated tests
docs/               project documentation
.ebextensions/      Elastic Beanstalk config
android/            Trusted Web Activity project (Bubblewrap)
.env.example        environment variable NAMES only
```

## Secrets & configuration

| Where | How secrets are handled |
|---|---|
| Local dev | Untracked `.env` file |
| In git | `.env.example` with variable **names only**, no values |
| Production | AWS Secrets Manager, injected into Beanstalk (Planned) |

`.gitignore` must include: `.env`, `node_modules`, `*.keystore`, `*.jks`.

Never commit passwords, API keys, keystores, or MFA backup codes. These go in the
shared password manager.

## Git workflow

- `main` is protected. Nobody commits directly to it.
- Create one feature branch per Trello card, e.g. `field/offline-sync`.
- Open a pull request to merge into `main`.
- Merge at least daily to avoid long-lived branches.

## Accounts & ownership

- **Central admin mailbox:** `admin@solomonriseandcare.org` (Google Workspace).
  - `contact@` is a Google Group for the team.
  - `no-reply@` is an alias on `admin@`.
- **Service sign-ups use plus-addressing** on the admin mailbox, e.g.
  `admin+aws@`, `admin+github@`, `admin+play@`.
- **2-Step Verification** is on for `admin@`. Backup codes are kept in the shared
  password manager.
- **SRCA owns** all accounts and domains. Billing moves to SRCA's card at handoff.

See the [account inventory](docs/infrastructure.md#account-inventory) for the
full list of services.

## Android / Play Store (Planned)

The field PWA will be packaged as a Trusted Web Activity
(`org.solomonriseandcare.field`) and released through Google Play: internal
testing first, then a closed test, then production. See
[docs/infrastructure.md](docs/infrastructure.md#android--google-play-planned).

## Handoff actions for SRCA

- [ ] Move AWS and Google Workspace billing to SRCA's card.
- [ ] Provide SRCA's D-U-N-S number, so we can create a Google Play organization
      account and transfer the app to it.
- [ ] Apply for Google for Nonprofits (Workspace then costs $0).
- [ ] Confirm that the Cloudflare and registrar accounts for both domains are
      owned under `admin@`.
